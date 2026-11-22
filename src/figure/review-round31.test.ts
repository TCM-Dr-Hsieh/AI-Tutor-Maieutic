// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 31 輪審查（docs/review/mixed-shapes.md §40）。手寫的 SMIL（預期值都在 Chrome 實測過）：
 * 1. 有樣式表時，路徑的 d 寫進 style（d: M20 10 …，CSS 不認）、屬性沒寫，四格裡整條路徑不見
 *    → d 不是 CSS 屬性（Chrome 的 SMIL 改 d 是改屬性，style、樣式表的 d 蓋得過它）
 *    （這一輪動畫的值一律也寫成屬性；第 32 輪改回只寫生效的地方：屬性選擇器看的是原本的屬性）
 * 2. 動畫改 xlink:href 時另外寫一個，生效的 href 還是舊的；前綴只宣告在 <set> 上時漏掉
 *    → href 和 xlink 命名空間的 href 是同一個連結（attrIndex）；attributeName 的前綴照動畫元素讀（animatedName）
 * 3. href=" #tile " 找不到目標（四格、白板） → 網址照 URL 的規則整理（trimUrl、localRefId）
 * 4. 白板替 id 加前綴後，begin="grow.end" 照舊 → begin、end 裡的 id 也改（renameTimingIds），前綴不能有 -
 * 另外：動畫元素的 href="" 原本沒有作用，Chrome 是改所在的元素
 */
import { describe, expect, it } from "vitest";
import { inlineAnimation } from "./animPlayer";
import { renameTimingIds } from "./smil";
import { svgAt } from "./svgAt";
import { localRefId, trimUrl } from "./svgTokens";

const NS = `xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"`;
const at = (body: string, t: number) => svgAt(`<svg ${NS}>${body}</svg>`, t).replace(/^<svg[^>]*>|<\/svg>$/g, "");
const D = `<animate attributeName="d" values="M20 10 L80 10 L80 90 Z;M10 10 L90 10 L90 90 Z" dur="2s"/>`;

describe("1. 路徑的 d 寫成屬性", () => {
  it("檢查者的例子：只設定筆畫的樣式表 + 路徑動畫：1 秒時 d 寫成屬性，沒有寫進 style（Chrome 畫出來一樣）", () => {
    expect(at(`<style>path { stroke: black }</style><path fill="red">${D}</path>`, 1)).toBe(`<style>path { stroke: black }</style><path fill="red" d="M15 10 L85 10 L85 90 Z"></path>`);
  });

  it("樣式表、style 裡的 d 蓋得過動畫（Chrome 實測停在 CSS 的路徑）：照樣只寫屬性，不動 style", () => {
    expect(at(`<style>path { d: path("M0 0 L5 0 L5 5 Z") }</style><path>${D}</path>`, 1)).toBe(`<style>path { d: path("M0 0 L5 0 L5 5 Z") }</style><path d="M15 10 L85 10 L85 90 Z"></path>`);
    expect(at(`<path style="d: path('M0 0 L5 0 L5 5 Z')">${D}</path>`, 1)).toBe(`<path style="d: path('M0 0 L5 0 L5 5 Z')" d="M15 10 L85 10 L85 90 Z"></path>`);
  });

  it("只有 to 的動畫從優先順序低的結果開始（全部算完才寫進去）", () => {
    const body = `<style>path { stroke: black }</style><path>${D}<animate attributeName="d" to="M0 0 L100 0 L100 100 Z" begin="0.5s" dur="2s"/></path>`;
    expect(at(body, 1)).toContain(`<path d="M11.25 7.5 L88.75 7.5 L88.75 92.5 Z">`);
  });

  it("其他幾何屬性、呈現屬性的動畫蓋得過樣式表：寫進 style（第 32 輪起屬性不動）", () => {
    expect(at(`<style>rect { x: 3px }</style><rect><animate attributeName="x" values="0;60" dur="2s"/></rect>`, 1)).toContain(`<rect style="x: 30">`);
  });
});

