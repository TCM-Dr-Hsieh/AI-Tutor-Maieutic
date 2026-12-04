// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 動畫 SVG 在時間 t 的靜態樣子（四格並排、AI 看圖、PDF 用；docs/review/mixed-shapes.md §31～§37）。
 *
 * 照檔案裡的 SMIL 算出那時候的值（smil.ts），寫到生效的地方（屬性或 style：writeAnimated）、拿掉所有動畫元素（每一格一定是靜態的）；
 * 再拿掉那時候畫不出來的分支（逐格播放沒顯示的那幾段、還沒出現或已經消失的元素），畫出來的樣子不變。
 * 屬性值照 XML 解開字元參照再判斷（&#59; 是分號、&#35;a 是 #a）；元素照命名空間認（<v:animate xmlns:v="…/2000/svg"> 也是動畫）。
 * 純函式、不依賴 DOM。
 */
import { shorthandValue, styleDecls, winningDecl, withStyleProp } from "./cssStyle";
import { smilAt, smilBegin, toMicros, transformAt, transformListValid } from "./smil";
import { valueType } from "./smilValue";
import { fragmentId, localRefId, soleUrlRefId, splitQName, startTag, SVG_NS, tokenize, urlRefIds, XLINK_NS, XML_NS, xmlDecode, xmlEncode } from "./svgTokens";

/** 解析成樹的元素 */
interface XNode {
  name: string;
  /** 屬性（原樣的文字，沒有解開字元參照；讀的時候用 attrOf） */
  attrs: [string, string][];
  /** 子節點：元素，或原樣的文字（文字、註解、CDATA） */
  kids: XKid[];
  /** 原本是 <x/> */
  self: boolean;
  parent: XNode | null;
  /** 這裡有效的命名空間宣告（前綴 → 網址；沒有前綴是 ""） */
  scope: Map<string, string>;
  /** SVG 的元素時是本名（rect、animate……），其他命名空間的是 null */
  svg: string | null;
}
type XKid = XNode | string;

const isEl = (k: XKid): k is XNode => typeof k !== "string";
/** 前綴的命名空間（xml: 固定；沒有宣告時 undefined） */
const prefixNs = (n: XNode, prefix: string) => (prefix === "xml" ? XML_NS : n.scope.get(prefix));

/** 沒有前綴的屬性在 attrs 裡的位置（有前綴的屬性動畫只有 xlink:href 有作用，改的是沒有前綴的 href：animatedName） */
const attrIndex = (n: XNode, name: string) => n.attrs.findIndex(([k]) => k === name);

/** 沒有前綴的屬性的實際值（解開字元參照） */
function attrOf(n: XNode, name: string): string | undefined {
  const i = attrIndex(n, name);
  return i < 0 ? undefined : xmlDecode(n.attrs[i][1]);
}

/**
 * 生效的連結：沒有前綴的 href 優先（空的也是），再來是前綴指到 xlink 命名空間的（xlink:href、xl:href……；SVG 2 的規定）。
 * 解開字元參照（第 28 輪審查：href="&#35;tile" 原本不算引用，被引用的元素被刪掉）
 */
function linkOf(n: XNode): string | undefined {
  const plain = attrOf(n, "href");
  if (plain !== undefined) return plain;
  for (const [k, v] of n.attrs) {
    const [p, l] = splitQName(k);
    if (p && l === "href" && prefixNs(n, p) === XLINK_NS) return xmlDecode(v);
  }
  return undefined;
}

/** 連結指到的元素（同一份文件的 #片段：localRefId） */
function byRef(ids: Map<string, XNode>, url: string): XNode | undefined {
  const id = localRefId(url);
  return id === undefined ? undefined : ids.get(id);
}

/**
 * 動畫 SVG 在時間 t（秒）的靜態 SVG。
 * 第 22 輪審查：四格並排原本從 spec 重新畫一次動畫再取樣，重新畫時又依檔案大小減格、讀檔頭記的格數沒有上限，
 * 重複播放時取餘數讓時間偏到切換點之前。現在直接照存下來的檔案取樣：播放的就是這一份。
 * 第 23 輪審查：逐格播放的每一段都留著（只是 visibility 是 hidden）時，四格每一格都帶著整輪的內容（比動畫本身還大）。
 * 現在拿掉畫不出來的分支（pruneHidden）。opt.prune = false 時不拿掉（測試比對「拿掉前後畫出來的一樣」用）
 */
