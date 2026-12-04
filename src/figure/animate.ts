// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 繪圖 DSL 的動畫（SPEC §11.3；只給 agent 用，學生不直接編輯）。
 *
 * agent 在 spec 加上 animation: {duration, loop?, params?, fps?}，元素的座標、長度、角度、範圍可以寫成時間 t（秒）的式子
 * （例如 at: ["2*cos(w*t)", 0]），函數、方程式等式子裡也可以用 t；另外可以指定 show（什麼時候出現、消失）與 flash（閃一下）。
 *
 * 做法：
 * 1. 每一格（預設每秒 24 格）把式子算成數字（specAt），用同一個固定範圍（所有格子自動範圍的聯集）各畫一張靜態 SVG，
 *    每個元素包一層 <g data-el>（renderFigure 的 groupElements）。
 * 2. 逐格比對：結構一樣（同樣的標籤、同樣的屬性名稱）時，只有數值變的屬性換成 SMIL 的 <animate>（數字的骨架一樣用線性補間，
 *    不一樣用逐格切換）；某個元素的結構會變（例如曲線斷成兩段）時，只有那個元素改成逐格播放（最多 48 格）。
 * 3. show 是元素那一組的 display 逐格切換，flash 是 opacity 動畫。
 * 某個時間的靜態樣子（四格並排）照輸出的 SMIL 取樣：svgAt.ts。
 *
 * 輸出是一般的 SVG（SMIL）：在 <img>、Obsidian 都會自己播放；白板上改成內嵌 SVG，才能暫停、重播（figure/animPlayer.ts）。
 * 純函式、不依賴 DOM（Node 與瀏覽器都能跑）。
 */
import { compile, type EvalFunction } from "mathjs";
import { FIGURE_FONT, figurePaintContext, renderFigure, type FigureElement, type FigureSpec, type FigureView } from "./dsl";
import { readFigureMeta, stripFigureMeta } from "./svgFile";
import type { Box } from "./geometry";
import { paintInfo, svgPaints, type PaintContext, type PaintInfo } from "./visible";
import { attrValue, isSvgRoot, NUM_RE, renameUrlRefs, rootTag, startTag, tokenize, type Tok } from "./svgTokens";
import { textToBase64 } from "../lib/base64";
import { svgAt } from "./svgAt";
import { svgIntrinsicSize } from "./svgSize";

export const ANIM_LIMITS = {
  minDuration: 1,
  maxDuration: 30,
  minFps: 4,
  maxFps: 60,
  defaultFps: 24,
  /** 一輪最少、最多取樣幾格（不含最後一格；格數取 1,000,000 的因數，見 FRAME_COUNTS） */
  minFrames: 8,
  maxFrames: 200,
  /** 結構會變的元素改成逐格播放時，最多幾格 */
  maxFlipFrames: 48,
  /** 全部取樣大約可以花多久（毫秒）：太久就少取幾格 */
  budgetMs: 2500,
  /** SVG 太大時少取幾格 */
  maxBytes: 2_500_000,
} as const;

/** 式子裡不能拿來當常數名稱的字（變數與 mathjs 的常數） */
const RESERVED = new Set(["t", "time", "x", "y", "z", "pi", "e", "i", "PI", "E", "Infinity", "NaN", "true", "false"]);
/** flash：閃兩下，共 0.8 秒 */
const FLASH = [
  [0, 1],
  [0.2, 0.15],
  [0.4, 1],
  [0.6, 0.15],
  [0.8, 1],
] as const;

export interface AnimSettings {
  duration: number;
  loop: boolean;
  params: Record<string, number>;
  fps: number;
}

export interface AnimatedRender {
  svg: string;
  width: number;
  height: number;
  warnings: string[];
  view: FigureView;
  duration: number;
  /** 實際取樣幾格（不含最後一格） */
  frames: number;
  /** 結構會變、改成逐格播放的元素序號 */
  flipbook: number[];
  /** 整張圖都改成逐格播放（很少見：坐標軸等底圖每一格的結構不一樣） */
  wholeFlipbook: boolean;
  /** 播放時至少有一格看得到東西（整輪都看不到時 draw_figure 回報失敗、不換掉原圖） */
  drawn: boolean;
}

/** spec 有沒有動畫設定 */
export function isAnimatedSpec(spec: unknown): spec is FigureSpec & { animation: NonNullable<FigureSpec["animation"]> } {
  const a = (spec as FigureSpec | null)?.animation;
  return !!a && typeof a === "object" && !Array.isArray(a);
}

/**
 * 根節點（rootTag：跳過 <?xml?>、<!DOCTYPE>、註解）記的一輪秒數 data-wb-anim；沒有或不是正數時 null。
 * 第 27 輪審查：原本只看檔案開頭 400 字、要 <svg 緊接在前面，加上 <?xml?> 時四格找不到動畫
 */
function rootAnimSeconds(svg: string): number | null {
  const root = rootTag(svg);
  const v = root && isSvgRoot(root) ? Number(attrValue(root.attrs, "data-wb-anim")) : NaN;
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** 圖檔是不是動畫（metadata 的 spec 有 animation，或 SVG 根節點有 data-wb-anim） */
export function isAnimatedFigure(svg: string | undefined | null): boolean {
  if (!svg) return false;
  if (rootAnimSeconds(svg) != null) return true;
  const meta = readFigureMeta(svg);
  return meta?.origin === "dsl" && isAnimatedSpec(meta.spec);
}

/** 動畫秒數（顯示用）；不是動畫回傳 null */
export function figureAnimationSeconds(svg: string | undefined | null): number | null {
  if (!svg) return null;
  const s = rootAnimSeconds(svg);
  if (s != null) return s;
  const meta = readFigureMeta(svg);
  return meta?.origin === "dsl" && isAnimatedSpec(meta.spec) ? animationSettings(meta.spec, []).duration : null;
}

/** 檢查、整理動畫設定（不合理的值改成預設，並記下警告） */
export function animationSettings(spec: FigureSpec, warnings: string[]): AnimSettings {
  const a = (spec.animation ?? {}) as Partial<AnimSettings> & Record<string, unknown>;
  let duration = Number(a.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    warnings.push(`animation.duration 要是正的秒數，改用 4 秒`);
    duration = 4;
  } else if (duration < ANIM_LIMITS.minDuration || duration > ANIM_LIMITS.maxDuration) {
    const d = Math.min(ANIM_LIMITS.maxDuration, Math.max(ANIM_LIMITS.minDuration, duration));
    warnings.push(`animation.duration 要在 ${ANIM_LIMITS.minDuration}～${ANIM_LIMITS.maxDuration} 秒之間，改用 ${d} 秒`);
    duration = d;
  }
  let fps = a.fps == null ? ANIM_LIMITS.defaultFps : Number(a.fps);
  if (!Number.isFinite(fps) || fps < ANIM_LIMITS.minFps || fps > ANIM_LIMITS.maxFps) {
    warnings.push(`animation.fps 要在 ${ANIM_LIMITS.minFps}～${ANIM_LIMITS.maxFps} 之間，改用 ${ANIM_LIMITS.defaultFps}`);
    fps = ANIM_LIMITS.defaultFps;
  }
  const params: Record<string, number> = {};
  if (a.params != null) {
    if (typeof a.params !== "object" || Array.isArray(a.params)) warnings.push("animation.params 要是 {名稱: 數字} 的物件");
    else
      for (const [k, v] of Object.entries(a.params)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || RESERVED.has(k)) warnings.push(`animation.params 的「${k}」不能當名稱（不能用 t、time、x、y、z、pi、e 等）`);
        else if (typeof v !== "number" || !Number.isFinite(v)) warnings.push(`animation.params.${k} 要是數字`);
        else params[k] = v;
      }
  }
  // 一輪的秒數取到小數第 3 位：輸出的 dur 就是這樣寫的，判斷看不看得到才會和播放的時間一樣（第 20 輪審查）
  return { duration: Math.round(duration * 1000) / 1000, loop: a.loop !== false, params, fps };
}

/**
 * 動畫的時間表（第 20 輪審查：原本格子切換的 keyTimes 取 4 位小數、show 的透明度取 6 位，判斷看不看得到用原本的秒數，
 * 29 秒的動畫裡元素會先隱藏、才切到看得到的那一格）。輸出的 SVG 和判斷看不看得到用同一份：
 * - keyTimes 一律取到小數第 6 位（keyFrac）
 * - 第 k 格的時間是 一輪 × keyFrac(k / N)；格數取 1,000,000 的因數（FRAME_COUNTS），k / N 剛好是 6 位小數，
 *   線性補間沒寫 keyTimes 時（平均間隔）和寫出來的完全一樣
 */
