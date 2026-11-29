// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * SVG 圖檔顯示的大小（像素），照 <img> 的規則。四格並排、轉 PNG、圖片原始尺寸、白板播放、匯出都用這一份
 * （第 26 輪審查：原本各自只認純數字和 px，3in × 1in 的圖退回 viewBox，排成錯誤的比例）。純函式。
 * - width、height 都是絕對長度（px、in、cm、mm、Q、pt、pc，沒有單位算 px）→ 照它們
 * - 只有一個 + viewBox → 另一個照 viewBox 的比例
 * - 兩個都沒有（或是百分比等相對長度）→ viewBox 的大小
 * - 再不行 → fallback（只有寬或高時，另一個用 fallback 的）
 */
import { attrValue, isSvgRoot, rootTag } from "./svgTokens";

/** 每個單位幾個像素（CSS：1in = 96px） */
const UNIT_PX: Record<string, number> = { "": 1, px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, pt: 96 / 72, pc: 16 };

/** CSS 的絕對長度 → 像素；百分比、em 等相對長度、0、負數、看不懂的回傳 null。單位不分大小寫，數字和單位之間不能有空白 */
export function absoluteLengthPx(v: string | null | undefined): number | null {
  const m = /^\s*\+?((?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)([a-z]*)\s*$/i.exec(v ?? "");
  const unit = m ? UNIT_PX[m[2].toLowerCase()] : undefined;
  const px = m && unit ? Number(m[1]) * unit : NaN;
  return Number.isFinite(px) && px > 0 ? px : null;
}

export interface SvgSizeAttrs {
  width?: string | null;
  height?: string | null;
  viewBox?: string | null;
}

export function svgIntrinsicSize(a: SvgSizeAttrs, fallback: { width: number; height: number }): { width: number; height: number } {
  const w = absoluteLengthPx(a.width);
  const h = absoluteLengthPx(a.height);
  if (w && h) return { width: w, height: h };
  const vb = (a.viewBox ?? "").trim().split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    const ratio = vb[2] / vb[3];
    if (w) return { width: w, height: w / ratio };
    if (h) return { width: h * ratio, height: h };
    return { width: vb[2], height: vb[3] };
  }
  return { width: w ?? fallback.width, height: h ?? fallback.height };
}

/**
 * SVG 文字的根節點（rootTag：跳過 <?xml?>、<!DOCTYPE>、註解）的大小；根節點不是 SVG 的 <svg>（isSvgRoot：<v:svg> 也算）時用 fallback。
 * 第 27 輪審查：原本找第一個 <svg 字樣、在標籤裡找 width=，註解或其他屬性值裡的尺寸文字被讀成尺寸
 */
export function svgTextSize(svg: string, fallback: { width: number; height: number }): { width: number; height: number } {
  const root = rootTag(svg);
  const attrs = root && isSvgRoot(root) ? root.attrs : [];
  return svgIntrinsicSize({ width: attrValue(attrs, "width"), height: attrValue(attrs, "height"), viewBox: attrValue(attrs, "viewBox") }, fallback);
}

/** 轉成點陣圖時畫布的上限（第 27 輪審查：只有 viewBox="0 0 20000 10000" 的圖原本要求 30000 × 15000 的畫布，約 1.8 GB） */
export const CANVAS_LIMITS = { maxEdge: 8192, maxPixels: 4096 * 4096 };

/** 畫布的大小（整數）：照比例縮到邊長、總像素數都不超過上限；大小不合理時 1 × 1 */
export function fitCanvas(width: number, height: number, limits: { maxEdge: number; maxPixels: number } = CANVAS_LIMITS): { width: number; height: number } {
  if (!(width > 0 && height > 0 && Number.isFinite(width * height))) return { width: 1, height: 1 };
  const k = Math.min(1, limits.maxEdge / width, limits.maxEdge / height, Math.sqrt(limits.maxPixels / (width * height)));
  return { width: Math.max(1, Math.floor(width * k)), height: Math.max(1, Math.floor(height * k)) };
}
