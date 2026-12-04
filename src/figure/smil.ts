// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * SMIL 動畫在時間 t 的值（svgAt 用；docs/review/mixed-shapes.md §37、§38）。純函式。
 *
 * 算法照瀏覽器（Chrome 對照過）。支援 animate.ts 輸出的寫法和常見的手寫寫法：
 * - <animate>：values（或 from + to；只有 to 時從原本的值開始），calcMode discrete、linear，keyTimes
 *   - 值照屬性的型別檢查（smilValue.ts）：有一個不合法，整個動畫沒有作用
 *   - linear：照屬性的型別：字串型別的（href、class、font-weight……）逐格切換；其他的數字的骨架一樣才逐個補間，
 *     路徑的圓弧旗標不補間、整數四捨五入；沒有數字的（display、visibility……）逐格切換（瀏覽器對不能補間的值也是這樣）
 *   - from、to 和 values 的時間算法不同（fromToAt）
 * - <set>：to（也照型別檢查）
 * - begin：一個時間（預設 0）；dur：時間（h、min、s、ms、時:分:秒），沒寫或 indefinite 時 <animate> 停在第一個值；
 *   repeatCount：次數或 indefinite；fill：freeze 或 remove
 * - 時間照整數微秒算（和瀏覽器一樣）：開始、一輪的結尾、播完的那一刻沒有浮點誤差（第 29 輪審查：begin 0.1s、dur 0.2s
 *   在 0.3s 時原本還算在第一輪的結尾；第 30 輪：700ms 和 0.7s 原本算成不同的開始時間）
 * 回傳 null：那時候沒有作用（還沒開始、播完沒有停住），或是不合法、不支援的寫法。svgAt 一律拿掉動畫元素，
 * 所以 null 就是「停在原本的樣子」：
 * - 不合法的（values、keyTimes 中間有空的、keyTimes 個數不對、開頭不是 0、linear 的結尾不是 1……）：瀏覽器也不播，結果一樣
 * - 不支援的（begin 是事件或好幾個時間、additive、accumulate、by、paced、spline、end、min、max、repeatDur、
 *   顏色的補間、數字骨架不同的補間）：四格裡停在原本的樣子（第 28 輪審查：原本只認得 animate.ts 的寫法，
 *   其他寫法算錯值、寫出空的屬性，或把動畫元素留在輸出裡，四格不是靜態的）
 * 用 href 指定別的元素、同一個屬性有好幾個動畫時誰優先（開始時間晚的優先）由 svgAt 處理
 */
import { pathNumbers } from "./pathData";
import { parseValue, valueKind, type ValueKind, type ValueType } from "./smilValue";
import { NUM_RE } from "./svgTokens";

/** 時間剛好在 keyTimes 上、只差浮點誤差時算已經到了（keyTimes 是 6 位小數） */
const KEY_EPS = 1e-9;
/** 秒 → 整數微秒（瀏覽器的 SMIL 時間也是整數微秒）；無限大照舊 */
export function toMicros(seconds: number): number {
  return Number.isFinite(seconds) ? Math.round(seconds * 1e6) : seconds;
}