function keyFrac(x: number): number {
  return Math.round(x * 1e6) / 1e6;
}

/** 一輪可以用的格數：1,000,000 的因數（8～200） */
const FRAME_COUNTS = [8, 10, 16, 20, 25, 32, 40, 50, 64, 80, 100, 125, 160, 200];

/** 換成可以用的格數：nearest 取最接近的（一樣近取多的），down 取不超過的 */
function snapFrames(n: number, mode: "nearest" | "down"): number {
  if (mode === "down") return [...FRAME_COUNTS].reverse().find((c) => c <= n) ?? FRAME_COUNTS[0];
  return FRAME_COUNTS.reduce((best, c) => (Math.abs(c - n) <= Math.abs(best - n) ? c : best), FRAME_COUNTS[0]);
}

/** 第 0～N 格的時間是不是剛好平均分配（線性補間可以不寫 keyTimes） */
function evenlySpaced(times: number[]): boolean {
  const N = times.length - 1;
  return times.every((_, k) => keyFrac(k / N) === k / N);
}

// ---------------------------------------------------------------------------
// 1. 某一個時間的 spec

/** 算式子（快取編譯結果；同一個錯只警告一次） */
export class Evaluator {
  private cache = new Map<string, EvalFunction | Error>();
  private warned = new Set<string>();
  constructor(private readonly warnings: string[]) {}
  num(v: unknown, scope: Record<string, number>, ctx: string): unknown {
    if (typeof v !== "string") return v;
    let code = this.cache.get(v);
    if (!code) {
      try {
        code = compile(v);
      } catch (e) {
        code = e as Error;
      }
      this.cache.set(v, code);
    }
    let why: string;
    if (code instanceof Error) why = `無法解析（${code.message}）`;
    else {
      try {
        const r = Number(code.evaluate({ ...scope }));
        if (Number.isFinite(r)) return r;
        why = "算出來不是有限的數字";
      } catch (e) {
        why = `無法計算（${(e as Error).message}）`;
      }
    }
    const key = `${ctx}|${v}`;
    if (!this.warned.has(key)) {
      this.warned.add(key);
      this.warnings.push(`${ctx}：式子「${v}」${why}（可以用 t、params 的常數、pi，例如 "2*cos(w*t)"）`);
    }
    return NaN;
  }
}

const POINT_KEYS = ["at", "from", "to", "center", "vertex"] as const;
// 橢圓的 rx、ry、rotate、正多邊形的 side 也可以寫成 t 的式子（混合環、混合線的點在 points 裡，和多邊形一樣）
// SVG 片段的 scale（SPEC §11.7；at、rotate、opacity 已經在裡面）
const NUMBER_KEYS = ["radius", "side", "start", "end", "size", "opacity", "rx", "ry", "rotate", "scale"] as const;
const CURVE_TYPES = new Set(["function", "parametric", "curve3d"]);

/** 元素有沒有用到時間（只用來決定曲線預設的取樣點數；多估沒關係） */
function usesTime(el: Record<string, unknown>): boolean {
  const own = el.type === "parametric" || el.type === "curve3d";
  const re = /\b(t|time)\b/;
  const hit = (v: unknown, r: RegExp): boolean =>
    typeof v === "string" ? r.test(v) : Array.isArray(v) ? v.some((x) => hit(x, r)) : !!v && typeof v === "object" ? Object.values(v).some((x) => hit(x, r)) : false;
  for (const [k, v] of Object.entries(el)) {
    if (k === "type" || k === "name" || k === "label" || k === "text" || k === "labelPos" || k === "anchor" || k === "arrow" || k === "href" || k === "show" || k === "flash" || k === "content") continue;
    // 參數式、空間曲線的 x、y、z 裡，t 是曲線自己的參數；動畫時間要寫 time
    if (own && (k === "x" || k === "y" || k === "z")) {
      if (hit(v, /\btime\b/)) return true;
    } else if (hit(v, re)) return true;
  }
  return false;
}

/**
 * 時間 t 的 spec：座標、長度、角度、範圍裡的式子算成數字。
 * - 座標陣列裡的字串是式子；整個座標是字串時是點的名稱（不變）
 * - 函數、方程式、參數式的式子不改，畫的時候用 scope 帶入 t（見 renderFigure 的 scope）
 * - 範圍 [a, b] 算出來 b ≤ a 時（例如 [0, "t"] 在 t = 0），改成很小的範圍，不會退回預設範圍畫出整條曲線
 */
export function specAt(spec: FigureSpec, t: number, settings: AnimSettings, ev: Evaluator = new Evaluator([])): FigureSpec {
  const scope = animScope(settings, t);
  const elements = (Array.isArray(spec.elements) ? spec.elements : []).map((el, i) => {
    if (!el || typeof el !== "object") return el;
    const e = { ...(el as unknown as Record<string, unknown>) };
    const ctx = `elements[${i}]（${String(e.type ?? "?")}）`;
    const pt = (p: unknown) => (Array.isArray(p) ? p.map((c) => ev.num(c, scope, ctx)) : p);
    for (const k of POINT_KEYS) if (k in e) e[k] = pt(e[k]);
    if (e.type === "line" && Array.isArray(e.through)) e.through = e.through.map(pt);
    else if (e.type === "ray") e.through = pt(e.through);
    if (Array.isArray(e.points)) e.points = e.points.map(pt);
    for (const k of NUMBER_KEYS) if (k in e) e[k] = ev.num(e[k], scope, ctx);
    const range = (r: unknown) => {
      if (!Array.isArray(r) || r.length !== 2) return r;
      const [a, b] = r.map((c) => ev.num(c, scope, ctx)) as number[];
      if (typeof a === "number" && typeof b === "number" && Number.isFinite(a) && Number.isFinite(b) && b <= a) return [a, a + Math.max(1e-6, Math.abs(a) * 1e-9)];
      return [a, b];
    };
    if (e.type === "function" || e.type === "xfunction") e.domain = e.domain === undefined ? undefined : range(e.domain);
    if (e.type === "parametric" || e.type === "curve3d") e.t = range(e.t);
    if (e.type === "surface") {
      e.x = range(e.x);
      e.y = range(e.y);
    }
    if (e.style && typeof e.style === "object") {
      const s = { ...(e.style as Record<string, unknown>) };
      if ("width" in s) s.width = ev.num(s.width, scope, ctx);
      if ("opacity" in s) s.opacity = ev.num(s.opacity, scope, ctx);
      if ("fillOpacity" in s) s.fillOpacity = ev.num(s.fillOpacity, scope, ctx);
      e.style = s;
    }
    // 會動的曲線預設少取一點點（每一格都要存一份路徑；瀏覽器會在兩格之間補間）
    if (CURVE_TYPES.has(String(e.type)) && e.samples == null && usesTime(el as unknown as Record<string, unknown>)) e.samples = 120;
    if (e.domain === undefined) delete e.domain;
    return e as unknown as FigureElement;
  });
  return { ...spec, elements };
}

function animScope(settings: AnimSettings, t: number): Record<string, number> {
  return { ...settings.params, t, time: t };
}

// ---------------------------------------------------------------------------
// 2. 出現、閃爍（元素那一組的 opacity）

interface Timing {
  show?: [number, number | undefined];
  flash: number[];
}

function timingOf(el: unknown, i: number, warnings: string[]): Timing | null {
  if (!el || typeof el !== "object") return null;
  const e = el as { show?: unknown; flash?: unknown };
  let show: Timing["show"];
  if (e.show != null) {
    const s = Array.isArray(e.show) ? e.show : [e.show];
    const a = Number(s[0]);
    const b = s[1] == null ? undefined : Number(s[1]);
    if (!Number.isFinite(a) || (b !== undefined && (!Number.isFinite(b) || b <= a))) warnings.push(`elements[${i}].show 要是 [出現秒數, 消失秒數?]，消失要比出現晚`);
    else show = [a, b];
  }
  const flash: number[] = [];
  if (e.flash != null) {
    const f = Array.isArray(e.flash) ? e.flash : [e.flash];
    for (const x of f) {
      const n = Number(x);
      if (Number.isFinite(n)) flash.push(n);
      else warnings.push(`elements[${i}].flash 要是秒數的陣列`);
    }
  }
  return show || flash.length ? { show, flash } : null;
}

