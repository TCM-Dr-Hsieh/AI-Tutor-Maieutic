// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 真的截螢幕（SPEC §9.3「AI 試玩與截圖」，桌面版）：截 App 視窗裡的一塊（CSS 像素），回傳 PNG 的 data 網址。
 * Rust 的 capture_region（src-tauri/src/capture.rs，WebView2 的 DevTools Page.captureScreenshot）。瀏覽器版沒有：null
 */
import { invoke } from "@tauri-apps/api/core";

export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const desktop = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** 桌面版才有；瀏覽器版是 null */
export function realCaptureFn(): ((rect: CaptureRect) => Promise<string>) | null {
  if (!desktop()) return null;
  return async (rect) => {
    // DevTools 的範圍是文件的座標：加上捲動的位移（App 的頁面平常不捲動）
    const r = { x: Math.max(0, rect.x + window.scrollX), y: Math.max(0, rect.y + window.scrollY), width: Math.max(1, rect.width), height: Math.max(1, rect.height) };
    const b64 = await invoke<string>("capture_region", r);
    return `data:image/png;base64,${b64}`;
  };
}
