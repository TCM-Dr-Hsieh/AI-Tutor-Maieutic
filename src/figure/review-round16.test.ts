/**
 * 混合圖形與 SVG 動畫：第 16 輪審查（docs/review/mixed-shapes.md §25）
 * 跨在畫布邊上、App 裡實際畫一次時照輸出的 SVG 畫（原本畫成不透明的實線、實色）：
 * - 虛線、線頭、轉角、尖角上限、填色規則（繪圖 DSL 的圖形在 <g stroke-linecap="round" stroke-linejoin="round"> 裡）
 * - 透明度、漸層（定義在圖的 <defs>，照色標的透明度、圖形的範圍）
 * 另外：筆畫的尖角、方的線頭伸出去的範圍；漸層的色標全部透明時算看不到
 */
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { renderAnimatedFigure } from "./animate";
import { BODY_STYLE, figurePaintContext, renderFigure, type FigureSpec } from "./dsl";
import { parseGradients, resolveGradient, solidAlpha, type Gradient } from "./gradient";
import { setDrawTools, type DrawPaint, type DrawShape } from "./measure";
import { paintInfo, svgPaints } from "./visible";

const VP = { width: 480, height: 360 };
const VIEW = { xMin: -2, xMax: 2, yMin: -2, yMax: 2 };
/** 畫布 480×360、view −2～2：像素 → 單位 */
const X = (px: number) => (px - 240) / 76;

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

/** 記下實際畫一次時拿到的東西；answer 決定回答「有沒有像素」 */
function recorder(answer: (shape: DrawShape, paint: DrawPaint) => boolean | null) {
  const calls: Array<{ shape: DrawShape; paint: DrawPaint }> = [];
  setDrawTools({ ink: () => null, paintsInside: (shape, paint) => (calls.push({ shape, paint }), answer(shape, paint)) });
  return calls;
}

afterEach(() => setDrawTools(undefined));

// 檢查者的例子：從 490 往左畫到 480.5 的虛線（第一段實線 490→484，空隙 484→480）；
// 矩形 470～570，漸層前一半透明
const dashed: FigureSpec = { view: VIEW, elements: [{ type: "segment", from: [X(490), 0], to: [X(480.5), 0], style: { dashed: true, width: 1.8 } }] };
const gradient: FigureSpec = {
  view: VIEW,
  elements: [
    {
      type: "polygon",
      points: [
        [X(470), 1],
        [X(570), 1],
        [X(570), -1],
        [X(470), -1],
      ],
      style: { fill: { type: "linear", angle: 0, colors: ["transparent", "transparent", "blue-5"] }, color: "none" },
    },
  ],
};

