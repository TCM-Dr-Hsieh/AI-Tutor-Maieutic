/**
 * 科學繪圖 DSL：agent（或圖案視窗的「坐標軸／函數」工具）寫 JSON，程式渲染成精確的 SVG。
 *
 * 設計重點：
 * - 一律使用「數學座標」（y 軸朝上）。沒給 view 時，程式依所有元素自動算出範圍。
 * - 點可以命名（name），其他元素用名稱引用，例如 segment from "A" to "B"，比較不容易寫錯座標。
 * - 文字裡用 $...$ 包住的部分以 LaTeX 渲染（支援 \ce{} 化學式），其他部分是一般文字（可中文）。
 * - 3D：預設用斜投影（x 軸朝左下、y 軸朝右、z 軸朝上），適合國中的長方體、坐標空間示意；
 *   給 view3d（方位角、仰角）或畫曲面、空間曲線時，改用可旋轉的正投影（SPEC §11.2）。
 * - 科學繪圖：x = g(y)、方程式 F(x, y) = 0、不等式區域、參數式、曲面 z = f(x, y)、空間曲線。
 * - 純函式、不依賴 DOM，Node 與瀏覽器都能跑。
 */
import { compile } from "mathjs";
import { texHasError, texToSvg } from "./tex";
import {
  compileFn,
  contourSegments,
  DEFAULT_VIEW3D,
  equationToZero,
  joinSegments,
  levelColor,
  makeProjector,
  parseInequality,
  regionCells,
  sampleCurve,
  surfaceQuads,
  type Quad,
  type View3d,
} from "./plot";

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type Pt = Vec2 | string;
export type Pt3 = Vec3 | string;
export type Dir = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw" | "c";

export interface Style {
  color?: string;
  width?: number;
  dashed?: boolean;
  fill?: string;
  opacity?: number;
}

export type FigureElement =
  | { type: "point"; at: Pt; name?: string; label?: string; labelPos?: Dir; hidden?: boolean; style?: Style }
  | { type: "segment"; from: Pt; to: Pt; label?: string; labelPos?: Dir; arrow?: "none" | "end" | "start" | "both"; ticks?: number; style?: Style }
  | { type: "line"; through: [Pt, Pt]; label?: string; style?: Style }
  | { type: "ray"; from: Pt; through: Pt; style?: Style }
  | { type: "polygon"; points: Pt[]; closed?: boolean; label?: string; style?: Style }
  | { type: "circle"; center: Pt; radius: number; style?: Style }
  | { type: "arc"; center: Pt; radius: number; start: number; end: number; style?: Style }
  | { type: "angle"; vertex: Pt; from: Pt; to: Pt; label?: string; right?: boolean; radius?: number; style?: Style }
  | { type: "function"; expr: string; domain?: [number, number]; label?: string; samples?: number; style?: Style }
  | { type: "text"; at: Pt; text: string; size?: number; anchor?: "start" | "middle" | "end"; style?: Style }
  | { type: "rect"; from: Pt; to: Pt; style?: Style }
  | { type: "point3d"; at: Pt3; name?: string; label?: string; labelPos?: Dir; hidden?: boolean; style?: Style }
  | { type: "segment3d"; from: Pt3; to: Pt3; arrow?: "none" | "end" | "start" | "both"; label?: string; style?: Style }
  | { type: "polygon3d"; points: Pt3[]; style?: Style }
  | { type: "image"; href: string; from: Pt; to: Pt; opacity?: number }
  // 科學繪圖（SPEC §11.2）
  | { type: "xfunction"; expr: string; domain?: [number, number]; label?: string; style?: Style }
  | { type: "implicit"; expr: string; label?: string; style?: Style }
  | { type: "inequality"; exprs: string[]; label?: string; boundary?: boolean; style?: Style }
  | { type: "parametric"; x: string; y: string; t: [number, number]; label?: string; samples?: number; style?: Style }
  | { type: "surface"; expr: string; x: [number, number]; y: [number, number]; grid?: number; style?: Style }
  | { type: "curve3d"; x: string; y: string; z: string; t: [number, number]; label?: string; samples?: number; style?: Style };

export interface AxisOpt {
  label?: string;
  step?: number;
  ticks?: boolean;
  tickLabels?: boolean;
}

export interface FigureSpec {
  width?: number;
  height?: number;
  view?: { xMin: number; xMax: number; yMin: number; yMax: number; aspect?: "equal" | "fit" };
  axes?: { x?: AxisOpt | boolean; y?: AxisOpt | boolean; grid?: boolean | number; origin?: boolean };
  axes3d?: { length?: number; labels?: [string, string, string] } | boolean;
  /** 3D 的觀看角度（度）：給了就用可旋轉的正投影 */
  view3d?: View3d;
  background?: string;
  elements: FigureElement[];
}

export interface RenderResult {
  svg: string;
  width: number;
  height: number;
  warnings: string[];
}

const FONT = `'Noto Sans TC','PingFang TC','Microsoft JhengHei','Heiti TC',sans-serif`;
const INK = "#1f2937";
const PAD = 28;

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function fmt(n: number): string {
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : "0";
}

function isVec2(p: unknown): p is Vec2 {
  return Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === "number" && Number.isFinite(v));
}
function isVec3(p: unknown): p is Vec3 {
  return Array.isArray(p) && p.length === 3 && p.every((v) => typeof v === "number" && Number.isFinite(v));
}

const K3 = 0.5 * Math.SQRT1_2; // 斜投影：x 軸長度縮半、45°
export function project3(p: Vec3): Vec2 {
  const [x, y, z] = p;
  return [y - x * K3, z - x * K3];
}

/** 格線／刻度間距：必須是正的有限數，而且整個範圍最多 200 格；不合理時改用自動間距（避免迴圈卡死） */
export function safeStep(step: unknown, range: number): number {
  const auto = niceStep(range);
  if (typeof step !== "number" || !Number.isFinite(step) || step <= 0) return auto;
  return range / step > 200 ? auto : step;
}

function niceStep(range: number): number {
  const raw = range / 8;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / pow;
  const nice = m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10;
  return nice * pow;
}

