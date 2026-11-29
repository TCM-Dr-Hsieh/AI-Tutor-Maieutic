// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 圖案視窗、手寫草稿的線與環的幾何（SPEC §11.2），純函式（不依賴 Fabric，方便測試）。
 *
 * 混合線（開放）與混合環（封閉）都是一串節點：
 * - 每兩個節點之間的「段」各自是直線或曲線。
 * - 每個節點各自是尖角或圓順。預設（auto）：兩邊都是曲線 → 圓順，否則尖角；也可以各自設定。
 *   兩邊都是直線的節點、開放線的兩端，一定是尖角。
 *
 * 曲線段是三次貝茲曲線，一定通過兩端的節點；彎的方向由兩端的切線決定：
 * - 圓順的節點：兩邊都是曲線時用 Catmull-Rom（前後兩個節點的連線方向，兩段在這裡平順相接）；
 *   一邊是直線時，曲線沿著那條直線的方向出發（像跑道的直道轉進彎道）。
 * - 尖角的節點、開放的兩端：這一段另一端有切線時，用拋物線的端點條件（自然地彎向這一端）；
 *   兩端都沒有時，用前後節點的位置決定往外彎的方向（多邊形把一邊改成曲線時會往外鼓）。
 *
 * 另外：剛好 3 點的開放線可以整條改成通過 3 點的正圓弧（共線時退回一般的畫法）。
 * 箭頭：起點、終點分開設定，方向沿著端點的切線。
 */
export interface P {
  x: number;
  y: number;
}

export type SegKind = "line" | "curve";
export type JoinKind = "auto" | "corner" | "smooth";

export interface MixedPath {
  points: P[];
  closed: boolean;
  /** 第 i 段是節點 i → i+1（封閉時最後一段回到第 0 點）；長度 = 段數 */
  segs: SegKind[];
  /** 每個節點的接法；長度 = 點數 */
  joins: JoinKind[];
  /** 整條改成正圓弧（只在開放、剛好 3 點時有作用） */
  arc?: boolean;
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

/** 畫出來的一段：直線、三次貝茲曲線、正圓弧 */
export type Piece =
  | { kind: "line"; from: P; to: P }
  | { kind: "cubic"; from: P; c1: P; c2: P; to: P }
  | { kind: "arc"; from: P; to: P; arc: Arc; through: P };

const sub = (a: P, b: P): P => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: P, b: P): P => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a: P, k: number): P => ({ x: a.x * k, y: a.y * k });
const len = (v: P) => Math.hypot(v.x, v.y);
const norm = (v: P): P => {
  const l = len(v) || 1;
  return { x: v.x / l, y: v.y / l };
};

// ---------------------------------------------------------------------------
// 段與節點
// ---------------------------------------------------------------------------

/** 段數：開放 n-1、封閉 n（不到 2 點沒有段） */
export function segCount(n: number, closed: boolean): number {
  return n < 2 ? 0 : closed ? n : n - 1;
}

/** 段、節點陣列補齊長度：少的段補直線、少的節點補預設接法，多的截掉 */
export function normalizePath(p: MixedPath): MixedPath {
  const n = p.points.length;
  const segs: SegKind[] = Array.from({ length: segCount(n, p.closed) }, (_, i) => (p.segs?.[i] === "curve" ? "curve" : "line"));
  const joins: JoinKind[] = Array.from({ length: n }, (_, i) => {
    const j = p.joins?.[i];
    return j === "corner" || j === "smooth" ? j : "auto";
  });
  return { points: p.points, closed: p.closed, segs, joins, arc: !!p.arc };
}

/** 節點 i 前後的段（開放線的兩端少一邊） */
export function nodeSegs(p: MixedPath, i: number): { prev?: SegKind; next?: SegKind } {
  const n = p.points.length;
  const prev = p.closed ? p.segs[(i - 1 + n) % n] : i > 0 ? p.segs[i - 1] : undefined;
  const next = p.closed || i < n - 1 ? p.segs[i] : undefined;
  return { prev, next };
}

/** 這個節點可不可以設定尖角／圓順：前後都有段，而且至少一段是曲線 */
export function joinSettable(p: MixedPath, i: number): boolean {
  const { prev, next } = nodeSegs(p, i);
  return !!prev && !!next && (prev === "curve" || next === "curve");
}