describe("1. 虛線、線頭、轉角照輸出的 SVG", () => {
  it("繪圖 DSL 的虛線：實際畫一次時拿到虛線（短虛線 6.2 7.8，SPEC §11.2.4）、圓的線頭和轉角（圖形外面包的 <g>）、線寬、不填色", () => {
    const calls = recorder(() => false);
    expect(renderFigure(dashed).drawn).toBe(false);
    expect(calls.length).toBe(1);
    const { paint } = calls[0];
    expect(paint.fill).toBeNull();
    expect(paint.stroke).toMatchObject({ width: 1.8, cap: "round", join: "round", dash: [6.2, 7.8], dashOffset: 0, color: { alpha: 1 } });
  });

  it("檢查者的例子：只有虛線的空隙伸進畫布、App 裡畫不出像素 → 靜態圖、動畫重畫都回報失敗、原圖不變", async () => {
    recorder(() => false);
    expect(renderAnimatedFigure({ ...dashed, animation: { duration: 2 } }).drawn).toBe(false);
    expect(await redraw(dashed)).toEqual({ ok: false, kept: true });
    expect(await redraw({ ...dashed, animation: { duration: 2 } })).toEqual({ ok: false, kept: true });
  });

  it("圖形外面包的屬性：<g stroke-linecap> 只包圖形，標籤不在裡面", () => {
    const svg = renderFigure(dashed).svg;
    expect(svg).toContain(`<g stroke-linecap="round" stroke-linejoin="round">`);
    expect(BODY_STYLE).toEqual({ "stroke-linecap": "round", "stroke-linejoin": "round" });
    expect(figurePaintContext(svg, "el:0").inherit).toBe(BODY_STYLE);
    expect(figurePaintContext(svg, "lb:0").inherit).toBeUndefined();
  });

  it("線頭、轉角、尖角上限、虛線、填色規則都繼承；不認得的值用上層的", () => {
    const calls = recorder(() => false);
    const frag = `<g stroke-linecap="square" stroke-linejoin="bevel" stroke-miterlimit="7" stroke-dasharray="3,1 2" stroke-dashoffset="-2.5" fill-rule="evenodd">
      <path d="M470 100 L500 100" stroke="#000" stroke-width="2" fill="#000" stroke-linecap="bogus" stroke-linejoin="arcs"/></g>`;
    svgPaints(frag, VP);
    expect(calls[0].paint).toMatchObject({ fillRule: "evenodd", stroke: { cap: "square", join: "bevel", miterLimit: 7, dash: [3, 1, 2], dashOffset: -2.5 } });
    // 片段外面給的屬性
    calls.length = 0;
    svgPaints(`<line x1="470" y1="100" x2="500" y2="100" stroke="#000"/>`, VP, { inherit: { "stroke-linecap": "round", "stroke-dasharray": "4" } });
    expect(calls[0].paint.stroke).toMatchObject({ cap: "round", join: "miter", miterLimit: 4, dash: [4] });
  });

  it("虛線寫錯、負數、百分比、加起來是 0、起點寫錯、有 pathLength：當作實線（實線一定蓋住虛線，寧可畫）", () => {
    const calls = recorder(() => false);
    const dashOf = (attrs: string) => {
      calls.length = 0;
      svgPaints(`<line x1="470" y1="100" x2="500" y2="100" stroke="#000" ${attrs}/>`, VP);
      return calls[0].paint.stroke!.dash;
    };
    expect(dashOf(`stroke-dasharray="5 3"`)).toEqual([5, 3]);
    expect(dashOf(`stroke-dasharray="5px 3"`)).toEqual([5, 3]);
    expect(dashOf(`stroke-dasharray="none"`)).toEqual([]);
    expect(dashOf(`stroke-dasharray="5 -3"`)).toEqual([]);
    expect(dashOf(`stroke-dasharray="5% 3"`)).toEqual([]);
    expect(dashOf(`stroke-dasharray="0 0"`)).toEqual([]);
    expect(dashOf(`stroke-dasharray="abc"`)).toEqual([]);
    expect(dashOf(`stroke-dasharray="5 3" stroke-dashoffset="2em"`)).toEqual([]);
    expect(dashOf(`stroke-dasharray="5 3" pathLength="10"`)).toEqual([]);
  });

  it("透明度：顏色的透明度 × stroke-opacity（或 fill-opacity）× 上層的 opacity；currentColor 照 color", () => {
    const calls = recorder(() => false);
    svgPaints(`<g opacity="0.5" color="rgba(0,0,0,0.4)"><rect x="470" y="10" width="20" height="20" fill="currentColor" fill-opacity="0.5" stroke="rgba(0,0,0,0.2)" stroke-opacity="0.5"/></g>`, VP);
    expect(calls[0].paint.fill!.alpha).toBeCloseTo(0.1);
    expect(calls[0].paint.stroke!.color.alpha).toBeCloseTo(0.05);
  });

  it("App 裡填色、筆畫各畫一次：填色有像素就不必畫筆畫", () => {
    const seen: string[] = [];
    setDrawTools({ ink: () => null, paintsInside: (_s, paint) => (seen.push(`${!!paint.fill}/${!!paint.stroke}`), true) });
    expect(svgPaints(`<rect x="470" y="10" width="20" height="20" fill="#000" stroke="#000"/>`, VP)).toBe(true);
    expect(seen).toEqual(["true/true"]); // 一次呼叫裡帶著兩種畫法（各畫一次是 canvas 那邊做的）
  });
});

