/**
 * 混合圖形與 SVG 動畫：第 20 輪審查（docs/review/mixed-shapes.md §29）
 * 1. 坐標軸照輸出的樣子判斷看不看得到（原本有輸出就算）
 * 2. 動畫的時間表：輸出的 SVG 和判斷看不看得到用同一份（keyTimes 一律 6 位小數、格數取 1,000,000 的因數、一輪的秒數取 3 位小數）；
 *    show 改用 display 剛好在那一刻切換（原本用透明度在出現前一點點淡入）
 * 3. 判斷看不看得到時乘上輸出的透明度（flash 降低的透明度原本沒算）
 */
import { describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { animationSettings, renderAnimatedFigure } from "./animate";
import { renderFigure, type FigureSpec } from "./dsl";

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

describe("1. 坐標軸照輸出的樣子判斷看不看得到", () => {
  // 檢查者的例子：視圖裁到 x 3～7、y 4～8，長度 4 的 3D 坐標軸在原點附近（畫布外），圓在 (10, 10)（也在畫布外）
  const cropped: FigureSpec = { view: { xMin: 3, xMax: 7, yMin: 4, yMax: 8 }, axes3d: { length: 4 }, elements: [{ type: "circle", center: [10, 10], radius: 1 }] };

  it("檢查者的例子：三條軸和標籤都在畫布外 → 看不到；靜態圖、動畫重畫都回報失敗、原圖不變", async () => {
    const r = renderFigure(cropped);
    expect(r.svg).toContain("<line"); // 坐標軸有輸出
    expect(r.axesDrawn).toBe(false);
    expect(r.drawn).toBe(false);
    expect(renderAnimatedFigure({ ...cropped, animation: { duration: 2 } }).drawn).toBe(false);
    expect(await redraw(cropped)).toEqual({ ok: false, kept: true });
    expect(await redraw({ ...cropped, animation: { duration: 2 } })).toEqual({ ok: false, kept: true });
  });

  it("坐標軸在畫布裡：看得到（3D、2D）；只有軸的標籤露出來也算", () => {
    expect(renderFigure({ view: { xMin: -1, xMax: 5, yMin: -1, yMax: 5 }, axes3d: { length: 4 }, elements: [] }).axesDrawn).toBe(true);
    expect(renderFigure({ view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 }, axes: { x: true, y: true }, elements: [] }).axesDrawn).toBe(true);
    // 480×480、視圖 12×12（每單位約 35.3 px）：z 軸的末端在原點上方 141 px，標籤「z」的基線再上去 10 px。
    // 視圖下緣在 y = 5.1 時，軸的末端在畫布下面（約 491 px），只露出標籤；在 5.6 時標籤也在下面
    const cropped3d = (yMin: number) => renderFigure({ view: { xMin: -6, xMax: 6, yMin, yMax: yMin + 12 }, width: 480, height: 480, axes3d: { length: 4 }, elements: [] });
    const labelOnly = cropped3d(5.1);
    expect(Number(/<line x1="240" y1="[\d.]+" x2="240" y2="([\d.]+)"/.exec(labelOnly.svg)![1])).toBeGreaterThan(481);
    expect(labelOnly.axesDrawn).toBe(true);
    expect(cropped3d(5.6).axesDrawn).toBe(false);
  });
});

