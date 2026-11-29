// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 判斷 SVG 看不看得到用的幾何（第 15 輪審查）：
 * - 仿射變換（transform 屬性、巢狀 <svg> 的 viewBox）：公式（MathJax）裡的東西都在 transform 和 viewBox 底下，
 *   要換成外層座標才知道畫在哪裡、線寬實際多粗
 * - 路徑的精確範圍：曲線算到實際的最遠點（不用控制點），S、T 的反射控制點、相對座標、圓弧（含半徑不夠時放大）都照規格
 * - 基本圖形換成路徑（App 裡實際畫一次用）
 */

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** 仿射變換 [a, b, c, d, e, f]：x' = a·x + c·y + e、y' = b·x + d·y + f */
export type Matrix = readonly [number, number, number, number, number, number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** p ∘ q：先做 q 再做 p */
export function multiply(p: Matrix, q: Matrix): Matrix {
  return [
    p[0] * q[0] + p[2] * q[1],
    p[1] * q[0] + p[3] * q[1],
    p[0] * q[2] + p[2] * q[3],
    p[1] * q[2] + p[3] * q[3],
    p[0] * q[4] + p[2] * q[5] + p[4],
    p[1] * q[4] + p[3] * q[5] + p[5],
  ];
}

/** 只有平移（動畫兩格之間線性補間時，範圍也跟著線性移動） */
export function isTranslation(m: Matrix): boolean {
  return m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1;
}

const NUM = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?`;
const TRANSFORM_ITEM = new RegExp(String.raw`\s*,?\s*(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^()]*)\)\s*`, "y");
/** 參數只能是數字和分隔符號 */
const ARGS = /^[\s,+\-.\deE]*$/;

/** transform 屬性；寫錯回傳 null（算不出來）；空字串是沒有變換 */
export function parseTransform(s: string): Matrix | null {
  let m: Matrix = IDENTITY;
  let pos = 0;
  const str = s.trim();
  while (pos < str.length) {
    TRANSFORM_ITEM.lastIndex = pos;
    const t = TRANSFORM_ITEM.exec(str);
    if (!t || !ARGS.test(t[2])) return null;
    pos = TRANSFORM_ITEM.lastIndex;
    const v = (t[2].match(new RegExp(NUM, "g")) ?? []).map(Number);
    const rad = (deg: number) => (deg * Math.PI) / 180;
    let q: Matrix;
    switch (t[1]) {
      case "matrix":
        if (v.length !== 6) return null;
        q = [v[0], v[1], v[2], v[3], v[4], v[5]];
        break;
      case "translate":
        if (v.length < 1 || v.length > 2) return null;
        q = [1, 0, 0, 1, v[0], v[1] ?? 0];
        break;
      case "scale":
        if (v.length < 1 || v.length > 2) return null;
        q = [v[0], 0, 0, v[1] ?? v[0], 0, 0];
        break;
      case "rotate": {
        if (v.length !== 1 && v.length !== 3) return null;
        const [c, s] = [Math.cos(rad(v[0])), Math.sin(rad(v[0]))];
        const [cx, cy] = [v[1] ?? 0, v[2] ?? 0];
        q = [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
        break;
      }
      case "skewX":
        if (v.length !== 1) return null;
        q = [1, 0, Math.tan(rad(v[0])), 1, 0, 0];
        break;
      default: // skewY
        if (v.length !== 1) return null;
        q = [1, Math.tan(rad(v[0])), 0, 1, 0, 0];
    }
    m = multiply(m, q);
  }
  return m.every(Number.isFinite) ? m : null;
}

/** 範圍經過變換後的範圍（四個角換過去再取外框；有旋轉時偏大，寧可多算） */
export function transformBox(m: Matrix, b: Box): Box {
  const xs = [b.x0, b.x1];
  const ys = [b.y0, b.y1];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const x of xs)
    for (const y of ys) {
      const X = m[0] * x + m[2] * y + m[4];
      const Y = m[1] * x + m[3] * y + m[5];
      x0 = Math.min(x0, X);
      x1 = Math.max(x1, X);
      y0 = Math.min(y0, Y);
      y1 = Math.max(y1, Y);
    }
  return { x0, y0, x1, y1 };
}

/** 兩個範圍的交集（沒有交集時寬或高 ≤ 0，用 isEmptyBox 判斷） */
export function intersectBox(a: Box, b: Box): Box {
  return { x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) };
}

/** 寬或高不是正的：一個像素也畫不出來 */
export function isEmptyBox(b: Box): boolean {
  return !(b.x1 > b.x0 && b.y1 > b.y0);
}

export function widenBox(b: Box, d: number): Box {
  return { x0: b.x0 - d, y0: b.y0 - d, x1: b.x1 + d, y1: b.y1 + d };
}

/** a 整個在 b 裡面 */
export function boxInside(a: Box, b: Box): boolean {
  return a.x0 >= b.x0 && a.x1 <= b.x1 && a.y0 >= b.y0 && a.y1 <= b.y1;
}

export function boxOf(points: Array<[number, number]>): Box | null {
  if (!points.length) return null;
  // 一個一個比（不用 Math.min(...陣列)：點很多時展開參數會很慢、太多還會出錯）
  let [x0, y0] = points[0];
  let [x1, y1] = points[0];
  for (const [x, y] of points) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}

/** 二次曲線在一個軸上的最遠點（0 < t < 1 的極值） */
function quadExtrema(p0: number, p1: number, p2: number): number[] {
  const den = p0 - 2 * p1 + p2;
  if (den === 0) return [];
  const t = (p0 - p1) / den;
  return t > 0 && t < 1 ? [t] : [];
}

/** 三次曲線在一個軸上的最遠點（導數等於 0、0 < t < 1） */
function cubicExtrema(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  const roots: number[] = [];
  if (Math.abs(a) < 1e-12) {
    if (b !== 0) roots.push(-c / b);
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const r = Math.sqrt(disc);
      roots.push((-b + r) / (2 * a), (-b - r) / (2 * a));
    }
  }
  return roots.filter((t) => t > 0 && t < 1);
}

/**
 * 路徑的精確範圍（第 15 輪審查：原本曲線用控制點，S、T 漏了反射的控制點，小寫的相對座標算不出來，
 * 圓弧用「兩端各加半徑」估、半徑太小被瀏覽器放大時會估得太小）。
 * 路徑寫錯回傳 null（算不出來）。onLine：每一段直線（L、H、V、Z 回到起點）的長度（第 17 輪：判斷一定畫得出像素用）
 */
export function pathBox(d: string, onLine?: (length: number) => void): Box | null {
  const n = d.length;
  let i = 0;
  const numRe = new RegExp(NUM, "y");
  const skip = () => {
    while (i < n && (d[i] === "," || d[i] === " " || d[i] === "\t" || d[i] === "\n" || d[i] === "\r" || d[i] === "\f")) i++;
  };
  const readNum = (): number | null => {
    skip();
    numRe.lastIndex = i;
    const m = numRe.exec(d);
    if (!m) return null;
    i = numRe.lastIndex;
    return Number(m[0]);
  };
  // 圓弧的旗標是單一個 0 或 1，可以和後面的數字黏在一起（例如 a10 10 0 0110 10）
  const readFlag = (): number | null => {
    skip();
    if (d[i] === "0" || d[i] === "1") return Number(d[i++]);
    return null;
  };
  const nums = (k: number): number[] | null => {
    const out: number[] = [];
    for (let q = 0; q < k; q++) {
      const v = readNum();
      if (v === null) return null;
      out.push(v);
    }
    return out;
  };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let bad = false;
  const add = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) bad = true;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  };
  const quad = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => {
    add(cx, cy);
    const at = (t: number, p: number, q: number, r: number) => (1 - t) * (1 - t) * p + 2 * (1 - t) * t * q + t * t * r;
    for (const t of [...quadExtrema(ax, bx, cx), ...quadExtrema(ay, by, cy)]) add(at(t, ax, bx, cx), at(t, ay, by, cy));
  };
  const cubic = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number) => {
    add(dx, dy);
    const at = (t: number, p: number, q: number, r: number, s: number) => {
      const u = 1 - t;
      return u * u * u * p + 3 * u * u * t * q + 3 * u * t * t * r + t * t * t * s;
    };
    for (const t of [...cubicExtrema(ax, bx, cx, dx), ...cubicExtrema(ay, by, cy, dy)]) add(at(t, ax, bx, cx, dx), at(t, ay, by, cy, dy));
  };
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  // 上一段的第二個控制點（S、T 用來反射）
  let lastCubic: [number, number] | null = null;
  let lastQuad: [number, number] | null = null;
  let cmd = "";
  skip();
  while (i < n) {
    if (/[a-zA-Z]/.test(d[i])) cmd = d[i++];
    else if (!cmd || cmd === "Z" || cmd === "z") return null; // 沒有指令的數字、Z 後面直接接數字：路徑寫錯
    const C = cmd.toUpperCase();
    const rel = cmd !== C;
    const ox = rel ? cx : 0;
    const oy = rel ? cy : 0;
    let nextCubic: [number, number] | null = null;
    let nextQuad: [number, number] | null = null;
    if (C === "Z") {
      onLine?.(Math.hypot(sx - cx, sy - cy));
      cx = sx;
      cy = sy;
    } else if (C === "M" || C === "L" || C === "T") {
      const v = nums(2);
      if (!v) return null;
      const [x, y] = [ox + v[0], oy + v[1]];
      if (C === "T") {
        const qx: number = lastQuad ? 2 * cx - lastQuad[0] : cx;
        const qy: number = lastQuad ? 2 * cy - lastQuad[1] : cy;
        quad(cx, cy, qx, qy, x, y);
        nextQuad = [qx, qy];
      } else add(x, y);
      if (C === "M") {
        [sx, sy] = [x, y];
        cmd = rel ? "l" : "L"; // M 後面多的座標是 L
      } else if (C === "L") onLine?.(Math.hypot(x - cx, y - cy));
      [cx, cy] = [x, y];
    } else if (C === "H" || C === "V") {
      const v = readNum();
      if (v === null) return null;
      const [px, py] = [cx, cy];
      if (C === "H") cx = (rel ? cx : 0) + v;
      else cy = (rel ? cy : 0) + v;
      onLine?.(Math.hypot(cx - px, cy - py));
      add(cx, cy);
    } else if (C === "C" || C === "S") {
      const v = nums(C === "C" ? 6 : 4);
      if (!v) return null;
      const p = v.map((t, k) => t + (k % 2 ? oy : ox));
      const [ax, ay] = C === "C" ? [p[0], p[1]] : lastCubic ? [2 * cx - lastCubic[0], 2 * cy - lastCubic[1]] : [cx, cy];
      const q = C === "C" ? p.slice(2) : p;
      cubic(cx, cy, ax, ay, q[0], q[1], q[2], q[3]);
      nextCubic = [q[0], q[1]];
      [cx, cy] = [q[2], q[3]];
    } else if (C === "Q") {
      const v = nums(4);
      if (!v) return null;
      const p = v.map((t, k) => t + (k % 2 ? oy : ox));
      quad(cx, cy, p[0], p[1], p[2], p[3]);
      nextQuad = [p[0], p[1]];
      [cx, cy] = [p[2], p[3]];
    } else if (C === "A") {
      const r = nums(3);
      const large = readFlag();
      const sweep = readFlag();
      const e = nums(2);
      if (!r || large === null || sweep === null || !e) return null;
      const [x, y] = [ox + e[0], oy + e[1]];
      arc(cx, cy, r[0], r[1], r[2], large, sweep, x, y, add);
      [cx, cy] = [x, y];
    } else return null;
    lastCubic = nextCubic;
    lastQuad = nextQuad;
    if (bad) return null;
    skip();
  }
  return x0 <= x1 ? { x0, y0, x1, y1 } : null;
}

/** 路徑裡最長的一段直線（寫錯的路徑是 0） */
export function longestLine(d: string): number {
  let best = 0;
  return pathBox(d, (len) => (best = Math.max(best, len))) ? best : 0;
}

/** 變換最少把長度縮成幾倍（2×2 部分最小的奇異值）：圖形座標裡長 1 的東西，畫布上至少有這麼長 */
export function minScale(m: Matrix): number {
  const [a, b, c, d] = m;
  const s = a * a + b * b + c * c + d * d;
  const det = a * d - b * c;
  return Math.sqrt(Math.max(0, (s - Math.sqrt(Math.max(0, s * s - 4 * det * det))) / 2));
}

/** 圓弧的範圍（SVG 規格 F.6.5、F.6.6：端點換成圓心表示，半徑不夠時放大；加上兩端和經過的最左、右、上、下的點） */
function arc(px: number, py: number, rxIn: number, ryIn: number, phiDeg: number, large: number, sweep: number, x: number, y: number, add: (x: number, y: number) => void): void {
  add(x, y);
  if (px === x && py === y) return; // 兩端一樣：不畫
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0) return; // 半徑是 0：直線
  const phi = (phiDeg * Math.PI) / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const dx = (px - x) / 2;
  const dy = (py - y) / 2;
  const x1p = cos * dx + sin * dy;
  const y1p = -sin * dx + cos * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cxp = (k * rx * y1p) / ry;
  const cyp = (-k * ry * x1p) / rx;
  const ccx = cos * cxp - sin * cyp + (px + x) / 2;
  const ccy = sin * cxp + cos * cyp + (py + y) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dt = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  else if (sweep && dt < 0) dt += 2 * Math.PI;
  // 兩端和橢圓上 x、y 最遠的四個角度（落在掃過的範圍裡才算）
  const pts: Array<[number, number]> = [
    [px, py],
    [x, y],
  ];
  const tx = Math.atan2(-ry * sin, rx * cos);
  const ty = Math.atan2(ry * cos, rx * sin);
  const lo = Math.min(t1, t1 + dt);
  const hi = Math.max(t1, t1 + dt);
  for (const base of [tx, ty])
    for (let q = -4; q <= 4; q++) {
      const t = base + q * Math.PI;
      if (t > lo && t < hi) pts.push([ccx + rx * cos * Math.cos(t) - ry * sin * Math.sin(t), ccy + rx * sin * Math.cos(t) + ry * cos * Math.sin(t)]);
    }
  // 整段的範圍往外多留一點（見 ARC_BULGE、ARC_TIGHT）
  const b = boxOf(pts)!;
  const g = (lambda > 0.999 ? ARC_TIGHT : ARC_BULGE) * Math.max(rx, ry);
  add(b.x0 - g, b.y0 - g);
  add(b.x1 + g, b.y1 + g);
}

/** 圓弧的範圍往外多留的比例：瀏覽器把圓弧換成曲線來畫，曲線會往外鼓一點點（實測最多約半徑的 0.05%），留半徑的 0.1% */
const ARC_BULGE = 1e-3;
/**
 * 半徑不夠（要放大）或剛好夠時多留的比例：圓心的位置是兩個幾乎一樣大的數相減再開根號算出來的，
 * 瀏覽器用單精度算，圓心會偏掉約 2·√ε·半徑（實測最多約半徑的 0.3%，和橢圓多扁無關），留半徑的 1%
 */
const ARC_TIGHT = 1e-2;

/** 數字屬性（給基本圖形換成路徑用；沒有或寫錯是 0） */
function attrNum(a: Record<string, string>, k: string): number {
  const v = parseFloat(a[k] ?? "");
  return Number.isFinite(v) ? v : 0;
}

/**
 * 基本圖形換成路徑（App 裡實際畫一次用，第 15 輪審查）；不能換的（image、use 等）回傳 null。
 * 矩形的圓角照規格：只給一個時另一個一樣，最多是寬、高的一半
 */
export function shapePath(name: string, a: Record<string, string>): string | null {
  const n = (k: string) => attrNum(a, k);
  switch (name) {
    case "path":
      return a.d ?? null;
    case "line":
      return `M${n("x1")} ${n("y1")}L${n("x2")} ${n("y2")}`;
    case "polyline":
    case "polygon": {
      const v = (a.points ?? "").split(/[\s,]+/).filter(Boolean).map(Number);
      if (v.length < 2 || !v.every(Number.isFinite)) return null;
      const pts = Array.from({ length: Math.floor(v.length / 2) }, (_, k) => `${v[2 * k]} ${v[2 * k + 1]}`);
      return `M${pts.join("L")}${name === "polygon" ? "Z" : ""}`;
    }
    case "circle":
    case "ellipse": {
      const [cx, cy] = [n("cx"), n("cy")];
      const [rx, ry] = name === "circle" ? [n("r"), n("r")] : [n("rx"), n("ry")];
      return `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`;
    }
    case "rect": {
      const [x, y, w, h] = [n("x"), n("y"), n("width"), n("height")];
      // 有寫（而且是 0 以上的數字）才算給了；寫了 0 就是直角
      const given = (k: string) => a[k] !== undefined && Number.isFinite(parseFloat(a[k])) && parseFloat(a[k]) >= 0;
      const rx = Math.min(w / 2, given("rx") ? n("rx") : given("ry") ? n("ry") : 0);
      const ry = Math.min(h / 2, given("ry") ? n("ry") : given("rx") ? n("rx") : 0);
      if (!(rx > 0 && ry > 0)) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
      const arcTo = (ex: number, ey: number) => `A${rx} ${ry} 0 0 1 ${ex} ${ey}`;
      return `M${x + rx} ${y}H${x + w - rx}${arcTo(x + w, y + ry)}V${y + h - ry}${arcTo(x + w - rx, y + h)}H${x + rx}${arcTo(x, y + h - ry)}V${y + ry}${arcTo(x + rx, y)}Z`;
    }
    default:
      return null;
  }
}
