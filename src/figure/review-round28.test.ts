// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 28 輪審查（docs/review/mixed-shapes.md §37）。手寫或編輯過的 SVG：
 * 1. XML 字元參照（values="0&#59;60"、href="&#35;tile"）照原樣的文字取樣 → 先解開再判斷，算出來的值再編碼
 * 2. 匯出時根節點的 max-width 讓整個 style 被拿掉 → 只拿掉 max-width 的宣告（withoutStyleProps）
 * 3. 有命名空間前綴的 <v:svg>、<v:animate> 認不出來 → 照命名空間認元素（isSvgRoot、svgAt 的 scope）
 * 4. 只有 metadata 記動畫設定時，拿掉 metadata 才算秒數 → 先算秒數再拿掉
 * 另外：SMIL 取樣照瀏覽器的規則（smil.ts：fill、from/to、時間單位、begin、repeatCount、<set>、不合法的 keyTimes），
 * 不支援的動畫元素、寫法拿掉，每一格一定是靜態的
 */
import { describe, expect, it } from "vitest";
import { withPixelSize } from "../export/render";
import { animationStrip, figureAnimationSeconds, isAnimatedFigure, stillFigureSvg } from "./animate";
import { withoutStyleProps } from "./cssStyle";
import { clockSeconds } from "./smil";
import { svgAt } from "./svgAt";
import { wrapFigure } from "./svgFile";
import { svgTextSize } from "./svgSize";
import { isSvgRoot, rootTag, xmlDecode, xmlEncode } from "./svgTokens";
import { stripFrames } from "./testing";

const SVG = `xmlns="http://www.w3.org/2000/svg"`;
const parses = (s: string) => new DOMParser().parseFromString(s, "image/svg+xml").getElementsByTagName("parsererror").length === 0;
/** <rect x="5"> 加上動畫，時間 t 的 x（沒有寫 x 時是原本的 5） */
const xAt = (anim: string, t: number) => {
  const out = svgAt(`<svg ${SVG}><rect x="5" width="10" height="10">${anim}</rect></svg>`, t);
  expect(out).not.toMatch(/<(\w+:)?(animate|set|animateTransform|animateMotion)\b/);
  return Number(/<rect[^>]* x="([^"]*)"/.exec(out)?.[1] ?? NaN);
};

describe("1. XML 字元參照", () => {
  it("檢查者的例子：values=\"0&#59;60\" 是 0 和 60：1 秒時 x 是 30，輸出是合法的 XML", () => {
    const svg = `<svg ${SVG} width="100" height="50" data-wb-anim="2"><rect width="10" height="10"><animate attributeName="x" values="0&#59;60" dur="2s" fill="freeze"/></rect></svg>`;
    const out = svgAt(svg, 1);
    expect(out).toContain(`<rect width="10" height="10" x="30">`);
    expect(parses(out)).toBe(true);
  });

  it("檢查者的例子：href=\"&#35;tile\" 是 #tile：被引用的元素留著（原樣的文字照舊）", () => {
    const svg = `<svg ${SVG}><g visibility="hidden"><rect id="tile" width="40" height="40"/><rect id="other"/></g><use href="&#35;tile"/></svg>`;
    expect(svgAt(svg, 0)).toBe(`<svg ${SVG}><g visibility="hidden"><rect id="tile" width="40" height="40"/></g><use href="&#35;tile"/></svg>`);
  });

  it("算出來的值再編碼（&、<、\"）；沒動到的屬性照原樣", () => {
    const svg = `<svg><rect data-a="x &amp; y" data-b="1"><set attributeName="data-b" to="a&amp;b&lt;&quot;c"/></rect></svg>`;
    expect(svgAt(svg, 0)).toBe(`<svg><rect data-a="x &amp; y" data-b="a&amp;b&lt;&quot;c"></rect></svg>`);
  });

  it("xmlDecode、xmlEncode", () => {
    expect(xmlDecode(`0&#59;1&#x3B;2 &amp;&lt;&gt;&quot;&apos; &foo; &#0; a\tb\nc`)).toBe(`0;1;2 &<>"' &foo; &#0; a b c`);
    expect(xmlEncode(`a&b<c"d'e>`)).toBe(`a&amp;b&lt;c&quot;d'e>`);
  });
});

