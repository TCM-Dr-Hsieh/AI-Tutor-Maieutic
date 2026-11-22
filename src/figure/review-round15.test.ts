/**
 * 混合圖形與 SVG 動畫：第 15 輪審查（docs/review/mixed-shapes.md §24）
 * 1. 公式裡的東西照 transform、viewBox 換成畫布座標；筆畫的一半照圖形自己的座標加（公式裡的線寬是公式的單位，
 *    \boxed 的框線 67 不是 67 px）
 * 2. 範圍跨在畫布邊上時，App 裡實際畫一次（所有圖形，不只文字）；曲線、圓弧、相對座標算到實際的範圍
 * 3. 混合標籤的文字寬度照字型量；沒有瀏覽器時照字元估、寧可寬
 */
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { renderAnimatedFigure } from "./animate";
import { renderFigure, type FigureSpec } from "./dsl";
import { FIGURE_FONT } from "./font";
import { IDENTITY, parseTransform, pathBox, shapePath, type Matrix } from "./geometry";
import { estimateAdvance, estimateTextWidth, setDrawTools, textAdvance, type DrawShape } from "./measure";
import { paintInfo, svgPaints } from "./visible";

const VP = { width: 480, height: 360 };
const VIEW = { xMin: -2, xMax: 2, yMin: -2, yMax: 2 };
/** 畫布 480×360、view −2～2：x 單位 → 像素是 240 + 76x */
const at = (px: number) => (px - 240) / 76;

function memoryHost(board: string, figures: Record<string, string>): WhiteboardHost & { board: string; figures: Map<string, string> } {
  const h = {
    board,
    figures: new Map(Object.entries(figures)),
    getMarkdown: () => h.board,
    applyAgentEdit(md: string) {
      h.board = md;
    },
    saveFigure(path: string, svg: string) {
      h.figures.set(path, svg);
    },
    getFigure: (path: string) => h.figures.get(path),
    svgToPng: async () => "data:image/png;base64,AAAA",
    generateImage: async () => ({ dataUrl: "data:image/png;base64,AAAA", width: 100, height: 80 }),
  };
  return h;
}

async function redraw(spec: FigureSpec): Promise<{ ok: boolean; kept: boolean }> {
  const original = "<svg><circle r='3'/></svg>";
  const host = memoryHost("前面\n![原圖](figures/fig-old.svg)\n後面", { "figures/fig-old.svg": original });
  const r = await executeTool("draw_figure", { spec, caption: "新圖", replace_path: "figures/fig-old.svg" }, host, { mode: "teach", boardEdits: 0 });
  return { ok: r.ok, kept: host.board === "前面\n![原圖](figures/fig-old.svg)\n後面" && host.figures.get("figures/fig-old.svg") === original && host.figures.size === 1 };
}

afterEach(() => setDrawTools(undefined));