export function renderFigure(specIn: FigureSpec): RenderResult {
  const warnings: string[] = [];
  const spec: FigureSpec = { ...specIn, elements: Array.isArray(specIn?.elements) ? specIn.elements : [] };
  if (!Array.isArray(specIn?.elements)) warnings.push("spec.elements 必須是陣列");
  const W = clamp(spec.width ?? 480, 160, 1200);
  const H = clamp(spec.height ?? 360, 120, 1200);

  // ---- 0. 3D：曲面、空間曲線先算好，決定投影方式與 z 的縮放 ----
  const surfaces = new Map<number, { quads: Quad[] }>();
  const curves3 = new Map<number, number[][][]>();
  let ext3 = 0;
  let zExt = 0;
  spec.elements.forEach((el, idx) => {
    try {
      if (el.type === "surface") {
        const f = compileFn(el.expr.replace(/^\s*z\s*=\s*/, ""));
        const xr = range2(el.x, [-3, 3]);
        const yr = range2(el.y, [-3, 3]);
        const r = surfaceQuads((x, y) => f({ x, y }), xr, yr, clamp(el.grid ?? 24, 6, 60));
        surfaces.set(idx, r);
        ext3 = Math.max(ext3, ...xr.map(Math.abs), ...yr.map(Math.abs));
        zExt = Math.max(zExt, Math.abs(r.zMin), Math.abs(r.zMax));
      } else if (el.type === "curve3d") {
        const fx = compileFn(el.x);
        const fy = compileFn(el.y);
        const fz = compileFn(el.z);
        const [t0, t1] = range2(el.t, [0, 2 * Math.PI]);
        const pieces = sampleCurve([(t) => fx({ t }), (t) => fy({ t }), (t) => fz({ t })], t0, t1, clamp(el.samples ?? 400, 20, 4000), Infinity);
        curves3.set(idx, pieces);
        for (const piece of pieces) for (const q of piece) (ext3 = Math.max(ext3, Math.abs(q[0]), Math.abs(q[1]))), (zExt = Math.max(zExt, Math.abs(q[2])));
      }
    } catch (e) {
      warnings.push(`elements[${idx}]（${el.type}）：${(e as Error).message}`);
    }
  });
  const rotated = !!spec.view3d || surfaces.size > 0 || curves3.size > 0;
  // z 比 x、y 大很多時壓扁一點，圖才看得清楚（3D 軸沒有刻度，不影響判讀）
  const zScale = rotated && ext3 > 0 && zExt > 1.6 * ext3 ? (1.6 * ext3) / zExt : 1;
  const projector = makeProjector(spec.view3d ?? DEFAULT_VIEW3D, zScale);
  const proj3 = (p: Vec3): Vec2 => (rotated ? projector.project(p) : project3(p));
  if (rotated && spec.axes3d && (spec.axes3d === true || spec.axes3d.length == null) && (ext3 || zExt)) {
    spec.axes3d = { ...(spec.axes3d === true ? {} : spec.axes3d), length: Math.max(1, Math.max(ext3, zExt * zScale) * 1.25) };
  }

  // ---- 1. 命名點 ----
  const named = new Map<string, Vec2>();
  const named3 = new Map<string, Vec3>();
  for (const el of spec.elements) {
    if (el.type === "point" && el.name && isVec2(el.at)) named.set(el.name, el.at);
    if (el.type === "point3d" && el.name && isVec3(el.at)) {
      named3.set(el.name, el.at);
      named.set(el.name, proj3(el.at));
    }
  }
  const resolve = (p: Pt | undefined, ctx: string): Vec2 | null => {
    if (isVec2(p)) return p;
    if (typeof p === "string" && named.has(p)) return named.get(p)!;
    warnings.push(`${ctx}：找不到點 ${JSON.stringify(p)}（請用 [x, y] 或已命名的點）`);
    return null;
  };
  const resolve3 = (p: Pt3 | undefined, ctx: string): Vec2 | null => {
    if (isVec3(p)) return proj3(p);
    if (typeof p === "string" && named.has(p)) return named.get(p)!;
    warnings.push(`${ctx}：找不到 3D 點 ${JSON.stringify(p)}（請用 [x, y, z] 或已命名的點）`);
    return null;
  };

  // ---- 2. 範圍 ----
  let view = spec.view;
  if (!view || ![view.xMin, view.xMax, view.yMin, view.yMax].every((v) => typeof v === "number" && Number.isFinite(v)) || view.xMax <= view.xMin || view.yMax <= view.yMin) {
    if (spec.view) warnings.push("view 範圍不合法，改用自動範圍");
    view = autoView(spec, named, proj3, surfaces, curves3);
  }
  const aspect = view.aspect ?? "equal";
  let sx = (W - 2 * PAD) / (view.xMax - view.xMin);
  let sy = (H - 2 * PAD) / (view.yMax - view.yMin);
  let ox = PAD;
  let oy = PAD;
  if (aspect === "equal") {
    const s = Math.min(sx, sy);
    ox += ((W - 2 * PAD) - s * (view.xMax - view.xMin)) / 2;
    oy += ((H - 2 * PAD) - s * (view.yMax - view.yMin)) / 2;
    sx = sy = s;
  }
  const v = view;
  const X = (x: number) => ox + (x - v.xMin) * sx;
  const Y = (y: number) => H - oy - (y - v.yMin) * sy;
  const P = (p: Vec2): Vec2 => [X(p[0]), Y(p[1])];

  const body: string[] = [];
  const labels: string[] = [];
  /** 曲線末端的標籤：靠近右邊時放左邊、靠近上緣時放下面，避免被切掉 */
  const curveDir = (px: number, py: number): Dir => (px > W * 0.72 ? (py < H * 0.25 ? "sw" : "nw") : py < H * 0.18 ? "se" : "ne");

  // ---- 3. 坐標軸 ----
  if (spec.axes) drawAxes2d(spec.axes, v, X, Y, body, labels, W, H);
  // 3D 軸：有曲面、空間曲線時畫在最上面（不然會被曲面蓋住）
  const axes3dBody: string[] = [];
  if (spec.axes3d) drawAxes3d(spec.axes3d === true ? {} : spec.axes3d, P, proj3, axes3dBody, labels);
  if (!rotated) body.push(...axes3dBody);

  // ---- 4. 元素 ----
  spec.elements.forEach((el, idx) => {
    const ctx = `elements[${idx}]（${(el as { type?: string }).type ?? "?"}）`;
    try {
      switch (el.type) {
        case "point":
        case "point3d": {
          const at = el.type === "point" ? resolve(el.at, ctx) : resolve3(el.at, ctx);
          if (!at) return;
          const [px, py] = P(at);
          if (!el.hidden) body.push(`<circle cx="${fmt(px)}" cy="${fmt(py)}" r="3.2" fill="${esc(el.style?.color ?? INK)}"/>`);
          const text = el.label ?? el.name;
          if (text) labels.push(placeLabel(text, px, py, el.labelPos ?? "ne", 15, el.style?.color));
          return;
        }
        case "segment":
        case "segment3d": {
          const a = el.type === "segment" ? resolve(el.from, ctx) : resolve3(el.from, ctx);
          const b = el.type === "segment" ? resolve(el.to, ctx) : resolve3(el.to, ctx);
          if (!a || !b) return;
          const [ax, ay] = P(a);
          const [bx, by] = P(b);
          body.push(lineSvg(ax, ay, bx, by, el.style));
          const color = el.style?.color ?? INK;
          if (el.arrow === "end" || el.arrow === "both") body.push(arrowHead(ax, ay, bx, by, color));
          if (el.arrow === "start" || el.arrow === "both") body.push(arrowHead(bx, by, ax, ay, color));
          if (el.type === "segment" && el.ticks) body.push(tickMarks(ax, ay, bx, by, el.ticks, color));
          if (el.label) {
            const mx = (ax + bx) / 2;
            const my = (ay + by) / 2;
            const pos = el.type === "segment" && el.labelPos ? el.labelPos : perpendicularDir(ax, ay, bx, by);
            labels.push(placeLabel(el.label, mx, my, pos, 14, el.style?.color));
          }
          return;
        }
        case "line":
        case "ray": {
          const a = resolve(el.type === "line" ? el.through?.[0] : el.from, ctx);
          const b = resolve(el.type === "line" ? el.through?.[1] : el.through, ctx);
          if (!a || !b) return;
          const [ax, ay] = P(a);
          const [bx, by] = P(b);
          const dx = bx - ax;
          const dy = by - ay;
          const len = Math.hypot(dx, dy) || 1;
          const far = (W + H) * 2;
          const ux = (dx / len) * far;
          const uy = (dy / len) * far;
          const sx0 = el.type === "line" ? ax - ux : ax;
          const sy0 = el.type === "line" ? ay - uy : ay;
          body.push(lineSvg(sx0, sy0, ax + ux, ay + uy, el.style));
          if (el.type === "line" && el.label) labels.push(placeLabel(el.label, bx, by, "ne", 14, el.style?.color));
          return;
        }
        case "polygon":
        case "polygon3d": {
          const pts = (el.points ?? []).map((p, i) =>
            el.type === "polygon" ? resolve(p as Pt, `${ctx}.points[${i}]`) : resolve3(p as Pt3, `${ctx}.points[${i}]`),
          );
          if (pts.some((p) => !p) || pts.length < 2) return;
          const d = (pts as Vec2[]).map((p, i) => `${i ? "L" : "M"}${fmt(X(p[0]))},${fmt(Y(p[1]))}`).join(" ");
          const closed = el.type === "polygon3d" || el.closed !== false;
          body.push(`<path d="${d}${closed ? " Z" : ""}" ${strokeAttrs(el.style)} fill="${esc(el.style?.fill ?? "none")}"${opacityAttr(el.style)}/>`);
          if (el.type === "polygon" && el.label) {
            const c = centroid(pts as Vec2[]);
            labels.push(placeLabel(el.label, X(c[0]), Y(c[1]), "c", 14, el.style?.color));
          }
          return;
        }
        case "circle": {
          const c = resolve(el.center, ctx);
          if (!c || !(el.radius > 0)) return;
          const [cx, cy] = P(c);
          body.push(`<ellipse cx="${fmt(cx)}" cy="${fmt(cy)}" rx="${fmt(el.radius * sx)}" ry="${fmt(el.radius * sy)}" ${strokeAttrs(el.style)} fill="${esc(el.style?.fill ?? "none")}"${opacityAttr(el.style)}/>`);
          return;
        }
        case "arc": {
          const c = resolve(el.center, ctx);
          if (!c || !(el.radius > 0)) return;
          const pts: string[] = [];
          const span = el.end - el.start;
          const n = Math.min(720, Math.max(8, Math.ceil(Math.abs(span) / 4))); // 上限：避免 span 很大時取樣太多
          for (let i = 0; i <= n; i++) {
            const t = ((el.start + (span * i) / n) * Math.PI) / 180;
            pts.push(`${i ? "L" : "M"}${fmt(X(c[0] + el.radius * Math.cos(t)))},${fmt(Y(c[1] + el.radius * Math.sin(t)))}`);
          }
          body.push(`<path d="${pts.join(" ")}" ${strokeAttrs(el.style)} fill="none"/>`);
          return;
        }
        case "angle": {
          const o = resolve(el.vertex, ctx);
          const a = resolve(el.from, ctx);
          const b = resolve(el.to, ctx);
          if (!o || !a || !b) return;
          body.push(...angleMark(P(o), P(a), P(b), el, labels));
          return;
        }
        case "function": {
          const [d0, d1] = el.domain ?? [v.xMin, v.xMax];
          let fn: (x: number) => number;
          try {
            const code = compile(el.expr.replace(/^\s*y\s*=\s*/, ""));
            fn = (x: number) => Number(code.evaluate({ x }));
          } catch (e) {
            warnings.push(`${ctx}：函數 ${el.expr} 無法解析（${(e as Error).message}）。請用 mathjs 語法，例如 2*x^2-3*x+1、sqrt(x)、sin(x)`);
            return;
          }
          const n = clamp(el.samples ?? 240, 20, 2000);
          const parts: string[] = [];
          let pen = false;
          let lastY = NaN;
          let lastPoint: Vec2 | null = null;
          const yLimit = (v.yMax - v.yMin) * 4;
          for (let i = 0; i <= n; i++) {
            const x = d0 + ((d1 - d0) * i) / n;
            let y = NaN;
            try {
              y = fn(x);
            } catch {
              y = NaN;
            }
            const bad = !Number.isFinite(y) || y > v.yMax + yLimit || y < v.yMin - yLimit || (pen && Math.abs(y - lastY) > yLimit / 2);
            if (bad) {
              pen = false;
              lastY = y;
              continue;
            }
            parts.push(`${pen ? "L" : "M"}${fmt(X(x))},${fmt(Y(y))}`);
            pen = true;
            lastY = y;
            lastPoint = [x, y];
          }
          if (parts.length === 0) {
            warnings.push(`${ctx}：函數 ${el.expr} 在定義域內沒有可畫的點`);
            return;
          }
          body.push(`<path d="${parts.join(" ")}" ${strokeAttrs({ width: 2, ...el.style })} fill="none" clip-path="url(#plot-clip)"/>`);
          if (el.label && lastPoint) labels.push(placeLabel(el.label, X(lastPoint[0]), Y(lastPoint[1]), curveDir(X(lastPoint[0]), Y(lastPoint[1])), 14, el.style?.color));
          return;
        }
        case "xfunction": {
          const g = compileFn(el.expr.replace(/^\s*x\s*=\s*/, ""));
          const [d0, d1] = el.domain ?? [v.yMin, v.yMax];
          // 只畫看得到的部分（跑出 x 範圍的地方斷開）
          const margin = (v.xMax - v.xMin) * 0.02;
          const gx = (y: number) => {
            const x = g({ y });
            return x >= v.xMin - margin && x <= v.xMax + margin ? x : NaN;
          };
          const pieces = sampleCurve([gx, (y) => y], d0, d1, 400, (v.xMax - v.xMin) * 2);
          if (!pieces.length) return void warnings.push(`${ctx}：x = ${el.expr} 在範圍內沒有可畫的點`);
          body.push(`<path d="${pieces.map((pc) => polyD(pc as Vec2[], P)).join(" ")}" ${strokeAttrs({ width: 2, ...el.style })} fill="none" clip-path="url(#plot-clip)"/>`);
          const last = pieces[pieces.length - 1][pieces[pieces.length - 1].length - 1];
          if (el.label) labels.push(placeLabel(el.label, X(last[0]), Y(last[1]), curveDir(X(last[0]), Y(last[1])), 14, el.style?.color));
          return;
        }
        case "implicit": {
          const F = compileFn(equationToZero(el.expr));
          const lines = joinSegments(contourSegments((x, y) => F({ x, y }), v, 140));
          if (!lines.length) return void warnings.push(`${ctx}：${el.expr} 在範圍內沒有可畫的部分`);
          body.push(`<path d="${lines.map((l) => polyD(l, P)).join(" ")}" ${strokeAttrs({ width: 2, ...el.style })} fill="none" clip-path="url(#plot-clip)"/>`);
          if (el.label) {
            const l = lines[0];
            const q = l[Math.floor(l.length / 2)];
            labels.push(placeLabel(el.label, X(q[0]), Y(q[1]), "ne", 14, el.style?.color));
          }
          return;
        }
        case "inequality": {
          const conds = (Array.isArray(el.exprs) ? el.exprs : []).flatMap((e) => parseInequality(e));
          if (!conds.length) return void warnings.push(`${ctx}：exprs 至少要有一條不等式`);
          const gs = conds.map((c) => {
            const g = compileFn(c.g);
            return (x: number, y: number) => g({ x, y });
          });
          const color = el.style?.fill ?? el.style?.color ?? "#2563eb";
          // 邊界線用 style.color（沒給就用藍色），不要跟著淺色的填色而看不清楚
          const lineColor = el.style?.color ?? "#2563eb";
          const { rects, polys } = regionCells(gs, v, 110);
          if (!rects.length && !polys.length) warnings.push(`${ctx}：這些不等式在範圍內沒有共同的區域`);
          // 區域：同色、整組一次透明（相鄰的格子不會疊出接縫）
          const d = [
            ...rects.map(([x0, y0, x1, y1]) => `M${fmt(X(x0))},${fmt(Y(y0))} H${fmt(X(x1))} V${fmt(Y(y1))} H${fmt(X(x0))} Z`),
            ...polys.map((pg) => `${polyD(pg, P)} Z`),
          ].join(" ");
          // 明確給了淺色填色時透明度高一點（不然幾乎看不到）
          const opacity = el.style?.opacity ?? (el.style?.fill ? 0.6 : 0.28);
          body.push(`<g opacity="${fmt(opacity)}" clip-path="url(#plot-clip)"><path d="${d}" fill="${esc(color)}" stroke="${esc(color)}" stroke-width="0.8"/></g>`);
          if (el.boundary !== false) {
            // 邊界：< 、> 用虛線（不含邊界），≤、≥ 用實線
            for (const [i, c] of conds.entries()) {
              const lines = joinSegments(contourSegments(gs[i], v, 140));
              if (lines.length)
                body.push(`<path d="${lines.map((l) => polyD(l, P)).join(" ")}" ${strokeAttrs({ color: lineColor, width: 1.8, dashed: c.strict })} fill="none" clip-path="url(#plot-clip)"/>`);
            }
          }
          if (el.label && (rects.length || polys.length)) {
            const cs = [...rects.map((r) => [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2]), ...polys.map((pg) => pg[0])];
            const cx = cs.reduce((a, q) => a + q[0], 0) / cs.length;
            const cy = cs.reduce((a, q) => a + q[1], 0) / cs.length;
            labels.push(placeLabel(el.label, X(cx), Y(cy), "c", 14, el.style?.color));
          }
          return;
        }
        case "parametric": {
          const fx = compileFn(el.x);
          const fy = compileFn(el.y);
          const [t0, t1] = range2(el.t, [0, 2 * Math.PI]);
          const span = Math.max(v.xMax - v.xMin, v.yMax - v.yMin);
          const pieces = sampleCurve([(t) => fx({ t }), (t) => fy({ t })], t0, t1, clamp(el.samples ?? 400, 20, 4000), span);
          if (!pieces.length) return void warnings.push(`${ctx}：參數式在 t 的範圍內沒有可畫的點`);
          body.push(`<path d="${pieces.map((pc) => polyD(pc as Vec2[], P)).join(" ")}" ${strokeAttrs({ width: 2, ...el.style })} fill="none" clip-path="url(#plot-clip)"/>`);
          const last = pieces[pieces.length - 1][pieces[pieces.length - 1].length - 1];
          if (el.label) labels.push(placeLabel(el.label, X(last[0]), Y(last[1]), curveDir(X(last[0]), Y(last[1])), 14, el.style?.color));
          return;
        }
        case "surface": {
          const r = surfaces.get(idx);
          if (!r) return;
          // 由遠到近畫（畫家演算法）
          const items = r.quads
            .map((q) => ({ q, depth: q.pts.reduce((a, p) => a + projector.depth(p), 0) / 4 }))
            .sort((a, b) => a.depth - b.depth);
          for (const { q } of items) {
            const d = q.pts.map((p3, i) => {
              const [px, py] = P(proj3(p3));
              return `${i ? "L" : "M"}${fmt(px)},${fmt(py)}`;
            });
            body.push(`<path d="${d.join(" ")} Z" fill="${esc(el.style?.fill ?? levelColor(q.level))}" stroke="${esc(el.style?.color ?? "#475569")}" stroke-width="${fmt(el.style?.width ?? 0.5)}" fill-opacity="${fmt(el.style?.opacity ?? 0.92)}"/>`);
          }
          return;
        }
        case "curve3d": {
          const pieces = curves3.get(idx);
          if (!pieces?.length) return void warnings.push(`${ctx}：空間曲線在 t 的範圍內沒有可畫的點`);
          body.push(`<path d="${pieces.map((pc) => polyD(pc.map((q) => proj3(q as Vec3)), P)).join(" ")}" ${strokeAttrs({ width: 2, ...el.style })} fill="none"/>`);
          const lastPiece = pieces[pieces.length - 1];
          if (el.label) {
            const [lx, ly] = P(proj3(lastPiece[lastPiece.length - 1] as Vec3));
            labels.push(placeLabel(el.label, lx, ly, curveDir(lx, ly), 14, el.style?.color));
          }
          return;
        }
        case "text": {
          const at = resolve(el.at, ctx);
          if (!at) return;
          const [px, py] = P(at);
          const anchor = el.anchor ?? "middle";
          labels.push(richText(el.text, px, py, el.size ?? 15, anchor, el.style?.color ?? INK));
          return;
        }
        case "rect": {
          const a = resolve(el.from, ctx);
          const b = resolve(el.to, ctx);
          if (!a || !b) return;
          const [ax, ay] = P(a);
          const [bx, by] = P(b);
          body.push(`<rect x="${fmt(Math.min(ax, bx))}" y="${fmt(Math.min(ay, by))}" width="${fmt(Math.abs(bx - ax))}" height="${fmt(Math.abs(by - ay))}" ${strokeAttrs(el.style)} fill="${esc(el.style?.fill ?? "none")}"${opacityAttr(el.style)}/>`);
          return;
        }
        case "image": {
          const a = resolve(el.from, ctx);
          const b = resolve(el.to, ctx);
          if (!a || !b || typeof el.href !== "string") return;
          const [ax, ay] = P(a);
          const [bx, by] = P(b);
          body.push(`<image href="${esc(el.href)}" x="${fmt(Math.min(ax, bx))}" y="${fmt(Math.min(ay, by))}" width="${fmt(Math.abs(bx - ax))}" height="${fmt(Math.abs(by - ay))}" preserveAspectRatio="xMidYMid meet"${el.opacity != null ? ` opacity="${fmt(el.opacity)}"` : ""}/>`);
          return;
        }
        default:
          warnings.push(`${ctx}：不支援的元素類型`);
      }
    } catch (e) {
      warnings.push(`${ctx}：${(e as Error).message}`);
    }
  });

  if (rotated) body.push(...axes3dBody);

  for (const l of labels) {
    const err = texHasError(l);
    if (err) warnings.push(`LaTeX 錯誤：${err}`);
  }

  const bg = spec.background ?? "#ffffff";
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${esc(FONT)}">`,
    `<defs><clipPath id="plot-clip"><rect x="0" y="0" width="${W}" height="${H}"/></clipPath></defs>`,
    bg === "none" ? "" : `<rect x="0" y="0" width="${W}" height="${H}" fill="${esc(bg)}"/>`,
    `<g stroke-linecap="round" stroke-linejoin="round">`,
    ...body,
    `</g>`,
    ...labels,
    `</svg>`,
  ].join("\n");
  return { svg, width: W, height: H, warnings };
}

// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
}

/** 範圍 [a, b]：不合法時用預設 */
function range2(r: unknown, fallback: [number, number]): [number, number] {
  return Array.isArray(r) && r.length === 2 && r.every((x) => typeof x === "number" && Number.isFinite(x)) && r[1] > r[0] ? [r[0], r[1]] : fallback;
}

/** 折線的 path（數學座標 → 畫面座標） */
function polyD(pts: Vec2[], P: (p: Vec2) => Vec2): string {
  return pts
    .map((q, i) => {
      const [px, py] = P(q);
      return `${i ? "L" : "M"}${fmt(px)},${fmt(py)}`;
    })
    .join(" ");
}

function autoView(
  spec: FigureSpec,
  named: Map<string, Vec2>,
  proj3: (p: Vec3) => Vec2,
  surfaces: Map<number, { quads: Quad[] }>,
  curves3: Map<number, number[][][]>,
): NonNullable<FigureSpec["view"]> {
  const xs: number[] = [];
  const ys: number[] = [];
  const add = (p: Vec2 | null) => {
    if (p) {
      xs.push(p[0]);
      ys.push(p[1]);
    }
  };
  const quiet = (p: Pt | undefined) => (isVec2(p) ? p : typeof p === "string" ? named.get(p) ?? null : null);
  const quiet3 = (p: Pt3 | undefined) => (isVec3(p) ? proj3(p) : typeof p === "string" ? named.get(p) ?? null : null);
  for (const q of surfaces.values()) for (const quad of q.quads) for (const p of quad.pts) add(proj3(p));
  for (const pieces of curves3.values()) for (const pc of pieces) for (const p of pc) add(proj3(p as Vec3));
  for (const el of spec.elements) {
    switch (el.type) {
      case "point":
      case "text":
        add(quiet(el.at));
        break;
      case "point3d":
        add(quiet3(el.at));
        break;
      case "segment":
      case "rect":
      case "image":
        add(quiet(el.from));
        add(quiet(el.to));
        break;
      case "segment3d":
        add(quiet3(el.from));
        add(quiet3(el.to));
        break;
      case "ray":
        add(quiet(el.from));
        add(quiet(el.through));
        break;
      case "line":
        el.through?.forEach((p) => add(quiet(p)));
        break;
      case "polygon":
        el.points?.forEach((p) => add(quiet(p)));
        break;
      case "polygon3d":
        el.points?.forEach((p) => add(quiet3(p)));
        break;
      case "circle":
      case "arc": {
        const c = quiet(el.center);
        if (c) {
          add([c[0] - el.radius, c[1] - el.radius]);
          add([c[0] + el.radius, c[1] + el.radius]);
        }
        break;
      }
      case "angle":
        add(quiet(el.vertex));
        break;
      case "xfunction": {
        const [a, b] = el.domain ?? [-5, 5];
        ys.push(a, b);
        try {
          const g = compileFn(el.expr.replace(/^\s*x\s*=\s*/, ""));
          for (let i = 0; i <= 40; i++) {
            const x = g({ y: a + ((b - a) * i) / 40 });
            if (Number.isFinite(x)) xs.push(x);
          }
        } catch {
          /* 交給主迴圈報錯 */
        }
        break;
      }
      case "parametric": {
        try {
          const fx = compileFn(el.x);
          const fy = compileFn(el.y);
          const [t0, t1] = range2(el.t, [0, 2 * Math.PI]);
          for (let i = 0; i <= 80; i++) {
            const t = t0 + ((t1 - t0) * i) / 80;
            const x = fx({ t });
            const y = fy({ t });
            if (Number.isFinite(x) && Number.isFinite(y)) add([x, y]);
          }
        } catch {
          /* 交給主迴圈報錯 */
        }
        break;
      }
      case "function": {
        const [a, b] = el.domain ?? [-5, 5];
        xs.push(a, b);
        try {
          const code = compile(el.expr.replace(/^\s*y\s*=\s*/, ""));
          for (let i = 0; i <= 40; i++) {
            const y = Number(code.evaluate({ x: a + ((b - a) * i) / 40 }));
            if (Number.isFinite(y)) ys.push(y);
          }
        } catch {
          /* 交給主迴圈報錯 */
        }
        break;
      }
    }
  }
  if (spec.axes3d) {
    const len = (spec.axes3d === true ? undefined : spec.axes3d.length) ?? 4;
    add(proj3([len, 0, 0]));
    add(proj3([0, len, 0]));
    add(proj3([0, 0, len]));
    add([0, 0]);
  }
  if (spec.axes) {
    xs.push(0);
    ys.push(0);
  }
  if (xs.length === 0) return { xMin: -5, xMax: 5, yMin: -5, yMax: 5 };
  let xMin = Math.min(...xs);
  let xMax = Math.max(...xs);
  let yMin = Math.min(...ys);
  let yMax = Math.max(...ys);
  const span = Math.max(xMax - xMin, yMax - yMin, 1);
  const m = span * 0.12;
  if (xMax - xMin < 1e-9) {
    xMin -= span / 2;
    xMax += span / 2;
  }
  if (yMax - yMin < 1e-9) {
    yMin -= span / 2;
    yMax += span / 2;
  }
  return { xMin: xMin - m, xMax: xMax + m, yMin: yMin - m, yMax: yMax + m };
}