/** 時間 t 的透明度（0～1） */
export function opacityAt(tm: Timing | null, t: number): number {
  if (!tm) return 1;
  if (tm.show && (t < tm.show[0] || (tm.show[1] !== undefined && t >= tm.show[1]))) return 0;
  for (const f of tm.flash) {
    const d = t - f;
    if (d < 0 || d > FLASH[FLASH.length - 1][0]) continue;
    for (let k = 1; k < FLASH.length; k++) {
      const [t0, v0] = FLASH[k - 1];
      const [t1, v1] = FLASH[k];
      if (d <= t1) return v0 + ((v1 - v0) * (d - t0)) / (t1 - t0);
    }
  }
  return 1;
}

/**
 * show 的出現、消失在輸出裡的切換點：顯示的時間是 [出現, 消失)，剛好在那一刻切換（keyTimes 取 6 位小數）；
 * 沒有 show 回傳 null。第一個切換點一定在 0。輸出的 <animate> 和判斷看不看得到（timingCurve）都用這一份（第 20 輪審查）
 */
function showKeys(tm: Timing | null, s: AnimSettings): { fracs: number[]; shown: boolean[] } | null {
  if (!tm?.show) return null;
  const fa = keyFrac(tm.show[0] / s.duration);
  const fb = tm.show[1] === undefined ? Infinity : keyFrac(tm.show[1] / s.duration);
  const states: Array<[number, boolean]> = [[0, fa <= 0 && fb > 0]];
  if (fa > 0 && fa <= 1) states.push([fa, fb > fa]);
  if (fb > 0 && fb <= 1 && fb > fa) states.push([fb, false]);
  const merged = states.filter((st, i) => i === 0 || st[1] !== states[i - 1][1]);
  return { fracs: merged.map(([f]) => f), shown: merged.map(([, v]) => v) };
}

/**
 * flash 的透明度在輸出裡的關鍵格：keyTimes（一輪的比例，6 位小數）和值（2 位小數）；沒有 flash 回傳 null。
 * 輸出的 <animate> 和判斷看不看得到（timingCurve）都用這一份（第 20 輪審查）
 */
function flashKeys(tm: Timing | null, s: AnimSettings): { fracs: number[]; values: number[] } | null {
  if (!tm?.flash.length) return null;
  const D = s.duration;
  const only: Timing = { flash: tm.flash };
  const pts = [0, D];
  for (const f of tm.flash) for (const [dt] of FLASH) pts.push(f + dt);
  const byKey = new Map<number, number>();
  for (const x of pts.filter((x) => x >= 0 && x <= D).sort((a, b) => a - b)) {
    const k = keyFrac(x / D);
    if (!byKey.has(k)) byKey.set(k, x);
  }
  const entries = [...byKey].sort((a, b) => a[0] - b[0]);
  return { fracs: entries.map(([k]) => k), values: entries.map(([, x]) => Number(fmtNum(opacityAt(only, x)))) };
}

/**
 * 一組的 show、flash 動畫（沒有 show、flash 回傳空字串）；回傳 [起始屬性, <animate>]：
 * - show：display 逐格切換（第 20 輪審查：原本用透明度在出現前、消失前一點點的時間裡淡入淡出，出現前那一點點已經淡淡看得到，
 *   剛好在一輪結束時出現的也算看得到）。display="none" 會連裡面逐格播放、有自己 visibility 的部分一起藏起來
 * - flash：透明度線性補間
 */
function timingAnimation(tm: Timing | null, s: AnimSettings): [string, string] {
  const dur = `dur="${fmtNum(s.duration, 3)}s"${repeat(s)}`;
  let base = "";
  let anim = "";
  const show = showKeys(tm, s);
  if (show) {
    if (!show.shown[0]) base += ` display="none"`;
    if (show.fracs.length > 1)
      anim += `<animate attributeName="display" values="${show.shown.map((v) => (v ? "inline" : "none")).join(";")}" keyTimes="${show.fracs.map((f) => fmtNum(f, 6)).join(";")}" calcMode="discrete" ${dur}/>`;
  }
  const flash = flashKeys(tm, s);
  if (flash) {
    const values = flash.values.map((v) => fmtNum(v));
    if (values[0] !== "1") base += ` opacity="${values[0]}"`;
    if (!values.every((v) => v === values[0])) {
      const keep = keepLinear(values);
      anim += `<animate attributeName="opacity" values="${keep.map((k) => values[k]).join(";")}" keyTimes="${keep.map((k) => fmtNum(flash.fracs[k], 6)).join(";")}" ${dur}/>`;
    }
  }
  return [base, anim];
}

// ---------------------------------------------------------------------------
// 3. 逐格 SVG → SMIL

/** 這些屬性不能補間：不一樣時算結構不同 */
const FIXED_ATTRS = new Set(["id", "href", "xlink:href", "clip-path", "data-el", "data-el-label"]);

interface Chunk {
  /** raw:序號（元素以外的部分）、el:序號、lb:序號（元素的標籤） */
  key: string;
  open?: Tok;
  toks: Tok[];
}

/** 一格切成「底圖」與每個元素的一組 */
function chunks(toks: Tok[]): Chunk[] {
  const out: Chunk[] = [];
  let raw: Tok[] = [];
  let rawNo = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const el = t.kind === "open" && t.name === "g" ? t.attrs.find(([k]) => k === "data-el" || k === "data-el-label") : undefined;
    if (!el) {
      raw.push(t);
      continue;
    }
    out.push({ key: `raw:${rawNo++}`, toks: raw });
    raw = [];
    let depth = 1;
    const inner: Tok[] = [];
    for (i++; i < toks.length; i++) {
      const u = toks[i];
      if (u.kind === "open") depth++;
      else if (u.kind === "close" && --depth === 0) break;
      inner.push(u);
    }
    out.push({ key: `${el[0] === "data-el" ? "el" : "lb"}:${el[1]}`, open: t, toks: inner });
  }
  out.push({ key: `raw:${rawNo}`, toks: raw });
  return out;
}

function sameShape(a: Tok, b: Tok): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "text" || a.kind === "close") return a.raw === b.raw;
  const bb = b as Extract<Tok, { attrs: unknown }>;
  if (a.name !== bb.name || a.attrs.length !== bb.attrs.length) return false;
  return a.attrs.every(([k, v], i) => bb.attrs[i][0] === k && (!FIXED_ATTRS.has(k) || bb.attrs[i][1] === v));
}

/**
 * 每一格的 token 結構都一樣時：變動的屬性換成 <animate>，回傳合併後的 SVG 片段；結構不一樣（或值裡有分號，不能放進 values）回傳 null
 */
function mergeFrames(frames: Tok[][], times: number[], s: AnimSettings): string | null {
  const f0 = frames[0];
  if (!frames.every((f) => f.length === f0.length && f.every((t, i) => sameShape(t, f0[i])))) return null;
  const out: string[] = [];
  for (let i = 0; i < f0.length; i++) {
    const t0 = f0[i];
    if (t0.kind === "text" || t0.kind === "close") {
      out.push(t0.raw);
      continue;
    }
    const anims: string[] = [];
    for (let j = 0; j < t0.attrs.length; j++) {
      const values = frames.map((f) => (f[i] as Extract<Tok, { attrs: unknown }>).attrs[j][1]);
      if (values.every((v) => v === values[0])) continue;
      if (values.some((v) => v.includes(";"))) return null;
      const name = t0.attrs[j][0];
      if (name === "transform") {
        // <animate> 改不了 transform（瀏覽器不播）：每一格都是同一種、只有一個變換時換成 <animateTransform>，
        // 否則這個元素改成逐格播放（SPEC §11.7）
        const a = transformAnimation(values, times, s);
        if (!a) return null;
        anims.push(a);
      } else anims.push(attrAnimation(name, values, times, s));
    }
    if (!anims.length) out.push(t0.raw);
    else if (t0.kind === "self") out.push(t0.raw.replace(/\s*\/\s*>$/, ">") + anims.join("") + `</${t0.name}>`);
    else out.push(t0.raw + anims.join(""));
  }
  return out.join("");
}