describe("2. 動畫的時間表：輸出和判斷用同一份", () => {
  it("一輪的格數取 1,000,000 的因數（k / N 剛好是 6 位小數）；一輪的秒數取到小數第 3 位", () => {
    const frames = (duration: number, fps?: number) => renderAnimatedFigure({ view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 }, animation: { duration, ...(fps ? { fps } : {}) }, elements: [{ type: "point", at: ["t", 0] as unknown as [number, number] }] }).frames;
    expect(frames(4)).toBe(100); // 96 → 100
    expect(frames(29, 8)).toBe(200); // 232 → 200（上限）
    expect(frames(2, 4)).toBe(8);
    expect(frames(3)).toBe(80); // 72 → 80
    for (const n of [frames(1), frames(5), frames(12)]) expect(1e6 % n).toBe(0);
    expect(animationSettings({ animation: { duration: 2.0004 } } as FigureSpec, []).duration).toBe(2);
    expect(animationSettings({ animation: { duration: 2.5006 } } as FigureSpec, []).duration).toBe(2.501);
  });

  it("輸出的 keyTimes 都是 6 位小數、剛好是第 k 格的時間（k / N）", () => {
    // 前 1/3 不動（連續相同的值只留頭尾：要寫 keyTimes）、之後才動；show、逐格播放的元素也一起看
    const r = renderAnimatedFigure({
      view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 },
      animation: { duration: 29, fps: 8 },
      elements: [
        { type: "point", at: ["max(0, t - 10) / 10", 0] as unknown as [number, number] },
        { type: "circle", center: [0, 0], radius: "t >= 0.75 ? 1 : 0" as unknown as number, style: { fill: "red-4" } },
        { type: "text", at: [0, 1], text: "標籤", show: [0, 0.751] },
      ],
    });
    const N = r.frames;
    const keyTimes = [...r.svg.matchAll(/keyTimes="([^"]*)"/g)].flatMap((m) => m[1].split(";").map(Number));
    expect(keyTimes.length).toBeGreaterThan(4);
    for (const k of keyTimes) expect(String(k).replace(/^0\./, "").length).toBeLessThanOrEqual(6);
    // 格子切換的 keyTimes（不是 show 的）剛好是 k / N
    const frameKeys = [...r.svg.matchAll(/<animate attributeName="(cx|visibility)"[^>]*keyTimes="([^"]*)"/g)].flatMap((m) => m[2].split(";").map(Number));
    expect(frameKeys.length).toBeGreaterThan(2);
    for (const k of frameKeys) expect(Math.abs(k * N - Math.round(k * N))).toBeLessThan(1e-9);
  });

  it("160 格（k / 160 要 5、6 位小數）：keyTimes 剛好是第 k 格；指定的格數不是 1,000,000 的因數時，線性補間也寫出 keyTimes", () => {
    const moving = (opt?: { frames?: number; budgetMs?: number }) =>
      renderAnimatedFigure(
        {
          view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 },
          animation: { duration: 6.67 },
          elements: [
            { type: "point", at: ["max(0, t - 3) / 4", 0] as unknown as [number, number] },
            { type: "circle", center: [0, 0], radius: "t >= 1.04 ? 1 : 0" as unknown as number, style: { fill: "red-4" } },
          ],
        },
        opt,
      );
    const r = moving({ budgetMs: Infinity }); // 格數照預設的算（不照實際花的時間減格：第 23 輪審查）
    expect(r.frames).toBe(160);
    const keys = [...r.svg.matchAll(/<animate attributeName="(cx|visibility)"[^>]*keyTimes="([^"]*)"/g)].flatMap((m) => m[2].split(";").map(Number));
    expect(keys.some((k) => Math.round(k * 1e4) !== k * 1e4)).toBe(true); // 4 位小數不夠
    for (const k of keys) expect(Math.abs(k * 160 - Math.round(k * 160))).toBeLessThan(1e-9);
    // 每一格都會動的點（每一格都保留）
    const every = (opt?: { frames: number }) => renderAnimatedFigure({ view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 }, animation: { duration: 6.67 }, elements: [{ type: "point", at: ["t / 4", 0] as unknown as [number, number] }] }, opt);
    // 160 格：平均間隔剛好是第 k 格，不用寫 keyTimes
    expect(every().svg).toMatch(/<animate attributeName="cx" values="[^"]*" dur=/);
    // 指定 7 格：k / 7 不是 6 位小數，平均間隔和第 k 格的時間會差一點點，所以一定寫 keyTimes
    const seven = every({ frames: 7 });
    expect(seven.frames).toBe(7);
    expect(seven.svg).toMatch(/<animate attributeName="cx" values="[^"]*" keyTimes="0;0\.142857;0\.285714;/);
    expect(moving({ frames: 7 }).frames).toBe(7);
  });

  it("檢查者的例子：29 秒、8 fps，圓在 0.75 秒才有半徑，show 是 [0, 0.751]：顯示的時候圓還沒出現 → 看不到；show 長一點看得到", async () => {
    const spec = (show: [number, number]): FigureSpec => ({
      view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 },
      animation: { duration: 29, fps: 8 },
      elements: [{ type: "circle", center: [0, 0], radius: "t >= 0.75 ? 1 : 0" as unknown as number, style: { fill: "red-4" }, show }],
    });
    expect(renderAnimatedFigure(spec([0, 0.751])).drawn).toBe(false);
    expect(await redraw(spec([0, 0.751]))).toEqual({ ok: false, kept: true });
    expect(renderAnimatedFigure(spec([0, 1])).drawn).toBe(true); // 第 6 格在 0.87 秒
  });

  it("show 用 display 剛好在那一刻切換（出現前不會淡淡看得到）；display 會連裡面逐格播放的部分一起藏起來", () => {
    const r = renderAnimatedFigure({
      view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 },
      animation: { duration: 4 },
      elements: [{ type: "circle", center: [0, 0], radius: "t >= 1 ? 1 : 0" as unknown as number, style: { fill: "red-4" }, show: [2, 3] }],
    });
    expect(r.flipbook).toEqual([0]);
    expect(r.svg).toMatch(/<g data-el="0" display="none"><animate attributeName="display" values="none;inline;none" keyTimes="0;0.5;0.75" calcMode="discrete"/);
    expect(r.svg).not.toMatch(/<g data-el="0"[^>]*>(<animate[^>]*\/>)*<animate attributeName="opacity"/);
    expect(r.drawn).toBe(true);
  });
});

