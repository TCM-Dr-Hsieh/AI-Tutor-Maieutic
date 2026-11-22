// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 33 輪審查（docs/review/mixed-shapes.md §42）。手寫的 SMIL（預期值都在 Chrome 實測過）：
 * 1. 逐格切換、只有一個值時，不合法的路徑（旗標 2）照寫進 d，整條路徑不見
 *    → 值照屬性的型別解析（parseValue）：有一個不合法，整個動畫沒有作用。路徑以外的型別也是
 * 2. style="font: 10px sans-serif" 的字級動畫寫成屬性，被簡寫蓋掉 → 簡寫（font、marker、all）也算 style 裡的宣告
 * 3. from、to 的字串動畫加上 keyTimes="0;1"，到一輪結束才切換 → from、to 和 values 的時間算法不同（fromToAt）
 * 4. attributeType="CSS" 改 points 照改 → 不是 CSS 屬性的沒有作用
 * 另外：<use> 的 width、height 不是 CSS 屬性（有樣式表時原本寫進 style，Chrome 不認）
 */
import { describe, expect, it } from "vitest";
import { parseValue, valueType } from "./smilValue";
import { svgAt } from "./svgAt";

const NS = `xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"`;
const at = (body: string, t: number) => svgAt(`<svg ${NS}>${body}</svg>`, t, { prune: false }).replace(/^<svg[^>]*>|<\/svg>$/g, "");
const tag = (body: string, t: number, name: string) => new RegExp(`<${name}\\b[^>]*>`).exec(at(body, t))?.[0] ?? "";
const discrete = (name: string, values: string) => `<animate attributeName="${name}" values="${values}" calcMode="discrete" dur="2s"/>`;

describe("1. 值照屬性的型別解析：有一個不合法，整個動畫沒有作用", () => {
  const ok = "M10 50 A30 30 0 0 1 50 50 Z";
  const bad = "M10 50 A30 30 0 2 1 50 50 Z";
  const path = (anim: string, t: number) => tag(`<path d="${ok}">${anim}</path>`, t, "path");

  it("檢查者的例子：旗標 2 的路徑，逐格切換、只有一個值：停在原本的路徑（Chrome 也是）", () => {
    for (const t of [0.5, 1.5]) expect(path(discrete("d", bad), t)).toBe(`<path d="${ok}">`);
    expect(path(`<animate attributeName="d" values="${bad}" dur="2s"/>`, 1)).toBe(`<path d="${ok}">`);
  });

  it("不合法的不在這一段也一樣：values 前半段、<set>、from、to 都沒有作用", () => {
    const base = "M0 0 L5 0 L5 5 Z";
    expect(tag(`<path d="${base}">${discrete("d", `${ok};${bad}`)}</path>`, 0.5, "path")).toBe(`<path d="${base}">`);
    expect(path(`<set attributeName="d" to="${bad}"/>`, 1)).toBe(`<path d="${ok}">`);
    expect(tag(`<path d="${base}"><animate attributeName="d" from="${ok}" to="${bad}" dur="2s"/></path>`, 0.5, "path")).toBe(`<path d="${base}">`);
  });

  it("長度、數字：關鍵字、不合法的寫法沒有作用；單位不分大小寫", () => {
    const rect = (anim: string, t: number) => tag(`<rect x="3" rx="1" opacity="0.9">${anim}</rect>`, t, "rect");
    const unchanged = `<rect x="3" rx="1" opacity="0.9">`;
    expect(rect(discrete("x", "10;abc"), 0.5)).toBe(unchanged);
    expect(rect(discrete("x", "10;5."), 0.5)).toBe(unchanged);
    expect(rect(`<set attributeName="x" to="abc"/>`, 1)).toBe(unchanged);
    expect(rect(discrete("rx", "auto;5"), 1.5)).toBe(unchanged);
    expect(rect(discrete("opacity", "50%;1"), 0.5)).toBe(unchanged);
    expect(rect(discrete("x", "10;10PX"), 1.5)).toBe(`<rect x="10PX" rx="1" opacity="0.9">`);
    expect(rect(discrete("x", "10;inherit"), 1.5)).toBe(`<rect x="inherit" rx="1" opacity="0.9">`);
    expect(tag(`<text>${discrete("font-size", "small;large")}A</text>`, 0.5, "text")).toBe(`<text>`);
  });

  it("清單：stroke-dasharray 的 none 不合法、結尾的逗號拿掉（寫成屬性時 CSS 不認）；點、viewBox、stdDeviation", () => {
    expect(tag(`<rect>${discrete("stroke-dasharray", "none;5 5")}</rect>`, 0.5, "rect")).toBe(`<rect>`);
    expect(tag(`<rect>${discrete("stroke-dasharray", "2;3,")}</rect>`, 1.5, "rect")).toBe(`<rect stroke-dasharray="3">`);
    const poly = (v: string) => tag(`<polygon>${discrete("points", `0,0 9,0 9,9;${v}`)}</polygon>`, 0.5, "polygon");
    for (const v of ["0,0 abc", ",0,0 9,0 9,9", "0,0 9,0 9,9 x"]) expect(poly(v)).toBe(`<polygon>`);
    for (const v of ["0,0 30,0 30,30,", ".5.5 30,0 30,30", "0,0 30,0 30,30 40"]) expect(poly(v)).toBe(`<polygon points="0,0 9,0 9,9">`);
    const vb = (v: string) => tag(`<pattern>${discrete("viewBox", `0 0 9 9;${v}`)}</pattern>`, 0.5, "pattern");
    expect([vb("0 0 7"), vb("0 0 7 7,"), vb("0 0 -1 5")]).toEqual([`<pattern>`, `<pattern>`, `<pattern viewBox="0 0 9 9">`]);
    expect(tag(`<feGaussianBlur>${discrete("stdDeviation", "2;3 4 5")}</feGaussianBlur>`, 0.5, "feGaussianBlur")).toBe(`<feGaussianBlur>`);
    expect(tag(`<feTurbulence>${discrete("numOctaves", "1;2.5")}</feTurbulence>`, 0.5, "feTurbulence")).toBe(`<feTurbulence>`);
  });

  it("顏色：none、url(…) 不合法（Chrome 實測）；currentColor、transparent 可以", () => {
    expect(tag(`<rect>${discrete("fill", "red;none")}</rect>`, 0.5, "rect")).toBe(`<rect>`);
    expect(tag(`<rect>${discrete("fill", "red;url(#g)")}</rect>`, 0.5, "rect")).toBe(`<rect>`);
    expect(tag(`<rect>${discrete("fill", "red;currentColor")}</rect>`, 1.5, "rect")).toBe(`<rect fill="currentColor">`);
  });

  it("parseValue、valueType（文字的 x 是長度的清單、光源的 x 是數字；第 34 輪起漸層的 offset 也是數字）", () => {
    const parse = (type: Parameters<typeof parseValue>[0], v: string) => parseValue(type, v, false);
    expect([parse("length", " 5px "), parse("length", "5 px"), parse("lengths", "3 , 4,"), parse("points", "1,2,"), parse("rect", "0,0,1,1")]).toEqual(["5px", null, "3 , 4", "1,2", "0,0,1,1"]);
    expect([valueType("text", "x"), valueType("rect", "x"), valueType("fePointLight", "x"), valueType("stop", "offset"), valueType("feFuncR", "offset"), valueType(null, "data-k")]).toEqual(["lengths", "length", "number", "number", "number", "other"]);
  });
});

