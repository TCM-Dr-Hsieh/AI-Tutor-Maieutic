// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板的內容區大小變了就請 CodeMirror 重新量（2026-11-26 程式複查）。
 *
 * CodeMirror 只在 DOM 有變動、捲動框的大小變了、捲動或編輯時才重新量每一行的高度。改字級（`--font-scale`，
 * 設定的「外觀」）時整個白板的字、紅筆旁註都變大或變小，DOM 沒有變動；字變小時捲動框的大小也可能不變，
 * 它記的行座標就停在舊的字級，點擊點錯行、左邊的來源標記也歪掉（實測：從「大」改回「中」，第 25 行偏了 107px）。
 * 預覽區塊另外有自己的尺寸監聽（livePreview.ts 的 outerBlock）；這個監聽涵蓋一般的文字行與紅筆旁註。
 */
import { ViewPlugin, type EditorView } from "@codemirror/view";

export const remeasureOnResize = ViewPlugin.fromClass(
  class {
    readonly observer: ResizeObserver | null;
    constructor(view: EditorView) {
      this.observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => view.requestMeasure()) : null;
      this.observer?.observe(view.contentDOM);
    }
    destroy() {
      this.observer?.disconnect();
    }
  },
);
