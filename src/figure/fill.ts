// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 封閉圖形的填色與框線（SPEC §11.2、§12.6）：圖案視窗與手寫草稿共用。
 *
 * - 可以填色的：矩形（含平行四邊形）、圓／橢圓、三角形、多邊形、曲環（封閉的 WbPoly）。
 *   線、曲線、箭頭、手繪筆跡不能填色。
 * - 填色 = 顏色＋濃淡（淡 25%、中 50%、深 75%、實 100%），存成 rgba(...)；匯出 SVG 時是 fill＋fill-opacity。
 * - 無框線：不畫框線（stroke = null）。沒有填色的圖形不能無框線（整個看不見）：拿掉填色時框線自動回來。
 *   選線的顏色時框線也會回來（Fabric 的 stroke 就是框線的顏色）。
 */
import { Ellipse, Rect, type FabricObject } from "fabric";
import { WbPoly } from "./shapes";

export const FILL_LEVELS: ReadonlyArray<{ alpha: number; label: string }> = [
  { alpha: 0.25, label: "淡" },
  { alpha: 0.5, label: "中" },
  { alpha: 0.75, label: "深" },
  { alpha: 1, label: "實" },
];
export const DEFAULT_FILL_ALPHA = 0.25;

export interface FillChoice {
  /** #rrggbb */
  color: string;
  /** 0～1 */
  alpha: number;
}

/** 填色的狀態（選取工具列、填色那一組按鈕用） */
export interface FillState {
  /** 選到幾個可以填色的圖形 */
  count: number;
  fill: FillChoice | null;
  outline: boolean;
}

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

/** 最接近的濃淡（存檔裡的 alpha 不一定剛好是四種之一） */
export function nearestLevel(alpha: number): number {
  return FILL_LEVELS.reduce((best, l) => (Math.abs(l.alpha - alpha) < Math.abs(best - alpha) ? l.alpha : best), FILL_LEVELS[0].alpha);
}

export function fillString(c: FillChoice): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c.color.trim());
  if (!m) return c.color;
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16));
  return `rgba(${r},${g},${b},${Math.round(c.alpha * 100) / 100})`;
}

/** Fabric 的 fill → 填色；沒有填色（透明、空字串、alpha 0）回傳 null */
export function parseFill(fill: unknown): FillChoice | null {
  if (typeof fill !== "string") return null;
  const s = fill.trim().toLowerCase();
  if (!s || s === "transparent" || s === "none") return null;
  const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(s);
  if (rgba) {
    const alpha = rgba[4] == null ? 1 : Number(rgba[4]);
    if (!(alpha > 0)) return null;
    return { color: `#${hex2(Number(rgba[1]))}${hex2(Number(rgba[2]))}${hex2(Number(rgba[3]))}`, alpha };
  }
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
    return { color: `#${h}`, alpha: 1 };
  }
  return null;
}

/** 可以填色的圖形 */
export function isFillable(o: FabricObject): boolean {
  return (o instanceof WbPoly && o.closed) || o instanceof Rect || o instanceof Ellipse;
}

/** 目前選到的可以填色的圖形的狀態（看第一個）；沒有可以填色的回傳 null */
export function fillState(objs: FabricObject[]): FillState | null {
  const list = objs.filter(isFillable);
  if (!list.length) return null;
  const first = list[0];
  return { count: list.length, fill: parseFill(first.fill), outline: !!first.stroke };
}

/**
 * 套用填色（null：不填色）。拿掉填色時，沒有框線的圖形把框線加回來（用 outlineColor），不然會看不見。
 * 回傳有沒有改到東西
 */
export function applyFill(objs: FabricObject[], choice: FillChoice | null, outlineColor: string): boolean {
  let changed = false;
  for (const o of objs.filter(isFillable)) {
    o.set({ fill: choice ? fillString(choice) : "transparent" });
    if (!choice && !o.stroke) o.set({ stroke: outlineColor });
    changed = true;
  }
  return changed;
}

/** 只改濃淡：有填色的圖形換成新的 alpha（顏色不變），沒有填色的不動 */
export function applyFillAlpha(objs: FabricObject[], alpha: number): boolean {
  let changed = false;
  for (const o of objs.filter(isFillable)) {
    const f = parseFill(o.fill);
    if (!f) continue;
    o.set({ fill: fillString({ color: f.color, alpha }) });
    changed = true;
  }
  return changed;
}

/** 框線開關：關掉只對有填色的圖形有作用（沒有填色的關掉會看不見）；打開時用 color */
export function applyOutline(objs: FabricObject[], on: boolean, color: string): boolean {
  let changed = false;
  for (const o of objs.filter(isFillable)) {
    if (on && !o.stroke) {
      o.set({ stroke: color });
      changed = true;
    } else if (!on && o.stroke && parseFill(o.fill)) {
      o.set({ stroke: null });
      changed = true;
    }
  }
  return changed;
}

/** 新畫的封閉圖形套上目前的填色、框線設定（沒有填色時一定有框線） */
export function shapeStyle(fill: FillChoice | null, outline: boolean, color: string): { fill: string; stroke: string | null } {
  return { fill: fill ? fillString(fill) : "transparent", stroke: fill && !outline ? null : color };
}