export function svgAt(svg: string, t: number, opt: { prune?: boolean } = {}): string {
  const top = parseTree(svg);
  const roots = top.filter(isEl);
  applyAnimations(roots, t);
  if (opt.prune !== false) pruneHidden(roots);
  return top.map(serialize).join("");
}

function parseTree(svg: string): XKid[] {
  const top: XKid[] = [];
  const stack: XNode[] = [];
  for (const tk of tokenize(svg)) {
    const parent = stack[stack.length - 1] ?? null;
    const into = parent ? parent.kids : top;
    if (tk.kind === "text") into.push(tk.raw);
    else if (tk.kind === "close") stack.pop();
    else {
      // 命名空間：有宣告時複製一份上一層的再加上（沒有宣告時和上一層共用）
      let scope = parent?.scope ?? new Map<string, string>();
      const decls = tk.attrs.filter(([k]) => k === "xmlns" || k.startsWith("xmlns:"));
      if (decls.length) {
        scope = new Map(scope);
        for (const [k, v] of decls) scope.set(k === "xmlns" ? "" : k.slice(6), xmlDecode(v));
      }
      const [prefix, local] = splitQName(tk.name);
      const ns = scope.get(prefix);
      // 沒有宣告命名空間、也沒有前綴的（手寫的片段）照名稱算 SVG
      const svgLocal = ns === SVG_NS || (ns === undefined && !prefix) ? local : null;
      const n: XNode = { name: tk.name, attrs: [...tk.attrs], kids: [], self: tk.kind === "self", parent, scope, svg: svgLocal };
      into.push(n);
      if (tk.kind === "open") stack.push(n);
    }
  }
  return top;
}

function serialize(k: XKid): string {
  if (!isEl(k)) return k;
  return k.self && !k.kids.length ? startTag(k.name, k.attrs, true) : `${startTag(k.name, k.attrs)}${k.kids.map(serialize).join("")}</${k.name}>`;
}

/** SMIL 的動畫元素：<animate>、<set> 照 smil.ts 算，其他的不支援（停在原本的樣子） */
const SMIL = new Set(["animate", "set", "animateTransform", "animateMotion", "animateColor", "discard"]);

/**
 * 算出每個動畫在時間 t 的值寫進目標元素，然後拿掉所有動畫元素：每一格一定是靜態的（第 28 輪審查：原本只拿掉沒有前綴的 <animate>）。
 * - 目標：href 指定的元素（生效的連結：linkOf；網址照 URL 的規則整理：localRefId），
 *   沒有 href 或是空的就是所在的元素（Chrome 也是）；指到不存在的元素、別的檔案時沒有作用
 *   （第 29 輪審查：xl:href 原本沒認出來；第 31 輪：href=" #tile " 原本找不到，href="" 原本沒有作用）
 * - 改的屬性照動畫元素讀（animatedName）
 * - 同一個目標的動畫照開始時間排，晚開始的優先，一樣時文件裡後面的優先（SMIL 的規定；第 29 輪：原本只照文件順序）；
 *   只有 to 的動畫從優先順序低的結果開始，沒有的話從原本的值（baseValue）。全部算完才寫進去（writeAnimated）
 */
