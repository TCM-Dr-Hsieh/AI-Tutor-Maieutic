/**
 * 混合圖形與 SVG 動畫：第 5 輪審查（docs/review/mixed-shapes.md §14）
 * 整輪播放都看不到內容的動畫（例如唯一的圓第 5 秒才出現、一輪只有 4 秒）：draw_figure 回報失敗、不換掉原圖。
 * 依播放期間每一格看得到的內容判斷（show、閃爍、透明度），最後一段才出現的動畫照常算有圖
 */
import { describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { renderAnimatedFigure } from "./animate";
import { renderFigure, type FigureSpec } from "./dsl";

const VIEW = { xMin: -2, xMax: 2, yMin: -2, yMax: 2 };
const circle = (extra: Record<string, unknown> = {}, style: Record<string, unknown> = {}) =>
  ({ type: "circle", center: [0, 0], radius: 1, style, ...extra }) as unknown as FigureSpec["elements"][number];
const anim = (elements: FigureSpec["elements"], animation: Record<string, unknown> = {}): FigureSpec => ({ animation: { duration: 4, ...animation } as never, view: VIEW, elements });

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

describe("整輪看不到內容的動畫", () => {
  it("4 秒動畫、唯一的圓第 5 秒才出現：drawn 是 false，並提醒 show 的時間不在一輪之內", () => {
    const r = renderAnimatedFigure(anim([circle({ show: [5] })]));
    expect(r.drawn).toBe(false);
    expect(r.warnings.join()).toContain("elements[0].show 的出現時間（5 秒）不在一輪（4 秒）之內");
  });

  it("最後一段才出現的動畫照常算有圖；有坐標軸也算", () => {
    expect(renderAnimatedFigure(anim([circle({ show: [3.5] })])).drawn).toBe(true);
    expect(renderAnimatedFigure(anim([circle({ show: [0, 0.5] })])).drawn).toBe(true);
    expect(renderAnimatedFigure({ ...anim([circle({ show: [9] })]), axes: { x: true, y: true } }).drawn).toBe(true);
  });

  it("剛好在一輪結束時出現：重複播放看不到（那一瞬間就是下一輪的開始）；不重複播放時停在最後一格，看得到", () => {
    const looped = renderAnimatedFigure(anim([circle({ show: [4] })]));
    expect(looped.drawn).toBe(false);
    expect(looped.warnings.join()).toContain("elements[0].show 的出現時間（4 秒）不在一輪（4 秒）之內");
    const once = renderAnimatedFigure(anim([circle({ show: [4] })], { loop: false }));
    expect(once.drawn).toBe(true);
    expect(once.warnings.join()).not.toContain("不在一輪");
  });

  it("透明度：一直是 0 看不到；從 0 慢慢出現看得到；靜態圖的 opacity 0 也不算", () => {
    expect(renderAnimatedFigure(anim([circle({}, { opacity: "0*t" })])).drawn).toBe(false);
    expect(renderAnimatedFigure(anim([circle({}, { opacity: "t/4" })])).drawn).toBe(true);
    const still = renderFigure({ view: VIEW, elements: [circle({}, { opacity: 0 })] });
    expect(still.drawn).toBe(false);
    expect(still.visibleElements).toEqual([]);
    expect(renderFigure({ view: VIEW, elements: [circle({}, { opacity: 0.004 })] }).drawn).toBe(false); // 輸出成 opacity="0"
    expect(renderFigure({ view: VIEW, elements: [circle({}, { opacity: 0.3 })] }).visibleElements).toEqual([0]);
  });

  it("閃爍只是變淡，不算看不到", () => {
    expect(renderAnimatedFigure(anim([circle({ flash: [1] })])).drawn).toBe(true);
  });

  for (const [name, spec] of [
    ["第 5 秒才出現", anim([circle({ show: [5] })])],
    ["透明度一直是 0", anim([circle({}, { opacity: "0*t" })])],
  ] as const) {
    it(`draw_figure 用 replace_path 重畫（${name}）：回報失敗，白板與原圖不變`, async () => {
      const original = "<svg><circle r='3'/></svg>";
      const host = memoryHost("前面\n![原圖](figures/fig-old.svg)\n後面", { "figures/fig-old.svg": original });
      const r = await executeTool("draw_figure", { spec, caption: "新動畫", replace_path: "figures/fig-old.svg" }, host, { mode: "teach", boardEdits: 0 });
      expect(r.ok).toBe(false);
      expect(r.content).toContain("沒有畫出任何東西（整輪播放都看不到任何東西");
      expect(r.content).toContain("白板上的圖沒有改");
      expect(host.board).toBe("前面\n![原圖](figures/fig-old.svg)\n後面");
      expect([...host.figures.keys()]).toEqual(["figures/fig-old.svg"]);
      expect(host.figures.get("figures/fig-old.svg")).toBe(original);
    });
  }

  it("draw_figure：最後一段才出現的動畫照常取代原圖", async () => {
    const host = memoryHost("![原圖](figures/fig-old.svg)", { "figures/fig-old.svg": "<svg/>" });
    const r = await executeTool("draw_figure", { spec: anim([circle({ show: [3.5] })]), caption: "新動畫", replace_path: "figures/fig-old.svg" }, host, { mode: "teach", boardEdits: 0 });
    expect(r.ok).toBe(true);
    expect(host.board).not.toContain("figures/fig-old.svg");
  });
});
