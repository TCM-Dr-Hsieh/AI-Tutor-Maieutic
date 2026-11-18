/**
 * 圖案視窗的線與多邊形的幾何（SPEC §11.2），純函式（不依賴 Fabric，方便測試）：
 * - 直線：依序連接每個點（折線）
 * - 曲線：平滑通過每個點（Catmull-Rom → 三次貝茲曲線）
 * - 圓弧：剛好 3 個點時，通過 3 點的正圓弧（共線時退回直線）
 * - 箭頭：起點、終點分開設定，方向沿著端點的切線
 */
export interface P {
  x: number;
  y: number;
}

export type CurveMode = "straight" | "smooth" | "arc";

export interface Cubic {
  c1: P;
  c2: P;
  to: P;
}

export interface Arc {
  cx: number;
  cy: number;
  r: number;
  /** 起點、終點的角度（弧度，canvas 座標：y 向下） */
  a0: number;
  a1: number;
  /** canvas 的 anticlockwise 參數 */
  ccw: boolean;
}

const sub = (a: P, b: P): P => ({ x: a.x - b.x, y: a.y - b.y });
const len = (v: P) => Math.hypot(v.x, v.y);
const norm = (v: P): P => {
  const l = len(v) || 1;
  return { x: v.x / l, y: v.y / l };
};

/** Catmull-Rom（張力 0.5）轉成貝茲曲線段；封閉時首尾相連 */
export function smoothSegments(pts: P[], closed: boolean): Cubic[] {
  const n = pts.length;
  if (n < 2) return [];
  const at = (i: number): P => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  const segs: Cubic[] = [];
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    segs.push({
      c1: { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 },
      c2: { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 },
      to: p2,
    });
  }
  return segs;
}