function applyAnimations(roots: XNode[], t: number): void {
  const ids = new Map<string, XNode>();
  const anims: { el: XNode; host: XNode }[] = [];
  let sheet = false;
  const visit = (n: XNode) => {
    const id = attrOf(n, "id");
    if (id && !ids.has(id)) ids.set(id, n);
    if (splitQName(n.name)[1] === "style") sheet = true;
    for (const k of n.kids) if (isEl(k)) (k.svg && SMIL.has(k.svg) ? anims.push({ el: k, host: n }) : visit(k));
    n.kids = n.kids.filter((k) => !(isEl(k) && k.svg && SMIL.has(k.svg)));
  };
  roots.forEach(visit);

  const byTarget = new Map<XNode, { tag: "animate" | "set"; name: string; a: Record<string, string>; begin: number; order: number }[]>();
  /** <animateTransform>（attributeName="transform"；SPEC §11.7）：照目標分開算，最後寫進 transform 屬性 */
  const transforms = new Map<XNode, { a: Record<string, string>; begin: number; order: number }[]>();
  anims.forEach(({ el, host }, order) => {
    if (el.svg === "animateTransform") {
      const href = linkOf(el);
      const target = !href ? host : byRef(ids, href);
      const a = Object.fromEntries(el.attrs.map(([k, v]) => [k, xmlDecode(v)]));
      const begin = smilBegin(a);
      // attributeType="CSS" 沒有作用（Chrome 實測；第一輪複查 P3）；前後有空白的不算 CSS（Chrome 當成 auto；第二輪複查，和 <animate> 一樣不 trim）
      if (target && a.attributeName?.trim() === "transform" && a.attributeType !== "CSS" && Number.isFinite(begin))
        transforms.set(target, [...(transforms.get(target) ?? []), { a, begin, order }]);
      return;
    }
    if (el.svg !== "animate" && el.svg !== "set") return;
    const href = linkOf(el);
    const target = !href ? host : byRef(ids, href);
    const a = Object.fromEntries(el.attrs.map(([k, v]) => [k, xmlDecode(v)]));
    const name = animatedName(el, a.attributeName?.trim() ?? "");
    const begin = smilBegin(a);
    if (!target || !name || !Number.isFinite(begin)) return;
    // attributeType="CSS"（只認這個寫法，其他的照 auto）只改 CSS 屬性：目標上不是 CSS 屬性的沒有作用（Chromium 也是；
    // 第 33 輪審查：attributeName="points" 原本照改）。路徑的 d 在 Chromium 也算 CSS 屬性
    if (a.attributeType === "CSS" && !isCssMapped(target, name)) return;
    byTarget.set(target, [...(byTarget.get(target) ?? []), { tag: el.svg, name, a, begin, order }]);
  });
  for (const [target, list] of byTarget) {
    // 開始時間照整數微秒比（700ms 和 0.7s 一樣：第 30 輪審查）
    list.sort((x, y) => toMicros(x.begin) - toMicros(y.begin) || x.order - y.order);
    const values = new Map<string, string>();
    for (const { tag, name, a } of list) {
      const attr = { type: valueType(target.svg, name), css: isCssMapped(target, name) };
      const value = smilAt(tag, a, attr, values.has(name) ? values.get(name) : baseValue(target, name, sheet), t);
      if (value != null) values.set(name, value);
    }
    for (const [name, value] of values) writeAnimated(target, name, value, sheet);
  }
  // 開始晚的優先（一樣時文件裡後面的優先）：replace 取代原本的 transform 和優先順序低的，sum 接在後面
  for (const [target, list] of transforms) {
    list.sort((x, y) => toMicros(x.begin) - toMicros(y.begin) || x.order - y.order);
    // 原本的 transform 寫錯時當成沒有（Chrome 實測：sum 只剩動畫的；第一輪複查 P3：原本接在寫錯的後面，讀靜態值時多一段平移）
    const base = attrOf(target, "transform") ?? "";
    let value = transformListValid(base) ? base : "";
    let changed = false;
    for (const { a } of list) {
      const r = transformAt(a, t);
      if (!r) continue;
      value = r.sum && value.trim() ? `${value.trim()} ${r.value}` : r.value;
      changed = true;
    }
    if (changed) setAttr(target, "transform", xmlEncode(value));
  }
}

/** XML 的名稱（可以有一個前綴） */
const NAME_RE = /^[\p{L}_][\p{L}\p{N}_.-]*(?::[\p{L}_][\p{L}\p{N}_.-]*)?$/u;
/**
 * <animate>、<set> 改不了的屬性（Chrome 實測沒有作用；第 32 輪）：
 * - 變換清單（transform、gradientTransform、patternTransform）：只有 <animateTransform> 能改
 * - Chromium 不讓 SMIL 改的 CSS 屬性（writing-mode、direction、unicode-bidi、clip、font-size-adjust）
 */
