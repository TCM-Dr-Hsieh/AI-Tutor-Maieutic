// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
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
import { endDirections, normalizePath, pathD as mixedPathD, type JoinKind, type MixedPath, type SegKind } from "./curves";
import { resolveColor } from "./palette";
import { dashArray } from "./dash";
import { textAdvance } from "./measure";
import { parseGradients, type GradientMap } from "./gradient";
import { checkFragment, FRAGMENT_LIMITS, fragmentRuleErrors } from "./svgFragment";
import { svgPaints, type PaintContext } from "./visible";
import { FIGURE_FONT } from "./font";
import { isPaintValue, parseCssColor } from "./cssColor";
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

/**
 * 漸層填色（只有 AI 用；SPEC §11.2）：2～5 個顏色平均分布。
 * linear 的 angle 是度數（0 由左到右、90 由下到上）；radial 的 center 是圖形範圍內的位置（0～1，預設中間）
 */
export type Gradient = { type: "linear"; colors: string[]; angle?: number } | { type: "radial"; colors: string[]; center?: [number, number] };

export interface Style {
  /** 線（框線）的顏色；"none" 不畫框線（只留填色）。可以用色票名稱（palette.ts） */
  color?: string;
  width?: number;
  /** 虛線：true 或 "short" 是短虛線，"long" 是長虛線（長度跟著線寬；SPEC §11.2.4） */
  dashed?: boolean | "short" | "long";
  /** 填色：顏色或漸層 */
  fill?: string | Gradient;
  /** 只有填色的透明度（0～1）；opacity 是整個元素 */
  fillOpacity?: number;
  opacity?: number;
}

/**
 * 混合環、混合線（和圖案視窗的混合環、混合線一樣，幾何在 curves.ts）：
 * curve 是每一段的畫法（true：全部曲線；陣列：第 i 段是第 i 點到下一點），corners、smooth 是要設成尖角、圓順的點（序號）
 */
export interface MixedOpt {
  curve?: boolean | boolean[];
  corners?: number[];
  smooth?: number[];
}

/**
 * 動畫（只給 agent 用；SPEC §11.3）：元素的座標、長度、角度可以寫成時間 t（秒）的式子，
 * 也可以指定什麼時候出現（show）、什麼時候閃一下（flash）。沒有 spec.animation 時這兩個欄位不起作用
 */
export interface ElementTiming {
  /** [出現, 消失?]（秒）：沒給消失就一直顯示到最後 */
  show?: number[];
  /** 這些時間（秒）閃一下，提醒學生看這裡 */
  flash?: number[];
}

export type FigureElement = (
  | { type: "point"; at: Pt; name?: string; label?: string; labelPos?: Dir; hidden?: boolean; style?: Style }
  | { type: "segment"; from: Pt; to: Pt; label?: string; labelPos?: Dir; arrow?: "none" | "end" | "start" | "both"; ticks?: number; style?: Style }
  | { type: "line"; through: [Pt, Pt]; label?: string; style?: Style }
  | { type: "ray"; from: Pt; through: Pt; style?: Style }
  | ({ type: "polygon"; points: Pt[]; closed?: boolean; label?: string; style?: Style } & MixedOpt)
  | ({ type: "polyline"; points: Pt[]; arrow?: "none" | "end" | "start" | "both"; arc?: boolean; label?: string; style?: Style } & MixedOpt)
  | { type: "ellipse"; center: Pt; rx: number; ry: number; rotate?: number; style?: Style }
  | { type: "circle"; center: Pt; radius: number; style?: Style }
  | { type: "arc"; center: Pt; radius: number; start: number; end: number; style?: Style }
  | { type: "angle"; vertex: Pt; from: Pt; to: Pt; label?: string; right?: boolean; radius?: number; style?: Style }
  | { type: "function"; expr: string; domain?: [number, number]; label?: string; samples?: number; style?: Style }
  | { type: "text"; at: Pt; text: string; size?: number; anchor?: "start" | "middle" | "end"; style?: Style; box?: boolean; boxFill?: string }
  | { type: "rect"; from: Pt; to: Pt; style?: Style }
  // 正多邊形（SPEC §11.2.4）：畫的時候換成同樣頂點的 polygon
  | ({ type: "regular"; sides: number; center: Pt; radius?: number; side?: number; rotate?: number; names?: string[]; label?: string; style?: Style } & MixedOpt)
  | { type: "point3d"; at: Pt3; name?: string; label?: string; labelPos?: Dir; hidden?: boolean; style?: Style }
  | { type: "segment3d"; from: Pt3; to: Pt3; arrow?: "none" | "end" | "start" | "both"; label?: string; style?: Style }
  | { type: "polygon3d"; points: Pt3[]; style?: Style }
  | { type: "image"; href: string; from: Pt; to: Pt; opacity?: number }
  // SVG 片段（SPEC §11.7）：content 是 <svg> 裡面的內容；有 at 時用自己的像素座標、原點對準 at（rotate 逆時針、scale 以 at 為中心），
  // 沒有 at 時用整張畫布的像素座標
  | { type: "svg"; content: string; at?: Pt; rotate?: number; scale?: number; opacity?: number }
  // 科學繪圖（SPEC §11.2）
  | { type: "xfunction"; expr: string; domain?: [number, number]; label?: string; style?: Style }
  | { type: "implicit"; expr: string; label?: string; style?: Style }
  | { type: "inequality"; exprs: string[]; label?: string; boundary?: boolean; style?: Style }
  | { type: "parametric"; x: string; y: string; t: [number, number]; label?: string; samples?: number; style?: Style }
  | { type: "surface"; expr: string; x: [number, number]; y: [number, number]; grid?: number; style?: Style }
  | { type: "curve3d"; x: string; y: string; z: string; t: [number, number]; label?: string; samples?: number; style?: Style }
) &
  ElementTiming;