/** 通過 a、b、c 三點的圓弧（從 a 經過 b 到 c）；三點共線或太近時回傳 null */
export function arcThrough(a: P, b: P, c: P): Arc | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-6) return null;
  const a2 = a.x * a.x + a.y * a.y;
  const b2 = b.x * b.x + b.y * b.y;
  const c2 = c.x * c.x + c.y * c.y;
  const cx = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const cy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  const r = Math.hypot(a.x - cx, a.y - cy);
  if (!isFinite(r) || r > 1e5) return null;
  const ang = (p: P) => Math.atan2(p.y - cy, p.x - cx);
  const a0 = ang(a);
  const am = ang(b);
  const a1 = ang(c);
  // 順時針（角度遞增）從 a0 走到 a1 時有沒有經過 b
  const cw = (from: number, to: number) => (((to - from) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const ccw = cw(a0, am) > cw(a0, a1);
  return { cx, cy, r, a0, a1, ccw };
}

const f = (n: number) => String(Math.round(n * 100) / 100);

/** SVG 的 path d（座標已經是要輸出的座標） */
export function pathD(pts: P[], mode: CurveMode, closed: boolean): string {
  if (!pts.length) return "";
  const start = `M ${f(pts[0].x)} ${f(pts[0].y)}`;
  if (mode === "arc" && pts.length === 3 && !closed) {
    const arc = arcThrough(pts[0], pts[1], pts[2]);
    if (arc) {
      const sweepAngle = arc.ccw ? (((arc.a0 - arc.a1) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) : (((arc.a1 - arc.a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      const large = sweepAngle > Math.PI ? 1 : 0;
      const sweep = arc.ccw ? 0 : 1; // SVG：sweep=1 是角度遞增（y 向下時看起來是順時針）
      return `${start} A ${f(arc.r)} ${f(arc.r)} 0 ${large} ${sweep} ${f(pts[2].x)} ${f(pts[2].y)}`;
    }
  }
  if (mode === "smooth" && pts.length > 2) {
    const segs = smoothSegments(pts, closed).map((s) => `C ${f(s.c1.x)} ${f(s.c1.y)} ${f(s.c2.x)} ${f(s.c2.y)} ${f(s.to.x)} ${f(s.to.y)}`);
    return `${start} ${segs.join(" ")}${closed ? " Z" : ""}`;
  }
  return `${start} ${pts
    .slice(1)
    .map((p) => `L ${f(p.x)} ${f(p.y)}`)
    .join(" ")}${closed ? " Z" : ""}`;
}

/** 在 canvas 上畫出路徑（不描邊、不填色，交給呼叫端） */
export function tracePath(ctx: CanvasRenderingContext2D, pts: P[], mode: CurveMode, closed: boolean): void {
  if (!pts.length) return;
  ctx.moveTo(pts[0].x, pts[0].y);
  if (mode === "arc" && pts.length === 3 && !closed) {
    const arc = arcThrough(pts[0], pts[1], pts[2]);
    if (arc) {
      ctx.arc(arc.cx, arc.cy, arc.r, arc.a0, arc.a1, arc.ccw);
      return;
    }
  }
  if (mode === "smooth" && pts.length > 2) {
    for (const s of smoothSegments(pts, closed)) ctx.bezierCurveTo(s.c1.x, s.c1.y, s.c2.x, s.c2.y, s.to.x, s.to.y);
  } else for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
  if (closed) ctx.closePath();
}

/** 端點的行進方向（單位向量）：start 是「離開起點」的反方向（箭頭朝外），end 是到達終點的方向 */
export function endDirections(pts: P[], mode: CurveMode): { start: P; end: P } {
  const n = pts.length;
  if (n < 2) return { start: { x: -1, y: 0 }, end: { x: 1, y: 0 } };
  if (mode === "arc" && n === 3) {
    const arc = arcThrough(pts[0], pts[1], pts[2]);
    if (arc) {
      // 切線垂直於半徑；方向依行進方向
      const tangent = (p: P, forward: boolean): P => {
        const r = norm(sub(p, { x: arc.cx, y: arc.cy }));
        const t = arc.ccw ? { x: r.y, y: -r.x } : { x: -r.y, y: r.x };
        return forward ? t : { x: -t.x, y: -t.y };
      };
      return { start: tangent(pts[0], false), end: tangent(pts[2], true) };
    }
  }
  if (mode === "smooth" && n > 2) {
    const segs = smoothSegments(pts, false);
    const first = segs[0];
    const last = segs[segs.length - 1];
    return { start: norm(sub(pts[0], first.c1)), end: norm(sub(pts[n - 1], last.c2)) };
  }
  return { start: norm(sub(pts[0], pts[1])), end: norm(sub(pts[n - 1], pts[n - 2])) };
}

/** 實心三角形箭頭：尖端在 tip，朝 dir 方向 */
export function arrowHead(tip: P, dir: P, strokeWidth: number): P[] {
  const size = 8 + strokeWidth * 2.6;
  const half = size * 0.45;
  const back = { x: tip.x - dir.x * size, y: tip.y - dir.y * size };
  const perp = { x: -dir.y, y: dir.x };
  return [tip, { x: back.x + perp.x * half, y: back.y + perp.y * half }, { x: back.x - perp.x * half, y: back.y - perp.y * half }];
}

/** 線的終點縮回一點，讓粗線不會從箭頭尖端露出來 */
export function trimForArrows(pts: P[], mode: CurveMode, strokeWidth: number, start: boolean, end: boolean): P[] {
  if ((!start && !end) || pts.length < 2 || mode === "arc") return pts;
  const out = pts.map((p) => ({ ...p }));
  const cut = (8 + strokeWidth * 2.6) * 0.6;
  const dirs = endDirections(pts, mode);
  if (start) out[0] = { x: out[0].x - dirs.start.x * cut, y: out[0].y - dirs.start.y * cut };
  if (end) out[out.length - 1] = { x: out[out.length - 1].x - dirs.end.x * cut, y: out[out.length - 1].y - dirs.end.y * cut };
  return out;
}

// ---------------------------------------------------------------------------
// 增減點
// ---------------------------------------------------------------------------

/** 在最長的一段中間加一個點；回傳新的點陣列與新點的索引 */
export function insertOnLongest(pts: P[], closed: boolean): { points: P[]; index: number } {
  let best = 0;
  let bestLen = -1;
  const count = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    const l = len(sub(pts[(i + 1) % pts.length], pts[i]));
    if (l > bestLen) {
      bestLen = l;
      best = i;
    }
  }
  const a = pts[best];
  const b = pts[(best + 1) % pts.length];
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const points = [...pts.slice(0, best + 1), mid, ...pts.slice(best + 1)];
  return { points, index: best + 1 };
}

/** 在第 i 段（i → i+1）上的位置 p 加一個點 */
export function insertAt(pts: P[], segment: number, p: P): P[] {
  return [...pts.slice(0, segment + 1), p, ...pts.slice(segment + 1)];
}

/** 移除影響最小的點（和前後兩點圍成的三角形面積最小）；開放的線不移除兩端。少於 min 時不動 */
export function removeLeastImportant(pts: P[], closed: boolean, min: number): P[] {
  if (pts.length <= min) return pts;
  let best = -1;
  let bestArea = Infinity;
  for (let i = closed ? 0 : 1; i < (closed ? pts.length : pts.length - 1); i++) {
    const a = pts[(i - 1 + pts.length) % pts.length];
    const b = pts[i];
    const c = pts[(i + 1) % pts.length];
    const area = Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y));
    if (area < bestArea) {
      bestArea = area;
      best = i;
    }
  }
  return best < 0 ? pts : pts.filter((_, i) => i !== best);
}

/** 離 p 最近的頂點（距離小於 tol）；沒有回傳 -1 */
export function nearestVertex(pts: P[], p: P, tol: number): number {
  let best = -1;
  let bestD = tol;
  pts.forEach((q, i) => {
    const d = len(sub(p, q));
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

/** 離 p 最近的線段（距離小於 tol），回傳線段索引 i（i → i+1）；沒有回傳 -1 */
export function nearestSegment(pts: P[], p: P, closed: boolean, tol: number): number {
  let best = -1;
  let bestD = tol;
  const count = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const ab = sub(b, a);
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / (ab.x * ab.x + ab.y * ab.y || 1)));
    const d = len(sub(p, { x: a.x + ab.x * t, y: a.y + ab.y * t }));
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// 新圖形
// ---------------------------------------------------------------------------

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 拉框畫出的等腰三角形（頂點在上邊中間） */
export function isoTriangle(b: Box): P[] {
  return [
    { x: b.left + b.width / 2, y: b.top },
    { x: b.left + b.width, y: b.top + b.height },
    { x: b.left, y: b.top + b.height },
  ];
}

/** 拉框畫出的正多邊形（n 邊，第一個頂點朝上），撐滿框 */
export function regularPolygon(n: number, b: Box): P[] {
  const raw = Array.from({ length: n }, (_, i) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
    return { x: Math.cos(a), y: Math.sin(a) };
  });
  const xs = raw.map((p) => p.x);
  const ys = raw.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return raw.map((p) => ({ x: b.left + ((p.x - x0) / (x1 - x0)) * b.width, y: b.top + ((p.y - y0) / (y1 - y0)) * b.height }));
}

/** 從 a 拉到 b 的曲線：中間點往側邊彎一點，看得出是曲線 */
export function initialCurve(a: P, b: P): P[] {
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const d = sub(b, a);
  const bend = 0.25;
  return [a, { x: mid.x - d.y * bend, y: mid.y + d.x * bend }, b];
}