const NOT_ANIMATED = new Set(["xmlns", "id", "style", "transform", "gradientTransform", "patternTransform", "writing-mode", "direction", "unicode-bidi", "clip", "font-size-adjust"]);

/**
 * 動畫改的屬性（attributeName）→ 目標上的屬性名稱；沒有作用時 null：
 * - 要是合法的 XML 名稱，不是 xmlns、id、style 和其他改不了的（NOT_ANIMATED；第 29 輪審查：attributeName="x y" 原本照寫，
 *   整格 SVG 讀不出來；第 32 輪：<animate attributeName="transform"> 原本照補間寫進去，Chrome 沒有作用）
 * - 有前綴的：前綴照動畫元素上有效的宣告找（SMIL 的規定；第 31 輪審查：原本照目標找，只宣告在 <set> 上的漏掉）。
 *   xlink 命名空間的 href 和沒有前綴的 href 是同一個（第 31 輪審查：原本另外寫一個 xlink:href，生效的 href 還是舊的）；
 *   其他的沒有作用（Chrome 只讓動畫改沒有命名空間的屬性和 xlink:href；xml:space 實測沒有作用）
 * Chrome 實測：兩種名稱改的都是沒有前綴的 href（蓋過 xlink:href），原本的值是 href 屬性，沒寫時是空的（xlink:href 不算）
 */
function animatedName(el: XNode, name: string): string | null {
  if (!NAME_RE.test(name) || NOT_ANIMATED.has(name)) return null;
  const [prefix, local] = splitQName(name);
  if (!prefix) return name;
  return local === "href" && prefixNs(el, prefix) === XLINK_NS ? "href" : null;
}

/**
 * 幾何屬性（SVG 2 也是 CSS 屬性，但只用在這些元素上）。d 不算：Chrome 的 SMIL 改 d 是改屬性，
 * style、樣式表的 d 蓋得過它（實測；其他幾何屬性的動畫蓋得過 style、樣式表）。
 * 第 31 輪審查：d 原本也當成 CSS 屬性寫進 style（d: M20 10 …，CSS 的寫法要是 path("…")），Chrome 不認，
 * 加了樣式表的路徑動畫整條不見
 */
const GEOMETRY = new Map<string, Set<string>>([
  ["cx", new Set(["circle", "ellipse"])],
  ["cy", new Set(["circle", "ellipse"])],
  ["r", new Set(["circle"])],
  ["rx", new Set(["ellipse", "rect"])],
  ["ry", new Set(["ellipse", "rect"])],
  // <use> 只有 x、y；<symbol> 都不是（Chrome 實測 style 裡的 width 沒有作用；第 33 輪：原本有樣式表時 <use> 的 width
  // 寫進 style，動畫沒有作用）。巢狀的 <svg> 也不是：見 CSS_MAPPED
  ...["x", "y"].map((k): [string, Set<string>] => [k, new Set(["rect", "image", "foreignObject", "use"])]),
  ...["width", "height"].map((k): [string, Set<string>] => [k, new Set(["rect", "image", "foreignObject"])]),
]);
/**
 * Chromium 有對應的 CSS 屬性、畫的時候卻看屬性的：attributeType="CSS" 有作用、inherit 是繼承，但值要寫成屬性。
 * - 巢狀 <svg> 的 x、y、width、height：位置、裁切照屬性（Chrome 實測 style、樣式表的都沒有作用；第 34 輪審查：
 *   原本有樣式表時寬度只寫進 style，裡面的內容被舊的寬度裁掉）
 * - 路徑的 d：SMIL 改的是屬性（第 31 輪）
 */
const CSS_MAPPED = new Map<string, Set<string>>([...["x", "y", "width", "height"].map((k): [string, Set<string>] => [k, new Set(["svg"])]), ["d", new Set(["path"])]]);
/** CSS 屬性（呈現屬性；幾何屬性以外） */
const CSS_PROPS = new Set(
  "alignment-baseline baseline-shift clip clip-path clip-rule color color-interpolation color-interpolation-filters color-rendering cursor direction display dominant-baseline fill fill-opacity fill-rule filter flood-color flood-opacity font-family font-size font-size-adjust font-stretch font-style font-variant font-weight image-rendering letter-spacing lighting-color marker-end marker-mid marker-start mask opacity overflow paint-order pointer-events shape-rendering stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity stroke-width text-anchor text-decoration text-rendering unicode-bidi vector-effect visibility word-spacing writing-mode".split(
    " ",
  ),
);

