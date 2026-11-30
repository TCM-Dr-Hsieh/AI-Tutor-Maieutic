// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 一鍵變正（SPEC §11.2.4）：圖案視窗、手寫草稿的選取工具列共用。
 *
 * - 矩形、平行四邊形 → 正方形（斜度歸零，邊長取寬和高的平均）；圓／橢圓 → 正圓（直徑取平均）
 * - 三角形 → 正三角形、直角（最接近 90° 的角）、等腰（兩邊最接近等長的頂點）
 * - 多邊形、曲環 → 正多邊形（點排成正多邊形，每一段、每個點的設定不變）；兩點的直線 → 水平、垂直或 45°
 * - 正多邊形用最接近原本頂點的那一個（最小平方法：中心是頂點的平均，大小、方向照原本的，頂點的順序不變）；
 *   方向和「有一邊水平」只差 10° 以內時順便擺正
 * - 照畫布上看到的樣子算（轉過、拉長過的也一樣）
 */
import { Ellipse, Rect, type FabricObject } from "fabric";
import { canvasPointOf, setPath, toPolyPlane, WbPoly } from "./shapes";
import type { P } from "./curves";

export type RegularAction = "square" | "circle" | "equilateral" | "right" | "isosceles" | "polygon" | "straighten";

export const REGULAR_LABELS: Record<RegularAction, { label: string; title: string }> = {
  square: { label: "□ 變正方形", title: "變成正方形：斜度歸零，邊長取寬和高的平均，中心不動" },
  circle: { label: "○ 變正圓", title: "變成正圓：直徑取寬和高的平均，中心不動" },
  equilateral: { label: "△ 正三角形", title: "變成正三角形：最接近原本的那一個，中心不動" },
  right: { label: "⊿ 直角", title: "最接近 90° 的角改成剛好 90°（只移動那個頂點）" },
  isosceles: { label: "等腰", title: "兩邊長度最接近的那個頂點移到對邊的垂直平分線上，變成等腰三角形" },
  polygon: { label: "⬠ 變正多邊形", title: "頂點排成正多邊形（最接近原本的那一個，中心不動）；每一段的直線／曲線不變，曲環會變得很接近正圓" },
  straighten: { label: "↔ 擺正", title: "轉到最接近的水平、垂直或 45°（中點和長度不變）" },
};

/** 方向和「有一邊水平」只差這個角度（度）以內時順便擺正 */
export const SNAP_DEG = 10;
/** 每個頂點移動不到這個距離：本來就是正的，不算修改 */
const SAME = 0.01;

const DEG = Math.PI / 180;
const rotateAbout = (p: P, c: P, a: number): P => ({
  x: c.x + (p.x - c.x) * Math.cos(a) - (p.y - c.y) * Math.sin(a),
  y: c.y + (p.x - c.x) * Math.sin(a) + (p.y - c.y) * Math.cos(a),
});

/** 角度（度）差 step 的倍數 within 度以內時，改成那個倍數；其他照原本 */
export function snapAngle(deg: number, step: number, within: number): number {
  const near = Math.round(deg / step) * step + 0; // + 0：-0 換成 0
  return Math.abs(deg - near) <= within ? near : deg;
}

/** 有一邊差一點水平（within 度以內）時，繞著中心轉到剛好水平 */
function snapSideLevel(pts: P[], c: P, within: number): P[] {
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const deg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    // 和水平差幾度（-90～90）
    const d = ((((deg + 90) % 180) + 180) % 180) - 90;
    if (Math.abs(d) < Math.abs(best)) best = d;
  }
  return Math.abs(best) <= within && best !== 0 ? pts.map((p) => rotateAbout(p, c, -best * DEG)) : pts;
}

/**
 * 最接近的正多邊形（點數、順序、繞的方向照原本）：中心是頂點的平均，半徑與方向用最小平方法。
 * snapDeg：有一邊差這麼多度以內就擺成水平（0：不擺正）
 */