/** 動畫設定（SPEC §11.3）：有這個欄位時，數字欄位可以寫成 t 的式子（見 figure/animate.ts） */
export interface AnimationOpt {
  /** 一輪幾秒（1～30） */
  duration: number;
  /** 播完重來（預設 true）；false 時停在最後一格 */
  loop?: boolean;
  /** 式子裡可以用的常數，例如 {A: 2, w: 3} */
  params?: Record<string, number>;
  /** 每秒取樣幾格（預設 24；瀏覽器會在兩格之間平滑補間） */
  fps?: number;
}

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
  /** 動畫（只有 agent 用）：見 figure/animate.ts */
  animation?: AnimationOpt;
  /** 動畫的旁白與對話（SPEC §11.6；narration/spec.ts） */
  narration?: Array<{ at: number; text: string; speaker?: string }>;
  /** 角色用哪個聲音（{"老師": "uncle_fu"}） */
  cast?: Record<string, string>;
  elements: FigureElement[];
}

export type FigureView = NonNullable<FigureSpec["view"]>;

export interface RenderResult {
  svg: string;
  width: number;
  height: number;
  warnings: string[];
  /** 實際用的範圍（沒給 view 時是自動算出來的）；動畫用來固定每一格的範圍 */
  view: FigureView;
  /** 看不看得到東西（坐標軸，或至少一個看得到的元素）；全部看不到時 draw_figure 回報失敗、不換掉原圖 */
  drawn: boolean;
  /** 畫出了坐標軸（2D、3D） */
  axesDrawn: boolean;
  /** 圖形或標籤看得到的元素序號（依實際輸出的填色、筆畫、透明度；visible.ts）；動畫再依 show、閃爍判斷每一格看不看得到 */
  visibleElements: number[];
  /** 圖形（data-el 那一組）看得到的元素序號 */
  visibleBodies: number[];
  /**
   * 照「當作看得到」的規則算看得到的 SVG 片段序號（用到判斷看不看得到的程式不認得的寫法；SPEC §11.7）：
   * 動畫判斷透明度比 1 低的時候（show、flash）也照這個規則，不再拿片段的內容重新判斷（外審 P2）
   */
  opaqueBodies?: number[];
  /** 畫出來的 SVG 片段的透明度與縮放（沒寫是 1）：動畫在兩格之間判斷看不看得到用（第二次外審 P3） */
  fragmentState?: Record<number, { opacity: number; scale: number }>;
  /** 標籤（data-el-label 那一組）看得到的元素序號 */
  visibleLabels: number[];
}

export interface RenderOptions {
  /**
   * 每個元素的圖形包一層 <g data-el="序號">、標籤包一層 <g data-el-label="序號">（動畫比對每一格用）。
   * 沒給時輸出和以前完全一樣
   */
  groupElements?: boolean;
  /** 函數、方程式、參數式等式子裡可以用的額外變數（動畫：t、time 與 params） */
  scope?: Record<string, number>;
  /** 只算範圍，不畫（svg 是空字串；動畫算固定範圍用） */
  viewOnly?: boolean;
}

/** 圖上文字的字型（動畫的四格並排也用） */
export { FIGURE_FONT };
const FONT = FIGURE_FONT;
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

