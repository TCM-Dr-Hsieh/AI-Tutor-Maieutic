// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 32 輪審查（docs/review/mixed-shapes.md §41）。手寫的 SMIL（預期值都在 Chrome 實測過）：
 * 1. 動畫的值一律也寫成屬性（第 31 輪），樣式表的 rect[opacity] 開始對得上，矩形被藏起來
 *    → 只寫生效的地方：寫得進 style 的不加、不改屬性（Chrome 的動畫不改屬性，選擇器看的是原本的）（writeAnimated）
 * 2. href="#tile1" → "#tile3" 補出 #tile1.5 → 屬性照型別補間：字串型別的逐格切換（valueKind）
 * 3. 白板拿掉空的 href 後，動畫改去動 xlink:href 指的元素；只有空白的拿掉後改去動所在的元素
 *    → 生效的連結照原本的：動畫指到外面、只有空白的整個拿掉；其他元素生效的連結不安全時連結都拿掉
 * 4. 圓弧的旗標補成小數（A 20 20 0 0.5 0.5 …），整條路徑畫不出來 → 路徑照文法切（pathNumbers），旗標前半段照前一個值
 * 另外：
 * - 整數屬性（numOctaves……）補間後四捨五入；transform、direction 這類 <animate>、<set> 改不了（Chrome 沒有作用）
 * - 數字原本緊接在一起時（.5.5）補間後加空格，不會黏成一個數字
 * - 白板的暫停、重播也控制裡面的 <svg>（公式）：Chrome 裡每個 <svg> 有自己的時鐘
 */
import { describe, expect, it } from "vitest";
import { animationControls, inlineAnimation } from "./animPlayer";
import { pathNumbers } from "./pathData";
import { valueKind, valueType } from "./smilValue";
import { svgAt } from "./svgAt";

const NS = `xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"`;
const XLINK = "http://www.w3.org/1999/xlink";
const at = (body: string, t: number) => svgAt(`<svg ${NS}>${body}</svg>`, t).replace(/^<svg[^>]*>|<\/svg>$/g, "");
const tag = (body: string, t: number, name: string) => new RegExp(`<${name}\\b[^>]*>`).exec(at(body, t))?.[0] ?? "";

describe("1. 動畫的值只寫生效的地方", () => {
  it("檢查者的例子：rect[opacity] { display: none } + 淡出：寫進 style，不加 opacity 屬性（Chrome 照樣畫出來）", () => {
    const body = `<style>rect[opacity]{display:none}</style><rect width="100" height="100" fill="red"><animate attributeName="opacity" values="1;0.5" dur="2s"/></rect>`;
    expect(tag(body, 1, "rect")).toBe(`<rect width="100" height="100" fill="red" style="opacity: 0.75">`);
  });

  it("原本有的屬性不改（circle[r=\"5\"] 照樣對得上，和 Chrome 一樣）；幾何屬性也是", () => {
    expect(tag(`<style>circle[r="5"]{display:none}</style><circle r="5"><animate attributeName="r" values="5;25" dur="2s"/></circle>`, 1, "circle")).toBe(`<circle r="5" style="r: 15">`);
    expect(tag(`<style>rect[x]{display:none}</style><rect><animate attributeName="x" values="0;10" dur="2s"/></rect>`, 1, "rect")).toBe(`<rect style="x: 5">`);
  });

  it("沒有樣式表、style 裡沒有宣告：寫成屬性；style 裡有宣告：只寫 style；!important：沒有作用，不寫", () => {
    expect(tag(`<rect><animate attributeName="opacity" values="1;0.5" dur="2s"/></rect>`, 1, "rect")).toBe(`<rect opacity="0.75">`);
    expect(tag(`<rect opacity="1" style="opacity: 1"><animate attributeName="opacity" values="1;0.5" dur="2s"/></rect>`, 1, "rect")).toBe(`<rect opacity="1" style="opacity: 0.75">`);
    expect(tag(`<rect style="opacity: 0.3 !important"><animate attributeName="opacity" values="1;0.5" dur="2s"/></rect>`, 1, "rect")).toBe(`<rect style="opacity: 0.3 !important">`);
  });
});

