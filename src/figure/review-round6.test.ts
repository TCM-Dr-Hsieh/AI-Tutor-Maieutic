/**
 * 混合圖形與 SVG 動畫：第 6 輪審查（docs/review/mixed-shapes.md §15）
 * 1. 無框線、填色完全透明的圖看不到：依實際輸出的填色、筆畫、透明度判斷（visible.ts）
 * 2. 逐格播放每隔幾格取一格時，短暫出現的片段一定保留；看不看得到依最後輸出的格子判斷
 * 3. 落在兩個取樣點之間的 show 也算：依 SVG 實際出現、消失的秒數判斷
 */
import { describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { playbackVisible, renderAnimatedFigure } from "./animate";
import { renderFigure, type FigureSpec } from "./dsl";
import { withSteadyClock } from "./testing";
import { svgPaints } from "./visible";

const VIEW = { xMin: -2, xMax: 2, yMin: -2, yMax: 2 };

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

async function redraw(spec: FigureSpec) {
  const original = "<svg><circle r='3'/></svg>";
  const host = memoryHost("前面\n![原圖](figures/fig-old.svg)\n後面", { "figures/fig-old.svg": original });
  const r = await executeTool("draw_figure", { spec, caption: "新圖", replace_path: "figures/fig-old.svg" }, host, { mode: "teach", boardEdits: 0 });
  const kept = host.board === "前面\n![原圖](figures/fig-old.svg)\n後面" && host.figures.size === 1 && host.figures.get("figures/fig-old.svg") === original;
  const saved = [...host.figures.entries()].find(([p]) => p !== "figures/fig-old.svg")?.[1] ?? "";
  return { r, kept, saved };
}

describe("svgPaints：依 SVG 的規則算看不看得到", () => {
  it("填色、筆畫各自的狀態", () => {
    expect(svgPaints(`<ellipse cx="1" cy="1" rx="5" ry="3" stroke="none" fill="#bfdbfe" fill-opacity="0"/>`)).toBe(false);
    expect(svgPaints(`<ellipse cx="1" cy="1" rx="5" ry="3" stroke="none" fill="#bfdbfe" fill-opacity="0.3"/>`)).toBe(true);
    expect(svgPaints(`<ellipse cx="1" cy="1" rx="5" ry="3" stroke="#000" fill="none"/>`)).toBe(true);
    expect(svgPaints(`<ellipse cx="1" cy="1" rx="5" ry="3" stroke="#000" stroke-width="0" fill="none"/>`)).toBe(false);
    expect(svgPaints(`<ellipse cx="1" cy="1" rx="5" ry="3" stroke="#000" stroke-opacity="0" fill="none"/>`)).toBe(false);
    // 預設填色是黑色、預設沒有筆畫
    expect(svgPaints(`<path d="M0 0 L1 1 L0 1 Z"/>`)).toBe(true);
    expect(svgPaints(`<path d="M0 0 L1 1" fill="none"/>`)).toBe(false);
    // 線段沒有填色
    expect(svgPaints(`<line x1="0" y1="0" x2="5" y2="5" stroke="none"/>`)).toBe(false);
    expect(svgPaints(`<line x1="0" y1="0" x2="5" y2="5" stroke="#000"/>`)).toBe(true);
  });

  it("繼承與相乘：opacity 一層一層相乘、fill-opacity 和 visibility 繼承、display:none 整組不畫", () => {
    expect(svgPaints(`<g opacity="0"><path d="M0 0 L1 1" stroke="#000"/></g>`)).toBe(false);
    expect(svgPaints(`<g opacity="0.1"><g opacity="0.04"><path d="M0 0 L1 1" stroke="#000"/></g></g>`)).toBe(false);
    expect(svgPaints(`<g opacity="0.5"><g opacity="0.5"><path d="M0 0 L1 1" stroke="#000"/></g></g>`)).toBe(true);
    expect(svgPaints(`<g fill-opacity="0"><rect x="0" y="0" width="5" height="5"/></g>`)).toBe(false);
    expect(svgPaints(`<g visibility="hidden"><rect x="0" y="0" width="5" height="5"/></g>`)).toBe(false);
    expect(svgPaints(`<g display="none"><rect x="0" y="0" width="5" height="5"/></g>`)).toBe(false);
    // 組關掉之後，後面的兄弟照常
    expect(svgPaints(`<g opacity="0"><rect x="0" y="0" width="5" height="5"/></g><rect x="0" y="0" width="5" height="5"/>`)).toBe(true);
    // 定義裡的東西不畫
    expect(svgPaints(`<defs><clipPath id="c"><rect x="0" y="0" width="5" height="5"/></clipPath></defs>`)).toBe(false);
    expect(svgPaints(`<!-- <rect x="0" y="0" width="5" height="5"/> -->`)).toBe(false);
  });

  it("currentColor 跟著 color（公式標籤）；文字、圖片；空的形狀", () => {
    const tex = (c: string) => `<g fill="${c}" color="${c}"><svg x="0" y="0"><g stroke="currentColor" fill="currentColor" stroke-width="0"><path d="M0 0 L1 0 L1 1 Z"/></g></svg></g>`;
    expect(svgPaints(tex("#1f2937"))).toBe(true);
    // 第 7 輪更正：color="none" 不是 CSS 顏色，瀏覽器忽略，currentColor 退回黑色（看得到）；要看不到得用 transparent
    expect(svgPaints(tex("none"))).toBe(true);
    expect(svgPaints(tex("transparent"))).toBe(false);
    expect(svgPaints(`<text x="0" y="0">字</text>`)).toBe(true);
    expect(svgPaints(`<text x="0" y="0" fill="none">字</text>`)).toBe(false);
    expect(svgPaints(`<image href="data:image/png;base64,AA" x="0" y="0" width="5" height="5"/>`)).toBe(true);
    expect(svgPaints(`<circle cx="0" cy="0" r="0" fill="#000"/>`)).toBe(false);
    expect(svgPaints(`<rect x="0" y="0" width="0" height="5" fill="#000"/>`)).toBe(false);
    expect(svgPaints(`<path d="" fill="#000"/>`)).toBe(false);
  });
});

describe("1. 無框線、填色完全透明的圖看不到", () => {
  const ghost: FigureSpec = { view: VIEW, elements: [{ type: "ellipse", center: [0, 0], rx: 1.5, ry: 1, style: { color: "none", fillOpacity: 0, fill: "blue-2" } }] };

  it("renderFigure：看不到；有看得到的框線或標籤就看得到", () => {
    expect(renderFigure(ghost).drawn).toBe(false);
    expect(renderFigure({ view: VIEW, elements: [{ type: "ellipse", center: [0, 0], rx: 1.5, ry: 1, style: { fillOpacity: 0, fill: "blue-2" } }] }).drawn).toBe(true);
    expect(renderFigure({ view: VIEW, elements: [{ type: "polygon", points: [[0, 0], [1, 0], [1, 1]], label: "A", style: { color: "none", fillOpacity: 0, fill: "blue-2" } }] }).visibleLabels).toEqual([]); // 標籤也是 none 色
    expect(renderFigure({ view: VIEW, elements: [{ type: "point", at: [0, 0], label: "A", hidden: true }] }).drawn).toBe(true); // 點藏起來、標籤看得到
    expect(renderFigure({ view: VIEW, elements: [{ type: "point", at: [0, 0], hidden: true }] }).drawn).toBe(false);
    expect(renderFigure({ view: VIEW, elements: [{ type: "text", at: [0, 0], text: "說明", style: { color: "none" } }] }).drawn).toBe(false);
    expect(renderFigure({ view: VIEW, elements: [{ type: "text", at: [0, 0], text: "$x^2$", style: { color: "none" } }] }).drawn).toBe(false);
    expect(renderFigure({ view: VIEW, elements: [{ type: "text", at: [0, 0], text: "$x^2$" }] }).drawn).toBe(true);
  });

  it("draw_figure 用 replace_path 重畫（靜態圖、動畫）：回報失敗，白板與原圖不變", async () => {
    for (const spec of [ghost, { ...ghost, animation: { duration: 2 } }]) {
      const { r, kept } = await redraw(spec);
      expect(r.ok).toBe(false);
      expect(kept).toBe(true);
    }
  });
});

describe("2. 逐格播放不會丟掉短暫出現的片段", () => {
  // 12 秒動畫，唯一的圓只在 6.0～6.2 秒之間有半徑（其他時間畫不出來，所以這個元素是逐格播放；240 格每 5 格取 1 格是 0.25 秒）
  const brief: FigureSpec = {
    animation: { duration: 12 },
    view: VIEW,
    elements: [{ type: "circle", center: [0, 0], radius: "max(0, 0.1 - abs(t - 6.1)) * 10" as unknown as number, style: { fill: "red-4" } }],
  };

  it("短暫出現的那幾格保留在輸出裡，算看得到", () => {
    const r = renderAnimatedFigure(brief, { budgetMs: Infinity }); // 格數照預設的算（不照實際花的時間減格：第 23 輪審查）
    expect(r.flipbook).toEqual([0]);
    expect(r.frames).toBe(200); // 第 20 輪起格數取 1,000,000 的因數
    expect(r.svg).toContain("<ellipse");
    expect(r.drawn).toBe(true);
    // 保留下來的格子在 6.0～6.2 秒之間
    const keys = [...r.svg.matchAll(/keyTimes="0;([\d.]+);([\d.]+)"/g)].map((m) => [Number(m[1]) * 12, Number(m[2]) * 12]);
    expect(keys.some(([a, b]) => a > 5.99 && b < 6.26)).toBe(true);
  });

  it("看不看得到依最後保留的格子判斷：保留的格子剛好都沒有那個圓時，算看不到（不會回報成功卻換成空白）", () => {
    const N = 8;
    const times = Array.from({ length: N + 1 }, (_, k) => k / 2);
    const frames = {
      times,
      settings: { duration: 4, loop: true, params: {}, fps: 2 },
      parts: times.map((_, k) => new Set(k === 3 ? ["el:0"] : [])), // 只有第 3 格（1.5 秒）看得到
      axes: times.map(() => false),
      timings: [null],
      width: 480,
      height: 360,
    };
    // 逐格播放保留了第 3 格
    expect(playbackVisible(frames, { runs: new Map([["el:0", [{ from: 0, to: 3 }, { from: 3, to: 4 }, { from: 4, to: 8 }, { from: 8, to: 8 }]]]) })).toBe(true);
    // 每隔 4 格取一格（第 3 格被丟掉）
    expect(playbackVisible(frames, { runs: new Map([["el:0", [{ from: 0, to: 4 }, { from: 4, to: 8 }, { from: 8, to: 8 }]]]) })).toBe(false);
    // 整張逐格播放也一樣
    expect(playbackVisible(frames, { runs: new Map(), wholeRuns: [{ from: 0, to: 4 }, { from: 4, to: 8 }, { from: 8, to: 8 }] })).toBe(false);
    // 平滑補間（不是逐格）：相鄰兩格之間看得到
    expect(playbackVisible(frames, { runs: new Map() })).toBe(true);
  });

  it("draw_figure 用 replace_path 重畫：成功，新的圖檔裡有那個圓", async () => {
    const { r, kept, saved } = await withSteadyClock(() => redraw(brief)); // 格數照預設的算（不照實際花的時間減格：第 23 輪審查）
    expect(r.ok).toBe(true);
    expect(kept).toBe(false);
    expect(saved).toContain("<ellipse");
  });
});

describe("3. 落在兩個取樣點之間的 show", () => {
  // 4 秒、每秒 4 格（取樣 1.00、1.25 秒），圓在 1.02～1.22 秒出現
  const between: FigureSpec = {
    animation: { duration: 4, fps: 4 },
    view: VIEW,
    elements: [{ type: "circle", center: [0, 0], radius: 1, style: { fill: "red-4" }, show: [1.02, 1.22] }],
  };

  it("算看得到（SVG 也是照實際的秒數出現、消失）", () => {
    const r = renderAnimatedFigure(between);
    expect(r.drawn).toBe(true);
    expect(r.svg).toMatch(/keyTimes="[^"]*0\.255[^"]*"/); // 1.02 秒
  });

  it("但那段時間畫不出來（半徑是 0）就不算", () => {
    const spec: FigureSpec = { ...between, elements: [{ ...between.elements[0], radius: "t < 2 ? 0 : 1" as unknown as number } as never] };
    expect(renderAnimatedFigure(spec).drawn).toBe(false);
  });

  it("draw_figure 用 replace_path 重畫：成功", async () => {
    const { r, kept } = await redraw(between);
    expect(r.ok).toBe(true);
    expect(kept).toBe(false);
  });
});