function strokeAttrs(style: Style | undefined): string {
  const color = style?.color ?? INK;
  const width = style?.width ?? 1.8;
  const dash = style?.dashed ? ` stroke-dasharray="6 4"` : "";
  return `stroke="${esc(color)}" stroke-width="${fmt(width)}"${dash}`;
}

function opacityAttr(style: Style | undefined): string {
  return style?.opacity != null ? ` opacity="${fmt(style.opacity)}"` : "";
}

function lineSvg(ax: number, ay: number, bx: number, by: number, style?: Style): string {
  return `<line x1="${fmt(ax)}" y1="${fmt(ay)}" x2="${fmt(bx)}" y2="${fmt(by)}" ${strokeAttrs(style)}${opacityAttr(style)}/>`;
}

function arrowHead(ax: number, ay: number, bx: number, by: number, color: string, size = 10): string {
  const ang = Math.atan2(by - ay, bx - ax);
  const p1: Vec2 = [bx - size * Math.cos(ang - 0.4), by - size * Math.sin(ang - 0.4)];
  const p2: Vec2 = [bx - size * Math.cos(ang + 0.4), by - size * Math.sin(ang + 0.4)];
  return `<path d="M${fmt(bx)},${fmt(by)} L${fmt(p1[0])},${fmt(p1[1])} L${fmt(p2[0])},${fmt(p2[1])} Z" fill="${esc(color)}" stroke="none"/>`;
}

