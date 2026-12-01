// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 全域的連結防護（SPEC §9.4，2026-11-30）：App 裡任何會把視窗導走的連結都擋下，網址（http、https）交給系統瀏覽器。
 * 和全域的拖放防護一樣掛在 window、冒泡階段：有區塊接手（自己 preventDefault，例如白板的連結、對話裡的 #go/ 連結）的照常。
 *
 * 原本白板閱讀模式、對話裡 AI 寫的一般連結沒有攔下，桌面版點了會把整個 App 換成那個網站（相對路徑也會換頁）。
 * 頁內的錨點（#…）、下載用的連結（download）不管。中鍵（auxclick）一樣處理。回傳移除的函式
 */
import { openExternal } from "../platform/openExternal";

export function installLinkGuard(win: Window, open: (url: string) => Promise<void> = openExternal): () => void {
  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented) return;
    if (e.type === "auxclick" && e.button !== 1) return;
    const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!a) return;
    const href = a.getAttribute("href") ?? "";
    if (href.startsWith("#") || a.hasAttribute("download")) return;
    e.preventDefault();
    if (/^https?:\/\//i.test(href)) void open(href).catch(() => undefined);
  };
  win.addEventListener("click", onClick);
  win.addEventListener("auxclick", onClick);
  return () => {
    win.removeEventListener("click", onClick);
    win.removeEventListener("auxclick", onClick);
  };
}