export function renderFigure(specIn: FigureSpec, opts: RenderOptions = {}): RenderResult {
  const warnings: string[] = [];
  /** 式子的額外變數（動畫的時間與常數）；元素自己的變數（x、y、參數式的 t）優先 */
  const ex = opts.scope ?? {};
  // 顏色、虛線先處理：提醒寫的是 AI 寫的元素（regular 還沒換成 polygon；第 1 輪複查）
  const spec: FigureSpec = resolveSpecColors({ ...specIn, elements: Array.isArray(specIn?.elements) ? specIn.elements : [] }, warnings);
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
        const r = surfaceQuads((x, y) => f({ ...ex, x, y }), xr, yr, clamp(el.grid ?? 24, 6, 60));
        surfaces.set(idx, r);
        ext3 = Math.max(ext3, ...xr.map(Math.abs), ...yr.map(Math.abs));
        zExt = Math.max(zExt, Math.abs(r.zMin), Math.abs(r.zMax));
      } else if (el.type === "curve3d") {
        const fx = compileFn(el.x);
        const fy = compileFn(el.y);
        const fz = compileFn(el.z);
        const [t0, t1] = range2(el.t, [0, 2 * Math.PI]);
        const pieces = sampleCurve([(t) => fx({ ...ex, t }), (t) => fy({ ...ex, t }), (t) => fz({ ...ex, t })], t0, t1, clamp(el.samples ?? 400, 20, 4000), Infinity);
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
  // 正多邊形換成 polygon（序號不變）：中心可以用命名的點，3D 點用投影的位置（和圓一樣；另一個 AI 複查），
  // 頂點的名稱加進命名點（和已經用過的名稱重複時不用、提醒）
  const regular = expandRegular(spec.elements, warnings, named);
  spec.elements = regular.elements;
  for (const [name, at] of regular.names) named.set(name, at);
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
    view = autoView(spec, named, proj3, surfaces, curves3, ex);
  }
  if (opts.viewOnly) return { svg: "", width: W, height: H, warnings, view, drawn: false, axesDrawn: false, visibleElements: [], visibleBodies: [], visibleLabels: [] };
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
  /** 漸層的定義（放進 <defs>） */
  const gradients: string[] = [];
  // 漸層的定義（判斷看不看得到用）：畫完一個元素才加進它的漸層，每個只解析一次
  // （第 17 輪審查：原本每個元素都重新解析整張圖的定義，64 個漸層圓的 240 格動畫要 2.8 秒）
  const gradMap: GradientMap = new Map();
  let gradParsed = 0;
  // 漸層的 id 依元素的序號（wb-grad-序號），先全部定義好：某一格沒畫出某個元素（例如半徑 0 的圓）時，
  // 其他元素的 id 不會跟著換，動畫每一格的 <defs> 也一樣（第 2 輪審查）
  const gradientOf = new Map<number, string>();
  spec.elements.forEach((el, idx) => {
    const f = (el as { style?: Style }).style?.fill;
    if (f && typeof f === "object") gradientOf.set(idx, gradientPaint(f, `wb-grad-${idx}`, gradients));
  });
  /** 填色屬性：顏色或漸層，加上只有填色的透明度 */
  const fillAttrs = (style: Style | undefined, idx: number): string => {
    const f = style?.fill;
    const paint = f == null ? "none" : typeof f === "string" ? f : (gradientOf.get(idx) ?? "none");
    const fo = typeof style?.fillOpacity === "number" && Number.isFinite(style.fillOpacity) ? ` fill-opacity="${fmt(Math.min(1, Math.max(0, style.fillOpacity)))}"` : "";
    return `fill="${esc(paint)}"${fo}`;
  };
  /** 曲線末端的標籤：靠近右邊時放左邊、靠近上緣時放下面，避免被切掉 */
  const curveDir = (px: number, py: number): Dir => (px > W * 0.72 ? (py < H * 0.25 ? "sw" : "nw") : py < H * 0.18 ? "se" : "ne");

  // ---- 3. 坐標軸 ----
  if (spec.axes) drawAxes2d(spec.axes, v, X, Y, body, labels, W, H);
  // 3D 軸：有曲面、空間曲線時畫在最上面（不然會被曲面蓋住）
  const axes3dBody: string[] = [];
  if (spec.axes3d) drawAxes3d(spec.axes3d === true ? {} : spec.axes3d, P, proj3, axes3dBody, labels);
  if (!rotated) body.push(...axes3dBody);

  // ---- 4. 元素 ----
  /** 用到判斷看不看得到的程式不認得的寫法的 SVG 片段（濾鏡、遮罩、<use>……）：當作看得到（SPEC §11.7） */
  const opaqueFragments = new Set<number>();
  const fragmentState: Record<number, { opacity: number; scale: number }> = {};
  /** 畫到第幾個 SVG 片段（一張圖最多 10 個；圖檔裡的 spec 被改過時也只畫前 10 個） */
  let fragmentCount = 0;
  const drawElement = (el: FigureElement, idx: number) => {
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
          // 透明度在整個元素的那一組（見下面的 elementOpacity）：箭頭、等長記號和線身一起淡出，重疊的地方不會比較深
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
        case "polyline":
        case "polygon3d": {
          const pts = (el.points ?? []).map((p, i) =>
            el.type === "polygon3d" ? resolve3(p as Pt3, `${ctx}.points[${i}]`) : resolve(p as Pt, `${ctx}.points[${i}]`),
          );
          if (pts.some((p) => !p) || pts.length < 2) return;
          const closed = el.type === "polygon3d" || (el.type === "polygon" && el.closed !== false);
          // 混合環、混合線：每一段直線或曲線、每個點尖角或圓順（和圖案視窗一樣，curves.ts）
          const path = mixedPathOf(
            el.type === "polygon3d" ? {} : el,
            (pts as Vec2[]).map((p) => ({ x: X(p[0]), y: Y(p[1]) })),
            closed,
            el.type === "polyline" && el.arc === true,
          );
          const fill = closed ? fillAttrs(el.style, idx) : `fill="none"`;
          body.push(`<path d="${mixedPathD(path)}" ${strokeAttrs(el.style)} ${fill}/>`);
          const arrow = el.type === "polyline" ? el.arrow : undefined;
          if (!closed && (arrow === "end" || arrow === "start" || arrow === "both")) {
            const dirs = endDirections(path);
            const color = strokeColor(el.style);
            const head = (tip: { x: number; y: number }, dir: { x: number; y: number }) => arrowHead(tip.x - dir.x * 10, tip.y - dir.y * 10, tip.x, tip.y, color);
            if (arrow === "end" || arrow === "both") body.push(head(path.points[path.points.length - 1], dirs.end));
            if (arrow === "start" || arrow === "both") body.push(head(path.points[0], dirs.start));
          }
          if (el.type === "polygon" && el.label) {
            const c = centroid(pts as Vec2[]);
            labels.push(placeLabel(el.label, X(c[0]), Y(c[1]), "c", 14, el.style?.color));
          } else if (el.type === "polyline" && el.label) {
            const [lx, ly] = P(pts[pts.length - 1] as Vec2);
            labels.push(placeLabel(el.label, lx, ly, curveDir(lx, ly), 14, el.style?.color));
          }
          return;
        }
        case "circle": {
          const c = resolve(el.center, ctx);
          if (!c || !(el.radius > 0)) return;
          const [cx, cy] = P(c);
          body.push(`<ellipse cx="${fmt(cx)}" cy="${fmt(cy)}" rx="${fmt(el.radius * sx)}" ry="${fmt(el.radius * sy)}" ${strokeAttrs(el.style)} ${fillAttrs(el.style, idx)}/>`);
          return;
        }
        case "ellipse": {
          const c = resolve(el.center, ctx);
          if (!c || !(el.rx > 0) || !(el.ry > 0)) return void (c && warnings.push(`${ctx}：rx、ry 要是正數`));
          const [cx, cy] = P(c);
          if (el.rotate == null) {
            body.push(`<ellipse cx="${fmt(cx)}" cy="${fmt(cy)}" rx="${fmt(el.rx * sx)}" ry="${fmt(el.ry * sy)}" ${strokeAttrs(el.style)} ${fillAttrs(el.style, idx)}/>`);
            return;
          }
          // 旋轉（度，逆時針）：在數學座標上取樣成路徑（兩軸比例不同時也正確；動畫時每一格的結構一樣）
          const rot = ((Number(el.rotate) || 0) * Math.PI) / 180;
          const n = 96;
          const d = Array.from({ length: n }, (_, i) => {
            const a = (2 * Math.PI * i) / n;
            const ux = el.rx * Math.cos(a);
            const uy = el.ry * Math.sin(a);
            return `${i ? "L" : "M"}${fmt(X(c[0] + ux * Math.cos(rot) - uy * Math.sin(rot)))},${fmt(Y(c[1] + ux * Math.sin(rot) + uy * Math.cos(rot)))}`;
          });
          body.push(`<path d="${d.join(" ")} Z" ${strokeAttrs(el.style)} ${fillAttrs(el.style, idx)}/>`);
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
            fn = (x: number) => Number(code.evaluate({ ...ex, x }));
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
            const x = g({ ...ex, y });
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
          const lines = joinSegments(contourSegments((x, y) => F({ ...ex, x, y }), v, 140));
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
            return (x: number, y: number) => g({ ...ex, x, y });
          });
          const color = solidFill(el.style) ?? el.style?.color ?? "#2563eb";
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
          const pieces = sampleCurve([(t) => fx({ ...ex, t }), (t) => fy({ ...ex, t })], t0, t1, clamp(el.samples ?? 400, 20, 4000), span);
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
            body.push(`<path d="${d.join(" ")} Z" fill="${esc(solidFill(el.style) ?? levelColor(q.level))}" stroke="${esc(el.style?.color ?? "#475569")}" stroke-width="${fmt(el.style?.width ?? 0.5)}" fill-opacity="${fmt(el.style?.opacity ?? 0.92)}"/>`);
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
          const size = el.size ?? 15;
          const color = el.style?.color ?? INK;
          // 方框（SPEC §11：和人在圖案視窗用的一樣）：框線用文字的顏色、可以加底色，畫在文字底下
          if (el.box || el.boxFill) labels.push(textBox(el.text, px, py, size, anchor, el.box ? color : null, el.boxFill ?? null));
          labels.push(richText(el.text, px, py, size, anchor, color));
          return;
        }
        case "rect": {
          const a = resolve(el.from, ctx);
          const b = resolve(el.to, ctx);
          if (!a || !b) return;
          const [ax, ay] = P(a);
          const [bx, by] = P(b);
          body.push(`<rect x="${fmt(Math.min(ax, bx))}" y="${fmt(Math.min(ay, by))}" width="${fmt(Math.abs(bx - ax))}" height="${fmt(Math.abs(by - ay))}" ${strokeAttrs(el.style)} ${fillAttrs(el.style, idx)}/>`);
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
        case "svg": {
          // 和 draw_figure 畫之前同一套檢查（圖檔裡的 spec 被改過時不畫、記警告）；id 加上 svg<序號>_
          if (++fragmentCount > FRAGMENT_LIMITS.maxFragments) return void warnings.push(`${ctx}：一張圖最多 10 個 SVG 片段，這個不畫`);
          const f = checkFragment(el.content, `svg${idx}_`);
          const problems = [...fragmentRuleErrors(el as unknown as Record<string, unknown>, { mode: "frame" }), ...(f.ok ? [] : f.errors)];
          if (problems.length || !f.ok) return void warnings.push(`${ctx}：${problems.join("；")}`);
          // 負的 scale 當成 0（動畫還沒出現的格子），什麼都不畫
          const sc = el.scale == null ? null : Math.max(0, Math.round(Number(el.scale) * 1e4) / 1e4);
          // scale 是 0 時什麼都不畫：不當作看得到（第二輪複查：用到 style 這類寫法時原本算看得到），由現有的判斷算成看不到
          if (f.opaque && sc !== 0) opaqueFragments.add(idx);
          fragmentState[idx] = { opacity: elementOpacity(el) ?? 1, scale: sc ?? 1 };
          if (el.at == null) return void body.push(`<g>${f.svg}</g>`);
          const at = resolve(el.at, ctx);
          if (!at) return;
          const [px, py] = P(at);
          let inner = f.svg;
          // 數學座標的逆時針在畫布（y 朝下）上是 rotate 的負值；縮放取 4 位小數（小圖示縮小時才不會差太多）
          if (sc != null) inner = `<g transform="scale(${String(sc)})">${inner}</g>`;
          if (el.rotate != null) inner = `<g transform="rotate(${fmt(-Number(el.rotate))})">${inner}</g>`;
          body.push(`<g transform="translate(${fmt(px)} ${fmt(py)})">${inner}</g>`);
          return;
        }
        default:
          warnings.push(`${ctx}：不支援的元素類型`);
      }
    } catch (e) {
      warnings.push(`${ctx}：${(e as Error).message}`);
    }
  };
  // 看不看得到東西：坐標軸，或至少一個畫出圖形、標籤而且不是完全透明的元素（給 draw_figure 判斷，不靠數 SVG 的行數）
  // 坐標軸也照輸出的樣子判斷看不看得到（第 20 輪審查：原本有輸出就算，把視圖裁到別處時，三條軸和標籤整個在畫布外也算看得到）。
  // 這時候 body、labels 裡只有坐標軸（元素還沒畫）；軸在圖形外面包的 <g> 裡，軸的標籤不在
  const axesShow = (parts: string[], ctx: PaintContext) => parts.length > 0 && svgPaints(parts.join(""), { width: W, height: H }, ctx);
  const axesDrawn = axesShow(body, { inherit: BODY_STYLE }) || axesShow(axes3dBody, { inherit: BODY_STYLE }) || axesShow(labels, {});
  const visibleElements: number[] = [];
  const visibleBodies: number[] = [];
  const visibleLabels: number[] = [];
  spec.elements.forEach((el, idx) => {
    const b0 = body.length;
    const l0 = labels.length;
    drawElement(el, idx);
    // style.opacity 是整個元素一起透明：圖形（線身、箭頭、等長記號、填色）一組、標籤一組，
    // 重疊的地方不會因為各自透明一次而比較深，淡出時標籤也一起淡出（第 3 輪審查）
    // 只包有內容的部分：沒畫出東西的元素不留空的群組（第 4 輪審查：空的群組讓「有沒有畫出東西」誤判，重畫失敗時把原圖換成空白）
    const drewBody = body.length > b0;
    const drewLabel = labels.length > l0;
    const op = elementOpacity(el);
    if (op != null && drewBody) {
      body.splice(b0, 0, `<g opacity="${fmt(op)}">`);
      body.push("</g>");
    }
    if (op != null && drewLabel) {
      labels.splice(l0, 0, `<g opacity="${fmt(op)}">`);
      labels.push("</g>");
    }
    // 看不看得到：依實際輸出的 SVG 算填色、筆畫、透明度（完全透明、無框線又不填色、標籤是 none 色都看不到；
    // 第 5、6 輪審查）。標籤是文字，只算有沒有看得到的填色或筆畫
    // 圖形要和畫布有重疊（整個移到畫布外的看不到；第 7 輪審查）
    // 圖形在圖的 <g stroke-linecap="round" stroke-linejoin="round"> 裡；漸層定義在圖的 <defs>（第 16 輪審查：
    // 跨在畫布邊上時照輸出的線頭、虛線、漸層透明度實際畫一次）
    if (gradients.length > gradParsed) {
      for (const [id, g] of parseGradients(gradients.slice(gradParsed).join(""))) gradMap.set(id, g);
      gradParsed = gradients.length;
    }
    const grads = gradMap.size ? gradMap : undefined;
    // SVG 片段用到不認得的寫法時當作看得到（整個元素透明度是 0 的除外；SPEC §11.7）
    const bodyShows = drewBody && ((opaqueFragments.has(idx) && op !== 0) || svgPaints(body.slice(b0).join(""), { width: W, height: H }, { gradients: grads, inherit: BODY_STYLE }));
    const labelShows = drewLabel && svgPaints(labels.slice(l0).join(""), { width: W, height: H }, { gradients: grads });
    if (bodyShows) visibleBodies.push(idx);
    if (labelShows) visibleLabels.push(idx);
    if (bodyShows || labelShows) visibleElements.push(idx);
    if (opts.groupElements) {
      // 動畫：每個元素一組（沒畫出東西也留一組，每一格的結構才對得上）
      body.splice(b0, 0, `<g data-el="${idx}">`);
      body.push("</g>");
      labels.splice(l0, 0, `<g data-el-label="${idx}">`);
      labels.push("</g>");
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
    `<defs><clipPath id="plot-clip"><rect x="0" y="0" width="${W}" height="${H}"/></clipPath>${gradients.join("")}</defs>`,
    bg === "none" ? "" : `<rect x="0" y="0" width="${W}" height="${H}" fill="${esc(bg)}"/>`,
    `<g ${Object.entries(BODY_STYLE)
      .map(([k, v]) => `${k}="${v}"`)
      .join(" ")}>`,
    ...body,
    `</g>`,
    ...labels,
    `</svg>`,
  ].join("\n");
  return { svg, width: W, height: H, warnings, view: v, drawn: axesDrawn || visibleElements.length > 0, axesDrawn, visibleElements, visibleBodies, visibleLabels, opaqueBodies: [...opaqueFragments], fragmentState };
}

// ---------------------------------------------------------------------------

/** 圖形（不含標籤）外面包的屬性：線頭、轉角都是圓的（判斷看不看得到時也照這個，第 16 輪審查） */
export const BODY_STYLE: Readonly<Record<string, string>> = { "stroke-linecap": "round", "stroke-linejoin": "round" };

/** 動畫的每一格：某一組（el:序號 是圖形、lb:序號 是標籤）判斷看不看得到時要的 PaintContext */
export function figurePaintContext(svg: string, key: string): PaintContext {
  const defs = /<defs>[\s\S]*?<\/defs>/.exec(svg)?.[0] ?? "";
  return { gradients: parseGradients(defs), inherit: key.startsWith("el:") ? BODY_STYLE : undefined };
}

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
  ex: Record<string, number>,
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
      case "svg":
        if (el.at != null) add(quiet(el.at));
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
      case "polyline":
        el.points?.forEach((p) => add(quiet(p)));
        break;
      case "ellipse": {
        const c = quiet(el.center);
        const r = Math.max(Number(el.rx) || 0, Number(el.ry) || 0);
        if (c) {
          add([c[0] - r, c[1] - r]);
          add([c[0] + r, c[1] + r]);
        }
        break;
      }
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
            const x = g({ ...ex, y: a + ((b - a) * i) / 40 });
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
            const x = fx({ ...ex, t });
            const y = fy({ ...ex, t });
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
            const y = Number(code.evaluate({ ...ex, x: a + ((b - a) * i) / 40 }));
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

/** 單色的填色（漸層已在 resolveSpecColors 換成第一個顏色；不等式區域、曲面用） */
function solidFill(style: Style | undefined): string | undefined {
  return typeof style?.fill === "string" ? style.fill : undefined;
}

/** 線的顏色（框線、箭頭） */
function strokeColor(style: Style | undefined): string {
  const c = style?.color ?? INK;
  return c === "none" ? INK : c;
}

/** 混合環、混合線的路徑（畫面座標） */
function mixedPathOf(opt: MixedOpt, points: { x: number; y: number }[], closed: boolean, arc: boolean): MixedPath {
  const n = points.length;
  const count = n < 2 ? 0 : closed ? n : n - 1;
  const segs: SegKind[] = Array.from({ length: count }, (_, i) => {
    const c = opt.curve;
    return (Array.isArray(c) ? !!c[i] : c === true) ? "curve" : "line";
  });
  const joins: JoinKind[] = Array.from({ length: n }, () => "auto");
  const mark = (list: unknown, kind: JoinKind) => {
    if (Array.isArray(list)) for (const i of list) if (Number.isInteger(i) && i >= 0 && i < n) joins[i] = kind;
  };
  mark(opt.corners, "corner");
  mark(opt.smooth, "smooth");
  return normalizePath({ points, closed, segs, joins, arc });
}

/** 漸層 → <linearGradient>／<radialGradient>（加進 defs），回傳 url(#id) */
function gradientPaint(g: Gradient, id: string, defs: string[]): string {
  const colors = (Array.isArray(g.colors) ? g.colors : []).filter((c) => typeof c === "string").slice(0, 8);
  if (colors.length === 0) return "none";
  // 每個顏色都完全透明：整個漸層看不到，直接不填色（判斷看不看得到時也一致；第 7 輪審查）
  if (colors.every((c) => (parseCssColor(c)?.alpha ?? 1) === 0)) return "none";
  if (colors.length === 1) return colors[0];
  const stops = colors.map((c, i) => `<stop offset="${fmt((i / (colors.length - 1)) * 100)}%" stop-color="${esc(c)}"/>`).join("");
  if (g.type === "radial") {
    const [fx, fy] = Array.isArray(g.center) && g.center.length === 2 ? g.center.map((v) => Math.min(1, Math.max(0, Number(v) || 0))) : [0.5, 0.5];
    // 數學座標 y 朝上：center 的 y 從下面算
    defs.push(`<radialGradient id="${id}" cx="${fmt(fx)}" cy="${fmt(1 - fy)}" r="0.75">${stops}</radialGradient>`);
  } else {
    const a = (((Number(g.angle) || 0) % 360) * Math.PI) / 180;
    const [dx, dy] = [Math.cos(a) / 2, -Math.sin(a) / 2]; // SVG 的 y 向下
    defs.push(`<linearGradient id="${id}" x1="${fmt(0.5 - dx)}" y1="${fmt(0.5 - dy)}" x2="${fmt(0.5 + dx)}" y2="${fmt(0.5 + dy)}">${stops}</linearGradient>`);
  }
  return `url(#${id})`;
}

/** 可以用漸層填色的元素（其他元素給了漸層時改用第一個顏色） */
const GRADIENT_TYPES = new Set(["polygon", "polygon3d", "regular", "circle", "ellipse", "rect"]);

/** 色票名稱換成色碼（背景、每個元素的線色、填色、漸層的顏色）；不改原本的 spec */
function resolveSpecColors(spec: FigureSpec, warnings: string[]): FigureSpec {
  /** 色票名稱換成色碼；不認得的顏色提醒 AI，回傳 undefined（用預設：瀏覽器會忽略不認得的顏色，畫出來和想的不一樣；第 7 輪審查） */
  const color = (c: string, where: string): string | undefined => {
    const v = resolveColor(c);
    if (isPaintValue(v)) return v;
    warnings.push(`${where}：顏色「${c}」不認得，改用預設（可以用色碼如 #2563eb、色票名稱如 blue-5、CSS 顏色名稱，或 none）`);
    return undefined;
  };
  const elements = spec.elements.map((el, i) => {
    const style = (el as { style?: Style }).style;
    if (!el || typeof el !== "object" || !style || typeof style !== "object") return el;
    const s: Style = { ...style };
    const at = `elements[${i}]（${el.type}）`;
    if (typeof s.color === "string") s.color = color(s.color, `${at}.style.color`);
    // 虛線：false、null、0、""、"solid"、"none"、"false" 是實線；"true" 是短虛線；"short"、"long" 大小寫不拘；其他不認得的提醒、改用短虛線（第 1、2 輪複查）
    if (s.dashed !== undefined && s.dashed !== true) {
      const d: unknown = typeof s.dashed === "string" ? s.dashed.trim().toLowerCase() : s.dashed;
      if (d === false || d === null || d === 0 || d === "" || d === "solid" || d === "none" || d === "false") s.dashed = false;
      else if (d === "true") s.dashed = "short";
      else if (d === "short" || d === "long") s.dashed = d;
      else {
        warnings.push(`${at}.style.dashed：「${String(s.dashed)}」不認得，改用短虛線（true 或 "short" 是短虛線，"long" 是長虛線，false 是實線）`);
        s.dashed = "short";
      }
    }
    if (typeof s.fill === "string") s.fill = color(s.fill, `${at}.style.fill`);
    else if (s.fill && typeof s.fill === "object") {
      // 漸層的色標不能用 none（瀏覽器會畫成黑色）：none 當作 transparent，和公式的處理一樣（第 8 輪審查）
      const colors = (Array.isArray(s.fill.colors) ? s.fill.colors : [])
        .map((c) => color(String(c), `${at}.style.fill.colors`))
        .filter((c): c is string => !!c)
        .map((c) => (c.trim().toLowerCase() === "none" ? "transparent" : c));
      if (GRADIENT_TYPES.has(el.type)) s.fill = { ...s.fill, colors };
      else {
        warnings.push(`elements[${i}]（${el.type}）：漸層只能用在封閉圖形（polygon、regular、circle、ellipse、rect），這裡改用第一個顏色`);
        s.fill = colors[0];
      }
    }
    return { ...el, style: s } as FigureElement;
  });
  return { ...spec, background: typeof spec.background === "string" ? color(spec.background, "background") : spec.background, elements };
}

function strokeAttrs(style: Style | undefined): string {
  const color = style?.color ?? INK;
  const width = style?.width ?? 1.8;
  // 虛線的長度跟著線寬，和圖案視窗一樣（圖形畫在線頭是圓的那一組裡：BODY_STYLE）
  const d = style?.dashed ? dashArray(style.dashed === "long" ? "long" : "short", width, true) : null;
  const dash = d ? ` stroke-dasharray="${d.join(" ")}"` : "";
  return `stroke="${esc(color)}" stroke-width="${fmt(width)}"${dash}`;
}

/**
 * 正多邊形 regular（SPEC §11.2.4）換成同樣頂點的 polygon（序號不變），names 是頂點的名稱。
 * 沒有 rotate 時底邊水平；頂點從底邊的左端開始逆時針排。radius 是外接圓半徑、side 是邊長（兩個都給時用 side）。
 * 寫錯時換成沒有點的 polygon（不畫）並提醒 AI。
 * known：已經命名的點（2D 點、3D 點的投影）：center 可以用，頂點的名稱和它們重複時不用（第 1 輪複查：3D 點也算）
 */
function expandRegular(elements: FigureElement[], warnings: string[], known: ReadonlyMap<string, Vec2>): { elements: FigureElement[]; names: Map<string, Vec2> } {
  const names = new Map<string, Vec2>();
  const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
  const out = elements.map((el, i) => {
    if (!el || typeof el !== "object" || el.type !== "regular") return el;
    const at = `elements[${i}]（regular）`;
    const { sides, center, radius, side, rotate, names: vertexNames, ...rest } = el;
    const polygon = (pts: Vec2[]) => ({ ...rest, type: "polygon", points: pts }) as FigureElement;
    if (!Number.isInteger(sides) || sides < 3 || sides > 12) {
      warnings.push(`${at}：sides 要是 3～12 的整數（邊數）`);
      return polygon([]);
    }
    const c = isVec2(center) ? center : typeof center === "string" ? (known.get(center) ?? names.get(center)) : undefined;
    if (!c) {
      warnings.push(`${at}：找不到中心 ${JSON.stringify(center)}（請用 [x, y] 或已命名的點）`);
      return polygon([]);
    }
    if (side != null && radius != null) warnings.push(`${at}：radius 和 side 只要給一個，這裡用 side（邊長）`);
    const r = side != null ? (positive(side) ? side / (2 * Math.sin(Math.PI / sides)) : NaN) : positive(radius) ? radius : NaN;
    if (!Number.isFinite(r)) {
      warnings.push(`${at}：要給正數的 radius（外接圓半徑）或 side（邊長）`);
      return polygon([]);
    }
    const rot = ((Number(rotate) || 0) * Math.PI) / 180;
    const pts = Array.from({ length: sides }, (_, k): Vec2 => {
      const a = -Math.PI / 2 - Math.PI / sides + (2 * Math.PI * k) / sides + rot;
      return [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)];
    });
    if (Array.isArray(vertexNames)) {
      vertexNames.slice(0, sides).forEach((name, k) => {
        if (typeof name !== "string" || !name) return;
        if (known.has(name) || names.has(name)) warnings.push(`${at}：點的名稱「${name}」已經用過，這個頂點不再用這個名稱`);
        else names.set(name, pts[k]);
      });
    }
    return polygon(pts);
  });
  return { elements: out, names };
}