describe("2. 屬性照型別補間：字串型別的逐格切換", () => {
  const tiles = `<rect id="tile1"/><rect id="tile2"/><rect id="tile3"/>`;
  const use = (anim: string, t: number) => tag(`${tiles}<use href="#tile1">${anim}</use>`, t, "use");

  it("檢查者的例子：#tile1 → #tile3、沒寫 calcMode：前半段 #tile1，1 秒時 #tile3（不是 #tile1.5、#tile2）", () => {
    const anim = `<animate attributeName="href" values="#tile1;#tile3" dur="2s"/>`;
    expect([0.5, 0.99, 1, 1.5].map((t) => use(anim, t))).toEqual([`<use href="#tile1">`, `<use href="#tile1">`, `<use href="#tile3">`, `<use href="#tile3">`]);
  });

  it("三個值：時間照逐格的算（0.6 秒還是 #tile1，0.7 秒 #tile2，Chrome 實測）；xlink:href 一樣", () => {
    for (const name of ["href", "xlink:href"]) {
      const anim = `<animate attributeName="${name}" values="#tile1;#tile2;#tile3" dur="2s"/>`;
      expect([0.6, 0.7, 1.3, 1.4].map((t) => use(anim, t))).toEqual([`<use href="#tile1">`, `<use href="#tile2">`, `<use href="#tile2">`, `<use href="#tile3">`]);
    }
  });

  it("class、濾鏡的 in、CSS 裡的字串型別（font-weight、clip-path、filter、baseline-shift）都逐格切換", () => {
    const val = (name: string, values: string, t: number) => /="([^"]*)">$/.exec(tag(`<rect><animate attributeName="${name}" values="${values}" dur="2s"/></rect>`, t, "rect"))?.[1];
    for (const [name, values] of [
      ["class", "c1;c3"],
      ["in", "b1;b3"],
      ["font-weight", "100;900"],
      ["clip-path", "url(#c1);url(#c3)"],
      ["filter", "blur(1px);blur(5px)"],
      ["baseline-shift", "2px;10px"],
    ]) {
      const [a, b] = values.split(";");
      expect([val(name, values, 0.5), val(name, values, 1)]).toEqual([a, b]);
    }
  });

  it("數字、長度、清單照樣補間（font-size、stroke-dasharray、points）", () => {
    expect(tag(`<text><animate attributeName="font-size" values="10;30" dur="2s"/></text>`, 0.5, "text")).toBe(`<text font-size="15">`);
    expect(tag(`<rect><animate attributeName="stroke-dasharray" values="2 4;10 20" dur="2s"/></rect>`, 0.5, "rect")).toBe(`<rect stroke-dasharray="4 8">`);
  });

  it("整數四捨五入（0.5 進位）：numOctaves 1 → 4、order 3 → 6（Chrome 實測 2、2、3、3 和 4、5、5）", () => {
    const n = (t: number) => tag(`<feTurbulence><animate attributeName="numOctaves" values="1;4" dur="2s"/></feTurbulence>`, t, "feTurbulence");
    expect([0.5, 0.8, 1, 1.5].map(n)).toEqual([2, 2, 3, 3].map((v) => `<feTurbulence numOctaves="${v}">`));
    const o = (t: number) => tag(`<feConvolveMatrix><animate attributeName="order" values="3 3;6 6" dur="2s"/></feConvolveMatrix>`, t, "feConvolveMatrix");
    expect([0.5, 1, 1.5].map(o)).toEqual(["4 4", "5 5", "5 5"].map((v) => `<feConvolveMatrix order="${v}">`));
  });

  it("valueKind（第 33 輪起照 valueType 的型別）", () => {
    expect(["href", "class", "font-family", "d", "fill", "numOctaves", "x", "opacity"].map((n) => valueKind(valueType("rect", n)))).toEqual(["discrete", "discrete", "discrete", "path", "color", "integer", "number", "number"]);
  });
});