/** 看起來是顏色的值（#abc、rgb(…)、hsl(…)）：裡面的數字不能照數字補間 */
const COLOR_RE = /^\s*(#[0-9a-f]{3,8}|(rgb|hsl)a?\(.*\))\s*$/i;

/** 值裡的一個數字（位置、是不是圓弧的旗標） */
type Num = { start: number; end: number; flag: boolean };

/** 值裡的數字；路徑照路徑的文法切，寫錯時 null */
function numbersIn(kind: ValueKind, v: string): Num[] | null {
  if (kind === "path") return pathNumbers(v);
  return [...v.matchAll(NUM_RE)].map((m) => ({ start: m.index, end: m.index + m[0].length, flag: false }));
}

/** 數字換成記號後剩下的骨架（旗標另外一個記號）：骨架一樣才能補間 */
function skeleton(v: string, nums: Num[]): string {
  let out = "";
  let at = 0;
  for (const n of nums) {
    out += v.slice(at, n.start) + (n.flag ? "\u0001" : "\u0000");
    at = n.end;
  }
  return out + v.slice(at);
}

/**
 * 這些值（不完全一樣）怎麼補間：數字的骨架一樣時照數字補間（回傳每個值裡的數字）、
 * 逐格切換（字串型別的、完全沒有數字的："discrete"）、不支援（顏色的補間、數字骨架不同的：null）
 */
function interpolation(kind: ValueKind, values: string[]): Num[][] | "discrete" | null {
  // 字串型別的屬性一律逐格切換（Chromium 也是）
  if (kind === "discrete") return "discrete";
  // 顏色先看（#aabb00 裡也有數字，第 29 輪審查）：瀏覽器照顏色補間，這裡不支援
  if (kind === "color" || values.some((v) => COLOR_RE.test(v))) return null;
  const nums = values.map((v) => numbersIn(kind, v));
  if (nums.some((x) => !x)) return null;
  const skel = values.map((v, k) => skeleton(v, nums[k]!));
  if (skel.every((s) => s === skel[0]) && nums[0]!.length > 0) return nums as Num[][];
  // 數字骨架不同的（瀏覽器另外處理）不支援；完全沒有數字的逐格切換
  return nums.some((x) => x!.length) ? null : "discrete";
}

/** from 到 to 的補間（u：0～1；na、nb 是兩個值裡的數字，骨架一樣） */
function lerp(kind: ValueKind, from: string, to: string, na: Num[], nb: Num[], u: number): string {
  const text = (v: string, x: { start: number; end: number }) => v.slice(x.start, x.end);
  const num = (m: number) => {
    const x = Number(text(from, na[m]));
    const v = x + (Number(text(to, nb[m])) - x) * u;
    // 整數四捨五入（0.5 進位，和 Chromium 的 roundf 一樣）；12 位有效數字（0.2 + 0.8 × 0.5 不寫成 0.6000000000000001）
    return String(Number((kind === "integer" ? Math.sign(v) * Math.round(Math.abs(v)) : v).toPrecision(12)));
  };
  let out = "";
  let at = 0;
  na.forEach((x, m) => {
    // 數字原本緊接在前一個數字後面（M.5.5、0-5）時加空格：補間後不會黏在一起（.5 補成 1 時 M1.5 變成一個數字）
    const gap = from.slice(at, x.start);
    out += gap === "" && m > 0 ? " " : gap;
    // 圓弧的旗標：前半段照前一個值，後半段（含一半）照下一個值（Chrome 實測，values、from/to 都是）
    out += !x.flag ? num(m) : u < 0.5 ? text(from, x) : text(to, nb[m]);
    at = x.end;
  });
  return out + from.slice(at);
}

/**
 * SMIL 的時間值 → 秒：「2s」「500ms」「1.5」「2min」「1h」「00:01.5」「0:00:02」；看不懂的（事件、好幾個時間）回傳 NaN
 */
export function clockSeconds(v: string): number {
  const s = v.trim();
  const unit = /^([-+]?(?:\d+\.?\d*|\.\d+))(h|min|s|ms)?$/.exec(s);
  if (unit) return Number(unit[1]) * { h: 3600, min: 60, s: 1, ms: 0.001 }[unit[2] ?? "s"]!;
  const clock = /^(?:(\d+):)?([0-5]\d):([0-5]\d(?:\.\d+)?)$/.exec(s);
  if (clock) return Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  return NaN;
}

/**
 * begin、end 清單裡引用的 id 改名（白板播放器替 id 加前綴用）：grow.end、btn.click、a.repeat(2)+1s 的 id。
 * 照 Chromium 的讀法：每一項（分號隔開）是時間（clockSeconds 看得懂的、indefinite）就不動；不是時，第一個 +
 * （沒有時第一個 -）之前是條件，條件裡第一個 . 之前是 id（所以 id 有 - 的 Chromium 本來就認不得：新的 id 不能有 -）。
 * 第 31 輪審查：白板替 id 加了前綴，begin="grow.end" 照舊，接著播的那一段找不到要等的
 */
export function renameTimingIds(list: string, rename: (id: string) => string | undefined): string {
  return list
    .split(";")
    .map((item) => {
      const s = item.trim();
      if (!s || s === "indefinite" || Number.isFinite(clockSeconds(s))) return item;
      const sign = s.includes("+") ? s.indexOf("+") : s.indexOf("-");
      const dot = (sign < 0 ? s : s.slice(0, sign)).trimEnd().indexOf(".");
      const to = dot > 0 ? rename(s.slice(0, dot)) : undefined;
      if (to === undefined) return item;
      const at = item.length - item.trimStart().length;
      return item.slice(0, at) + to + item.slice(at + dot);
    })
    .join(";");
}

/** 動畫的開始時間（秒）；看不懂的回傳 NaN（不支援） */
export function smilBegin(a: Record<string, string>): number {
  return clockSeconds(a.begin ?? "0");
}

/**
 * 分號隔開的清單（values、keyTimes）：結尾可以多一個分號，中間有空的就不合法（null；Chromium 的規則）
 */
function smilList(text: string): string[] | null {
  const items = text.split(";").map((v) => v.trim());
  if (items.length > 1 && items[items.length - 1] === "") items.pop();
  return items.some((v) => v === "") ? null : items;
}

/** 原本的值是 0（初始值沒有單位）、to 有單位時，0 帶上一樣的單位（0 → 0px），才能照數字補間 */
function zeroWithUnit(base: string, to: string): string {
  const unit = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?([a-z]+|%)$/i.exec(to)?.[1];
  return base === "0" && unit ? `0${unit}` : base;
}

/**
 * 一個 <animate> 或 <set>（屬性都已經解開 XML 字元參照）在時間 t（秒）的值；attr 是改的屬性在目標元素上的型別
 * （smilValue.ts 的 valueType）、有沒有對應的 CSS 屬性，base 是那個屬性原本的值（不知道時 undefined）
 */
export function smilAt(tag: "animate" | "set", a: Record<string, string>, attr: { type: ValueType; css: boolean }, base: string | undefined, t: number): string | null {
  return valueAt(tag, a, (v) => parseValue(attr.type, v, attr.css), valueKind(attr.type), base, t, false);
}

/**
 * <animateTransform>（SPEC §11.7）的型別：每個值可以有幾個數字、補成完整的數字
 * （translate 的 ty 沒寫是 0、scale 的 sy 沒寫等於 sx、rotate 的中心沒寫是 0 0）
 */
const TRANSFORM_TYPES: Record<string, { counts: number[]; full: (n: number[]) => number[] }> = {
  translate: { counts: [1, 2], full: (n) => [n[0], n[1] ?? 0] },
  scale: { counts: [1, 2], full: (n) => [n[0], n[1] ?? n[0]] },
  rotate: { counts: [1, 3], full: (n) => [n[0], n[1] ?? 0, n[2] ?? 0] },
  skewX: { counts: [1], full: (n) => n },
  skewY: { counts: [1], full: (n) => n },
};
/**
 * 一個數字（SVG 的文法：小數點後面要有數字，「5.」不行；Chrome 實測）、分隔（XML 的空白，最多一個逗號；
 * 第二輪複查：不換行空格這類不算空白，Chrome 不播）
 */
const NUMBER_AT = /[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?/y;
const SEP_AT = /[ \t\n\r]*(,)?[ \t\n\r]*/y;
const WS_AT = /[ \t\n\r]*/y;
const TRANSFORM_NAME_AT = /(translate|scale|rotate|skewX|skewY|matrix)[ \t\n\r]*\(/y;
/** transform 清單裡每一種變換可以有幾個數字 */
const LIST_COUNTS: Record<string, number[]> = { translate: [1, 2], scale: [1, 2], rotate: [1, 3], skewX: [1], skewY: [1], matrix: [6] };

function skipWs(s: string, i: number): number {
  WS_AT.lastIndex = i;
  WS_AT.exec(s);
  return WS_AT.lastIndex;
}

/**
 * 從 i 開始照 SVG 的文法依序讀數字：數字之間可以沒有空白（10-5 是 10 和 -5、1.5.5 是 1.5 和 .5），
 * 逗號後面一定要接數字（不能在結尾、不能連續兩個）。讀到不是數字的地方停（停在後面的空白之後）；逗號後面沒有數字時 null
 */
function readNumbers(s: string, i: number): { nums: number[]; end: number } | null {
  const nums: number[] = [];
  NUMBER_AT.lastIndex = i;
  let m = NUMBER_AT.exec(s);
  if (!m) return { nums, end: i };
  for (;;) {
    nums.push(Number(m[0]));
    SEP_AT.lastIndex = NUMBER_AT.lastIndex;
    const sep = SEP_AT.exec(s)!;
    const j = SEP_AT.lastIndex;
    NUMBER_AT.lastIndex = j;
    m = NUMBER_AT.exec(s);
    if (!m) return sep[1] ? null : { nums, end: j };
  }
}

/**
 * <animateTransform> 的一個值 → 完整的數字（空白隔開）；數字的個數不對、不是數字時 null（整個動畫沒有作用）。
 * 第一輪複查 P3：原本照空白切開，10-5、1.5.5 判成不合法
 */
function transformArgs(type: string, v: string): string | null {
  const r = readNumbers(v, skipWs(v, 0));
  if (!r || r.end !== v.length || !TRANSFORM_TYPES[type].counts.includes(r.nums.length)) return null;
  return TRANSFORM_TYPES[type].full(r.nums).map((x) => String(Number(x.toPrecision(12)))).join(" ");
}

/**
 * transform 屬性照 SVG 的文法合不合法（Chrome 實測：寫錯的整個當成沒有）。變換之間可以沒有分隔，或空白與最多一個逗號；
 * 開頭、結尾不能有逗號；數字照 readNumbers。第二輪複查 P3：原本用 geometry.parseTransform，比 Chrome 寬
 * （translate(5.,0)、translate(10,,20) 都算合法），sum 接在寫錯的後面，讀靜態值時整個不合法
 */
export function transformListValid(s: string): boolean {
  let i = skipWs(s, 0);
  if (i === s.length) return true;
  for (;;) {
    TRANSFORM_NAME_AT.lastIndex = i;
    const m = TRANSFORM_NAME_AT.exec(s);
    if (!m) return false;
    const r = readNumbers(s, skipWs(s, TRANSFORM_NAME_AT.lastIndex));
    if (!r || !LIST_COUNTS[m[1]].includes(r.nums.length) || s[r.end] !== ")") return false;
    SEP_AT.lastIndex = r.end + 1;
    const sep = SEP_AT.exec(s)!;
    i = SEP_AT.lastIndex;
    if (i === s.length) return !sep[1];
  }
}

/**
 * <animateTransform>（屬性都已經解開 XML 字元參照）在時間 t 的變換，例如 { value: "rotate(45 0 0)", sum: false }；
 * 沒有作用或不支援時 null（停在原本的樣子）。attributeName 要是 transform（由 svgAt 判斷）。
 * 支援：type（沒寫是 translate）、values 或 from＋to、linear、discrete、keyTimes、additive 的 replace 與 sum；
 * 時間（begin、dur、repeatCount、fill）和 <animate> 一樣。不支援：by、只有 to、accumulate、paced、spline
 */
export function transformAt(a: Record<string, string>, t: number): { value: string; sum: boolean } | null {
  const type = a.type == null ? "translate" : a.type.trim();
  if (!Object.prototype.hasOwnProperty.call(TRANSFORM_TYPES, type)) return null;
  if (a.values == null && a.from == null) return null;
  const v = valueAt("animate", a, (x) => transformArgs(type, x), "number", undefined, t, true);
  return v == null ? null : { value: `${type}(${v})`, sum: a.additive?.trim() === "sum" };
}

/** smilAt、transformAt 共用：parse 照屬性的型別檢查、整理一個值（不合法 null），kind 決定怎麼補間；sum：additive="sum" 也可以 */
function valueAt(
  tag: "animate" | "set",
  a: Record<string, string>,
  parseOne: (v: string) => string | null,
  kind: ValueKind,
  base: string | undefined,
  t: number,
  sum: boolean,
): string | null {
  // 不支援的寫法
  const notDefault = (k: string, ...ok: string[]) => a[k] != null && !ok.includes(a[k].trim());
  if (a.by != null) return null;
  if (notDefault("additive", "replace", ...(sum ? ["sum"] : [])) || notDefault("accumulate", "none") || notDefault("end", "indefinite")) return null;
  if (notDefault("min", "0", "0s") || notDefault("max", "indefinite") || notDefault("repeatDur", "indefinite")) return null;
  const begin = smilBegin(a);
  if (!Number.isFinite(begin)) return null;

  // 這一輪的長度、重複幾次（不合法的 repeatCount 照沒寫）；時間都換成整數微秒
  const durText = a.dur?.trim();
  const dur = toMicros(durText == null || durText === "indefinite" ? Infinity : clockSeconds(durText));
  if (!(dur > 0)) return null;
  const rcText = a.repeatCount?.trim();
  const rc = rcText === "indefinite" ? Infinity : Number(rcText) > 0 ? Number(rcText) : 1;
  const activeDur = dur === Infinity || rc === Infinity ? Infinity : Math.round(dur * rc);

  // 那時候在這一輪的哪裡（f：0～1）；播完停住時停在最後一輪的結尾（重複次數有小數時停在那個位置）
  const tl = toMicros(t) - toMicros(begin);
  if (tl < 0) return null;
  let f: number;
  if (tl >= activeDur) {
    if (a.fill?.trim() !== "freeze") return null;
    const frac = rc - Math.floor(rc);
    f = frac > 0 ? frac : 1;
  } else if (dur === Infinity) f = 0;
  else f = (tl % dur) / dur;

  // 值照屬性的型別解析：有一個不合法，整個動畫沒有作用（Chrome 也是；第 33 輪審查：原本只在補間時檢查路徑）
  const parse = (v: string | undefined) => (v == null ? null : parseOne(v));
  if (tag === "set") return parse(a.to);
  const mode = a.calcMode?.trim() ?? "linear";
  if (mode !== "linear" && mode !== "discrete") return null;
  if (a.values != null) {
    const values = smilList(a.values)?.map(parse);
    return values?.length && values.every((v) => v !== null) ? valuesAt(values as string[], a.keyTimes, mode, kind, f) : null;
  }
  const to = parse(a.to);
  const from = a.from != null ? parse(a.from) : base != null && to !== null ? zeroWithUnit(base.trim(), to) : null;
  return from == null || to == null ? null : fromToAt(from, to, a.keyTimes, mode, kind, f);
}

/** values 的動畫在這一輪的 f（0～1）的值 */
function valuesAt(values: string[], keyTimes: string | undefined, mode: string, kind: ValueKind, f: number): string | null {
  const n = values.length;
  const plan = mode === "discrete" || values.every((v) => v === values[0]) ? "discrete" : interpolation(kind, values);
  if (plan === null) return null;
  const discrete = plan === "discrete";

  // keyTimes：個數要一樣、從 0 開始、不會變小、都在 0～1、中間沒有空的；linear 的結尾要是 1（不合法的瀏覽器不播）
  let keys: number[];
  if (keyTimes != null) {
    const list = smilList(keyTimes);
    if (!list) return null;
    keys = list.map(Number);
    const ok = keys.length === n && keys[0] === 0 && keys.every((k, i) => k >= 0 && k <= 1 && (i === 0 || k >= keys[i - 1])) && (mode === "discrete" || keys[n - 1] === 1);
    if (!ok) return null;
  } else keys = values.map((_, i) => (discrete ? i / n : n > 1 ? i / (n - 1) : 0));

  /** 已經到了第 i 個關鍵格（只差浮點誤差也算） */
  const reached = (i: number) => f >= keys[i] - KEY_EPS;
  let i = 0;
  while (i + 1 < n && reached(i + 1)) i++;
  if (discrete || i + 1 >= n || !(keys[i + 1] > keys[i]) || values[i] === values[i + 1]) return values[i];
  const u = Math.max(0, Math.min(1, (f - keys[i]) / (keys[i + 1] - keys[i])));
  return u === 0 ? values[i] : lerp(kind, values[i], values[i + 1], plan[i], plan[i + 1], u);
}

/**
 * from、to（只有 to 時 from 是原本的值）的動畫在這一輪的 f 的值。Chromium 和 values 的算法不同（Chrome 實測；
 * 第 33 輪審查：原本當成兩個值的 values，keyTimes="0;1" 的字串動畫要到一輪結束才切換）：
 * - discrete：keyTimes 是合法的兩個（第一個 0、第二個在 0～1）時，過了第二個才切換；其他的 keyTimes 不看，一半（含）切換
 * - linear：keyTimes 不看（不合法的也不影響）；字串、沒有數字的過了一半才切換（剛好一半還是 from），數字照補間
 */
function fromToAt(from: string, to: string, keyTimes: string | undefined, mode: string, kind: ValueKind, f: number): string | null {
  if (mode === "discrete") {
    const keys = keyTimes == null ? null : smilList(keyTimes)?.map(Number);
    const k = keys?.length === 2 && keys[0] === 0 && keys[1] >= 0 && keys[1] <= 1 ? keys[1] : null;
    const p = k === null ? f : f > k ? 1 : 0;
    return p < 0.5 ? from : to;
  }
  if (from === to || f === 0) return from;
  const plan = interpolation(kind, [from, to]);
  if (plan === null) return null;
  return plan === "discrete" ? (f > 0.5 ? to : from) : lerp(kind, from, to, plan[0], plan[1], f);
}