/** 一個屬性的動畫：數字的骨架每一格都一樣時線性補間，否則逐格切換 */
function attrAnimation(name: string, values: string[], times: number[], s: AnimSettings): string {
  const skel = values[0].replace(NUM_RE, "#");
  const linear = skel.includes("#") && values.every((v) => v.replace(NUM_RE, "#") === skel);
  const D = s.duration;
  const dur = `dur="${fmtNum(D, 3)}s"`;
  if (linear) {
    const keep = keepLinear(values);
    const kt = keep.length === values.length && evenlySpaced(times) ? "" : ` keyTimes="${keep.map((k) => fmtNum(times[k] / D, 6)).join(";")}"`;
    return `<animate attributeName="${name}" values="${keep.map((k) => values[k]).join(";")}"${kt} ${dur}${repeat(s)}/>`;
  }
  const keep = values.map((_, k) => k).filter((k) => k === 0 || values[k] !== values[k - 1]);
  return `<animate attributeName="${name}" values="${keep.map((k) => values[k]).join(";")}" keyTimes="${keep.map((k) => fmtNum(times[k] / D, 6)).join(";")}" calcMode="discrete" ${dur}${repeat(s)}/>`;
}

/** transform 的值只有一個變換（translate、rotate、scale、skewX、skewY）時：[型別, 裡面的數字（空白隔開）] */
const SINGLE_TRANSFORM = /^\s*(translate|rotate|scale|skewX|skewY)\s*\(([^()]*)\)\s*$/;

/**
 * transform 的動畫（SVG 片段的 at、rotate、scale；SPEC §11.7）：每一格都是同一種、只有一個變換時，
 * 照 attrAnimation 的規則（數字的個數一樣線性補間，否則逐格切換）輸出 <animateTransform>；不是的話回傳 null
 */
export function transformAnimation(values: string[], times: number[], s: AnimSettings): string | null {
  const parts = values.map((v) => SINGLE_TRANSFORM.exec(v));
  if (parts.some((m) => !m || m[1] !== parts[0]![1])) return null;
  const args = parts.map((m) => m![2].trim().replace(/[\s,]+/g, " "));
  return attrAnimation("transform", args, times, s).replace(`<animate attributeName="transform"`, `<animateTransform attributeName="transform" type="${parts[0]![1]}"`);
}

/** 線性補間時可以省略的格子：連續相同的值只留頭尾 */
function keepLinear(values: string[]): number[] {
  const last = values.length - 1;
  return values.map((_, k) => k).filter((k) => k === 0 || k === last || values[k] !== values[k - 1] || values[k] !== values[k + 1]);
}

function repeat(s: AnimSettings): string {
  return s.loop ? ` repeatCount="indefinite"` : ` fill="freeze"`;
}

/** 逐格播放保留下來的一段：顯示 frames[from]，從 times[from] 到 times[to]（from 是最後一格時只有一輪結束的那一瞬間） */
export interface FlipRun {
  from: number;
  to: number;
}

/**
 * 逐格播放：每一格一組，用 visibility 切換（約 maxFlipFrames 格；連續相同的格子合併，空的格子不輸出）。
 * frames 是每一格的 SVG 片段（已經是完整、平衡的標籤）。
 * 給了 state（每一格看得到哪些部分）時，看得到的部分有變化的那一格一定保留：
 * 每隔幾格取一格時，短暫出現的片段不會整段被丟掉（第 6 輪審查）
 */
function flipbook(frames: string[], times: number[], s: AnimSettings, opt: { maxFrames?: number; state?: string[] } = {}): { svg: string; runs: FlipRun[] } {
  const N = frames.length - 1;
  const step = Math.max(1, Math.ceil(N / (opt.maxFrames ?? ANIM_LIMITS.maxFlipFrames)));
  const pick = new Set<number>([N]);
  for (let k = 0; k < N; k += step) pick.add(k);
  const state = opt.state;
  if (state) for (let k = 1; k <= N; k++) if (state[k] !== state[k - 1]) pick.add(k);
  const picks = [...pick].sort((a, b) => a - b);
  // 連續相同的格子合併成一段
  const runs: { from: number; to: number; svg: string }[] = [];
  picks.forEach((k, j) => {
    const to = j + 1 < picks.length ? picks[j + 1] : N;
    const prev = runs[runs.length - 1];
    if (prev && prev.svg === frames[k] && k !== N) prev.to = to;
    else runs.push({ from: k, to, svg: frames[k] });
  });
  const kept = runs.map(({ from, to }) => ({ from, to }));
  if (runs.length === 1 || runs.every((r) => r.svg === runs[0].svg)) return { svg: runs[0].svg, runs: kept };
  const D = s.duration;
  const dur = `dur="${fmtNum(D, 3)}s"`;
  const kt = (k: number) => fmtNum(times[k] / D, 6);
  // 每一段的 id 和引用加上這一段的序號（suffixIds）：SVG 片段裡的 id 原本每一段都一樣，同一個 id 出現好幾次（外審 P3）
  const svg = runs
    .filter((r) => r.svg.trim())
    .map((r, i) => {
      const last = r.from === N;
      const values = r.from === 0 ? "visible;hidden" : last ? "hidden;visible" : "hidden;visible;hidden";
      const keys = r.from === 0 ? `0;${kt(r.to)}` : last ? "0;1" : `0;${kt(r.from)};${kt(r.to)}`;
      const base = r.from === 0 ? "visible" : "hidden";
      return `<g visibility="${base}"><animate attributeName="visibility" values="${values}" keyTimes="${keys}" calcMode="discrete" ${dur}${repeat(s)}/>${suffixIds(r.svg, i)}</g>`;
    })
    .join("");
  return { svg, runs: kept };
}

const rawOf = (toks: Tok[]) => toks.map((t) => t.raw).join("");

// ---------------------------------------------------------------------------
// 4. 整張動畫

interface FrameSet {
  settings: AnimSettings;
  view: FigureView;
  width: number;
  height: number;
  times: number[];
  svgs: string[];
  timings: (Timing | null)[];
  warnings: string[];
  /** 每一格看得到的部分（"el:序號" 圖形、"lb:序號" 標籤，和 chunks 的 key 一樣） */
  parts: Set<string>[];
  /** 每一格有沒有坐標軸 */
  axes: boolean[];
  /** 照「當作看得到」的規則算看得到的 SVG 片段（"el:序號"；dsl.ts 的 opaqueBodies） */
  opaque: Set<string>;
  /** 每一格畫出來的 SVG 片段的透明度與縮放（"el:序號"；dsl.ts 的 fragmentState）：兩格之間補間時判斷看不看得到用 */
  frag: Map<string, { opacity: number; scale: number }>[];
}

/** 每一格都用同一個範圍：spec 給了 view 就用，否則是每一格自動範圍的聯集 */
function fixedView(spec: FigureSpec, settings: AnimSettings, times: number[], ev: Evaluator): FigureView {
  let u = null as FigureView | null;
  for (const t of times) {
    const v = renderFigure(specAt(spec, t, settings, ev), { viewOnly: true, scope: animScope(settings, t) }).view;
    u = u ? { ...u, xMin: Math.min(u.xMin, v.xMin), xMax: Math.max(u.xMax, v.xMax), yMin: Math.min(u.yMin, v.yMin), yMax: Math.max(u.yMax, v.yMax) } : { ...v };
  }
  return u ?? { xMin: -5, xMax: 5, yMin: -5, yMax: 5 };
}

function frameTimes(duration: number, n: number): number[] {
  return Array.from({ length: n + 1 }, (_, k) => duration * keyFrac(k / n));
}

/** 一輪預設取樣幾格（不含最後一格）；固定範圍一律用這些格子算，動畫與四格並排的範圍才會一樣 */
function nominalFrames(s: AnimSettings): number {
  return snapFrames(Math.min(ANIM_LIMITS.maxFrames, Math.max(ANIM_LIMITS.minFrames, Math.round(s.duration * s.fps))), "nearest");
}

