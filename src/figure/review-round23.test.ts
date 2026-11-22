// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 23 輪審查（docs/review/mixed-shapes.md §32）
 * 1. 四格每一格都帶著逐格播放整輪的隱藏影格 → svgAt 拿掉畫不出來的分支（留下被引用的定義）
 * 2. 四格把每格的 viewBox 重設成整張畫布 → 每一格用存檔的根節點（viewBox、preserveAspectRatio……）
 * 3. 大型動畫的測試照實際花的時間減格 → 測試固定計時（withSteadyClock、budgetMs: Infinity）
 */
import { describe, expect, it } from "vitest";
import { ANIM_LIMITS, animationStrip, renderAnimatedFigure, stillFigureSvg } from "./animate";
import type { FigureSpec } from "./dsl";
import { stripFrames, withSteadyClock } from "./testing";
import { svgAt } from "./svgAt";
import { wrapFigure } from "./svgFile";

const VIEW = { xMin: -2, xMax: 2, yMin: -2, yMax: 2 };
const save = (svg: string, spec: FigureSpec) => wrapFigure(svg, { format: "wb-figure", version: 1, origin: "dsl", caption: "圖", spec, createdBy: "agent", createdAt: "2026-11-22T00:00:00Z" });
/** 不拿掉隱藏分支的版本（第 29 輪起用選項；原本插入空的 <style>，現在有樣式表時 CSS 屬性會寫進 style，不能再這樣比） */
const keepAll = (svg: string, t: number) => svgAt(svg, t, { prune: false });

/** 畫得出來的葉節點（上層沒有 display="none"、最近的 visibility 是 visible）：標籤、屬性（不含 visibility）、文字 */
function visibleLeaves(svg: string): string[] {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const out: string[] = [];
  const walk = (e: Element, vis: string) => {
    if (e.getAttribute("display") === "none") return;
    const v = e.getAttribute("visibility") ?? vis;
    if (!e.children.length && v === "visible") out.push(`${e.tagName}${[...e.attributes].filter((a) => a.name !== "visibility").map((a) => ` ${a.name}="${a.value}"`).join("")}|${e.textContent}`);
    for (const c of e.children) walk(c, v);
  };
  walk(doc.documentElement, "visible");
  return out.sort();
}

