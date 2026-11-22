// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 26 輪審查（docs/review/mixed-shapes.md §35）。手寫 SVG：
 * 1. style 裡大寫的 DISPLAY、VISIBILITY 沒認出來，看得到的元素被刪掉 → display、visibility 照 styleDecls 生效的值
 * 2. 空的 CSS 宣告（clip-path: ）蓋掉有效的裁切 → 空宣告不算
 * 3. 3in × 1in 的圖排成 viewBox 的比例 → 共用的 svgIntrinsicSize（絕對長度單位、只有寬或高時照 viewBox 的比例）
 * 另外：單引號的屬性、等號旁的空白、引號裡的 > 原本在取樣後整個不見；大寫的 URL(#id) 原本找不到引用
 */
import { describe, expect, it } from "vitest";
import { withPixelSize } from "../export/render";
import { animationStrip, suffixIds } from "./animate";
import { inlineAnimation } from "./animPlayer";
import { imageNaturalSize } from "./browser";
import { styleDecls } from "./cssStyle";
import { svgAt } from "./svgAt";
import { absoluteLengthPx, svgIntrinsicSize, svgTextSize } from "./svgSize";
import { urlRefIds } from "./svgTokens";
import { stripFrames } from "./testing";

describe("1. display、visibility 照生效的值（名稱、關鍵字不分大小寫）", () => {
  it("檢查者的例子：display=\"none\" style=\"DISPLAY: inline\"、visibility=\"hidden\" style=\"VISIBILITY: visible\"：留著", () => {
    const svg = `<svg><rect id="a" display="none" style="DISPLAY: inline"/><rect id="b" visibility="hidden" style="VISIBILITY: visible"/></svg>`;
    expect(svgAt(svg, 0)).toBe(svg);
  });

  it("反過來：生效的是 none、hidden 時照樣拿掉（大寫的值、屬性、!important 也一樣）", () => {
    for (const attrs of [`style="DISPLAY: NONE"`, `style="Visibility: Hidden"`, `display="NONE"`, `visibility="COLLAPSE"`, `style="display: none !important; display: inline"`, `display="inline" style="display: none"`])
      expect(svgAt(`<svg><rect id="keep"/><rect ${attrs}/></svg>`, 0)).toBe(`<svg><rect id="keep"/></svg>`);
  });

  it("visibility 的值：inherit、unset 照上一層，initial 是 visible，看不懂的當作 visible（不猜）", () => {
    const inHidden = (v: string) => svgAt(`<svg><g visibility="hidden"><rect id="r" style="visibility: ${v}"/></g></svg>`, 0).includes(`id="r"`);
    expect(["inherit", "unset", "revert"].map(inHidden)).toEqual([false, false, false]);
    expect(["initial", "VISIBLE", "var(--v)"].map(inHidden)).toEqual([true, true, true]);
    // style 拆不開（有註解）：不猜，當作看得到
    expect(inHidden("visible /* ? */")).toBe(true);
  });

  it("<use> 引用的內容裡用 style 寫大寫的 VISIBILITY：複製後可能看得到，留著", () => {
    const svg = `<svg><g visibility="hidden"><use href="#S"/></g><defs><rect id="S" style="VISIBILITY: visible"/></defs></svg>`;
    expect(svgAt(svg, 0)).toBe(svg);
  });
});

describe("2. 空的 CSS 宣告不算", () => {
  const inner = `<rect width="1"/><rect visibility="hidden" width="9"/>`;
  const svg = (attrs: string) => `<svg><defs><clipPath id="box" clipPathUnits="objectBoundingBox"><rect width="1" height="1"/></clipPath></defs><g ${attrs}>${inner}</g></svg>`;

  it("檢查者的例子：clip-path=\"url(#box)\" style=\"clip-path: \"；有效的裁切後面接空值：裁切還在，裡面 hidden 的留著", () => {
    for (const attrs of [`clip-path="url(#box)" style="clip-path: "`, `style="clip-path: url(#box); clip-path:"`, `style="clip-path: url(#box); clip-path: !important"`])
      expect(svgAt(svg(attrs), 0)).toContain(`${inner}</g>`);
  });

  it("關鍵字不分大小寫：clip-path: NONE、transform-box: VIEW-BOX 照樣拿掉", () => {
    for (const attrs of [`clip-path="url(#box)" style="clip-path: NONE"`, `style="transform-box: VIEW-BOX"`, `filter="None"`]) expect(svgAt(svg(attrs), 0)).toContain(`<rect width="1"/></g>`);
  });

  it("styleDecls：空的值、空的名稱都略過", () => {
    expect(styleDecls(`a: ; b: 1; : 2; c: !important`)).toEqual(new Map([["b", "1"]]));
  });
});

describe("3. 圖檔的大小照 <img> 的規則", () => {
  it("absoluteLengthPx：絕對長度單位（不分大小寫）；相對長度、0、負數、數字和單位之間有空白：看不出來", () => {
    expect(["3in", "1IN", "2.54cm", "25.4mm", "101.6Q", "72pt", "6pc", "96px", "96", "+96", ".5in", "1e1"].map(absoluteLengthPx)).toEqual([288, 96, 96, 96, 96, 96, 96, 96, 96, 96, 48, 10]);
    for (const v of ["100%", "2em", "3 in", "0", "-1", "", "abc", null, undefined]) expect(absoluteLengthPx(v)).toBeNull();
  });

  it("svgIntrinsicSize：兩個都有、只有一個照 viewBox 的比例、都沒有用 viewBox、再不行用 fallback", () => {
    const fb = { width: 480, height: 360 };
    expect(svgIntrinsicSize({ width: "3in", height: "1in", viewBox: "0 0 100 100" }, fb)).toEqual({ width: 288, height: 96 });
    expect(svgIntrinsicSize({ width: "2in", viewBox: "0 0 200 100" }, fb)).toEqual({ width: 192, height: 96 });
    expect(svgIntrinsicSize({ height: "1in", width: "100%", viewBox: "0,0,200,100" }, fb)).toEqual({ width: 192, height: 96 });
    expect(svgIntrinsicSize({ viewBox: "-5 -5 30 20" }, fb)).toEqual({ width: 30, height: 20 });
    expect(svgIntrinsicSize({ width: "50", viewBox: "0 0 0 10" }, fb)).toEqual({ width: 50, height: 360 });
    expect(svgIntrinsicSize({}, fb)).toEqual(fb);
  });

  it("svgTextSize：單引號、前面的屬性值裡有 >", () => {
    expect(svgTextSize(`<?xml version="1.0"?><svg title="a>b" width='3in' height = '1in'><rect/></svg>`, { width: 1, height: 1 })).toEqual({ width: 288, height: 96 });
  });

  it("檢查者的例子：3in × 1in、viewBox 0 0 100 100 的動畫：四格每一格 288 × 96", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="3in" height="1in" viewBox="0 0 100 100" data-wb-anim="2"><circle r="3"><animate attributeName="cx" values="0;100" dur="2s" repeatCount="indefinite"/></circle></svg>`;
    const strip = animationStrip(svg)!;
    expect(strip.svg.match(/<image x="[^"]*" y="[^"]*" width="([^"]*)" height="([^"]*)"/)!.slice(1)).toEqual(["288", "96"]);
    expect(strip.width).toBe(10 * 2 + 4 * 288 + 3 * 12);
  });

  it("同一個規則用在轉 PNG 以外的地方：圖片原始尺寸、白板播放、匯出時寫成像素", async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="3in" height="1in" viewBox="0 0 100 100" data-wb-anim="2"><rect width="5" height="5"/></svg>`;
    expect(await imageNaturalSize(`data:image/svg+xml;base64,${btoa(svg)}`)).toEqual({ width: 288, height: 96 });
    expect(inlineAnimation(svg)!.style.aspectRatio).toBe("288 / 96");
    expect(withPixelSize(svg)).toMatch(/^<svg width="288" height="96" /);
    // mermaid：width="100%" 加 viewBox（和以前一樣用 viewBox 的大小）
    expect(withPixelSize(`<svg width="100%" viewBox="0 0 812 300" style="max-width: 812px;"><g/></svg>`)).toMatch(/^<svg width="812" height="300" /);
  });
});

