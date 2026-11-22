/**
 * 混合圖形與 SVG 動畫：第 11 輪審查（docs/review/mixed-shapes.md §20）
 * 無框線的圖形整個在畫布外：看不到（第 10 輪把兩種範圍合成一個時，不畫的框線也加了線寬的一半）。
 * 看不看得到只加「看得到的筆畫」的一半，而且要和畫布真的重疊；所有圖形的範圍（判斷會不會經過畫布）照舊寧可大。
 * 文字照 text-anchor 往一邊長
 */
import { describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { renderAnimatedFigure } from "./animate";
import { renderFigure, type FigureSpec } from "./dsl";
import { paintInfo, svgPaints } from "./visible";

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

describe("svgPaints：筆畫看不到時不加線寬", () => {
  const rect = (x: number, stroke: string) => `<rect x="${x}" y="100" width="40" height="40" fill="#2563eb" stroke="${stroke}" stroke-width="12"/>`;

  it("整個在畫布右邊外面的矩形：無框線、透明框線看不到；框線看得到時，框線的一半伸進畫布才算", () => {
    expect(svgPaints(rect(482, "none"), VP)).toBe(false);
    expect(svgPaints(rect(482, "transparent"), VP)).toBe(false);
    expect(svgPaints(rect(482, "rgba(0,0,0,0)"), VP)).toBe(false);
    expect(svgPaints(rect(482, "#000"), VP)).toBe(true); // 框線寬 12，往左伸 6 進畫布
    expect(svgPaints(rect(487, "#000"), VP)).toBe(false); // 伸 6 只到 481
    // 剛好碰到邊（一個像素也沒有）不算；伸進一點點就算
    expect(svgPaints(rect(480, "none"), VP)).toBe(false);
    expect(svgPaints(rect(479.5, "none"), VP)).toBe(true);
    expect(svgPaints(`<rect x="-40" y="100" width="40" height="40" fill="#000"/>`, VP)).toBe(false);
  });

  it("所有圖形的範圍照舊寧可大（線寬的一半＋0.5，不管框線看不看得到）", () => {
    const info = paintInfo(rect(482, "none"), VP);
    expect(info.visible).toBe(false);
    expect(info.allBox).toEqual({ x0: 475.5, y0: 93.5, x1: 528.5, y1: 146.5 });
  });

  it("文字照 text-anchor 往一邊長", () => {
    expect(svgPaints(`<text x="490" y="100" font-size="14">A</text>`, VP)).toBe(false);
    // 「AB」約 19.6 寬：置中在 490 時從 480.2 開始（剛好在外面），置中在 485 時伸進畫布
    expect(svgPaints(`<text x="490" y="100" font-size="14" text-anchor="middle">AB</text>`, VP)).toBe(false);
    expect(svgPaints(`<text x="485" y="100" font-size="14" text-anchor="middle">AB</text>`, VP)).toBe(true);
    expect(svgPaints(`<g text-anchor="end"><text x="490" y="100" font-size="14">AB</text></g>`, VP)).toBe(true); // 繼承
    expect(svgPaints(`<text x="-5" y="100" font-size="14" text-anchor="end">很長的字</text>`, VP)).toBe(false);
    expect(svgPaints(`<text x="-5" y="100" font-size="14">很長的字</text>`, VP)).toBe(true);
  });
});

describe("檢查者的例子：整個在畫布右側、無框線的藍色矩形", () => {
  const VIEW = { xMin: -2, xMax: 2, yMin: -2, yMax: 2 };
  // 畫布右緣大約在 x = 3.16（480 px）；矩形從 x = 3.2（約 483 px）開始，線寬 12 的框線往左伸 6 到 477 px
  const offRight = (color: string): FigureSpec => ({ view: VIEW, elements: [{ type: "rect", from: [3.2, -0.5], to: [4, 0.5], style: { fill: "blue-5", color, width: 12 } }] });

  it("renderFigure：無框線、透明框線都看不到；有框線時框線伸進畫布，看得到", () => {
    expect(renderFigure(offRight("none")).drawn).toBe(false);
    expect(renderFigure(offRight("transparent")).drawn).toBe(false);
    expect(renderFigure(offRight("blue-7")).drawn).toBe(true);
  });

  it("draw_figure 用 replace_path 重畫（靜態圖、動畫）：回報失敗，白板與原圖不變", async () => {
    for (const spec of [offRight("none"), offRight("transparent"), { ...offRight("none"), animation: { duration: 2 } }]) {
      const original = "<svg><circle r='3'/></svg>";
      const host = memoryHost("前面\n![原圖](figures/fig-old.svg)\n後面", { "figures/fig-old.svg": original });
      const r = await executeTool("draw_figure", { spec, caption: "新圖", replace_path: "figures/fig-old.svg" }, host, { mode: "teach", boardEdits: 0 });
      expect(r.ok).toBe(false);
      expect(host.board).toBe("前面\n![原圖](figures/fig-old.svg)\n後面");
      expect(host.figures.get("figures/fig-old.svg")).toBe(original);
      expect(host.figures.size).toBe(1);
    }
    expect(renderAnimatedFigure({ ...offRight("none"), animation: { duration: 2 } }).drawn).toBe(false);
  });
});