describe("2. 筆畫伸出去的範圍（沒有瀏覽器時照範圍判斷）", () => {
  // V 字的尖端朝左、在 490；線寬 8、夾角約 11°：尖角約 40 px 長
  const v = (join: string, lim = 20) => `<polyline points="550,100 490,106 550,112" fill="none" stroke="#000" stroke-width="8" stroke-linejoin="${join}" stroke-miterlimit="${lim}"/>`;
  it("尖角最多伸到 stroke-miterlimit 倍的線寬一半（原本只加一半，伸進畫布的尖角會漏掉）；圓角、斜角只加一半", () => {
    expect(svgPaints(v("miter"), VP)).toBe(true);
    expect(svgPaints(v("round"), VP)).toBe(false);
    expect(svgPaints(v("bevel"), VP)).toBe(false);
    expect(svgPaints(v("miter", 1), VP)).toBe(false);
  });

  it("方的線頭：斜線時角落多到 √2 倍；圓、矩形只加一半（直角的尖角在 x、y 方向也只多一半）", () => {
    // 45° 的線從 (485, 100) 往右下：方的線頭角落到 485 − 5·√2 ≈ 477.9
    const line = (cap: string) => `<line x1="485" y1="100" x2="535" y2="150" stroke="#000" stroke-width="10" stroke-linecap="${cap}"/>`;
    expect(svgPaints(line("square"), VP)).toBe(true);
    expect(svgPaints(line("butt"), VP)).toBe(false);
    expect(svgPaints(`<rect x="486" y="100" width="40" height="40" fill="none" stroke="#000" stroke-width="12"/>`, VP)).toBe(false); // 伸 6 只到 480
    expect(svgPaints(`<rect x="485.5" y="100" width="40" height="40" fill="none" stroke="#000" stroke-width="12"/>`, VP)).toBe(true);
  });

  it("所有圖形的範圍（動畫用）也照伸出去的範圍", () => {
    expect(paintInfo(v("miter"), VP).allBox!.x0).toBeCloseTo(490 - 80 - 0.5);
    expect(paintInfo(v("round"), VP).allBox!.x0).toBeCloseTo(490 - 4 - 0.5);
  });
});

