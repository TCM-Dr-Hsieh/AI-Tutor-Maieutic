/**
 * 桌面版視窗的設定（src-tauri/tauri.conf.json）：
 * - 拖放交給網頁處理（dragDropEnabled: false）。Tauri 2 預設開啟原生的拖放，Windows 上網頁就收不到檔案的拖放事件：
 *   白板（影片、圖片、PDF）、對話框的附件、快速學習的共用資源都拖不進去，只能 Ctrl+V 貼上
 *   （2026-11-28 使用者手動測試 7.4、8.7；瀏覽器開發模式沒有 Tauri，所以一直正常）。程式裡沒有用到 Tauri 的拖放事件。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const conf = JSON.parse(readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url), "utf8")) as {
  app: { windows: Array<{ label?: string; dragDropEnabled?: boolean }> };
};

describe("桌面版視窗", () => {
  it("每個視窗都把檔案的拖放交給網頁（關掉 Tauri 原生的拖放）", () => {
    expect(conf.app.windows.length).toBeGreaterThan(0);
    for (const w of conf.app.windows) expect(w.dragDropEnabled).toBe(false);
  });
});