/** 節點實際的接法 */
export function resolvedJoin(p: MixedPath, i: number): "corner" | "smooth" {
  if (!joinSettable(p, i)) return "corner";
  const j = p.joins[i];
  if (j === "corner" || j === "smooth") return j;
  const { prev, next } = nodeSegs(p, i);
  return prev === "curve" && next === "curve" ? "smooth" : "corner";
}

/** 圓順節點的切線（兩邊的曲線共用，所以平順相接）；尖角節點回傳 null */
function smoothTangent(p: MixedPath, i: number): P | null {
  if (resolvedJoin(p, i) !== "smooth") return null;
  const n = p.points.length;
  const cur = p.points[i];
  const before = p.points[(i - 1 + n) % n];
  const after = p.points[(i + 1) % n];
  const { prev, next } = nodeSegs(p, i);
  if (prev === "curve" && next === "curve") return mul(sub(after, before), 0.5);
  // 一邊是直線：沿著直線的方向，長度依曲線那一段
  if (prev === "line") return mul(norm(sub(cur, before)), len(sub(after, cur)));
  return mul(norm(sub(after, cur)), len(sub(cur, before)));
}

/**
 * 第 i 段（a = 節點 i → b = 節點 i+1）兩端都沒有圓順的切線時，用前後節點的位置決定方向（Catmull-Rom）：
 * 起點看 a 的前一個節點、終點看 b 的後一個節點；開放線沒有那個節點時是 null
 */
function neighbourTangents(p: MixedPath, i: number): [P | null, P | null] {
  const n = p.points.length;
  const j = (i + 1) % n;
  const a = p.points[i];
  const b = p.points[j];
  const before = p.closed || i > 0 ? p.points[(i - 1 + n) % n] : null;
  const after = p.closed || j < n - 1 ? p.points[(j + 1) % n] : null;
  return [before ? mul(sub(b, before), 0.5) : null, after ? mul(sub(after, a), 0.5) : null];
}

/** 圓弧模式有沒有作用：開放、剛好 3 點、三點不共線 */
export function activeArc(p: MixedPath): Arc | null {
  if (!p.arc || p.closed || p.points.length !== 3) return null;
  return arcThrough(p.points[0], p.points[1], p.points[2]);
}

/** 整條路徑實際畫出來的每一段 */
export function pieces(input: MixedPath): Piece[] {
  const p = normalizePath(input);
  const pts = p.points;
  const n = pts.length;
  if (n < 2) return [];
  const arc = activeArc(p);
  if (arc) return [{ kind: "arc", from: pts[0], to: pts[2], arc, through: pts[1] }];
  const tangents = pts.map((_, i) => smoothTangent(p, i));
  const out: Piece[] = [];
  for (let i = 0; i < p.segs.length; i++) {
    const j = (i + 1) % n;
    const a = pts[i];
    const b = pts[j];
    if (p.segs[i] === "line") {
      out.push({ kind: "line", from: a, to: b });
      continue;
    }
    const chord = sub(b, a);
    let ta = tangents[i];
    let tb = tangents[j];
    // 兩端都是尖角（或開放的端點）：用前後節點的位置決定彎的方向
    if (!ta && !tb) [ta, tb] = neighbourTangents(p, i);
    // 只有一端有切線：另一端用拋物線的端點條件（自然地彎過來）；都沒有：直的
    if (!ta && !tb) ta = tb = chord;
    else if (!ta) ta = sub(mul(chord, 2), tb!);
    else if (!tb) tb = sub(mul(chord, 2), ta);
    out.push({ kind: "cubic", from: a, c1: add(a, mul(ta, 1 / 3)), c2: sub(b, mul(tb!, 1 / 3)), to: b });
  }
  return out;
}

/** 一段上的位置（t = 0～1） */
export function pieceAt(pc: Piece, t: number): P {
  if (pc.kind === "line") return add(pc.from, mul(sub(pc.to, pc.from), t));
  if (pc.kind === "cubic") {
    const u = 1 - t;
    const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return {
      x: k[0] * pc.from.x + k[1] * pc.c1.x + k[2] * pc.c2.x + k[3] * pc.to.x,
      y: k[0] * pc.from.y + k[1] * pc.c1.y + k[2] * pc.c2.y + k[3] * pc.to.y,
    };
  }
  const { cx, cy, r, a0 } = pc.arc;
  const a = a0 + arcSweep(pc.arc) * t;
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
}

/** 圓弧從 a0 走到 a1 的角度（帶正負號，canvas 座標） */
function arcSweep(arc: Arc): number {
  const tau = 2 * Math.PI;
  const cw = (((arc.a1 - arc.a0) % tau) + tau) % tau;
  return arc.ccw ? cw - tau : cw;
}

