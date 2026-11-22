// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 34 輪審查（docs/review/mixed-shapes.md §43）。手寫的 SMIL（預期值都在 Chrome 實測過）：
 * 1. 有樣式表時巢狀 <svg> 的寬度只寫進 style，裡面的內容被舊的寬度裁掉 → 巢狀 <svg> 的 x、y、width、height 照屬性（CSS_MAPPED）
 * 2. points="inherit" 蓋掉原本的座標 → 有對應 CSS 屬性的才認 inherit（字串型別的照字面）
 * 3. font: 10px serif; font-size: 16px 的原本的值被當成不知道 → 照宣告的順序選生效的（winningDecl），
 *    生效的是簡寫時從簡寫拆出來（shorthandValue）
 * 4. 路徑的 M10. 10 算合法 → 小數點後面一定要有數字
 * 5. rgb(0, 0 0) 算合法 → 顏色照 CSS Color 4 的文法（逗號、空白、斜線不能混用）
 * 6. calc(30px + 10px) 讓整組動畫沒有作用 → 一個長度可以是數學函式（mathType）
 * 另外：漸層 stop 的 offset 只認數字（50% 不合法）；calc 照長度的次方算（calc(10px / 2px) 是純數字）
 */
import { describe, expect, it } from "vitest";
import { mathType } from "./cssCalc";
import { parseCssColor } from "./cssColor";
import { shorthandValue, winningDecl } from "./cssStyle";
import { pathNumbers } from "./pathData";
import { svgAt } from "./svgAt";

const NS = `xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"`;
const at = (body: string, t: number) => svgAt(`<svg ${NS}>${body}</svg>`, t, { prune: false }).replace(/^<svg[^>]*>|<\/svg>$/g, "");
const tag = (body: string, t: number, name: string) => new RegExp(`<${name}\\b[^>]*>`).exec(at(body, t))?.[0] ?? "";
const discrete = (name: string, values: string, extra = "") => `<animate ${extra}attributeName="${name}" values="${values}" calcMode="discrete" dur="2s"/>`;

describe("1. 巢狀 <svg> 的位置、大小照屬性", () => {
  const sheet = `<style>svg svg { stroke: none }</style>`;

  it("檢查者的例子：有樣式表時寬度寫成屬性（Chrome 的裁切照屬性，style 裡的沒有作用）", () => {
    expect(tag(`${sheet}<svg width="10" height="10">${discrete("width", "10;30")}<rect width="50" height="10"/></svg>`, 1.5, "svg")).toBe(`<svg width="30" height="10">`);
  });

  it("x、height 也是；attributeType=\"CSS\" 照樣有作用（Chromium 有對應的 CSS 屬性）", () => {
    expect(tag(`${sheet}<svg x="0" width="10" height="10">${discrete("x", "0;50")}</svg>`, 1.5, "svg")).toBe(`<svg x="50" width="10" height="10">`);
    expect(tag(`${sheet}<svg width="10" height="10">${discrete("height", "10;30", 'attributeType="CSS" ')}</svg>`, 1.5, "svg")).toBe(`<svg width="10" height="30">`);
  });
});

describe("2. 有對應 CSS 屬性的才認 inherit", () => {
  it("檢查者的例子：points=\"inherit\"：沒有作用（<set>、values 都是）", () => {
    expect(tag(`<polygon points="0,0 9,0 9,9"><set attributeName="points" to="inherit"/></polygon>`, 1, "polygon")).toBe(`<polygon points="0,0 9,0 9,9">`);
    expect(tag(`<polygon points="0,0 9,0 9,9">${discrete("points", "0,0 30,0 30,30;inherit")}</polygon>`, 0.5, "polygon")).toBe(`<polygon points="0,0 9,0 9,9">`);
  });

  it("直線的 x1、stdDeviation、漸層的 offset 也不行；fill、opacity、矩形的 x、路徑的 d 可以；分大小寫", () => {
    expect(tag(`<line x1="3">${discrete("x1", "10;inherit")}</line>`, 0.5, "line")).toBe(`<line x1="3">`);
    expect(tag(`<feGaussianBlur>${discrete("stdDeviation", "3;inherit")}</feGaussianBlur>`, 0.5, "feGaussianBlur")).toBe(`<feGaussianBlur>`);
    expect(tag(`<stop offset="0.2">${discrete("offset", "0.7;inherit")}</stop>`, 0.5, "stop")).toBe(`<stop offset="0.2">`);
    for (const [el, name, v] of [
      ["rect", "fill", "green"],
      ["rect", "opacity", "0.6"],
      ["rect", "x", "10"],
      ["path", "d", "M0 0 L9 9"],
    ])
      expect(tag(`<${el}>${discrete(name, `${v};inherit`)}</${el}>`, 1.5, el)).toBe(`<${el} ${name}="inherit">`);
    expect(tag(`<rect x="3">${discrete("x", "10;INHERIT")}</rect>`, 0.5, "rect")).toBe(`<rect x="3">`);
  });

  it("字串型別的照字面（class=\"inherit\"）", () => {
    expect(tag(`<rect>${discrete("class", "a;inherit")}</rect>`, 1.5, "rect")).toBe(`<rect class="inherit">`);
  });
});