function renderFrames(spec: FigureSpec, opt: { budgetMs?: number; frames?: number } = {}): FrameSet {
  const warnings: string[] = [];
  const settings = animationSettings(spec, warnings);
  const ev = new Evaluator(warnings);
  const timings = (Array.isArray(spec.elements) ? spec.elements : []).map((el, i) => timingOf(el, i, warnings));
  timings.forEach((tm, i) => {
    const at = tm?.show?.[0];
    // 重複播放時，剛好在一輪結束時出現也看不到（那一瞬間就是下一輪的開始）
    if (at !== undefined && (at > settings.duration || (settings.loop && at >= settings.duration)))
      warnings.push(`elements[${i}].show 的出現時間（${at} 秒）不在一輪（${settings.duration} 秒）之內，整輪都看不到`);
  });
  const nominal = nominalFrames(settings);
  const view = fixedView(spec, settings, frameTimes(settings.duration, nominal), ev);
  let n = opt.frames ?? nominal;
  let times = frameTimes(settings.duration, n);
  const frameSpec = (t: number) => ({ ...specAt(spec, t, settings, ev), view: { ...view } });
  const seen = new Set(warnings);
  // 每一格看得到的部分（播放時看不看得到東西，等合併、逐格取捨之後再算：playbackVisible）
  const parts: Set<string>[] = [];
  const axes: boolean[] = [];
  const opaque = new Set<string>();
  const frag: Map<string, { opacity: number; scale: number }>[] = [];
  const render = (t: number) => {
    const r = renderFigure(frameSpec(t), { groupElements: true, scope: animScope(settings, t) });
    for (const w of r.warnings) if (!seen.has(w) && seen.size < 40) (seen.add(w), warnings.push(w));
    parts.push(new Set([...r.visibleBodies.map((i) => `el:${i}`), ...r.visibleLabels.map((i) => `lb:${i}`)]));
    for (const i of r.opaqueBodies ?? []) opaque.add(`el:${i}`);
    frag.push(new Map(Object.entries(r.fragmentState ?? {}).map(([i, v]) => [`el:${i}`, v])));
    axes.push(r.axesDrawn);
    return r;
  };
  const clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  const start = clock();
  const first = render(0);
  const cost = clock() - start;
  const budget = opt.budgetMs ?? ANIM_LIMITS.budgetMs;
  if (opt.frames == null && cost * (n + 1) > budget) {
    // 每一格都很花時間（例如會動的方程式、不等式區域）：少取幾格，瀏覽器在兩格之間補間
    n = snapFrames(Math.max(ANIM_LIMITS.minFrames, Math.floor(budget / Math.max(cost, 1e-3)) - 1), "down");
    times = frameTimes(settings.duration, n);
  }
  const svgs = [first.svg, ...times.slice(1).map((t) => render(t).svg)];
  return { settings, view, width: first.width, height: first.height, times, svgs, timings, warnings, parts, axes, opaque, frag };
}

/** 取樣每一格、合併成動畫（太大時少取幾格重來，最多兩次） */
function buildAnimation(spec: FigureSpec, opt: { budgetMs?: number; frames?: number } = {}): { fs: FrameSet; out: Combined } {
  let fs = renderFrames(spec, opt);
  let out = combine(fs);
  for (let k = 0; k < 2 && out.svg.length > ANIM_LIMITS.maxBytes && fs.times.length - 1 > ANIM_LIMITS.minFrames; k++) {
    fs = renderFrames(spec, { ...opt, frames: snapFrames(Math.max(ANIM_LIMITS.minFrames, Math.floor((fs.times.length - 1) / 2)), "down") });
    out = combine(fs);
  }
  return { fs, out };
}

/** 畫一張動畫 SVG（spec 要有 animation） */
export function renderAnimatedFigure(spec: FigureSpec, opt: { budgetMs?: number; frames?: number } = {}): AnimatedRender {
  const { fs, out } = buildAnimation(spec, opt);
  const warnings = [...fs.warnings];
  if (out.wholeFlipbook) warnings.push("這張動畫的底圖（坐標軸等）每一格的結構不一樣，整張改成逐格播放，可能不夠流暢");
  else if (out.flipbook.length)
    warnings.push(`elements[${out.flipbook.join("], elements[")}] 的形狀在動畫中會改變（例如曲線斷開、點數不同、有時畫不出來），改成逐格播放，可能不夠流暢`);
  return { svg: out.svg, width: fs.width, height: fs.height, warnings, view: fs.view, duration: fs.settings.duration, frames: fs.times.length - 1, flipbook: out.flipbook, wholeFlipbook: out.wholeFlipbook, drawn: playbackVisible({ ...fs, context: frameContexts(fs.svgs), raw: frameRaws(fs.svgs) }, out) };
}

/** playbackVisible 需要的每一格資訊（FrameSet 的一部分；測試可以直接給） */
export type PlaybackFrames = Pick<FrameSet, "times" | "settings" | "parts" | "axes" | "timings" | "width" | "height"> & Partial<Pick<FrameSet, "opaque" | "frag">> & {
  /** 第 k 格的某一組（el:序號、lb:序號）判斷看不看得到時要的 PaintContext（圖的漸層、包住圖形的線頭設定；第 16 輪） */
  context?: (key: string, k: number) => PaintContext;
  /** 第 k 格某一組的內容（逐格播放的部分，透明度比 1 低時判斷用；第 20 輪）；沒給時當作看得到 */
  raw?: (key: string, k: number) => string | undefined;
};

interface Combined {
  svg: string;
  flipbook: number[];
  wholeFlipbook: boolean;
  /** 逐格播放的部分（key 同 chunks）保留下來的格子 */
  runs: Map<string, FlipRun[]>;
  /** 整張逐格播放時保留下來的格子 */
  wholeRuns?: FlipRun[];
  /** 平滑補間的部分（key 同 chunks）的補間規則：算兩格之間某個時間實際畫出來的樣子（playbackVisible） */
  smooth?: Map<string, ChunkPlan>;
}

function combine(fs: FrameSet): Combined {
  const { settings: s, times } = fs;
  const frames = fs.svgs.map((svg) => chunks(tokenize(svg)));
  const keys = frames[0].map((c) => c.key).join(",");
  const groupOpen = (c: Chunk) => {
    const i = Number(c.key.slice(3));
    const [base, anim] = timingAnimation(fs.timings[i] ?? null, s);
    return `${c.open!.raw.replace(/>$/, `${base}>`)}${anim}`;
  };
  const flip: number[] = [];
  const parts: string[] = [];
  const runs = new Map<string, FlipRun[]>();
  const smooth = new Map<string, ChunkPlan>();
  let wholeRuns: FlipRun[] | undefined;
  let ok = frames.every((f) => f.map((c) => c.key).join(",") === keys);
  if (ok) {
    for (let j = 0; j < frames[0].length && ok; j++) {
      const c0 = frames[0][j];
      const toks = frames.map((f) => f[j].toks);
      const merged = mergeFrames(toks, times, s);
      if (!c0.open) {
        if (merged == null) ok = false;
        else parts.push(merged);
        continue;
      }
      let inner = merged;
      if (inner == null) {
        const i = Number(c0.key.slice(3));
        if (!flip.includes(i)) flip.push(i);
        // 逐格播放：看得到、看不到的轉換格一定保留（短暫出現的片段不會被取捨掉）
        const fb = flipbook(toks.map(rawOf), times, s, { state: fs.parts.map((p) => (p.has(c0.key) ? "1" : "0")) });
        inner = fb.svg;
        runs.set(c0.key, fb.runs);
      } else smooth.set(c0.key, planChunk(toks));
      // 沒畫出東西的一組（例如只有標籤的元素，圖形那一組是空的）不必加透明度動畫
      parts.push((inner.trim() ? groupOpen(c0) : c0.open.raw) + inner + "</g>");
    }
  }
  let svg: string;
  if (ok) svg = parts.join("");
  else {
    // 整張逐格：根節點用第一格的，每一格的內容（所有 id 和引用改成每格不同：clipPath、漸層）
    const bodies = fs.svgs.map((x, k) =>
      suffixIds(
        chunks(tokenize(x))
          .map((c) => (c.open ? groupOpen(c) + rawOf(c.toks) + "</g>" : rawOf(c.toks)))
          .join("")
          .replace(/^\s*<svg\b[^>]*>/, "")
          .replace(/<\/svg>\s*$/, ""),
        k,
      ),
    );
    const root = /^\s*<svg\b[^>]*>/.exec(fs.svgs[0])![0];
    const fb = flipbook(bodies, times, s, { state: fs.parts.map((p, k) => `${fs.axes[k] ? "axes," : ""}${[...p].sort().join(",")}`) });
    wholeRuns = fb.runs;
    svg = `${root}${fb.svg}</svg>`;
  }
  svg = svg.replace(/^(\s*<svg\b)/, `$1 data-wb-anim="${fmtNum(s.duration, 3)}"`);
  return { svg, flipbook: flip.sort((a, b) => a - b), wholeFlipbook: !ok, runs, wholeRuns, smooth: ok ? smooth : undefined };
}

