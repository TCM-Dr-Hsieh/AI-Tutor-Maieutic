/**
 * 混合圖形與 SVG 動畫：第 17 輪審查（docs/review/mixed-shapes.md §26）
 * 1. 整個在畫布裡的圖形也不一定有像素（漸層透明的部分蓋住整個圖形、虛線的空隙比線長、很細很小很淡、面積是 0）：
 *    App 裡只有「一定畫得出像素」的才不用實際畫（surelyVisible），其他一律實際畫一次
 * 2. 漸層的定義每個只解析一次（原本每個元素都重新解析整張圖的定義）
 */
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { renderAnimatedFigure } from "./animate";
import { renderFigure, type FigureSpec } from "./dsl";
import { longestLine, minScale } from "./geometry";
import { parseGradients } from "./gradient";
import { setDrawTools, type DrawPaint, type DrawShape } from "./measure";
import { svgPaints } from "./visible";

const VP = { width: 480, height: 360 };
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

async function redraw(spec: FigureSpec): Promise<{ ok: boolean; kept: boolean }> {
  const original = "<svg><circle r='3'/></svg>";
  const host = memoryHost("前面\n![原圖](figures/fig-old.svg)\n後面", { "figures/fig-old.svg": original });
  const r = await executeTool("draw_figure", { spec, caption: "新圖", replace_path: "figures/fig-old.svg" }, host, { mode: "teach", boardEdits: 0 });
  return { ok: r.ok, kept: host.board === "前面\n![原圖](figures/fig-old.svg)\n後面" && host.figures.get("figures/fig-old.svg") === original && host.figures.size === 1 };
}

/** 假的畫圖工具：記下實際畫一次的呼叫，回答 answer */
function recorder(answer: boolean | ((shape: DrawShape, paint: DrawPaint) => boolean)) {
  const calls: Array<{ shape: DrawShape; paint: DrawPaint }> = [];
  setDrawTools({ ink: () => null, paintsInside: (shape, paint) => (calls.push({ shape, paint }), typeof answer === "boolean" ? answer : answer(shape, paint)) });
  return calls;
}

afterEach(() => setDrawTools(undefined));

describe("1. 整個在畫布裡的圖形也實際畫一次（除非一定畫得出像素）", () => {
  // 檢查者的例子：無框線的圓，放射漸層四個透明色標加一個藍色：藍色在圓外才開始
  const radial: FigureSpec = {
    view: VIEW,
    elements: [{ type: "circle", center: [0, 0], radius: 1, style: { fill: { type: "radial", colors: ["transparent", "transparent", "transparent", "transparent", "blue-5"] }, color: "none" } }],
  };

  it("檢查者的例子：整個在畫布裡、App 裡畫不出像素 → 靜態圖、動畫重畫都回報失敗、原圖不變", async () => {
    const calls = recorder(false);
    expect(renderFigure(radial).drawn).toBe(false);
    expect(calls.length).toBe(1);
    expect(calls[0].paint.fill!.gradient!.g.kind).toBe("radial");
    expect(renderAnimatedFigure({ ...radial, animation: { duration: 2 } }).drawn).toBe(false);
    expect(await redraw(radial)).toEqual({ ok: false, kept: true });
    expect(await redraw({ ...radial, animation: { duration: 2 } })).toEqual({ ok: false, kept: true });
  });

  it("同一類的其他情況（虛線的空隙比線長、很細的線、點都在一直線上的多邊形、很小又很淡的圓）：都實際畫一次", () => {
    const calls = recorder(false);
    for (const frag of [
      `<line x1="100" y1="100" x2="200" y2="100" stroke="#000" stroke-width="3" stroke-dasharray="0.1 1000" stroke-dashoffset="0.5"/>`,
      `<line x1="100" y1="100.5" x2="200" y2="100.5" stroke="#000" stroke-width="0.001"/>`,
      `<polygon points="100,100 150,150 200,200" fill="#000"/>`,
      `<circle cx="100.5" cy="100.5" r="0.05" fill="#000" fill-opacity="0.01"/>`,
    ])
      expect(svgPaints(frag, VP)).toBe(false);
    expect(calls.length).toBe(4);
  });

  it("沒有瀏覽器時（Node）照舊：和畫布有重疊就算看得到", () => {
    expect(renderFigure(radial).drawn).toBe(true);
    expect(svgPaints(`<polygon points="100,100 150,150 200,200" fill="#000"/>`, VP)).toBe(true);
  });
});

