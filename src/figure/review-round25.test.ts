// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 25 輪審查（docs/review/mixed-shapes.md §34）。手寫或編輯過的動畫 SVG：
 * 1. 原圖的 <style> 套到四格的外框、別格 → 每一格是獨立的 SVG 文件（<image>），樣式只在那一格裡
 * 2. 四格接回取樣前的根節點 → 每一格就是那個時間取樣出來的整份（根節點用那時候的值）
 * 3. 判斷外框效果時讀到被 CSS 蓋掉的 clip-path="none" → 照生效的值（style 蓋過屬性、後面的蓋前面的、!important 優先）
 * 4. url( #id ) 有空白時引用沒有跟著改名 → 找引用和改名共用同一個規則
 */
import { describe, expect, it } from "vitest";
import { animationStrip, suffixIds } from "./animate";
import { styleDecls } from "./cssStyle";
import { svgAt } from "./svgAt";
import { renameUrlRefs, soleUrlRefId, urlRefIds } from "./svgTokens";
import { stripFrames } from "./testing";

const head = (extra = "") => `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100" data-wb-anim="2"${extra}>`;
const dot = `<circle r="3"><animate attributeName="cx" values="0;200" dur="2s" repeatCount="indefinite"/></circle>`;

describe("1. 每一格是獨立的 SVG 文件", () => {
  it("檢查者的例子：原圖的 <style> 只在那一格的文件裡，四格的外框、白底不在任何一格裡", () => {
    const svg = `${head()}<style>rect { fill: red }</style><circle cx="100" cy="50" r="20" fill="#00f"/>${dot}</svg>`;
    const strip = animationStrip(svg)!.svg;
    expect(strip).not.toContain("<style");
    expect(strip.match(/<image /g)?.length).toBe(4);
    for (const f of stripFrames(strip)) expect(f).toContain("<style>rect { fill: red }</style>");
    // 四格自己的矩形（白底、每一格的框線）在外面
    expect(strip).toMatch(/^<svg [^>]*>\n<rect x="0" y="0" [^>]*fill="#ffffff"\/>/);
  });

  it("每一格的文件：中文、跳脫字元照原樣（UTF-8 的 base64）", () => {
    const svg = `${head()}<text x="5" y="20">中文 &amp; x² &lt;</text>${dot}</svg>`;
    expect(stripFrames(animationStrip(svg)!.svg)[0]).toContain(`<text x="5" y="20">中文 &amp; x² &lt;</text>`);
  });
});

describe("2. 根節點用那個時間的值", () => {
  it("檢查者的例子：根節點的 opacity 從 0 切到 1：切換之後的那一格是 1，之前是 0", () => {
    const svg = `${head(' opacity="0"')}<animate attributeName="opacity" values="0;1" keyTimes="0;0.25" calcMode="discrete" dur="2s" repeatCount="indefinite"/><rect width="40" height="40"/>${dot}</svg>`;
    const [before, after] = stripFrames(animationStrip(svg, { times: [0, 1] })!.svg);
    expect(before).toMatch(/^<svg [^>]*opacity="0"/);
    expect(after).toMatch(/^<svg [^>]*opacity="1"/);
  });

  it("根節點拿掉我們自己的標記（data-wb-anim、舊版的 data-wb-frames），其他 data-* 照舊", () => {
    const svg = `${head(' data-wb-frames="9" data-note="x"')}${dot}</svg>`;
    const [f] = stripFrames(animationStrip(svg)!.svg);
    expect(f).not.toMatch(/data-wb-/);
    expect(f).toMatch(/^<svg [^>]*data-note="x"/);
  });
});

describe("3. 外框效果照生效的 CSS 值", () => {
  const inner = `<rect width="1"/><rect visibility="hidden" width="9"/>`;
  const svg = (attrs: string) => `<svg><defs><clipPath id="box" clipPathUnits="objectBoundingBox"><rect width="1" height="1"/></clipPath></defs><g ${attrs}>${inner}</g></svg>`;
  const kept = `${inner}</g>`;
  const pruned = `<rect width="1"/></g>`;

  it("檢查者的例子：clip-path=\"none\" 被 style 蓋掉；style 裡前面的 none 被後面的蓋掉：留著", () => {
    expect(svgAt(svg(`clip-path="none" style="clip-path: url(#box)"`), 0)).toContain(kept);
    expect(svgAt(svg(`style="clip-path: none; clip-path: url(#box)"`), 0)).toContain(kept);
  });

  it("反過來：生效的是 none 時照樣拿掉；!important 優先", () => {
    expect(svgAt(svg(`clip-path="url(#box)" style="clip-path: none"`), 0)).toContain(pruned);
    expect(svgAt(svg(`style="clip-path: url(#box); clip-path: none"`), 0)).toContain(pruned);
    expect(svgAt(svg(`style="clip-path: url(#box) !important; clip-path: none"`), 0)).toContain(kept);
    expect(svgAt(svg(`style="clip-path: none !important; clip-path: url(#box)"`), 0)).toContain(pruned);
  });

  it("mask-*、-webkit-mask、-webkit-clip-path、transform-box（view-box 以外）也算；拆不開的 style 不猜", () => {
    for (const attrs of [`style="mask-image: url(#m)"`, `style="-webkit-mask: url(#m)"`, `style="-webkit-clip-path: inset(0 50% 0 0)"`, `style="transform-box: fill-box"`, `style="clip-path: url(#box"`, `style="/* x */ fill: red"`])
      expect(svgAt(svg(attrs), 0)).toContain(kept);
    for (const attrs of [`style="transform-box: view-box"`, `style="mask-image: none"`, `style="fill: red"`]) expect(svgAt(svg(attrs), 0)).toContain(pruned);
  });

  it("styleDecls：後面的蓋前面的、!important 優先、名稱不分大小寫；括號、引號裡的分號不算分隔", () => {
    expect(styleDecls(`A: 1; a: 2 ; b: url("x;y"); c: url(data:image/png;base64,AA) ; d: 3 !important; d: 4`)).toEqual(
      new Map([
        ["a", "2"],
        ["b", `url("x;y")`],
        ["c", "url(data:image/png;base64,AA)"],
        ["d", "3"],
      ]),
    );
    for (const bad of [`a: (1`, `a: "x`, `a: 1)`, `oops`, `a: 1 /* c */`, `a: \\31`]) expect(styleDecls(bad)).toBeNull();
    expect(styleDecls(``)).toEqual(new Map());
  });
});

describe("4. url(#id) 的寫法各處共用", () => {
  it("括號裡有空白、引號都認得", () => {
    expect(urlRefIds(`url(#a) url( #b ) url('#c') url( "#d" ) url(#e')`)).toEqual(["a", "b", "c", "d"]);
    expect(soleUrlRefId(` url( '#a' ) `)).toBe("a");
    expect(soleUrlRefId(`url(#a) url(#b)`)).toBeUndefined();
    expect(renameUrlRefs(`fill="url( #a )" stroke="url('#b')" mask="url(#c)"`, (id) => (id === "c" ? undefined : `${id}-1`))).toBe(`fill="url( #a-1 )" stroke="url('#b-1')" mask="url(#c)"`);
  });

  it("檢查者的例子：suffixIds 也改 url( #red ) 的引用", () => {
    expect(suffixIds(`<linearGradient id="red"/><rect fill="url( #red )"/><rect fill="url('#red')"/>`, 2)).toBe(`<linearGradient id="red-2"/><rect fill="url( #red-2 )"/><rect fill="url('#red-2')"/>`);
  });

  it("檢查者的例子：四格裡每一格照原樣（不用改名），url( #red ) 指到那一格自己的漸層", () => {
    const svg = `${head()}<defs><linearGradient id="red"><stop offset="0" stop-color="#f00"/></linearGradient></defs><rect width="40" height="40" fill="url( #red )"/>${dot}</svg>`;
    for (const f of stripFrames(animationStrip(svg)!.svg)) {
      expect(f).toContain(`fill="url( #red )"`);
      expect(f).toContain(`<linearGradient id="red">`);
    }
  });

  it("拿掉看不到的分支時，url( #id ) 引用的定義也留著", () => {
    const svg = `<svg><g visibility="hidden"><linearGradient id="g"/><rect/></g><rect fill="url( 'g' )"/><rect fill="url( '#g' )"/></svg>`;
    expect(svgAt(svg, 0)).toBe(`<svg><g visibility="hidden"><linearGradient id="g"/></g><rect fill="url( 'g' )"/><rect fill="url( '#g' )"/></svg>`);
  });
});
