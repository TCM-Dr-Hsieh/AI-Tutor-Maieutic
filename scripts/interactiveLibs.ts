// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 互動網頁的內附套件（SPEC §9.3）：每個套件打包成一個壓縮過的 ES module 文字，App 放進隔離 iframe 的 import map。
 *
 * - 虛擬模組 `virtual:interactive-lib/<編號>` 匯出 `default`（程式碼文字）與 `css`（要一起放進網頁的樣式，沒有是空字串）。
 *   App 用 `import()` 載入，只有用到時才下載那一塊。
 * - 用 Vite 自己的 build（lib 模式、不寫檔）打包：three 的附加元件 import 的 "three" 留在外面，由同一張 import map 對到。
 * - 授權：這些套件的程式碼不在 App 主程式的模組裡，所以由 vite.config.ts 的 `always` 列入「ℹ 關於」。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { build, minify, type Plugin, type Rollup } from "vite";
import { INTERACTIVE_LIB_IDS, type InteractiveLibId } from "../src/interactive/libIds.ts";

interface LibEntry {
  /** 套件名稱（授權聲明、「ℹ 關於」） */
  pkg: string;
  /** 打包的進入點（ES module 原始碼） */
  entry: string;
  /** 留在外面的 import */
  external?: string[];
  /** 一起放進網頁的樣式（node_modules 裡的路徑） */
  css?: string;
}

const MATTER_NAMES = ["Engine", "Render", "Runner", "Bodies", "Body", "Composite", "Composites", "Constraint", "Mouse", "MouseConstraint", "Events", "World", "Vector", "Vertices", "Common", "Query", "Sleeping", "Detector", "Collision", "Bounds", "Axes"];

export const LIB_ENTRIES: Record<InteractiveLibId, LibEntry> = {
  three: { pkg: "three", entry: `export * from "three";` },
  "three-orbit": { pkg: "three", entry: `export * from "three/examples/jsm/controls/OrbitControls.js";`, external: ["three"] },
  "three-css2d": { pkg: "three", entry: `export * from "three/examples/jsm/renderers/CSS2DRenderer.js";`, external: ["three"] },
  cannon: { pkg: "cannon-es", entry: `export * from "cannon-es";` },
  // CommonJS 套件：預設匯出整個 Matter，也可以 import { Engine } from "matter-js"
  matter: { pkg: "matter-js", entry: `import M from "matter-js";\nexport default M;\nexport const { ${MATTER_NAMES.join(", ")} } = M;` },
  jsxgraph: { pkg: "jsxgraph", entry: `export * from "jsxgraph";\nexport { default } from "jsxgraph";`, css: "node_modules/jsxgraph/distrib/jsxgraph.css" },
  "3dmol": { pkg: "3dmol", entry: `import M from "3dmol";\nexport default M;\nexport const createViewer = M.createViewer;` },
  // 網頁裡的公式用 MathML 輸出：不需要 KaTeX 的字型檔（隔離的 iframe 讀不到 App 的檔案）
  katex: {
    pkg: "katex",
    entry: [
      `import k from "katex";`,
      `const opt = (o) => ({ output: "mathml", ...(o || {}) });`,
      `const katex = { ...k, render: (tex, el, o) => k.render(tex, el, opt(o)), renderToString: (tex, o) => k.renderToString(tex, opt(o)) };`,
      `export default katex;`,
      `export const render = katex.render, renderToString = katex.renderToString;`,
    ].join("\n"),
  },
};

const PREFIX = "virtual:interactive-lib/";

/** 打包一個套件（壓縮過的 ES module 文字） */
export async function bundleLib(root: string, id: InteractiveLibId): Promise<string> {
  const lib = LIB_ENTRIES[id];
  // lib 模式把進入點換成 root 底下的絕對路徑：照檔名認，再換成虛擬模組
  const entryFile = "__interactive-entry__.js";
  const entryId = "\0interactive-entry";
  const isEntry = (s: string) => s === entryId || s === entryFile || s.replace(/\\/g, "/").endsWith(`/${entryFile}`);
  const out = (await build({
    configFile: false,
    root,
    logLevel: "silent",
    plugins: [
      {
        name: "interactive-entry",
        resolveId: (s) => (isEntry(s) ? entryId : null),
        load: (s) => (s === entryId ? lib.entry : null),
      },
    ],
    build: {
      write: false,
      minify: true,
      emptyOutDir: false,
      copyPublicDir: false,
      reportCompressedSize: false,
      lib: { entry: entryFile, formats: ["es"], fileName: () => "lib.js" },
      rollupOptions: { external: lib.external ?? [], output: { codeSplitting: false } as Rollup.OutputOptions },
    },
  })) as Rollup.RollupOutput | Rollup.RollupOutput[];
  const outputs = Array.isArray(out) ? out : [out];
  const chunks = outputs.flatMap((o) => o.output).filter((c): c is Rollup.OutputChunk => c.type === "chunk");
  if (chunks.length !== 1) throw new Error(`互動網頁的套件 ${id} 打包成 ${chunks.length} 個檔案（應該是 1 個）`);
  // lib 模式的 ES 輸出不壓縮空白：另外壓一次
  const min = await minify(`${id}.js`, chunks[0].code, { module: true, compress: true, mangle: { toplevel: true } });
  if (min.errors.length) throw new Error(`互動網頁的套件 ${id} 壓縮失敗：${min.errors.map((e) => e.message).join("；")}`);
  // 最前面寫上套件、版本、授權（打包時拿掉了原本的註解；匯出的網頁也帶著這段程式）
  const pj = JSON.parse(readFileSync(resolve(root, "node_modules", lib.pkg, "package.json"), "utf8")) as { version?: string; license?: string; homepage?: string };
  const header = `/*! ${lib.pkg} ${pj.version ?? ""} | ${pj.license ?? ""} License | ${pj.homepage ?? `https://www.npmjs.com/package/${lib.pkg}`} */`;
  return `${header}\n${min.code}`;
}

export function interactiveLibs(root: string): Plugin {
  const cache = new Map<string, Promise<string>>();
  return {
    name: "interactive-libs",
    resolveId(source) {
      if (!source.startsWith(PREFIX)) return null;
      const id = source.slice(PREFIX.length);
      return (INTERACTIVE_LIB_IDS as readonly string[]).includes(id) ? `\0${source}` : null;
    },
    load(resolved) {
      if (!resolved.startsWith(`\0${PREFIX}`)) return null;
      const id = resolved.slice(PREFIX.length + 1) as InteractiveLibId;
      let job = cache.get(id);
      if (!job) {
        job = bundleLib(root, id).then((code) => {
          const css = LIB_ENTRIES[id].css ? readFileSync(resolve(root, LIB_ENTRIES[id].css!), "utf8") : "";
          return `export default ${JSON.stringify(code)};\nexport const css = ${JSON.stringify(css)};\n`;
        });
        job.catch(() => cache.delete(id));
        cache.set(id, job);
      }
      return job;
    },
  };
}