describe("3. 漸層照色標的透明度", () => {
  it("繪圖 DSL 的漸層：實際畫一次時拿到圖的 <defs> 裡的漸層（色標透明度、方向）和圖形自己的範圍", () => {
    const calls = recorder(() => false);
    expect(renderFigure(gradient).drawn).toBe(false);
    const fill = calls[0].paint.fill!;
    expect(fill.alpha).toBe(1);
    expect(fill.gradient!.g).toMatchObject({ kind: "linear", units: "objectBoundingBox", coords: [0, 0.5, 1, 0.5], drawable: true });
    expect(fill.gradient!.g.stops.map((s) => s.alpha)).toEqual([0, 0, 1]);
    expect(fill.gradient!.g.stops.map((s) => s.offset)).toEqual([0, 0.5, 1]);
    const b = fill.gradient!.bbox;
    [b.x0, b.y0, b.x1, b.y1].forEach((v, k) => expect(v).toBeCloseTo([470, 104, 570, 256][k]));
  });

  it("檢查者的例子：只有漸層透明的一端伸進畫布、App 裡畫不出像素 → 靜態圖、動畫重畫都回報失敗、原圖不變", async () => {
    recorder((_s, paint) => !paint.fill?.gradient);
    expect(renderAnimatedFigure({ ...gradient, animation: { duration: 2 } }).drawn).toBe(false);
    expect(await redraw(gradient)).toEqual({ ok: false, kept: true });
    expect(await redraw({ ...gradient, animation: { duration: 2 } })).toEqual({ ok: false, kept: true });
    // 不透明的一端伸進畫布（angle 180：左邊是藍色）：照常畫出來
    const flipped: FigureSpec = { ...gradient, elements: [{ ...gradient.elements[0], style: { fill: { type: "linear", angle: 180, colors: ["transparent", "transparent", "blue-5"] }, color: "none" } }] as FigureSpec["elements"] };
    recorder(() => true);
    expect((await redraw(flipped)).ok).toBe(true);
  });

  it("動畫兩格之間取樣時也拿到漸層（每一格的 <defs>）", () => {
    const calls = recorder(() => false);
    const moving: FigureSpec = {
      view: VIEW,
      animation: { duration: 2 },
      elements: [{ type: "circle", center: [`${X(520)} - ${20 / 76}*t` as unknown as number, 0], radius: 40 / 76, style: { fill: { type: "radial", colors: ["transparent", "red-5"] }, color: "none" } }],
    };
    expect(renderAnimatedFigure(moving).drawn).toBe(false);
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.every((c) => c.paint.fill?.gradient?.g.kind === "radial")).toBe(true);
  });

  it("svgPaints：色標全部透明的漸層看不到（原本 url(…) 一律算看得到）；找不到定義時照舊算看得到", () => {
    const defs = `<linearGradient id="clear"><stop offset="0" stop-color="transparent"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient><linearGradient id="empty"/>`;
    const ctx = { gradients: parseGradients(defs) };
    expect(svgPaints(`<rect x="10" y="10" width="20" height="20" fill="url(#clear)"/>`, VP, ctx)).toBe(false);
    expect(svgPaints(`<rect x="10" y="10" width="20" height="20" fill="url(#empty)"/>`, VP, ctx)).toBe(false); // 沒有色標：none
    expect(svgPaints(`<rect x="10" y="10" width="20" height="20" fill="url(#nowhere)"/>`, VP, ctx)).toBe(true);
    // 片段自己 <defs> 裡的也算
    expect(svgPaints(`<defs>${defs}</defs><rect x="10" y="10" width="20" height="20" fill="url(#clear)"/>`, VP)).toBe(false);
  });

  it("不能照樣畫、整片同一個透明度的漸層：用一個透明度畫；圖形範圍沒有寬或高：不畫；文字：用最不透明的色標", () => {
    const calls = recorder(() => false);
    const defs = parseGradients(
      `<linearGradient id="refl" spreadMethod="reflect"><stop offset="0" stop-color="transparent"/><stop offset="1" stop-color="#000" stop-opacity="0.6"/></linearGradient>
       <linearGradient id="zero" x1="0.3" x2="0.3"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#000" stop-opacity="0.25"/></linearGradient>
       <linearGradient id="lin"><stop offset="0" stop-color="transparent"/><stop offset="1" stop-color="#000" stop-opacity="0.4"/></linearGradient>`,
    );
    const paintOf = (frag: string) => {
      calls.length = 0;
      svgPaints(frag, VP, { gradients: defs });
      return calls[0]?.paint;
    };
    expect(paintOf(`<rect x="470" y="10" width="20" height="20" fill="url(#refl)"/>`)!.fill).toEqual({ alpha: 0.6 });
    expect(paintOf(`<rect x="470" y="10" width="20" height="20" fill="url(#zero)"/>`)!.fill).toEqual({ alpha: 0.25 });
    expect(paintOf(`<text x="470" y="50" font-size="20" fill="url(#refl)">AB</text>`)!.fill).toEqual({ alpha: 0.6 });
    expect(paintOf(`<text x="470" y="50" font-size="20" fill="url(#lin)">AB</text>`)!.fill).toEqual({ alpha: 0.4 }); // 能照樣畫的漸層，文字也用一個透明度
    expect(paintOf(`<rect x="470" y="10" width="20" height="20" fill="url(#lin)"/>`)!.fill!.gradient).toBeDefined();
    // 找不到定義：當作不透明（寧可畫）
    expect(paintOf(`<rect x="470" y="10" width="20" height="20" fill="url(#nowhere)" fill-opacity="0.5"/>`)!.fill).toEqual({ alpha: 0.5 });
    // 水平線用圖形範圍的漸層：範圍沒有高度，漸層不畫（筆畫）；不用實際畫就知道（畫的話會說有像素）
    const after = recorder(() => true);
    expect(svgPaints(`<line x1="470" y1="50" x2="500" y2="50" stroke="url(#refl)"/>`, VP, { gradients: defs })).toBe(false);
    expect(after).toEqual([]);
  });
});