describe("2. style 裡的簡寫也算宣告", () => {
  it("檢查者的例子：font: 10px sans-serif + 字級動畫：寫進 style（接在簡寫後面），1 秒時 20px", () => {
    const body = `<text style="font: 10px sans-serif"><animate attributeName="font-size" values="10px;30px" dur="2s"/>A</text>`;
    expect(tag(body, 1, "text")).toBe(`<text style="font: 10px sans-serif; font-size: 20px">`);
  });

  it("簡寫是 !important：動畫沒有作用；marker、all 也是簡寫", () => {
    expect(tag(`<text style="font: 10px serif !important"><animate attributeName="font-size" values="10px;30px" dur="2s"/>A</text>`, 1, "text")).toBe(`<text style="font: 10px serif !important">`);
    expect(tag(`<path style="marker: url(#a)"><set attributeName="marker-end" to="url(#b)"/></path>`, 1, "path")).toBe(`<path style="marker: url(#a); marker-end: url(#b)">`);
    expect(tag(`<rect style="all: initial"><set attributeName="opacity" to="0.5"/></rect>`, 1, "rect")).toBe(`<rect style="all: initial; opacity: 0.5">`);
  });

  it("簡寫設定的原本的值（第 34 輪起從簡寫拆出來：review-round34.test.ts）：只有 to 的動畫從 10px 開始", () => {
    expect(tag(`<text style="font: 10px serif"><animate attributeName="font-size" to="30px" dur="2s"/>A</text>`, 1, "text")).toBe(`<text style="font: 10px serif; font-size: 20px">`);
    // 簡寫的值照完整的屬性拆（all 拆不出來：沒有作用）
    expect(tag(`<rect style="all: initial"><animate attributeName="opacity" to="1" dur="2s"/></rect>`, 0.5, "rect")).toBe(`<rect style="all: initial">`);
  });
});

