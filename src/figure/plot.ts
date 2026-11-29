// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 科學繪圖的數值計算（SPEC §11.2），純函式：
 * - 方程式 F(x, y) = 0：在格點上取樣，用 marching squares 找出曲線
 * - 不等式區域：多條不等式取交集；整格在區域內的合併成長方形，跨邊界的格子切出多邊形
 * - 參數式：取樣，跳過無法計算或跳太遠的點
 * - 3D：可旋轉的正投影（方位角、仰角），曲面依深度由遠到近畫
 */
import { compile } from "mathjs";

export type V2 = [number, number];
export type V3 = [number, number, number];

export interface View {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

/** 編譯成數值函式；算不出來回傳 NaN */
export function compileFn(expr: string): (scope: Record<string, number>) => number {
  const code = compile(expr);
  return (scope) => {
    try {
      const v = Number(code.evaluate({ ...scope }));
      return Number.isFinite(v) ? v : NaN;
    } catch {
      return NaN;
    }
  };
}

/** 「lhs = rhs」→ lhs - rhs；沒有等號就是整個式子 = 0 */
export function equationToZero(expr: string): string {
  const parts = expr.split(/(?<![<>=!])=(?!=)/);
  if (parts.length === 2 && parts[0].trim() && parts[1].trim()) return `(${parts[0]}) - (${parts[1]})`;
  return expr;
}

export interface Condition {
  /** g(x, y) > 0 表示在區域內，g = 0 是邊界 */
  g: string;
  /** < 、> 是虛線邊界；≤、≥ 是實線 */
  strict: boolean;
  /** 原本的寫法（給標籤用） */
  text: string;
}

/** 「y > x^2」「x + y <= 4」「0 < x < 3」→ 條件（g > 0 在區域內） */
export function parseInequality(expr: string): Condition[] {
  const tokens = expr.replace(/≤/g, "<=").replace(/≥/g, ">=").split(/(<=|>=|<|>)/);
  if (tokens.length < 3 || tokens.length % 2 === 0) throw new Error(`「${expr}」不是不等式（要有 <、>、≤ 或 ≥）`);
  const out: Condition[] = [];
  for (let i = 0; i + 2 < tokens.length; i += 2) {
    const lhs = tokens[i].trim();
    const op = tokens[i + 1];
    const rhs = tokens[i + 2].trim();
    if (!lhs || !rhs) throw new Error(`「${expr}」不等號兩邊都要有式子`);
    const greater = op === ">" || op === ">=";
    out.push({ g: greater ? `(${lhs}) - (${rhs})` : `(${rhs}) - (${lhs})`, strict: op === "<" || op === ">", text: `${lhs} ${op} ${rhs}` });
  }
  return out;
}

/** 格點上的值（(n+1) × (n+1)，row 是 y、col 是 x） */
function sampleGrid(f: (x: number, y: number) => number, v: View, n: number): { values: number[][]; xs: number[]; ys: number[] } {
  const xs = Array.from({ length: n + 1 }, (_, i) => v.xMin + ((v.xMax - v.xMin) * i) / n);
  const ys = Array.from({ length: n + 1 }, (_, j) => v.yMin + ((v.yMax - v.yMin) * j) / n);
  const values = ys.map((y) => xs.map((x) => f(x, y)));
  return { values, xs, ys };
}

const lerp = (a: number, b: number, va: number, vb: number) => a + (b - a) * (va / (va - vb));

/** marching squares：F = 0 的線段（數學座標） */
export function contourSegments(f: (x: number, y: number) => number, v: View, n = 120): Array<[V2, V2]> {
  const { values, xs, ys } = sampleGrid(f, v, n);
  const segs: Array<[V2, V2]> = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      // 角：0 左下、1 右下、2 右上、3 左上
      const c: Array<[number, number, number]> = [
        [xs[i], ys[j], values[j][i]],
        [xs[i + 1], ys[j], values[j][i + 1]],
        [xs[i + 1], ys[j + 1], values[j + 1][i + 1]],
        [xs[i], ys[j + 1], values[j + 1][i]],
      ];
      if (c.some((p) => !Number.isFinite(p[2]))) continue;
      const pts: V2[] = [];
      for (let k = 0; k < 4; k++) {
        const a = c[k];
        const b = c[(k + 1) % 4];
        if ((a[2] < 0) !== (b[2] < 0)) pts.push([lerp(a[0], b[0], a[2], b[2]), lerp(a[1], b[1], a[2], b[2])]);
      }
      if (pts.length === 2) segs.push([pts[0], pts[1]]);
      else if (pts.length === 4) {
        // 鞍點：用中心值決定怎麼連
        const center = (c[0][2] + c[1][2] + c[2][2] + c[3][2]) / 4;
        if ((center < 0) === (c[0][2] < 0)) {
          segs.push([pts[0], pts[1]], [pts[2], pts[3]]);
        } else segs.push([pts[3], pts[0]], [pts[1], pts[2]]);
      }
    }
  }
  return segs;
}

