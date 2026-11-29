// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 圖案視窗存檔時裁掉空白邊（SPEC §11.2）：把畫布畫成圖片，找出「不是白色、也不是透明」的像素範圍，
 * 再加一點留白。用像素判斷，箭頭、圓弧、文字、陰影，以及 AI 圖本身的白邊都一起算進去。
 */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TrimOptions {
  /** 每個畫布單位對應幾個像素（高解析度螢幕上畫出來的圖比畫布大） */
  scale?: number;
  /** 內容外面留的空白（畫布單位） */
  margin?: number;
  /** RGB 都高於這個值就當成白色 */
  white?: number;
  /** 裁切後最小的寬、高（畫布單位） */
  minSize?: number;
}

/**
 * data 是畫布畫出來的 RGBA 像素（寬 w、高 h 像素）。回傳內容範圍（畫布單位，已加上留白、不超出畫布）；
 * 沒有任何內容時回傳 null。
 */
export function contentBox(data: ArrayLike<number>, w: number, h: number, opts: TrimOptions = {}): Box | null {
  const scale = opts.scale ?? 1;
  const margin = opts.margin ?? 12;
  const white = opts.white ?? 245;
  const minSize = opts.minSize ?? 24;
  const ink = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    return data[i + 3] > 8 && (data[i] < white || data[i + 1] < white || data[i + 2] < white);
  };
  const rowHasInk = (y: number) => {
    for (let x = 0; x < w; x++) if (ink(x, y)) return true;
    return false;
  };
  let top = 0;
  while (top < h && !rowHasInk(top)) top++;
  if (top === h) return null;
  let bottom = h - 1;
  while (bottom > top && !rowHasInk(bottom)) bottom--;
  const colHasInk = (x: number) => {
    for (let y = top; y <= bottom; y++) if (ink(x, y)) return true;
    return false;
  };
  let left = 0;
  while (left < w && !colHasInk(left)) left++;
  let right = w - 1;
  while (right > left && !colHasInk(right)) right--;

  const W = w / scale;
  const H = h / scale;
  let x1 = Math.max(0, Math.floor(left / scale - margin));
  let y1 = Math.max(0, Math.floor(top / scale - margin));
  let x2 = Math.min(W, Math.ceil((right + 1) / scale + margin));
  let y2 = Math.min(H, Math.ceil((bottom + 1) / scale + margin));
  // 太小的內容（例如一個點）至少留一點範圍，置中擴大
  const grow = (a: number, b: number, max: number): [number, number] => {
    if (b - a >= minSize) return [a, b];
    const c = (a + b) / 2;
    const lo = Math.max(0, Math.min(max - minSize, Math.round(c - minSize / 2)));
    return [lo, Math.min(max, lo + minSize)];
  };
  [x1, x2] = grow(x1, x2, W);
  [y1, y2] = grow(y1, y2, H);
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}
