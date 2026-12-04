// @vitest-environment jsdom
/**
 * SVG 片段（SPEC §11.7；2026-12-04 定案）：繪圖 DSL 加 {type:"svg"}，DSL 畫不出來的效果用 SVG 原始碼補，
 * 疊在同一張圖裡；at、rotate、scale、opacity 可以寫成 t 的式子。四格取樣補上 <animateTransform>。
 */
import { describe, expect, it } from "vitest";
import { checkFragment, fragmentSpecErrors, FRAGMENT_LIMITS } from "./svgFragment";
import { renderFigure, type FigureSpec } from "./dsl";
import { animationSettings, renderAnimatedFigure, specAt, suffixIds, transformAnimation } from "./animate";
import { svgAt } from "./svgAt";
import { transformListValid } from "./smil";
import { inlineAnimation } from "./animPlayer";
import { advancedFeatures } from "./advanced";
import { executeTool, type TurnState, type WhiteboardHost } from "../agent/tools";
import { GUIDES } from "../agent/guides";

const SEP = String.fromCharCode(10);
const ok = (content: unknown, prefix = "svg0_") => {
  const r = checkFragment(content, prefix);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r;
};
const errorsOf = (content: unknown) => {
  const r = checkFragment(content, "svg0_");
  return r.ok ? "" : r.errors.join("\n");
};