/** 把線段接成折線（減少 SVG 大小，虛線也比較連續） */
export function joinSegments(segs: Array<[V2, V2]>): V2[][] {
  // 相鄰格子共用的交點是用同樣的數字算出來的，取到小數第 9 位就能對上
  const key = (p: V2) => `${p[0].toFixed(9)}:${p[1].toFixed(9)}`;
  const unused = new Set(segs.map((_, i) => i));
  const byPoint = new Map<string, number[]>();
  segs.forEach((s, i) => {
    for (const p of s) {
      const k = key(p);
      byPoint.set(k, [...(byPoint.get(k) ?? []), i]);
    }
  });
  const lines: V2[][] = [];
  const take = (p: V2): V2 | null => {
    for (const i of byPoint.get(key(p)) ?? []) {
      if (!unused.has(i)) continue;
      unused.delete(i);
      const [a, b] = segs[i];
      return key(a) === key(p) ? b : a;
    }
    return null;
  };
  for (const i of [...unused]) {
    if (!unused.has(i)) continue;
    unused.delete(i);
    const line: V2[] = [segs[i][0], segs[i][1]];
    for (let next = take(line[line.length - 1]); next; next = take(line[line.length - 1])) line.push(next);
    for (let prev = take(line[0]); prev; prev = take(line[0])) line.unshift(prev);
    lines.push(line);
  }
  return lines;
}

/**
 * 不等式區域（所有 g > 0 的交集）：整格在區域內的同一列合併成長方形，跨邊界的格子切出多邊形。
 */
export function regionCells(gs: Array<(x: number, y: number) => number>, v: View, n = 100): { rects: Array<[number, number, number, number]>; polys: V2[][] } {
  const f = (x: number, y: number) => {
    let m = Infinity;
    for (const g of gs) {
      const val = g(x, y);
      if (!Number.isFinite(val)) return NaN;
      m = Math.min(m, val);
    }
    return m;
  };
  const { values, xs, ys } = sampleGrid(f, v, n);
  const rects: Array<[number, number, number, number]> = [];
  const polys: V2[][] = [];
  for (let j = 0; j < n; j++) {
    let run: number | null = null;
    const flush = (end: number) => {
      if (run !== null) rects.push([xs[run], ys[j], xs[end], ys[j + 1]]);
      run = null;
    };
    for (let i = 0; i < n; i++) {
      const c: Array<[number, number, number]> = [
        [xs[i], ys[j], values[j][i]],
        [xs[i + 1], ys[j], values[j][i + 1]],
        [xs[i + 1], ys[j + 1], values[j + 1][i + 1]],
        [xs[i], ys[j + 1], values[j + 1][i]],
      ];
      if (c.some((p) => !Number.isFinite(p[2]))) {
        flush(i);
        continue;
      }
      const inside = c.filter((p) => p[2] >= 0).length;
      if (inside === 4) {
        if (run === null) run = i;
        continue;
      }
      flush(i);
      if (inside === 0) continue;
      // 用 g = 0 切出格子裡在區域內的部分
      const poly: V2[] = [];
      for (let k = 0; k < 4; k++) {
        const a = c[k];
        const b = c[(k + 1) % 4];
        if (a[2] >= 0) poly.push([a[0], a[1]]);
        if ((a[2] >= 0) !== (b[2] >= 0)) poly.push([lerp(a[0], b[0], a[2], b[2]), lerp(a[1], b[1], a[2], b[2])]);
      }
      if (poly.length >= 3) polys.push(poly);
    }
    flush(n);
  }
  return { rects, polys };
}