function tickMarks(ax: number, ay: number, bx: number, by: number, count: number, color: string): string {
  const mx = (ax + bx) / 2;
  const my = (ay + by) / 2;
  const len = Math.hypot(bx - ax, by - ay) || 1;
  const ux = (bx - ax) / len;
  const uy = (by - ay) / len;
  const nx = -uy;
  const ny = ux;
  const out: string[] = [];
  const n = Math.min(4, Math.max(1, Math.round(count)));
  for (let i = 0; i < n; i++) {
    const off = (i - (n - 1) / 2) * 5;
    const cx = mx + ux * off;
    const cy = my + uy * off;
    out.push(`<line x1="${fmt(cx - nx * 6)}" y1="${fmt(cy - ny * 6)}" x2="${fmt(cx + nx * 6)}" y2="${fmt(cy + ny * 6)}" stroke="${esc(color)}" stroke-width="1.6"/>`);
  }
  return out.join("");
}

function perpendicularDir(ax: number, ay: number, bx: number, by: number): Dir {
  // 標在線段「上方/右方」：取垂直方向中 y 較小（螢幕往上）的那邊
  let nx = -(by - ay);
  let ny = bx - ax;
  if (ny > 0 || (ny === 0 && nx < 0)) {
    nx = -nx;
    ny = -ny;
  }
  const ang = Math.atan2(-ny, nx); // 轉回數學角度
  return angleToDir(ang);
}

