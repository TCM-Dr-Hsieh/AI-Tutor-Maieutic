// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 29 輪審查（docs/review/mixed-shapes.md §38）。手寫的 SMIL（預期值都在 Chrome 實測過）：
 * 1. attributeName="x y" 寫出不合法的屬性 → 名稱要合法（animatableName），不合法的沒有作用
 * 2. style="opacity:0" 蓋掉寫回去的動畫值；沒寫的屬性沒有原本的值 → 寫到生效的地方（writeAnimated）、原本的值看 style、初始值、繼承（baseValue）
 * 3. 重疊的動畫照文件順序 → 照開始時間，晚開始的優先
 * 4. #aabb00 → #aabb99 照數字補間 → 先看是不是顏色
 * 5. xl:href 指定的目標沒認出來 → 收集動畫時照命名空間找目標，套到目標上
 * 6. begin 0.1s、dur 0.2s 在 0.3s 時還算第一輪的結尾 → 只差浮點誤差時算已經到了
 * 7. keyTimes、values 中間有空的照樣算 → 不合法（只有結尾可以多一個分號）
 */
import { describe, expect, it } from "vitest";
import { withStyleProp } from "./cssStyle";
import { svgAt } from "./svgAt";

const SVG = `xmlns="http://www.w3.org/2000/svg"`;
const parses = (s: string) => new DOMParser().parseFromString(s, "image/svg+xml").getElementsByTagName("parsererror").length === 0;
/** 取樣後第一個 <rect> 的開始標籤 */
const rectAt = (body: string, t: number, root = `<svg ${SVG}>`) => /<rect[^>]*>/.exec(svgAt(`${root}${body}</svg>`, t))?.[0] ?? "";
const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

describe("1. attributeName 要是合法的名稱", () => {
  it("檢查者的例子：attributeName=\"x y\"：沒有作用，輸出是合法的 XML", () => {
    const svg = `<svg ${SVG}><rect x="5" width="10" height="10"><animate attributeName="x y" values="0;60" dur="2s"/></rect></svg>`;
    expect(svgAt(svg, 1)).toBe(`<svg ${SVG}><rect x="5" width="10" height="10"></rect></svg>`);
  });

  it("沒有宣告的前綴、xmlns、id、style 也沒有作用；有前綴的只有 xlink:href 有作用（第 31 輪起：Chrome 實測 xml:space 沒有作用）", () => {
    for (const name of ["1x", "foo:x", "xmlns", "xmlns:a", "id", "style", ""]) {
      const out = svgAt(`<svg ${SVG}><rect x="5"><set attributeName="${name}" to="9"/></rect></svg>`, 1);
      expect(out).toBe(`<svg ${SVG}><rect x="5"></rect></svg>`);
      expect(parses(out)).toBe(true);
    }
    const xl = `<svg ${SVG} xmlns:xl="http://www.w3.org/1999/xlink"><rect><set attributeName="xl:title" to="a"/><set attributeName="xml:lang" to="zh"/></rect></svg>`;
    expect(rectAt(xl.slice(xl.indexOf(">") + 1, -6), 0, xl.slice(0, xl.indexOf(">") + 1))).toBe(`<rect>`);
  });
});

