// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 方向鍵微調（SPEC §11.2.5）：圖案視窗、手寫草稿共用。
 *
 * - 方向鍵移 1 個畫布單位，按住 Shift 移 10；Ctrl、⌘、Alt 加方向鍵不處理。照畫布單位算，和畫面放大幾倍無關。
 * - 選到的東西都可以移（多選也是）；正在打字的文字、滑鼠拖曳到一半時不移。焦點在輸入的地方（輸入框、下拉選單、公式編輯器）時呼叫端不處理。
 * - 選了一個節點時只移那個點（照畫布上看到的方向，圖形轉過、拉長過也一樣）。
 * - 復原步驟由呼叫端處理（圖案視窗：按住不放、或 2 秒內連點的算一步；NUDGE_MERGE_MS）。
 */
import type { Canvas } from "fabric";
import { canvasPointOf, WbPoly } from "./shapes";
import { placePoly } from "./regularize";

const STEP = 1;
const BIG_STEP = 10;

/** 方向鍵 → 位移（畫布單位；畫面的上是 y 變小）；不是方向鍵，或按著 Ctrl、⌘、Alt 時是 null */
export function nudgeDelta(e: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey">): { dx: number; dy: number } | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  const s = e.shiftKey ? BIG_STEP : STEP;
  switch (e.key) {
    case "ArrowLeft":
      return { dx: -s, dy: 0 };
    case "ArrowRight":
      return { dx: s, dy: 0 };
    case "ArrowUp":
      return { dx: 0, dy: -s };
    case "ArrowDown":
      return { dx: 0, dy: s };
    default:
      return null;
  }
}

/** 兩次按之間不到這麼久（毫秒）算連點：合成一個復原步驟（2026-11-30 使用者） */
export const NUDGE_MERGE_MS = 2000;

/** 鍵盤事件的目標是輸入的地方（輸入框、文字框、下拉選單、公式編輯器、可以編輯的區塊）：方向鍵是它們自己的 */
export function typingTarget(t: EventTarget | null): boolean {
  const el = t as (Element & { isContentEditable?: boolean }) | null;
  if (!el || typeof el.closest !== "function") return false;
  return !!el.closest("input,textarea,select,math-field") || !!el.isContentEditable || !!el.closest('[contenteditable="true"],[contenteditable=""]');
}

/** 移動選到的東西（選了節點時只移那個點）；回傳有沒有移 */
export function nudgeSelection(canvas: Canvas, dx: number, dy: number): boolean {
  const o = canvas.getActiveObject() as (ReturnType<Canvas["getActiveObject"]> & { isEditing?: boolean }) | undefined;
  if (!o || o.isEditing) return false;
  // 滑鼠拖曳到一半：Fabric 下一次移動會照指標的位置重設，這一下會不見（子 agent 複查）
  if ((canvas as unknown as { _currentTransform?: unknown })._currentTransform) return false;
  if (o instanceof WbPoly && o.activeNode >= 0 && o.activeNode < o.points.length) {
    const pts = o.points.map((_, i) => {
      const p = canvasPointOf(o, i);
      return { x: p.x, y: p.y };
    });
    pts[o.activeNode] = { x: pts[o.activeNode].x + dx, y: pts[o.activeNode].y + dy };
    return placePoly(o, pts);
  }
  o.set({ left: (o.left ?? 0) + dx, top: (o.top ?? 0) + dy });
  o.setCoords();
  return true;
}
