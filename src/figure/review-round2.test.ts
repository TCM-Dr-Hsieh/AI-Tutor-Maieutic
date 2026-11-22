// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 2 輪審查（docs/review/mixed-shapes.md §11）
 * 1. 動畫的 show 在指定的秒數完整出現（不是從那時候才開始淡入）
 * 2. 四格預覽、整張逐格播放：每一格的 id 和引用各自獨立（漸層不會套到別格）
 * 3. 點一下節點（手微微動）不移動節點、不記復原
 * 4. 線、混合線淡出時箭頭、等長記號一起淡出
 * 5. 段中間的小方塊上按兩下不加點（見 mixed-shapes.test.ts）
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { frameStrip, renderAnimatedFigure, suffixIds } from "./animate";
import { renderFigure, type FigureSpec } from "./dsl";
import { WbPoly } from "./shapes";
import { stripFrames } from "./testing";

/** 某一組（data-el="i"）的 display 動畫（第 20 輪起 show 用 display 切換）：keyTimes 對應的值（顯示是 1、藏起來是 0） */
function showKeys(svg: string, i: number): Array<[number, number]> {
  const m = new RegExp(`<g data-el(?:-label)?="${i}"[^>]*><animate attributeName="display" values="([^"]+)" keyTimes="([^"]+)" calcMode="discrete"`).exec(svg);
  if (!m) return [];
  const values = m[1].split(";").map((v) => (v === "none" ? 0 : 1));
  return m[2].split(";").map((k, j) => [Number(k), values[j]]);
}


describe("1. show 在指定的秒數完整出現", () => {
  it("3 秒動畫、show:[1, 2]：第 1 秒（keyTime 1/3）剛好出現，第 2 秒剛好藏起來（第 20 輪起用 display 逐格切換）", () => {
    const spec: FigureSpec = {
      animation: { duration: 3 },
      view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 },
      elements: [
        { type: "point", at: ["cos(t)", 0] as unknown as [number, number], name: "P" },
        { type: "text", at: [0, 1], text: "標註", show: [1, 2] },
      ],
    };
    // 逐格切換：一開始藏起來，1/3 出現，2/3 藏起來（中間沒有淡入淡出）
    expect(showKeys(renderAnimatedFigure(spec).svg, 1)).toEqual([
      [0, 0],
      [0.333333, 1],
      [0.666667, 0],
    ]);
    // 沒有 flash：不用透明度動畫
    expect(renderAnimatedFigure(spec).svg).not.toMatch(/<g data-el-label="1"[^>]*>(<animate[^>]*\/>)*<animate attributeName="opacity"/);
    // 四格（t = 0、0.75、1.5、2.25）：只有第 1.5 秒那一格看得到
    const strip = frameStrip(spec).svg;
    const frames = stripFrames(strip);
    expect(frames.map((f) => f.includes('<g data-el-label="1"'))).toEqual([false, false, true, false]); // 第 21 輪起照播放的樣子；第 23 輪起看不到的那一組整個拿掉
  });
});

