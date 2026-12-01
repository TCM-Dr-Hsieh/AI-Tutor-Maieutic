// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "katex/dist/katex.min.css";
import "./styles.css";
import App from "./app/App";
import AppErrorBoundary from "./app/AppErrorBoundary";
import { installDropGuard } from "./app/dropGuard";
import { installLinkGuard } from "./app/linkGuard";
import { loadSettings } from "./lib/settings";
import { isTauri } from "./lib/secrets";
import { killAllFrames } from "./interactive/frame";
import { watchFrameGuard } from "./platform/frameGuard";
import { applyAppearance } from "./lib/theme";

// 第一次畫面之前就套用色調與字體大小，不會先閃一下預設的色調（SPEC §7.5）
applyAppearance(loadSettings());
// 檔案、連結拖到沒有處理拖放的地方放開：不打開那個檔案或網址（桌面版把拖放交給網頁之後，WebView2 會把整個 App 換掉）
installDropGuard(window);
// 任何會把視窗導走的連結都擋下，網址交給系統瀏覽器（SPEC §9.4）
installLinkGuard(window);
// 互動網頁的原生防護在執行中失效（桌面版，src-tauri/src/frames.rs）：所有正在跑的互動網頁立刻停掉、寫明原因（SPEC §9.3）
if (isTauri()) void watchFrameGuard((message) => killAllFrames(message)).catch(() => undefined);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* 沒預料到的畫面錯誤顯示說明與「重新載入」，不是整個白畫面 */}
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