describe("1. 帶框線的公式：線寬照公式的單位", () => {
  // MathJax 的 \boxed{x^2}：框線是 <rect stroke-width="67">（公式的單位；這個大小約 3 px）
  const boxed = (x: number) =>
    `<svg x="${x}" y="128" width="69.8" height="64.66" viewBox="0 -1150.9 1542.6 1428.9"><g stroke="currentColor" fill="currentColor" stroke-width="0" transform="scale(1,-1)"><rect x="33.5" y="-244.5" width="1475.6" height="1361.9" fill="none" stroke-width="67"></rect></g></svg>`;

  it("svgPaints：框在畫布外 → 看不到（原本把 67 當成像素，框往左伸 33.5 px）；露出一部分 → 看得到", () => {
    expect(svgPaints(boxed(490), VP)).toBe(false);
    expect(svgPaints(boxed(480), VP)).toBe(false);
    expect(svgPaints(boxed(479.5), VP)).toBe(true);
    expect(svgPaints(boxed(470), VP)).toBe(true);
  });

  it("線寬照圖形自己的座標加，再換成畫布座標", () => {
    // 縮小 20 倍：框在 485～490，線寬一半 33.5 → 1.675 px（不是 33.5 px）
    const g = (x: number) => `<g transform="scale(0.05)"><rect x="${x}" y="100" width="100" height="100" fill="none" stroke="#000" stroke-width="67"/></g>`;
    expect(svgPaints(g(9700), VP)).toBe(false);
    expect(svgPaints(g(9630), VP)).toBe(true); // 481.5 − 1.675 = 479.8：伸進畫布
  });

  const outside: FigureSpec = { view: VIEW, elements: [{ type: "text", at: [at(490), 0], text: "$\\boxed{x^2}$", size: 40, anchor: "start" }] };
  const moving: FigureSpec = {
    view: VIEW,
    animation: { duration: 2 },
    elements: [{ type: "text", at: [`${at(490)} + ${10 / 76}*t` as unknown as number, 0], text: "$\\boxed{x^2}$", size: 40, anchor: "start" }],
  };

  it("檢查者的例子：$\\boxed{x^2}$ 放在 490 px、或在 490～510 px 之間移動：看不到；draw_figure 重畫回報失敗、原圖不變", async () => {
    expect(renderFigure(outside).svg).toContain(`stroke-width="67"`);
    expect(renderFigure(outside).drawn).toBe(false);
    expect(renderAnimatedFigure(moving).drawn).toBe(false);
    expect(await redraw(outside)).toEqual({ ok: false, kept: true });
    expect(await redraw(moving)).toEqual({ ok: false, kept: true });
  });

  it("露出一部分的帶框公式照常畫出來", async () => {
    const part: FigureSpec = { view: VIEW, elements: [{ type: "text", at: [at(470), 0], text: "$\\boxed{x^2}$", size: 40, anchor: "start" }] };
    expect(renderFigure(part).drawn).toBe(true);
    expect((await redraw(part)).ok).toBe(true);
  });
});