describe("2. 每一格的 id 獨立", () => {
  // 從零開始變大的紅色圓（第 0 秒沒畫出來）＋固定的藍色矩形，都用漸層
  const spec: FigureSpec = {
    animation: { duration: 2 },
    view: { xMin: -3, xMax: 3, yMin: -3, yMax: 3 },
    elements: [
      { type: "circle", center: [0, 1], radius: "t" as unknown as number, style: { fill: { type: "linear", colors: ["red-3", "red-6"] } } },
      { type: "rect", from: [-2, -2], to: [2, -1], style: { fill: { type: "linear", colors: ["blue-2", "blue-6"] } } },
    ],
  };

  it("漸層的 id 依元素序號：某一格沒畫出圓，矩形還是用自己的漸層", () => {
    const r = renderFigure({ ...spec, animation: undefined, elements: [{ ...spec.elements[0], radius: 0 } as never, spec.elements[1]] });
    expect(r.svg).not.toContain("<ellipse");
    expect(r.svg).toMatch(/<rect [^>]*fill="url\(#wb-grad-1\)"/);
    expect(r.svg).toMatch(/<linearGradient id="wb-grad-1"[^>]*><stop offset="0%" stop-color="#bfdbfe"\/>/);
  });

  it("四格預覽：每一格是獨立的 SVG 文件，有自己的漸層、clipPath，矩形指到同一格的藍色漸層（第 25 輪起不用改名）", () => {
    const frames = stripFrames(frameStrip(spec).svg);
    expect(frames.length).toBe(4);
    for (const f of frames) {
      const ids = [...f.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
      expect(new Set(ids).size).toBe(ids.length); // 一格裡沒有重複的 id
      expect(f).toMatch(/<rect [^>]*fill="url\(#wb-grad-1\)"/);
      expect(f).toMatch(/<linearGradient id="wb-grad-1"[^>]*><stop offset="0%" stop-color="#bfdbfe"\/>/);
      expect(f).toContain(`id="plot-clip"`);
      for (const m of f.matchAll(/url\(#([^)]+)\)/g)) expect(ids).toContain(m[1]); // 引用都指到同一格裡存在的 id
    }
  });

  it("動畫：每一格的 <defs> 一樣（漸層不會因為圓還沒出現而換號），不會整張變成逐格播放", () => {
    const r = renderAnimatedFigure(spec);
    expect(r.wholeFlipbook).toBe(false);
    expect(r.svg).toMatch(/<rect [^>]*fill="url\(#wb-grad-1\)"/);
    expect((r.svg.match(/id="wb-grad-1"/g) ?? []).length).toBe(1);
  });

  it("suffixIds：id、url(#…)、href=\"#…\" 一起改，外部連結和 data-id 不動", () => {
    const svg = `<defs><clipPath id="c"/><linearGradient id="g"/></defs><path clip-path="url(#c)" fill="url(#g)" data-id="g"/><use href="#g"/><use xlink:href="#c"/><a href="https://x/#g"/><path fill="url(#other)"/>`;
    const out = suffixIds(svg, 2);
    expect(out).toContain('id="c-2"');
    expect(out).toContain('id="g-2"');
    expect(out).toContain('clip-path="url(#c-2)" fill="url(#g-2)" data-id="g"');
    expect(out).toContain('<use href="#g-2"/><use xlink:href="#c-2"/>');
    expect(out).toContain('href="https://x/#g"');
    expect(out).toContain('url(#other)'); // 不是這一格定義的 id：不動
    expect(suffixIds("<g/>", 1)).toBe("<g/>");
  });

  it("整張逐格播放也用 suffixIds（每一格的 id 獨立）", () => {
    const src = readFileSync("src/figure/animate.ts", "utf8");
    const combine = src.slice(src.indexOf("function combine("), src.indexOf("// 5. 靜態的幾格"));
    expect(combine).toMatch(/const bodies = fs\.svgs\.map\(\(x, k\) =>\s+suffixIds\(/);
    expect(combine).not.toContain('id="plot-clip-${k}"');
  });
});

describe("3. 點一下節點不移動", () => {
  const SQ = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];
  const drag = (o: WbPoly, key: string, moves: Array<[number, number]>, start: [number, number]) => {
    const transform = { target: o, ex: start[0], ey: start[1], corner: key } as never;
    const c = o.controls[key];
    const performed = moves.map(([x, y]) => c.actionHandler!({} as never, transform, x, y));
    const [ux, uy] = moves.length ? moves[moves.length - 1] : start;
    c.mouseUpHandler!({} as never, transform, ux, uy);
    return performed;
  };

  it("移動 2 單位再放開：節點不動、沒有修改（Fabric 不會記復原），只選取節點", () => {
    const o = new WbPoly(SQ, { closed: true });
    const before = o.points.map((p) => ({ ...p }));
    const performed = drag(o, "p2", [[101, 101], [102, 101]], [100, 100]);
    expect(performed).toEqual([false, false]);
    expect(o.points).toEqual(before);
    expect(o.activeNode).toBe(2);
  });

  it("移動超過 3 單位才開始拖曳；拖過之後就算回到原處放開也不算點一下", () => {
    const o = new WbPoly(SQ, { closed: true });
    const performed = drag(o, "p1", [[101, 1], [120, 10], [101, 1]], [100, 0]);
    expect(performed).toEqual([false, true, true]);
    expect(o.points[1]).not.toEqual({ x: 100, y: 0 });
    expect(o.activeNode).toBe(-1);
  });
});

describe("4. 淡出時箭頭、等長記號一起淡出", () => {
  it("polyline、segment 的 style.opacity：箭頭、等長記號和線身在同一個透明的群組裡（第 3 輪改成整個元素一組）", () => {
    const line = renderFigure({
      view: { xMin: -5, xMax: 5, yMin: -5, yMax: 5 },
      elements: [{ type: "polyline", points: [[-3, 0], [0, 2], [3, 0]], curve: true, arrow: "both", style: { opacity: 0 } }],
    }).svg;
    const group = /<g opacity="0">([\s\S]*?)<\/g>/.exec(line)![1];
    expect(group.match(/<path [^>]*stroke="none"\/>/g)).toHaveLength(2);
    expect(group).toMatch(/<path d="M [^"]+" stroke=/);
    const seg = renderFigure({
      view: { xMin: -5, xMax: 5, yMin: -5, yMax: 5 },
      elements: [{ type: "segment", from: [-3, 0], to: [3, 0], arrow: "end", ticks: 2, style: { opacity: 0.3 } }],
    }).svg;
    const segGroup = /<g opacity="0.3">([\s\S]*?)<\/g>/.exec(seg)![1];
    expect(segGroup).toContain("<line ");
    expect(segGroup.match(/stroke="none"\/>/g)).toHaveLength(1);
    expect(segGroup.match(/stroke-width="1.6"\/>/g)).toHaveLength(2);
    // 沒給透明度時沒有群組
    const plain = renderFigure({ elements: [{ type: "segment", from: [0, 0], to: [1, 0], arrow: "end" }] }).svg;
    expect(plain).toMatch(/stroke="none"\/>/);
    expect(plain).not.toContain("<g opacity=");
  });
});