describe("2. href 和 xlink:href 是同一個連結", () => {
  const defs = `<rect id="old"/><rect id="new"/>`;
  it("檢查者的例子：有 href、動畫改 xlink:href：換掉 href（Chrome 畫的是 #new）", () => {
    expect(at(`${defs}<use href="#old"><set attributeName="xlink:href" to="#new"/></use>`, 1)).toBe(`${defs}<use href="#new"></use>`);
  });

  it("兩種名稱改的都是沒有前綴的 href（蓋過 xlink:href，Chrome 實測）：只有 xlink:href 時加上 href", () => {
    expect(at(`${defs}<use xlink:href="#old"><set attributeName="href" to="#new"/></use>`, 1)).toBe(`${defs}<use xlink:href="#old" href="#new"></use>`);
    expect(at(`${defs}<use xlink:href="#old"><set attributeName="xlink:href" to="#new"/></use>`, 1)).toBe(`${defs}<use xlink:href="#old" href="#new"></use>`);
    expect(at(`${defs}<use xlink:href="#old" href="#old"><set attributeName="xlink:href" to="#new"/></use>`, 1)).toBe(`${defs}<use xlink:href="#old" href="#new"></use>`);
    expect(at(`${defs}<use><set attributeName="xlink:href" to="#new"/></use>`, 1)).toBe(`${defs}<use href="#new"></use>`);
  });

  it("檢查者的例子：前綴只宣告在 <set> 上：照 <set> 的宣告讀（xl:href 是連結）", () => {
    expect(at(`${defs}<use href="#old"><set xmlns:xl="http://www.w3.org/1999/xlink" attributeName="xl:href" to="#new"/></use>`, 1)).toBe(`${defs}<use href="#new"></use>`);
  });

  it("只有 to 的動畫從 href 屬性開始，沒寫時是空的（xlink:href 不算：Chrome 前半段什麼都沒畫）；其他有前綴的屬性沒有作用（Chrome 實測 xml:space 沒有作用）", () => {
    const to = (use: string) => [0.5, 1.5].map((t) => /<use[^>]*>/.exec(at(`${defs}${use}<animate attributeName="xlink:href" to="#new" calcMode="discrete" dur="2s" fill="freeze"/></use>`, t))?.[0]);
    expect(to(`<use xlink:href="#old">`)).toEqual([`<use xlink:href="#old" href="">`, `<use xlink:href="#old" href="#new">`]);
    expect(to(`<use href="#old" xlink:href="#mid">`)).toEqual([`<use href="#old" xlink:href="#mid">`, `<use href="#new" xlink:href="#mid">`]);
    expect(at(`<text xml:space="default">A  B<set attributeName="xml:space" to="preserve"/></text>`, 1)).toBe(`<text xml:space="default">A  B</text>`);
    expect(at(`<rect><set xmlns:v="urn:x" attributeName="v:x" to="1"/></rect>`, 1)).toBe(`<rect></rect>`);
  });
});

