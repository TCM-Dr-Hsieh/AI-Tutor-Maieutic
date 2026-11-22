// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 4 輪審查（docs/review/mixed-shapes.md §13）
 * 1. 重畫失敗（什麼都沒畫出來）時回報失敗、不把白板上的原圖換成空白：依實際畫出的內容判斷，空的透明度群組不留
 * 2. 曲線鼓出去、超出節點範圍的地方也點得到（外框包含畫出來的曲線）
 */
import { describe, expect, it } from "vitest";
import { Canvas, Point } from "fabric";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { renderFigure, type FigureSpec } from "./dsl";
import { renderAnimatedFigure } from "./animate";
import { segMidpoint, pieces, samplePiece } from "./curves";
import { toggleSegment, WbPoly } from "./shapes";
import { editPointAt } from "./polyEdit";

function memoryHost(board: string, figures: Record<string, string> = {}): WhiteboardHost & { board: string; figures: Map<string, string> } {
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

describe("1. 什麼都沒畫出來：回報失敗、不換掉原圖", () => {
  // 找不到圓心的圓＋整個元素的透明度（檢查者的例子）
  const broken: FigureSpec = { elements: [{ type: "circle", center: "不存在", radius: 1, style: { opacity: 0.5 } }] };

  it("renderFigure：沒有畫出東西時 drawn 是 false，也不留空的透明度群組", () => {
    const r = renderFigure(broken);
    expect(r.drawn).toBe(false);
    expect(r.svg).not.toContain("<g opacity=");
    expect(renderFigure({ elements: [{ type: "circle", center: [0, 0], radius: 1, style: { opacity: 0.5 } }] }).drawn).toBe(true);
    // 只有坐標軸也算有畫
    expect(renderFigure({ axes: { x: true, y: true }, view: { xMin: -1, xMax: 1, yMin: -1, yMax: 1 }, elements: [] }).drawn).toBe(true);
    // 只有標籤（文字）也算
    expect(renderFigure({ elements: [{ type: "text", at: [0, 0], text: "說明" }] }).drawn).toBe(true);
  });

  it("動畫：每一格都沒畫出東西時 drawn 是 false；有一格畫出來就是 true", () => {
    expect(renderAnimatedFigure({ ...broken, animation: { duration: 1 } }).drawn).toBe(false);
    const later: FigureSpec = { animation: { duration: 2 }, view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 }, elements: [{ type: "circle", center: [0, 0], radius: "t-1" as unknown as number, style: { opacity: 0.5 } }] };
    expect(renderAnimatedFigure(later).drawn).toBe(true);
  });

  for (const animated of [false, true]) {
    it(`draw_figure 用 replace_path 重畫失敗：回報失敗，白板上的引用、原圖都不變（${animated ? "動畫" : "靜態圖"}）`, async () => {
      const original = "<svg><circle r='3'/></svg>";
      const host = memoryHost("前面\n![原圖](figures/fig-old.svg)\n後面", { "figures/fig-old.svg": original });
      const spec = animated ? { ...broken, animation: { duration: 1 } } : broken;
      const r = await executeTool("draw_figure", { spec, caption: "新圖", replace_path: "figures/fig-old.svg" }, host, { mode: "teach", boardEdits: 0 });
      expect(r.ok).toBe(false);
      expect(r.content).toContain("沒有畫出任何東西");
      expect(host.board).toBe("前面\n![原圖](figures/fig-old.svg)\n後面");
      expect([...host.figures.keys()]).toEqual(["figures/fig-old.svg"]);
      expect(host.figures.get("figures/fig-old.svg")).toBe(original);
    });
  }
});

describe("2. 曲線鼓出去的地方也點得到", () => {
  const SQ200 = [
    { x: 0, y: 0 },
    { x: 200, y: 0 },
    { x: 200, y: 200 },
    { x: 0, y: 200 },
  ];

  it("外框包含畫出來的曲線；點直線時外框照舊是節點的範圍", () => {
    const straight = new WbPoly(SQ200, { closed: true });
    expect(straight.width).toBe(200);
    expect(straight.height).toBe(200);
    const o = new WbPoly(SQ200, { closed: true });
    toggleSegment(o, 0); // 上邊改成曲線、往上鼓
    const top = Math.min(...pieces(o.pathModel()).flatMap((pc) => samplePiece(pc, 32)).map((q) => q.y));
    expect(top).toBeLessThan(-15);
    expect(o.height).toBeCloseTo(200 - top, 0);
    expect(o.pathOffset.y).toBeCloseTo((top + 200) / 2, 0);
    // 建立時就給曲線的段：一開始的外框就包含曲線
    const born = new WbPoly(SQ200, { closed: true, segs: ["curve"] });
    expect(born.height).toBeCloseTo(o.height, 5);
  });

  it("改成曲線、外框變大時，節點留在原來的位置（圖形不會跳）", () => {
    const o = new WbPoly(SQ200, { closed: true, left: 300, top: 200 });
    const before = o.points.map((_, i) => new Point(o.points[i].x - o.pathOffset.x, o.points[i].y - o.pathOffset.y).transform(o.calcTransformMatrix()));
    toggleSegment(o, 0);
    o.points.forEach((p, i) => {
      const now = new Point(p.x - o.pathOffset.x, p.y - o.pathOffset.y).transform(o.calcTransformMatrix());
      expect(now.x).toBeCloseTo(before[i].x, 6);
      expect(now.y).toBeCloseTo(before[i].y, 6);
    });
  });

  it("在畫布上：曲線鼓出去、超出節點範圍的地方點得到（containsPoint），按兩下加得了點", () => {
    const canvas = new Canvas(document.createElement("canvas"), { width: 600, height: 500 });
    const o = new WbPoly(SQ200, { closed: true, left: 300, top: 260 });
    canvas.add(o);
    toggleSegment(o, 0);
    // 小方塊旁邊、曲線上的一點（超出節點範圍：比上邊的節點還高）
    const pc = pieces(o.pathModel())[0];
    const q = samplePiece(pc, 20)[7];
    const scene = new Point(q.x - o.pathOffset.x, q.y - o.pathOffset.y).transform(o.calcTransformMatrix());
    const topNode = new Point(o.points[0].x - o.pathOffset.x, o.points[0].y - o.pathOffset.y).transform(o.calcTransformMatrix());
    expect(scene.y).toBeLessThan(topNode.y - 10);
    expect(o.containsPoint(scene)).toBe(true);
    // 不在小方塊上
    const mid = segMidpoint(o.pathModel(), 0)!;
    expect(Math.hypot(mid.x - q.x, mid.y - q.y)).toBeGreaterThan(20);
    expect(editPointAt(o, scene)).toBe(true);
    expect(o.points).toHaveLength(5);
  });
});
