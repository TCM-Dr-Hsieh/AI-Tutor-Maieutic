// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * SVG 片段裡有沒有看得到的東西（給 draw_figure 判斷「有沒有畫出東西」，第 6、7 輪審查）。
 *
 * 照瀏覽器的規則算每個圖形實際的填色與筆畫：
 * - fill、stroke、color（currentColor）、stroke-width、fill-opacity、stroke-opacity、visibility 由上層繼承；opacity 一層一層相乘；
 *   display="none" 和 <defs>、<clipPath> 等定義裡的東西不畫
 * - 顏色自帶的透明度也算（rgba(…, 0)、#rrggbbaa、hsla、transparent）；不認得的顏色瀏覽器會忽略，當作沒寫（用上層的）
 * - 一個圖形看得到：填色不是 none、而且（顏色的透明度 × fill-opacity × opacity）大於 0（線段沒有填色），
 *   或筆畫不是 none、粗細大於 0、而且（顏色的透明度 × stroke-opacity × opacity）大於 0
 * - 半徑、寬高是 0 的圓、橢圓、矩形，沒有 d 的路徑看不到
 * - 給了畫布大小時，圖形畫出來的範圍要和畫布有重疊；整個在畫布外看不到（第 15 輪審查起）：
 *   - 範圍照 transform、巢狀 <svg>（公式）的 viewBox 換成畫布座標，再裁在巢狀 <svg> 的框裡；
 *     筆畫的一半照圖形自己的座標加（公式裡的線寬是公式的單位，不是像素）
 *   - 曲線、圓弧算到實際最遠的點
 *   - 跨在畫布邊上時，App 裡實際畫一次，看畫布裡有沒有像素；沒有瀏覽器時照範圍（有重疊就算）。
 *     實際畫的時候照輸出的 SVG：透明度、漸層、虛線、線頭、轉角、填色規則（第 16 輪審查）。
 *     片段外面的東西（圖的 <defs> 裡的漸層、包住圖形的 <g stroke-linecap="round">）由 PaintContext 給
 *   - 範圍算不出來時（transform 寫錯、巢狀 <svg> 的位置大小不是數字）當作看得到；在巢狀 <svg> 裡時用它的框
 */
import { parseCssColor } from "./cssColor";
import { FIGURE_FONT } from "./font";
import {
  IDENTITY,
  boxInside,
  boxOf,
  intersectBox,
  isEmptyBox,
  isTranslation,
  longestLine,
  minScale,
  multiply,
  parseTransform,
  pathBox,
  shapePath,
  transformBox,
  widenBox,
  type Box,
  type Matrix,
} from "./geometry";
import { gradientId, maxStopAlpha, parseGradients, resolveGradient, solidAlpha, type GradientMap } from "./gradient";
import { drawTools, svgTextContent, textInk, uniformScale, type DrawColor, type DrawPaint, type DrawShape, type DrawStroke, type TextAnchor } from "./measure";

/**
 * 片段外面、會影響片段怎麼畫的東西（第 16 輪審查）：
 * - gradients：片段用 url(#id) 引用、定義在片段外面（圖的 <defs>）的漸層
 * - inherit：片段外面上層的屬性（例如繪圖 DSL 的圖形都在 <g stroke-linecap="round" stroke-linejoin="round"> 裡）
 */
export interface PaintContext {
  gradients?: GradientMap;
  inherit?: Record<string, string>;
}

interface Paint {
  fill: string;
  stroke: string;
  color: string;
  strokeWidth: number;
  /** 上層所有 opacity 的乘積 */
  alpha: number;
  fillOpacity: number;
  strokeOpacity: number;
  hidden: boolean;
  fontSize: number;
  /** 文字的對齊方式（繼承） */
  textAnchor: TextAnchor;
  /** 字型（繼承；圖的根 <svg> 才有，片段裡沒有時用 FIGURE_FONT） */
  fontFamily: string;
  /** 筆畫的線頭、轉角、尖角上限、虛線、虛線起點；填色規則（都繼承；第 16 輪） */
  lineCap: DrawStroke["cap"];
  lineJoin: DrawStroke["join"];
  miterLimit: number;
  dashArray: string;
  dashOffset: string;
  fillRule: DrawPaint["fillRule"];
  /** 圖形座標 → 畫布座標；null：算不出來（transform 寫錯、巢狀 <svg> 的位置大小不是數字） */
  m: Matrix | null;
  /** 巢狀 <svg> 的框（畫布座標）：裡面畫的東西都裁在框裡 */
  clip?: Box;
  /** 最外層、上面只有平移的巢狀 <svg> 的框：框跟著屬性線性移動（動畫判斷兩格之間用） */
  linearClip?: Box;
  /** 在寬或高是 0 的巢狀 <svg> 裡：什麼也不畫 */
  off?: boolean;
  /** 在 <defs>、<clipPath> 等定義裡面（不會畫出來） */
  inDefs?: boolean;
}