describe("片段的檢查與 id 前綴", () => {
  it("id 加上前綴，href、xlink:href、url(#…)（含 style 裡、有引號空白的）跟著改", () => {
    const r = ok(
      `<defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient><path id="p" d="M0 0L10 0"/></defs>` +
        `<rect width="10" height="10" fill="url(#g)" style="stroke: url( '#g' )"/><use href="#p"/><use xlink:href="#p"/><text><textPath href="#p">a</textPath></text>`,
      "svg3_",
    );
    expect(r.svg).toContain(`<linearGradient id="svg3_g">`);
    expect(r.svg).toContain(`<path id="svg3_p" d="M0 0L10 0"/>`);
    // url() 一律寫成沒有引號的 url(#id)（第八輪複查：引號留著時，單引號屬性裡的 url("#g") 變成 url(&quot;…&quot;)，逐格播放改名對不到）
    expect(r.svg).toContain(`fill="url(#svg3_g)" style="stroke: url(#svg3_g)"`);
    expect(r.svg).toContain(`<use href="#svg3_p"/><use xlink:href="#svg3_p"/>`);
    expect(r.svg).toContain(`<textPath href="#svg3_p">a</textPath>`);
    expect(r.svg).not.toMatch(/"#p"|url\(#g\)/);
  });

  it("註解拿掉；XML 的實體、數字字元參照照留；單引號的值裡的雙引號換成 &quot;", () => {
    const r = ok(`<!-- 說明 --><text font-family='a "b"'>甲 &amp; 乙 &#x4e2d;&#20013;</text>`);
    expect(r.svg).not.toContain("說明");
    expect(r.svg).toContain(`甲 &amp; 乙 &#x4e2d;&#20013;`);
    expect(r.svg).toContain(`font-family="a &quot;b&quot;"`);
  });

  it("用到現在判斷看不看得到的程式不認得的寫法時記下來（當作看得到）", () => {
    expect(ok(`<circle r="4" fill="red"/>`).opaque).toBe(false);
    for (const c of [
      `<defs><filter id="f"><feGaussianBlur stdDeviation="2"/></filter></defs><circle r="4" filter="url(#f)"/>`,
      `<defs><mask id="m"><rect width="9" height="9" fill="white"/></mask></defs><circle r="4" mask="url(#m)"/>`,
      `<defs><clipPath id="c"><rect width="9" height="9"/></clipPath></defs><circle r="4" style="clip-path:url(#c)"/>`,
      `<defs><marker id="k"><path d="M0 0L5 5"/></marker></defs><path d="M0 0L9 9" marker-end="url(#k)"/>`,
      `<defs><pattern id="p" width="4" height="4"><circle r="1"/></pattern></defs><rect width="9" height="9" fill="url(#p)"/>`,
      `<defs><circle id="d" r="3"/></defs><use href="#d"/>`,
      `<defs><path id="q" d="M0 0L9 0"/></defs><text><textPath href="#q">字</textPath></text>`,
    ])
      expect(ok(c).opaque).toBe(true);
  });

  it("包著 <svg>、動畫元素、會執行程式或載入外面東西的元素：回錯誤（寫明哪裡不行）", () => {
    expect(errorsOf(`<svg viewBox="0 0 10 10"><circle r="1"/></svg>`)).toMatch(/不要包 <svg>/);
    expect(errorsOf(`<g><svg/></g>`)).toMatch(/不要包 <svg>/);
    expect(errorsOf(`<circle r="1"><animate attributeName="r" values="1;2" dur="1s"/></circle>`)).toMatch(/不能有動畫（<animate>）.*at、rotate、scale、opacity/);
    expect(errorsOf(`<g><set attributeName="x" to="1"/></g>`)).toMatch(/不能有動畫（<set>）/);
    expect(errorsOf(`<animateTransform attributeName="transform" type="rotate" values="0;9" dur="1s"/>`)).toMatch(/不能有動畫/);
    for (const tag of ["script", "foreignObject", "image", "style", "a", "iframe", "metadata"]) expect(errorsOf(`<${tag}></${tag}>`)).toMatch(new RegExp(`不能用 <${tag}>`));
    expect(errorsOf(`<defs><filter id="f"><feImage href="#x"/></filter></defs>`)).toMatch(/不能用 <feImage>/);
    expect(errorsOf(`<v:circle xmlns:v="http://www.w3.org/2000/svg" r="1"/>`)).toMatch(/元素名稱不能有前綴/);
  });

  it("屬性：on… 事件、xmlns、有前綴的屬性（xlink:href、xml:space、xml:lang 以外）都不行", () => {
    expect(errorsOf(`<circle r="1" onclick="x()"/>`)).toMatch(/onclick/);
    expect(errorsOf(`<circle r="1" ONLOAD="x()"/>`)).toMatch(/ONLOAD/);
    expect(errorsOf(`<g xmlns="http://www.w3.org/1999/xhtml"/>`)).toMatch(/xmlns/);
    expect(errorsOf(`<g xmlns:xlink="http://www.w3.org/1999/xlink"/>`)).toMatch(/xmlns/);
    expect(errorsOf(`<g xml:base="http://x/"/>`)).toMatch(/xml:base/);
    expect(errorsOf(`<text xml:space="preserve" xml:lang="zh">a</text>`)).toBe("");
  });

  it("連結只能是片段裡的 #id；url() 只能是 url(#id)；反斜線、image-set( 這類不行", () => {
    expect(errorsOf(`<use href="http://x/a.svg#b"/>`)).toMatch(/href 只能是 #id/);
    expect(errorsOf(`<use href=" #a "/><g id="a"/>`)).toMatch(/href 只能是 #id/);
    expect(errorsOf(`<use href="#nope"/>`)).toMatch(/找不到 id「nope」/);
    expect(errorsOf(`<rect fill="url(http://x/a.png)"/>`)).toMatch(/url\(#id\)/);
    expect(errorsOf(`<rect fill="url(#nope)"/>`)).toMatch(/找不到 id「nope」/);
    expect(errorsOf(`<rect fill="url(data:image/png;base64,AA)"/>`)).toMatch(/url\(#id\)/);
    expect(errorsOf(`<rect style="fill:u\\72 l(http://x)"/>`)).toMatch(/反斜線/);
    expect(errorsOf(`<rect style="mask-image: image-set('http://x/a.png' 1x)"/>`)).toMatch(/image-set\(/);
    expect(errorsOf(`<rect style="mask-image: IMAGE('a.png')"/>`)).toMatch(/image\(/i);
    expect(errorsOf(`<rect style="mask-image: cross-fade(a, b)"/>`)).toMatch(/cross-fade\(/);
    expect(errorsOf(`<rect style="fill: element(#a)"/>`)).toMatch(/element\(/);
    // 第六輪複查：有前綴的（-webkit-cross-fade 原本沒擋到）、src(
    expect(errorsOf(`<rect style="mask-image:-webkit-cross-fade(url(#a), url(#a), 50%)"/><g id="a"/>`)).toMatch(/cross-fade\(/);
    expect(errorsOf(`<rect style="mask-image:src('http://x/a.png')"/>`)).toMatch(/src\(/);
    expect(errorsOf(`<rect style="background:-moz-element(#a)"/><g id="a"/>`)).toMatch(/element\(/);
    expect(errorsOf(`<use href="&#x68;ttp://x/a.svg#b"/>`)).toMatch(/href 只能是 #id/); // 字元參照解開再判斷
  });

  it("id：英文字母、數字、_ . -（開頭是字母或 _），不能重複", () => {
    expect(errorsOf(`<rect id="1a"/>`)).toMatch(/id「1a」/);
    expect(errorsOf(`<rect id="a b"/>`)).toMatch(/id「a b」/);
    expect(errorsOf(`<rect id="甲"/>`)).toMatch(/id「甲」/);
    expect(errorsOf(`<rect id="a"/><circle id="a"/>`)).toMatch(/id「a」重複/);
    expect(errorsOf(`<rect id="_a.b-1"/>`)).toBe("");
  });

  it("要是完整的 XML（寫錯時整張圖都讀不出來）", () => {
    expect(errorsOf(`<g><circle r="1"></g>`)).toMatch(/標籤沒有成對/);
    expect(errorsOf(`<g>`)).toMatch(/標籤沒有成對/);
    expect(errorsOf(`</g>`)).toMatch(/標籤沒有成對/);
    expect(errorsOf(`<circle r="1" r="2"/>`)).toMatch(/重複的屬性 r/);
    expect(errorsOf(`<circle r=1/>`)).toMatch(/寫法不對/);
    expect(errorsOf(`<circle r="1"`)).toMatch(/寫法不對/);
    expect(errorsOf(`<circle r="<"/>`)).toMatch(/寫法不對|</);
    expect(errorsOf(`<text>a & b</text>`)).toMatch(/&/);
    expect(errorsOf(`<text>&nbsp;</text>`)).toMatch(/&nbsp;/);
    expect(errorsOf(`<text>&#0;</text>`)).toMatch(/&#0;/);
    expect(errorsOf(`<text>&#xD800;</text>`)).toMatch(/&#xD800;/);
    expect(errorsOf(`<text>a\u0001</text>`)).toMatch(/控制字元/);
    expect(errorsOf(`<text>a]]>b</text>`)).toMatch(/\]\]>/);
    expect(errorsOf(`<!DOCTYPE svg><circle r="1"/>`)).toMatch(/<!DOCTYPE>/);
    expect(errorsOf(`<text><![CDATA[x]]></text>`)).toMatch(/CDATA/);
    expect(errorsOf(`<?xml version="1.0"?><circle r="1"/>`)).toMatch(/<\?…\?>/);
    expect(errorsOf(`<!-- a -- b --><circle r="1"/>`)).toMatch(/註解/);
    expect(errorsOf(`<!-- a ---><circle r="1"/>`)).toMatch(/註解/);
    expect(errorsOf(`<!-- 沒有結尾 <circle r="1"/>`)).toMatch(/註解/);
    expect(errorsOf(`a < b`)).toMatch(/寫法不對|</);
  });

  it("外審 P2：註解拿掉後前後的文字接起來不會變成 ]]>；整張圖用 XML 解析器讀得出來", () => {
    const tricky = [
      `<text>標籤]]<!-- 註解 -->></text>`,
      `<text>a]<!--x-->]<!--y-->>b</text>`,
      `<text x="1" font-family='a "b" &gt; c'>x &lt; y &amp;&#62; z > w</text>`,
      `<!-- 開頭 --><g><!-- 中間 --><circle r="4" fill="red"/></g><!-- 結尾 -->`,
    ];
    for (const c of tricky) {
      const r = ok(c);
      expect(r.svg).not.toContain("]]>");
      const fig = renderFigure({ ...BASE, elements: [{ type: "svg", at: [5, 2.5], content: c }] } as FigureSpec);
      const doc = new DOMParser().parseFromString(fig.svg, "image/svg+xml");
      expect([c, doc.getElementsByTagName("parsererror").length]).toEqual([c, 0]);
    }
  });

  it("content 要是非空的字串，最多 50,000 字", () => {
    expect(FRAGMENT_LIMITS.maxChars).toBe(50000);
    expect(errorsOf(undefined)).toMatch(/content/);
    expect(errorsOf("  ")).toMatch(/content/);
    const exact = `<g>${" ".repeat(50000 - 7)}</g>`;
    expect(exact.length).toBe(50000);
    expect(errorsOf(exact)).toBe("");
    expect(errorsOf(exact + " ")).toMatch(/50,000/);
  });
});

describe("spec 層的檢查（draw_figure 畫之前）", () => {
  const svg = (extra: Record<string, unknown> = {}) => ({ type: "svg", at: [0, 0], content: `<circle r="4" fill="red"/>`, ...extra });
  it("合格的回傳空的；寫明是第幾個元素", () => {
    expect(fragmentSpecErrors({ elements: [{ type: "point", at: [0, 0] }, svg()] } as FigureSpec)).toEqual([]);
    expect(fragmentSpecErrors({ elements: [{ type: "point", at: [0, 0] }, svg({ content: "<script/>" })] } as FigureSpec).join("\n")).toMatch(/^elements\[1\]（svg）：.*<script>/);
  });
  it("最多 10 個片段", () => {
    expect(FRAGMENT_LIMITS.maxFragments).toBe(10);
    expect(fragmentSpecErrors({ elements: Array.from({ length: 10 }, () => svg()) } as FigureSpec)).toEqual([]);
    expect(fragmentSpecErrors({ elements: Array.from({ length: 11 }, () => svg()) } as FigureSpec).join("\n")).toMatch(/最多 10 個/);
  });
  it("沒有 at 時不能用 rotate、scale（opacity 可以）；scale 要是正數", () => {
    expect(fragmentSpecErrors({ elements: [svg({ at: undefined, rotate: 30 })] } as FigureSpec).join("\n")).toMatch(/沒有 at.*rotate、scale/);
    expect(fragmentSpecErrors({ elements: [svg({ at: undefined, scale: 2 })] } as FigureSpec).join("\n")).toMatch(/沒有 at.*rotate、scale/);
    expect(fragmentSpecErrors({ elements: [svg({ at: undefined, opacity: 0.5 })] } as FigureSpec)).toEqual([]);
    expect(fragmentSpecErrors({ elements: [svg({ scale: 0 })] } as FigureSpec).join("\n")).toMatch(/scale 要是正數/);
    expect(fragmentSpecErrors({ elements: [svg({ scale: -1 })] } as FigureSpec).join("\n")).toMatch(/scale 要是正數/);
    // 式子只有動畫才行
    expect(fragmentSpecErrors({ animation: { duration: 2 }, elements: [svg({ scale: "1+t", rotate: "90*t" })] } as FigureSpec)).toEqual([]);
    expect(fragmentSpecErrors({ elements: [svg({ scale: "1+t" })] } as FigureSpec).join(SEP)).toMatch(/scale 要是正數/);
    expect(fragmentSpecErrors({ elements: [svg({ rotate: "90*t" })] } as FigureSpec).join(SEP)).toMatch(/rotate 要是數字/);
  });
  it("指引裡 SVG 片段的範例都畫得出來（沒有警告；動畫版也是）", () => {
    const text = GUIDES.figure.text;
    const sec = text.slice(text.indexOf("## 4. SVG 片段"), text.indexOf("## 5. "));
    const specs = [...sec.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]) as FigureSpec);
    expect(specs).toHaveLength(2);
    for (const sp of specs) {
      expect(fragmentSpecErrors(sp)).toEqual([]);
      const r = renderFigure(sp);
      expect([r.warnings, r.drawn]).toEqual([[], true]);
    }
    const moving = { ...specs[0], animation: { duration: 3 }, elements: [specs[0].elements[0], { ...specs[0].elements[1], at: ["2*t-3", "sin(2*t-3)"] }] } as unknown as FigureSpec;
    expect(fragmentSpecErrors(moving)).toEqual([]);
    const a = renderAnimatedFigure(moving);
    expect([a.warnings, a.drawn]).toEqual([[], true]);
    expect(a.svg).toMatch(/<animateTransform attributeName="transform" type="translate"/);
  });

  it("第一輪複查：animation 是陣列時不算動畫（和畫的時候一樣）；style 不能用（透明度寫在 opacity）", () => {
    expect(fragmentSpecErrors({ animation: [], elements: [svg({ rotate: "30*t" })] } as unknown as FigureSpec).join(SEP)).toMatch(/rotate 要是數字/);
    expect(fragmentSpecErrors({ elements: [svg({ style: { opacity: 0.5 } })] } as unknown as FigureSpec).join(SEP)).toMatch(/沒有 style.*opacity/);
    const r = renderFigure({ ...BASE, elements: [svg({ at: [5, 2.5], style: { opacity: 0.5 } })] } as unknown as FigureSpec);
    expect(r.warnings.join(SEP)).toMatch(/沒有 style/);
  });

  it("外審 P3：opacity 和 rotate、scale 一樣，靜態要是數字，動畫才能寫成式子", () => {
    expect(fragmentSpecErrors({ elements: [svg({ opacity: "0" })] } as unknown as FigureSpec).join(SEP)).toMatch(/opacity 要是 0～1 的數字/);
    expect(fragmentSpecErrors({ animation: { duration: 2 }, elements: [svg({ opacity: "1-t/2" })] } as unknown as FigureSpec)).toEqual([]);
    expect(fragmentSpecErrors({ elements: [svg({ opacity: 0.4 })] } as unknown as FigureSpec)).toEqual([]);
    const r = renderFigure({ ...BASE, elements: [svg({ at: [5, 2.5], opacity: "0" })] } as unknown as FigureSpec);
    expect([r.drawn, r.warnings.join(SEP)]).toEqual([false, expect.stringMatching(/opacity 要是 0～1 的數字/)]);
  });

  it("算進階功能（要先讀進階繪圖指引）；指引寫了片段的寫法", () => {
    expect(advancedFeatures({ elements: [svg()] })).toContain("SVG 片段（svg）");
    expect(GUIDES.figure.text).toContain(`type:"svg"`);
    expect(GUIDES.figure.when).toMatch(/SVG 片段/);
  });
});

// 200×120、範圍 0～10 × 0～5、等比例：每單位 12.8 像素，(5, 2.5) 在畫布的 (100, 60)
const BASE = { width: 200, height: 120, view: { xMin: 0, xMax: 10, yMin: 0, yMax: 5 } };

describe("畫出來的樣子", () => {
  it("有 at：原點對準錨點；rotate 逆時針（SVG 是順時針，所以取負號）、scale 以錨點為中心", () => {
    const a = renderFigure({ ...BASE, elements: [{ type: "svg", at: [5, 2.5], content: `<circle r="4" fill="red"/>` }] } as FigureSpec);
    expect(a.warnings).toEqual([]);
    expect(a.svg).toContain(`<g transform="translate(100 60)"><circle r="4" fill="red"/></g>`);
    expect(a.drawn).toBe(true);
    const b = renderFigure({ ...BASE, elements: [{ type: "svg", at: [5, 2.5], rotate: 30, scale: 2, content: `<circle r="4" fill="red"/>` }] } as FigureSpec);
    expect(b.svg).toContain(`<g transform="translate(100 60)"><g transform="rotate(-30)"><g transform="scale(2)"><circle r="4" fill="red"/></g></g></g>`);
  });

  it("at 可以是點的名稱；id 前綴用元素的序號", () => {
    const r = renderFigure({ ...BASE, elements: [{ type: "point", at: [5, 2.5], name: "P" }, { type: "svg", at: "P", content: `<circle id="c" r="4" fill="red"/>` }] } as FigureSpec);
    expect(r.svg).toContain(`<g transform="translate(100 60)"><circle id="svg1_c" r="4" fill="red"/></g>`);
  });

  it("沒有 at：整張畫布的像素座標；opacity 整個片段一起透明", () => {
    const r = renderFigure({ ...BASE, elements: [{ type: "svg", opacity: 0.5, content: `<rect width="200" height="100" fill="#fef3c7"/>` }] } as FigureSpec);
    expect(r.svg).toContain(`<g opacity="0.5">\n<g><rect width="200" height="100" fill="#fef3c7"/></g>\n</g>`);
  });

  it("照 elements 的順序疊在圖形那一層，標籤照舊在最上面", () => {
    const r = renderFigure({
      ...BASE,
      elements: [
        { type: "segment", from: [0, 0], to: [10, 5], label: "L" },
        { type: "svg", at: [5, 2.5], content: `<circle r="4" fill="red"/>` },
        { type: "circle", center: [5, 2.5], radius: 1 },
      ],
    } as FigureSpec);
    const s = r.svg;
    expect(s.indexOf("<line")).toBeLessThan(s.indexOf(`fill="red"`));
    expect(s.indexOf(`fill="red"`)).toBeLessThan(s.indexOf("<ellipse cx"));
    expect(s.indexOf("<ellipse cx")).toBeLessThan(s.indexOf(">L<"));
  });

  it("不合格的片段（圖檔裡的 spec 被改過）：不畫、記警告", () => {
    const r = renderFigure({ ...BASE, elements: [{ type: "svg", at: [5, 2.5], content: `<script>alert(1)</script>` }] } as FigureSpec);
    expect(r.svg).not.toContain("script");
    expect(r.warnings.join("\n")).toMatch(/elements\[0\]（svg）：.*<script>/);
    expect(r.drawn).toBe(false);
    const s = renderFigure({ ...BASE, elements: [{ type: "svg", rotate: 30, content: `<circle r="4" fill="red"/>` }] } as FigureSpec);
    expect(s.warnings.join("\n")).toMatch(/沒有 at.*rotate、scale/);
    expect(s.drawn).toBe(false);
    const t = renderFigure({ ...BASE, elements: [{ type: "svg", at: [5, 2.5], scale: "abc", content: `<circle r="4" fill="red"/>` }] } as unknown as FigureSpec);
    expect(t.warnings.join("\n")).toMatch(/scale 要是數字/);
    expect(t.drawn).toBe(false);
  });

  it("看不看得到：一般的照現有的判斷；用到不認得的寫法時當作看得到", () => {
    const none = renderFigure({ ...BASE, elements: [{ type: "svg", at: [5, 2.5], content: `<circle r="4" fill="none"/>` }] } as FigureSpec);
    expect(none.drawn).toBe(false);
    const pattern = renderFigure({
      ...BASE,
      elements: [{ type: "svg", at: [5, 2.5], content: `<defs><pattern id="p" width="4" height="4" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" fill="red"/></pattern></defs><rect width="40" height="40" fill="url(#p)"/>` }],
    } as FigureSpec);
    expect(pattern.drawn).toBe(true);
    expect(pattern.visibleElements).toEqual([0]);
    // <use> 畫的東西現有的判斷看不到（<defs> 裡的不畫）：靠「不認得的寫法當作看得到」
    const use = renderFigure({ ...BASE, elements: [{ type: "svg", at: [5, 2.5], content: `<defs><circle id="d" r="5" fill="red"/></defs><use href="#d"/>` }] } as FigureSpec);
    expect(use.drawn).toBe(true);
    // 濾鏡在沒有填色、框線的圖形上也畫得出東西（feFlood 填滿濾鏡範圍）：現有的判斷算看不到
    const flood = renderFigure({ ...BASE, elements: [{ type: "svg", at: [5, 2.5], content: `<defs><filter id="f"><feFlood flood-color="red"/></filter></defs><rect width="20" height="20" fill="none" filter="url(#f)"/>` }] } as FigureSpec);
    expect(flood.drawn).toBe(true);
    // 整個片段透明度是 0：還是看不到
    const hidden = renderFigure({ ...BASE, elements: [{ type: "svg", at: [5, 2.5], opacity: 0, content: `<defs><circle id="d" r="5" fill="red"/></defs><use href="#d"/>` }] } as FigureSpec);
    expect(hidden.drawn).toBe(false);
  });

  it("第一輪複查 P2：用 style 屬性、<tspan> 畫的片段也算看得到（現有的判斷不讀 style、不算 tspan）", () => {
    for (const c of [
      `<line x1="10" y1="10" x2="60" y2="60" style="stroke:#f00;stroke-width:4"/>`,
      `<g fill="none"><path d="M10 10 L50 10 L50 50 Z" style="fill:#f00"/></g>`,
      `<circle r="20" fill="none" style="fill:red"/>`,
      `<text x="0" y="0" font-size="30"><tspan>Hello</tspan></text>`,
    ]) {
      expect(ok(c).opaque).toBe(true);
      const r = renderFigure({ ...BASE, elements: [{ type: "svg", at: [5, 2.5], content: c }] } as FigureSpec);
      expect(r.drawn).toBe(true);
    }
  });

  it("畫的時候也只畫前 10 個片段（圖檔裡的 spec 被改過時）", () => {
    const r = renderFigure({ ...BASE, elements: Array.from({ length: 11 }, () => ({ type: "svg", at: [5, 2.5], content: `<circle r="4" fill="red"/>` })) } as FigureSpec);
    expect(r.svg.match(/fill="red"/g)).toHaveLength(10);
    expect(r.warnings.join(SEP)).toMatch(/elements\[10\]（svg）：一張圖最多 10 個 SVG 片段/);
  });

  it("沒給 view 時，自動範圍包含片段的錨點", () => {
    const r = renderFigure({ elements: [{ type: "point", at: [0, 0] }, { type: "svg", at: [10, 5], content: `<circle r="4" fill="red"/>` }] } as FigureSpec);
    expect(r.view.xMax).toBeGreaterThanOrEqual(10);
    expect(r.view.yMax).toBeGreaterThanOrEqual(5);
  });
});

/** transform 屬性裡某個變換的數字 */
const nums = (svg: string, fn: string, nth = 0): number[] => {
  const all = [...svg.matchAll(new RegExp(`${fn}\\(([^)]*)\\)`, "g"))];
  return all[nth][1].trim().split(/[\s,]+/).map(Number);
};

describe("動畫", () => {
  const SPEC = {
    ...BASE,
    animation: { duration: 2 },
    elements: [{ type: "svg", at: ["2+2*t", 2.5], rotate: "90*t", scale: "1+t", opacity: "0.5+0.25*t", content: `<defs><filter id="f"><feGaussianBlur stdDeviation="2"/></filter></defs><circle r="4" fill="red" filter="url(#f)"/>` }],
  } as unknown as FigureSpec;

  it("at、rotate、scale 換成 <animateTransform>（每一層一種），透明度是 <animate>；片段的內容只出現一次", () => {
    const r = renderAnimatedFigure(SPEC);
    expect(r.svg).toMatch(/<animateTransform attributeName="transform" type="translate" values="[^"]+"/);
    expect(r.svg).toMatch(/<animateTransform attributeName="transform" type="rotate" values="[^"]+"/);
    expect(r.svg).toMatch(/<animateTransform attributeName="transform" type="scale" values="[^"]+"/);
    expect(r.svg).not.toMatch(/<animate attributeName="transform"/);
    expect(r.svg).toMatch(/<animate attributeName="opacity"/);
    expect(r.svg.match(/feGaussianBlur/g)).toHaveLength(1);
    expect(r.warnings.join("\n")).not.toMatch(/不夠流暢/);
  });

  it("第一輪複查 P3：scale 的式子某一格是 0（從 0 放大出現）：照常補間，不會整個改成逐格播放", () => {
    const grow = { ...BASE, animation: { duration: 2 }, elements: [{ type: "svg", at: [5, 2.5], scale: "t", content: `<circle r="10" fill="red"/>` }] } as unknown as FigureSpec;
    expect(fragmentSpecErrors(grow)).toEqual([]);
    const r = renderAnimatedFigure(grow);
    expect(r.warnings).toEqual([]);
    expect(r.svg).toMatch(/<animateTransform attributeName="transform" type="scale" values="0;/);
    expect(r.svg.match(/fill="red"/g)).toHaveLength(1);
    // spec 裡直接寫的數字照舊要是正數
    expect(fragmentSpecErrors({ elements: [{ type: "svg", at: [0, 0], scale: 0, content: `<circle r="4"/>` }] } as unknown as FigureSpec).join(SEP)).toMatch(/scale 要是正數/);
  });

  it("第二輪複查 P3：有 show 時還沒出現的格子 scale 是負數：當成 0，照常補間；scale 是 0 的格子算看不到", () => {
    const late = { ...BASE, animation: { duration: 2 }, elements: [{ type: "svg", at: [5, 2.5], show: [1], scale: "t-1", content: `<circle r="10" fill="red"/>` }] } as unknown as FigureSpec;
    expect(fragmentSpecErrors(late)).toEqual([]);
    const r = renderAnimatedFigure(late);
    expect(r.warnings).toEqual([]);
    expect(r.svg).toMatch(/<animateTransform attributeName="transform" type="scale" values="0;/);
    expect(r.svg.match(/fill="red"/g)).toHaveLength(1);
    // 用到「當作看得到」的寫法（style）、scale 每一格都是 0：還是看不到
    const flat = renderAnimatedFigure({ ...BASE, animation: { duration: 2 }, elements: [{ type: "svg", at: [5, 2.5], scale: "0*t", content: `<circle r="10" style="fill:red"/>` }] } as unknown as FigureSpec);
    expect(flat.drawn).toBe(false);
    const still = renderFigure({ ...BASE, elements: [{ type: "svg", at: [5, 2.5], scale: 0, content: `<circle r="10" style="fill:red"/>` }] } as FigureSpec);
    expect([still.drawn, still.warnings]).toEqual([false, []]);
    for (const c of [`<circle r="10" fill="red"/>`, `<defs><filter id="f"><feFlood flood-color="red"/></filter></defs><rect width="20" height="20" fill="red" filter="url(#f)"/>`]) {
      const z = renderFigure({ ...BASE, elements: [{ type: "svg", at: [5, 2.5], scale: 0, content: c }] } as FigureSpec);
      expect([c, z.drawn]).toEqual([c, false]);
    }
  });

  it("外審 P2：只有 <tspan> 的片段配上 show、flash（透明度比 1 低的時候）不會被判成整輪看不到", () => {
    const spec = {
      ...BASE,
      animation: { duration: 2 },
      elements: [{ type: "svg", at: [5, 2.5], show: [0.05, 0.35], flash: [0], content: `<text font-size="20"><tspan>字</tspan></text>` }],
    } as unknown as FigureSpec;
    const r = renderAnimatedFigure(spec);
    expect(r.drawn).toBe(true);
    // 完全透明的照舊看不到
    const hidden = renderAnimatedFigure({ ...spec, elements: [{ ...(spec.elements[0] as object), opacity: 0 }] } as unknown as FigureSpec);
    expect(hidden.drawn).toBe(false);
  });

  it("第八輪複查 P2：單引號屬性裡的 url(\"#g\")，逐格播放加序號之後引用都對得到", () => {
    const spec = {
      ...BASE,
      animation: { duration: 2 },
      elements: [
        {
          type: "svg",
          at: [5, 2.5],
          rotate: "10/(t-1)",
          content: `<defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs><circle r="10" style='fill:url("#g")'/><rect width="5" height="5" fill='URL( "#g" )'/>`,
        },
      ],
    } as unknown as FigureSpec;
    expect(ok(`<defs><linearGradient id="g"/></defs><circle style='fill:url("#g")'/>`).svg).toContain(`style="fill:url(#svg0_g)"`);
    const r = renderAnimatedFigure(spec);
    const ids = new Set([...r.svg.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    const refs = [...r.svg.matchAll(/url\(\s*(?:&quot;|['"])?#([^)'"&\s]+)/gi)].map((m) => m[1]);
    expect(refs.length).toBeGreaterThan(2);
    for (const ref of refs) expect([ref, ids.has(ref)]).toEqual([ref, true]);
  });

  it("第二次外審 P2：逐格播放加序號只改屬性，文字裡的 id=\"、url(#…) 不動，整張圖讀得出來", () => {
    const content = `<defs><filter id="f"><feGaussianBlur stdDeviation="1"/></filter></defs><text>欄位 id="示例 url(#f) href="#f"</text><circle id="c" r="4" fill="red" filter="url(#f)"/>`;
    const r = renderAnimatedFigure({ ...BASE, animation: { duration: 2 }, elements: [{ type: "svg", at: [5, 2.5], rotate: "10/(t-1)", content }] } as unknown as FigureSpec);
    const doc = new DOMParser().parseFromString(r.svg, "image/svg+xml");
    expect(doc.getElementsByTagName("parsererror").length).toBe(0);
    const texts = Array.from(doc.getElementsByTagName("text")).map((t) => t.textContent);
    expect(texts.length).toBeGreaterThan(1);
    expect(new Set(texts)).toEqual(new Set([`欄位 id="示例 url(#f) href="#f"`]));
    const ids = Array.from(doc.querySelectorAll("[id]")).map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of Array.from(doc.getElementsByTagName("circle"))) expect(ids).toContain(/#([^)]+)/.exec(c.getAttribute("filter")!)![1]);
  });

  it("suffixIds：只改標籤上的 id 與引用（含單引號的屬性），文字、註解照原樣", () => {
    const out = suffixIds(`<g id='a'><text>id="a" url(#a)</text><use href="#a"/><rect fill="url(#a)" style="clip-path:url(#b)"/><!-- id="a" --></g>`, 3);
    expect(out).toBe(`<g id="a-3"><text>id="a" url(#a)</text><use href="#a-3"/><rect fill="url(#a-3)" style="clip-path:url(#b)"/><!-- id="a" --></g>`);
    expect(suffixIds(`<rect fill="red"/>`, 2)).toBe(`<rect fill="red"/>`);
  });

  it("第二次外審 P3：兩格之間淡入、同時縮小（兩端一個透明度是 0、一個縮放是 0）：中間看得到", () => {
    const r = renderAnimatedFigure({
      ...BASE,
      animation: { duration: 2, fps: 8 },
      elements: [{ type: "svg", at: [5, 2.5], opacity: "t <= 0.5 ? 0 : 1", scale: "t < 0.625 ? 1 : 0", content: `<text font-size="20"><tspan>字</tspan></text>` }],
    } as unknown as FigureSpec);
    expect(r.drawn).toBe(true);
    // 兩端的透明度都是 0（縮放怎麼變都一樣）：中間照舊看不到
    const dark = renderAnimatedFigure({
      ...BASE,
      animation: { duration: 2, fps: 8 },
      elements: [{ type: "svg", at: [5, 2.5], opacity: 0, scale: "t < 0.625 ? 1 : 0", content: `<text font-size="20"><tspan>字</tspan></text>` }],
    } as unknown as FigureSpec);
    expect(dark.drawn).toBe(false);
  });

  it("第三次外審 P3：透明度照寫進 SVG 的值（小數第 2 位）判斷：0.004 寫成 0，算看不到", () => {
    const tspan = `<text font-size="20"><tspan>字</tspan></text>`;
    const faint = renderFigure({ ...BASE, elements: [{ type: "svg", at: [5, 2.5], opacity: 0.004, content: tspan }] } as FigureSpec);
    expect([faint.svg.includes(`opacity="0"`), faint.drawn]).toEqual([true, false]);
    const light = renderFigure({ ...BASE, elements: [{ type: "svg", at: [5, 2.5], opacity: 0.006, content: tspan }] } as FigureSpec);
    expect([light.svg.includes(`opacity="0.01"`), light.drawn]).toEqual([true, true]);
    const fade = renderAnimatedFigure({ ...BASE, animation: { duration: 2 }, elements: [{ type: "svg", at: [5, 2.5], opacity: "0.002*t", content: tspan }] } as unknown as FigureSpec);
    expect(fade.drawn).toBe(false);
  });

  it("第八輪複查 P3：出現的時間比一格還短（兩格之間取樣）也照「當作看得到」的規則", () => {
    const r = renderAnimatedFigure({
      ...BASE,
      animation: { duration: 2 },
      elements: [{ type: "svg", at: [5, 2.5], show: [0.05, 0.06], content: `<text font-size="20"><tspan>字</tspan></text>` }],
    } as unknown as FigureSpec);
    expect(r.drawn).toBe(true);
    // 前後兩格都看不到（整個片段透明度是 0）、位置在動：兩格之間照舊看不到
    const zero = renderAnimatedFigure({
      ...BASE,
      animation: { duration: 2 },
      elements: [{ type: "svg", at: ["2+t", 2.5], opacity: 0, content: `<circle r="10" fill="red" style="stroke:none"/>` }],
    } as unknown as FigureSpec);
    expect(zero.drawn).toBe(false);
  });

  it("外審 P3：片段改成逐格播放時，每一格的 id 都不一樣（引用跟著改）；取樣成靜態圖也不重複", () => {
    const spec = {
      ...BASE,
      animation: { duration: 2 },
      elements: [{ type: "svg", at: [5, 2.5], rotate: "10/(t-1)", content: `<defs><filter id="f"><feGaussianBlur stdDeviation="2"/></filter></defs><circle r="5" fill="red" filter="url(#f)"/>` }],
    } as unknown as FigureSpec;
    const r = renderAnimatedFigure(spec);
    const ids = [...r.svg.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.filter((id) => id.startsWith("svg0_f")).length).toBeGreaterThan(1); // 真的逐格播放
    expect(new Set(ids).size).toBe(ids.length);
    // 每一份的引用指到自己那一份
    for (const m of r.svg.matchAll(/filter="url\(#([^)]+)\)"/g)) expect(ids).toContain(m[1]);
    for (const t of [0.5, 1.5]) {
      const frameIds = [...svgAt(r.svg, t).matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
      expect(new Set(frameIds).size).toBe(frameIds.length);
    }
  });

  it("四格照 SMIL 取樣：和那個時間的靜態圖一樣", () => {
    const r = renderAnimatedFigure(SPEC);
    const settings = animationSettings(SPEC, []);
    for (const t of [0, 0.5, 1, 1.5]) {
      const frame = svgAt(r.svg, t);
      expect(frame).not.toMatch(/<animate/);
      const still = renderFigure({ ...specAt(SPEC, t, settings), view: r.view } as FigureSpec).svg;
      for (const fn of ["translate", "rotate", "scale"]) {
        const got = nums(frame, fn);
        const want = nums(still, fn);
        got.forEach((g, i) => expect(g).toBeCloseTo(want[i] ?? (fn === "scale" ? want[0] : 0), 1));
      }
    }
  });
});

describe("動畫合併：transform 換成 <animateTransform>", () => {
  const s = animationSettings({ animation: { duration: 2 }, elements: [] } as unknown as FigureSpec, []);
  const times = [0, 1, 2];
  it("每一格都是同一種、只有一個變換：數字的個數一樣時線性補間", () => {
    expect(transformAnimation(["rotate(0)", "rotate(45)", "rotate(90)"], times, s)).toMatch(/^<animateTransform attributeName="transform" type="rotate" values="0;45;90"/);
    expect(transformAnimation(["translate(1, 2)", "translate(3 4)", "translate(5 6)"], times, s)).toMatch(/type="translate" values="1 2;3 4;5 6"/);
  });
  it("種類不一樣、有好幾個變換、不是變換：null（那個元素改成逐格播放）", () => {
    expect(transformAnimation(["translate(1 2)", "rotate(3)", "rotate(4)"], times, s)).toBeNull();
    expect(transformAnimation(["translate(1 2) rotate(3)", "translate(1 2) rotate(4)", "translate(1 2) rotate(5)"], times, s)).toBeNull();
    expect(transformAnimation(["matrix(1 0 0 1 0 0)", "matrix(1 0 0 1 1 0)", "matrix(1 0 0 1 2 0)"], times, s)).toBeNull();
  });
});

describe("四格取樣：<animateTransform>", () => {
  const doc = (anim: string, base = `transform="translate(5 5)"`) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g id="a" ${base}>${anim}<circle r="1"/></g></svg>`;
  const tf = (svg: string) => /<g id="a"(?: transform="([^"]*)")?/.exec(svg)![1] ?? "";

  it("values 線性補間；additive 沒寫時取代原本的 transform，sum 接在後面；動畫元素都拿掉", () => {
    const at1 = svgAt(doc(`<animateTransform attributeName="transform" type="rotate" values="0;90" dur="2s" repeatCount="indefinite"/>`), 1);
    expect(tf(at1)).toBe("rotate(45 0 0)");
    expect(at1).not.toMatch(/animateTransform/);
    expect(tf(svgAt(doc(`<animateTransform attributeName="transform" type="rotate" values="0;90" dur="2s" additive="sum"/>`), 1))).toBe("translate(5 5) rotate(45 0 0)");
    expect(tf(svgAt(doc(`<animateTransform attributeName="transform" type="rotate" values="0;90" dur="2s" additive="sum"/>`, ""), 1))).toBe("rotate(45 0 0)");
  });

  it("各種型別：值補成完整的數字（translate 的 ty 是 0、scale 的 sy 等於 sx、rotate 的中心是 0 0）", () => {
    const at1 = (type: string, values: string) => tf(svgAt(doc(`<animateTransform attributeName="transform" type="${type}" values="${values}" dur="2s"/>`), 1));
    expect(at1("translate", "10;20")).toBe("translate(15 0)");
    expect(at1("translate", "10,4;20 8")).toBe("translate(15 6)");
    expect(at1("scale", "1;3")).toBe("scale(2 2)");
    expect(at1("rotate", "0 10 10;90 20 20")).toBe("rotate(45 15 15)");
    expect(at1("rotate", "0;90 20 20")).toBe("rotate(45 10 10)");
    expect(at1("skewX", "0;30")).toBe("skewX(15)");
    expect(at1("skewY", "0;30")).toBe("skewY(15)");
    // 沒寫 type 是 translate
    expect(tf(svgAt(doc(`<animateTransform attributeName="transform" values="0;10" dur="2s"/>`), 1))).toBe("translate(5 0)");
  });

  it("discrete、keyTimes、from/to、begin、fill、重複：和 <animate> 一樣", () => {
    const one = (anim: string, t: number) => tf(svgAt(doc(anim), t));
    const d = `<animateTransform attributeName="transform" type="rotate" values="0;90" calcMode="discrete" dur="2s"/>`;
    expect(one(d, 0.9)).toBe("rotate(0 0 0)");
    expect(one(d, 1.1)).toBe("rotate(90 0 0)");
    const k = `<animateTransform attributeName="transform" type="rotate" values="0;90;180" keyTimes="0;0.25;1" dur="4s"/>`;
    expect(one(k, 1)).toBe("rotate(90 0 0)");
    expect(one(k, 2.5)).toBe("rotate(135 0 0)");
    expect(one(`<animateTransform attributeName="transform" type="rotate" from="0" to="90" dur="2s"/>`, 1)).toBe("rotate(45 0 0)");
    expect(one(`<animateTransform attributeName="transform" type="rotate" values="0;90" dur="2s" begin="1s"/>`, 0.5)).toBe("translate(5 5)");
    expect(one(`<animateTransform attributeName="transform" type="rotate" values="0;90" dur="2s" fill="freeze"/>`, 3)).toBe("rotate(90 0 0)");
    expect(one(`<animateTransform attributeName="transform" type="rotate" values="0;90" dur="2s"/>`, 3)).toBe("translate(5 5)");
    expect(one(`<animateTransform attributeName="transform" type="rotate" values="0;90" dur="2s" repeatCount="indefinite"/>`, 3)).toBe("rotate(45 0 0)");
  });

  it("好幾個：開始晚的優先；replace 蓋掉優先順序低的，sum 接在它後面", () => {
    const two = (a: string, b: string) => tf(svgAt(doc(a + b), 1.5));
    const early = `<animateTransform attributeName="transform" type="translate" values="0;20" dur="2s"/>`;
    expect(two(early, `<animateTransform attributeName="transform" type="rotate" values="0;90" dur="2s" begin="0.5s"/>`)).toBe("rotate(45 0 0)");
    expect(two(early, `<animateTransform attributeName="transform" type="rotate" values="0;90" dur="2s" begin="0.5s" additive="sum"/>`)).toBe("translate(15 0) rotate(45 0 0)");
    // 開始晚的寫在前面也一樣優先（不是照文件的順序）
    expect(two(`<animateTransform attributeName="transform" type="rotate" values="0;90" dur="2s" begin="0.5s"/>`, early)).toBe("rotate(45 0 0)");
    // 文件裡後面的、開始時間一樣：後面的優先
    expect(two(`<animateTransform attributeName="transform" type="rotate" values="0;90" dur="2s" additive="sum"/>`, early)).toBe("translate(15 0)");
  });

  it("用 href 指定目標（在別的地方）也算", () => {
    const s = `<svg xmlns="http://www.w3.org/2000/svg"><g id="a"><circle r="1"/></g><animateTransform href="#a" attributeName="transform" type="rotate" values="0;90" dur="2s"/></svg>`;
    expect(tf(svgAt(s, 1))).toBe("rotate(45 0 0)");
  });

  it("第一輪複查 P3：數字照 SVG 的文法讀（數字之間可以沒有空白；5. 不行）；attributeType=CSS 不播；原本的 transform 寫錯時當成空的", () => {
    const at1 = (anim: string, base?: string) => tf(svgAt(doc(anim, base), 1));
    expect(at1(`<animateTransform attributeName="transform" type="translate" values="10-5;30-5" dur="2s"/>`)).toBe("translate(20 -5)");
    expect(at1(`<animateTransform attributeName="transform" type="translate" values="1.5.5;3.5.5" dur="2s"/>`)).toBe("translate(2.5 0.5)");
    expect(at1(`<animateTransform attributeName="transform" type="translate" values="1e1 , 2;3e1,4" dur="2s"/>`)).toBe("translate(20 3)");
    expect(at1(`<animateTransform attributeName="transform" type="translate" values="5.;7." dur="2s"/>`)).toBe("translate(5 5)");
    expect(at1(`<animateTransform attributeName="transform" type="translate" values="5,;7," dur="2s"/>`)).toBe("translate(5 5)");
    expect(at1(`<animateTransform attributeName="transform" type="rotate" values="0;90" dur="2s" attributeType="CSS"/>`)).toBe("translate(5 5)");
    expect(at1(`<animateTransform attributeName="transform" type="rotate" values="0;90" dur="2s" additive="sum"/>`, `transform="translate(10,20),"`)).toBe("rotate(45 0 0)");
  });

  it("第二輪複查 P3：transform 清單的文法（原本的 transform 寫錯時當成沒有）", () => {
    for (const ok of ["", "  ", "translate(10 20) scale(2)", "translate(10,20)scale(2)", "translate(10-5)", "rotate(30,1,2)", "matrix(1 0 0 1 0 0)", "translate (5)", "translate(5), scale(2)", "skewX(1e2)", "translate(1e2.5)"])
      expect([ok, transformListValid(ok)]).toEqual([ok, true]);
    for (const bad of [",translate(10)", "translate(5.,0)", "translate(1e)", "translate(+-1)", "translate(10,,20)", "translate(10,20),", "translate(1,2,3)", "rotate(1,2)", "matrix(1 0 0 1 0)", "spin(3)", "translate(1) ,, scale(2)", "translate(1)x", "translate(1x", "translate(1 2", "translate(1 2]", "translate(1\u00a02)"])
      expect([bad, transformListValid(bad)]).toEqual([bad, false]);
    const at1 = (anim: string, base?: string) => tf(svgAt(doc(anim, base), 1));
    const sum = `<animateTransform attributeName="transform" type="rotate" values="0;90" dur="2s" additive="sum"/>`;
    expect(at1(sum, `transform="translate(5.,0)"`)).toBe("rotate(45 0 0)");
    expect(at1(sum, `transform="translate(10,,20)"`)).toBe("rotate(45 0 0)");
    expect(at1(sum, `transform="translate(10,20)scale(2)"`)).toBe("translate(10,20)scale(2) rotate(45 0 0)");
    // 數字之間是不換行空格：不合法，不播
    expect(at1(`<animateTransform attributeName="transform" type="translate" values="10\u00a05;30\u00a05" dur="2s"/>`)).toBe("translate(5 5)");
    // attributeType 前後有空白：不算 CSS（Chrome 當成 auto），照播
    expect(at1(`<animateTransform attributeName="transform" type="translate" values="0;20" dur="2s" attributeType=" CSS "/>`)).toBe("translate(10 0)");
  });

  it("不支援的寫法照舊停在原本的樣子", () => {
    const keep = (anim: string) => tf(svgAt(doc(anim), 1));
    const keep15 = (anim: string) => tf(svgAt(doc(anim), 1.5));
    expect(keep15(`<animateTransform attributeName="transform" type="rotate" values="0;abc" calcMode="discrete" dur="2s"/>`)).toBe("translate(5 5)");
    for (const a of [
      `<animateTransform attributeName="transform" type="rotate" by="90" dur="2s"/>`,
      `<animateTransform attributeName="transform" type="rotate" to="90" dur="2s"/>`,
      `<animateTransform attributeName="transform" type="rotate" values="0;90" accumulate="sum" dur="2s"/>`,
      `<animateTransform attributeName="transform" type="rotate" values="0;90" calcMode="paced" dur="2s"/>`,
      `<animateTransform attributeName="transform" type="rotate" values="0;90" calcMode="spline" keySplines="0 0 1 1" dur="2s"/>`,
      `<animateTransform attributeName="transform" type="spin" values="0;90" dur="2s"/>`,
      `<animateTransform attributeName="transform" type="rotate" values="0 1;90 2" dur="2s"/>`,
      `<animateTransform attributeName="transform" type="translate" values="1 2 3;4 5 6" dur="2s"/>`,
      `<animateTransform attributeName="transform" type="rotate" values="0;abc" dur="2s"/>`,
      `<animateTransform attributeName="transform" type="rotate" values="0;abc" calcMode="discrete" dur="2s"/>`,
      `<animateTransform attributeName="transform" type="rotate" values="0;0x10" calcMode="discrete" dur="2s"/>`,
      `<animateTransform attributeName="transform" type="rotate" values="0;Infinity" calcMode="discrete" dur="2s"/>`,
      `<animateTransform attributeName="gradientTransform" type="rotate" values="0;90" dur="2s"/>`,
      `<animate attributeName="transform" values="rotate(0);rotate(90)" dur="2s"/>`,
    ])
      expect(keep(a)).toBe("translate(5 5)");
  });
});

describe("白板上播放：<use>", () => {
  it("連結是 #id 的留著（id 跟著加前綴），指到外面、沒有連結的照舊拿掉", () => {
    const svg = inlineAnimation(
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="100"><defs><circle id="d" r="3"/></defs>` +
        `<use href="#d" x="10"/><use xlink:href="#d" x="20"/><use href="http://x/a.svg#d" x="30"/><use x="40"/><use href="data:image/png;base64,AA" x="50"/></svg>`,
    )!;
    const uses = Array.from(svg.querySelectorAll("use"));
    expect(uses.map((u) => u.getAttribute("x"))).toEqual(["10", "20"]);
    const id = svg.querySelector("circle")!.id;
    expect(id).toMatch(/^wbanim\d+_d$/);
    expect(uses[0].getAttribute("href")).toBe(`#${id}`);
    expect(uses[1].getAttributeNS("http://www.w3.org/1999/xlink", "href")).toBe(`#${id}`);
  });

  it("第二輪複查 P3：被拿掉的元素（a、foreignObject、style、別的命名空間）的 id 不算這張圖的", () => {
    for (const bad of [
      `<a id="appicon"/><use href="#appicon"/>`,
      `<foreignObject><g id="appicon"/></foreignObject><use href="#appicon"/>`,
      `<h:div xmlns:h="http://www.w3.org/1999/xhtml" id="appicon"/><use href="#appicon"/>`,
      `<style id="appicon"/><use xlink:href="#appicon"/>`,
      // 第三輪複查：被拿掉的 <use> 自己的 id、裡面的 id 也不算（一層接一層）
      `<use id="appicon" href="#ext"/><use href="#appicon"/>`,
      `<use href="#ext"><g id="appicon"/></use><use href="#appicon"/>`,
      `<use id="appicon" href="http://x/y.svg#a"/><use href="#appicon"/>`,
      `<use id="u2" href="#ext"/><use id="u1" href="#u2"/><use href="#u1"/>`,
    ]) {
      const svg = inlineAnimation(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="100">${bad}<g id="ok"/><use href="#ok" x="5"/></svg>`)!;
      const uses = Array.from(svg.querySelectorAll("use"));
      expect(uses.map((u) => u.getAttribute("x"))).toEqual(["5"]);
      expect(uses[0].getAttribute("href")).toMatch(/^#wbanim\d+_ok$/);
    }
  });

  it("指到這張圖以外的 id 的引用（feImage、textPath、url()、動畫的目標與 begin）改成一定不存在的 id", () => {
    const svg = inlineAnimation(
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="100">` +
        `<defs><filter id="f"><feImage href="#appicon"/><feImage xlink:href="#f"/></filter><path id="missing" d="M0 0L9 0"/></defs>` +
        `<text><textPath href="#appicon">a</textPath></text><rect id="r" width="9" height="9" fill="url(#appGrad)" stroke="url(#f)" style="filter:url( '#appFilter' )">` +
        `<animate attributeName="opacity" values="0;1" dur="1s" begin="appicon.click; r.end; 0.5s"/></rect>` +
        `<animate href="#appicon" attributeName="opacity" values="0;1" dur="1s"/><animate href="#r" attributeName="opacity" values="0;1" dur="1s"/></svg>`,
    )!;
    const html = svg.outerHTML;
    expect(html).not.toMatch(/appicon|appGrad|appFilter/);
    const none = svg.querySelector("feImage")!.getAttribute("href")!.slice(1);
    // 一定不存在：圖裡有 id="missing"，改名後的 id 和它不一樣
    expect(none).toMatch(/^wbanim\d+_missing_+$/);
    expect(svg.querySelector(`[id="${none}"]`)).toBeNull();
    const p = none.replace(/missing_+$/, "");
    expect(svg.querySelectorAll("feImage")[1].getAttributeNS("http://www.w3.org/1999/xlink", "href")).toBe(`#${p}f`);
    expect(svg.querySelector("textPath")!.getAttribute("href")).toBe(`#${none}`);
    const rect = svg.querySelector("rect")!;
    expect([rect.getAttribute("fill"), rect.getAttribute("stroke"), rect.getAttribute("style")]).toEqual([`url(#${none})`, `url(#${p}f)`, `filter:url( '#${none}' )`]);
    expect(rect.querySelector("animate")!.getAttribute("begin")).toBe(`${none}.click; ${p}r.end; 0.5s`);
    const top = Array.from(svg.children).filter((c) => c.localName === "animate");
    expect(top.map((a) => a.getAttribute("href"))).toEqual([`#${none}`, `#${p}r`]);
  });

  it("第五輪複查：沒有右括號的 url(、有 CSS 跳脫字元（反斜線）的值整個拿掉（瀏覽器照樣讀得到，會用到頁面上的漸層）", () => {
    const svg = inlineAnimation(
      `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">` +
        `<rect id="a" fill="url(#pg"/><rect id="b" style="fill:url(#pg"/><rect id="c" fill='url("#pg"'/><rect id="d" fill="url(#\\70 g)"/><rect id="e" fill="url('#\\70 g')"/>` +
        `<rect id="f" font-family="a\\b"/><rect id="g" fill="URL(#pg) url(#pg"/><rect id="h" fill="url(#pg)" stroke="red"/></svg>`,
    )!;
    const attrs = (id: string) => Array.from(svg.querySelector(`[id$="_${id}"]`)!.attributes).map((a) => a.name).filter((n) => n !== "id");
    for (const id of ["a", "b", "c", "d", "e", "f", "g"]) expect([id, attrs(id)]).toEqual([id, []]);
    expect(attrs("h")).toEqual(["fill", "stroke"]);
    expect(svg.querySelector('[id$="_h"]')!.getAttribute("fill")).toMatch(/^url\(#wbanim\d+_missing\)$/);
  });

  it("第六輪複查 P2：不用 url() 也能載入外面圖片的 image-set( 這類寫法，屬性整個拿掉（原本會向外連網）", () => {
    const svg = inlineAnimation(
      `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" style="background-image:image-set('/probe-root.png' 1x)">` +
        `<rect id="a" style="mask-image:-webkit-image-set('/probe-mask.png' 1x)"/><rect id="b" style="cursor:image-set('/c.png' 1x), auto"/>` +
        `<rect id="c" style="mask-image:-webkit-cross-fade(url(#k), url(#k), 50%)"/><rect id="d" style="fill:IMAGE('/x.png')"/><rect id="e" style="mask-image:src('/y.png')"/>` +
        `<rect id="f" style="background:-moz-element(#k)"/><rect id="k" style="fill:red"/></svg>`,
    )!;
    expect(svg.getAttribute("style") ?? "").not.toMatch(/image-set/);
    for (const id of ["a", "b", "c", "d", "e", "f"]) expect([id, svg.querySelector(`[id$="_${id}"]`)!.getAttribute("style")]).toEqual([id, null]);
    expect(svg.querySelector('[id$="_k"]')!.getAttribute("style")).toBe("fill:red");
  });

  it("圖裡沒有任何 id 時也照做", () => {
    const svg = inlineAnimation(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="9" height="9" fill="url(#appGrad)"/></svg>`)!;
    expect(svg.querySelector("rect")!.getAttribute("fill")).toMatch(/^url\(#wbanim\d+_missing\)$/);
  });

  it("合法的一層接一層的 <use> 都留著（id 都加上前綴）", () => {
    const svg = inlineAnimation(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><rect id="r" width="3" height="3"/><use id="u" href="#r"/></defs><use href="#u" x="7"/></svg>`)!;
    const hrefs = Array.from(svg.querySelectorAll("use")).map((u) => u.getAttribute("href"));
    expect(hrefs).toHaveLength(2);
    expect(hrefs.every((h) => /^#wbanim\d+_[ru]$/.test(h!))).toBe(true);
  });

  it("第一輪複查 P3：連結指到這張圖以外的 id（App 頁面上別的 SVG）的 <use> 拿掉", () => {
    const svg = inlineAnimation(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><circle id="d" r="3"/></defs><use href="#appicon" x="10"/><use href=" #d " x="20"/><use href="#%64" x="30"/></svg>`)!;
    expect(Array.from(svg.querySelectorAll("use")).map((u) => u.getAttribute("x"))).toEqual(["20", "30"]);
  });
});

function host(): WhiteboardHost & { figures: string[] } {
  const figures: string[] = [];
  let md = "第一行";
  return {
    figures,
    getMarkdown: () => md,
    applyAgentEdit: (m) => {
      md = m;
    },
    saveFigure: (_p, svg) => void figures.push(svg),
    getFigure: () => undefined,
    svgToPng: async () => null,
    generateImage: async () => {
      throw new Error("no");
    },
  };
}

describe("draw_figure", () => {
  const spec = (content: string, extra: Record<string, unknown> = {}) => ({ ...BASE, elements: [{ type: "svg", at: [5, 2.5], content, ...extra }] });
  const turn = (): TurnState => ({ mode: "teach", boardEdits: 0, hasInContext: () => true, guidesDelivered: new Set(["figure"]) });

  it("片段寫錯：不畫、寫明哪裡不行、不算次數", async () => {
    const t = turn();
    const h = host();
    const r = await executeTool("draw_figure", { spec: spec(`<script>alert(1)</script>`), caption: "圖", insert_before_line: 2 }, h, t);
    expect(r.ok).toBe(false);
    expect(r.content).toMatch(/SVG 片段（type:"svg"）的寫法不對，這次沒有畫、不算次數：\n- elements\[0\]（svg）：.*<script>/);
    expect(t.drawCalls).toBeUndefined();
    expect(h.figures).toEqual([]);
  });

  it("沒讀進階繪圖指引：先回傳指引（用到的進階功能寫 SVG 片段）", async () => {
    const t: TurnState = { mode: "teach", boardEdits: 0, hasInContext: () => false };
    const r = await executeTool("draw_figure", { spec: spec(`<circle r="4" fill="red"/>`), caption: "圖", insert_before_line: 2 }, host(), t);
    expect(r.content).toMatch(/用到的進階功能：SVG 片段（svg）/);
  });

  it("合格：畫出來、存進圖檔（id 加了前綴）", async () => {
    const h = host();
    const r = await executeTool("draw_figure", { spec: spec(`<defs><filter id="f"><feGaussianBlur stdDeviation="2"/></filter></defs><circle r="4" fill="red" filter="url(#f)"/>`), caption: "發光", insert_before_line: 2 }, h, turn());
    expect(r.ok).toBe(true);
    expect(h.figures[0]).toContain(`filter="url(#svg0_f)"`);
  });
});