describe("3. 乘上輸出的透明度（flash）", () => {
  // 檢查者的例子：填色 #00000002 的圓，flash 在第 1 秒，show 剛好是閃爍最淡的那段（1.185～1.215 秒，透明度約 0.15）
  const faint = (opt: { flash?: number[]; show?: [number, number] }): FigureSpec => ({
    view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 },
    animation: { duration: 4 },
    elements: [{ type: "circle", center: [0, 0], radius: 1, style: { fill: "#00000002", color: "none" }, ...opt }],
  });

  it("檢查者的例子：顯示的那段剛好閃爍最淡 → 看不到；重畫回報失敗、原圖不變；沒有 flash 時看得到", async () => {
    expect(renderAnimatedFigure(faint({ flash: [1], show: [1.185, 1.215] })).drawn).toBe(false);
    expect(await redraw(faint({ flash: [1], show: [1.185, 1.215] }))).toEqual({ ok: false, kept: true });
    expect(renderAnimatedFigure(faint({ show: [1.185, 1.215] })).drawn).toBe(true);
    // 顯示的那段包含閃爍變亮的時候：看得到
    expect(renderAnimatedFigure(faint({ flash: [1], show: [1.185, 1.45] })).drawn).toBe(true);
  });

  it("逐格播放的部分也乘上透明度：那一段透明度最高的時候判斷", () => {
    const flip = (show: [number, number]): FigureSpec => ({
      view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 },
      animation: { duration: 4 },
      elements: [{ type: "circle", center: [0, 0], radius: "t >= 1 ? 1 : 0" as unknown as number, style: { fill: "#00000002", color: "none" }, flash: [1], show }],
    });
    expect(renderAnimatedFigure(flip([1.185, 1.215])).flipbook).toEqual([0]);
    expect(renderAnimatedFigure(flip([1.185, 1.215])).drawn).toBe(false);
    expect(renderAnimatedFigure(flip([1.185, 1.45])).drawn).toBe(true);
  });

  it("播完停住的最後一格也乘上最後的透明度", () => {
    const end = (flash: number[]): FigureSpec => ({
      view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 },
      animation: { duration: 4, loop: false },
      elements: [{ type: "circle", center: [0, 0], radius: "t >= 4 ? 1 : 0" as unknown as number, style: { fill: "#00000002", color: "none" }, flash }],
    });
    expect(renderAnimatedFigure(end([])).drawn).toBe(true);
    expect(renderAnimatedFigure(end([3.8])).drawn).toBe(false); // 第 4 秒在閃爍最淡的時候（3.8 + 0.2）
  });
});