/** 看得到的圖形 */
const DRAWABLE = new Set(["path", "line", "polyline", "polygon", "rect", "circle", "ellipse", "text", "image", "use"]);
/** 定義、不直接畫出來的內容 */
const NOT_RENDERED = new Set(["defs", "clipPath", "mask", "pattern", "marker", "symbol", "linearGradient", "radialGradient", "filter", "metadata", "title", "desc"]);
/** 沒有填色的圖形（只有筆畫） */
const NO_FILL = new Set(["line"]);
/** 透明度小於這個值就當作看不到（輸出的數字取到小數第 2 位） */
const MIN_ALPHA = 0.005;

function num(v: string | undefined, fallback: number): number {
  if (v === undefined) return fallback;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

function attrsOf(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

/** 填色、筆畫的值：none、url(#…)、currentColor 或顏色；不認得的回傳 undefined（瀏覽器忽略，用上層的） */
function paintValue(v: string | undefined): string | undefined {
  if (v === undefined || v === "inherit") return undefined;
  const s = v.trim();
  if (s.toLowerCase() === "none" || /^url\(/i.test(s) || parseCssColor(s)) return s;
  return undefined;
}

/** 填色、筆畫實際的透明度（none 是 0；漸層用最不透明的色標，找不到定義時當作看得到） */
function paintAlpha(v: string, color: string, grads: GradientMap): number {
  const s = v.trim().toLowerCase();
  if (s === "none") return 0;
  if (s.startsWith("url(")) {
    const id = gradientId(v);
    const g = id ? resolveGradient(grads, id) : null;
    return g ? maxStopAlpha(g) : 1;
  }
  if (s === "currentcolor") return parseCssColor(color)?.alpha ?? 1;
  return parseCssColor(s)?.alpha ?? 0;
}

function inherit(p: Paint, a: Record<string, string>): Paint {
  // color 不認得（例如 none）時瀏覽器忽略，用上層的；currentColor 在用到的時候才看 color
  const color = a.color !== undefined && parseCssColor(a.color) && a.color.trim().toLowerCase() !== "currentcolor" ? a.color : p.color;
  const t = a.transform === undefined ? IDENTITY : parseTransform(a.transform);
  return {
    color,
    fill: paintValue(a.fill) ?? p.fill,
    stroke: paintValue(a.stroke) ?? p.stroke,
    strokeWidth: num(a["stroke-width"], p.strokeWidth),
    alpha: p.alpha * Math.max(0, Math.min(1, num(a.opacity, 1))),
    fillOpacity: Math.max(0, Math.min(1, num(a["fill-opacity"], p.fillOpacity))),
    strokeOpacity: Math.max(0, Math.min(1, num(a["stroke-opacity"], p.strokeOpacity))),
    hidden: p.hidden || a.display === "none" || (a.visibility !== undefined ? a.visibility === "hidden" || a.visibility === "collapse" : false),
    // 負的字級不合法：瀏覽器忽略，用上層的（0 是合法的，什麼也不畫）
    fontSize: num(a["font-size"], NaN) >= 0 ? num(a["font-size"], p.fontSize) : p.fontSize,
    textAnchor: a["text-anchor"] === "middle" || a["text-anchor"] === "end" || a["text-anchor"] === "start" ? a["text-anchor"] : p.textAnchor,
    fontFamily: a["font-family"] ?? p.fontFamily,
    // 不認得的值瀏覽器忽略，用上層的
    lineCap: a["stroke-linecap"] === "butt" || a["stroke-linecap"] === "round" || a["stroke-linecap"] === "square" ? a["stroke-linecap"] : p.lineCap,
    lineJoin: a["stroke-linejoin"] === "miter" || a["stroke-linejoin"] === "round" || a["stroke-linejoin"] === "bevel" ? a["stroke-linejoin"] : p.lineJoin,
    miterLimit: num(a["stroke-miterlimit"], NaN) >= 1 ? num(a["stroke-miterlimit"], 4) : p.miterLimit,
    dashArray: a["stroke-dasharray"] !== undefined && a["stroke-dasharray"] !== "inherit" ? a["stroke-dasharray"] : p.dashArray,
    dashOffset: a["stroke-dashoffset"] !== undefined && a["stroke-dashoffset"] !== "inherit" ? a["stroke-dashoffset"] : p.dashOffset,
    fillRule: a["fill-rule"] === "evenodd" || a["fill-rule"] === "nonzero" ? a["fill-rule"] : p.fillRule,
    m: p.m && t ? (t === IDENTITY ? p.m : multiply(p.m, t)) : null,
    clip: p.clip,
    linearClip: p.linearClip,
    off: p.off,
    inDefs: p.inDefs,
  };
}

/** 形狀本身是不是空的（半徑、寬高是 0、沒有路徑） */
function degenerate(name: string, a: Record<string, string>): boolean {
  if (name === "circle") return !(num(a.r, 0) > 0);
  if (name === "ellipse") return !(num(a.rx, 0) > 0 && num(a.ry, 0) > 0);
  if (name === "rect") return !(num(a.width, 0) > 0 && num(a.height, 0) > 0);
  if (name === "path") return !(a.d ?? "").trim();
  if (name === "image") return !(a.href ?? a["xlink:href"] ?? "").trim();
  return false;
}

function paints(name: string, p: Paint, grads: GradientMap): { fill: boolean; stroke: boolean } {
  if (p.hidden || p.alpha < MIN_ALPHA) return { fill: false, stroke: false };
  if (name === "image") return { fill: true, stroke: false };
  const fill = !NO_FILL.has(name) && paintAlpha(p.fill, p.color, grads) * p.fillOpacity * p.alpha >= MIN_ALPHA;
  const stroke = p.strokeWidth > 0 && paintAlpha(p.stroke, p.color, grads) * p.strokeOpacity * p.alpha >= MIN_ALPHA;
  return { fill, stroke };
}

/**
 * 筆畫最多伸出圖形自己座標的範圍多遠（每個方向；第 16 輪審查）：
 * - 線寬的一半；圓、橢圓、矩形（直角的尖角在 x、y 方向也只多一半）都是
 * - 方的線頭：斜線時角落多到 √2 倍
 * - 路徑、折線、多邊形用尖角時：尖角最多伸到 stroke-miterlimit 倍（原本一律只加一半，尖角伸進畫布時會漏掉）
 */
function strokeReach(name: string, p: Paint, sw: number): number {
  if (!(sw > 0)) return 0;
  if (name === "circle" || name === "ellipse" || name === "rect") return sw / 2;
  const cap = p.lineCap === "square" ? Math.SQRT2 : 1;
  if (name === "line") return (sw / 2) * cap;
  return (sw / 2) * Math.max(cap, p.lineJoin === "miter" ? Math.max(1, p.miterLimit) : 1);
}

/**
 * 虛線（照 SVG 規格）：沒有、寫錯（負數、百分比等）、加起來是 0 → 實線（空陣列）。
 * 起點寫錯、或有 pathLength（虛線要照比例放大縮小）時也當作實線：實線一定蓋住虛線，寧可畫
 */
function dashOf(p: Paint, a: Record<string, string>): { dash: number[]; offset: number } {
  const raw = p.dashArray.trim();
  if (!raw || raw === "none") return { dash: [], offset: 0 };
  const parts = raw.split(/[\s,]+/).filter(Boolean);
  const dash = parts.map(parseFloat);
  if (!parts.every((v) => PLAIN_NUMBER.test(v)) || dash.some((v) => v < 0)) return { dash: [], offset: 0 };
  const off = !p.dashOffset.trim() ? 0 : PLAIN_NUMBER.test(p.dashOffset) ? parseFloat(p.dashOffset) : NaN;
  if (!dash.some((v) => v > 0) || !Number.isFinite(off) || a.pathLength !== undefined) return { dash: [], offset: 0 };
  return { dash, offset: off };
}

/** 填色或筆畫的顏料（實際畫一次用）；畫不出東西（例如漸層用圖形範圍、圖形範圍沒有寬或高）回傳 null */
function colorOf(v: string, opacity: number, p: Paint, grads: GradientMap, name: string, local: Box | null): DrawColor | null {
  const base = opacity * p.alpha;
  const id = v.trim().toLowerCase().startsWith("url(") ? gradientId(v) : null;
  if (!id) return { alpha: paintAlpha(v, p.color, grads) * base };
  const g = resolveGradient(grads, id);
  if (!g) return { alpha: base }; // 找不到定義：當作不透明（寧可畫）
  if (g.units === "objectBoundingBox" && local && isEmptyBox(local)) return null;
  const solid = solidAlpha(g);
  // 文字的漸層範圍（字的格子）和量到的墨水範圍不一樣：用最不透明的色標
  if (solid !== null || name === "text" || !local) return { alpha: (solid ?? maxStopAlpha(g)) * base };
  return { alpha: base, gradient: { g, bbox: local } };
}

/** 實際畫一次的畫法：和輸出的 SVG 一樣的填色、筆畫 */
function drawPaintOf(name: string, a: Record<string, string>, p: Paint, grads: GradientMap, local: Box | null, fill: boolean, stroke: boolean): DrawPaint {
  const fillColor = fill ? colorOf(p.fill, p.fillOpacity, p, grads, name, local) : null;
  const strokeColor = stroke ? colorOf(p.stroke, p.strokeOpacity, p, grads, name, local) : null;
  const { dash, offset } = dashOf(p, a);
  return {
    fill: fillColor,
    fillRule: p.fillRule,
    stroke: strokeColor ? { width: p.strokeWidth, cap: p.lineCap, join: p.lineJoin, miterLimit: p.miterLimit, dash, dashOffset: offset, color: strokeColor } : null,
  };
}

/** 文字什麼也不畫：處理完空白後沒有字、字級是 0、或量到的墨水沒有寬或高（第 13 輪審查） */
function emptyText(content: string, p: Paint): boolean {
  if (!content || !(p.fontSize > 0)) return true;
  const k = textInk(content, p.fontSize, p.fontFamily, p.textAnchor);
  return !(k.left + k.right > 0 && k.ascent + k.descent > 0);
}

/** 開始標籤後面、下一個標籤之前的文字（<text> 的內容） */
function textAfter(fragment: string, m: RegExpMatchArray): string {
  const from = (m.index ?? 0) + m[0].length;
  const end = fragment.indexOf("<", from);
  return fragment.slice(from, end < 0 ? undefined : end);
}

const PLAIN_NUMBER = /^\s*[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?(px)?\s*$/i;

/** 巢狀 <svg> 的寬高：只認 0 以上的純數字（可以加 px）；百分比、ex 等單位、沒寫回傳 NaN（算不出來） */
function svgLength(v: string | undefined): number {
  const n = v !== undefined && PLAIN_NUMBER.test(v) ? parseFloat(v) : NaN;
  return n >= 0 ? n : NaN;
}

/** 巢狀 <svg> 的 x、y：沒寫是 0；只認純數字（可以加 px），其他回傳 NaN（算不出來） */
function svgCoord(v: string | undefined): number {
  if (v === undefined) return 0;
  return PLAIN_NUMBER.test(v) ? parseFloat(v) : NaN;
}

/** 巢狀 <svg> 會把裡面的東西裁在框裡（預設 overflow: hidden；寫了 visible 或 auto 就不裁） */
function clipsContent(a: Record<string, string>): boolean {
  return !/^\s*(visible|auto)\s*$/i.test(a.overflow ?? "") && !/(^|;)\s*overflow\s*:\s*(visible|auto)\b/i.test(a.style ?? "");
}

/**
 * 巢狀 <svg> 裡面的座標怎麼換到它上層的座標（viewBox、preserveAspectRatio，SVG 規格 8.2）；
 * viewBox 的寬或高是 0（不畫）回傳 null。viewBox、preserveAspectRatio 寫錯時瀏覽器忽略，用預設的
 */
function viewBoxMatrix(a: Record<string, string>, x: number, y: number, w: number, h: number): Matrix | null {
  const plain: Matrix = [1, 0, 0, 1, x, y];
  if (a.viewBox === undefined) return plain;
  const v = a.viewBox.trim().split(/[\s,]+/).map(Number);
  if (v.length !== 4 || !v.every(Number.isFinite) || v[2] < 0 || v[3] < 0) return plain;
  const [vx, vy, vw, vh] = v;
  if (vw === 0 || vh === 0) return null;
  const par = (a.preserveAspectRatio ?? "").trim().split(/\s+/).filter(Boolean);
  if (par[0] === "defer") par.shift();
  const align = /^(none|x(Min|Mid|Max)Y(Min|Mid|Max))$/.test(par[0] ?? "") ? par[0] : "xMidYMid";
  if (align === "none") {
    const [sx, sy] = [w / vw, h / vh];
    return [sx, 0, 0, sy, x - vx * sx, y - vy * sy];
  }
  const s = par[1] === "slice" ? Math.max(w / vw, h / vh) : Math.min(w / vw, h / vh);
  const at = (k: string) => (k === "Min" ? 0 : k === "Mid" ? 0.5 : 1);
  return [s, 0, 0, s, x + (w - vw * s) * at(align.slice(1, 4)) - vx * s, y + (h - vh * s) * at(align.slice(5, 8)) - vy * s];
}

/**
 * 進入巢狀 <svg>（公式）：x、y、width、height 是它在上層的框，裡面的座標照 viewBox 換；
 * 預設 overflow: hidden，裡面畫的東西裁在框裡（第 14、15 輪審查）。
 * 寬或高是 0：什麼也不畫（SVG 規格）。位置大小不是數字、或它自己有 transform（瀏覽器的支援不一）：裡面的座標算不出來
 * （還是在上層的框裡）
 */
function enterViewport(cur: Paint, parent: Paint, a: Record<string, string>): Paint {
  const w = svgLength(a.width);
  const h = svgLength(a.height);
  const x = svgCoord(a.x);
  const y = svgCoord(a.y);
  const off = w === 0 || h === 0;
  if (!parent.m || a.transform !== undefined || !(w >= 0 && h >= 0) || !Number.isFinite(x) || !Number.isFinite(y)) return off ? { ...cur, off: true } : { ...cur, m: null };
  const vb = off ? null : viewBoxMatrix(a, x, y, w, h);
  const next: Paint = { ...cur, m: vb ? multiply(parent.m, vb) : null, off: cur.off || !vb };
  // 不畫的時候也記下框的位置：動畫裡寬度從 0 長出來時，判斷兩格之間會不會經過畫布要用
  if (clipsContent(a) || !vb) {
    const frame = transformBox(parent.m, { x0: x, y0: y, x1: x + w, y1: y + h });
    next.clip = parent.clip ? intersectBox(parent.clip, frame) : frame;
    if (!parent.linearClip && isTranslation(parent.m)) next.linearClip = frame;
  }
  return next;
}

/** 一個圖形自己座標的範圍（不含筆畫）；算不出來回傳 null */
function localBox(name: string, a: Record<string, string>, p: Paint, content: string): Box | null {
  const n = (k: string) => num(a[k], 0);
  switch (name) {
    case "circle":
      return { x0: n("cx") - n("r"), y0: n("cy") - n("r"), x1: n("cx") + n("r"), y1: n("cy") + n("r") };
    case "ellipse":
      return { x0: n("cx") - n("rx"), y0: n("cy") - n("ry"), x1: n("cx") + n("rx"), y1: n("cy") + n("ry") };
    case "rect":
    case "image":
      return { x0: n("x"), y0: n("y"), x1: n("x") + n("width"), y1: n("y") + n("height") };
    case "line":
      return boxOf([
        [n("x1"), n("y1")],
        [n("x2"), n("y2")],
      ]);
    case "polygon":
    case "polyline": {
      const v = (a.points ?? "").split(/[\s,]+/).filter(Boolean).map(Number);
      return boxOf(Array.from({ length: Math.floor(v.length / 2) }, (_, k) => [v[2 * k], v[2 * k + 1]] as [number, number]));
    }
    case "path":
      return pathBox(a.d ?? "");
    case "text": {
      // 文字的範圍（textInk：App 裡用瀏覽器量墨水範圍；沒有瀏覽器時照字元估），照 text-anchor 決定往哪邊長
      // （第 11 輪審查：原本左右都留一整段；第 12 輪：&amp; 是一個字、照字元估寬；第 13 輪：先處理空白）。
      // 等比例縮放時（公式裡的字）用縮放後的字級量再換回來：瀏覽器照縮放後的字級畫，小字的邊緣會比照比例縮的寬一點（第 15 輪）
      const k = (p.m && uniformScale(p.m)) || 1;
      const ink = textInk(content, p.fontSize * k, p.fontFamily, p.textAnchor);
      const x = n("x");
      const y = n("y");
      return { x0: x - ink.left / k, y0: y - ink.ascent / k, x1: x + ink.right / k, y1: y + ink.descent / k };
    }
    default:
      return null;
  }
}

/** 實際畫一次要用的圖形；不能畫的（image、use）回傳 null */
function drawShape(name: string, a: Record<string, string>, p: Paint, content: string): DrawShape | null {
  if (name === "text") return { kind: "text", text: content, fontSize: p.fontSize, fontFamily: p.fontFamily, anchor: p.textAnchor, x: num(a.x, 0), y: num(a.y, 0) };
  const d = shapePath(name, a);
  return d ? { kind: "path", d } : null;
}

/**
 * 圖形在畫布裡看不看得到（已經知道填色或筆畫看得到、形狀不是空的）：
 * - 畫出來的範圍（畫布座標，裁在巢狀 <svg> 的框裡）和畫布沒有重疊 → 看不到（剛好碰到邊不算，那樣一個像素也沒有）
 * - 整個在畫布裡（也整個在框裡），而且一定畫得出像素（surelyVisible）→ 看得到，不用實際畫
 * - 其他有重疊的 → App 裡實際畫一次，看畫布裡有沒有像素；不能畫時（沒有瀏覽器、圖片）照範圍（有重疊就算）
 *   - 第 15 輪審查：跨在邊上時，範圍有交集不代表交集裡真的有東西（公式框裡的留白、圓的外框角落）
 *   - 第 17 輪審查：整個在畫布裡也不一定有像素（原本直接算看得到）：漸層透明的部分剛好蓋住整個圖形、
 *     虛線的第一段空隙比線還長、很細的線、很小又很淡的圖形、點都在一直線上的多邊形，都一個像素也沒有
 * - 範圍算不出來 → 看得到
 */
function visibleIn(
  name: string,
  a: Record<string, string>,
  p: Paint,
  local: Box | null,
  content: string,
  fill: boolean,
  stroke: boolean,
  vp: { width: number; height: number },
  grads: GradientMap,
): boolean {
  const view: Box = { x0: 0, y0: 0, x1: vp.width, y1: vp.height };
  // 筆畫伸出去的部分照圖形自己的座標加，再換成畫布座標（第 15 輪：公式裡的線寬是公式的單位；第 16 輪：線頭、尖角）。
  // 第 11 輪審查：只有看得到的筆畫才加（無框線的圖形不加）
  const drawn = p.m && local ? transformBox(p.m, widenBox(local, strokeReach(name, p, stroke ? p.strokeWidth : 0))) : null;
  const b = drawn ? (p.clip ? intersectBox(drawn, p.clip) : drawn) : (p.clip ?? null);
  if (!b) return true;
  if (isEmptyBox(intersectBox(b, view))) return false;
  const paint = drawPaintOf(name, a, p, grads, local, fill, stroke);
  if (!paint.fill && !paint.stroke) return false;
  if (p.m && drawn && boxInside(drawn, view) && (!p.clip || boxInside(drawn, p.clip)) && surelyVisible(name, a, paint, minScale(p.m))) return true;
  const shape = drawShape(name, a, p, content);
  const draw = drawTools()?.paintsInside;
  if (!draw || !p.m || !drawn || !shape) return true;
  // 只畫範圍和畫布（和框）重疊的那一塊，多留 1 px
  const region = intersectBox(widenBox(drawn, 1), p.clip ? intersectBox(view, p.clip) : view);
  return draw(shape, paint, p.m, region) ?? true;
}

/** 一定畫得出像素的最低透明度（第 17 輪審查） */
const SURE_ALPHA = 0.05;

/** 折線、多邊形最長的一段（多邊形含回到起點的那段） */
function longestSegment(points: string | undefined, closed: boolean): number {
  const v = (points ?? "").split(/[\s,]+/).filter(Boolean).map(Number);
  const n = Math.floor(v.length / 2);
  let best = 0;
  for (let i = 1; i <= (closed ? n : n - 1); i++) {
    const [j, k] = [(i - 1) % n, i % n];
    const len = Math.hypot(v[2 * k] - v[2 * j], v[2 * k + 1] - v[2 * j + 1]);
    if (len > best) best = len;
  }
  return best;
}

/**
 * 不用實際畫就知道一定有像素（圖形已經整個在畫布裡、也整個在框裡；第 17 輪審查）：
 * 顏料每個地方的透明度都至少 5%（漸層照最透明的色標），而且畫出來的東西裡一定放得下一個直徑 1 px 的圓——
 * - 填色：圓、橢圓的半徑至少 0.5 px，矩形的短邊至少 1 px
 * - 筆畫：沒有虛線、線寬至少 1 px，而且有一段至少 1 px 長的直線
 * （k 是座標換算最少縮成幾倍，換成畫布像素用）。直徑 1 px 的圓不管放在哪裡，都至少蓋住某個像素的 19.6%：
 * 0.196 × 0.05 × 255 ≈ 2.5，那個像素一定不是 0。
 * 其他情況（有透明色標的漸層、虛線、很細很小的圖形、多邊形和路徑的填色、文字、公式）一律實際畫一次
 */
function surelyVisible(name: string, a: Record<string, string>, paint: DrawPaint, k: number): boolean {
  const n = (key: string) => num(a[key], 0);
  /** 這個顏料每個地方至少多不透明（漸層照最透明的色標：pad 的漸層每一點都是兩個色標之間，或延伸最兩端的色標） */
  const least = (c: DrawColor) => c.alpha * (c.gradient ? Math.min(...c.gradient.g.stops.map((s) => s.alpha)) : 1);
  const f = paint.fill;
  if (f && least(f) >= SURE_ALPHA) {
    if (name === "circle" && n("r") * k >= 0.5) return true;
    if (name === "ellipse" && Math.min(n("rx"), n("ry")) * k >= 0.5) return true;
    if (name === "rect" && Math.min(n("width"), n("height")) * k >= 1) return true;
  }
  const s = paint.stroke;
  if (s && least(s.color) >= SURE_ALPHA && !s.dash.length && s.width * k >= 1) {
    const line =
      name === "line"
        ? Math.hypot(n("x2") - n("x1"), n("y2") - n("y1"))
        : name === "rect" && a.rx === undefined && a.ry === undefined
          ? Math.max(n("width"), n("height"))
          : name === "polyline" || name === "polygon"
            ? longestSegment(a.points, name === "polygon")
            : name === "path"
              ? longestLine(a.d ?? "")
              : 0;
    if (line * k >= 1) return true;
  }
  return false;
}

/**
 * 判斷兩格之間會不會經過畫布用的範圍（不管填色、筆畫看不看得到，筆畫都加上線寬的一半，再多 0.5）：
 * 只有平移時用圖形自己的範圍；在上面只有平移的巢狀 <svg>（公式）裡用它的框（公式裡面有縮放，補間時不一定線性移動）；
 * 其他算不出來
 */
function allBoxOf(name: string, local: Box | null, p: Paint): Box | null {
  if (local && p.m && isTranslation(p.m)) return widenBox(transformBox(p.m, widenBox(local, strokeReach(name, p, Math.max(0, p.strokeWidth)))), 0.5);
  return p.linearClip ? widenBox(p.linearClip, 0.5) : null;
}

/**
 * SVG 片段裡至少有一個看得到的圖形。
 * 給了 viewport（畫布的寬高，座標從 0 開始）時，圖形要和畫布有重疊才算
 */
export function svgPaints(fragment: string, viewport?: { width: number; height: number }, context?: PaintContext): boolean {
  return scan(fragment, viewport, false, context).visible;
}

/** 片段畫出來的樣子（動畫判斷兩格之間會不會變得看得到用） */
export interface PaintInfo {
  /** 有沒有畫出東西（填色或筆畫看得到、形狀不是空的；不看畫布範圍） */
  paints: boolean;
  /** 填色或筆畫本身看得到（不看形狀是不是空的、在不在畫布裡）：只有位置大小會變時，這個在兩格之間不會變 */
  paintable: boolean;
  /** 畫布裡看得到（和 svgPaints 一樣） */
  visible: boolean;
  /**
   * 所有圖形（不管填色、筆畫看不看得到，空的形狀也算，含筆畫的一半）的範圍；有算不出來的就是 null。
   * 兩格都在畫布同一邊的外面時，線性補間的中間也一直在外面，填色、透明度怎麼變都看不到
   */
  allBox: Box | null;
}

/** 和 svgPaints 一樣的規則，但看完整個片段，另外回傳有沒有畫東西與範圍 */
export function paintInfo(fragment: string, viewport: { width: number; height: number }, context?: PaintContext): PaintInfo {
  return scan(fragment, viewport, true, context);
}

function grow(u: Box | null, b: Box): Box {
  return u ? { x0: Math.min(u.x0, b.x0), y0: Math.min(u.y0, b.y0), x1: Math.max(u.x1, b.x1), y1: Math.max(u.y1, b.y1) } : b;
}

/**
 * 掃描片段。all = false 時找到第一個看得到的圖形就回來（svgPaints）；all = true 時看完整個片段（paintInfo）
 */
function scan(fragment: string, viewport: { width: number; height: number } | undefined, all: boolean, context: PaintContext = {}): PaintInfo {
  const defaults: Paint = {
    fill: "#000",
    stroke: "none",
    color: "#000",
    strokeWidth: 1,
    alpha: 1,
    fillOpacity: 1,
    strokeOpacity: 1,
    hidden: false,
    fontSize: 16,
    textAnchor: "start",
    fontFamily: FIGURE_FONT,
    lineCap: "butt",
    lineJoin: "miter",
    miterLimit: 4,
    dashArray: "none",
    dashOffset: "0",
    fillRule: "nonzero",
    m: IDENTITY,
  };
  const root = context.inherit ? inherit(defaults, context.inherit) : defaults;
  // 漸層：片段外面給的，加上片段自己 <defs> 裡的
  const own = parseGradients(fragment);
  const grads: GradientMap = own.size ? new Map([...(context.gradients ?? []), ...own]) : (context.gradients ?? own);
  const stack: Paint[] = [root];
  let paintsAny = false;
  let paintableAny = false;
  let visible = false;
  let allBox: Box | null = null;
  let allUnknown = false;
  const done = (): PaintInfo => ({ paints: true, paintable: true, visible: true, allBox: null });
  const re = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:-]*)((?:\s+[\w:-]+\s*=\s*"[^"]*")*)\s*(\/?)>/g;
  for (const m of fragment.matchAll(re)) {
    const name = m[2];
    if (!name) continue; // 註解、CDATA
    if (m[1]) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const a = attrsOf(m[3] ?? "");
    const parent = stack[stack.length - 1];
    let cur = NOT_RENDERED.has(name) ? { ...parent, hidden: true, inDefs: true } : inherit(parent, a);
    if (name === "svg" && !cur.inDefs) cur = enterViewport(cur, parent, a);
    if (DRAWABLE.has(name) && !cur.inDefs) {
      const { fill, stroke } = paints(name, cur, grads);
      const painted = fill || stroke;
      const content = name === "text" ? svgTextContent(textAfter(fragment, m)) : "";
      // 只有空白的文字（第 12 輪）、字級是 0 或量到的墨水沒有寬或高的文字（第 13 輪）什麼也不畫；
      // 寬或高是 0 的巢狀 <svg> 裡的東西、被框整個裁掉的也不畫（當作空的形狀，不影響 paintable：動畫裡寬度會從 0 長出來，第 14 輪）
      const empty = degenerate(name, a) || (name === "text" && emptyText(content, cur)) || cur.off === true || (cur.clip !== undefined && isEmptyBox(cur.clip));
      if (painted) paintableAny = true;
      if (painted && !empty) paintsAny = true;
      if (!viewport) {
        if (painted && !empty) return done();
      } else if (painted || all) {
        // 空的形狀也算範圍：寬度 0 的矩形在兩格之間會長出來（第 10 輪審查）
        const local = localBox(name, a, cur, content);
        if (all) {
          const ab = allBoxOf(name, local, cur);
          if (!ab) allUnknown = true;
          else allBox = grow(allBox, ab);
        }
        if (painted && !empty && visibleIn(name, a, cur, local, content, fill, stroke, viewport, grads)) {
          visible = true;
          if (!all) return done();
        }
      }
    }
    if (!m[4]) stack.push(cur);
  }
  return { paints: paintsAny, paintable: paintableAny, visible, allBox: allUnknown ? null : allBox };
}