describe("1. 拿掉畫不出來的分支", () => {
  // 三條每一格結構都不一樣的曲線（逐格播放）
  const curves: FigureSpec = {
    view: { xMin: -4, xMax: 4, yMin: -3, yMax: 3 },
    animation: { duration: 4 },
    elements: [1, 2, 3].map((k) => ({ type: "function" as const, expr: `x < 2 * t - 4 ? sin(${k} * x) : 0/0`, samples: 1000 })),
  };

  it("檢查者的例子：逐格播放的三條曲線，四格只留看得到的那一段（原本四格比動畫本身大）", () => {
    const r = renderAnimatedFigure(curves, { budgetMs: Infinity });
    expect(r.flipbook).toEqual([0, 1, 2]);
    const strip = animationStrip(r.svg)!.svg;
    expect(strip.length).toBeLessThan(r.svg.length / 4);
    const paths = stripFrames(strip).flatMap((f) => [...new DOMParser().parseFromString(f, "image/svg+xml").querySelectorAll("path")]);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((p) => p.closest('[visibility="hidden"],[display="none"]'))).toEqual([]);
    // 原本（不拿掉）：四格裡大部分是隱藏的
    const before = [0, 1, 2, 3].map((k) => keepAll(r.svg, k)).join("");
    expect(before.length).toBeGreaterThan(r.svg.length * 3);
  });

  it("畫出來的樣子不變：隨機的時間，看得到的部分和不拿掉時一樣", () => {
    const specs: FigureSpec[] = [
      curves,
      { view: VIEW, animation: { duration: 4, loop: false }, elements: [{ type: "point", at: ["t / 2", 0] as unknown as [number, number], label: "P" }, { type: "circle", center: [0, 0], radius: 0.6, style: { fill: "blue-4" }, show: [1, 3], flash: [1] }] },
      { view: VIEW, animation: { duration: 5 }, elements: [{ type: "circle", center: [0, 0], radius: "t >= 1.25 ? 1 : 0" as unknown as number, style: { fill: "red-4" }, show: [0, 2] }] },
    ];
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    for (const spec of specs) {
      const r = renderAnimatedFigure(spec, { budgetMs: Infinity });
      for (let k = 0; k < 25; k++) {
        const t = rand() * r.duration;
        expect(visibleLeaves(svgAt(r.svg, t))).toEqual(visibleLeaves(keepAll(r.svg, t)));
      }
    }
  });

  it("display=\"none\"、visibility 是 hidden 的拿掉；裡面再設成 visible 的留下；最外層一定留著", () => {
    // 留下來的那一組裡的文字照舊（<g> 裡直接放的文字本來就不畫）；整個拿掉的那一組裡的文字一起拿掉
    const svg = `<svg><g><rect id="a"/><g display="none"><rect id="b"/>甲</g><g visibility="hidden"><rect id="c"/><rect id="d" visibility="visible"/>乙</g>丙</g></svg>`;
    expect(svgAt(svg, 0)).toBe(`<svg><g><rect id="a"/><g visibility="hidden"><rect id="d" visibility="visible"/>乙</g>丙</g></svg>`);
    expect(svgAt(`<svg width="5"><g display="none"><rect/></g></svg>`, 0)).toBe(`<svg width="5"></svg>`);
  });

  it("照那個時間的值：還沒出現時拿掉、出現之後留著", () => {
    const svg = `<svg><g display="none"><animate attributeName="display" values="none;inline" keyTimes="0;0.5" calcMode="discrete" dur="2s" fill="freeze"/><circle r="1"/></g></svg>`;
    expect(svgAt(svg, 0.5)).toBe(`<svg></svg>`);
    expect(svgAt(svg, 1)).toBe(`<svg><g display="inline"><circle r="1"/></g></svg>`);
  });

  it("被引用的定義在看不到的分支裡：留下它和上面的外殼（一層一層追；同一個 id 用第一個）", () => {
    const svg =
      `<svg><g visibility="hidden"><path d="M0 0"/><defs><linearGradient id="g1" href="#g2"/></defs></g>` +
      `<g display="none"><circle r="9"/><linearGradient id="g2"><stop offset="0"/></linearGradient><rect id="shape"/></g>` +
      `<g visibility="hidden"><radialGradient id="dup"/></g><defs><radialGradient id="dup"/></defs>` +
      `<rect fill="url(#g1)"/><use href="#shape"/><circle fill="url(#dup)"/></svg>`;
    expect(svgAt(svg, 0)).toBe(
      `<svg><g visibility="hidden"><defs><linearGradient id="g1" href="#g2"/></defs></g>` +
        `<g display="none"><linearGradient id="g2"><stop offset="0"/></linearGradient><rect id="shape"/></g>` +
        `<g visibility="hidden"><radialGradient id="dup"/></g><defs><radialGradient id="dup"/></defs>` +
        `<rect fill="url(#g1)"/><use href="#shape"/><circle fill="url(#dup)"/></svg>`,
    );
    // 留下的定義裡面的子元素再引用別的（clipPath 裡的 <use>）
    const nested = `<svg><g display="none"><clipPath id="cp"><use href="#inner"/></clipPath><rect id="inner"/><rect id="other"/></g><rect clip-path="url(#cp)"/></svg>`;
    expect(svgAt(nested, 0)).toBe(`<svg><g display="none"><clipPath id="cp"><use href="#inner"/></clipPath><rect id="inner"/></g><rect clip-path="url(#cp)"/></svg>`);
  });

  it("文字、foreignObject 整個一起看（隱藏的字還是佔位置）；整個看不到的拿掉", () => {
    const svg = `<svg><text>A<tspan visibility="hidden">B</tspan>C</text><text visibility="hidden">D</text><text visibility="hidden"><tspan visibility="visible">E</tspan></text></svg>`;
    expect(svgAt(svg, 0)).toBe(`<svg><text>A<tspan visibility="hidden">B</tspan>C</text><text visibility="hidden"><tspan visibility="visible">E</tspan></text></svg>`);
  });

  it("效果範圍跟著外框的（filter、mask、照外框算的 clipPath）：裡面 visibility hidden 的留著，display=\"none\" 的照樣拿掉", () => {
    const inner = `<rect visibility="hidden" width="9"/><rect display="none"/><rect width="1"/>`;
    const svg = (attr: string) => `<svg><defs><clipPath id="box" clipPathUnits="objectBoundingBox"><rect width="1" height="1"/></clipPath><clipPath id="user"><rect width="5" height="5"/></clipPath></defs><g ${attr}>${inner}</g></svg>`;
    for (const attr of [`filter="url(#f)"`, `mask="url(#m)"`, `clip-path="url(#box)"`]) expect(svgAt(svg(attr), 0)).toContain(`<g ${attr}><rect visibility="hidden" width="9"/><rect width="1"/></g>`);
    expect(svgAt(svg(`clip-path="url(#user)"`), 0)).toContain(`<g clip-path="url(#user)"><rect width="1"/></g>`);
  });

  it("有 <style> 的檔案不動；style 屬性裡的 display、visibility 照生效的值（第 26 輪起），拆不開的當作看得到", () => {
    const styled = `<svg><style>.x{visibility:visible}</style><g visibility="hidden"><rect class="x"/></g></svg>`;
    expect(svgAt(styled, 0)).toBe(styled);
    const inline = `<svg><g visibility="hidden"><rect style="visibility: visible"/><rect/></g><g style="display:none"><rect/></g><g style="display: none /* ? */"><rect/></g></svg>`;
    expect(svgAt(inline, 0)).toBe(`<svg><g visibility="hidden"><rect style="visibility: visible"/></g><g style="display: none /* ? */"><rect/></g></svg>`);
  });
});