function angleToDir(rad: number): Dir {
  const dirs: Dir[] = ["e", "ne", "n", "nw", "w", "sw", "s", "se"];
  const idx = Math.round(((rad * 180) / Math.PI + 360) / 45) % 8;
  return dirs[idx];
}

function centroid(pts: Vec2[]): Vec2 {
  const n = pts.length;
  return [pts.reduce((s, p) => s + p[0], 0) / n, pts.reduce((s, p) => s + p[1], 0) / n];
}

function angleMark(o: Vec2, a: Vec2, b: Vec2, el: Extract<FigureElement, { type: "angle" }>, labels: string[]): string[] {
  const color = el.style?.color ?? INK;
  const r = el.radius ?? 22;
  const a1 = Math.atan2(a[1] - o[1], a[0] - o[0]);
  const a2 = Math.atan2(b[1] - o[1], b[0] - o[0]);
  let diff = a2 - a1;
  while (diff <= -Math.PI) diff += 2 * Math.PI;
  while (diff > Math.PI) diff -= 2 * Math.PI;
  const mid = a1 + diff / 2;
  const out: string[] = [];
  if (el.right) {
    const s = r * 0.6;
    const u: Vec2 = [Math.cos(a1), Math.sin(a1)];
    const w: Vec2 = [Math.cos(a2), Math.sin(a2)];
    const p1: Vec2 = [o[0] + u[0] * s, o[1] + u[1] * s];
    const p2: Vec2 = [o[0] + (u[0] + w[0]) * s, o[1] + (u[1] + w[1]) * s];
    const p3: Vec2 = [o[0] + w[0] * s, o[1] + w[1] * s];
    out.push(`<path d="M${fmt(p1[0])},${fmt(p1[1])} L${fmt(p2[0])},${fmt(p2[1])} L${fmt(p3[0])},${fmt(p3[1])}" stroke="${esc(color)}" stroke-width="1.5" fill="none"/>`);
  } else {
    const steps = 24;
    const d: string[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = a1 + (diff * i) / steps;
      d.push(`${i ? "L" : "M"}${fmt(o[0] + r * Math.cos(t))},${fmt(o[1] + r * Math.sin(t))}`);
    }
    out.push(`<path d="${d.join(" ")}" stroke="${esc(color)}" stroke-width="1.5" fill="none"/>`);
  }
  if (el.label) {
    const lr = r + 14;
    labels.push(richText(el.label, o[0] + lr * Math.cos(mid), o[1] + lr * Math.sin(mid) + 5, 13, "middle", el.style?.color ?? INK));
  }
  return out;
}