describe("2. 匯出時只拿掉 max-width", () => {
  it("檢查者的例子：style=\"max-width: 600px; fill: red\"：fill 留著", () => {
    expect(withPixelSize(`<svg ${SVG} width="40" height="40" style="max-width: 600px; fill: red"><rect/></svg>`)).toBe(`<svg width="40" height="40" ${SVG} style="fill: red"><rect/></svg>`);
  });

  it("只有 max-width 時整個 style 拿掉；拆不開的 style 照原樣；值裡的字元參照照規則編碼", () => {
    expect(withPixelSize(`<svg ${SVG} width="4" height="4" style="MAX-WIDTH: 1px"/>`)).toBe(`<svg width="4" height="4" ${SVG}/>`);
    expect(withPixelSize(`<svg ${SVG} width="4" height="4" style="max-width: 1px /* x */"/>`)).toBe(`<svg width="4" height="4" ${SVG} style="max-width: 1px /* x */"/>`);
    expect(withPixelSize(`<svg ${SVG} width="4" height="4" style="font-family: &quot;A&amp;B&quot;; max-width: 1px"/>`)).toBe(`<svg width="4" height="4" ${SVG} style="font-family: &quot;A&amp;B&quot;"/>`);
  });

  it("withoutStyleProps", () => {
    expect(withoutStyleProps(` max-width:1px ;fill: red; background: url("a;b") `, ["max-width"])).toBe(`fill: red; background: url("a;b")`);
    expect(withoutStyleProps(`a: (1`, ["a"])).toBeNull();
  });
});

describe("3. 照命名空間認元素", () => {
  const v = `xmlns:v="http://www.w3.org/2000/svg"`;

  it("檢查者的例子：<v:svg>：大小 120 × 60、是動畫、四格照樣產生", () => {
    const svg = `<v:svg ${v} width="120" height="60" data-wb-anim="2"><v:rect width="10" height="10"><v:animate attributeName="x" values="0;60" dur="2s" fill="freeze"/></v:rect></v:svg>`;
    expect(svgTextSize(svg, { width: 480, height: 360 })).toEqual({ width: 120, height: 60 });
    expect(isAnimatedFigure(svg)).toBe(true);
    expect(figureAnimationSeconds(svg)).toBe(2);
    const frames = stripFrames(animationStrip(svg)!.svg);
    expect(frames[2]).toBe(`<v:svg ${v} width="120" height="60"><v:rect width="10" height="10" x="30"></v:rect></v:svg>`);
    expect(withPixelSize(svg)).toMatch(/^<v:svg width="120" height="60" xmlns:v=/);
  });

  it("檢查者的例子：只有子元素是 <v:animate>：照樣取樣、拿掉（1 秒時 x 是 30）", () => {
    const svg = `<svg ${SVG} ${v}><rect width="10" height="10"><v:animate attributeName="x" values="0;60" dur="2s" fill="freeze"/></rect></svg>`;
    expect(svgAt(svg, 1)).toBe(`<svg ${SVG} ${v}><rect width="10" height="10" x="30"></rect></svg>`);
  });

  it("別的命名空間的 animate、style 不是 SVG 的；xlink 命名空間的 href 用任何前綴都算", () => {
    const other = `<svg ${SVG} xmlns:o="urn:other"><rect width="1"><o:animate attributeName="x" values="0;60" dur="2s"/></rect></svg>`;
    expect(svgAt(other, 1)).toBe(other);
    const xl = `<svg ${SVG} xmlns:xl="http://www.w3.org/1999/xlink"><g display="none"><rect id="r"/><rect id="s"/></g><use xl:href="#r"/></svg>`;
    expect(svgAt(xl, 0)).toBe(`<svg ${SVG} xmlns:xl="http://www.w3.org/1999/xlink"><g display="none"><rect id="r"/></g><use xl:href="#r"/></svg>`);
    // 有 <v:style> 的檔案不拿掉看不到的分支
    const styled = `<svg ${SVG} ${v}><v:style>rect{}</v:style><g display="none"><rect/></g></svg>`;
    expect(svgAt(styled, 0)).toBe(styled);
  });

  it("isSvgRoot：照宣告；沒有宣告時沒有前綴的 svg 才算", () => {
    const yes = [`<svg/>`, `<svg ${SVG}/>`, `<v:svg ${v}/>`, `<svg xmlns="http&#58;//www.w3.org/2000/svg"/>`];
    const no = [`<svg xmlns="urn:other"/>`, `<v:svg/>`, `<v:svg xmlns:v="urn:other"/>`, `<g ${SVG}/>`];
    expect(yes.map((s) => isSvgRoot(rootTag(s)))).toEqual([true, true, true, true]);
    expect(no.map((s) => isSvgRoot(rootTag(s)))).toEqual([false, false, false, false]);
  });
});

