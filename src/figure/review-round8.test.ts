/**
 * 混合圖形與 SVG 動畫：第 8 輪審查（docs/review/mixed-shapes.md §17）
 * 1. 寫錯的路徑（Z 後面接數字）不會卡住：明確的判斷＋最多 token 數那麼多輪
 * 2. 兩格之間的補間：照實際的補間判斷和 show 重疊的那一段（圓在兩格之間先離開畫布、才開始顯示，看不到）
 * 3. 漸層的色標用 none 時當作 transparent（瀏覽器會把 none 色標畫成黑色）
 */
import { describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { renderAnimatedFigure } from "./animate";
import { renderFigure, type FigureSpec } from "./dsl";
import { pathBox } from "./geometry";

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
  return { r, kept };
}

describe("1. 寫錯的路徑不會卡住", () => {
  it("Z 後面接數字、開頭是數字：算不出範圍（null），很快回來", () => {
    const start = Date.now();
    expect(pathBox("M 700 100 L 800 100 Z 5 5")).toBeNull();
    expect(pathBox("700 100 800 100")).toBeNull();
    expect(pathBox("M 0 0 Z Z Z 1")).toBeNull();
    expect(Date.now() - start).toBeLessThan(200);
    expect(pathBox("M 0 0 L 10 5 Z M 20 20 L 30 30")).toEqual({ x0: 0, y0: 0, x1: 30, y1: 30 });
  });
});

describe("2. 兩格之間的補間", () => {
  // 預設每秒 24 格；圓往右移（每秒 3 單位），1.542 秒那一格還露出一部分，1.57 秒左緣已經在 484 px（畫布 480 px）
  const moving = (show: number[]): FigureSpec => ({
    animation: { duration: 4 },
    view: VIEW,
    elements: [{ type: "circle", center: ["-1 + 3*t", 0] as unknown as [number, number], radius: 0.5, style: { fill: "red-4" }, show }],
  });

  it("圓在兩格之間先離開畫布、才開始顯示：看不到；在還露出時開始顯示：看得到", () => {
    expect(renderAnimatedFigure(moving([1.57])).drawn).toBe(false);
    expect(renderAnimatedFigure(moving([1.545])).drawn).toBe(true);
  });

  it("很快地穿過畫布（兩格都在畫布外，中間經過）：看得到", () => {
    // 每秒 4 格：0.25 秒在左邊外面、0.5 秒在右邊外面，0.375 秒經過中間
    const fast: FigureSpec = {
      animation: { duration: 2, fps: 4 },
      view: VIEW,
      elements: [{ type: "circle", center: ["-30 + 80*t", 0] as unknown as [number, number], radius: 0.3, style: { fill: "red-4" } }],
    };
    expect(renderAnimatedFigure(fast).drawn).toBe(true);
    // 經過的時間不在 show 裡：看不到
    expect(renderAnimatedFigure({ ...fast, elements: [{ ...fast.elements[0], show: [1] } as never] }).drawn).toBe(false);
  });

  it("透明度在兩格之間變化：照補間判斷（從看得到的那一格往 0 補間，和 show 重疊的那一段還看得到）", () => {
    const fading: FigureSpec = {
      animation: { duration: 2, fps: 4 },
      view: VIEW,
      elements: [{ type: "circle", center: [0, 0], radius: 1, style: { fill: "red-4", opacity: "max(0, 1 - 2*t)" as unknown as number }, show: [0.3] }],
    };
    // 0.25 秒是 0.5、0.5 秒是 0：0.3 秒開始顯示時還有 0.4 左右
    expect(renderAnimatedFigure(fading).drawn).toBe(true);
  });

  it("draw_figure 用 replace_path 重畫：先離開畫布才顯示的回報失敗、原圖不變；還露出時顯示的成功", async () => {
    const gone = await redraw(moving([1.57]));
    expect(gone.r.ok).toBe(false);
    expect(gone.kept).toBe(true);
    const ok = await redraw(moving([1.545]));
    expect(ok.r.ok).toBe(true);
  });
});

describe("3. 漸層的 none 色標", () => {
  const circle = (colors: string[]): FigureSpec => ({ view: VIEW, elements: [{ type: "circle", center: [0, 0], radius: 1, style: { color: "none", fill: { type: "linear", colors } } }] });

  it("none 當作 transparent：全部是 none／transparent 時不填色、看不到；不會輸出 stop-color=\"none\"", () => {
    const r = renderFigure(circle(["none", "transparent"]));
    expect(r.drawn).toBe(false);
    expect(r.svg).not.toContain("linearGradient");
    expect(r.svg).not.toContain('stop-color="none"');
    expect(r.warnings).toEqual([]);
    const mixed = renderFigure(circle(["none", "blue-5"]));
    expect(mixed.drawn).toBe(true);
    expect(mixed.svg).toContain('<stop offset="0%" stop-color="transparent"/>');
    expect(mixed.svg).not.toContain('stop-color="none"');
  });

  it("draw_figure 用 replace_path 重畫（只有 none 色標的漸層）：回報失敗、原圖不變", async () => {
    const { r, kept } = await redraw(circle(["none", "none"]));
    expect(r.ok).toBe(false);
    expect(kept).toBe(true);
  });
});