/** 一段的取樣點（含兩端） */
export function samplePiece(pc: Piece, steps = 24): P[] {
  if (pc.kind === "line") return [pc.from, pc.to];
  return Array.from({ length: steps + 1 }, (_, i) => pieceAt(pc, i / steps));
}

function polyLength(pts: P[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += len(sub(pts[i], pts[i - 1]));
  return s;
}

// ---------------------------------------------------------------------------
// 輸出：SVG、canvas
// ---------------------------------------------------------------------------

const f = (n: number) => String(Math.round(n * 100) / 100);

/** SVG 的 path d（座標已經是要輸出的座標） */
export function pathD(p: MixedPath): string {
  const pcs = pieces(p);
  if (!p.points.length) return "";
  const start = `M ${f(p.points[0].x)} ${f(p.points[0].y)}`;
  if (!pcs.length) return start;
  const parts = pcs.map((pc) => {
    if (pc.kind === "line") return `L ${f(pc.to.x)} ${f(pc.to.y)}`;
    if (pc.kind === "cubic") return `C ${f(pc.c1.x)} ${f(pc.c1.y)} ${f(pc.c2.x)} ${f(pc.c2.y)} ${f(pc.to.x)} ${f(pc.to.y)}`;
    const sweepAngle = Math.abs(arcSweep(pc.arc));
    const large = sweepAngle > Math.PI ? 1 : 0;
    const sweep = pc.arc.ccw ? 0 : 1; // SVG：sweep=1 是角度遞增（y 向下時看起來是順時針）
    return `A ${f(pc.arc.r)} ${f(pc.arc.r)} 0 ${large} ${sweep} ${f(pc.to.x)} ${f(pc.to.y)}`;
  });
  return `${start} ${parts.join(" ")}${p.closed ? " Z" : ""}`;
}

/** 在 canvas 上畫出路徑（不描邊、不填色，交給呼叫端） */
export function tracePath(ctx: CanvasRenderingContext2D, p: MixedPath): void {
  if (!p.points.length) return;
  ctx.moveTo(p.points[0].x, p.points[0].y);
  for (const pc of pieces(p)) {
    if (pc.kind === "line") ctx.lineTo(pc.to.x, pc.to.y);
    else if (pc.kind === "cubic") ctx.bezierCurveTo(pc.c1.x, pc.c1.y, pc.c2.x, pc.c2.y, pc.to.x, pc.to.y);
    else ctx.arc(pc.arc.cx, pc.arc.cy, pc.arc.r, pc.arc.a0, pc.arc.a1, pc.arc.ccw);
  }
  if (p.closed) ctx.closePath();
}

// ---------------------------------------------------------------------------
// 箭頭
// ---------------------------------------------------------------------------

/** 圓弧在 q 點的切線（沿著行進方向） */
function arcTangent(arc: Arc, q: P): P {
  const r = norm(sub(q, { x: arc.cx, y: arc.cy }));
  return arc.ccw ? { x: r.y, y: -r.x } : { x: -r.y, y: r.x };
}

/** 端點的行進方向（單位向量）：start 是「離開起點」的反方向（箭頭朝外），end 是到達終點的方向 */
export function endDirections(p: MixedPath): { start: P; end: P } {
  const pcs = pieces(p);
  if (!pcs.length) return { start: { x: -1, y: 0 }, end: { x: 1, y: 0 } };
  const first = pcs[0];
  const last = pcs[pcs.length - 1];
  const leave = (pc: Piece): P => {
    if (pc.kind === "arc") return arcTangent(pc.arc, pc.from);
    const toward = pc.kind === "cubic" && len(sub(pc.c1, pc.from)) > 1e-6 ? pc.c1 : pc.kind === "cubic" ? pc.c2 : pc.to;
    return norm(sub(toward, pc.from));
  };
  const arrive = (pc: Piece): P => {
    if (pc.kind === "arc") return arcTangent(pc.arc, pc.to);
    const from = pc.kind === "cubic" && len(sub(pc.to, pc.c2)) > 1e-6 ? pc.c2 : pc.kind === "cubic" ? pc.c1 : pc.from;
    return norm(sub(pc.to, from));
  };
  const s = leave(first);
  return { start: { x: -s.x || 0, y: -s.y || 0 }, end: arrive(last) };
}

/** 實心三角形箭頭：尖端在 tip，朝 dir 方向 */
export function arrowHead(tip: P, dir: P, strokeWidth: number): P[] {
  const size = 8 + strokeWidth * 2.6;
  const half = size * 0.45;
  const back = { x: tip.x - dir.x * size, y: tip.y - dir.y * size };
  const perp = { x: -dir.y, y: dir.x };
  return [tip, { x: back.x + perp.x * half, y: back.y + perp.y * half }, { x: back.x - perp.x * half, y: back.y - perp.y * half }];
}

/** 線的兩端縮回一點，讓粗線不會從箭頭尖端露出來（圓弧不縮：縮了會變成另一個圓） */
export function trimForArrows(p: MixedPath, strokeWidth: number, start: boolean, end: boolean): MixedPath {
  if ((!start && !end) || p.closed || p.points.length < 2 || activeArc(p)) return p;
  const out = p.points.map((q) => ({ ...q }));
  const cut = (8 + strokeWidth * 2.6) * 0.6;
  const dirs = endDirections(p);
  if (start) out[0] = { x: out[0].x - dirs.start.x * cut, y: out[0].y - dirs.start.y * cut };
  if (end) out[out.length - 1] = { x: out[out.length - 1].x - dirs.end.x * cut, y: out[out.length - 1].y - dirs.end.y * cut };
  return { ...p, points: out };
}

// ---------------------------------------------------------------------------
// 編輯：每個動作都回傳新的路徑（不改原本的陣列：Fabric 複製圖形時會共用同一個陣列）
// ---------------------------------------------------------------------------

/** 從 a 拉到 b 的曲線：中間點往側邊彎一點，看得出是曲線 */
export function initialCurve(a: P, b: P): P[] {
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const d = sub(b, a);
  const bend = 0.25;
  return [a, { x: mid.x - d.y * bend, y: mid.y + d.x * bend }, b];
}

/** 只有兩點的開放線改成曲線：中間自動加一個往側邊彎的點（兩點之間的曲線沒有東西決定彎的方向，看起來會是直的） */
function bendIfTwoPoints(p: MixedPath): MixedPath {
  if (p.closed || p.points.length !== 2 || p.segs[0] !== "curve") return p;
  return { ...p, points: initialCurve(p.points[0], p.points[1]), segs: ["curve", "curve"], joins: ["auto", "auto", "auto"] };
}

/** 把第 i 段改成直線或曲線 */
export function setSeg(input: MixedPath, i: number, kind: SegKind): MixedPath {
  const p = normalizePath(input);
  if (i < 0 || i >= p.segs.length) return p;
  return bendIfTwoPoints({ ...p, segs: p.segs.map((s, k) => (k === i ? kind : s)), arc: false });
}

/** 整個圖形的每一段都改成直線或曲線（取消圓弧） */
export function setAllSegs(input: MixedPath, kind: SegKind): MixedPath {
  const p = normalizePath(input);
  return bendIfTwoPoints({ ...p, segs: p.segs.map(() => kind), arc: false });
}

/** 設定節點 i 的接法 */
export function setJoin(input: MixedPath, i: number, kind: JoinKind): MixedPath {
  const p = normalizePath(input);
  if (i < 0 || i >= p.joins.length) return p;
  return { ...p, joins: p.joins.map((j, k) => (k === i ? kind : j)) };
}

/** 在第 seg 段上的 q 加一個節點：那一段分成兩段（畫法相同），新節點用預設接法；回傳新路徑與新點的索引 */
export function insertNode(input: MixedPath, seg: number, q: P): { path: MixedPath; index: number } {
  const p = normalizePath(input);
  const at = seg + 1;
  const points = [...p.points.slice(0, at), { x: q.x, y: q.y }, ...p.points.slice(at)];
  const segs = [...p.segs.slice(0, at), p.segs[seg] ?? "line", ...p.segs.slice(at)];
  const joins: JoinKind[] = [...p.joins.slice(0, at), "auto", ...p.joins.slice(at)];
  return { path: normalizePath({ ...p, points, segs, joins }), index: at };
}

/** 第 seg 段的中間（畫出來的那條線上，不是兩點連線的中點） */
export function segMidpoint(p: MixedPath, seg: number): P | null {
  const pcs = pieces(p);
  if (activeArc(p)) return null;
  const pc = pcs[seg];
  return pc ? pieceAt(pc, 0.5) : null;
}

/** 在最長的一段中間加一個點（形狀幾乎不變） */
export function insertOnLongest(input: MixedPath): { path: MixedPath; index: number } {
  const p = normalizePath(input);
  const pcs = pieces({ ...p, arc: false });
  let best = 0;
  let bestLen = -1;
  pcs.forEach((pc, i) => {
    const l = polyLength(samplePiece(pc));
    if (l > bestLen) {
      bestLen = l;
      best = i;
    }
  });
  return insertNode(p, best, pcs[best] ? pieceAt(pcs[best], 0.5) : p.points[0]);
}

/** 在節點 i 後面那一段的中間加一個點（開放線的最後一點：加在前面那一段） */
export function insertAfterNode(input: MixedPath, i: number): { path: MixedPath; index: number } {
  const p = normalizePath(input);
  const seg = !p.closed && i >= p.points.length - 1 ? i - 1 : i;
  const pcs = pieces({ ...p, arc: false });
  const pc = pcs[seg];
  if (!pc) return { path: p, index: i };
  return insertNode(p, seg, pieceAt(pc, 0.5));
}

/** 刪掉節點 i：前後兩段合成一段（其中有曲線就是曲線）；少於 min 點時不動 */
export function removeNode(input: MixedPath, i: number, min: number): MixedPath {
  const p = normalizePath(input);
  const n = p.points.length;
  if (n <= min || i < 0 || i >= n) return p;
  const points = p.points.filter((_, k) => k !== i);
  const joins = p.joins.filter((_, k) => k !== i);
  let segs = [...p.segs];
  if (!p.closed && (i === 0 || i === n - 1)) {
    // 開放線的一端：拿掉那一端的段
    segs.splice(i === 0 ? 0 : n - 2, 1);
  } else {
    const prev = (i - 1 + n) % n;
    segs[prev] = segs[prev] === "curve" || segs[i] === "curve" ? "curve" : "line";
    segs.splice(i, 1);
  }
  segs = segs.slice(0, segCount(points.length, p.closed));
  return normalizePath({ ...p, points, segs, joins });
}

/** 移除影響最小的點（和前後兩點圍成的三角形面積最小）；開放的線不移除兩端。少於 min 時不動 */
export function removeLeastImportant(input: MixedPath, min: number): MixedPath {
  const p = normalizePath(input);
  const pts = p.points;
  if (pts.length <= min) return p;
  let best = -1;
  let bestArea = Infinity;
  for (let i = p.closed ? 0 : 1; i < (p.closed ? pts.length : pts.length - 1); i++) {
    const a = pts[(i - 1 + pts.length) % pts.length];
    const b = pts[i];
    const c = pts[(i + 1) % pts.length];
    const area = Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y));
    if (area < bestArea) {
      bestArea = area;
      best = i;
    }
  }
  return best < 0 ? p : removeNode(p, best, min);
}

