// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * CSS 顏色：認不認得、透明度多少（第 7 輪審查）。
 * - visible.ts 照瀏覽器的規則判斷看不看得到：色碼自帶的透明度（rgba(…, 0)、#rrggbbaa、hsla）也算；不認得的顏色瀏覽器會忽略
 * - dsl.ts 檢查 AI 寫的顏色：不認得的提醒 AI，改用預設
 */

/** CSS 的顏色名稱（transparent、currentColor 另外處理） */
const NAMED = new Set(
  (
    "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse " +
    "chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta " +
    "darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet " +
    "deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green " +
    "greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan " +
    "lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey " +
    "lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen " +
    "mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive " +
    "olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple " +
    "rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow " +
    "springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen"
  ).split(" "),
);

/** 數字（小數點後面一定要有數字：5. 不合法） */
const NUMBER = /^[-+]?(\d+(\.\d+)?|\.\d+)(e[-+]?\d+)?$/;
const isNumber = (t: string) => NUMBER.test(t);
const isPercent = (t: string) => t.endsWith("%") && isNumber(t.slice(0, -1));
/** 色相：數字或角度 */
const isHue = (t: string) => isNumber(t) || isNumber(t.replace(/(deg|grad|rad|turn)$/, "") || "x");

/**
 * rgb()、hsl()（rgba()、hsla() 一樣）的參數，照 CSS Color 4 的文法（Chrome 實測；第 34 輪審查：原本逗號、空白、
 * 斜線混在一起都算，rgb(0, 0 0) 也認得）。合法時回傳透明度的字（沒有時 "1"），不合法 null：
 * - 舊的寫法（逗號隔開）：三個值，可以再加透明度；rgb 三個都是數字或都是百分比，hsl 的飽和度、亮度是百分比；不能有 none、斜線
 * - 新的寫法（空白隔開）：三個值，可以加「/ 透明度」；數字、百分比可以混用，可以是 none
 */
function colorArgs(fn: string, inner: string): string | null {
  const rgb = fn.startsWith("rgb");
  if (inner.includes(",")) {
    const parts = inner.split(",").map((p) => p.trim());
    if ((parts.length !== 3 && parts.length !== 4) || parts.some((p) => !p || /\s|\//.test(p))) return null;
    const [a, b, c, alpha] = parts;
    const ok = rgb ? [a, b, c].every(isNumber) || [a, b, c].every(isPercent) : isHue(a) && isPercent(b) && isPercent(c);
    return !ok || (alpha !== undefined && !isNumber(alpha) && !isPercent(alpha)) ? null : (alpha ?? "1");
  }
  const [main, alpha, ...rest] = inner.split("/");
  const parts = main.trim().split(/\s+/);
  const value = (t: string) => isNumber(t) || isPercent(t) || t === "none";
  if (rest.length || parts.length !== 3 || !(rgb ? value(parts[0]) : isHue(parts[0]) || parts[0] === "none") || !value(parts[1]) || !value(parts[2])) return null;
  if (alpha === undefined) return "1";
  const a = alpha.trim();
  return value(a) ? a : null;
}

/**
 * 解析 CSS 顏色。認得時回傳透明度（0～1），不認得回傳 null。
 * currentColor 回傳 1（實際的顏色要看繼承下來的 color，呼叫的地方處理）；none 不是顏色（回傳 null）
 */
export function parseCssColor(input: string): { alpha: number } | null {
  const s = input.trim().toLowerCase();
  if (s === "transparent") return { alpha: 0 };
  if (s === "currentcolor") return { alpha: 1 };
  if (NAMED.has(s)) return { alpha: 1 };
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (hex) {
    const h = hex[1];
    if (h.length === 4) return { alpha: parseInt(h[3], 16) / 15 };
    if (h.length === 8) return { alpha: parseInt(h.slice(6), 16) / 255 };
    return { alpha: 1 };
  }
  const fn = /^(rgba?|hsla?)\(([^()]*)\)$/.exec(s);
  const a = fn ? colorArgs(fn[1], fn[2]) : null;
  if (a === null) return null;
  // 透明度是 none 時算 0
  const v = a === "none" ? 0 : a.endsWith("%") ? parseFloat(a) / 100 : parseFloat(a);
  return { alpha: Math.max(0, Math.min(1, v)) };
}

/** 認得的顏色或 none（填色、筆畫可以用的值；url(#…) 另外處理） */
export function isPaintValue(v: string): boolean {
  return v.trim().toLowerCase() === "none" || parseCssColor(v) !== null;
}