describe("4. 只有 metadata 記動畫設定", () => {
  it("檢查者的例子：stillFigureSvg 照樣產生四格，每一格沒有 <animate>", () => {
    const plain = `<svg ${SVG} width="100" height="50"><rect width="10" height="10"><animate attributeName="x" values="0;60" dur="2s" repeatCount="indefinite"/></rect></svg>`;
    const file = wrapFigure(plain, { format: "wb-figure", version: 1, origin: "dsl", caption: "x", spec: { animation: { duration: 2 }, elements: [] }, createdBy: "agent", createdAt: "2026-11-22T00:00:00Z" });
    expect(isAnimatedFigure(file)).toBe(true);
    const frames = stripFrames(stillFigureSvg(file, { note: true }));
    expect(frames.length).toBe(4);
    expect(frames.map((f) => /x="([^"]*)"/.exec(f)?.[1])).toEqual(["0", "15", "30", "45"]);
    for (const f of frames) expect(f).not.toContain("<animate");
  });
});

describe("另外：SMIL 的取樣照瀏覽器的規則（Chrome 對照過）", () => {
  it("fill：沒寫時播完回到原本的值；freeze 停在最後；repeatCount 的次數（有小數時停在那個位置）", () => {
    expect([0.5, 1.5].map((t) => xAt(`<animate attributeName="x" values="0;60" dur="1s"/>`, t))).toEqual([30, 5]);
    expect([1.5, 2.5].map((t) => xAt(`<animate attributeName="x" values="0;60" dur="1s" repeatCount="2"/>`, t))).toEqual([30, 5]);
    expect(xAt(`<animate attributeName="x" values="0;60" dur="1s" repeatCount="2" fill="freeze"/>`, 2.5)).toBe(60);
    expect(xAt(`<animate attributeName="x" values="0;60" dur="1s" repeatCount="1.5" fill="freeze"/>`, 2.5)).toBe(30);
  });

  it("from、to；只有 to 時從原本的值開始；時間單位；begin", () => {
    expect(xAt(`<animate attributeName="x" from="0" to="60" dur="2s" fill="freeze"/>`, 1)).toBe(30);
    expect(xAt(`<animate attributeName="x" to="60" dur="2s" fill="freeze"/>`, 1)).toBe(32.5);
    expect(xAt(`<animate attributeName="x" values="0;60" dur="500ms" fill="freeze"/>`, 0.25)).toBe(30);
    expect(xAt(`<animate attributeName="x" values="0;60" dur="00:00:02" fill="freeze"/>`, 1)).toBe(30);
    expect([0.5, 2].map((t) => xAt(`<animate attributeName="x" values="0;60" begin="1s" dur="2s" fill="freeze"/>`, t))).toEqual([5, 30]);
    expect([0.25, 0.75, 1.75].map((t) => xAt(`<animate attributeName="x" values="0;60" begin="0.5s" dur="1s" repeatCount="indefinite"/>`, t))).toEqual([5, 15, 15]);
  });

  it("<animate> 沒寫 dur：一直停在第一個值；values、keyTimes 結尾多一個分號照樣算", () => {
    expect([0, 1, 5].map((t) => xAt(`<animate attributeName="x" values="10;60"/>`, t))).toEqual([10, 10, 10]);
    expect(xAt(`<animate attributeName="x" values="0;60;" keyTimes="0;1;" dur="2s" fill="freeze"/>`, 1)).toBe(30);
  });

  it("<set>：開始之後是 to；有 dur 時播完回到原本的值（freeze 時留著）", () => {
    expect([0.5, 1.5].map((t) => xAt(`<set attributeName="x" to="50" dur="1s"/>`, t))).toEqual([50, 5]);
    expect(xAt(`<set attributeName="x" to="50" dur="1s" fill="freeze"/>`, 1.5)).toBe(50);
    expect([0.5, 9].map((t) => xAt(`<set attributeName="x" to="50" begin="0.7s"/>`, t))).toEqual([5, 50]);
  });

  it("不合法的（keyTimes 個數不對）瀏覽器不播：原本的值；後面的動畫優先", () => {
    expect(xAt(`<animate attributeName="x" values="0;60" keyTimes="0;0.5" dur="2s" fill="freeze"/>`, 1.5)).toBe(5);
    // keyTimes 不是從 0 開始（linear、discrete 都一樣）
    expect(xAt(`<animate attributeName="x" values="0;60" keyTimes="0.2;1" dur="2s" fill="freeze"/>`, 1)).toBe(5);
    expect(xAt(`<animate attributeName="x" values="0;60" keyTimes="0.2;0.6" calcMode="discrete" dur="2s" fill="freeze"/>`, 1.9)).toBe(5);
    expect(xAt(`<animate attributeName="x" values="0;20;60" keyTimes="0;0.3;0.8" calcMode="discrete" dur="2s" fill="freeze"/>`, 1)).toBe(20);
    const two = `<animate attributeName="x" values="0;60" dur="2s" fill="freeze"/><animate attributeName="x" values="100;200" begin="1s" dur="1s"/>`;
    expect([0.5, 1.5, 2.5].map((t) => xAt(two, t))).toEqual([15, 150, 60]);
  });

  it("不支援的寫法、動畫元素：拿掉，停在原本的樣子（每一格一定是靜態的）", () => {
    for (const anim of [
      `<animate attributeName="x" values="0;60" dur="2s" additive="sum"/>`,
      `<animate attributeName="x" by="10" dur="2s"/>`,
      `<animate attributeName="x" values="0;60" dur="2s" calcMode="spline" keySplines="0 0 1 1"/>`,
      `<animate attributeName="x" values="0;60" begin="click" dur="2s"/>`,
      `<animate attributeName="x" values="0;60" dur="2s" end="1s"/>`,
      `<animate href="#other" attributeName="x" values="0;60" dur="2s"/>`,
      `<animate attributeName="x" values="M0 0;M0 0L1 1" dur="2s"/>`,
      `<animateTransform attributeName="transform" type="rotate" values="0;90" dur="2s"/>`,
      `<animateMotion path="M0 0L10 10" dur="2s"/>`,
    ])
      expect(xAt(anim, 1)).toBe(5);
  });

  it("顏色的補間不支援（一樣的顏色除外）；沒有數字的值（visibility）逐格切換", () => {
    const fill = (anim: string) => /<rect[^>]* fill="([^"]*)"/.exec(svgAt(`<svg><rect fill="#f00">${anim}</rect></svg>`, 1))?.[1];
    expect(fill(`<animate attributeName="fill" values="red;blue" dur="2s"/>`)).toBe("#f00");
    expect(fill(`<animate attributeName="fill" values="blue;blue" dur="2s"/>`)).toBe("blue");
    expect(fill(`<animate attributeName="fill" values="red;blue" calcMode="discrete" dur="2s"/>`)).toBe("blue");
    const vis = (t: number) => /visibility="(\w+)"/.exec(svgAt(`<svg><rect visibility="visible"><animate attributeName="visibility" values="visible;hidden;visible" dur="3s"/></rect><rect/></svg>`, t))?.[1] ?? "removed";
    expect([0.9, 1.05, 2.05].map(vis)).toEqual(["visible", "removed", "visible"]);
  });

  it("clockSeconds", () => {
    expect(["2s", "500ms", "1.5", "2min", "1h", "00:01.5", "0:00:02", " 3s ", "-1s"].map(clockSeconds)).toEqual([2, 0.5, 1.5, 120, 3600, 1.5, 2, 3, -1]);
    for (const v of ["click", "0s;1s", "1 s", "", "indefinite"]) expect(clockSeconds(v)).toBeNaN();
  });
});
