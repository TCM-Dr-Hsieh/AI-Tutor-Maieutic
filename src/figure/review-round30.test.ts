// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 30 輪審查（docs/review/mixed-shapes.md §39）。手寫的 SMIL（預期值都在 Chrome 實測過）：
 * 1. 動畫改 xl:title、原本有 xlink:title：多加一個屬性，重複 → 屬性照命名空間比（attrIndex）。
 *    第 31 輪起：有前綴的屬性動畫只有 xlink:href 有作用（Chrome 也是），改的是沒有前綴的 href（animatedName）
 * 2. 樣式表 rect { opacity: 0 } + 只有 to 的淡入：原本的值當成 1 → 有樣式表時 CSS 屬性的原本值不確定（沒有作用）
 * 3. 樣式表 circle { r: 0px } 蓋掉取樣的 r → 用在這個元素上的幾何屬性也是 CSS 屬性（isCssProp），寫進 style
 * 4. 線性漸層沒寫 x2 時當成 0 → 初始值照元素（x2 是 100%）
 * 5. 700ms 和 0.7s 算成不同的開始時間 → 時間照整數微秒算（toMicros）
 * 6. href="#item%2D01" 找不到 item-01 → 片段先解開 %XX（fragmentId），找引用、刪分支、白板播放器都是
 * 另外：白板播放器的安全過濾原本只看 href、xlink:href 的名稱，xl:href 的外部網址沒擋到
 */
import { describe, expect, it } from "vitest";
import { inlineAnimation } from "./animPlayer";
import { clockSeconds, toMicros } from "./smil";
import { svgAt } from "./svgAt";
import { fragmentId } from "./svgTokens";

const NS = `xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:xl="http://www.w3.org/1999/xlink"`;
const parses = (s: string) => new DOMParser().parseFromString(s, "image/svg+xml").getElementsByTagName("parsererror").length === 0;
const tagAt = (body: string, t: number, tag = "rect") => new RegExp(`<${tag}[^>]*>`).exec(svgAt(`<svg ${NS}>${body}</svg>`, t))?.[0] ?? "";

describe("1. 同一命名空間的兩個前綴：不會寫出重複的屬性", () => {
  it("檢查者的例子：原本有 xlink:title、動畫改 xl:title：沒有重複（第 31 輪起：有前綴的屬性只有 xlink:href 有作用，Chrome 也是）", () => {
    const out = svgAt(`<svg ${NS}><rect xlink:title="a" width="5"><set attributeName="xl:title" to="b"/></rect></svg>`, 0);
    expect(out).toContain(`<rect xlink:title="a" width="5">`);
    expect(parses(out)).toBe(true);
  });

  it("沒有前綴的和有前綴的是不同的屬性", () => {
    expect(tagAt(`<rect xlink:title="5"><animate attributeName="xl:title" to="15" dur="2s"/></rect>`, 1)).toBe(`<rect xlink:title="5">`);
    expect(tagAt(`<rect title="u" xlink:title="a"><set attributeName="title" to="v"/></rect>`, 0)).toBe(`<rect title="v" xlink:title="a">`);
  });
});

describe("2. 有樣式表時，CSS 屬性原本的值不確定", () => {
  it("檢查者的例子：rect { opacity: 0 } + 只有 to 的淡入：沒有作用（停在樣式表的 0；不再從 1 開始）", () => {
    for (const t of [0, 1]) expect(tagAt(`<style>rect { opacity: 0 }</style><rect width="10"><animate attributeName="opacity" to="1" dur="2s"/></rect>`, t)).toBe(`<rect width="10">`);
  });

  it("style 屬性裡有宣告時照它（蓋得過樣式表）；不是 CSS 屬性的照屬性、初始值", () => {
    expect(tagAt(`<style>rect { opacity: 1 }</style><rect style="opacity: 0.2"><animate attributeName="opacity" to="1" dur="2s"/></rect>`, 1)).toBe(`<rect style="opacity: 0.6">`);
    expect(tagAt(`<style>line {}</style><line><animate attributeName="x2" to="10" dur="2s"/></line>`, 1, "line")).toBe(`<line x2="5">`);
  });
});

describe("3. 用在這個元素上的幾何屬性也是 CSS 屬性", () => {
  it("檢查者的例子：circle { r: 0px } + r 的動畫：寫進 style（蓋過樣式表；第 32 輪起屬性不動）", () => {
    expect(tagAt(`<style>circle { r: 0px }</style><circle cx="20"><animate attributeName="r" values="0;40" dur="2s"/></circle>`, 1, "circle")).toBe(`<circle cx="20" style="r: 20">`);
  });

  it("style 屬性裡有幾何屬性的宣告時也換掉；<text> 的 x、<circle> 的 x 不是 CSS 屬性（寫成屬性）", () => {
    expect(tagAt(`<circle style="r: 0px"><animate attributeName="r" values="0;40" dur="2s"/></circle>`, 1, "circle")).toBe(`<circle style="r: 20">`);
    expect(tagAt(`<style>text {}</style><text><animate attributeName="x" values="0;60" dur="2s"/>A</text>`, 1, "text")).toBe(`<text x="30">`);
    expect(tagAt(`<style>circle {}</style><circle><animate attributeName="x" values="0;60" dur="2s"/></circle>`, 1, "circle")).toBe(`<circle x="30">`);
  });
});