describe("2. 每一格用存檔的根節點", () => {
  const spec: FigureSpec = { view: VIEW, animation: { duration: 2 }, elements: [{ type: "circle", center: [-1.5, -1.5], radius: 0.3, style: { fill: "red-4" } }, { type: "point", at: ["t / 2", 0] as unknown as [number, number] }] };
  /** 每一格的根節點的屬性（第 25 輪起每一格是獨立的 SVG 文件） */
  const frameTags = (strip: string) => stripFrames(strip).map((f) => /^<svg\b([^>]*)>/.exec(f)![1]);

  it("檢查者的例子：存檔的 viewBox 改成 120 90 240 180：每一格照它（播放時裁掉的紅圓不會畫出來）", () => {
    const r = renderAnimatedFigure(spec);
    const edited = r.svg.replace(`viewBox="0 0 ${r.width} ${r.height}"`, `viewBox="120 90 240 180" preserveAspectRatio="xMinYMin slice"`);
    expect(edited).not.toBe(r.svg);
    const strip = stillFigureSvg(save(edited, spec));
    const tags = frameTags(strip);
    expect(tags.length).toBe(4);
    for (const tag of tags) {
      expect(tag).toContain(`viewBox="120 90 240 180"`);
      expect(tag).toContain(`preserveAspectRatio="xMinYMin slice"`);
      expect(tag).toContain(`font-family=`); // 根節點的其他屬性照存檔的
      expect(tag).not.toMatch(/data-wb-anim/); // 每一格是靜態的
      expect(tag).toContain(`xmlns="http://www.w3.org/2000/svg"`); // 第 24 輪起命名空間的宣告留著
    }
  });

  it("沒改過的：每一格的 viewBox 是整張畫布（和以前一樣）；只有 viewBox 沒有寬高時照 viewBox 的大小", () => {
    const r = renderAnimatedFigure(spec);
    for (const tag of frameTags(animationStrip(r.svg)!.svg)) expect(tag).toContain(`viewBox="0 0 ${r.width} ${r.height}"`);
    const bare = `<svg data-wb-anim="2" viewBox="0 0 200 100"><rect width="5" height="5"/></svg>`;
    const strip = animationStrip(bare)!;
    expect(frameTags(strip.svg)[0]).toBe(` viewBox="0 0 200 100"`);
    expect(strip.svg).toContain(`<image x="10" y="32" width="200" height="100" href="data:image/svg+xml;base64,`);
  });
});

describe("3. 測試固定計時", () => {
  it("withSteadyClock 裡第一格花的時間算 0：再小的時間預算也不減格；外面照實際的時間減格", async () => {
    const sp: FigureSpec = { view: VIEW, animation: { duration: 4 }, elements: [{ type: "point", at: ["t", 0] as unknown as [number, number] }] };
    expect(renderAnimatedFigure(sp, { budgetMs: 1e-6 }).frames).toBe(ANIM_LIMITS.minFrames);
    expect((await withSteadyClock(() => renderAnimatedFigure(sp, { budgetMs: 1e-6 }))).frames).toBe(100);
    expect(renderAnimatedFigure(sp, { budgetMs: Infinity }).frames).toBe(100);
  });
});