/**
 * 這個屬性在這個元素上是不是 CSS 屬性（style、樣式表蓋得過它）：呈現屬性，或用在這個元素上的幾何屬性
 * （r 在 <circle> 上是，x 在 <text> 上不是）。第 30 輪審查：原本幾何屬性一律當作不是，樣式表的 circle { r: 0px } 蓋掉取樣的值
 */
function isCssProp(n: XNode, name: string): boolean {
  return CSS_PROPS.has(name) || (n.svg != null && (GEOMETRY.get(name)?.has(n.svg) ?? false));
}

/** Chromium 有沒有對應的 CSS 屬性（attributeType="CSS"、inherit 用）：CSS 屬性，加上 CSS_MAPPED 的 */
function isCssMapped(n: XNode, name: string): boolean {
  return isCssProp(n, name) || (n.svg != null && (CSS_MAPPED.get(name)?.has(n.svg) ?? false));
}

/** 沒寫時的值（不繼承的）：每種元素的 */
const INITIAL: Record<string, Record<string, string> | undefined> = {
  rect: { x: "0", y: "0" },
  circle: { cx: "0", cy: "0", r: "0" },
  ellipse: { cx: "0", cy: "0" },
  line: { x1: "0", y1: "0", x2: "0", y2: "0" },
  image: { x: "0", y: "0" },
  use: { x: "0", y: "0" },
  foreignObject: { x: "0", y: "0" },
  svg: { x: "0", y: "0" },
  pattern: { x: "0", y: "0" },
  linearGradient: { x1: "0%", y1: "0%", x2: "100%", y2: "0%" },
  radialGradient: { cx: "50%", cy: "50%", r: "50%", fr: "0%" },
  filter: { x: "-10%", y: "-10%", width: "120%", height: "120%" },
  mask: { x: "-10%", y: "-10%", width: "120%", height: "120%" },
  stop: { offset: "0" },
};
/** 沒寫時的值（不繼承的）：每種元素都一樣的 */
const INITIAL_ANY: Record<string, string> = { opacity: "1", "stop-opacity": "1", "flood-opacity": "1", href: "" };
/** 沒寫時的值：繼承的（上層都沒寫時用） */
const INHERITED = new Map(Object.entries({ "fill-opacity": "1", "stroke-opacity": "1", "stroke-width": "1", "stroke-dashoffset": "0", "stroke-miterlimit": "4" }));

/** CSS 的簡寫：style 裡的 font: 10px serif 也設定了 font-size（all 設定了全部） */
const SHORTHAND: Record<string, string> = Object.fromEntries([
  ...["font-family", "font-size", "font-stretch", "font-style", "font-variant", "font-weight"].map((k) => [k, "font"]),
  ...["marker-start", "marker-mid", "marker-end"].map((k) => [k, "marker"]),
]);

/**
 * style 屬性裡設定這個屬性、生效的那一個宣告：本身的和簡寫的（font、marker、all）照順序比（winningDecl）；
 * 沒有時 undefined，拆不開時 null。
 * 第 33 輪審查：原本只找本身的，style="font: 10px sans-serif" 的字級動畫寫成屬性，被簡寫蓋掉。
 * 第 34 輪：原本只要有簡寫就不知道原本的值，font: 10px serif; font-size: 16px 生效的其實是後面的 16px
 */
function inlineDecl(n: XNode, name: string): { name: string; value: string; important: boolean; shorthand: boolean } | null | undefined {
  const style = attrOf(n, "style");
  if (style == null) return undefined;
  const d = winningDecl(style, [name, SHORTHAND[name] ?? "", "all"]);
  return d && { ...d, shorthand: d.name !== name };
}

