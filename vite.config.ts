// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { thirdPartyLicenses } from "./scripts/thirdPartyLicenses.ts";
import { interactiveLibs, LIB_ENTRIES } from "./scripts/interactiveLibs.ts";

/**
 * 開發用金鑰：只在 `npm run dev` 時，從 .env.local 的 DEV_OPENROUTER_KEY 讀取，
 * 並且只回給「本機」（localhost）的瀏覽器。
 *
 * - 變數名稱刻意不用 VITE_ 開頭：VITE_* 會被 Vite 送進前端程式，區網上任何載入開發頁面的裝置都拿得到。
 * - 區網裝置（例如用 `npm run dev:lan` 測試的 iPad）請在 App 的「設定」自行輸入金鑰。
 */
function devKeyEndpoint(key: string): Plugin {
  return {
    name: "dev-openrouter-key",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__dev/openrouter-key", (req, res) => {
        const addr = req.socket.remoteAddress ?? "";
        const local = addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
        res.setHeader("Cache-Control", "no-store");
        if (!local || !key) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end(key);
      });
    },
  };
}

/**
 * pdf.js 讀中文 PDF 需要的字型對照檔（cmaps）、標準字型與 wasm（SPEC §12.6）：
 * 開發時直接從 node_modules 提供，打包時一起放進 dist/pdfjs/。
 */
/**
 * pdf.js 的 QuickJS（PDF 內嵌腳本的沙盒，pdf.sandbox 才用；App 只用 getDocument 讀頁面與文字）不複製進 dist：
 * 沒用到的預先編譯元件不放進安裝檔（另一個 AI 第 4 次複查：它的建置版本對不到上游的 commit）
 */
const PDFJS_UNUSED = /quickjs/i;

function pdfjsAssets(): Plugin {
  const dirs = ["cmaps", "standard_fonts", "wasm"];
  const root = resolve(process.cwd(), "node_modules/pdfjs-dist");
  return {
    name: "pdfjs-assets",
    configureServer(server) {
      server.middlewares.use("/pdfjs", (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? "").split("?")[0]).replace(/^\/+/, "");
        const [dir, ...rest] = rel.split("/");
        const file = resolve(root, dir, ...rest);
        if (!dirs.includes(dir) || !file.startsWith(resolve(root, dir)) || !existsSync(file)) return next();
        res.setHeader("Content-Type", file.endsWith(".wasm") ? "application/wasm" : "application/octet-stream");
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const dir of dirs) {
        for (const name of readdirSync(resolve(root, dir))) {
          if (PDFJS_UNUSED.test(name)) continue;
          this.emitFile({ type: "asset", fileName: `pdfjs/${dir}/${name}`, source: readFileSync(resolve(root, dir, name)) });
        }
      }
    },
  };
}

/** 設定「ℹ 關於」顯示的提交編號（GitHub 上的短編號）；不在 git 裡（例如下載的原始碼壓縮檔）就空白 */
function gitCommit(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short=7", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const devKey = env.DEV_OPENROUTER_KEY || "";
  const root = process.cwd();
  // 第三方開源套件清單（設定的「ℹ 關於」）：打包時產生 dist/third-party-licenses.json。
  // tauri build 會設定 TAURI_ENV_PLATFORM（打包桌面版才列 Rust 套件）、TAURI_ENV_TARGET_TRIPLE（只列要打包的平台用到的）
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { version: string };
  const commit = gitCommit();
  const licenses = thirdPartyLicenses({
    root,
    extraDirs: { "pdfjs-dist": ["cmaps", "standard_fonts", "wasm"] },
    skipFiles: PDFJS_UNUSED,
    // 互動網頁的內附套件（SPEC §9.3）：打包成文字放進網頁，不在主程式的模組裡
    always: ["rolldown", ...new Set(Object.values(LIB_ENTRIES).map((e) => e.pkg))],
    manifestPath: resolve(root, "src-tauri/Cargo.toml"),
    targetTriple: process.env.TAURI_ENV_TARGET_TRIPLE || undefined,
    desktop: !!process.env.TAURI_ENV_PLATFORM,
    manualDir: resolve(root, "scripts/licenses"),
    title: `AI-Tutor-Maieutic ${pkg.version}${commit ? `（提交 ${commit}）` : ""}`,
  });
  return {
    plugins: [react(), devKeyEndpoint(devKey), pdfjsAssets(), interactiveLibs(root), licenses.main],
    worker: { plugins: () => [licenses.worker()] },
    resolve: {
      // ELK 排版不打包（2026-11-29 使用者決定）：elkjs（EPL-2.0 OR GPL-3.0）和本程式 GPL-3.0 第 7 條的額外許可不相容；
      // Mermaid 12 預設用 ELK 排版：lib/markdown.ts 初始化時改成 dagre，fixMermaid 也改掉圖表指定的 ELK（src/lib/elkStub.ts）
      alias: [{ find: /^elkjs(\/.*)?$/, replacement: resolve(root, "src/lib/elkStub.ts") }],
    },
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      __APP_COMMIT__: JSON.stringify(commit),
    },
    server: { port: 5183 },
    test: {
      environment: "node",
      include: ["src/**/*.test.ts"],
    },
  };
});