describe("3. style 裡的簡寫和完整的名稱照順序比", () => {
  const text = (style: string, anim: string, t: number) => tag(`<text style="${style}">${anim}A</text>`, t, "text");
  const to = (name: string, v: string) => `<animate attributeName="${name}" to="${v}" dur="2s"/>`;

  it("檢查者的例子：font: 10px serif; font-size: 16px + to=\"32px\"：從 16px 開始，1 秒時 24px", () => {
    expect(text("font: 10px serif; font-size: 16px", to("font-size", "32px"), 1)).toBe(`<text style="font: 10px serif; font-size: 24px">`);
  });

  it("後面的是簡寫時從簡寫拆出來（10px → 20px）；前面是 !important 的完整名稱時動畫沒有作用", () => {
    expect(text("font-size: 16px; font: 10px serif", to("font-size", "30px"), 1)).toBe(`<text style="font: 10px serif; font-size: 20px">`);
    expect(text("font-size: 16px !important; font: 10px serif", `<animate attributeName="font-size" values="10px;30px" dur="2s"/>`, 1)).toBe(`<text style="font-size: 16px !important; font: 10px serif">`);
    expect(tag(`<rect style="all: initial; opacity: 0.2">${to("opacity", "1")}</rect>`, 1, "rect")).toBe(`<rect style="all: initial; opacity: 0.6">`);
  });

  it("簡寫沒寫的是 normal（字型粗細從 normal 開始）、字型名稱是最後的部分；系統字型拆不出來（沒有作用）", () => {
    expect(text("font: 10px serif", to("font-weight", "900"), 0.5)).toBe(`<text style="font: 10px serif; font-weight: normal">`);
    expect(text("font: 10px serif", to("font-family", "monospace"), 0.5)).toBe(`<text style="font: 10px serif; font-family: serif">`);
    expect(text("font: caption", to("font-size", "30px"), 1)).toBe(`<text style="font: caption">`);
  });

  it("shorthandValue、winningDecl", () => {
    const font = (v: string, name: string) => shorthandValue("font", v, name);
    expect(["font-style", "font-weight", "font-size", "font-variant", "font-family"].map((n) => font("italic bold 10px/2 serif", n))).toEqual(["italic", "bold", "10px", "normal", "serif"]);
    expect([font('700 10px "Times New Roman", serif', "font-family"), font("caption", "font-size"), font("calc(5px + 5px) serif", "font-size")]).toEqual(['"Times New Roman", serif', null, null]);
    expect([shorthandValue("marker", "url(#a)", "marker-end"), shorthandValue("all", "initial", "opacity")]).toEqual(["url(#a)", null]);
    const names = ["font-size", "font"];
    expect(winningDecl("font: 10px serif; font-size: 16px", names)).toEqual({ name: "font-size", value: "16px", important: false });
    expect(winningDecl("font-size: 16px; font: 10px serif", names)?.name).toBe("font");
    expect(winningDecl("font-size: 16px !important; font: 10px serif", names)).toEqual({ name: "font-size", value: "16px", important: true });
    expect([winningDecl("color: red", names), winningDecl("a: (", names)]).toEqual([undefined, null]);
  });
});

describe("4. 路徑的數字：小數點後面一定要有數字", () => {
  it("檢查者的例子：M10. 10 不合法，整組動畫沒有作用；10.5.5 是 10.5 和 .5", () => {
    expect(tag(`<path d="M0 0 L5 5">${discrete("d", "M0 0 L30 30;M10. 10 L30 30")}</path>`, 0.5, "path")).toBe(`<path d="M0 0 L5 5">`);
    expect(pathNumbers("M10. 10")).toBeNull();
    expect(pathNumbers("M10.5.5")?.length).toBe(2);
  });
});