describe("2. 範圍和畫布有交集、但交集裡沒有東西", () => {
  it("公式框裡的留白：照公式裡實際的東西算（$\\frac{a}{b}$ 左右各留約 5.4 px）", async () => {
    // 靠右對齊在 3 px：框伸進畫布 3 px，分數線右端在 −2.4 px → 看不到；在 8 px 時右端在 2.6 px → 看得到
    const frac = (px: number): FigureSpec => ({ view: VIEW, elements: [{ type: "text", at: [at(px), 0], text: "$\\frac{a}{b}$", size: 40, anchor: "end" }] });
    expect(renderFigure(frac(3)).drawn).toBe(false);
    expect(renderFigure(frac(8)).drawn).toBe(true);
    expect(await redraw(frac(3))).toEqual({ ok: false, kept: true });
  });

  it("巢狀 <svg> 的 viewBox、preserveAspectRatio 照規格換算", () => {
    const vb = (par: string, x = 440) => `<svg x="${x}" y="0" width="100" height="50" viewBox="0 0 100 100"${par}><rect x="0" y="0" width="100" height="100" fill="#000"/></svg>`;
    expect(svgPaints(vb(` preserveAspectRatio="xMinYMin"`), VP)).toBe(true); // 縮成 50×50，在 440～490
    expect(svgPaints(vb(` preserveAspectRatio="xMaxYMin meet"`), VP)).toBe(false); // 在 490～540
    expect(svgPaints(vb(""), VP)).toBe(true); // 預設 xMidYMid：在 465～515
    expect(svgPaints(vb("", 455), VP)).toBe(false); // 在 480～530
    expect(svgPaints(vb(` preserveAspectRatio="none"`, 455), VP)).toBe(true); // 拉成 100×50：在 455～555
    expect(svgPaints(vb(` preserveAspectRatio="xMaxYMax slice"`, 455), VP)).toBe(true); // 放大成 100×100（裁在框裡）
    expect(svgPaints(vb(` preserveAspectRatio="bogus"`, 455), VP)).toBe(false); // 寫錯：用預設的
    // viewBox 寫錯：瀏覽器忽略（裡面的座標就是像素）；寬或高是 0：不畫
    expect(svgPaints(`<svg x="400" y="0" width="100" height="50" viewBox="0 0 -1 10"><rect x="70" y="0" width="10" height="10"/></svg>`, VP)).toBe(true);
    expect(svgPaints(`<svg x="400" y="0" width="100" height="50" viewBox="0 0 -1 10"><rect x="85" y="0" width="10" height="10"/></svg>`, VP)).toBe(false);
    expect(svgPaints(`<svg x="100" y="0" width="100" height="50" viewBox="0 0 0 10"><rect x="0" y="0" width="10" height="10"/></svg>`, VP)).toBe(false);
  });

  it("transform 照實際的位置算（原本一律當作看得到）；寫錯時當作看得到", () => {
    const rect = `<rect x="200" y="100" width="20" height="20" fill="#000"/>`;
    expect(svgPaints(`<g transform="rotate(90 240 -500)">${rect}</g>`, VP)).toBe(false); // 轉到畫布左邊外面
    expect(svgPaints(`<g transform="rotate(90 240 180)">${rect.replace(`y="100"`, `y="400"`)}</g>`, VP)).toBe(true); // 從下面外面轉進來
    expect(svgPaints(`<g transform="translate(300) scale(2)">${rect}</g>`, VP)).toBe(false);
    expect(svgPaints(`<g transform="matrix(1 0 0 1 -150 0)"><g transform="skewX(0)">${rect.replace(`x="200"`, `x="620"`)}</g></g>`, VP)).toBe(true);
    expect(svgPaints(`<g transform="translate(300) oops">${rect}</g>`, VP)).toBe(true);
  });

  it("parseTransform：各種寫法、多個串起來（先做右邊的）、寫錯回傳 null", () => {
    const close = (m: Matrix | null, e: number[]) => {
      expect(m).not.toBeNull();
      m!.forEach((v, k) => expect(v).toBeCloseTo(e[k]));
    };
    expect(parseTransform("")).toBe(IDENTITY);
    close(parseTransform("translate(10)"), [1, 0, 0, 1, 10, 0]);
    close(parseTransform("translate(10, 5) scale(2)"), [2, 0, 0, 2, 10, 5]);
    close(parseTransform("scale(2 3)"), [2, 0, 0, 3, 0, 0]);
    close(parseTransform("rotate(90)"), [0, 1, -1, 0, 0, 0]);
    close(parseTransform("rotate(90 10 0)"), [0, 1, -1, 0, 10, -10]);
    close(parseTransform("matrix(1,2,3,4,5,6)"), [1, 2, 3, 4, 5, 6]);
    close(parseTransform("skewX(45)"), [1, 0, 1, 1, 0, 0]);
    close(parseTransform("skewY(45)"), [1, 1, 0, 1, 0, 0]);
    close(parseTransform("translate(1e1-5)"), [1, 0, 0, 1, 10, -5]);
    for (const bad of ["translate(", "foo(1)", "translate(1 2 3)", "matrix(1 2 3)", "rotate(1 2)", "scale()", "translate(a)", "translate(1) x", "rotate(45deg)"]) expect(parseTransform(bad)).toBeNull();
  });

  it("App 裡跨在邊上時實際畫一次（所有圖形）：畫的圖形、填色和筆畫、座標換算、範圍", () => {
    const calls: Array<{ shape: DrawShape; fill: boolean; sw: number; m: number[]; region: number[] }> = [];
    let answer: boolean | null = false;
    setDrawTools({
      ink: () => null,
      paintsInside: (shape, paint, m, region) => (calls.push({ shape, fill: !!paint.fill, sw: paint.stroke?.width ?? 0, m: [...m], region: [region.x0, region.y0, region.x1, region.y1] }), answer),
    });
    // 圓的外框角落伸進畫布右上角，圓本身沒有
    expect(svgPaints(`<circle cx="490" cy="-10" r="14" fill="#000"/>`, VP)).toBe(false);
    expect(calls[0]).toMatchObject({ shape: { kind: "path" }, fill: true, sw: 0, m: [1, 0, 0, 1, 0, 0], region: [475, 0, 480, 5] });
    answer = true;
    expect(svgPaints(`<circle cx="490" cy="-10" r="14" fill="#000"/>`, VP)).toBe(true);
    answer = null; // 畫不出來：照範圍
    expect(svgPaints(`<circle cx="490" cy="-10" r="14" fill="#000"/>`, VP)).toBe(true);
    // 只有筆畫的線：不填色、線寬照圖形自己的單位，座標換算照 transform
    answer = false;
    calls.length = 0;
    expect(svgPaints(`<g transform="translate(10 0) scale(2)"><line x1="230" y1="10" x2="300" y2="10" stroke="#000" stroke-width="3"/></g>`, VP)).toBe(false);
    expect(calls[0]).toMatchObject({ shape: { kind: "path", d: "M230 10L300 10" }, fill: false, sw: 3, m: [2, 0, 0, 2, 10, 0] });
    // 整個在畫布裡、一定畫得出像素：不用畫；整個在外面：不用畫
    calls.length = 0;
    expect(svgPaints(`<circle cx="100" cy="100" r="14" fill="#000"/>`, VP)).toBe(true);
    expect(svgPaints(`<circle cx="600" cy="100" r="14" fill="#000"/>`, VP)).toBe(false);
    expect(calls).toEqual([]);
    // 整個在畫布裡、但不一定畫得出像素（很淡）：第 17 輪起也實際畫一次（這裡回答沒有像素）
    expect(svgPaints(`<circle cx="100" cy="100" r="14" fill="#000" fill-opacity="0.01"/>`, VP)).toBe(false);
    expect(calls.length).toBe(1);
    // 不能畫的圖形（image）：照範圍
    expect(svgPaints(`<image href="a.png" x="470" y="0" width="20" height="20"/>`, VP)).toBe(true);
    expect(calls.length).toBe(1);
  });

  it("App 裡：公式裡的文字照公式的座標換算實際畫一次（檢查者的 $\\text{中文}$ 上緣例子）", () => {
    // 量到的中文字：墨水在基線上 0.86、下 0.11 個字級（MathJax 宣告的深度是 0.2）
    let draws = 0;
    setDrawTools({
      ink: (text, size) => ({ left: 0, right: size * [...text].length, ascent: size * 0.86, descent: size * 0.11 }),
      paintsInside: () => (draws++, true),
    });
    const spec = (y: number): FigureSpec => ({ view: VIEW, elements: [{ type: "text", at: [0, y], text: "$\\text{中文}$", size: 40, anchor: "start" }] });
    // 基線在畫布上緣外約 6 px、字往下只伸 4.4 px：範圍就在畫布外，不用畫
    expect(renderFigure(spec(2.45)).drawn).toBe(false);
    expect(draws).toBe(0);
    expect(renderFigure(spec(0)).drawn).toBe(true);
  });

  it("實際畫一次的範圍也裁在公式的框裡；公式裡的字用縮放後的字級量（瀏覽器照縮放後的字級畫）", () => {
    const regions: number[][] = [];
    const sizes: number[] = [];
    setDrawTools({
      ink: (_t, size) => (sizes.push(size), { left: 0, right: 10, ascent: 10, descent: 2 }),
      paintsInside: (_s, _p, _m, r) => (regions.push([r.x0, r.y0, r.x1, r.y1]), true),
    });
    // 框在 470～490，裡面的矩形往左右伸出很多：只畫框裡、畫布裡的那一塊
    expect(svgPaints(`<svg x="470" y="100" width="20" height="20" viewBox="0 0 20 20"><rect x="-100" y="0" width="300" height="20"/></svg>`, VP)).toBe(true);
    expect(regions).toEqual([[470, 100, 480, 120]]);
    // 整個在畫布裡、但有一部分被框裁掉：也要實際畫一次（只畫框裡的 100～110）
    regions.length = 0;
    expect(svgPaints(`<svg x="100" y="100" width="20" height="20" viewBox="0 0 20 20"><rect x="-50" y="0" width="60" height="20"/></svg>`, VP)).toBe(true);
    expect(regions).toEqual([[100, 100, 111, 120]]);
    // 公式縮放 45/1008：884 的字用 884 × 45/1008 ≈ 39.5 量；量到右邊 10 px → 在 471～481，跨在右邊，要實際畫
    regions.length = 0;
    const f = `<svg x="471" y="100" width="45" height="38" viewBox="0 -833 1008 844"><g transform="scale(1,-1)"><text transform="scale(1,-1)" font-size="884px">中</text></g></svg>`;
    expect(svgPaints(f, VP)).toBe(true);
    expect(sizes.some((s) => Math.abs(s - (884 * 45) / 1008) < 1e-6)).toBe(true);
    expect(regions.length).toBe(1);
  });

  it("沒有瀏覽器時（Node）：不知道實際的字型，中文字照估的範圍（往下 0.3 個字級），寧可算看得到", () => {
    const spec: FigureSpec = { view: VIEW, elements: [{ type: "text", at: [0, 2.45], text: "$\\text{中文}$", size: 40, anchor: "start" }] };
    expect(renderFigure(spec).drawn).toBe(true);
  });

  it("shapePath：基本圖形換成路徑（圓角照規格）", () => {
    expect(shapePath("rect", { x: "1", y: "2", width: "10", height: "20" })).toBe("M1 2H11V22H1Z");
    expect(shapePath("rect", { x: "0", y: "0", width: "10", height: "20", rx: "0", ry: "5" })).toBe("M0 0H10V20H0Z"); // rx 寫了 0：直角
    expect(shapePath("rect", { x: "0", y: "0", width: "10", height: "20", ry: "8" })).toContain("A5 8 0 0 1"); // rx 跟著 ry，最多寬的一半
    expect(shapePath("polygon", { points: "0,0 10,0 5,5" })).toBe("M0 0L10 0L5 5Z");
    expect(shapePath("polyline", { points: "0 0 10 0 5" })).toBe("M0 0L10 0");
    expect(shapePath("circle", { cx: "5", cy: "5", r: "2" })).toBe("M3 5A2 2 0 1 0 7 5A2 2 0 1 0 3 5Z");
    expect(shapePath("image", {})).toBeNull();
    const e = pathBox(shapePath("ellipse", { cx: "10", cy: "20", rx: "5", ry: "3" })!)!;
    [e.x0, e.y0, e.x1, e.y1].forEach((v, k) => expect(v).toBeCloseTo([4.95, 16.95, 15.05, 23.05][k], 6)); // 兩段都是半個橢圓：留半徑的 1%
  });
});