/** 不等式區域、曲面的 style.opacity 是填色的透明度（各自處理），不套在整個元素上 */
const OWN_OPACITY_TYPES = new Set(["inequality", "surface"]);

/**
 * 整個元素的透明度（style.opacity；SVG 片段是 opacity）；沒給、不是數字時回傳 null。
 * 取到小數第 2 位，和寫進 SVG 的一樣（fmt）：判斷看不看得到也用這個值（第三次外審 P3：0.004 寫成 0，
 * SVG 片段原本照 0.004 算看得到，存下全透明的圖）
 */
function elementOpacity(el: FigureElement): number | null {
  const o = el.type === "svg" ? el.opacity : (el as { style?: Style }).style?.opacity;
  if (typeof o !== "number" || !Number.isFinite(o) || OWN_OPACITY_TYPES.has(el.type)) return null;
  return Number(fmt(Math.min(1, Math.max(0, o))));
}

function lineSvg(ax: number, ay: number, bx: number, by: number, style?: Style): string {
  return `<line x1="${fmt(ax)}" y1="${fmt(ay)}" x2="${fmt(bx)}" y2="${fmt(by)}" ${strokeAttrs(style)}/>`;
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

/** 文字、公式逐段的寬度（richText 與方框共用同一套量法） */
function richPieces(segments: ReturnType<typeof splitTex>, size: number) {
  const ex = size / 2;
  return mixedSegments(segments).map((s) => {
    if (!s.tex) return { kind: "text" as const, text: s.text, width: textAdvance(s.text, size, FONT) };
    const t = texToSvg(s.text);
    return { kind: "tex" as const, t, width: t.widthEx * ex };
  });
}

/**
 * 文字的方框（SPEC §11，2026-11-25）：照文字（含公式）量出的寬度與高度，四周留字級 0.3 倍的內距；
 * 框線粗細跟著字級。stroke 是框線顏色（null：沒有框線），fill 是底色（null：沒有）
 */
function textBox(text: string, x: number, y: number, size: number, anchor: "start" | "middle" | "end", stroke: string | null, fill: string | null): string {
  const segments = splitTex(String(text));
  const pieces = richPieces(segments, size);
  const ex = size / 2;
  const width = pieces.length === 1 && pieces[0].kind === "text" ? textAdvance(segments.map((s) => s.text).join(""), size, FONT) : pieces.reduce((s, p) => s + p.width, 0);
  let above = size * 0.88;
  let below = size * 0.24;
  for (const p of pieces) {
    if (p.kind !== "tex") continue;
    above = Math.max(above, (p.t.heightEx - p.t.depthEx) * ex);
    below = Math.max(below, p.t.depthEx * ex);
  }
  const pad = Math.round(size * 0.3);
  const line = Math.max(1, Math.round(size / 12));
  const left = (anchor === "start" ? x : anchor === "middle" ? x - width / 2 : x - width) - pad;
  const top = y - above - pad;
  const fillAttr = fill ? esc(fill.trim().toLowerCase() === "none" ? "transparent" : fill) : "none";
  const strokeAttr = stroke ? esc(stroke.trim().toLowerCase() === "none" ? "transparent" : stroke) : "none";
  return `<rect x="${fmt(left)}" y="${fmt(top)}" width="${fmt(width + pad * 2)}" height="${fmt(above + below + pad * 2)}" fill="${fillAttr}" stroke="${strokeAttr}" stroke-width="${line}" />`;
}

/** 文字中 $...$ 以 LaTeX 渲染，其他是一般文字。(x, y) 是基線位置。 */
function richText(text: string, x: number, y: number, size: number, anchor: "start" | "middle" | "end", colorIn: string): string {
  // none 不是 CSS 顏色：公式裡用的 currentColor 會忽略 color="none"、退回黑色。改用 transparent，一般文字、公式都看不到（第 7 輪審查）
  const color = colorIn.trim().toLowerCase() === "none" ? "transparent" : colorIn;
  const segments = splitTex(String(text));
  if (segments.length === 1 && !segments[0].tex) {
    return `<text x="${fmt(x)}" y="${fmt(y)}" font-size="${size}" text-anchor="${anchor}" fill="${esc(color)}">${esc(segments[0].text)}</text>`;
  }
  // 混合：逐段量寬，再依 anchor 決定起點。
  // 一般文字先照瀏覽器處理空白再量（第 14 輪審查：原本照原始文字量，「A $x$」後面加八個空白，
  // 看不到的空白也算進總寬，靠右對齊時整組往左移 176 px）；
  // 文字和空白的寬度照圖上的字型實際量（第 15 輪審查：原本一律 0.55 個字級，微軟正黑體的「MW $x$」公式排進了 W 裡）。
  // 沒有瀏覽器可以量時照字元估、寧可寬（textAdvance）
  const ex = size / 2;
  const space = textAdvance(" ", size, FONT);
  const pieces = richPieces(segments, size);
  const total = pieces.reduce((s, p) => s + p.width, 0);
  let cx = anchor === "start" ? x : anchor === "middle" ? x - total / 2 : x - total;
  const out: string[] = [`<g fill="${esc(color)}" color="${esc(color)}">`];
  for (const p of pieces) {
    if (p.kind === "text") {
      // 文字和公式之間的分隔空白：瀏覽器不畫 <text> 開頭、結尾的空白，改成把字往後挪一個空白的寬度
      const core = p.text.replace(/^ +| +$/g, "");
      const lead = p.text.startsWith(" ") ? space : 0;
      if (core) out.push(`<text x="${fmt(cx + lead)}" y="${fmt(y)}" font-size="${size}" fill="${esc(color)}">${esc(core)}</text>`);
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

/**
 * 混合標籤（文字＋公式）的一般文字段照瀏覽器處理空白（第 14 輪審查）：換行、Tab 變空白，連續的空白合成一個，
 * 整個標籤開頭、結尾的空白拿掉（只剩空白的段落也拿掉）；文字和公式之間的一個分隔空白留著。不換行空白（U+00A0）照留
 */
export function mixedSegments(segments: Array<{ tex: boolean; text: string }>): Array<{ tex: boolean; text: string }> {
  const out = segments.map((s) => (s.tex ? s : { tex: false, text: s.text.replace(/[\t\n\r]/g, " ").replace(/ {2,}/g, " ") }));
  const last = out.length - 1;
  if (last >= 0 && !out[0].tex) out[0] = { tex: false, text: out[0].text.replace(/^ +/, "") };
  if (last >= 0 && !out[last].tex) out[last] = { tex: false, text: out[last].text.replace(/ +$/, "") };
  return out.filter((s) => s.tex || s.text);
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
- axes: { x: {label, step}, y: {label, step}, grid: true }，畫 2D 坐標軸（label 可用 LaTeX，如 "$t$ (s)"）。
- elements 陣列，依序繪製。點可命名（name），之後用名稱引用，例如 "A"。
  - {type:"point", at:[x,y], name:"A", label?:"A", labelPos?:"ne|n|nw|w|sw|s|se|e|c", hidden?:true}
  - {type:"segment", from:"A", to:"B", label?:"5", arrow?:"end|start|both", ticks?:1（等長記號）, style?}
  - {type:"line", through:["A","B"]}、{type:"ray", from:"A", through:"B"}
  - {type:"polygon", points:["A","B","C"], closed?:true, style:{fill:"blue-1"}}
  - {type:"polyline", points:[...], arrow?:"end|start|both", label?}：折線、箭頭
  - {type:"ellipse", center:[x,y], rx:3, ry:2, rotate?:30（度，逆時針）}
  - {type:"circle", center:"O", radius:3}、{type:"arc", center:"O", radius:2, start:0, end:90}（角度制、逆時針）
  - {type:"angle", vertex:"B", from:"A", to:"C", label:"$60^\\circ$", right?:true（直角記號）}
  - {type:"function", expr:"-(x+5)^2-20", domain:[-10,0], label:"$y=f(x)$"}（mathjs 語法：^ 次方、sqrt()、sin()）
  - {type:"text", at:[x,y], text:"文字或 $LaTeX$", size?:15, anchor?:"start|middle|end", box?:true（字的外面圍一個方框，框線用文字的顏色）, boxFill?:"#fef3c7"（方框的底色）}
  - {type:"rect", from:[x1,y1], to:[x2,y2]}
  - 正多邊形：{type:"regular", sides:3（3～12）, center:[x,y], side:2（邊長）或 radius:1（外接圓半徑）, rotate?:0（度，逆時針；沒給時底邊水平）, names?:["A","B","C"]（頂點從底邊左端逆時針命名，之後可以引用）, label?, style?}；正三角形、正方形、正六邊形用它，不用自己算頂點
  - x = g(y)：{type:"xfunction", expr:"y^2-4", domain?:[yMin,yMax]}
  - 方程式（隱函數）：{type:"implicit", expr:"x^2+y^2=4"}（圓、橢圓、雙曲線等；需要給 view）
  - 不等式區域（交集塗色；< > 的邊界畫虛線、≤ ≥ 畫實線）：{type:"inequality", exprs:["x+y<=4","y>=0","x>=0"], label?:"可行解"}（需要給 view）
  - 參數式：{type:"parametric", x:"cos(t)", y:"sin(t)", t:[0, 2*pi]}
- style: {color:"blue-6", width:2, dashed:true（短虛線；"long" 是長虛線）, fill:"yellow-2", fillOpacity:0.5（只有填色透明）, opacity:0.5（整個元素透明）}；color:"none" 不畫框線（只留填色）。
- 顏色：任何色碼（#2563eb）都可以，也可以用色票：紅 red、橘 orange、黃 yellow、綠 green、青 teal、藍 blue、靛 indigo、紫 purple、粉 pink、灰 gray，各 7 階，寫成 "blue-1"（最淡）～"blue-7"（最深）或 "藍1"～"藍7"；另有 black、white。
- 文字中 $...$ 會用 LaTeX 渲染，支援 \\ce{} 化學式；一般中文直接寫。
- 進階功能用之前先呼叫 read_tool_guide(["figure"]) 讀「進階繪圖指引」（沒讀過時 draw_figure 會先回傳指引、這次不畫）：3D（axes3d、view3d、point3d、segment3d、polygon3d、surface、curve3d）、混合曲線（polygon、polyline 的 curve、corners、smooth、arc：細胞、透鏡、愛心、彎的箭頭）、漸層填色與配色原則、SVG 片段（type:"svg"：DSL 畫不出來的發光、陰影、花紋、圖示，用一段 SVG 原始碼補）。指引裡也有力圖、電路、光路、數線、尺規作圖、統計圖、生物輪廓的畫法。
- 動畫：只在學生明確要求「動畫」「動態演示」，或同一個會動、會變的概念用文字和靜態圖解釋了兩三次學生還是不懂時才用；每一輪最多 {{動畫上限}} 次（含重畫；不算進畫圖類工具的 {{畫圖上限}} 次）。spec 加 animation；要旁白時另外加 narration（和 animation 並列，放在 spec 的最上層）；完整的寫法在「動畫製作技巧指引」：做動畫前先呼叫 read_tool_guide(["animation"])。`;