/** 離 q 最近的頂點（距離小於 tol）；沒有回傳 -1 */
export function nearestVertex(pts: P[], q: P, tol: number): number {
  let best = -1;
  let bestD = tol;
  pts.forEach((v, i) => {
    const d = len(sub(q, v));
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

function distToSegment(q: P, a: P, b: P): number {
  const ab = sub(b, a);
  const t = Math.max(0, Math.min(1, ((q.x - a.x) * ab.x + (q.y - a.y) * ab.y) / (ab.x * ab.x + ab.y * ab.y || 1)));
  return len(sub(q, { x: a.x + ab.x * t, y: a.y + ab.y * t }));
}

/** 離 q 最近的段（量到畫出來的線，曲線也算；距離小於 tol），回傳段的索引；沒有回傳 -1。圓弧模式整條算第 0 段 */
export function nearestSegment(p: MixedPath, q: P, tol: number): number {
  let best = -1;
  let bestD = tol;
  pieces(p).forEach((pc, i) => {
    const s = samplePiece(pc, 48);
    for (let k = 1; k < s.length; k++) {
      const d = distToSegment(q, s[k - 1], s[k]);
      if (d <= bestD) {
        bestD = d;
        best = i;
      }
    }
  });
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

/** 拉框畫出的曲環：n 個點排在框內的橢圓上（第一個點朝上），曲線通過這些點後接近橢圓 */
export function ellipsePoints(n: number, b: Box): P[] {
  const cx = b.left + b.width / 2;
  const cy = b.top + b.height / 2;
  return Array.from({ length: n }, (_, i) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
    return { x: cx + (b.width / 2) * Math.cos(a), y: cy + (b.height / 2) * Math.sin(a) };
  });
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