describe("4. 初始值照元素", () => {
  it("檢查者的例子：線性漸層沒寫 x2、只有 to=\"200%\"：1 秒時 150%（Chrome 畫出來和靜態的 150% 一樣）", () => {
    expect(tagAt(`<linearGradient id="g"><animate attributeName="x2" to="200%" dur="2s"/></linearGradient>`, 1, "linearGradient")).toBe(`<linearGradient id="g" x2="150%">`);
  });

  it("其他元素：放射漸層 r 50%、濾鏡 x -10%、直線 x2 0；0 和帶單位的 to 照單位補間（0 → 0px）", () => {
    expect(tagAt(`<radialGradient><animate attributeName="r" to="100%" dur="2s"/></radialGradient>`, 1, "radialGradient")).toBe(`<radialGradient r="75%">`);
    expect(tagAt(`<filter><animate attributeName="x" to="10%" dur="2s"/></filter>`, 1, "filter")).toBe(`<filter x="0%">`);
    expect(tagAt(`<line><animate attributeName="x2" to="10" dur="2s"/></line>`, 1, "line")).toBe(`<line x2="5">`);
    expect(tagAt(`<rect><animate attributeName="x" to="10px" dur="2s"/></rect>`, 1)).toBe(`<rect x="5px">`);
  });
});

describe("5. 時間照整數微秒算", () => {
  it("檢查者的例子：700ms 和 0.7s 同時開始：文件裡後面的優先（x 是 20）", () => {
    expect(tagAt(`<rect x="5"><set attributeName="x" begin="700ms" to="10"/><set attributeName="x" begin="0.7s" to="20"/></rect>`, 1)).toBe(`<rect x="20">`);
    expect(clockSeconds("700ms")).not.toBe(0.7);
    expect(toMicros(clockSeconds("700ms"))).toBe(toMicros(0.7));
  });

  it("重複、結束的那一刻沒有誤差（0.3 − 0.1、0.29 × 100）；不到半微秒的 dur 不合法", () => {
    const x = (extra: string, t: number) => /x="([^"]*)"/.exec(tagAt(`<rect x="5"><animate attributeName="x" values="0;60" ${extra}/></rect>`, t))?.[1];
    expect([x(`begin="0.1s" dur="0.2s" repeatCount="indefinite"`, 0.3), x(`begin="0.1s" dur="0.2s"`, 0.3)]).toEqual(["0", "5"]);
    expect(x(`begin="29s" dur="2s"`, 0.29 * 100)).toBe("0");
    expect(x(`dur="0.0000001s"`, 0)).toBe("5");
  });
});

describe("6. 網址片段先解開 %XX", () => {
  it("檢查者的例子：href=\"#item%2D01\" 套到 item-01（x 是 40）", () => {
    expect(tagAt(`<rect id="item-01" x="5"/><circle><set href="#item%2D01" attributeName="x" to="40"/></circle>`, 1)).toBe(`<rect id="item-01" x="40"/>`);
  });

  it("拿掉看不到的分支時，<use>、url() 用編碼過的片段引用的也留著", () => {
    const svg = `<svg ${NS}><g display="none"><rect id="item-01"/><rect id="b-1"/><rect id="other"/></g><use href="#item%2D01"/><rect fill="url(#b%2D1)"/></svg>`;
    expect(svgAt(svg, 0)).toBe(`<svg ${NS}><g display="none"><rect id="item-01"/><rect id="b-1"/></g><use href="#item%2D01"/><rect fill="url(#b%2D1)"/></svg>`);
  });

  it("fragmentId：解不開的照原樣", () => {
    expect([fragmentId("item%2D01"), fragmentId("%E4%B8%AD"), fragmentId("a%ZZ"), fragmentId("%")]).toEqual(["item-01", "中", "a%ZZ", "%"]);
  });
});

describe("另外：白板播放器", () => {
  it("改名時解開片段、認 xlink 命名空間的任何前綴；安全過濾也是（xl:href 的外部網址拿掉）", () => {
    const el = inlineAnimation(
      `<svg ${NS} width="100" height="50" data-wb-anim="2"><linearGradient id="item-01"/><rect fill="url(#item%2D01)"/><image xl:href="http://example.com/x.png"/><image xl:href="#item%2D01"/></svg>`,
    )!;
    const id = el.querySelector("linearGradient")!.id;
    expect(id).toMatch(/^wbanim\d+_item-01$/);
    expect(el.querySelector("rect")!.getAttribute("fill")).toBe(`url(#${id})`);
    const [external, local] = [...el.querySelectorAll("image")];
    expect(external.hasAttributeNS("http://www.w3.org/1999/xlink", "href")).toBe(false);
    expect(local.getAttributeNS("http://www.w3.org/1999/xlink", "href")).toBe(`#${id}`);
  });
});
