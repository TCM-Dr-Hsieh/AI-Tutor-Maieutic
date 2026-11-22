/**
 * 混合圖形與 SVG 動畫：第 18 輪審查（docs/review/mixed-shapes.md §27）
 * 動畫：看得到的取樣格子本身要在顯示的那一段裡（show 之內），才直接算看得到；
 * 原本兩格都看得到就把中間整段算看得到，兩格都在 show 外面、顯示時只有虛線的空隙伸進畫布時，空白動畫取代原圖
 */
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { renderAnimatedFigure } from "./animate";
import type { FigureSpec } from "./dsl";
import { setDrawTools } from "./measure";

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

const X = (px: number) => (px - 240) / 76;

/**
 * 假的畫圖工具，模擬虛線的相位：線的起點 x（像素）除以 10 的餘數在 visible 裡時有像素。
 * 線每秒往右 40 px、一秒 4 格：每一格（0、0.25、0.5…秒）起點都在 10 的倍數上
 */
function dashPhase(visible: (r: number) => boolean) {
  const xs: number[] = [];
  setDrawTools({
    ink: () => null,
    paintsInside: (shape) => {
      const x = shape.kind === "path" ? Number(/^M\s*([-\d.]+)/.exec(shape.d)?.[1]) : NaN;
      xs.push(x);
      return visible((((x % 10) + 10) % 10 + 10) % 10);
    },
  });
  return xs;
}

const moving = (show?: [number, number]): FigureSpec => ({
  view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 },
  animation: { duration: 2, fps: 4 },
  elements: [
    {
      type: "segment",
      from: [`${X(400)} + ${40 / 76}*t` as unknown as number, 0],
      to: [`${X(450)} + ${40 / 76}*t` as unknown as number, 0],
      style: { dashed: true },
      ...(show ? { show } : {}),
    },
  ],
});

afterEach(() => setDrawTools(undefined));

describe("看得到的格子本身要在 show 之內", () => {
  it("檢查者的例子：每一格都看得到，但 show 是 [0.32, 0.44]、那段時間只有空隙 → 看不到；重畫回報失敗、原圖不變", async () => {
    const xs = dashPhase((r) => r < 2);
    const r = renderAnimatedFigure(moving([0.32, 0.44]));
    expect(r.frames).toBe(8);
    expect(r.drawn).toBe(false);
    // 照補間在 show 的那段取樣（起點 412.8～417.6）
    expect(xs.some((x) => x > 412 && x < 418)).toBe(true);
    expect(await redraw(moving([0.32, 0.44]))).toEqual({ ok: false, kept: true });
  });

  it("沒有 show、或 show 包含看得到的格子：看得到", async () => {
    dashPhase((r) => r < 2);
    expect(renderAnimatedFigure(moving()).drawn).toBe(true);
    expect(renderAnimatedFigure(moving([0.3, 0.6])).drawn).toBe(true); // 0.5 秒那一格在裡面
    expect(renderAnimatedFigure(moving([0.25, 0.3])).drawn).toBe(true); // 0.25 秒那一格是 show 的開始
    expect((await redraw(moving([0.3, 0.6]))).ok).toBe(true);
  });

  it("格子在 show 外面、但 show 的那段裡有看得到的時候：照補間取樣找得到", () => {
    // 起點餘數在 4～6（0.35～0.4 秒之間）才看得到；每一格都看不到
    dashPhase((r) => r >= 4 && r <= 6);
    expect(renderAnimatedFigure(moving([0.32, 0.44])).drawn).toBe(true);
    // 每一格都看得到、show 那段裡也有看得到的時候
    dashPhase((r) => r < 2 || (r >= 4 && r <= 6));
    expect(renderAnimatedFigure(moving([0.32, 0.44])).drawn).toBe(true);
  });

  it("show 那段裡一直看不到、格子在 show 外面看得到：不管在前面還是後面都不算", () => {
    dashPhase((r) => r < 2);
    expect(renderAnimatedFigure(moving([0.3, 0.45])).drawn).toBe(false); // 前後的格子（0.25、0.5）都在外面
    expect(renderAnimatedFigure(moving([1.05, 1.2])).drawn).toBe(false);
  });
});