/**
 * 一個元素 style 屬性裡的值（CSS 屬性才看）：沒有宣告、拆不開時 undefined；生效的是簡寫時從簡寫拆出來
 * （shorthandValue：font: 10px serif 的字級是 10px、沒寫的粗細是 normal），拆不開時 null（不知道）。
 * CSS 屬性的寫法和屬性一樣（d 不算 CSS 屬性：GEOMETRY）；長度的純數字（r: 20、font-size: 30）Chrome 在 SVG 的 style 裡也認（實測）
 */
function inlineValue(n: XNode, name: string): string | null | undefined {
  if (!isCssProp(n, name)) return undefined;
  const d = inlineDecl(n, name);
  if (!d) return undefined;
  return d.shorthand ? shorthandValue(d.name, d.value, name) : d.value;
}

/**
 * 屬性原本的值（只有 to 的動畫從這裡開始）；不知道時 undefined（那個動畫沒有作用）：
 * - CSS 屬性：style 屬性裡的宣告（簡寫設定的不知道）；檔案有樣式表時只認這個（樣式表可能蓋過屬性、繼承、初始值：
 *   第 30 輪審查，原本把 rect { opacity: 0 } 的淡入當成從 1 開始）
 * - 屬性；沒寫時，繼承的屬性看上層，再不行用初始值（每種元素的：線性漸層的 x2 是 100%，第 30 輪審查：原本共用一張表，給了 0）
 * 第 29 輪審查：原本只看屬性，矩形沒寫 x、只有 to="60" 時沒有從 0 開始動
 */
function baseValue(n: XNode, name: string, sheet: boolean): string | undefined {
  const inline = inlineValue(n, name);
  if (inline !== undefined) return inline ?? undefined;
  if (sheet && isCssProp(n, name)) return undefined;
  const own = attrOf(n, name);
  if (own !== undefined) return own;
  if (INHERITED.has(name)) {
    for (let p = n.parent; p; p = p.parent) {
      const inherited = inlineValue(p, name);
      if (inherited === null) return undefined;
      const v = inherited ?? attrOf(p, name);
      if (v !== undefined && v.trim() !== "inherit") return v;
    }
    return INHERITED.get(name);
  }
  return (n.svg ? INITIAL[n.svg]?.[name] : undefined) ?? INITIAL_ANY[name];
}

/**
 * 動畫的值寫到生效的地方，只寫一個地方（SMIL 的動畫比一般的樣式優先，比 !important 的低）：
 * - 這個元素上的 CSS 屬性（isCssProp）在 style 屬性裡有宣告（簡寫的也算：font 設定了 font-size），或檔案裡有樣式表
 *   （<style>）時，寫進 style 屬性才蓋得過（接在最後：蓋過前面的簡寫）；屬性不動。style 裡是 !important 的宣告時
 *   動畫沒有作用，不寫
 * - 其他的寫成屬性（連結寫成沒有前綴的 href：蓋過 xlink:href，和 Chrome 一樣）；style 拆不開、值不能安全地寫進 style 時也是
 * 樣式表的屬性選擇器（rect[opacity]）看的是原本的屬性（Chrome 的動畫不改屬性），所以能寫進 style 的不加、不改屬性
 * （第 32 輪審查：第 31 輪起屬性一律也寫，沒有 opacity 屬性的矩形取樣後被 rect[opacity] { display: none } 藏起來）。
 * 第 29 輪審查：原本一律寫成屬性，style="opacity:0" 的元素取樣後還是 0
 */
function writeAnimated(n: XNode, name: string, value: string, sheet: boolean): void {
  if (isCssProp(n, name)) {
    const decl = inlineDecl(n, name);
    if (decl?.important) return;
    const next = decl !== null && (decl || sheet) ? withStyleProp(attrOf(n, "style") ?? "", name, value) : null;
    if (next != null) return setAttr(n, "style", xmlEncode(next));
  }
  setAttr(n, name, xmlEncode(value));
}

/** 設定沒有前綴的屬性（原樣的文字）：有就換掉、沒有就加在最後 */
function setAttr(n: XNode, name: string, raw: string): void {
  const at = attrIndex(n, name);
  if (at >= 0) n.attrs[at] = [n.attrs[at][0], raw];
  else n.attrs.push([name, raw]);
}

// ---------------------------------------------------------------------------
// 拿掉畫不出來的分支

