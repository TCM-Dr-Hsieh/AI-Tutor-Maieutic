// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * SVG 片段（SPEC §11.7；2026-12-04 定案）：繪圖 DSL 的 {type:"svg", content, at?, rotate?, scale?, opacity?}，
 * DSL 畫不出來的效果（發光、陰影、花紋、遮罩、複雜的圖示）用一段 SVG 原始碼補上。只給 AI 用。
 *
 * 片段會直接放進整張圖的 SVG：寫錯時整張圖都讀不出來，所以先照 XML 的規則嚴格檢查；
 * 只能用白名單裡的元素，連結、url() 只能指片段自己裡面的 id（不會載入外面的東西、不會執行程式）。
 * 不合格時回錯誤（寫明哪裡不行），不偷偷刪掉：AI 才知道要改。純函式、不依賴 DOM。
 */
import type { FigureSpec } from "./dsl";
import { imageFunction, startTag, xmlDecode, xmlEncode } from "./svgTokens";

export const FRAGMENT_LIMITS = {
  /** content 最多幾個字（字元數） */
  maxChars: 50000,
  /** 一張圖最多幾個片段 */
  maxFragments: 10,
};

/** 可以用的元素（濾鏡的 fe… 另外列；不含 feImage） */
const ALLOWED = new Set([
  "g",
  "defs",
  "title",
  "desc",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "textPath",
  "linearGradient",
  "radialGradient",
  "stop",
  "pattern",
  "mask",
  "clipPath",
  "marker",
  "filter",
  "use",
  ...[
    "Blend",
    "ColorMatrix",
    "ComponentTransfer",
    "Composite",
    "ConvolveMatrix",
    "DiffuseLighting",
    "DisplacementMap",
    "DistantLight",
    "DropShadow",
    "Flood",
    "FuncA",
    "FuncB",
    "FuncG",
    "FuncR",
    "GaussianBlur",
    "Merge",
    "MergeNode",
    "Morphology",
    "Offset",
    "PointLight",
    "SpecularLighting",
    "SpotLight",
    "Tile",
    "Turbulence",
  ].map((n) => `fe${n}`),
]);
const ANIMATIONS = new Set(["animate", "set", "animateTransform", "animateMotion", "animateColor", "discard", "mpath"]);
/**
 * 判斷看不看得到的程式（visible.ts）不認得的寫法：用到時當作看得到。
 * 第一輪複查 P2：它不讀 style 屬性、不算 <tspan> 裡的字，只用這兩種寫法畫的片段原本被當成「沒畫出東西」
 */
const OPAQUE_TAGS = new Set(["use", "textPath", "pattern", "tspan"]);
const OPAQUE_ATTRS = /^(?:filter|mask|clip-path|marker-start|marker-mid|marker-end)$/i;
/** 有前綴、但可以用的屬性 */
const PREFIXED_OK = new Set(["xlink:href", "xml:space", "xml:lang"]);
const ID_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const NAME_RE = /^[A-Za-z_:][A-Za-z0-9_.:-]*$/;
/** url(…)：括號裡可以有空白、引號；url 不分大小寫 */
const URL_RE = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
/** XML 允許的字元（換行、tab 以外的控制字元、代理字元、FFFE、FFFF 都不行） */
const BAD_CHAR = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export type FragmentResult = { ok: true; svg: string; opaque: boolean } | { ok: false; errors: string[] };

type Node = { kind: "text"; raw: string } | { kind: "open" | "self" | "close"; name: string; attrs: [string, string][] };

/** XML 的字元參照、實體：只能是五個預先定義的實體或合法的數字字元參照；不合法的回傳說明 */
function checkRefs(raw: string): string | null {
  for (const m of raw.matchAll(/&([^;&]*);?/g)) {
    const [whole, body] = m;
    if (!whole.endsWith(";")) return `「&」要寫成 &amp;（${whole.slice(0, 12)}）`;
    if (/^(lt|gt|amp|quot|apos)$/.test(body)) continue;
    const num = /^#(?:x([0-9a-fA-F]+)|([0-9]+))$/.exec(body);
    if (!num) return `不認得的實體 ${whole}（只能用 &lt; &gt; &amp; &quot; &apos; 或數字字元參照）`;
    const cp = num[1] != null ? parseInt(num[1], 16) : parseInt(num[2], 10);
    const okChar = cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
    if (!okChar) return `不合法的字元參照 ${whole}`;
  }
  return null;
}