describe("2. 動畫的值寫到生效的地方、原本的值", () => {
  it("檢查者的例子：style=\"opacity:0\"：1 秒時寫進 style（0.5），不是寫進被蓋掉的屬性（第 32 輪起：只寫生效的地方）", () => {
    expect(rectAt(`<rect width="10" height="10" style="opacity:0"><animate attributeName="opacity" values="0;1" dur="2s"/></rect>`, 1)).toBe(`<rect width="10" height="10" style="opacity: 0.5">`);
  });

  it("!important 的蓋不掉（沒有作用，不寫）；style 拆不開時只寫屬性；檔案有樣式表時 CSS 屬性只寫進 style（第 30 輪起：用在這個元素上的幾何屬性也是）", () => {
    expect(rectAt(`<rect style="opacity: 0 !important"><animate attributeName="opacity" values="0;1" dur="2s"/></rect>`, 1)).toBe(`<rect style="opacity: 0 !important">`);
    expect(rectAt(`<rect style="opacity: 0 /* ? */"><animate attributeName="opacity" values="0;1" dur="2s"/></rect>`, 1)).toBe(`<rect style="opacity: 0 /* ? */" opacity="0.5">`);
    const sheet = `<style>rect { opacity: 0 }</style><rect><animate attributeName="opacity" values="0;1" dur="2s"/><animate attributeName="x" values="0;60" dur="2s"/></rect>`;
    expect(rectAt(sheet, 1)).toBe(`<rect style="opacity: 0.5; x: 30">`);
    // <text> 的 x 不是 CSS 屬性：寫成屬性
    const text = svgAt(`<svg ${SVG}><style>text { opacity: 0 }</style><text><animate attributeName="x" values="0;60" dur="2s"/>A</text></svg>`, 1);
    expect(text).toContain(`<text x="30">A</text>`);
  });

  it("檢查者的例子：矩形沒寫 x、只有 to=\"60\"：從 0 開始（1 秒時 30）", () => {
    expect(attr(rectAt(`<rect width="10"><animate attributeName="x" to="60" dur="2s"/></rect>`, 1), "x")).toBe("30");
  });

  it("原本的值：style 的宣告、繼承的屬性看上層、都沒有時初始值；不知道的（fill）沒有作用", () => {
    expect(rectAt(`<rect style="opacity: 0.2"><animate attributeName="opacity" to="1" dur="2s"/></rect>`, 1)).toBe(`<rect style="opacity: 0.6">`);
    expect(attr(rectAt(`<g stroke-width="3"><rect><animate attributeName="stroke-width" to="5" dur="2s"/></rect></g>`, 1), "stroke-width")).toBe("4");
    expect(attr(rectAt(`<rect><animate attributeName="stroke-width" to="3" dur="2s"/></rect>`, 1), "stroke-width")).toBe("2");
    expect(rectAt(`<rect><animate attributeName="fill" to="red" dur="2s"/></rect>`, 1)).toBe(`<rect>`);
  });

  it("withStyleProp：換掉原本的宣告接在最後；拆不開、值裡有分號或驚嘆號時 null", () => {
    expect(withStyleProp(`OPACITY: 0; fill: red; opacity: 1`, "opacity", "0.5")).toBe(`fill: red; opacity: 0.5`);
    expect(withStyleProp(``, "opacity", "0.5")).toBe(`opacity: 0.5`);
    expect(withStyleProp(`a: (1`, "opacity", "1")).toBeNull();
    expect(withStyleProp(`fill: red`, "opacity", "1;x:y")).toBeNull();
    expect(withStyleProp(`fill: red`, "opacity", "1 !important")).toBeNull();
  });
});

describe("3. 重疊的動畫：晚開始的優先", () => {
  it("檢查者的例子：第 1 秒開始的 100 → 200 寫在前面：1.5 秒時是 150（Chrome 實測）", () => {
    const body = `<rect x="5"><animate attributeName="x" values="100;200" begin="1s" dur="1s"/><animate attributeName="x" values="0;60" dur="2s" fill="freeze"/></rect>`;
    expect([0.5, 1.5, 2.5].map((t) => attr(rectAt(body, t), "x"))).toEqual(["15", "150", "60"]);
  });

  it("開始時間一樣時文件裡後面的優先；只有 to 的動畫從優先順序低的結果開始", () => {
    expect(attr(rectAt(`<rect x="5"><set attributeName="x" to="1"/><set attributeName="x" to="2"/></rect>`, 0), "x")).toBe("2");
    expect(attr(rectAt(`<rect x="5"><animate attributeName="x" to="100" begin="1s" dur="2s"/><set attributeName="x" to="20"/></rect>`, 2), "x")).toBe("60");
  });
});

