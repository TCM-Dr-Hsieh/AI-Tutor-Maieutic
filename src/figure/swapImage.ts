// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 圖案視窗的 🪄 微調這張圖：把結果換上去（SPEC §11.4）。
 * 原圖還在這張畫布上才換，圖層順序不變；等 AI 的時候原圖刪掉了就不放（第 66 輪後的審查：找不到原圖時位置 -1 被當成 0，
 * 結果插到最底層，還可以存檔）。batch：換圖算一個復原步驟（圖案視窗在裡面暫停記錄）
 */
import type { FabricObject } from "fabric";

export interface SwapCanvas {
  getObjects(): FabricObject[];
  remove(...objects: FabricObject[]): unknown;
  insertAt(index: number, ...objects: FabricObject[]): unknown;
}

/** 原圖還在不在這張畫布上 */
export function stillOnCanvas(canvas: SwapCanvas, target: FabricObject): boolean {
  return canvas.getObjects().includes(target);
}

/**
 * 載入微調的結果圖、換上去：載入要時間，載入完再看一次這次微調還算數（沒按取消、畫布還是原本那張），
 * 原圖也還在才換（第 66 輪後第 3 次複查：按取消之後，載入比較慢的結果照樣換掉原圖，還能存檔）。
 * prepare：套上原本的位置、大小、標記；cancelled、gone 時畫布不動
 */
export async function placeRefinedImage<T extends FabricObject>(opts: {
  canvas: SwapCanvas;
  target: FabricObject;
  load(): Promise<T>;
  stillValid(): boolean;
  /**
   * 套上位置之前：原圖在多選（全選）裡時先放開，原圖的位置才回到畫布座標
   * （第 66 輪後第 5 次複查：全選時原圖的位置是相對於整組選取範圍，當成畫布座標，結果跑到畫布外）
   */
  release?(): void;
  prepare(next: T): void;
  batch(run: () => void): void;
}): Promise<{ result: "placed"; next: T } | { result: "cancelled" | "gone" }> {
  const next = await opts.load();
  if (!opts.stillValid()) return { result: "cancelled" };
  if (!stillOnCanvas(opts.canvas, opts.target)) return { result: "gone" };
  opts.release?.();
  opts.prepare(next);
  return swapInPlace(opts.canvas, opts.target, next, opts.batch) ? { result: "placed", next } : { result: "gone" };
}

/**
 * 換圖之後要選什麼（第 66 輪後第 6 次複查：舊的微調做完時把選取搶走，使用者後來選的圖不見了）：
 * 原本選的是原圖、包含原圖的多選，或什麼都沒選 → 把原圖換成新圖（多選照樣多選）；選的是別的 → null（不動）
 */
export function selectionAfterSwap(selected: FabricObject[], target: FabricObject, next: FabricObject): FabricObject[] | null {
  if (!selected.length) return [next];
  if (!selected.includes(target)) return null;
  return selected.map((o) => (o === target ? next : o));
}

/** 換上去了回傳 true；原圖已經不在這張畫布上回傳 false（畫布不動） */
export function swapInPlace(canvas: SwapCanvas, target: FabricObject, next: FabricObject, batch: (run: () => void) => void): boolean {
  const idx = canvas.getObjects().indexOf(target);
  if (idx < 0) return false;
  batch(() => {
    canvas.remove(target);
    canvas.insertAt(idx, next);
  });
  return true;
}