describe("5. 顏色照 CSS Color 4 的文法", () => {
  it("檢查者的例子：rgb(0, 0 0)（逗號和空白混用）不合法：整組動畫沒有作用，維持藍色", () => {
    expect(tag(`<rect fill="blue">${discrete("fill", "red;rgb(0, 0 0)")}</rect>`, 0.5, "rect")).toBe(`<rect fill="blue">`);
  });

  it("parseCssColor：舊的寫法（逗號）、新的寫法（空白、斜線）", () => {
    const ok = ["rgb(0,0,0)", "rgb( 0 , 0 , 0 )", "rgb(0% 0 0)", "rgb(none 0 0)", "rgba(0 0 0)", "hsl(0, 0%, 0%)", "hsl(0 0 0)", "hsl(0deg, 0%, 0%)", "hsl(0turn 0% 0% / 1)", "hsl(0grad 0% 0%)", "hsl(none 0% 0%)"];
    for (const c of ok) expect(parseCssColor(c), c).toEqual({ alpha: 1 });
    expect(["rgb(0 0 0 / 50%)", "rgb(0, 0, 0, 0.5)", "rgba(0,0,0,50%)", "rgb(0 0 0/50%)", "hsla(0 0% 0% / 0.5)"].map((c) => parseCssColor(c)?.alpha)).toEqual([0.5, 0.5, 0.5, 0.5, 0.5]);
    const bad = ["rgb(0, 0 0)", "rgb(0 0 0 0.5)", "rgb(0, 0, 0 / 0.5)", "rgb(0%, 0, 0)", "rgb(none, 0, 0)", "rgb(0,0,0,)", "rgb(5., 0, 0)", "hsl(0, 0, 0)", "hsl(0px, 0%, 0%)", "rgb(0 0 0 / )", "rgb(0,0)"];
    for (const c of bad) expect(parseCssColor(c), c).toBeNull();
  });
});

describe("6. 一個長度可以是數學函式", () => {
  it("檢查者的例子：values=\"10;calc(30px + 10px)\"：前半段 x=10、後半段照寫（屬性也認得 calc）", () => {
    expect([0.5, 1.5].map((t) => tag(`<rect x="50">${discrete("x", "10;calc(30px + 10px)")}</rect>`, t, "rect"))).toEqual([`<rect x="10">`, `<rect x="calc(30px + 10px)">`]);
  });

  it("清單、數字不行（stroke-dasharray、opacity）", () => {
    expect(tag(`<rect>${discrete("stroke-dasharray", "2;calc(1px + 2px) 4")}</rect>`, 0.5, "rect")).toBe(`<rect>`);
    expect(tag(`<rect>${discrete("opacity", "0.6;calc(0.1 + 0.2)")}</rect>`, 0.5, "rect")).toBe(`<rect>`);
  });

  it("mathType：+、- 前後要空白；型別照長度的次方算（calc(10px * 2px / 1px) 是長度、calc(10px / 2px) 是純數字）", () => {
    const length = ["calc(30px + 10px)", "calc(2 * 10px)", "calc(50% - 5px)", "CALC(10px)", "calc( 10px )", "min(1px, 2px)", "clamp(1px, 5px, 9px)", "calc(10px - -5px)", "calc(+5px)", "calc(10px * 2px / 1px)", "calc(1e1px)"];
    for (const v of length) expect(mathType(v), v).toBe("length");
    for (const v of ["calc(5)", "calc(10px / 2px)", "min(10px / 2px, 3)", "calc(10 * 2)"]) expect(mathType(v), v).toBe("number");
    expect(mathType("calc(10px - (5px))")).toBe("length");
    const bad = ["calc(30px+10px)", "calc(10px -5px)", "calc(10px -(5px))", "calc(10px- 5px)", "calc(10px +(5px))", "calc(10px * 2px)", "calc(-(5px))", "calc(5px + 2)", "calc(5deg)", "calc()", "calc(1px, 2px)", "clamp(1px, 5px)", "calc(2 / 1px)", "min(1px, 2)", "calc(10px)px", "10px"];
    for (const v of bad) expect(mathType(v), v).toBeNull();
  });
});

describe("另外：漸層 stop 的 offset 只認數字", () => {
  it("50%、5px 不合法（Chrome 實測）；.5、1e-1 可以", () => {
    const stop = (v: string) => tag(`<stop offset="0.2">${discrete("offset", `0.7;${v}`)}</stop>`, 1.5, "stop");
    expect([stop("50%"), stop("5px")]).toEqual([`<stop offset="0.2">`, `<stop offset="0.2">`]);
    expect([stop(".5"), stop("1e-1")]).toEqual([`<stop offset=".5">`, `<stop offset="1e-1">`]);
  });
});
