// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * style 屬性的 CSS 宣告（svgAt 判斷顯示、外框效果；匯出時拿掉 max-width）。純函式。
 * 括號、引號裡的分號不算分隔；有註解、跳脫字元、括號或引號不成對、沒有冒號的宣告時拆不開（回傳 null，用的地方不猜）
 */

/** 拆成一個一個宣告（原樣的文字，不含分號）；拆不開時 null */
export function splitStyle(style: string): string[] | null {
  if (style.includes("/*") || style.includes("\\")) return null;
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < style.length; i++) {
    const c = style[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth++;
    else if (c === ")" && --depth < 0) return null;
    else if (c === ";" && depth === 0) (parts.push(style.slice(start, i)), (start = i + 1));
  }
  if (quote || depth) return null;
  parts.push(style.slice(start));
  const out = parts.filter((p) => p.trim());
  return out.every((p) => p.includes(":")) ? out : null;
}

/** 一個宣告的名稱（小寫） */
const declName = (decl: string) => decl.slice(0, decl.indexOf(":")).trim().toLowerCase();

/** 一個宣告的值、是不是 !important */
function declValue(decl: string): { value: string; important: boolean } {
  const raw = decl.slice(decl.indexOf(":") + 1).trim();
  const important = /!\s*important$/i.test(raw);
  return { value: important ? raw.replace(/!\s*important$/i, "").trim() : raw, important };
}

/**
 * 每個屬性生效的宣告（名稱轉小寫）：後面的蓋前面的，!important 優先；空的宣告（clip-path: ）不算（CSS 會略過，
 * 第 26 輪審查：原本當成覆寫，蓋掉屬性和前面有效的宣告）。拆不開時 null
 */
export function styleDeclEntries(style: string): Map<string, { value: string; important: boolean }> | null {
  const parts = splitStyle(style);
  if (!parts) return null;
  const out = new Map<string, { value: string; important: boolean }>();
  for (const p of parts) {
    const name = declName(p);
    const { value, important } = declValue(p);
    if (!name || !value) continue;
    if (!out.get(name)?.important || important) out.set(name, { value, important });
  }
  return out;
}

const FONT_STYLE = new Set(["italic", "oblique"]);
const FONT_WEIGHT = new Set(["bold", "bolder", "lighter"]);
const FONT_STRETCH = new Set(["ultra-condensed", "extra-condensed", "condensed", "semi-condensed", "semi-expanded", "expanded", "extra-expanded", "ultra-expanded"]);
const FONT_SIZE = /^(?:(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?(?:px|em|ex|ch|rem|lh|vw|vh|vmin|vmax|cm|mm|q|in|pt|pc|%)|0|xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|larger|smaller)$/i;

/**
 * font 簡寫拆成完整的屬性：[style || variant || weight || stretch]? size[/line-height]? family；沒寫的是 normal
 * （簡寫會把它們設回初始值）。系統字型（caption……）、拆不開的（字級是 calc() 這類）回傳 null
 */
function fontLonghands(value: string): Record<string, string> | null {
  const words = value.trim().split(/\s+/);
  const out: Record<string, string> = { "font-style": "normal", "font-variant": "normal", "font-weight": "normal", "font-stretch": "normal" };
  let i = 0;
  const set = (name: string, v: string) => (out[name] === "normal" ? ((out[name] = v), true) : false);
  for (; i < words.length - 1 && i < 4; i++) {
    const w = words[i].toLowerCase();
    if (w === "normal") continue;
    const weight = FONT_WEIGHT.has(w) || (/^\d+(\.\d+)?$/.test(w) && Number(w) >= 1 && Number(w) <= 1000);
    const ok = FONT_STYLE.has(w) ? set("font-style", w) : w === "small-caps" ? set("font-variant", w) : weight ? set("font-weight", w) : FONT_STRETCH.has(w) && set("font-stretch", w);
    if (!ok) break;
  }
  const m = /^([^\s/]+)\s*(?:\/\s*[^\s/]+)?\s+(\S[\s\S]*)$/.exec(words.slice(i).join(" "));
  if (!m || !FONT_SIZE.test(m[1])) return null;
  return { ...out, "font-size": m[1], "font-family": m[2] };
}

/**
 * 簡寫裡某個完整屬性的值：font 拆開（fontLonghands），marker 就是三個 marker-* 的值；其他的（all……）、
 * 拆不開時 null（不知道）
 */
export function shorthandValue(shorthand: string, value: string, longhand: string): string | null {
  if (shorthand === "marker") return value;
  return shorthand === "font" ? (fontLonghands(value)?.[longhand] ?? null) : null;
}

/**
 * 這幾個名稱（一個屬性和設定它的簡寫）裡生效的那一個宣告：一起照順序比，!important 優先，一樣時後面的蓋前面的
 * （font: 10px serif; font-size: 16px 生效的是 font-size，第 34 輪審查）。沒有時 undefined，拆不開時 null
 */
export function winningDecl(style: string, names: string[]): { name: string; value: string; important: boolean } | null | undefined {
  const parts = splitStyle(style);
  if (!parts) return null;
  const keys = new Set(names.map((n) => n.toLowerCase()));
  let win: { name: string; value: string; important: boolean } | undefined;
  for (const p of parts) {
    const name = declName(p);
    const { value, important } = declValue(p);
    if (keys.has(name) && value && (!win?.important || important)) win = { name, value, important };
  }
  return win;
}

/** 每個屬性生效的值（名稱轉小寫；見 styleDeclEntries）。拆不開時 null */
export function styleDecls(style: string): Map<string, string> | null {
  const entries = styleDeclEntries(style);
  return entries && new Map([...entries].map(([k, v]) => [k, v.value]));
}

/**
 * 把某個屬性設成 value：拿掉原本的宣告，接在最後（以「; 」接起來）；拆不開、值裡有分號或驚嘆號時 null（不能安全地寫進去）。
 * 第 29 輪審查：動畫的值要蓋過 style 屬性（SMIL 的動畫比一般的樣式優先），原本寫成屬性被 style 蓋掉
 */
export function withStyleProp(style: string, name: string, value: string): string | null {
  const parts = splitStyle(style);
  if (!parts || /[;!]/.test(value)) return null;
  const key = name.toLowerCase();
  return [...parts.filter((p) => declName(p) !== key).map((p) => p.trim()), `${name}: ${value}`].join("; ");
}

/**
 * 拿掉某些屬性的宣告，其他照原樣（以「; 」接起來）；拆不開時 null。
 * 第 28 輪審查：匯出時原本因為有 max-width 就把整個 style 拿掉，fill 等其他樣式也不見了
 */
export function withoutStyleProps(style: string, names: string[]): string | null {
  const parts = splitStyle(style);
  if (!parts) return null;
  const drop = new Set(names.map((n) => n.toLowerCase()));
  return parts
    .filter((p) => !drop.has(declName(p)))
    .map((p) => p.trim())
    .join("; ");
}
