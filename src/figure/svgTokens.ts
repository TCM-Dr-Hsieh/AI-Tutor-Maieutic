// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * SVG 字串拆成標籤（動畫合併 animate.ts、照時間取樣 svgAt.ts、找根節點用）。純函式、不依賴 DOM。
 * 標籤要是平衡的。屬性可以用雙引號或單引號、等號旁可以有空白、引號裡可以有 >
 * （第 26 輪：原本只認得雙引號、緊貼的等號，手寫 SVG 的屬性在取樣後整個不見）。
 * <!DOCTYPE> 的內部宣告（[ ] 裡）整段算文字，裡面的引號、註解、<? ?> 都跳過
 * （第 27 輪：原本在第一個 > 就結束，實體值裡的標籤被當成真的標籤改寫）
 */

export type Tok = { kind: "text"; raw: string } | { kind: "open" | "close" | "self"; raw: string; name: string; attrs: [string, string][] };

/** 一個標籤（引號裡的 > 不算結尾） */
const TAG_RE = /<\/?[A-Za-z](?:[^>"']|"[^"]*"|'[^']*')*>/y;
const ATTR_RE = /([^\s=/>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/**
 * 拆成標籤與文字（註解、CDATA、<?xml?>、<!DOCTYPE> 算文字）；屬性值保留原樣（跳脫字元不轉換）。
 * 單引號的值裡可以有 "：重組標籤時（startTag）換成 &quot;
 */
export function tokenize(svg: string): Tok[] {
  const out: Tok[] = [];
  for (let i = 0; i < svg.length; ) {
    const t = nextToken(svg, i);
    out.push(t.tok);
    i = t.end;
  }
  return out;
}

/** 從 i 開始的一個標記和它結束的位置 */
function nextToken(s: string, i: number): { tok: Tok; end: number } {
  const text = (end: number) => ({ tok: { kind: "text" as const, raw: s.slice(i, end) }, end });
  if (s[i] !== "<") {
    const j = s.indexOf("<", i);
    return text(j < 0 ? s.length : j);
  }
  if (s.startsWith("<!--", i)) return text(endAfter(s, "-->", i + 4));
  if (s.startsWith("<![CDATA[", i)) return text(endAfter(s, "]]>", i + 9));
  if (s.startsWith("<?", i)) return text(endAfter(s, "?>", i + 2));
  if (s.startsWith("<!", i)) return text(declEnd(s, i + 2));
  TAG_RE.lastIndex = i;
  const m = TAG_RE.exec(s);
  if (!m) return text(i + 1); // 單獨一個 <（不合法，但不能讓拆標籤出錯）
  const raw = m[0];
  const end = i + raw.length;
  if (raw[1] === "/") return { tok: { kind: "close", raw, name: raw.slice(2, -1).trim(), attrs: [] }, end };
  const name = /^<([^\s/>]+)/.exec(raw)![1];
  const attrs: [string, string][] = [];
  for (const a of raw.slice(name.length + 1).matchAll(ATTR_RE)) attrs.push([a[1], a[2] ?? a[3]]);
  return { tok: { kind: /\/\s*>$/.test(raw) ? "self" : "open", raw, name, attrs }, end };
}

/** mark 結束之後的位置（找不到時到字串結尾） */
function endAfter(s: string, mark: string, from: number): number {
  const j = s.indexOf(mark, from);
  return j < 0 ? s.length : j + mark.length;
}

/** <!DOCTYPE …> 這類宣告結尾的 > 之後：引號裡的、[ ] 裡（內部宣告）的 > 不算，內部宣告裡的註解、<? ?> 整段跳過 */
function declEnd(s: string, from: number): number {
  let quote = "";
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (depth && s.startsWith("<!--", i)) i = endAfter(s, "-->", i + 4) - 1;
    else if (depth && s.startsWith("<?", i)) i = endAfter(s, "?>", i + 2) - 1;
    else if (c === "[") depth++;
    else if (c === "]") depth = Math.max(0, depth - 1);
    else if (c === ">" && !depth) return i + 1;
  }
  return s.length;
}

/**
 * 根節點的開始標籤：第一個元素（跳過 <?xml?>、<!DOCTYPE>、註解、空白），和它在字串裡的位置 [start, end)。
 * 判斷是不是動畫、四格、讀圖檔大小、匯出時改寬高都用這一份（第 27 輪審查：原本各自用 /<svg\b[^>]*>/，
 * 前面有 <?xml?> 時找不到、屬性值裡有 > 時切斷、註解裡的 <svg> 被當成根節點）
 */
export function rootTag(svg: string): { name: string; attrs: [string, string][]; self: boolean; start: number; end: number } | null {
  for (let i = 0; i < svg.length; ) {
    const { tok, end } = nextToken(svg, i);
    if (tok.kind === "open" || tok.kind === "self") return { name: tok.name, attrs: tok.attrs, self: tok.kind === "self", start: i, end };
    if (tok.kind === "close") return null;
    i = end;
  }
  return null;
}

export const SVG_NS = "http://www.w3.org/2000/svg";
export const XLINK_NS = "http://www.w3.org/1999/xlink";
/** xml: 前綴固定的命名空間（不用宣告） */
export const XML_NS = "http://www.w3.org/XML/1998/namespace";

/**
 * 網址片段（#後面的部分）→ 要找的 id：解開 %XX（瀏覽器找 id 之前也會先解開：#item%2D01 是 item-01）；解不開時照原樣。
 * 第 30 輪審查：原本照原樣找，href="#item%2D01" 找不到目標
 */
export function fragmentId(fragment: string): string {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

/** 網址照 URL 的規則整理：拿掉前後的空白、控制字元，和中間的 tab、換行（瀏覽器解析網址之前也是這樣） */
export function trimUrl(url: string): string {
  return url.replace(/^[\0- ]+|[\0- ]+$/g, "").replace(/[\t\n\r]/g, "");
}

/**
 * 連結（href）指到同一份文件的 #片段時要找的 id；不是時 undefined。先照 URL 的規則整理（trimUrl），片段再解開 %XX。
 * 第 31 輪審查：href=" #tile " 瀏覽器當成 #tile，原本找不到目標（四格停在原本的樣子，白板只改了 id、引用沒改）
 */
export function localRefId(url: string): string | undefined {
  const s = trimUrl(url);
  return s.startsWith("#") ? fragmentId(s.slice(1)) : undefined;
}

/** 名稱的前綴、本名：v:svg → ["v", "svg"]，svg → ["", "svg"] */
export function splitQName(name: string): [string, string] {
  const i = name.indexOf(":");
  return i < 0 ? ["", name] : [name.slice(0, i), name.slice(i + 1)];
}

/**
 * 根節點是不是 SVG 的 <svg>：照命名空間的宣告（<v:svg xmlns:v="…/2000/svg"> 也算）；沒有宣告時照名稱（沒有前綴的 svg）。
 * 第 28 輪審查：原本只認得名稱是 svg 的，<v:svg> 讀不到大小、也不算動畫
 */
export function isSvgRoot(root: { name: string; attrs: [string, string][] } | null): boolean {
  if (!root) return false;
  const [prefix, local] = splitQName(root.name);
  if (local !== "svg") return false;
  const decl = root.attrs.find(([k]) => k === (prefix ? `xmlns:${prefix}` : "xmlns"))?.[1];
  return decl !== undefined ? xmlDecode(decl) === SVG_NS : !prefix;
}

/** 開始標籤上某個屬性的值（解開 XML 字元參照） */
export function attrValue(attrs: [string, string][], name: string): string | undefined {
  const v = attrs.find(([k]) => k === name)?.[1];
  return v === undefined ? undefined : xmlDecode(v);
}

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/**
 * 屬性值（原樣的文字）→ 實際的值：換行、tab 變成空白（XML 的規定），解開 &#59;、&#x3b;、&amp; 等字元參照；
 * 不認得的實體（DOCTYPE 裡自己定義的）照原樣。第 28 輪審查：原本照原樣的文字取樣，values="0&#59;60" 切成「0&#59」和「60」
 */
export function xmlDecode(raw: string): string {
  const s = raw.replace(/[\t\n\r]/g, " ");
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][\w.-]*);/g, (all, e: string) => {
    if (e[0] !== "#") return XML_ENTITIES[e] ?? all;
    const code = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

/** 實際的值 → 屬性值的文字（&、<、" 換成字元參照） */
export function xmlEncode(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
}

/** 開始標籤：<name a="v" …> 或 <name … />（值是原樣的文字，裡面的 " 換成 &quot;） */
export function startTag(name: string, attrs: [string, string][], self = false): string {
  return `<${name}${attrs.map(([a, v]) => ` ${a}="${v.replace(/"/g, "&quot;")}"`).join("")}${self ? "/>" : ">"}`;
}

/**
 * url(#id) 引用：括號裡可以有空白、引號（url( #a )、url('#a')），url 不分大小寫（CSS 的規定）。
 * 找引用（svgAt.ts）和改名（animate.ts 的 suffixIds）共用，兩邊認得的寫法才一樣
 * （第 25 輪審查：改名原本只認得 url(#a)，引用留著、id 改了，漸層失效；第 26 輪：URL(#a) 原本找不到，被引用的定義被刪掉）
 */
const URL_REF = String.raw`url\(\s*(['"]?)#([^)'"\s]+)\1\s*\)`;

/** 值裡所有 url(#id) 引用的 id */
export function urlRefIds(value: string): string[] {
  return [...value.matchAll(new RegExp(URL_REF, "gi"))].map((m) => m[2]);
}

/** 整個值就是一個 url(#id) 時的 id */
export function soleUrlRefId(value: string): string | undefined {
  return new RegExp(`^${URL_REF}$`, "i").exec(value.trim())?.[2];
}

/** 把字串裡的 url(#id) 換成新的 id（rename 回傳 undefined 時不動；空白、引號照原樣） */
export function renameUrlRefs(text: string, rename: (id: string) => string | undefined): string {
  return text.replace(new RegExp(URL_REF, "gi"), (all: string, _q: string, id: string) => {
    const to = rename(id);
    return to === undefined ? all : all.replace(`#${id}`, `#${to}`);
  });
}

/**
 * 值裡有沒有指到本機以外的 url()（不是 #id 開頭的：網址、data URL……）。白板播放器的安全過濾用
 * （第 27 輪：原本的 /url\(\s*['"]?(?!#)/ 會往回退，url('#a')、url( #a ) 也被當成外部連結拿掉）
 */
export function hasNonLocalUrl(value: string): boolean {
  for (const m of value.matchAll(/url\(\s*(['"]?)/gi)) if (value[m.index + m[0].length] !== "#") return true;
  return false;
}

/**
 * 拿掉完整的 url(#id) 之後還有 url(：沒有右括號（url(#a）、id 裡有空白這類，改名對不到、瀏覽器照樣讀得到的寫法。
 * 白板播放器的安全過濾用（SPEC §11.7 第五輪複查：內嵌在頁面裡時會用到 App 頁面上同名的漸層）
 */
export function hasLooseUrl(value: string): boolean {
  return /url\(/i.test(value.replace(new RegExp(URL_REF, "gi"), ""));
}

/**
 * 值裡不用 url() 也能載入外面圖片的 CSS 函式（image-set("網址" 1x)、image()、cross-fade()、element()、src()，
 * 前面有 -webkit-、-moz- 這類前綴的也算：不看前面是什麼字）：有的話回傳函式名稱。SVG 片段的檢查與白板播放器的安全過濾共用
 * （SPEC §11.7 第六輪複查：白板播放器原本沒擋，內嵌的動畫會向外連網；片段原本沒擋到 -webkit-cross-fade(）。
 * CSS 的函式名稱和 ( 之間不能有空白，所以只認緊接著的 (
 */
export function imageFunction(value: string): string | undefined {
  return /(image-set|image|cross-fade|element|src)\(/i.exec(value)?.[1];
}

/** 屬性值裡的數字（補間時逐個換算；數字以外的部分是「骨架」） */
export const NUM_RE = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;
