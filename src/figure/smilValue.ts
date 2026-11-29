// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * SMIL 動畫的值：屬性的型別、值合不合法（smil.ts 用；docs/review/mixed-shapes.md §41～§43）。純函式。
 *
 * 照 Chromium（Chrome 實測）：
 * - 型別決定怎麼補間：字串型別的逐格切換，整數四捨五入，路徑的圓弧旗標不補間（第 32 輪審查）
 * - 動畫的值（values 的每一個、from、to、<set> 的 to）照屬性的型別解析，有一個不合法整個動畫就沒有作用
 *   （第 33 輪審查：values="M10 50 A20 20 0 2 0 …" 的逐格切換原本把旗標 2 寫進 d，整條路徑不見；Chrome 是停在原本的樣子）。
 *   長度、數字不能是關鍵字（auto、none、normal、thin）；不透明度不能是百分比；顏色不能是 none、url(…)。
 *   有對應 CSS 屬性的才認 inherit（照上一層：寫成屬性也是一樣的意思）；一個長度可以是 calc() 這類數學函式
 */
import { mathType } from "./cssCalc";
import { parseCssColor } from "./cssColor";
import { pathNumbers } from "./pathData";

/**
 * 屬性的型別：
 * - string：字串、網址、關鍵字（逐格切換，什麼值都可以）
 * - color：顏色；path：路徑
 * - length、lengths：一個長度、長度的清單（數字可以帶單位）
 * - number、numbers、number2：一個數字、數字的清單、一或兩個數字（stdDeviation）
 * - integer、integer2：一個整數、一或兩個整數（order）
 * - points：點的清單（偶數個數字）；rect：四個數字（viewBox）
 * - other：不知道的（不檢查；數字的骨架一樣才補間，沒有數字的逐格切換）
 */
export type ValueType = "string" | "color" | "path" | "length" | "lengths" | "number" | "numbers" | "number2" | "integer" | "integer2" | "points" | "rect" | "other";

/** 怎麼補間：discrete 逐格切換，color 不支援補間，integer 補間後四捨五入，path 旗標不補間，number 數字照補 */
export type ValueKind = "discrete" | "color" | "integer" | "path" | "number";

const byName = (types: Record<string, string>) => new Map(Object.entries(types).flatMap(([type, names]) => names.split(" ").map((n): [string, ValueType] => [n, type as ValueType])));

/** 屬性名稱 → 型別（字串型別的：CSS 屬性裡 Chromium 當成字串的，和 SVG 的字串屬性） */
const TYPES = byName({
  string:
    "href class in in2 result target alignment-baseline baseline-shift buffered-rendering clip-path clip-rule color-interpolation color-interpolation-filters color-rendering cursor display dominant-baseline fill-rule filter font-family font-stretch font-style font-variant font-weight image-rendering marker-end marker-mid marker-start mask mask-type overflow paint-order pointer-events shape-rendering stroke-linecap stroke-linejoin text-anchor text-decoration text-rendering vector-effect visibility",
  color: "fill stroke stop-color flood-color lighting-color color",
  path: "d",
  length: "x y width height rx ry cx cy r fx fy fr x1 y1 x2 y2 markerWidth markerHeight startOffset textLength font-size letter-spacing word-spacing stroke-width stroke-dashoffset",
  lengths: "stroke-dasharray",
  // offset：漸層的 stop 也只認數字（50% 不合法，Chrome 實測）
  number: "offset opacity fill-opacity stroke-opacity flood-opacity stop-opacity stroke-miterlimit pathLength k1 k2 k3 k4 scale surfaceScale diffuseConstant specularConstant specularExponent amplitude exponent intercept slope azimuth elevation limitingConeAngle divisor bias seed pointsAtX pointsAtY pointsAtZ",
  numbers: "values tableValues kernelMatrix",
  number2: "stdDeviation baseFrequency radius kernelUnitLength",
  integer: "numOctaves targetX targetY",
  integer2: "order",
  points: "points",
  rect: "viewBox",
});

/** 照元素不同的（文字的 x、y 是長度的清單；光源的 x、y 是數字……） */
const BY_ELEMENT: Record<string, Map<string, ValueType>> = {
  text: byName({ lengths: "x y dx dy", numbers: "rotate" }),
  tspan: byName({ lengths: "x y dx dy", numbers: "rotate" }),
  fePointLight: byName({ number: "x y z" }),
  feSpotLight: byName({ number: "x y z" }),
  feOffset: byName({ number: "dx dy" }),
  feDropShadow: byName({ number: "dx dy" }),
};