describe("pathBox：精確的範圍", () => {
  const near = (b: ReturnType<typeof pathBox>, e: [number, number, number, number]) => {
    expect(b).not.toBeNull();
    [b!.x0, b!.y0, b!.x1, b!.y1].forEach((v, k) => expect(v).toBeCloseTo(e[k], 6));
  };

  it("二次、三次曲線算到實際最遠的點（不用控制點）", () => {
    near(pathBox("M0 0 Q 50 100 100 0"), [0, 0, 100, 50]);
    near(pathBox("M0 0 C 0 100 100 100 100 0"), [0, 0, 100, 75]);
    // y：導數 440t² − 440t + 40 = 0，t = (1 ± √(7/11)) / 2，最低 −5.8407、最高 105.8407（超過終點）
    near(pathBox("M0 0 C 50 -40 50 140 100 100"), [0, -5.840682, 100, 105.840682]);
  });

  it("S、T 用上一段的控制點反射（原本漏掉，往另一邊彎的部分沒算到）", () => {
    near(pathBox("M0 0 Q 50 100 100 0 T 200 0"), [0, -50, 200, 50]);
    near(pathBox("M0 0 C 0 100 100 100 100 0 S 200 -100 200 0"), [0, -75, 200, 75]);
    near(pathBox("M0 0 L 10 0 T 20 0"), [0, 0, 20, 0]); // 前一段不是曲線：控制點是目前的點
  });

  it("相對座標（小寫）、H、V、Z 回到起點、M 後面多的座標是 L", () => {
    near(pathBox("m 10 10 l 20 0 l 0 20 h -30 v -5 z"), [0, 10, 30, 30]);
    near(pathBox("M 10 10 20 30 -5 0"), [-5, 0, 20, 30]);
    near(pathBox("m 10 10 5 5 z l 10 -20"), [10, -10, 20, 15]);
    near(pathBox("M0 0 q 50 100 100 0 t 100 0"), [0, -50, 200, 50]);
  });

  // 每段圓弧的範圍往外多留半徑的 0.1%（瀏覽器把圓弧換成曲線畫，會鼓出一點點；半徑 50 是 0.05）；
  // 半徑剛好是弦長一半（半圓）或不夠要放大時留 1%（半徑 50 是 0.5，見下一個測試）
  it("圓弧：照圓心算到最遠的點；半徑太小時照規格放大；旗標可以黏在一起", () => {
    near(pathBox("M0 0 A 50 50 0 0 1 100 0"), [-0.5, -50.5, 100.5, 0.5]);
    near(pathBox("M0 0 A 50 50 0 0 0 100 0"), [-0.5, -0.5, 100.5, 50.5]);
    near(pathBox("M0 0 A 1 1 0 0 1 100 0"), [-0.5, -50.5, 100.5, 0.5]); // 半徑 1 不夠：放大成 50（原本只估 ±2）
    near(pathBox("M0 0a50 50 0 01100 0"), [-0.5, -50.5, 100.5, 0.5]);
    // 大圓弧：圓心 (50, 0)，從 180° 順時針轉 270° 到 (50, 50)，經過最上 (50, −50) 和最右 (100, 0)
    near(pathBox("M 0 0 A 50 50 0 1 1 50 50"), [-0.05, -50.05, 100.05, 50.05]);
    near(pathBox("M 0 0 A 50 50 0 0 1 50 50"), [-0.05, -0.05, 50.05, 50.05]); // 小圓弧：圓心 (0, 50)，四分之一圓
    near(pathBox("M 0 0 A 100 50 90 0 1 0 200"), [-1, -1, 51, 201]); // 轉 90 度的橢圓：長軸變直的，順時針從上面經過右邊到下面（兩端在長軸兩頭：留 1%）
    near(pathBox("M0 0 A 0 50 0 0 1 100 0"), [0, 0, 100, 0]); // 半徑 0：直線
  });

  // 數字是在瀏覽器（Chromium）裡沿著畫出來的曲線取 20000 個點量的
  it("半徑不夠（要放大）時多留半徑的 1%：瀏覽器用單精度算圓心會偏掉，範圍要包住瀏覽器實際畫的曲線", () => {
    // 870:1 的扁橢圓：瀏覽器畫的曲線在 x −144.80～192.80、最低到 y = 1066.21（精確的只到 1064.0）
    const a = pathBox("M161.2 -5.8a0.1 87 196 1031.6 -100.5")!;
    expect(a.x0).toBeLessThan(-144.8);
    expect(a.x1).toBeGreaterThan(192.8);
    expect(a.y1).toBeGreaterThan(1066.21);
    // 85:1：瀏覽器畫的最高到 y = −321.87、最右到 x = 236.40
    const b = pathBox("M167 135.8A119.7 1.4 98 11189.8 42.9")!;
    expect(b.y0).toBeLessThan(-321.87);
    expect(b.x1).toBeGreaterThan(236.4);
    // 半徑本來就夠：照 0.1% 留
    near(pathBox("M 0 0 A 50 50 0 1 1 50 50"), [-0.05, -50.05, 100.05, 50.05]);
  });

  it("寫錯回傳 null（算不出來）", () => {
    for (const bad of ["M0 0 L", "M0 0 Q 1 2", "M 0 0 A 1 1 0 2 1 5 5", "L 1 1 x", "5 5", "M0 0 Z 1 1", "M0 0 B 1 1", "M 1e400 0"]) expect(pathBox(bad)).toBeNull();
  });
});