describe("3. from、to 的時間算法", () => {
  const use = (extra: string, t: number) => tag(`<use href="#red"><animate attributeName="href" from="#red" to="#green" ${extra} dur="2s"/></use>`, t, "use");
  const red = `<use href="#red">`;
  const green = `<use href="#green">`;

  it("檢查者的例子：字串、linear、keyTimes=\"0;1\"：過了一半就切換（1.5 秒是 #green），剛好一半還是 #red", () => {
    expect([0.5, 1, 1.5, 1.99].map((t) => use(`calcMode="linear" keyTimes="0;1"`, t))).toEqual([red, red, green, green]);
    expect([1, 1.001].map((t) => tag(`<use href="#red"><animate attributeName="href" to="#green" dur="2s"/></use>`, t, "use"))).toEqual([red, green]);
  });

  it("discrete：一半（含）切換；keyTimes 是合法的兩個時，過了第二個才切換；其他的 keyTimes 不看", () => {
    expect([0.99, 1].map((t) => use(`calcMode="discrete"`, t))).toEqual([red, green]);
    expect([0.5, 0.6].map((t) => use(`calcMode="discrete" keyTimes="0;0.25"`, t))).toEqual([red, green]);
    expect([1.5, 1.99].map((t) => use(`calcMode="discrete" keyTimes="0;1"`, t))).toEqual([red, red]);
    for (const kt of ["0;0.25;1", "0.1;0.25", "0;1.5", "0;x"]) expect([0.6, 1].map((t) => use(`calcMode="discrete" keyTimes="${kt}"`, t))).toEqual([red, green]);
  });

  it("數字：linear 不看 keyTimes（不合法的也照播）；discrete 的 keyTimes 照上面", () => {
    const x = (anim: string, t: number) => /x="([^"]*)"/.exec(tag(`<rect x="3">${anim}</rect>`, t, "rect"))?.[1];
    expect([0.5, 2].map((t) => x(`<animate attributeName="x" from="10" to="20" keyTimes="0;0.25" dur="4s"/>`, t))).toEqual(["11.25", "15"]);
    expect(x(`<animate attributeName="x" from="10" to="20" keyTimes="0;x" dur="2s"/>`, 1)).toBe("15");
    expect([1, 1.01].map((t) => x(`<animate attributeName="x" from="10" to="20" calcMode="discrete" keyTimes="0;0.25" dur="4s"/>`, t))).toEqual(["10", "20"]);
  });

  it("values 照原本的算法（keyTimes=\"0;1\" 的兩個值到一輪結束才切換，Chrome 也是）", () => {
    expect(tag(`<use href="#red"><animate attributeName="href" values="#red;#green" keyTimes="0;1" dur="2s"/></use>`, 1.99, "use")).toBe(red);
  });
});

describe("4. attributeType=\"CSS\" 只改 CSS 屬性", () => {
  const css = (el: string, name: string, values: string, t = 1.5) => tag(`<${el}><animate attributeType="CSS" attributeName="${name}" values="${values}" calcMode="discrete" dur="2s"/></${el}>`, t, el);

  it("檢查者的例子：points 不是 CSS 屬性：沒有作用", () => {
    expect(css("polygon", "points", "0,0 5,0 5,5;30,0 35,0 35,5")).toBe(`<polygon>`);
  });

  it("矩形的 x、路徑的 d、fill 是；直線的 x1、<use> 的 width、href 不是", () => {
    expect([css("rect", "x", "0;30"), css("path", "d", "M0 0 L5 5;M30 0 L35 5"), css("rect", "fill", "red;blue")]).toEqual([`<rect x="30">`, `<path d="M30 0 L35 5">`, `<rect fill="blue">`]);
    expect([css("line", "x1", "0;30"), css("use", "width", "10;50"), css("use", "href", "#a;#b")]).toEqual([`<line>`, `<use>`, `<use>`]);
  });

  it("只認 CSS 這個寫法（\" CSS\"、css、XML 照 auto）", () => {
    for (const type of [" CSS", "css", "XML"]) expect(tag(`<polygon><animate attributeType="${type}" attributeName="points" values="0,0;30,0" calcMode="discrete" dur="2s"/></polygon>`, 1.5, "polygon")).toBe(`<polygon points="30,0">`);
  });
});

describe("另外：<use> 的 width、height 不是 CSS 屬性", () => {
  it("有樣式表時 <use> 的 width 寫成屬性（style 裡的 Chrome 不認）；x 照樣寫進 style", () => {
    const sheet = `<style>use { stroke: red }</style>`;
    expect(tag(`${sheet}<use href="#s" width="10">${discrete("width", "10;50")}</use>`, 1.5, "use")).toBe(`<use href="#s" width="50">`);
    expect(tag(`${sheet}<use href="#s">${discrete("x", "0;30")}</use>`, 1.5, "use")).toBe(`<use href="#s" style="x: 30">`);
  });
});