/**
 * 這些元素整個一起看，不拆開刪：裡面 visibility hidden 的部分還是佔位置（文字排版、HTML），
 * switch 照子元素的順序挑一個
 */
const ATOMIC = new Set(["text", "foreignObject", "switch"]);

/**
 * 拿掉畫不出來的分支（display="none"，或 visibility 是 hidden、裡面也沒有再設成 visible 的），畫出來的樣子不變：
 * - 被引用的元素（漸層、clipPath、<use> 的對象……）整個留著、裡面不刪；在畫不出來的分支裡時，連同上面的那幾層外殼
 *   （同一個 id 有好幾個時，瀏覽器用第一個：照文件順序的第一個）。
 *   第 24 輪審查：<use> 複製出來的內容照 <use> 的位置繼承，原位置看不到的部分複製後可能看得到，所以被引用的不能照原位置刪
 * - <use>：本身看得到，或引用的內容裡有自己設 visibility 的（複製後可能看得到），就算看得到
 * - 效果的範圍跟著外框的那一組（filter、mask、照外框算的 clip-path，寫在屬性或 style 裡都算）：
 *   外框包含 visibility hidden 的部分，裡面只拿掉 display="none" 的
 * - 有 <style>（任何命名空間）的檔案（樣式表可能改變顯示）不動；style 屬性拆不開時不猜，當作看得到
 */
function pruneHidden(roots: XNode[]): void {
  const ids = new Map<string, XNode>();
  let styled = false;
  const index = (n: XNode) => {
    if (splitQName(n.name)[1] === "style") styled = true;
    const id = attrOf(n, "id");
    if (id && !ids.has(id)) ids.set(id, n);
    n.kids.forEach((k) => isEl(k) && index(k));
  };
  roots.forEach(index);
  if (styled) return;

  const live = new Set<XNode>();
  const addAll = (n: XNode) => (live.add(n), n.kids.forEach((k) => isEl(k) && addAll(k)));
  /** 這個元素（或裡面的）畫得出東西：記進 live */
  const markLive = (n: XNode, vis: string, guard: boolean): boolean => {
    const p = shownProps(n);
    if (p?.display === "none") return false;
    const own = !p || guard ? "visible" : visibilityOf(p.visibility, vis);
    if (n.svg === "use") {
      const target = useTarget(n, ids);
      const ok = own === "visible" || (target != null && mayShow(target, ids, new Set()));
      if (ok) live.add(n);
      return ok;
    }
    if (n.svg && ATOMIC.has(n.svg)) {
      const seen = new Set<XNode>();
      const ok = own === "visible" || n.kids.some((k) => isEl(k) && mayShow(k, ids, seen));
      if (ok) addAll(n);
      return ok;
    }
    const g = guard || boxDependent(n, ids);
    const kids = n.kids.filter(isEl);
    let any = kids.length === 0 && own === "visible";
    for (const k of kids) if (markLive(k, own, g)) any = true;
    if (any) live.add(n);
    return any;
  };
  roots.forEach((n) => markLive(n, "visible", false));

  // 畫得出來的部分引用到的元素（一層一層追：漸層引用另一個漸層、clipPath 裡的 <use>）
  const needed = new Set<XNode>();
  const queue: XNode[] = [];
  const follow = (n: XNode) => {
    for (const id of refsOf(n)) {
      const target = ids.get(id);
      if (target && !needed.has(target)) (needed.add(target), queue.push(target));
    }
  };
  live.forEach(follow);
  while (queue.length) {
    const n = queue.pop()!;
    const all = (m: XNode) => (follow(m), m.kids.forEach((k) => isEl(k) && all(k)));
    all(n);
  }
  /** 被引用的元素上面的那幾層 */
  const shell = new Set<XNode>();
  for (const n of needed) for (let p = n.parent; p && !live.has(p) && !shell.has(p); p = p.parent) shell.add(p);

  const prune = (n: XNode) => {
    if (needed.has(n)) return;
    n.kids = n.kids.filter((k) => (isEl(k) ? live.has(k) || needed.has(k) || shell.has(k) : live.has(n)));
    n.kids.forEach((k) => isEl(k) && prune(k));
  };
  roots.forEach(prune);
}

