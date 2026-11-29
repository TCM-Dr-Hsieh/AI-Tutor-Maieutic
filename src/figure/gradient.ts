// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * SVG 漸層的定義（判斷看不看得到時實際畫一次用，第 16 輪審查）：
 * App 裡跨在畫布邊上的圖形要照輸出的漸層透明度畫（原本一律畫成實色，只有透明的一端伸進畫布時也算看得到）。
 * 只管透明度：顏色對「有沒有像素」沒有影響
 */
import { parseCssColor } from "./cssColor";
import { IDENTITY, parseTransform, type Matrix } from "./geometry";

interface GradientNode {
  kind: "linear" | "radial";
  attrs: Record<string, string>;
  /** 自己的色標（沒有時照 href 繼承） */
  stops: GradientStop[] | null;
}

export interface GradientStop {
  /** 0～1，不會比前一個小 */
  offset: number;
  /** stop-color 的透明度 × stop-opacity */
  alpha: number;
}

/** 片段裡的漸層定義（id → 定義） */
export type GradientMap = Map<string, GradientNode>;

/** 照規格整理好的漸層 */
export interface Gradient {
  kind: "linear" | "radial";
  /** objectBoundingBox：座標是圖形範圍的比例；userSpaceOnUse：圖形自己的座標 */
  units: "objectBoundingBox" | "userSpaceOnUse";
  transform: Matrix;
  /** 線性：x1 y1 x2 y2；放射：cx cy r fx fy fr */
  coords: number[];
  stops: GradientStop[];
  /** 瀏覽器的 canvas 能照樣畫（spreadMethod 是 pad、座標都是數字） */
  drawable: boolean;
}

function attrsOf(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

/** 0～1 的比例：數字或百分比；寫錯回傳 null */
function fraction(v: string): number | null {
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(%?)\s*$/i.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] ? n / 100 : n;
}

/** 找出文字裡所有的 <linearGradient>、<radialGradient>（和裡面的 <stop>） */
export function parseGradients(text: string): GradientMap {
  const map: GradientMap = new Map();
  if (!/Gradient/.test(text)) return map;
  const re = /<(linearGradient|radialGradient)\b((?:\s+[\w:-]+\s*=\s*"[^"]*")*)\s*(\/?)>([\s\S]*?)(?:<\/\1>|(?=<(?:linear|radial)Gradient\b)|$)/g;
  for (const m of text.matchAll(re)) {
    const attrs = attrsOf(m[2] ?? "");
    if (!attrs.id) continue;
    const body = m[3] ? "" : (m[4] ?? "");
    const stops: GradientStop[] = [];
    let last = 0;
    for (const s of body.matchAll(/<stop\b((?:\s+[\w:-]+\s*=\s*"[^"]*")*)\s*\/?>/g)) {
      const a = attrsOf(s[1] ?? "");
      const off = Math.max(last, Math.min(1, Math.max(0, fraction(a.offset ?? "0") ?? 0)));
      last = off;
      // 不認得的顏色：瀏覽器用預設的黑色（不透明）；currentColor 不知道 color 是什麼，當作不透明（寧可畫）
      const color = a["stop-color"] !== undefined ? (parseCssColor(a["stop-color"])?.alpha ?? 1) : 1;
      const op = a["stop-opacity"] !== undefined ? Math.min(1, Math.max(0, fraction(a["stop-opacity"]) ?? 1)) : 1;
      stops.push({ offset: off, alpha: color * op });
    }
    map.set(attrs.id, { kind: m[1] === "linearGradient" ? "linear" : "radial", attrs, stops: stops.length ? stops : null });
  }
  return map;
}

/** url(#id) 的 id；不是這種寫法回傳 null */
export function gradientId(paint: string): string | null {
  return /^\s*url\(\s*["']?#([^"')\s]+)["']?\s*\)/i.exec(paint)?.[1] ?? null;
}

/**
 * 照規格整理漸層（href 繼承沒寫的屬性和色標）；找不到回傳 null。
 * 座標有百分比又是 userSpaceOnUse（相對畫布）、spreadMethod 不是 pad 時 drawable 是 false
 */
export function resolveGradient(map: GradientMap, id: string): Gradient | null {
  const chain: GradientNode[] = [];
  for (let cur = map.get(id), k = 0; cur && k < 8 && !chain.includes(cur); k++) {
    chain.push(cur);
    const href = cur.attrs.href ?? cur.attrs["xlink:href"];
    cur = href?.startsWith("#") ? map.get(href.slice(1)) : undefined;
  }
  if (!chain.length) return null;
  const top = chain[0];
  /** 自己沒寫時照 href 找（座標只從同一種漸層繼承） */
  const get = (k: string, sameKind = false) => chain.find((g) => g.attrs[k] !== undefined && (!sameKind || g.kind === top.kind))?.attrs[k];
  const stops = chain.find((g) => g.stops)?.stops ?? [];
  const units = get("gradientUnits") === "userSpaceOnUse" ? "userSpaceOnUse" : "objectBoundingBox";
  const t = get("gradientTransform");
  const transform = t === undefined ? IDENTITY : parseTransform(t);
  let drawable = (get("spreadMethod") ?? "pad") === "pad" && transform !== null;
  const coord = (k: string, fallback: number): number => {
    const v = get(k, true);
    if (v === undefined) return fallback;
    const n = fraction(v);
    if (n === null || (units === "userSpaceOnUse" && v.includes("%"))) {
      drawable = false;
      return fallback;
    }
    return n;
  };
  let coords: number[];
  if (top.kind === "linear") coords = [coord("x1", 0), coord("y1", 0), coord("x2", 1), coord("y2", 0)];
  else {
    const [cx, cy, r] = [coord("cx", 0.5), coord("cy", 0.5), coord("r", 0.5)];
    coords = [cx, cy, r, coord("fx", cx), coord("fy", cy), coord("fr", 0)];
    if (!(r >= 0) || !(coords[5] >= 0)) drawable = false;
  }
  return { kind: top.kind, units, transform: transform ?? IDENTITY, coords, stops, drawable };
}

/** 色標裡最不透明的（沒有色標是 0：瀏覽器當作 none） */
export function maxStopAlpha(g: Gradient): number {
  return g.stops.reduce((m, s) => Math.max(m, s.alpha), 0);
}

/**
 * 整片是同一個透明度的漸層（照 SVG 規格），或 canvas 不能照樣畫的漸層：回傳要用的透明度；能照樣畫時回傳 null。
 * - 沒有色標：none（0）；只有一個色標：整片是那個顏色
 * - 線性漸層的兩端是同一點、放射漸層的半徑是 0：整片是最後一個色標
 * - 不能照樣畫（spreadMethod 不是 pad、座標算不出來、gradientTransform 不能反轉、焦點圓不比外圓小）：用最不透明的色標（寧可畫）
 */
export function solidAlpha(g: Gradient): number | null {
  if (!g.stops.length) return 0;
  if (g.stops.length === 1) return g.stops[0].alpha;
  const last = g.stops[g.stops.length - 1].alpha;
  const c = g.coords;
  if (g.kind === "linear" && c[0] === c[2] && c[1] === c[3]) return last;
  if (g.kind === "radial" && c[2] === 0) return last;
  const t = g.transform;
  if (!g.drawable || t[0] * t[3] - t[1] * t[2] === 0 || (g.kind === "radial" && c[5] >= c[2])) return maxStopAlpha(g);
  return null;
}
