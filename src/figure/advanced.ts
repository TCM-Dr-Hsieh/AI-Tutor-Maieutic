// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 進階繪圖功能（SPEC §12.10；SVG 片段見 §11.7）：用到時要先讀「進階繪圖指引」。一般的圖（點、線段、多邊形、圓、函數、隱函數、不等式、
 * 參數式、文字、樣式、色票）不用讀。
 */
const TYPES_3D = new Set(["point3d", "segment3d", "polygon3d", "surface", "curve3d"]);

/** spec 用到哪些進階功能（說明用的名稱）；沒有時是空的 */
export function advancedFeatures(spec: unknown): string[] {
  const s = spec as Record<string, unknown> | null;
  if (!s || typeof s !== "object") return [];
  const out = new Set<string>();
  if (s.axes3d) out.add("3D（axes3d）");
  if (s.view3d) out.add("3D（view3d）");
  for (const el of Array.isArray(s.elements) ? s.elements : []) {
    const e = el as Record<string, unknown> | null;
    if (!e || typeof e !== "object") continue;
    const type = String(e.type ?? "");
    if (TYPES_3D.has(type)) out.add(`3D（${type}）`);
    if (e.curve === true || (Array.isArray(e.curve) && e.curve.some(Boolean))) out.add("混合曲線（curve）");
    if (Array.isArray(e.corners) && e.corners.length) out.add("混合曲線（corners）");
    if (Array.isArray(e.smooth) && e.smooth.length) out.add("混合曲線（smooth）");
    if (type === "polyline" && e.arc === true) out.add("混合曲線（arc）");
    const fill = (e.style as Record<string, unknown> | undefined)?.fill;
    if (fill && typeof fill === "object") out.add("漸層填色");
    if (type === "svg") out.add("SVG 片段（svg）");
  }
  return [...out];
}
