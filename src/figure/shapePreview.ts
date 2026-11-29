// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 拉框畫三角形、多邊形時的預覽（圖案視窗、手寫草稿共用）：拉的時候就畫出實際的形狀。
 * 2026-11-29 手動測試 11.7：原本只畫一個虛線外框，放開才看得到形狀（矩形、圓、曲環拉的時候就看得到）。
 * 預覽和放開後的形狀用同一組頂點（isoTriangle、regularPolygon 都撐滿拉的框）；放開時用拉的框做出可以拖曳頂點的圖形。
 * 按住 Shift 拉的時候畫正的（constrainPoint，SPEC §11.2.4）。
 */
import { Polygon } from "fabric";
import { isoTriangle, regularPolygon, type Box } from "./curves";

export type PolyShapeTool = "triangle" | "polygon";

/** 拉框畫出的三角形、正多邊形的頂點 */
export function dragShapePoints(tool: PolyShapeTool, sides: number, box: Box) {
  return tool === "triangle" ? isoTriangle(box) : regularPolygon(sides, box);
}

/** 拉的框（起點到目前的位置） */
export function dragBox(x0: number, y0: number, p: { x: number; y: number }): Box {
  return { left: Math.min(x0, p.x), top: Math.min(y0, p.y), width: Math.abs(p.x - x0), height: Math.abs(p.y - y0) };
}

/** 拉著畫的工具（圖案視窗、手寫草稿） */
export type DragTool = "line" | "arrow" | "curve" | "rect" | "ellipse" | "triangle" | "polygon" | "loop";

/** 正 n 邊形（第一個頂點朝上，和 regularPolygon 一樣）外框的寬 ÷ 高 */
function regularAspect(n: number): number {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
    xs.push(Math.cos(a));
    ys.push(Math.sin(a));
  }
  return (Math.max(...xs) - Math.min(...xs)) / (Math.max(...ys) - Math.min(...ys));
}

/**
 * 按住 Shift 拉的時候（SPEC §11.2.4）：指標的位置換成畫出正的形狀的位置。
 * - 矩形、圓、曲環：正方形的框；三角形：正三角形（底邊水平）；多邊形：正多邊形（第一個頂點朝上）。
 *   框的大小取拉的寬、高之中較大的（照比例換算），往拉的方向長
 * - 線、箭頭、曲線：只能水平、垂直或 45°，終點是指標在那個方向上最近的位置
 */
export function constrainPoint(tool: DragTool, sides: number, x0: number, y0: number, p: { x: number; y: number }): { x: number; y: number } {
  const dx = p.x - x0;
  const dy = p.y - y0;
  if (tool === "line" || tool === "arrow" || tool === "curve") {
    const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    const ux = Math.cos(ang);
    const uy = Math.sin(ang);
    const t = Math.max(0, dx * ux + dy * uy);
    return { x: x0 + t * ux, y: y0 + t * uy };
  }
  // 框的寬 ÷ 高
  const aspect = tool === "triangle" ? 2 / Math.sqrt(3) : tool === "polygon" ? regularAspect(Math.max(3, Math.round(sides))) : 1;
  const w = Math.max(Math.abs(dx), Math.abs(dy) * aspect);
  const h = w / aspect;
  return { x: x0 + (dx < 0 ? -w : w), y: y0 + (dy < 0 ? -h : h) };
}

/** 按下時的預覽（還沒拉開：每個頂點都在按下的位置） */
export function polyPreview(tool: PolyShapeTool, sides: number, p: { x: number; y: number }, style: { stroke: string; strokeWidth: number }): Polygon {
  return new Polygon(dragShapePoints(tool, sides, { left: p.x, top: p.y, width: 0, height: 0 }), {
    fill: "transparent",
    ...style,
    strokeLineJoin: "round",
    objectCaching: false,
    selectable: false,
    evented: false,
  });
}

/** 拉的時候更新預覽的頂點 */
export function updatePolyPreview(obj: Polygon, tool: PolyShapeTool, sides: number, box: Box): void {
  obj.set({ points: dragShapePoints(tool, sides, box) });
  obj.setBoundingBox(true);
}