describe("3. 混合標籤的文字寬度", () => {
  it("App 裡照圖上的字型實際量（含空白）", () => {
    const seen: string[] = [];
    setDrawTools({
      ink: () => null,
      advance: (text, size, family) => (seen.push(`${text}|${size}|${family}`), text === " " ? 10 : 100),
    });
    const r = renderFigure({ view: VIEW, elements: [{ type: "text", at: [0, 0], text: "MW $x$ B", size: 40, anchor: "start" }] });
    expect(seen).toContain(`MW |40|${FIGURE_FONT}`);
    expect(seen).toContain(`  B|40|${FIGURE_FONT}`.slice(1));
    // MW 在 240，公式在 340（量到的 100），B 在公式後面一個空白（10）
    expect(r.svg).toMatch(/<text x="240" y="180" font-size="40" fill="#1f2937">MW<\/text><svg x="340"/);
    expect(r.svg).toMatch(/<text x="375\.88" y="180" font-size="40" fill="#1f2937">B<\/text>/);
  });

  it("沒有瀏覽器時照字元估、寧可寬：每個 ASCII 字都不比 Arial 窄；檢查者的「MW 」比微軟正黑體的 88.76 px 寬", () => {
    for (let c = 32; c <= 126; c++) expect(estimateAdvance(String.fromCharCode(c), 1000)).toBeGreaterThanOrEqual(estimateTextWidth(String.fromCharCode(c), 1000));
    expect(estimateAdvance("MW ", 40)).toBeCloseTo((965 + 1004 + 278) * 0.04);
    expect(estimateAdvance("MW ", 40)).toBeGreaterThan(88.76);
    expect(estimateAdvance("中α", 10)).toBe(20);
    expect(textAdvance("MW ", 40, FIGURE_FONT)).toBe(estimateAdvance("MW ", 40));
    const r = renderFigure({ view: VIEW, elements: [{ type: "text", at: [0, 0], text: "MW $x$", size: 40, anchor: "start" }] });
    expect(r.svg).toMatch(/>MW<\/text><svg x="329\.88"/);
  });
});

describe("動畫：公式的範圍（判斷兩格之間會不會經過畫布）", () => {
  it("上面只有平移時用公式的框；有旋轉時算不出來", () => {
    const f = `<svg x="540" y="100" width="45" height="38" viewBox="0 -833 1008 844"><g transform="scale(1,-1)"><path d="M0 0H500V500H0Z"/></g></svg>`;
    expect(paintInfo(f, VP).allBox).toEqual({ x0: 539.5, y0: 99.5, x1: 585.5, y1: 138.5 });
    expect(paintInfo(`<g transform="translate(10 0)">${f}</g>`, VP).allBox!.x0).toBe(549.5);
    expect(paintInfo(`<g transform="rotate(1)">${f}</g>`, VP).allBox).toBeNull();
    // 沒有公式、只有平移：用圖形自己的範圍
    expect(paintInfo(`<g transform="translate(10 0)"><rect x="500" y="0" width="10" height="10"/></g>`, VP).allBox).toEqual({ x0: 509, y0: -1, x1: 521, y1: 11 });
  });
});