/** 一個屬性在各格的值：每一格都一樣、線性補間（數字的骨架每一格都一樣）、或逐格切換（和 attrAnimation 的規則一樣） */
type AttrPlan =
  | { name: string; kind: "fixed"; value: string }
  | { name: string; kind: "linear"; parts: string[]; nums: number[][]; geom: boolean }
  | { name: string; kind: "discrete"; values: string[]; geom: boolean };

/**
 * 平滑補間的一部分的「補間規則」（合併各格時算一次，之後判斷看不看得到都重用；第 9 輪審查：
 * 原本每看一個時間點都重新掃描所有格子的路徑，淡入的函數動畫會卡住白板好幾秒）
 */
export interface ChunkPlan {
  toks: Array<{ raw: string } | { name: string; self: boolean; attrs: AttrPlan[] }>;
  /** 每一格原本的內容 */
  raw: string[];
  /** 會變的屬性 */
  varying: Array<{ tok: number; attr: number }>;
}

/** 只影響位置、大小（不影響填色、筆畫、透明度）的屬性 */
const GEOM_ATTRS = new Set(["d", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "points", "viewBox", "font-size", "text-anchor"]);

export function planChunk(frames: Tok[][]): ChunkPlan {
  const f0 = frames[0];
  const varying: ChunkPlan["varying"] = [];
  const toks = f0.map((t0, i) => {
    if (t0.kind === "text" || t0.kind === "close") return { raw: t0.raw };
    const attrs = t0.attrs.map(([name, v0], j): AttrPlan => {
      const values = frames.map((f) => (f[i] as Extract<Tok, { attrs: unknown }>).attrs[j][1]);
      if (values.every((v) => v === v0)) return { name, kind: "fixed", value: v0 };
      varying.push({ tok: i, attr: j });
      const geom = GEOM_ATTRS.has(name);
      const skel = v0.replace(NUM_RE, "#");
      if (skel.includes("#") && values.every((v) => v.replace(NUM_RE, "#") === skel))
        return { name, kind: "linear", parts: v0.split(NUM_RE), nums: values.map((v) => (v.match(NUM_RE) ?? []).map(Number)), geom };
      return { name, kind: "discrete", values, geom };
    });
    return { name: t0.name, self: t0.kind === "self", attrs };
  });
  return { toks, raw: frames.map(rawOf), varying };
}

/**
 * 平滑補間的一部分在時間 t（times[k] ≤ t ≤ times[k+1]）實際畫出來的 SVG（第 8 輪審查）：
 * 線性補間的屬性在兩格之間按比例算，逐格切換的用第 k 格的值
 */
export function chunkAt(plan: ChunkPlan, times: number[], k: number, t: number): string {
  const last = plan.raw.length - 1;
  const k1 = Math.min(k + 1, last);
  const u = times[k1] > times[k] ? Math.max(0, Math.min(1, (t - times[k]) / (times[k1] - times[k]))) : 0;
  return plan.toks
    .map((tok) => {
      if ("raw" in tok) return tok.raw;
      const attrs = tok.attrs.map((a) => {
        if (a.kind === "fixed") return ` ${a.name}="${a.value}"`;
        if (a.kind === "discrete") return ` ${a.name}="${a.values[k]}"`;
        const na = a.nums[k];
        const nb = a.nums[k1];
        let s = a.parts[0];
        for (let m = 0; m < na.length; m++) s += String(na[m] + (nb[m] - na[m]) * u) + a.parts[m + 1];
        return ` ${a.name}="${s}"`;
      });
      return `<${tok.name}${attrs.join("")}${tok.self ? "/" : ""}>`;
    })
    .join("");
}

/** 第 k 格到第 k+1 格之間：有沒有屬性會變、會變的是不是都只影響位置大小 */
function spanChange(plan: ChunkPlan, k: number): { changes: boolean; geomOnly: boolean } {
  let changes = false;
  let geomOnly = true;
  for (const { tok, attr } of plan.varying) {
    const a = (plan.toks[tok] as { attrs: AttrPlan[] }).attrs[attr];
    const same = a.kind === "linear" ? a.nums[k].every((x, m) => x === a.nums[k + 1][m]) : a.kind === "discrete" ? a.values[k] === a.values[k + 1] : true;
    if (same) continue;
    changes = true;
    if (a.kind === "fixed" || !a.geom) geomOnly = false;
  }
  return { changes, geomOnly };
}

/** 兩個範圍都在畫布同一邊的外面（線性補間的中間也一直在那一邊外面） */
function sameSideOutside(p: Box, q: Box, w: number, h: number): boolean {
  return (p.x1 < 0 && q.x1 < 0) || (p.x0 > w && q.x0 > w) || (p.y1 < 0 && q.y1 < 0) || (p.y0 > h && q.y0 > h);
}

/**
 * 播放時看不看得到東西（第 5、6 輪審查起）：依最後輸出的動畫算，不是依取樣的格子。
 * - 時間都照輸出的時間表（第 20 輪）：格子的時間、show 的切換點、flash 的關鍵格和輸出的 keyTimes 是同一份
 * - 每一部分（元素的圖形、標籤）：平滑補間的部分照補間取樣（看得到的格子本身在顯示的時候才直接算，第 18 輪）；
 *   逐格播放的部分只看保留下來的格子（被取捨掉的格子不算），每一段內容不變
 * - 每一個時間點都乘上那時候輸出的透明度：沒顯示（show 之外）是 0，flash 會變淡（第 20 輪）；
 *   顯示的時間是 [出現, 消失)，結束的那一刻不算（第 19 輪）
 * - 一輪之內：重複播放是 [0, D)（最後一瞬間就是下一輪的開始）；播完停住時最後一格一直留在畫面上
 * 坐標軸每一格都照畫布判斷（第 20 輪），任一格看得到就算
 */
/** 兩格之間的補間要看幾個時間點（只在兩格看得到的情況不同時才看） */
const SPAN_SAMPLES = 12;
/** 結束的那一刻已經隱藏時，最後一點往前取這一段長度的多少（第 19 輪審查） */
const END_GAP = 1e-3;

/** 每一格、每一組的 PaintContext（每一格的漸層只解析一次） */
function frameContexts(svgs: string[]): (key: string, k: number) => PaintContext {
  const cache = new Map<string, PaintContext>();
  return (key, k) => {
    const id = `${k}|${key.startsWith("el:") ? "el" : "lb"}`;
    let c = cache.get(id);
    if (!c) cache.set(id, (c = figurePaintContext(svgs[k] ?? "", key)));
    return c;
  };
}

/** 每一格、每一組的內容（逐格播放的部分，透明度比 1 低時判斷用；每一格只切一次；第 20 輪） */
function frameRaws(svgs: string[]): (key: string, k: number) => string | undefined {
  const cache: Array<Map<string, string>> = [];
  return (key, k) => {
    let m = cache[k];
    if (!m) {
      m = new Map();
      for (const c of chunks(tokenize(svgs[k] ?? ""))) if (c.open) m.set(c.key, rawOf(c.toks));
      cache[k] = m;
    }
    return m.get(key);
  };
}

/** 一組輸出的 show、flash 在時間上的樣子（判斷看不看得到用；和輸出的 <animate> 用同一份關鍵格：showKeys、flashKeys） */
interface TimingCurve {
  /** 時間 t（秒）乘上去的透明度：沒顯示是 0；顯示時照 flash（線性補間）。播完停住時停在最後 */
  at(t: number): number;
  /** [lo, hi) 裡透明度大於 0 的小段（照切換點、關鍵格切開；每一小段裡是不是顯示一樣、透明度是一直線） */
  positive(lo: number, hi: number): Array<[number, number]>;
  /** [lo, hi) 裡透明度最高的時間（分段線性：在 lo、切換點、關鍵格，或接近 hi） */
  peak(lo: number, hi: number): number;
}

/**
 * 一組輸出的 show、flash 在時間 t（秒）的值：有沒有顯示、flash 的透明度（照 showKeys、flashKeys；播完停住時停在最後）。
 * 第 20 輪審查：判斷看不看得到時原本只看 show 的範圍、用原本的秒數，沒算閃爍降低的透明度，也和輸出的 keyTimes 差一點點。
 * 判斷看不看得到（timingCurve）用這一份；沒有 show、flash 回傳 null
 */