describe("4. 漸層的定義", () => {
  const g = (defs: string, id = "g") => resolveGradient(parseGradients(defs), id) as Gradient;

  it("預設值、百分比、色標的位置（0～1、不比前一個小）、透明度（顏色 × stop-opacity）、不認得的顏色是黑色", () => {
    const lin = g(`<linearGradient id="g"><stop offset="20%" stop-color="rgba(0,0,0,0.5)" stop-opacity="0.5"/><stop offset="0.1" stop-color="bogus"/><stop offset="150%"/></linearGradient>`);
    expect(lin).toMatchObject({ kind: "linear", units: "objectBoundingBox", coords: [0, 0, 1, 0], drawable: true });
    expect(lin.stops).toEqual([
      { offset: 0.2, alpha: 0.25 },
      { offset: 0.2, alpha: 1 },
      { offset: 1, alpha: 1 },
    ]);
    const rad = g(`<radialGradient id="g" cx="25%" fy="0.1" gradientTransform="translate(5)"><stop offset="0"/></radialGradient>`);
    expect(rad).toMatchObject({ kind: "radial", units: "objectBoundingBox", coords: [0.25, 0.5, 0.5, 0.25, 0.1, 0], transform: [1, 0, 0, 1, 5, 0], drawable: true });
    // userSpaceOnUse 的百分比是相對畫布：不能照樣畫
    expect(g(`<radialGradient id="g" cx="25%" gradientUnits="userSpaceOnUse"><stop offset="0"/></radialGradient>`)).toMatchObject({ units: "userSpaceOnUse", drawable: false });
    expect(g(`<linearGradient id="g" x1="10" x2="200" gradientUnits="userSpaceOnUse"><stop offset="0"/></linearGradient>`)).toMatchObject({ coords: [10, 0, 200, 0], drawable: true });
  });

  it("href 繼承沒寫的屬性和色標（座標只從同一種漸層）；循環不會卡住；找不到回傳 null", () => {
    const defs = `<linearGradient id="a" x1="0.2" gradientUnits="userSpaceOnUse" spreadMethod="repeat"><stop offset="0" stop-color="#000"/></linearGradient>
      <radialGradient id="b" href="#a" cx="0.3" x1="0.7"/><linearGradient id="c" xlink:href="#b"/><linearGradient id="loop1" href="#loop2"/><linearGradient id="loop2" href="#loop1"/>`;
    const b = g(defs, "b");
    expect(b).toMatchObject({ kind: "radial", units: "userSpaceOnUse", coords: [0.3, 0.5, 0.5, 0.3, 0.5, 0], drawable: false });
    expect(b.stops.length).toBe(1);
    expect(g(defs, "c").coords[0]).toBe(0.2); // 線性的 x1 從 a 來（b 是放射的，它的 x1 不算）
    expect(g(defs, "loop1")).toMatchObject({ kind: "linear", stops: [] });
    expect(resolveGradient(parseGradients(defs), "nope")).toBeNull();
  });

  it("solidAlpha：沒有色標、一個色標、長度 0、半徑 0、不能照樣畫的情況；能照樣畫回傳 null", () => {
    // 最後一個色標（0.2）不是最不透明的（0.7）：分得出「整片是最後一個色標」和「用最不透明的」
    const stops = `<stop offset="0" stop-color="#000" stop-opacity="0.7"/><stop offset="1" stop-color="#000" stop-opacity="0.2"/>`;
    expect(solidAlpha(g(`<linearGradient id="g"/>`))).toBe(0);
    expect(solidAlpha(g(`<linearGradient id="g"><stop offset="0" stop-opacity="0.3"/></linearGradient>`))).toBe(0.3);
    expect(solidAlpha(g(`<linearGradient id="g" x2="0">${stops}</linearGradient>`))).toBe(0.2);
    expect(solidAlpha(g(`<radialGradient id="g" r="0">${stops}</radialGradient>`))).toBe(0.2);
    expect(solidAlpha(g(`<radialGradient id="g" fr="0.6">${stops}</radialGradient>`))).toBe(0.7);
    expect(solidAlpha(g(`<linearGradient id="g" gradientTransform="scale(0)">${stops}</linearGradient>`))).toBe(0.7);
    expect(solidAlpha(g(`<linearGradient id="g" spreadMethod="reflect">${stops}</linearGradient>`))).toBe(0.7);
    expect(solidAlpha(g(`<linearGradient id="g">${stops}</linearGradient>`))).toBeNull();
    expect(solidAlpha(g(`<radialGradient id="g">${stops}</radialGradient>`))).toBeNull();
  });
});