const DIR_OFFSET: Record<Dir, [number, number, "start" | "middle" | "end"]> = {
  n: [0, -10, "middle"],
  ne: [7, -7, "start"],
  e: [9, 5, "start"],
  se: [7, 17, "start"],
  s: [0, 20, "middle"],
  sw: [-7, 17, "end"],
  w: [-9, 5, "end"],
  nw: [-7, -7, "end"],
  c: [0, 5, "middle"],
};

function placeLabel(text: string, px: number, py: number, pos: Dir, size: number, color?: string): string {
  const [dx, dy, anchor] = DIR_OFFSET[pos] ?? DIR_OFFSET.ne;
  return richText(text, px + dx, py + dy, size, anchor, color ?? INK);
}

/** 文字中 $...$ 以 LaTeX 渲染，其他是一般文字。(x, y) 是基線位置。 */
function richText(text: string, x: number, y: number, size: number, anchor: "start" | "middle" | "end", color: string): string {
  const segments = splitTex(String(text));
  if (segments.length === 1 && !segments[0].tex) {
    return `<text x="${fmt(x)}" y="${fmt(y)}" font-size="${size}" text-anchor="${anchor}" fill="${esc(color)}">${esc(segments[0].text)}</text>`;
  }
  // 混合：逐段量寬（一般文字以字數估算），再依 anchor 決定起點
  const ex = size / 2;
  const pieces = segments.map((s) => {
    if (!s.tex) return { kind: "text" as const, text: s.text, width: estimateTextWidth(s.text, size) };
    const t = texToSvg(s.text);
    return { kind: "tex" as const, t, width: t.widthEx * ex };
  });
  const total = pieces.reduce((s, p) => s + p.width, 0);
  let cx = anchor === "start" ? x : anchor === "middle" ? x - total / 2 : x - total;
  const out: string[] = [`<g fill="${esc(color)}" color="${esc(color)}">`];
  for (const p of pieces) {
    if (p.kind === "text") {
      out.push(`<text x="${fmt(cx)}" y="${fmt(y)}" font-size="${size}" fill="${esc(color)}">${esc(p.text)}</text>`);
    } else {
      const h = p.t.heightEx * ex;
      const depth = p.t.depthEx * ex;
      const inner = p.t.svg
        .replace(/^<svg/, `<svg x="${fmt(cx)}" y="${fmt(y - h + depth)}"`)
        .replace(/width="[\d.]+ex"/, `width="${fmt(p.width)}"`)
        .replace(/height="[\d.]+ex"/, `height="${fmt(h)}"`)
        .replace(/style="[^"]*"/, "");
      out.push(inner);
    }
    cx += p.width;
  }
  out.push("</g>");
  return out.join("");
}

export function splitTex(text: string): Array<{ tex: boolean; text: string }> {
  const out: Array<{ tex: boolean; text: string }> = [];
  const re = /\$([^$]+)\$/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ tex: false, text: text.slice(last, m.index) });
    out.push({ tex: true, text: m[1] });
    last = m.index + m[0].length;
  }
  if (last < text.length || out.length === 0) out.push({ tex: false, text: text.slice(last) });
  return out;
}

function estimateTextWidth(text: string, size: number): number {
  let w = 0;
  for (const ch of text) w += /[⺀-￯]/.test(ch) ? size : size * 0.55;
  return w;
}

function drawAxes2d(
  axes: NonNullable<FigureSpec["axes"]>,
  v: NonNullable<FigureSpec["view"]>,
  X: (x: number) => number,
  Y: (y: number) => number,
  body: string[],
  labels: string[],
  W: number,
  H: number,
): void {
  const xo: AxisOpt = typeof axes.x === "object" ? axes.x : axes.x === false ? {} : { ticks: true, tickLabels: true };
  const yo: AxisOpt = typeof axes.y === "object" ? axes.y : axes.y === false ? {} : { ticks: true, tickLabels: true };
  const showX = axes.x !== false;
  const showY = axes.y !== false;
  const xStep = safeStep(xo.step, v.xMax - v.xMin);
  const yStep = safeStep(yo.step, v.yMax - v.yMin);
  // 軸放在 0；0 不在範圍內時貼邊
  const axisY = v.yMin <= 0 && 0 <= v.yMax ? 0 : v.yMin;
  const axisX = v.xMin <= 0 && 0 <= v.xMax ? 0 : v.xMin;
  const left = Math.max(0, X(v.xMin) - 8);
  const right = Math.min(W, X(v.xMax) + 10);
  const top = Math.max(0, Y(v.yMax) - 10);
  const bottom = Math.min(H, Y(v.yMin) + 8);

  if (axes.grid) {
    const gx = typeof axes.grid === "number" ? safeStep(axes.grid, v.xMax - v.xMin) : xStep;
    const gy = typeof axes.grid === "number" ? safeStep(axes.grid, v.yMax - v.yMin) : yStep;
    for (let i = 0, x = Math.ceil(v.xMin / gx) * gx; x <= v.xMax + 1e-9 && i < 400; i++, x += gx) {
      body.push(`<line x1="${fmt(X(x))}" y1="${fmt(Y(v.yMin))}" x2="${fmt(X(x))}" y2="${fmt(Y(v.yMax))}" stroke="#d6dae1" stroke-width="1"/>`);
    }
    for (let i = 0, y = Math.ceil(v.yMin / gy) * gy; y <= v.yMax + 1e-9 && i < 400; i++, y += gy) {
      body.push(`<line x1="${fmt(X(v.xMin))}" y1="${fmt(Y(y))}" x2="${fmt(X(v.xMax))}" y2="${fmt(Y(y))}" stroke="#d6dae1" stroke-width="1"/>`);
    }
  }
  if (showX) {
    body.push(`<line x1="${fmt(left)}" y1="${fmt(Y(axisY))}" x2="${fmt(right)}" y2="${fmt(Y(axisY))}" stroke="${INK}" stroke-width="1.6"/>`);
    body.push(arrowHead(left, Y(axisY), right, Y(axisY), INK, 9));
    labels.push(richText(xo.label ?? "x", right - 2, Y(axisY) + 20, 14, "end", INK));
    if (xo.ticks !== false) {
      for (let i = 0, x = Math.ceil(v.xMin / xStep) * xStep; x <= v.xMax + 1e-9 && i < 400; i++, x += xStep) {
        if (Math.abs(x - axisX) < xStep / 1000 && showY) continue;
        body.push(`<line x1="${fmt(X(x))}" y1="${fmt(Y(axisY) - 4)}" x2="${fmt(X(x))}" y2="${fmt(Y(axisY) + 4)}" stroke="${INK}" stroke-width="1.2"/>`);
        if (xo.tickLabels !== false) labels.push(`<text x="${fmt(X(x))}" y="${fmt(Y(axisY) + 17)}" font-size="12" text-anchor="middle" fill="#4b5563">${fmt(x)}</text>`);
      }
    }
  }
  if (showY) {
    body.push(`<line x1="${fmt(X(axisX))}" y1="${fmt(bottom)}" x2="${fmt(X(axisX))}" y2="${fmt(top)}" stroke="${INK}" stroke-width="1.6"/>`);
    body.push(arrowHead(X(axisX), bottom, X(axisX), top, INK, 9));
    labels.push(richText(yo.label ?? "y", X(axisX) + 8, top + 10, 14, "start", INK));
    if (yo.ticks !== false) {
      for (let i = 0, y = Math.ceil(v.yMin / yStep) * yStep; y <= v.yMax + 1e-9 && i < 400; i++, y += yStep) {
        if (Math.abs(y - axisY) < yStep / 1000 && showX) continue;
        body.push(`<line x1="${fmt(X(axisX) - 4)}" y1="${fmt(Y(y))}" x2="${fmt(X(axisX) + 4)}" y2="${fmt(Y(y))}" stroke="${INK}" stroke-width="1.2"/>`);
        if (yo.tickLabels !== false) labels.push(`<text x="${fmt(X(axisX) - 8)}" y="${fmt(Y(y) + 4)}" font-size="12" text-anchor="end" fill="#4b5563">${fmt(y)}</text>`);
      }
    }
  }
  if (axes.origin !== false && showX && showY && axisX === 0 && axisY === 0) {
    labels.push(`<text x="${fmt(X(0) - 6)}" y="${fmt(Y(0) + 16)}" font-size="12" text-anchor="end" fill="#4b5563">O</text>`);
  }
}

