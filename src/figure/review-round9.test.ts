/**
 * 混合圖形與 SVG 動畫：第 9 輪審查（docs/review/mixed-shapes.md §18）
 * 淡入的函數動畫判斷「看不看得到」太慢（6 秒動畫約 1.2 秒、10 秒約 3.5 秒，卡住白板）：
 * - 補間規則（哪些屬性線性補間、數字先拆好）在合併各格時算一次，之後重用（planChunk）
 * - 兩格都看不到、中間也不可能變得看得到的段落不取樣（沒有屬性會變；只有位置大小會變而且兩格都沒畫東西、或都在畫布同一邊外面）
 */
import { describe, expect, it } from "vitest";
import { chunkAt, planChunk, renderAnimatedFigure } from "./animate";
import type { FigureSpec } from "./dsl";

const view = { xMin: -4, xMax: 4, yMin: -2, yMax: 2 };
const timed = (s: FigureSpec) => {
  const t0 = performance.now();
  const r = renderAnimatedFigure(s, { budgetMs: Infinity }); // 格數照預設的算（不照實際花的時間減格：第 23 輪審查）
  return { ms: performance.now() - t0, r };
};

describe("淡入的函數動畫不會卡住", () => {
  it("最後 1 秒淡入的行進正弦波（6 秒、10 秒）：很快判斷完，算看得到", () => {
    for (const D of [6, 10]) {
      const { ms, r } = timed({ animation: { duration: D }, view, elements: [{ type: "function", expr: "sin(x - 2*t)", style: { opacity: `max(0, t - ${D - 1})` as unknown as number } }] });
      expect(r.drawn).toBe(true);
      expect(r.frames).toBe(D === 6 ? 160 : 200); // 6 × 24 = 144、10 × 24 = 240：第 20 輪起取 1,000,000 的因數
      // 修改前 6 秒約 1.3 秒、10 秒約 3.5 秒；現在和沒有淡入的差不多（幾十毫秒），留很大的餘裕
      expect(ms).toBeLessThan(1500);
    }
  });

  it("每一段都得取樣的最壞情況（一直看不到、透明度一直在變）也很快", () => {
    const { ms, r } = timed({ animation: { duration: 10 }, view, elements: [{ type: "function", expr: "sin(x - 2*t)", style: { color: "none", opacity: "0.5 + 0.5*sin(t)" as unknown as number } }] });
    expect(r.drawn).toBe(false);
    expect(ms).toBeLessThan(1500);
  });
});

describe("不取樣的段落不會漏掉看得到的時候", () => {
  it("兩格看不到的原因不同（一格完全透明、一格線寬 0），中間其實看得到：照樣取樣，算看得到", () => {
    // 每秒 4 格：0.25 秒透明度 0、線寬 2；0.5 秒透明度 1、線寬 0；0.375 秒透明度 0.5、線寬 1
    const spec: FigureSpec = {
      animation: { duration: 2, fps: 4 },
      view,
      elements: [{ type: "function", expr: "sin(x)", style: { opacity: "min(1, max(0, 4*(t - 0.25)))" as unknown as number, width: "max(0, 2 - 8*(t - 0.25))" as unknown as number } }],
    };
    expect(renderAnimatedFigure(spec).drawn).toBe(true);
  });

  it("一直透明的行進波：看不到（只有位置會變、兩格都沒畫東西，不必取樣）", () => {
    const { ms, r } = timed({ animation: { duration: 10 }, view, elements: [{ type: "function", expr: "sin(x - 2*t)", style: { opacity: 0 } }] });
    expect(r.drawn).toBe(false);
    expect(ms).toBeLessThan(1500);
  });

  it("一直在畫布上方外面移動：看不到；從左邊外面很快穿到右邊外面：看得到", () => {
    expect(renderAnimatedFigure({ animation: { duration: 4 }, view, elements: [{ type: "circle", center: ["t - 2", 9] as unknown as [number, number], radius: 0.5, style: { fill: "red-4" } }] }).drawn).toBe(false);
    expect(
      renderAnimatedFigure({ animation: { duration: 2, fps: 4 }, view, elements: [{ type: "circle", center: ["-30 + 80*t", 0] as unknown as [number, number], radius: 0.3, style: { fill: "red-4" } }] }).drawn,
    ).toBe(true);
  });
});

describe("補間規則（planChunk、chunkAt）", () => {
  // 手動組三格：<g opacity> 線性、fill 逐格切換、cx 線性、r 固定
  const tok = (o: string, fill: string, cx: string) => [
    { kind: "open", raw: "", name: "g", attrs: [["opacity", o]] },
    { kind: "self", raw: "", name: "circle", attrs: [["cx", cx], ["r", "5"], ["fill", fill]] },
    { kind: "close", raw: "</g>", name: "g", attrs: [] },
  ];
  const frames = [tok("0", "#000", "10"), tok("0.5", "#000", "30"), tok("1", "red", "50")].map((f) => f.map((t) => ({ ...t, raw: t.raw || "x" })));
  const plan = planChunk(frames as never);

  it("固定、線性（數字先拆好）、逐格切換；會變的屬性", () => {
    const circle = plan.toks[1] as { attrs: Array<{ name: string; kind: string }> };
    expect(circle.attrs.map((a) => `${a.name}:${a.kind}`)).toEqual(["cx:linear", "r:fixed", "fill:discrete"]);
    expect(plan.varying).toEqual([
      { tok: 0, attr: 0 },
      { tok: 1, attr: 0 },
      { tok: 1, attr: 2 },
    ]);
  });

  it("兩格之間按比例算線性的屬性，逐格切換的用前一格的值", () => {
    const times = [0, 1, 2];
    expect(chunkAt(plan, times, 0, 0.5)).toBe('<g opacity="0.25"><circle cx="20" r="5" fill="#000"/></g>');
    expect(chunkAt(plan, times, 1, 1.5)).toBe('<g opacity="0.75"><circle cx="40" r="5" fill="#000"/></g>');
    expect(chunkAt(plan, times, 1, 2)).toBe('<g opacity="1"><circle cx="50" r="5" fill="#000"/></g>');
  });
});
