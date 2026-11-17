import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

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

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const devKey = env.DEV_OPENROUTER_KEY || "";
  return {
    plugins: [react(), devKeyEndpoint(devKey)],
    server: { port: 5183 },
    test: {
      environment: "node",
      include: ["src/**/*.test.ts"],
    },
  };
});