function timingAt(tm: Timing | null, s: AnimSettings): { shownAt(t: number): boolean; flashAt(t: number): number; marks: number[] } | null {
  const show = showKeys(tm, s);
  const flash = flashKeys(tm, s);
  if (!show && !flash) return null;
  const D = s.duration;
  const st = show ? show.fracs.map((f) => f * D) : [];
  const ft = flash ? flash.fracs.map((f) => f * D) : [];
  const fv = flash ? flash.values : [];
  /** 逐格切換：第 i 個切換點的狀態從那一刻開始 */
  const shownAt = (t: number): boolean => {
    if (!show) return true;
    let v = show.shown[0];
    for (let i = 1; i < st.length && st[i] <= t; i++) v = show.shown[i];
    return v;
  };
  const flashAt = (t: number): number => {
    if (!flash) return 1;
    if (t <= ft[0]) return fv[0];
    if (t >= ft[ft.length - 1]) return fv[fv.length - 1];
    let i = 1;
    while (ft[i] <= t) i++;
    const [t0, t1] = [ft[i - 1], ft[i]];
    return t1 > t0 ? fv[i - 1] + ((fv[i] - fv[i - 1]) * (t - t0)) / (t1 - t0) : fv[i];
  };
  return { shownAt, flashAt, marks: [...st, ...ft] };
}

function timingCurve(tm: Timing | null, s: AnimSettings): TimingCurve {
  const fns = timingAt(tm, s);
  if (!fns) return { at: () => 1, positive: (lo, hi) => (hi > lo ? [[lo, hi]] : []), peak: (lo) => lo };
  const { shownAt, flashAt, marks } = fns;
  const at = (t: number) => (shownAt(t) ? flashAt(t) : 0);
  const cuts = (lo: number, hi: number) => [lo, ...[...new Set(marks.filter((t) => t > lo && t < hi))].sort((a, b) => a - b), hi];
  const near = (lo: number, hi: number) => hi - (hi - lo) * END_GAP;
  return {
    at,
    positive(lo, hi) {
      const c = cuts(lo, hi);
      const out: Array<[number, number]> = [];
      for (let i = 1; i < c.length; i++) if (c[i] > c[i - 1] && (at(c[i - 1]) > 0 || at(near(c[i - 1], c[i])) > 0)) out.push([c[i - 1], c[i]]);
      return out;
    },
    peak(lo, hi) {
      // 每一小段的開頭和結尾之前（第 21 輪審查：原本只看切換點本身和整段的結尾；show 在中途結束時，
      // 結束那一刻已經是 0，緊接在前面的最高點會漏掉）
      const c = cuts(lo, hi);
      const cand = c.slice(0, -1).flatMap((p, i) => [p, near(p, c[i + 1])]);
      return cand.reduce((best, t) => (at(t) > at(best) ? t : best), lo);
    },
  };
}