export function fitRegular(points: P[], snapDeg = SNAP_DEG): P[] {
  const n = points.length;
  if (n < 3) return points.map((p) => ({ ...p }));
  const c = { x: points.reduce((s, p) => s + p.x, 0) / n, y: points.reduce((s, p) => s + p.y, 0) / n };
  let area = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    area += a.x * b.y - b.x * a.y;
  }
  const dir = area >= 0 ? 1 : -1;
  // 樣板第 i 點在角度 dir·2πi/n；找旋轉 θ 與半徑 r，讓 c + r·(cos(θ+φi), sin(θ+φi)) 最接近原本的點
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < n; i++) {
    const phi = (dir * 2 * Math.PI * i) / n;
    const e = { x: Math.cos(phi), y: Math.sin(phi) };
    const w = { x: points[i].x - c.x, y: points[i].y - c.y };
    sa += e.x * w.x + e.y * w.y;
    sb += e.x * w.y - e.y * w.x;
  }
  const r = Math.hypot(sa, sb) / n;
  if (!(r > 1e-9)) return points.map((p) => ({ ...p }));
  const theta = Math.atan2(sb, sa);
  const out = Array.from({ length: n }, (_, i) => {
    const a = theta + (dir * 2 * Math.PI * i) / n;
    return { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) };
  });
  return snapDeg > 0 ? snapSideLevel(out, c, snapDeg) : out;
}

/** 三點共線（高不到最長邊的百萬分之一）：直角、等腰沒有意義，不改（第 1 輪複查：原本會讓兩個頂點重疊） */
function collinear(p: P[]): boolean {
  const area = Math.abs((p[1].x - p[0].x) * (p[2].y - p[0].y) - (p[2].x - p[0].x) * (p[1].y - p[0].y));
  const longest = Math.max(...p.map((a, i) => Math.hypot(p[(i + 1) % 3].x - a.x, p[(i + 1) % 3].y - a.y)));
  return !(area > 1e-6 * longest * longest);
}

/** 頂點 i 的角度（弧度） */
function cornerAngle(pts: P[], i: number): number {
  const v = pts[i];
  const a = pts[(i + 1) % 3];
  const b = pts[(i + 2) % 3];
  const u = { x: a.x - v.x, y: a.y - v.y };
  const w = { x: b.x - v.x, y: b.y - v.y };
  const len = Math.hypot(u.x, u.y) * Math.hypot(w.x, w.y);
  return len > 0 ? Math.acos(Math.max(-1, Math.min(1, (u.x * w.x + u.y * w.y) / len))) : 0;
}

/** 直角三角形：最接近 90° 的那個角改成剛好 90°，只移動那個頂點（移到以對邊為直徑的圓上最近的位置） */
export function rightAngle(points: P[]): P[] {
  const pts = points.map((p) => ({ ...p }));
  if (pts.length !== 3 || collinear(pts)) return pts;
  let i = 0;
  for (let k = 1; k < 3; k++) if (Math.abs(cornerAngle(pts, k) - Math.PI / 2) < Math.abs(cornerAngle(pts, i) - Math.PI / 2)) i = k;
  const a = pts[(i + 1) % 3];
  const b = pts[(i + 2) % 3];
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const r = Math.hypot(b.x - a.x, b.y - a.y) / 2;
  if (!(r > 0)) return pts;
  const v = pts[i];
  let d = { x: v.x - m.x, y: v.y - m.y };
  let len = Math.hypot(d.x, d.y);
  if (len < 1e-9) {
    // 頂點剛好在對邊中點：往對邊的垂直方向
    d = { x: -(b.y - a.y), y: b.x - a.x };
    len = Math.hypot(d.x, d.y);
  }
  pts[i] = { x: m.x + (d.x / len) * r, y: m.y + (d.y / len) * r };
  return pts;
}

/** 等腰三角形：兩邊長度最接近的那個頂點（兩邊的比例最接近 1），移到對邊的垂直平分線上最近的位置 */
export function isosceles(points: P[]): P[] {
  const pts = points.map((p) => ({ ...p }));
  if (pts.length !== 3 || collinear(pts)) return pts;
  const ratio = (k: number) => {
    const v = pts[k];
    const x = Math.hypot(pts[(k + 1) % 3].x - v.x, pts[(k + 1) % 3].y - v.y);
    const y = Math.hypot(pts[(k + 2) % 3].x - v.x, pts[(k + 2) % 3].y - v.y);
    return Math.max(x, y) > 0 ? Math.min(x, y) / Math.max(x, y) : 0;
  };
  let i = 0;
  for (let k = 1; k < 3; k++) if (ratio(k) > ratio(i)) i = k;
  const a = pts[(i + 1) % 3];
  const b = pts[(i + 2) % 3];
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(len > 0)) return pts;
  const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const v = pts[i];
  const t = (v.x - m.x) * u.x + (v.y - m.y) * u.y;
  pts[i] = { x: v.x - t * u.x, y: v.y - t * u.y };
  return pts;
}

