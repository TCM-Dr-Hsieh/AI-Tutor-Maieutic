/**
 * 混合圖形與 SVG 動畫：第 10 輪審查（docs/review/mixed-shapes.md §19）
 * 1. 兩格都是空的形狀（0×1 → 1×0 的矩形）、中間補間成看得到的大小：照樣取樣，不能略過
 *    （略過的條件改成「填色、筆畫本身看不到」，不是「有沒有畫出東西」）
 * 2. 點很多的曲線不會卡住：pathBox 只檢查新加的點（線性時間）、不用展開參數算最大最小；
 *    兩格的所有圖形都在畫布同一邊外面時，填色、透明度怎麼變都不必取樣
 */
import { describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { renderAnimatedFigure } from "./animate";
import type { FigureSpec } from "./dsl";
import { pathBox } from "./geometry";
import { paintInfo } from "./visible";

const VP = { width: 480, height: 360 };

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

describe("1. 空的形狀在兩格之間長出來", () => {
  // 每秒 4 格：每一個取樣格都是 0×1 或 1×0（沒有面積），兩格之間補間成 0.5×0.5
  const rect = (style: Record<string, unknown>): FigureSpec => ({
    animation: { duration: 2, fps: 4 },
    view: { xMin: 0, xMax: 4, yMin: 0, yMax: 3 },
    elements: [{ type: "rect", from: [1, 1], to: ["1 + mod(4*t, 2)", "1 + 1 - mod(4*t, 2)"] as unknown as [number, number], style }],
  });

  it("矩形：每一格都沒有面積，中間看得到 → 算看得到；填色、框線本身就看不到 → 看不到", () => {
    expect(renderAnimatedFigure(rect({ fill: "red-4", color: "none" })).drawn).toBe(true);
    expect(renderAnimatedFigure(rect({ fill: "none", color: "none" })).drawn).toBe(false);
  });

  it("draw_figure 用 replace_path 重畫（每一格都沒有面積的矩形）：成功", async () => {
    const host = memoryHost("![原圖](figures/fig-old.svg)", { "figures/fig-old.svg": "<svg/>" });
    const r = await executeTool("draw_figure", { spec: rect({ fill: "red-4", color: "none" }), caption: "新圖", replace_path: "figures/fig-old.svg" }, host, { mode: "teach", boardEdits: 0 });
    expect(r.ok).toBe(true);
    expect(host.board).not.toContain("figures/fig-old.svg");
  });

  it("paintInfo：填色、筆畫本身看不看得到和形狀是不是空的分開；所有圖形的範圍包括空的、看不到的形狀", () => {
    const empty = paintInfo(`<rect x="10" y="10" width="0" height="50" fill="#000"/>`, VP);
    expect(empty).toMatchObject({ paints: false, paintable: true, visible: false });
    expect(empty.allBox).toEqual({ x0: 9, y0: 9, x1: 11, y1: 61 });
    const clear = paintInfo(`<rect x="10" y="10" width="20" height="20" fill="none"/><circle cx="600" cy="10" r="5" fill="#000"/>`, VP);
    expect(clear).toMatchObject({ paints: true, paintable: true, visible: false });
    expect(clear.allBox?.x0).toBe(9);
    expect(clear.allBox?.x1).toBe(606);
    // 定義裡的圖形不算
    expect(paintInfo(`<defs><rect x="0" y="0" width="5" height="5"/></defs>`, VP)).toMatchObject({ paints: false, paintable: false, allBox: null });
    // 範圍算不出來（transform）：null
    expect(paintInfo(`<g transform="scale(2)"><rect x="0" y="0" width="5" height="5" fill="#000"/></g>`, VP).allBox).toBeNull();
  });
});

describe("2. 點很多的曲線不會卡住", () => {
  it("pathBox：點很多也是線性時間，不會因為展開參數出錯", () => {
    const n = 150_000;
    const d = "M 0 0 " + Array.from({ length: n }, (_, i) => `L ${i % 500} ${(i * 7) % 300}`).join(" ");
    const t0 = performance.now();
    expect(pathBox(d)).toEqual({ x0: 0, y0: 0, x1: 499, y1: 299 });
    expect(performance.now() - t0).toBeLessThan(1000);
    // 中間有一個寫壞的座標：算不出來
    expect(pathBox("M 0 0 L 1 1 L 2 2 C 1 1 2 2 x")).toBeNull();
  });

  it("480 點的正弦波，透明度一直在變、在畫布上方外面、最後才移進畫布：很快判斷完，算看得到", () => {
    const view = { xMin: -4, xMax: 4, yMin: -2, yMax: 2 };
    const dense = (expr: string): FigureSpec => ({
      animation: { duration: 10 },
      view,
      elements: [{ type: "function", expr, samples: 480, style: { opacity: "0.5 + 0.5*sin(t)" as unknown as number } }],
    });
    let t0 = performance.now();
    expect(renderAnimatedFigure(dense("sin(x - 2*t) + max(0, 9 - t)")).drawn).toBe(true);
    expect(performance.now() - t0).toBeLessThan(1500);
    // 一直在畫布上方外面：看不到，也很快
    t0 = performance.now();
    expect(renderAnimatedFigure(dense("sin(x - 2*t) + 9")).drawn).toBe(false);
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});