describe("3. 網址照 URL 的規則整理", () => {
  const tile = (h: string) => at(`<rect id="tile" x="5"/><rect id="host" x="5"><set ${h} attributeName="x" to="40"/></rect>`, 1);
  it("檢查者的例子：href=\" #tile \" 套到 tile（x 是 40）；xlink:href 也是", () => {
    expect(tile(`href=" #tile "`)).toBe(`<rect id="tile" x="40"/><rect id="host" x="5"></rect>`);
    expect(tile(`xlink:href=" #tile "`)).toBe(`<rect id="tile" x="40"/><rect id="host" x="5"></rect>`);
  });

  it("另外：href=\"\" 改所在的元素（沒有前綴的 href 優先，空的也是）；只有空白的沒有作用（Chrome 實測）", () => {
    expect(tile(`href=""`)).toBe(`<rect id="tile" x="5"/><rect id="host" x="40"></rect>`);
    expect(tile(`href="" xlink:href="#tile"`)).toBe(`<rect id="tile" x="5"/><rect id="host" x="40"></rect>`);
    expect(tile(`href=" "`)).toBe(`<rect id="tile" x="5"/><rect id="host" x="5"></rect>`);
  });

  it("拿掉看不到的分支時，前後有空白的引用也留著被引用的", () => {
    const body = `<g display="none"><rect id="a"/><rect id="b"/></g><use href=" #a "/><use href="&#9;#b"/>`;
    expect(at(body, 0)).toBe(body);
  });

  it("trimUrl、localRefId：拿掉前後的空白、控制字元和中間的 tab、換行；不是 #… 的 undefined", () => {
    expect(trimUrl(" \t#a\nb \u0001")).toBe("#ab");
    expect([localRefId(" #tile "), localRefId("#item%2D01"), localRefId(" #a"), localRefId("a.svg#b"), localRefId("")]).toEqual(["tile", "item-01", undefined, undefined, undefined]);
  });
});

describe("4. 白板：begin、end 裡的 id 跟著改", () => {
  it("檢查者的例子：begin=\"grow.end\" 跟著改成新的 id；前綴不能有 -（Chromium 把 a-b.end 讀成 a 減去 b.end）", () => {
    const el = inlineAnimation(
      `<svg ${NS} width="100" height="50" data-wb-anim="2"><rect id="box"><animate id="grow" attributeName="width" to="50" dur="1s"/><animate attributeName="x" to="40" begin="grow.end" end="box.click" dur="1s"/></rect></svg>`,
    )!;
    const [grow, move] = [...el.querySelectorAll("animate")];
    expect(grow.id).toMatch(/^wbanim\d+_grow$/);
    expect(move.getAttribute("begin")).toBe(`${grow.id}.end`);
    expect(move.getAttribute("end")).toBe(`${el.querySelector("rect")!.id}.click`);
  });

  it("白板也照 URL 的規則找 href 的目標（href=\" #tile \"、&#9;#tile）；安全過濾也照這個規則（前面是不換行空白的不是 #…，拿掉）", () => {
    const el = inlineAnimation(
      `<svg ${NS} width="100" height="50" data-wb-anim="2"><rect id="tile"/><circle><set href=" #tile " attributeName="x" to="40"/></circle><image href="&#9;#tile"/><image href=" #tile"/></svg>`,
    )!;
    const id = el.querySelector("rect")!.id;
    const [tab, nbsp] = [...el.querySelectorAll("image")];
    expect([el.querySelector("set")!.getAttribute("href"), tab.getAttribute("href")]).toEqual([`#${id}`, `#${id}`]);
    expect(nbsp.hasAttribute("href")).toBe(false);
  });

  it("renameTimingIds：時間、indefinite 不動；條件是第一個 +（沒有時 -）之前，id 是第一個 . 之前；空白照原樣", () => {
    const rename = (id: string) => ({ grow: "P_grow", box: "P_box", "0": "P_0", "g-1": "P_g-1" })[id];
    expect(renameTimingIds("grow.end", rename)).toBe("P_grow.end");
    expect(renameTimingIds(" grow.end + 0.5s ; 2s;box.click;indefinite", rename)).toBe(" P_grow.end + 0.5s ; 2s;P_box.click;indefinite");
    expect(renameTimingIds("grow.repeat(2)-1s;0.5s;00:01.5", rename)).toBe("P_grow.repeat(2)-1s;0.5s;00:01.5");
    // 不認得的 id、id 有 -（Chromium 本來就認不得）、沒有 id 的事件：不動
    expect(renameTimingIds("other.end;g-1.end;click", rename)).toBe("other.end;g-1.end;click");
    // 有 + 時從 + 切開，id 裡的 - 不算（Chromium 的讀法）
    expect(renameTimingIds("g-1.end+1s", rename)).toBe("P_g-1.end+1s");
  });
});