/** 開始標籤（從指定的位置開始比對）：名稱、屬性（值要有引號、不能有 <）、是不是自己結束 */
const OPEN_RE = /<([^\s/>]+)((?:\s+[^\s=/>"']+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;

/** 照 XML 的規則拆開；不合法時回傳說明 */
function parse(src: string): { nodes: Node[] } | { error: string } {
  const nodes: Node[] = [];
  const stack: string[] = [];
  let i = 0;
  while (i < src.length) {
    if (src[i] !== "<") {
      const j = src.indexOf("<", i);
      const raw = src.slice(i, j < 0 ? src.length : j);
      if (raw.includes("]]>")) return { error: "文字裡不能有「]]>」" };
      const bad = checkRefs(raw);
      if (bad) return { error: bad };
      nodes.push({ kind: "text", raw });
      i = j < 0 ? src.length : j;
      continue;
    }
    if (src.startsWith("<!--", i)) {
      const end = src.indexOf("-->", i + 4);
      const body = end < 0 ? null : src.slice(i + 4, end);
      if (body == null || body.includes("--") || body.endsWith("-")) return { error: "註解的寫法不對（要是 <!-- … -->，裡面不能有 --）" };
      i = end + 3; // 註解拿掉
      continue;
    }
    if (src.startsWith("<![CDATA[", i)) return { error: "不支援 CDATA" };
    if (src.startsWith("<!", i)) return { error: "不能有 <!DOCTYPE> 這類宣告" };
    if (src.startsWith("<?", i)) return { error: "不能有 <?…?>" };
    const close = /^<\/([^\s>]+)\s*>/.exec(src.slice(i, i + 300));
    if (close) {
      const name = close[1];
      if (stack.pop() !== name) return { error: `標籤沒有成對：</${name}>` };
      nodes.push({ kind: "close", name, attrs: [] });
      i += close[0].length;
      continue;
    }
    OPEN_RE.lastIndex = i;
    const open = OPEN_RE.exec(src);
    if (!open || !NAME_RE.test(open[1])) return { error: `標籤的寫法不對：${src.slice(i, i + 40)}${src.length > i + 40 ? "…" : ""}（屬性的值要有引號、不能有 <）` };
    const name = open[1];
    const attrs: [string, string][] = [];
    for (const a of open[2].matchAll(/([^\s=/>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const [k, v] = [a[1], a[2] ?? a[3]];
      if (!NAME_RE.test(k)) return { error: `<${name}> 的屬性名稱不對：${k}` };
      if (attrs.some(([x]) => x === k)) return { error: `<${name}> 有重複的屬性 ${k}` };
      const bad = checkRefs(v);
      if (bad) return { error: `<${name}> 的 ${k}：${bad}` };
      attrs.push([k, v]);
    }
    const self = open[3] === "/";
    nodes.push({ kind: self ? "self" : "open", name, attrs });
    if (!self) stack.push(name);
    i += open[0].length;
  }
  if (stack.length) return { error: `標籤沒有成對：<${stack[stack.length - 1]}> 沒有結束` };
  return { nodes };
}

/**
 * 檢查一段片段，id 加上前綴（引用跟著改）。prefix 例如 "svg3_"（3 是 elements 的序號）。
 * opaque：用到判斷看不看得到的程式不認得的寫法（濾鏡、遮罩、裁切、標記、花紋、<use>、<textPath>），當作看得到
 */
export function checkFragment(content: unknown, prefix: string): FragmentResult {
  if (typeof content !== "string" || !content.trim()) return { ok: false, errors: ["content 要是非空的字串（<svg> 裡面的內容）"] };
  if (content.length > FRAGMENT_LIMITS.maxChars) return { ok: false, errors: [`content 太長（${content.length.toLocaleString("en-US")} 字，最多 50,000 字）`] };
  if (BAD_CHAR.test(content)) return { ok: false, errors: ["content 裡有 XML 不允許的控制字元"] };
  const parsed = parse(content);
  if ("error" in parsed) return { ok: false, errors: [parsed.error] };
  const errors: string[] = [];
  const add = (e: string) => void (errors.includes(e) || errors.push(e));
  const ids = new Set<string>();
  const refs: string[] = [];
  let opaque = false;
  for (const n of parsed.nodes) {
    if (n.kind === "text" || n.kind === "close") continue;
    const tag = n.name;
    if (tag.includes(":")) add(`元素名稱不能有前綴：<${tag}>`);
    else if (tag === "svg") add("不要包 <svg>…</svg>，只放裡面的內容（片段用自己的像素座標）");
    else if (ANIMATIONS.has(tag)) add(`片段裡不能有動畫（<${tag}>）：要動請把 at、rotate、scale、opacity 寫成 t 的式子`);
    else if (!ALLOWED.has(tag)) add(`不能用 <${tag}>（可以用：形狀、文字、g、defs、漸層、pattern、mask、clipPath、marker、filter 與 fe…（不含 feImage）、use）`);
    if (OPAQUE_TAGS.has(tag)) opaque = true;
    for (const [k, raw] of n.attrs) {
      const v = xmlDecode(raw);
      if (/^on/i.test(k)) add(`<${tag}> 不能有事件屬性 ${k}`);
      else if (k === "xmlns" || k.startsWith("xmlns:")) add(`<${tag}> 不要寫 ${k}`);
      else if (k.includes(":") && !PREFIXED_OK.has(k)) add(`<${tag}> 不能用有前綴的屬性 ${k}（只有 xlink:href、xml:space、xml:lang 可以）`);
      if (k === "id") {
        if (!ID_RE.test(v)) add(`id「${v}」只能用英文字母、數字、_ . -（開頭是字母或 _）`);
        else if (ids.has(v)) add(`id「${v}」重複`);
        else ids.add(v);
        continue;
      }
      if (k === "href" || k === "xlink:href") {
        const m = /^#([A-Za-z_][A-Za-z0-9_.-]*)$/.exec(v);
        if (!m) add(`<${tag}> 的 ${k} 只能是 #id（片段裡的 id）：${v.slice(0, 60)}`);
        else refs.push(m[1]);
        continue;
      }
      if (v.includes("\\")) add(`<${tag}> 的 ${k} 不能有反斜線`);
      const fn = imageFunction(v);
      if (fn) add(`<${tag}> 的 ${k} 不能用 ${fn}(`);
      for (const u of v.matchAll(URL_RE)) {
        const m = /^#([A-Za-z_][A-Za-z0-9_.-]*)$/.exec(u[2].trim());
        if (!m) add(`<${tag}> 的 ${k} 只能用 url(#id)（片段裡的 id）：${u[0].slice(0, 60)}`);
        else refs.push(m[1]);
      }
      // 沒有成對的 url(（例如 url(http://x）：一樣不行
      if (/url\s*\(/i.test(v.replace(URL_RE, ""))) add(`<${tag}> 的 ${k} 只能用 url(#id)（片段裡的 id）`);
      if (OPAQUE_ATTRS.test(k) || k === "style") opaque = true;
    }
  }
  for (const r of refs) if (!ids.has(r)) add(`找不到 id「${r}」（連結、url() 只能指這個片段裡的 id）`);
  if (errors.length) return { ok: false, errors };

  // id 加上前綴，引用跟著改（解開字元參照再改，寫回時再跳脫：url(&#35;a) 也是 url(#a)）
  const rename = (value: string, k: string): string => {
    if (k === "id") return prefix + value;
    if (k === "href" || k === "xlink:href") return `#${prefix}${value.slice(1)}`;
    // url() 一律寫成沒有引號的 url(#id)（id 只有英數字與 _ . -，不用引號）：引號留著時，單引號屬性裡的 url("#g")
    // 寫出來是 url(&quot;…&quot;)，逐格播放加序號（suffixIds）對不到，漸層、濾鏡消失（第八輪複查 P2）
    return value.replace(URL_RE, (_whole, _q: string, inner: string) => `url(#${prefix}${inner.trim().slice(1)})`);
  };
  const out = parsed.nodes.map((n) => {
    // 文字裡的 > 一律寫成 &gt;：註解拿掉後前後的文字接起來（標籤]]<!-- … -->>）不會變成 XML 禁止的 ]]>（外審 P2）
    if (n.kind === "text") return n.raw.replace(/>/g, "&gt;");
    if (n.kind === "close") return `</${n.name}>`;
    const attrs = n.attrs.map(([k, raw]): [string, string] => (ids.size ? [k, xmlEncode(rename(xmlDecode(raw), k))] : [k, raw]));
    return startTag(n.name, attrs, n.kind === "self");
  });
  return { ok: true, svg: out.join(""), opaque };
}

/**
 * 片段元素的 at、rotate、scale、opacity、style 規則（不含 content）。
 * - draw_figure 畫之前（mode "spec"）：expressions 是動畫時，rotate、scale、opacity 可以是 t 的式子；寫成數字的 scale 要是正數
 * - 畫每一格的時候（mode "frame"）：式子已經在 specAt 算好了，要是數字；scale 可以是 0 或負數（當成 0，什麼都不畫；
 *   第一輪複查 P3：從 0 放大出現的 scale:"t" 原本在 t = 0 那一格整個不畫，元素改成逐格播放）
 */
export function fragmentRuleErrors(el: Record<string, unknown>, opt: { mode: "spec"; expressions: boolean } | { mode: "frame" }): string[] {
  const errors: string[] = [];
  if (el.at == null && (el.rotate != null || el.scale != null)) errors.push("沒有 at 時不能用 rotate、scale（整張畫布的像素座標；要旋轉、縮放請給 at）");
  const loose = (v: unknown) => opt.mode === "spec" && opt.expressions && typeof v === "string";
  if (el.rotate != null && !loose(el.rotate) && !(typeof el.rotate === "number" && Number.isFinite(el.rotate))) errors.push("rotate 要是數字（度，逆時針；動畫時可以寫成 t 的式子）");
  // 畫每一格時負的當成 0（第二輪複查：有 show 時還沒出現的格子 scale:"t-1" 是負數，原本整個元素改成逐格播放）
  const minScale = (v: number) => opt.mode === "frame" || v > 0;
  if (el.scale != null && !loose(el.scale) && !(typeof el.scale === "number" && minScale(el.scale) && Number.isFinite(el.scale)))
    errors.push(opt.mode === "frame" ? "scale 要是數字" : "scale 要是正數（動畫時可以寫成 t 的式子）");
  // 外審 P3：靜態的 opacity 寫成字串（"0"）原本通過檢查、畫成不透明
  if (el.opacity != null && !loose(el.opacity) && !(typeof el.opacity === "number" && Number.isFinite(el.opacity)))
    errors.push("opacity 要是 0～1 的數字（動畫時可以寫成 t 的式子）");
  // 第一輪複查 P3：其他元素的透明度寫在 style.opacity，AI 照習慣寫在這裡時原本沒有作用、也沒有提示
  if (el.style != null) errors.push("SVG 片段沒有 style：透明度寫在 opacity（例如 opacity: 0.5，動畫時可以寫成 t 的式子）");
  return errors;
}

/** spec 裡所有片段的問題（draw_figure 畫之前檢查：不畫、不算次數）；每一項前面寫是第幾個元素 */
export function fragmentSpecErrors(spec: FigureSpec): string[] {
  const out: string[] = [];
  const els = Array.isArray(spec?.elements) ? (spec.elements as unknown[]) : [];
  // 和 isAnimatedSpec 一樣（陣列不算；第一輪複查：原本陣列算動畫，式子通過這裡，畫的時候卻當成靜態圖不畫）
  const animated = !!spec.animation && typeof spec.animation === "object" && !Array.isArray(spec.animation);
  let count = 0;
  els.forEach((el, i) => {
    if (!el || typeof el !== "object" || (el as { type?: unknown }).type !== "svg") return;
    count++;
    const e = el as Record<string, unknown>;
    const f = checkFragment(e.content, `svg${i}_`);
    for (const x of [...fragmentRuleErrors(e, { mode: "spec", expressions: animated }), ...(f.ok ? [] : f.errors)]) out.push(`elements[${i}]（svg）：${x}`);
  });
  if (count > FRAGMENT_LIMITS.maxFragments) out.unshift(`一張圖最多 10 個 SVG 片段（這張有 ${count} 個）`);
  return out;
}