/** 參數式取樣：算不出來或一步跳太遠就斷開 */
export function sampleCurve(fns: Array<(t: number) => number>, t0: number, t1: number, n: number, maxJump: number): number[][][] {
  const pieces: number[][][] = [];
  let cur: number[][] = [];
  let last: number[] | null = null;
  for (let i = 0; i <= n; i++) {
    const t = t0 + ((t1 - t0) * i) / n;
    const p = fns.map((fn) => fn(t));
    const bad = p.some((v) => !Number.isFinite(v));
    const jump = last && !bad ? Math.hypot(...p.map((v, k) => v - last![k])) > maxJump : false;
    if (bad || jump) {
      if (cur.length > 1) pieces.push(cur);
      cur = bad ? [] : [p];
      last = bad ? null : p;
      continue;
    }
    cur.push(p);
    last = p;
  }
  if (cur.length > 1) pieces.push(cur);
  return pieces;
}

// ---------------------------------------------------------------------------
// 3D
// ---------------------------------------------------------------------------

export interface View3d {
  /** 方位角（度）：繞 z 軸 */
  azimuth: number;
  /** 仰角（度） */
  elevation: number;
}

export const DEFAULT_VIEW3D: View3d = { azimuth: 30, elevation: 25 };

/** 正投影：(x, y, z) → 畫面上的 (u, v)（v 向上），以及深度（越大越靠近觀看者） */
export function makeProjector(view: View3d, zScale = 1): { project(p: V3): V2; depth(p: V3): number } {
  const a = (view.azimuth * Math.PI) / 180;
  const b = (Math.max(-89, Math.min(89, view.elevation)) * Math.PI) / 180;
  const [sa, ca, sb, cb] = [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b)];
  return {
    project: ([x, y, z]) => [-x * sa + y * ca, z * zScale * cb - (x * ca + y * sa) * sb],
    depth: ([x, y, z]) => x * ca * cb + y * sa * cb + z * zScale * sb,
  };
}

export interface Quad {
  pts: V3[];
  /** 0～1：高度（上色用） */
  level: number;
}

/** 曲面 z = f(x, y) 的網格（四邊形），以及 z 的範圍 */
export function surfaceQuads(f: (x: number, y: number) => number, xr: V2, yr: V2, n: number): { quads: Quad[]; zMin: number; zMax: number } {
  const xs = Array.from({ length: n + 1 }, (_, i) => xr[0] + ((xr[1] - xr[0]) * i) / n);
  const ys = Array.from({ length: n + 1 }, (_, j) => yr[0] + ((yr[1] - yr[0]) * j) / n);
  const z = ys.map((y) => xs.map((x) => f(x, y)));
  let zMin = Infinity;
  let zMax = -Infinity;
  for (const row of z) for (const v of row) if (Number.isFinite(v)) (zMin = Math.min(zMin, v)), (zMax = Math.max(zMax, v));
  const quads: Quad[] = [];
  const span = zMax - zMin || 1;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const c = [z[j][i], z[j][i + 1], z[j + 1][i + 1], z[j + 1][i]];
      if (c.some((v) => !Number.isFinite(v))) continue;
      quads.push({
        pts: [
          [xs[i], ys[j], c[0]],
          [xs[i + 1], ys[j], c[1]],
          [xs[i + 1], ys[j + 1], c[2]],
          [xs[i], ys[j + 1], c[3]],
        ],
        level: ((c[0] + c[1] + c[2] + c[3]) / 4 - zMin) / span,
      });
    }
  return { quads, zMin: Number.isFinite(zMin) ? zMin : 0, zMax: Number.isFinite(zMax) ? zMax : 0 };
}

/** 依高度上色：低處藍、高處紅 */
export function levelColor(t: number): string {
  const lo = [147, 197, 253];
  const hi = [252, 165, 165];
  const k = Math.max(0, Math.min(1, t));
  const c = lo.map((v, i) => Math.round(v + (hi[i] - v) * k));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