/** 引用到的 id：url(#id)、生效的連結（linkOf；網址照 URL 的規則整理：localRefId） */
function refsOf(n: XNode): string[] {
  const out: string[] = [];
  for (const [, v] of n.attrs) out.push(...urlRefIds(xmlDecode(v)).map(fragmentId));
  const href = localRefId(linkOf(n) ?? "");
  if (href) out.push(href);
  return out;
}

/** <use> 引用的元素 */
function useTarget(n: XNode, ids: Map<string, XNode>): XNode | undefined {
  return byRef(ids, linkOf(n) ?? "");
}

/** 放到別的地方（複製、繼承那裡的 visibility）可能看得到：裡面有自己設 visibility 的，或 <use> 引用的內容是這樣 */
function mayShow(n: XNode, ids: Map<string, XNode>, seen: Set<XNode>): boolean {
  if (seen.has(n)) return false;
  seen.add(n);
  const style = attrOf(n, "style");
  if (attrOf(n, "visibility") != null || (style != null && (styleDecls(style)?.has("visibility") ?? true))) return true;
  const target = n.svg === "use" ? useTarget(n, ids) : undefined;
  if (target && mayShow(target, ids, seen)) return true;
  return n.kids.some((k) => isEl(k) && mayShow(k, ids, seen));
}

/**
 * 一個元素生效的 display、visibility（小寫）：style 屬性蓋過屬性（styleDecls：名稱不分大小寫、後面的蓋前面的、!important 優先）。
 * style 拆不開時回傳 null（不猜，當作看得到）。第 26 輪審查：原本用分大小寫的正規表示式找 style 裡有沒有寫，
 * 大寫的 DISPLAY: inline 沒認出來，屬性的 display="none" 就把看得到的元素刪掉
 */
function shownProps(n: XNode): { display?: string; visibility?: string } | null {
  const style = attrOf(n, "style");
  const decls = style == null ? new Map<string, string>() : styleDecls(style);
  if (!decls) return null;
  const pick = (name: string) => (decls.get(name) ?? attrOf(n, name))?.trim().toLowerCase();
  return { display: pick("display"), visibility: pick("visibility") };
}

/** visibility 的值（小寫）→ visible、hidden、collapse；沒寫、inherit 等照上一層，initial 是 visible，看不懂的當作 visible（不猜） */
function visibilityOf(v: string | undefined, inherited: string): string {
  if (v === undefined || v === "inherit" || v === "unset" || v === "revert" || v === "revert-layer") return inherited;
  return v === "hidden" || v === "collapse" ? v : "visible";
}

/**
 * 效果的範圍跟著這一組的外框：filter、mask、clip-path（引用使用者座標的 clipPath 以外：照外框算的、基本形狀、找不到的），
 * 照生效的值判斷：style 屬性蓋過屬性，style 裡後面的蓋前面的、!important 優先（第 24、25 輪審查：原本只看屬性、
 * 讀到被蓋掉的 none）。style 拆不開時不猜，當作跟著外框；設了 transform-box（view-box 以外）的也算
 */
function boxDependent(n: XNode, ids: Map<string, XNode>): boolean {
  const style = attrOf(n, "style");
  const decls = style == null ? new Map<string, string>() : styleDecls(style);
  if (!decls) return true;
  const value = (name: string) => (decls.get(name) ?? attrOf(n, name))?.trim();
  const none = (v: string) => v.toLowerCase() === "none";
  for (const [name, v] of decls) if (/^(-webkit-)?(mask|filter)/.test(name) && !none(v)) return true;
  for (const name of ["filter", "mask"]) {
    const v = value(name);
    if (v && !none(v)) return true;
  }
  for (const clip of [value("clip-path"), decls.get("-webkit-clip-path")]) {
    if (!clip || none(clip)) continue;
    const ref = soleUrlRefId(clip);
    const target = ref ? ids.get(fragmentId(ref)) : undefined;
    if (target?.svg !== "clipPath" || attrOf(target, "clipPathUnits") === "objectBoundingBox") return true;
  }
  const box = decls.get("transform-box")?.toLowerCase();
  return box != null && box !== "view-box";
}