describe("另外：手寫 SVG 的屬性寫法、大寫的 URL(#id)", () => {
  it("單引號、等號旁的空白、引號裡的 >：取樣後屬性都還在（單引號裡的 \" 換成 &quot;）", () => {
    const svg = `<svg><rect x='10' fill='#f00' title="a>b" y = "5" data-q='say "hi"'/></svg>`;
    expect(svgAt(svg, 0)).toBe(`<svg><rect x="10" fill="#f00" title="a>b" y="5" data-q="say &quot;hi&quot;"/></svg>`);
    const animated = `<svg><rect width='5' height='5'><animate attributeName='x' values='0;10' dur='2s' fill='freeze'/></rect></svg>`;
    expect(svgAt(animated, 1)).toBe(`<svg><rect width="5" height="5" x="5"></rect></svg>`);
    // 單獨一個 <（不合法，但不能讓拆標籤出錯）照原樣
    expect(svgAt(`<svg><text>1 < 2</text></svg>`, 0)).toBe(`<svg><text>1 < 2</text></svg>`);
  });

  it("<?xml?>、<!DOCTYPE>、註解照原樣（裡面的 < 不會被當成標籤）", () => {
    const svg = `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><!-- c --><svg><rect/></svg>`;
    expect(svgAt(svg, 0)).toBe(svg);
    const tricky = `<?pi a<b?><!DOCTYPE svg [ <!ENTITY e "<b>"> ]><svg><rect/></svg>`;
    expect(svgAt(tricky, 0)).toBe(tricky);
  });

  it("大寫的 URL(#id)：找引用、改名都認得；被引用的定義在看不到的分支裡也留著", () => {
    expect(urlRefIds(`URL(#a) Url( '#b' ) url(#c)`)).toEqual(["a", "b", "c"]);
    expect(suffixIds(`<linearGradient id="g"/><rect fill="URL(#g)"/>`, 1)).toBe(`<linearGradient id="g-1"/><rect fill="URL(#g-1)"/>`);
    const svg = `<svg><g visibility="hidden"><linearGradient id="g"/><rect/></g><rect fill="URL(#g)"/></svg>`;
    expect(svgAt(svg, 0)).toBe(`<svg><g visibility="hidden"><linearGradient id="g"/></g><rect fill="URL(#g)"/></svg>`);
  });

  it("四格裡：單引號的手寫動畫每一格的屬性都還在", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" data-wb-anim="2"><rect x='10' y='10' width='40' height='40' fill='#ff0000'/></svg>`;
    for (const f of stripFrames(animationStrip(svg)!.svg)) expect(f).toContain(`<rect x="10" y="10" width="40" height="40" fill="#ff0000"/>`);
  });
});