describe("4. 顏色先看", () => {
  it("檢查者的例子：#aabb00 → #aabb99：不照數字補間（停在原本的值）", () => {
    expect(attr(rectAt(`<rect fill="#f00"><animate attributeName="fill" values="#aabb00;#aabb99" dur="2s"/></rect>`, 1), "fill")).toBe("#f00");
  });

  it("不是顏色屬性但值是顏色（rgb()、#hex）也不補間；一樣的顏色照原樣（#aabb00 不會變成 #aabb0）", () => {
    expect(attr(rectAt(`<rect data-c="x"><animate attributeName="data-c" values="rgb(1,2,3);rgb(4,5,6)" dur="2s"/></rect>`, 1), "data-c")).toBe("x");
    expect(attr(rectAt(`<rect fill="#f00"><animate attributeName="fill" values="#aabb00;#aabb00" dur="2s"/></rect>`, 1), "fill")).toBe("#aabb00");
  });
});

describe("5. href 指定的目標", () => {
  const xl = `xmlns:xl="http://www.w3.org/1999/xlink" xmlns:xlink="http://www.w3.org/1999/xlink"`;
  it("檢查者的例子：href、xlink:href、xl:href 都套到目標矩形上，所在的圓不變（Chrome 用 XML 解析時都是這樣）", () => {
    for (const h of [`href="#target"`, `xlink:href="#target"`, `xl:href="#target"`]) {
      const out = svgAt(`<svg ${SVG} ${xl}><rect id="target" x="5"/><circle r="3"><animate ${h} attributeName="x" values="0;60" dur="2s"/></circle></svg>`, 1);
      expect(out).toBe(`<svg ${SVG} ${xl}><rect id="target" x="30"/><circle r="3"></circle></svg>`);
    }
  });

  it("指到不存在的元素、別的檔案：沒有作用", () => {
    for (const h of [`href="#none"`, `href="other.svg#target"`]) expect(svgAt(`<svg ${SVG}><rect id="target" x="5"/><circle r="3"><set ${h} attributeName="x" to="9"/></circle></svg>`, 1)).toBe(`<svg ${SVG}><rect id="target" x="5"/><circle r="3"></circle></svg>`);
  });
});

describe("6. 開始、一輪的結尾、播完的那一刻", () => {
  it("檢查者的例子：begin 0.1s、dur 0.2s，0.3s 時：重複播放回到 0，播一次回到原本的 5，停住是 60", () => {
    const at = (extra: string) => attr(rectAt(`<rect x="5"><animate attributeName="x" values="0;60" begin="0.1s" dur="0.2s" ${extra}/></rect>`, 0.3), "x");
    expect([at(`repeatCount="indefinite"`), at(``), at(`fill="freeze"`)]).toEqual(["0", "5", "60"]);
  });

  it("剛好在開始的那一刻（浮點誤差多一點、少一點：0.1 × 7、0.29 × 100）：已經開始", () => {
    expect(attr(rectAt(`<rect x="5"><set attributeName="x" begin="0.7s" to="9"/></rect>`, 0.1 * 7), "x")).toBe("9");
    expect(0.29 * 100).toBeLessThan(29);
    expect(attr(rectAt(`<rect x="5"><set attributeName="x" begin="29s" to="9"/></rect>`, 0.29 * 100), "x")).toBe("9");
  });
});

describe("7. 清單中間有空的不合法", () => {
  it("檢查者的例子：keyTimes=\"0;;1\"、values=\"0;;60\"：沒有作用（Chrome 實測停在原本的 5）", () => {
    expect(attr(rectAt(`<rect x="5"><animate attributeName="x" values="0;30;60" keyTimes="0;;1" dur="2s" fill="freeze"/></rect>`, 1.5), "x")).toBe("5");
    expect(attr(rectAt(`<rect x="5"><animate attributeName="x" values="0;;60" calcMode="discrete" dur="2s" fill="freeze"/></rect>`, 1.5), "x")).toBe("5");
    expect(attr(rectAt(`<rect x="5"><animate attributeName="x" values=" ; 60" dur="2s" fill="freeze"/></rect>`, 1.5), "x")).toBe("5");
  });
});
