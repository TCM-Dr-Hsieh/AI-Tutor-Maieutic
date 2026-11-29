// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 拉框畫三角形、多邊形時的預覽（圖案視窗、手寫草稿共用）：拉的時候就畫出實際的形狀。
 * 2026-11-29 手動測試 11.7：原本只畫一個虛線外框，放開才看得到形狀（矩形、圓、曲環拉的時候就看得到）。
 * 預覽和放開後的形狀用同一組頂點（isoTriangle、regularPolygon 都撐滿拉的框）；放開時用拉的框做出可以拖曳頂點的圖形。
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