describe("2. 一定畫得出像素的情況不用實際畫（surelyVisible）", () => {
  /** 回傳「有沒有實際畫」：假的畫圖工具一律回答沒有像素，所以沒畫就算看得到、畫了就算看不到 */
  const drawsFor = (frag: string, ctx?: Parameters<typeof svgPaints>[2]) => {
    const calls = recorder(false);
    const visible = svgPaints(frag, VP, ctx);
    expect(visible).toBe(calls.length === 0);
    return calls.length > 0;
  };

  it("填色：圓、橢圓的半徑至少 0.5 px、矩形的短邊至少 1 px、透明度至少 5%", () => {
    expect(drawsFor(`<circle cx="100" cy="100" r="0.5" fill="#000" fill-opacity="0.05"/>`)).toBe(false);
    expect(drawsFor(`<circle cx="100" cy="100" r="0.49" fill="#000"/>`)).toBe(true);
    expect(drawsFor(`<circle cx="100" cy="100" r="5" fill="#000" fill-opacity="0.049"/>`)).toBe(true);
    expect(drawsFor(`<ellipse cx="100" cy="100" rx="9" ry="0.5" fill="#000"/>`)).toBe(false);
    expect(drawsFor(`<ellipse cx="100" cy="100" rx="9" ry="0.49" fill="#000"/>`)).toBe(true);
    expect(drawsFor(`<rect x="100" y="100" width="1" height="30" fill="#000"/>`)).toBe(false);
    expect(drawsFor(`<rect x="100" y="100" width="30" height="0.99" fill="#000"/>`)).toBe(true);
    // 多邊形、路徑的填色不一定有面積：一律畫
    expect(drawsFor(`<polygon points="100,100 150,100 150,150" fill="#000"/>`)).toBe(true);
    expect(drawsFor(`<path d="M100 100H150V150Z" fill="#000"/>`)).toBe(true);
  });

  it("筆畫：沒有虛線、線寬至少 1 px、有一段至少 1 px 長的直線、透明度至少 5%", () => {
    const line = (attrs: string, x2 = 101) => `<line x1="100" y1="100" x2="${x2}" y2="100" stroke="#000" ${attrs}/>`;
    expect(drawsFor(line(`stroke-width="1" stroke-opacity="0.05"`))).toBe(false);
    expect(drawsFor(line(`stroke-width="0.99"`))).toBe(true);
    expect(drawsFor(line(`stroke-width="1"`, 100.99))).toBe(true);
    expect(drawsFor(line(`stroke-width="1" stroke-opacity="0.049"`))).toBe(true);
    expect(drawsFor(line(`stroke-width="2" stroke-dasharray="4 2"`, 150))).toBe(true);
    // 折線、多邊形：最長的一段（多邊形含回到起點的那段）
    expect(drawsFor(`<polyline points="100,100 100.5,100 100.5,100.5" fill="none" stroke="#000"/>`)).toBe(true);
    expect(drawsFor(`<polyline points="100,100 100.5,100 100.5,101.2" fill="none" stroke="#000"/>`)).toBe(false);
    expect(drawsFor(`<polygon points="100,100 100.6,100 100.6,100.6" fill="none" stroke="#000"/>`)).toBe(true); // 回到起點的那段 0.85
    expect(drawsFor(`<polygon points="100,100 100.8,100 100.8,100.8" fill="none" stroke="#000"/>`)).toBe(false); // 回到起點的那段 1.13
    // 路徑：直線（L、H、V、Z）才算，曲線不算
    expect(drawsFor(`<path d="M100 100 q 5 5 10 0" fill="none" stroke="#000"/>`)).toBe(true);
    expect(drawsFor(`<path d="M100 100 h 0.5 v 0.5 z" fill="none" stroke="#000"/>`)).toBe(true);
    expect(drawsFor(`<path d="M100 100 h 0.8 v 0.8 z" fill="none" stroke="#000"/>`)).toBe(false);
    // 文字一律畫
    expect(drawsFor(`<text x="100" y="100" font-size="30">Hello</text>`)).toBe(true);
  });

  it("座標換算：照最少縮成幾倍換成畫布像素；上層的透明度相乘", () => {
    expect(drawsFor(`<g transform="scale(0.5)"><circle cx="200" cy="200" r="1" fill="#000"/></g>`)).toBe(false);
    expect(drawsFor(`<g transform="scale(0.5)"><circle cx="200" cy="200" r="0.98" fill="#000"/></g>`)).toBe(true);
    expect(drawsFor(`<g transform="scale(4 0.25)"><circle cx="30" cy="400" r="1.9" fill="#000"/></g>`)).toBe(true); // 短的方向只有 0.475
    expect(drawsFor(`<g transform="rotate(30 100 100)"><rect x="100" y="100" width="1" height="1" fill="#000"/></g>`)).toBe(false);
    expect(drawsFor(`<g opacity="0.5"><g opacity="0.1"><rect x="100" y="100" width="5" height="5" fill="#000"/></g></g>`)).toBe(false); // 0.05
    expect(drawsFor(`<g opacity="0.5"><g opacity="0.09"><rect x="100" y="100" width="5" height="5" fill="#000"/></g></g>`)).toBe(true);
  });

  it("漸層：每個色標都至少 5% 不透明時不用畫，有透明的色標時要畫", () => {
    const ctx = {
      gradients: parseGradients(
        `<linearGradient id="solid"><stop offset="0" stop-color="#000" stop-opacity="0.05"/><stop offset="1" stop-color="#000"/></linearGradient>
         <linearGradient id="clear"><stop offset="0" stop-color="#000" stop-opacity="0.04"/><stop offset="1" stop-color="#000"/></linearGradient>`,
      ),
    };
    expect(drawsFor(`<circle cx="100" cy="100" r="10" fill="url(#solid)"/>`, ctx)).toBe(false);
    expect(drawsFor(`<circle cx="100" cy="100" r="10" fill="url(#clear)"/>`, ctx)).toBe(true);
    expect(drawsFor(`<circle cx="100" cy="100" r="10" fill="url(#solid)" fill-opacity="0.5"/>`, ctx)).toBe(true); // 0.05 × 0.5
  });

  it("要整個在畫布裡、也整個在框裡（被框裁掉一部分時要畫）", () => {
    expect(drawsFor(`<circle cx="470" cy="100" r="15" fill="#000"/>`)).toBe(true);
    expect(drawsFor(`<svg x="100" y="100" width="20" height="20"><circle cx="18" cy="10" r="5" fill="#000"/></svg>`)).toBe(true);
    expect(drawsFor(`<svg x="100" y="100" width="20" height="20"><circle cx="10" cy="10" r="5" fill="#000"/></svg>`)).toBe(false);
  });

  it("longestLine、minScale", () => {
    expect(longestLine("M0 0 L3 4 l 1 0 H 10 v 2 Z")).toBeCloseTo(Math.hypot(10, 6));
    expect(longestLine("M0 0 C 50 50 100 50 100 0")).toBe(0);
    expect(longestLine("M0 0 L 1 1 x")).toBe(0); // 寫錯
    expect(longestLine("M0 0 5 0")).toBe(5); // M 後面多的座標是直線
    expect(longestLine("M0 0 H 7 L 7 1")).toBe(7);
    expect(longestLine("M0 0 l 1 1 v -9")).toBe(9);
    expect(minScale([2, 0, 0, 3, 5, 5])).toBeCloseTo(2);
    expect(minScale([0, 1, -1, 0, 0, 0])).toBeCloseTo(1);
    expect(minScale([1, 0, 1, 1, 0, 0])).toBeCloseTo((Math.sqrt(5) - 1) / 2); // skewX(45)
    expect(minScale([1, 1, 1, 1, 0, 0])).toBeCloseTo(0);
  });
});

describe("3. 漸層的定義每個只解析一次", () => {
  it("每個元素判斷時用的是自己的漸層（一個一個加進去的定義都在）", () => {
    const colors = [
      ["transparent", "blue-5"],
      ["red-5", "transparent", "green-5"],
      ["transparent", "transparent", "black"],
    ];
    const calls = recorder(false);
    const r = renderFigure({
      view: VIEW,
      elements: colors.map((c, i) => ({ type: "circle" as const, center: [-1 + i, 0] as [number, number], radius: 0.4, style: { fill: { type: "radial" as const, colors: c }, color: "none" } })),
    });
    expect(r.drawn).toBe(false);
    expect(calls.map((c) => c.paint.fill!.gradient!.g.stops.length)).toEqual([2, 3, 3]);
    expect(calls.map((c) => c.paint.fill!.gradient!.g.stops.map((s) => s.alpha))).toEqual([
      [0, 1],
      [1, 0, 1],
      [0, 0, 1],
    ]);
  });
});
