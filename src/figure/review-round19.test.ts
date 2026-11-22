/**
 * 混合圖形與 SVG 動畫：第 19 輪審查（docs/review/mixed-shapes.md §28）
 * 動畫：show 結束的那一刻已經隱藏，重複播放時一輪的終點就是下一輪的開頭：
 * - 取樣的格子剛好在那一刻時不算看得到（原本 <=）
 * - 照補間取樣時，最後一點取在那一刻之前一點點（原本取在那一刻）
 * 播完停住時最後一格照舊另外判斷（會一直留在畫面上）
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
 * 假的畫圖工具：線的起點 x（像素）到 threshold 才有像素——一下子切換，像那一格才切成靠右對齊的標籤。
 * 線每秒往右 40 px、一秒 4 格：0 秒在 400、0.5 秒在 420、2 秒在 480
 */
function switchesAt(threshold: number) {
  setDrawTools({
    ink: () => null,
    paintsInside: (shape) => (shape.kind === "path" ? Number(/^M\s*([-\d.]+)/.exec(shape.d)?.[1]) >= threshold - 1e-9 : false),
  });
}

const moving = (opt: { show?: [number, number]; loop?: boolean } = {}): FigureSpec => ({
  view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 },
  animation: { duration: 2, fps: 4, ...(opt.loop === false ? { loop: false } : {}) },
  elements: [
    {
      type: "segment",
      from: [`${X(400)} + ${40 / 76}*t` as unknown as number, 0],
      to: [`${X(450)} + ${40 / 76}*t` as unknown as number, 0],
      style: { dashed: true },
      ...(opt.show ? { show: opt.show } : {}),
    },
  ],
});

afterEach(() => setDrawTools(undefined));

describe("show 結束的那一刻", () => {
  it("檢查者的例子：0.5 秒才變得看得到、show 是 [0, 0.5]：整輪都看不到；重畫回報失敗、原圖不變", async () => {
    switchesAt(420);
    expect(renderAnimatedFigure(moving({ show: [0, 0.5] })).drawn).toBe(false);
    expect(await redraw(moving({ show: [0, 0.5] }))).toEqual({ ok: false, kept: true });
  });

  it("照補間取樣也不取在結束的那一刻（show 是 [0.3, 0.5]、那一格不在 show 裡）", () => {
    switchesAt(420);
    expect(renderAnimatedFigure(moving({ show: [0.3, 0.5] })).drawn).toBe(false);
  });

  it("show 多一點點、或沒有 show：那一格在畫面上，看得到", async () => {
    switchesAt(420);
    expect(renderAnimatedFigure(moving({ show: [0, 0.6] })).drawn).toBe(true);
    expect(renderAnimatedFigure(moving()).drawn).toBe(true);
    expect((await redraw(moving({ show: [0, 0.6] }))).ok).toBe(true);
    // show 從那一刻開始：看得到
    expect(renderAnimatedFigure(moving({ show: [0.5, 0.6] })).drawn).toBe(true);
  });
});

describe("一輪的終點", () => {
  it("檢查者的例子：第 2 秒（一輪的終點）才變得看得到、重複播放：那一刻回到開頭，整輪都看不到；重畫回報失敗", async () => {
    switchesAt(480);
    expect(renderAnimatedFigure(moving()).drawn).toBe(false);
    expect(await redraw(moving())).toEqual({ ok: false, kept: true });
  });

  it("播完停住（loop: false）：最後一格一直留在畫面上，看得到；show 在那之前結束時看不到", async () => {
    switchesAt(480);
    expect(renderAnimatedFigure(moving({ loop: false })).drawn).toBe(true);
    expect((await redraw(moving({ loop: false }))).ok).toBe(true);
    expect(renderAnimatedFigure(moving({ loop: false, show: [0, 1.5] })).drawn).toBe(false);
  });

  it("終點前一格就看得到：照常看得到", () => {
    switchesAt(470); // 1.75 秒
    expect(renderAnimatedFigure(moving()).drawn).toBe(true);
  });
});