/** 動畫改的屬性（沒有前綴：xlink:href 已經換成 href）在這個元素上的型別；元素是 SVG 的本名（不是 SVG 的元素 null） */
export function valueType(element: string | null, name: string): ValueType {
  return (element ? BY_ELEMENT[element]?.get(name) : undefined) ?? TYPES.get(name) ?? "other";
}

export function valueKind(type: ValueType): ValueKind {
  if (type === "string") return "discrete";
  if (type === "color" || type === "path") return type;
  return type === "integer" || type === "integer2" ? "integer" : "number";
}

const NUMBER = String.raw`[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?`;
const NUMBER_RE = new RegExp(`^${NUMBER}$`);
/** 長度：數字，可以帶單位（不分大小寫；5. 不合法，Chrome 實測） */
const LENGTH_RE = new RegExp(`^${NUMBER}(?:px|em|ex|ch|rem|lh|rlh|vw|vh|vi|vb|vmin|vmax|cm|mm|q|in|pt|pc|%)?$`, "i");

/** 結尾多一個逗號（清單可以，viewBox 不行：Chrome 實測） */
const TRAILING_COMMA = /\s*,$/;

/** 長度的清單：逗號或空白隔開，開頭、中間不能是空的。不合法時 null */
function lengthItems(s: string): string[] | null {
  const items = s.split(/\s*,\s*|\s+/);
  return items.every((v) => v !== "") ? items : null;
}

/**
 * 數字的清單有幾個數字：數字之間是空白、一個逗號，或什麼都沒有（.5.5 是兩個數字，0-5 也是：Chrome 實測）；
 * 開頭不能是逗號。不合法時 null
 */
function numberCount(s: string): number | null {
  const number = new RegExp(NUMBER, "y");
  const sep = /\s*(?:,\s*)?/y;
  let i = 0;
  for (let count = 1; ; count++) {
    number.lastIndex = i;
    if (!number.exec(s)) return null;
    sep.lastIndex = number.lastIndex;
    sep.exec(s);
    i = sep.lastIndex;
    if (i >= s.length) return count;
  }
}

/**
 * 照屬性的型別解析一個值：不合法時 null，合法時回傳要寫進去的值（前後的空白拿掉；清單結尾的逗號拿掉：
 * SMIL 認得 stroke-dasharray="3,"，寫成屬性時 CSS 不認）。
 * css：這個屬性在目標元素上有對應的 CSS 屬性（svgAt 的 isCssMapped）。只有這種的 inherit 是繼承
 * （分大小寫）；其他的只有字串型別的可以（就是 inherit 這幾個字），不知道型別的也不行
 * （第 34 輪審查：points="inherit" 原本也放行，蓋掉了原本的座標）
 */
export function parseValue(type: ValueType, value: string, css: boolean): string | null {
  const s = value.trim();
  if (s === "inherit") return css || type === "string" ? s : null;
  const ok = (valid: boolean) => (valid ? s : null);
  switch (type) {
    case "string":
    case "other":
      return s;
    case "color":
      return ok(parseCssColor(s) !== null);
    case "path":
      return ok(pathNumbers(s) !== null);
    case "length":
      // 一個長度也可以是數學函式（calc(30px + 10px)、min(1px, 2px)、calc(5)；第 34 輪審查）。清單、數字不行（Chrome 實測）
      return ok(LENGTH_RE.test(s) || mathType(s) !== null);
    case "number":
      return ok(NUMBER_RE.test(s));
    case "integer":
      return ok(/^[-+]?\d+$/.test(s));
  }
  if (type === "rect") return ok(!TRAILING_COMMA.test(s) && numberCount(s) === 4);
  const list = s.replace(TRAILING_COMMA, "");
  if (type === "lengths") return lengthItems(list)?.every((v) => LENGTH_RE.test(v)) ? list : null;
  const count = numberCount(list);
  if (count === null) return null;
  // 點的個數是奇數時 Chrome 也播（多的數字不算）
  return type === "number2" || type === "integer2" ? (count <= 2 ? list : null) : list;
}
