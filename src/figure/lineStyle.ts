// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 線型與線寬（SPEC §11.2.4）：圖案視窗、手寫草稿共用（虛線的長度在 dash.ts，和 AI 的繪圖 DSL 共用）。
 *
 * - 存成 Fabric 的 strokeDashArray（存檔、SVG 都保留），不另外存線型：從每段和間隔的比例判斷。
 * - 可以改線型、線寬的：線、曲線、三角形、多邊形、曲環（WbPoly）、矩形、圓。筆跡、文字、圖片不行。
 * - 改線寬時，是虛線的照新的線寬重算。
 */
import { Ellipse, Rect, type FabricObject } from "fabric";
import { WbPoly } from "./shapes";
import { dashArray, dashKindOf, type DashKind } from "./dash";

export { DASH_OPTIONS, dashArray, dashKindOf, type DashKind } from "./dash";

/** 可以改線型、線寬的圖形 */
export function isStrokeShape(o: unknown): o is FabricObject {
  return o instanceof WbPoly || o instanceof Rect || o instanceof Ellipse;
}

const roundCap = (o: FabricObject) => o.strokeLineCap === "round";
const sameDash = (a: unknown, b: number[] | null) => (Array.isArray(a) && a.length ? JSON.stringify(a) === JSON.stringify(b) : b === null);

export interface StrokeState {
  /** 選到幾個可以改線型的圖形 */
  count: number;
  width: number;
  dash: DashKind;
}

/** 選到的圖形的線寬、線型（看第一個）；沒有可以改的圖形時是 null */
export function strokeState(objs: FabricObject[]): StrokeState | null {
  const list = objs.filter(isStrokeShape);
  if (!list.length) return null;
  const first = list[0];
  return { count: list.length, width: first.strokeWidth ?? 1, dash: dashKindOf(first.strokeDashArray) };
}

/** 套用線型；回傳有沒有改到東西 */
export function applyDash(objs: FabricObject[], kind: DashKind): boolean {
  let changed = false;
  for (const o of objs.filter(isStrokeShape)) {
    const next = dashArray(kind, o.strokeWidth ?? 1, roundCap(o));
    if (sameDash(o.strokeDashArray, next)) continue;
    o.set({ strokeDashArray: next });
    o.dirty = true;
    changed = true;
  }
  return changed;
}

/**
 * 套用線寬（是虛線的照新的線寬重算）；回傳有沒有改到東西。
 * 中心不動：App 的矩形、橢圓用左上角當原點，Fabric 固定的是含線寬的外框左上角，不扶正會往右下跑線寬差的一半
 * （第 1 輪複查）。用相對的中心，在多選裡也對
 */
export function applyWidth(objs: FabricObject[], width: number): boolean {
  let changed = false;
  for (const o of objs.filter(isStrokeShape)) {
    if (o.strokeWidth === width) continue;
    const kind = dashKindOf(o.strokeDashArray);
    const center = o.getRelativeCenterPoint();
    o.set({ strokeWidth: width, strokeDashArray: dashArray(kind, width, roundCap(o)) });
    o.setPositionByOrigin(center, "center", "center");
    o.setCoords();
    o.dirty = true;
    changed = true;
  }
  return changed;
}