/** 兩點的線擺正：轉到最接近的 0°、45°、90°……，中點、長度、方向（起點到終點）不變 */
export function straighten(a: P, b: P): [P, P] {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(len > 0)) return [{ ...a }, { ...b }];
  const ang = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 4)) * (Math.PI / 4);
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const h = { x: (Math.cos(ang) * len) / 2, y: (Math.sin(ang) * len) / 2 };
  return [
    { x: m.x - h.x, y: m.y - h.y },
    { x: m.x + h.x, y: m.y + h.y },
  ];
}

/**
 * 這個圖形有哪些變正的按鈕（沒有時是空的）。封閉的圖形照形狀，不照當初用哪個工具畫（另一個 AI 複查）：
 * 三個頂點、三邊都是直線的（三角形，或刪到剩三個頂點的多邊形）有正三角形、直角、等腰；
 * 有曲線邊的（三點的曲環、把一邊改成曲線的三角形）輪廓看不出直角、等腰，和多邊形、曲環一樣是「變正多邊形」（第 2 次）
 */
export function regularActions(o: FabricObject | null | undefined): RegularAction[] {
  if (o instanceof WbPoly) {
    if (o.closed) {
      if (o.points.length === 3 && o.segs.every((s) => s === "line")) return ["equilateral", "right", "isosceles"];
      return o.points.length >= 3 ? ["polygon"] : [];
    }
    return o.points.length === 2 && !o.arc && o.segs.every((s) => s === "line") ? ["straighten"] : [];
  }
  if (o instanceof Rect) return ["square"];
  if (o instanceof Ellipse) return ["circle"];
  return [];
}

/** 新的頂點（畫布座標）放回 WbPoly：每一段、每個點的設定不變。每個頂點移動都不到 0.01 時不改，回傳 false（方向鍵移節點也用，nudge.ts） */
export function placePoly(o: WbPoly, target: P[]): boolean {
  const before = o.points.map((_, i) => canvasPointOf(o, i));
  if (target.length !== before.length || target.every((p, i) => Math.hypot(p.x - before[i].x, p.y - before[i].y) < SAME)) return false;
  // 照目前的變換（旋轉、縮放）換回圖形自己的座標；setPath 會讓第 0 點留在原本的位置，再整個移到新的第 0 點
  const local = target.map((p) => toPolyPlane(o, p));
  setPath(o, { ...o.pathModel(), points: local });
  const at = canvasPointOf(o, 0);
  o.set({ left: (o.left ?? 0) + target[0].x - at.x, top: (o.top ?? 0) + target[0].y - at.y });
  o.setCoords();
  return true;
}

/** 變正；回傳有沒有改到東西（本來就是正的不算） */
export function regularize(o: FabricObject, action: RegularAction): boolean {
  if (!regularActions(o).includes(action)) return false;
  if (o instanceof WbPoly) {
    const pts = o.points.map((_, i) => {
      const p = canvasPointOf(o, i);
      return { x: p.x, y: p.y };
    });
    const target =
      action === "straighten" ? straighten(pts[0], pts[1]) : action === "right" ? rightAngle(pts) : action === "isosceles" ? isosceles(pts) : fitRegular(pts);
    return placePoly(o, target);
  }
  const sx = Math.abs(o.scaleX ?? 1) || 1;
  const sy = Math.abs(o.scaleY ?? 1) || 1;
  const c = o.getCenterPoint();
  if (o instanceof Rect) {
    const w = o.width * sx;
    const h = o.height * sy;
    const s = (w + h) / 2;
    const angle = snapAngle(o.angle ?? 0, 90, SNAP_DEG);
    const same = Math.abs(w - s) < SAME && Math.abs(h - s) < SAME && !o.skewX && !o.skewY && angle === (o.angle ?? 0);
    if (same) return false;
    o.set({ width: s / sx, height: s / sy, skewX: 0, skewY: 0, angle });
  } else if (o instanceof Ellipse) {
    const rx = o.rx * sx;
    const ry = o.ry * sy;
    const r = (rx + ry) / 2;
    if (Math.abs(rx - r) < SAME && Math.abs(ry - r) < SAME && !o.skewX && !o.skewY) return false;
    o.set({ rx: r / sx, ry: r / sy, skewX: 0, skewY: 0 });
  } else return false;
  o.setPositionByOrigin(c, "center", "center");
  o.setCoords();
  o.dirty = true;
  return true;
}