describe("另外：<animate>、<set> 改不了的屬性", () => {
  it("transform、gradientTransform、patternTransform（只有 <animateTransform> 能改）；direction、writing-mode（Chrome 沒有作用）", () => {
    expect(tag(`<rect transform="translate(0)"><animate attributeName="transform" values="translate(0);translate(10)" dur="2s"/></rect>`, 1, "rect")).toBe(`<rect transform="translate(0)">`);
    expect(tag(`<rect><set attributeName="transform" to="translate(10)"/></rect>`, 1, "rect")).toBe(`<rect>`);
    expect(tag(`<linearGradient><animate attributeName="gradientTransform" values="scale(1);scale(3)" dur="2s"/></linearGradient>`, 1, "linearGradient")).toBe(`<linearGradient>`);
    expect(tag(`<pattern><set attributeName="patternTransform" to="scale(2)"/></pattern>`, 1, "pattern")).toBe(`<pattern>`);
    expect(tag(`<text><set attributeName="direction" to="rtl"/><set attributeName="writing-mode" to="vertical-rl"/>A</text>`, 1, "text")).toBe(`<text>`);
  });
});

describe("3. 白板：清理連結時不改變生效的連結", () => {
  const wb = (link: string, extra = "") => inlineAnimation(`<svg ${NS} width="100" height="50" data-wb-anim="2"><rect id="tile"/><rect><set ${link} attributeName="x" to="40"/></rect>${extra}</svg>`)!;

  it("檢查者的例子：href=\"\" + xlink:href=\"#tile\"：空的 href 留著（動畫還是改所在的元素）", () => {
    const set = wb(`href="" xlink:href="#tile"`).querySelector("set")!;
    expect(set.getAttribute("href")).toBe("");
    expect(set.getAttributeNS(XLINK, "href")).toMatch(/^#wbanim\d+_tile$/);
    expect(wb(`xlink:href=""`).querySelector("set")!.getAttributeNS(XLINK, "href")).toBe("");
  });

  it("檢查者的例子：只有空白的 href：動畫沒有作用，整個拿掉（不是拿掉 href、改去動所在的元素）；指到外面的也是", () => {
    expect(wb(`href=" "`).querySelector("set")).toBeNull();
    // 屬性的順序不影響：沒有前綴的 href 優先
    expect(wb(`xlink:href="#tile" href=" "`).querySelector("set")).toBeNull();
    expect(wb(`xlink:href="http://example.com/a.svg#tile"`).querySelector("set")).toBeNull();
    expect(wb(`href="http://example.com/#tile" xlink:href="#tile"`).querySelector("set")).toBeNull();
  });

  it("沒有生效的連結不安全：拿掉那一個，動畫留著", () => {
    const set = wb(`href="#tile" xlink:href="http://example.com/x"`).querySelector("set")!;
    expect(set.getAttribute("href")).toMatch(/^#wbanim\d+_tile$/);
    expect(set.hasAttributeNS(XLINK, "href")).toBe(false);
  });

  it("其他元素：生效的連結不安全時連結都拿掉（xlink:href 不會變成生效的）；生效的安全時只拿掉不安全的", () => {
    const png = "data:image/png;base64,AAAA";
    const [a, b] = Array.from(wb(`href="#tile"`, `<image href="http://example.com/a.png" xlink:href="${png}"/><image href="${png}" xlink:href="http://example.com/a.png"/>`).querySelectorAll("image"));
    expect([a.hasAttribute("href"), a.hasAttributeNS(XLINK, "href")]).toEqual([false, false]);
    expect([b.getAttribute("href"), b.hasAttributeNS(XLINK, "href")]).toEqual([png, false]);
  });
});

describe("另外：白板的暫停、重播也控制裡面的 <svg>", () => {
  it("移動的公式標籤（裡面的 <svg> 自己的時鐘）跟著暫停、從頭播放", () => {
    const svg = inlineAnimation(`<svg ${NS} width="100" height="50" data-wb-anim="2"><svg x="0" width="10" height="10"><animate attributeName="x" values="0;90" dur="2s"/></svg></svg>`)!;
    const calls: string[] = [];
    [svg, ...Array.from(svg.querySelectorAll("svg"))].forEach((s, k) =>
      Object.assign(s, {
        pauseAnimations: () => calls.push(`${k} pause`),
        unpauseAnimations: () => calls.push(`${k} unpause`),
        setCurrentTime: (t: number) => calls.push(`${k} seek ${t}`),
      }),
    );
    const [toggle, replay] = Array.from(animationControls(svg).querySelectorAll("button"));
    toggle.click();
    replay.click();
    expect(calls).toEqual(["0 pause", "1 pause", "0 seek 0", "0 unpause", "1 seek 0", "1 unpause"]);
  });
});

describe("4. 圓弧的旗標不補間", () => {
  const arc = (l: number, s: number, x: number) => `M10 50 A30 30 0 ${l} ${s} ${x} 50`;
  const d = (values: string, t: number) => /d="([^"]*)"/.exec(tag(`<path><animate attributeName="d" values="${values}" dur="2s"/></path>`, t, "path"))?.[1];

  it("檢查者的例子：0 0 → 1 1，1 秒時用後一個值的旗標（不是 0.5 0.5）", () => {
    const values = `M10 50 A20 20 0 0 0 50 50;M10 50 A20 20 0 1 1 50 50`;
    expect([d(values, 0.5), d(values, 1)]).toEqual([`M10 50 A20 20 0 0 0 50 50`, `M10 50 A20 20 0 1 1 50 50`]);
  });

  it("數字照樣補間，旗標前半段照前一個值、後半段（含一半）照後一個值（Chrome 實測外框一樣）", () => {
    const values = `${arc(0, 1, 50)};${arc(1, 0, 70)}`;
    expect([0.5, 0.98, 1, 1.5].map((t) => d(values, t))).toEqual([arc(0, 1, 55), arc(0, 1, 59.8), arc(1, 0, 60), arc(1, 0, 65)]);
  });

  it("旗標緊接著下一個數字（0150）：照路徑的文法切，補間後加空格", () => {
    const values = `M10 50A30 30 0 0150 50;M10 50A30 30 0 1070 50`;
    expect([d(values, 0.5), d(values, 1)]).toEqual([`M10 50A30 30 0 0 1 55 50`, `M10 50A30 30 0 1 0 60 50`]);
  });

  it("寫錯的路徑不補間（沒有作用）；指令一樣、寫法不同（隱含的 L）的不支援", () => {
    expect(d(`M10 50 A30 30 0 2 0 50 50;M10 50 A30 30 0 1 0 70 50`, 1)).toBeUndefined();
    expect(d(`M0 0 10 10;M0 0 L20 20`, 1)).toBeUndefined();
  });

  it("數字原本緊接在一起（.5.5）：補間後加空格，不會黏成一個數字", () => {
    expect(tag(`<polygon><animate attributeName="points" values=".5.5 10 0;1.5.5 10 0" dur="2s"/></polygon>`, 1, "polygon")).toBe(`<polygon points="1 0.5 10 0">`);
  });

  it("pathNumbers：旗標只有一個字元；寫錯的回傳 null", () => {
    const d0 = "M10 50A30 30 0 0150 50";
    expect(pathNumbers(d0)!.map((n) => (n.flag ? "f" : "") + d0.slice(n.start, n.end))).toEqual(["10", "50", "30", "30", "0", "f0", "f1", "50", "50"]);
    expect(pathNumbers("M0,0 10,10 l5-5z")!.length).toBe(6);
    expect(pathNumbers("")).toEqual([]);
    for (const bad of ["L10 10", "M10", "M0 0 A1 1 0 2 0 5 5", "M0 0,", "M0 0 Z 5", "M0 0 X1 1", "M0 0 L1 1,L2 2"]) expect(pathNumbers(bad)).toBeNull();
  });
});