function drawAxes3d(opt: { length?: number; labels?: [string, string, string] }, P: (p: Vec2) => Vec2, project: (p: Vec3) => Vec2, body: string[], labels: string[]): void {
  const len = opt.length ?? 4;
  const names = opt.labels ?? ["x", "y", "z"];
  const o = P(project([0, 0, 0]));
  const ends: Vec3[] = [
    [len, 0, 0],
    [0, len, 0],
    [0, 0, len],
  ];
  ends.forEach((e, i) => {
    const p = P(project(e));
    body.push(`<line x1="${fmt(o[0])}" y1="${fmt(o[1])}" x2="${fmt(p[0])}" y2="${fmt(p[1])}" stroke="${INK}" stroke-width="1.6"/>`);
    body.push(arrowHead(o[0], o[1], p[0], p[1], INK, 9));
    const dir: Dir = i === 0 ? "sw" : i === 1 ? "e" : "n";
    labels.push(placeLabel(names[i], p[0], p[1], dir, 14));
  });
  // 不標原點「O」：它剛好壓在往左下的 x 軸上，看起來像多一個小圈（SPEC §11.1）
}

/** 給 agent 的 DSL 說明（放進 system prompt 與 tool 描述）。 */
export const FIGURE_DSL_GUIDE = `繪圖 spec（JSON）規則：
- 一律用數學座標（y 軸朝上）。可給 view: {xMin, xMax, yMin, yMax, aspect}，aspect 預設 "equal"（等比例，幾何圖必用）；資料圖表（如溫度-時間）兩軸尺度差很多時用 "fit"。沒給 view 會自動依元素範圍決定。
- width / height：圖的像素大小，預設 480×360。
- axes: { x: {label, step}, y: {label, step}, grid: true }，畫 2D 坐標軸（label 可用 LaTeX，如 "$t$ (s)"）。axes3d: { length, labels } 畫 3D 坐標軸（斜投影）。
- elements 陣列，依序繪製。點可命名（name），之後用名稱引用，例如 "A"。
  - {type:"point", at:[x,y], name:"A", label?:"A", labelPos?:"ne|n|nw|w|sw|s|se|e|c", hidden?:true}
  - {type:"segment", from:"A", to:"B", label?:"5", arrow?:"end|start|both", ticks?:1（等長記號）, style?}
  - {type:"line", through:["A","B"]}、{type:"ray", from:"A", through:"B"}
  - {type:"polygon", points:["A","B","C"], closed?:true, style:{fill:"#dbeafe"}}
  - {type:"circle", center:"O", radius:3}、{type:"arc", center:"O", radius:2, start:0, end:90}（角度制、逆時針）
  - {type:"angle", vertex:"B", from:"A", to:"C", label:"$60^\\circ$", right?:true（直角記號）}
  - {type:"function", expr:"-(x+5)^2-20", domain:[-10,0], label:"$y=f(x)$"}（mathjs 語法：^ 次方、sqrt()、sin()）
  - {type:"text", at:[x,y], text:"文字或 $LaTeX$", size?:15, anchor?:"start|middle|end"}
  - {type:"rect", from:[x1,y1], to:[x2,y2]}
  - 3D：{type:"point3d", at:[x,y,z], name}、{type:"segment3d", from, to}、{type:"polygon3d", points:[...]}
  - x = g(y)：{type:"xfunction", expr:"y^2-4", domain?:[yMin,yMax]}
  - 方程式（隱函數）：{type:"implicit", expr:"x^2+y^2=4"}（圓、橢圓、雙曲線等；需要給 view）
  - 不等式區域（交集塗色；< > 的邊界畫虛線、≤ ≥ 畫實線）：{type:"inequality", exprs:["x+y<=4","y>=0","x>=0"], label?:"可行解"}（需要給 view）
  - 參數式：{type:"parametric", x:"cos(t)", y:"sin(t)", t:[0, 2*pi]}
  - 3D 曲面 z = f(x, y)：{type:"surface", expr:"x^2-y^2", x:[-2,2], y:[-2,2], grid?:24}；空間曲線：{type:"curve3d", x:"cos(t)", y:"sin(t)", z:"t/4", t:[0, 12]}。搭配 axes3d:true，可給 view3d:{azimuth:30, elevation:25}（度）調整觀看角度。
- style: {color:"#2563eb", width:2, dashed:true, fill:"#fde68a", opacity:0.5}
- 文字中 $...$ 會用 LaTeX 渲染，支援 \\ce{} 化學式；一般中文直接寫。`;