export function playbackVisible(fs: PlaybackFrames, out: Pick<Combined, "runs" | "wholeRuns" | "smooth">): boolean {
  const { times, settings: s } = fs;
  const N = times.length - 1;
  if (fs.axes.some(Boolean)) return true;
  const vp = { width: fs.width, height: fs.height };
  // 取樣的格子裡看得到的部分，加上所有平滑補間的部分（每一格都在畫布外、兩格之間卻穿過畫布的也要看）
  const keys = new Set([...fs.parts.flatMap((p) => [...p]), ...(out.smooth?.keys() ?? [])]);
  for (const key of keys) {
    const vis = fs.parts.map((p) => p.has(key));
    const kept = out.wholeRuns ?? out.runs.get(key);
    const plan = kept ? undefined : out.smooth?.get(key);
    // show、flash：照輸出的透明度（顯示的時間、結束的那一刻已經隱藏，都在透明度裡；第 18～20 輪）
    const op = timingCurve(fs.timings[Number(key.slice(3))] ?? null, s);
    // 漸層在動畫裡不會變（只有位置、大小、線寬、透明度會變）：兩格之間用前一格的
    const ctx = (k: number) => fs.context?.(key, k);
    /** 內容乘上時間 t 輸出的透明度，看不看得到 */
    const seenAt = (content: string, t: number, k: number) => {
      const o = op.at(t);
      // 照「當作看得到」的規則算看得到的 SVG 片段（第八輪複查：出現的時間比一格還短時在兩格之間取樣，原本拿內容重新判斷）。
      // 兩格之間透明度、縮放都是線性補間：兩端各有一個大於 0 時，中間就大於 0（第二次外審 P3：一端透明度是 0、
      // 另一端縮放是 0，兩格都看不到，中間卻看得到）
      if (fs.opaque?.has(key)) {
        const a = fs.frag?.[k]?.get(key);
        const b = fs.frag?.[k + 1]?.get(key);
        if (a && b) return o > 0 && (a.opacity > 0 || b.opacity > 0) && (a.scale > 0 || b.scale > 0);
        if (vis[k] || vis[k + 1]) return o > 0;
      }
      return o > 0 && svgPaints(o >= 1 ? content : `<g opacity="${o}">${content}</g>`, vp, ctx(k));
    };
    /**
     * 第 k 格的內容在時間 t 看不看得到：全不透明都看不到，更淡也一定看不到；透明度是 1 時就是那一格。
     * 比 1 低時（淡入淡出、閃爍）照那個透明度實際判斷一次（第 20 輪審查：極淡的圖在閃爍最淡時一個像素也沒有）
     */
    const frameSeen = (k: number, t: number) => {
      if (!vis[k]) return false;
      const o = op.at(t);
      if (!(o > 0)) return false;
      if (o >= 1) return true;
      // 照「當作看得到」的規則算看得到的 SVG 片段：透明度大於 0 就看得到（外審 P2：原本拿內容重新判斷，只有 <tspan> 的片段
      // 在 show、flash 的時候被判成看不到，整張圖畫圖失敗）
      if (fs.opaque?.has(key)) return true;
      const raw = plan ? plan.raw[k] : fs.raw?.(key, k);
      return raw === undefined || seenAt(raw, t, k);
    };
    if (kept) {
      // 逐格播放：保留下來的每一段內容不變，透明度越高越容易看得到：看那一段透明度最高的時候
      for (const r of kept) if (r.from < N && times[r.to] > times[r.from] && frameSeen(r.from, op.peak(times[r.from], times[r.to]))) return true;
    } else {
      const infos: PaintInfo[] = [];
      const info = (k: number) => (infos[k] ??= paintInfo(plan!.raw[k], vp, ctx(k)));
      for (let k = 0; k < N; k++) {
        // 這一段 [第 k 格, 第 k+1 格) 裡透明度大於 0 的小段；結尾那一刻屬於下一段（重複播放時一輪的終點就是下一輪的開頭）
        const pieces = op.positive(times[k], times[k + 1]);
        if (!pieces.length) continue;
        // 這一格本身照那一刻的透明度看得到：那時候就看得到。
        // 第 18 輪審查：原本兩格都看得到就把中間整段算看得到（看不看得到是照像素算的，兩格看得到不代表中間一直看得到）
        if (frameSeen(k, times[k])) return true;
        if (!plan) {
          if (vis[k] || vis[k + 1]) return true;
          continue;
        }
        if (!vis[k] && !vis[k + 1]) {
          // 兩格都看不到，而且中間不可能變得看得到時不用看（第 9 輪審查：淡入前一直透明的格子不必逐一取樣）；
          // 全不透明都看不到時，透明度怎麼變都看不到，所以這裡不用管 show、flash：
          // - 兩格之間沒有屬性會變
          // - 只有位置、大小會變（填色、筆畫、透明度一樣）：
          //   填色、筆畫本身就看不到（例如透明）時一直看不到。要看「填色、筆畫本身」，不是「有沒有畫出東西」：
          //   兩格都是空的形狀（0×76 → 76×0 的矩形）時，中間會補間成看得到的大小（第 10 輪審查）
          const c = spanChange(plan, k);
          if (!c.changes) continue;
          // - 兩格的所有圖形（不管看不看得到）都在畫布同一邊的外面：填色、透明度怎麼變，中間也一直在外面（第 10 輪審查：
          //   點很多、透明度一直在變、一直在畫布外的曲線，原本每一段都要取樣）
          const [pa, qa] = [info(k).allBox, info(k + 1).allBox];
          if (pa && qa && sameSideOutside(pa, qa, vp.width, vp.height)) continue;
          if (c.geomOnly && !info(k).paintable) continue;
        }
        // 照實際的補間取樣（例如圓在兩格之間離開畫布、之後才出現；或很快地穿過畫布；第 8 輪審查）：
        // 透明度大於 0 的每一小段平均取幾個時間點，最後一點取在結尾之前一點點（結尾那一刻可能已經隱藏，第 19 輪審查），
        // 每一點都乘上那時候的透明度
        for (const [p, q] of pieces)
          for (let j = 0; j <= SPAN_SAMPLES; j++) {
            const t = j < SPAN_SAMPLES ? p + ((q - p) * j) / SPAN_SAMPLES : q - (q - p) * END_GAP;
            if (seenAt(chunkAt(plan, times, k, t), t, k)) return true;
          }
      }
    }
    // 播完停住：最後一格一直留在畫面上（逐格播放一定保留最後一格；透明度照最後的）
    if (!s.loop && frameSeen(N, s.duration)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 5. 靜態的幾格（給 AI 檢查、PDF）

export interface StripResult {
  svg: string;
  width: number;
  height: number;
  times: number[];
  warnings: string[];
}

/**
 * 動畫 SVG 幾個時間點並排的靜態 SVG（每格上面標「t = … s」）。預設 t = 0、D/4、D/2、3D/4。
 * 每一格照檔案裡的 SMIL 取樣（svgAt）：播放的就是這一份（第 21、22 輪審查）。不是動畫（沒有 data-wb-anim）時回傳 null。
 * 每一格是獨立的 SVG 文件（那個時間取樣出來的整份，只拿掉根節點的 data-wb-*），用 <image> 放進來，和 <img> 顯示的一樣：
 * 樣式表、id、命名空間只在那一格裡（第 25 輪審查：原本每一格直接嵌進同一份 SVG，原圖的 <style> 會套到別格和外框）；
 * 根節點用那個時間的值（第 25 輪：原本接回取樣前的根節點）；viewBox、preserveAspectRatio、overflow 照存檔的、裁切在那一格裡
 * （第 23、24 輪）
 */
export function animationStrip(svg: string, opt: { times?: number[]; note?: string; frameWidth?: number; seconds?: number } = {}): StripResult | null {
  // 一輪的秒數：呼叫的地方已經知道時（例如拿掉 metadata 之前先算好）照它
  const D = opt.seconds ?? figureAnimationSeconds(svg);
  const top = rootTag(svg);
  if (!D || !top || !isSvgRoot(top)) return null;
  // 和 <img> 顯示的大小一樣（in、cm 等單位；只有寬或高時照 viewBox 的比例：第 26 輪審查）
  const size = (name: string) => attrValue(top.attrs, name);
  const { width: W, height: H } = svgIntrinsicSize({ width: size("width"), height: size("height"), viewBox: size("viewBox") }, { width: 480, height: 360 });
  const times = (opt.times ?? [0, D / 4, D / 2, (3 * D) / 4]).map((t) => Math.min(D, Math.max(0, t)));
  // 每一格是靜態的：根節點拿掉我們自己的標記（data-wb-anim：一輪的秒數，留著看起來像動畫；舊版的 data-wb-frames）
  const plain = svg.slice(0, top.start) + startTag(top.name, top.attrs.filter(([k]) => !k.startsWith("data-wb-")), top.self) + svg.slice(top.end);
  const frames = times.map((t) => svgAt(plain, t));
  const fw = Math.min(W, opt.frameWidth ?? 360);
  const fh = (H * fw) / W;
  const pad = 10;
  const gap = 12;
  const labelH = 22;
  const noteH = opt.note ? 26 : 0;
  const total = pad * 2 + frames.length * fw + (frames.length - 1) * gap;
  const height = pad + labelH + fh + noteH + pad;
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${fmtNum(total)}" height="${fmtNum(height)}" viewBox="0 0 ${fmtNum(total)} ${fmtNum(height)}" font-family="${esc(FIGURE_FONT)}">`,
    `<rect x="0" y="0" width="${fmtNum(total)}" height="${fmtNum(height)}" fill="#ffffff"/>`,
  ];
  frames.forEach((f, k) => {
    const x = pad + k * (fw + gap);
    out.push(`<text x="${fmtNum(x + fw / 2)}" y="${pad + 15}" font-size="13" text-anchor="middle" fill="#4b5563">t = ${fmtNum(times[k])} s</text>`);
    out.push(`<image x="${fmtNum(x)}" y="${pad + labelH}" width="${fmtNum(fw)}" height="${fmtNum(fh)}" href="data:image/svg+xml;base64,${textToBase64(f)}"/>`);
    out.push(`<rect x="${fmtNum(x)}" y="${pad + labelH}" width="${fmtNum(fw)}" height="${fmtNum(fh)}" fill="none" stroke="#d1d5db" stroke-width="1"/>`);
  });
  if (opt.note) out.push(`<text x="${fmtNum(total / 2)}" y="${fmtNum(pad + labelH + fh + 19)}" font-size="13" text-anchor="middle" fill="#6b7280">${esc(opt.note)}</text>`);
  out.push("</svg>");
  return { svg: out.join("\n"), width: total, height, times, warnings: [] };
}

/** 從 spec 畫動畫、再並排取樣（測試、沒有存檔時用） */
export function frameStrip(spec: FigureSpec, opt: { times?: number[]; note?: string; frameWidth?: number; frames?: number } = {}): StripResult {
  const a = renderAnimatedFigure(spec, opt.frames ? { frames: opt.frames } : {});
  return { ...animationStrip(a.svg, opt)!, warnings: a.warnings };
}

/** PDF 上的說明 */
export function animationNote(seconds: number): string {
  return `動畫（${fmtNum(seconds)} 秒）：請在 App 或 Obsidian 觀看`;
}

/**
 * 給「轉成圖片」用的靜態版本（AI 看圖、PDF）：動畫圖檔換成四格並排（照存下來的檔案取樣），其他圖檔只拿掉 metadata。
 * 動畫在 <img> 裡會自己播，轉成點陣圖時抓到哪一格說不準，所以一律用四格
 */
export function stillFigureSvg(svg: string, opt: { note?: boolean } = {}): string {
  // 先照原檔算秒數（只有 metadata 記動畫設定時，拿掉 metadata 就看不出來：第 28 輪審查），再拿掉 metadata 取樣
  const D = figureAnimationSeconds(svg);
  const plain = stripFigureMeta(svg);
  if (D) {
    try {
      const strip = animationStrip(plain, { seconds: D, note: opt.note ? animationNote(D) : undefined });
      if (strip) return strip.svg;
    } catch {
      /* 讀不懂：用原圖 */
    }
  }
  return plain;
}

/**
 * 一格的 SVG 裡所有的 id 和引用（url(#…)、href="#…"）加上這一格的序號（plot-clip → plot-clip-2）：
 * 幾格放在同一張 SVG 裡（四格預覽、整張逐格播放）時 id 不會重複，引用也不會指到別格的定義（第 2 輪審查：漸層套到別格）
 */
export function suffixIds(svg: string, k: number): string {
  // 逐個標籤改，只改屬性：文字、註解照原樣（第二次外審 P2：原本對整段字串比對，SVG 片段的文字裡有 id=" 時一路比對到
  // 下一個標籤的引號，把那個標籤寫壞，整張圖讀不出來）
  const toks = tokenize(svg);
  const ids = new Set<string>();
  for (const t of toks) if (t.kind === "open" || t.kind === "self") for (const [n, v] of t.attrs) if (n === "id") ids.add(v);
  if (!ids.size) return svg;
  const to = (id: string) => (ids.has(id) ? `${id}-${k}` : undefined);
  return toks
    .map((t) => {
      if (t.kind !== "open" && t.kind !== "self") return t.raw;
      let changed = false;
      const attrs = t.attrs.map(([n, v]): [string, string] => {
        let w: string;
        if (n === "id") w = to(v) ?? v;
        else {
          const ref = (n === "href" || n === "xlink:href") && v.startsWith("#") ? to(v.slice(1)) : undefined;
          w = renameUrlRefs(ref ? `#${ref}` : v, to);
        }
        if (w !== v) changed = true;
        return [n, w];
      });
      return changed ? startTag(t.name, attrs, t.kind === "self") : t.raw;
    })
    .join("");
}

function fmtNum(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return "0";
  const f = 10 ** digits;
  return String(Math.round(n * f) / f);
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
