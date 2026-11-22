// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 21 輪審查（docs/review/mixed-shapes.md §30）
 * 1. 四格並排（給 AI 看、PDF）照實際播放的動畫取樣（snapshotAt）：平滑補間照補間、逐格播放用那時候保留的那一格、
 *    show、flash 照輸出的時間表；格數和圖檔的一樣（data-wb-frames）
 * 2. 逐格播放判斷透明度最高的時候：每一小段的開頭和結尾之前都要看
 */
import { describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { frameStrip, renderAnimatedFigure, stillFigureSvg } from "./animate";
import { stripFrames, withSteadyClock } from "./testing";
import { svgAt } from "./svgAt";
import type { FigureSpec } from "./dsl";
import { wrapFigure } from "./svgFile";

function memoryHost(board: string, figures: Record<string, string>): WhiteboardHost & { board: string; figures: Map<string, string>; pngs: string[] } {
  const h = {
    board,
    figures: new Map(Object.entries(figures)),
    pngs: [] as string[],
    getMarkdown: () => h.board,
    applyAgentEdit(md: string) {
      h.board = md;
    },
    saveFigure(path: string, svg: string) {
      h.figures.set(path, svg);
    },
    getFigure: (path: string) => h.figures.get(path),
    svgToPng: async (svg: string) => (h.pngs.push(svg), "data:image/png;base64,AAAA"),
    generateImage: async () => ({ dataUrl: "data:image/png;base64,AAAA", width: 100, height: 80 }),
  };
  return h;
}

const VIEW = { xMin: -2, xMax: 2, yMin: -2, yMax: 2 };
/** 四格並排裡第 k 格的內容 */
const frameOf = (strip: string, k: number) => stripFrames(strip)[k] ?? "";
/**
 * 四格並排裡第 k 格畫出來看得到的圓（ellipse）有幾個：上層沒有 display="none"、最近的 visibility 不是 hidden
 * （第 22 輪起照存下來的檔案取樣：逐格播放沒顯示的那幾段還在，只是 visibility 是 hidden）
 */
function shownEllipses(strip: string, k: number): number {
  const doc = new DOMParser().parseFromString(stripFrames(strip)[k] ?? "<svg/>", "image/svg+xml");
  return [...doc.querySelectorAll("ellipse")].filter((e) => {
    for (let n: Element | null = e; n; n = n.parentElement) if (n.getAttribute("display") === "none") return false;
    return e.closest("[visibility]")?.getAttribute("visibility") !== "hidden";
  }).length;
}
/** 第一個點的 cx（像素） */
const cxOf = (svg: string) => Number(/<circle cx="([-\d.]+)"/.exec(svg)?.[1]);
/** 某一組開始標籤上的屬性 */
const groupOf = (svg: string, el: string) => Object.fromEntries([...(new RegExp(`<g data-el="${el}"([^>]*)>`).exec(svg)?.[1] ?? "").matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));

describe("1. 四格並排照實際播放的動畫", () => {
  // 檢查者的例子：5 秒、預設影格率（125 格，每格 0.04 秒），紅圓在 1.25 秒才有半徑，show 是 [0, 1.26]：
  // 有圓的那一格在 1.28 秒才切換，那時候已經隱藏；四格裡的 1.25 秒（D / 4）原本重新畫出一個圓
  const brief = (show: [number, number]): FigureSpec => ({
    view: VIEW,
    animation: { duration: 5 },
    elements: [{ type: "circle", center: [0, 0], radius: "t >= 1.25 ? 1 : 0" as unknown as number, style: { fill: "red-4" }, show }],
  });

  // 格數照預設的算（不照實際花的時間減格：第 23 輪審查）
  it("檢查者的例子：1.25 秒那一格沒有圓（動畫裡從來沒出現）；給 AI 的預覽、PDF 用的都一樣", () => withSteadyClock(async () => {
    const r = renderAnimatedFigure(brief([0, 1.26]));
    expect(r.frames).toBe(125);
    expect(r.drawn).toBe(false);
    const strip = frameStrip(brief([0, 1.26]), { frames: r.frames });
    expect(strip.times[1]).toBe(1.25);
    expect([0, 1, 2, 3].map((k) => shownEllipses(strip.svg, k))).toEqual([0, 0, 0, 0]); // 1.25 秒：那一格還沒有圓；之後已經隱藏
    // show 長一點：1.25 秒還是沒有圓（1.28 秒才切到有圓的那一格），1.3 秒有
    const longer = frameStrip(brief([0, 2]), { times: [1.25, 1.3] });
    expect(shownEllipses(longer.svg, 0)).toBe(0);
    expect(shownEllipses(longer.svg, 1)).toBe(1);
    // draw_figure 給 AI 看的四格
    const host = memoryHost("", {});
    const res = await executeTool("draw_figure", { spec: brief([0, 2]), caption: "圓" }, host, { mode: "teach", boardEdits: 0 });
    expect(res.ok).toBe(true);
    expect(host.pngs.length).toBe(1);
    expect(shownEllipses(host.pngs[0], 1)).toBe(0); // t = 1.25
    // PDF、AI 看圖（stillFigureSvg）
    const saved = [...host.figures.values()][0];
    expect(shownEllipses(stillFigureSvg(saved, { note: true }), 1)).toBe(0);
  }));

  it("平滑補間的部分照補間（不是重新算式子）：x = t² 在兩格之間是直線補間", () => {
    // 2 秒、一秒 4 格：0.6 秒在 0.5～0.75 秒那一格之間：補間是 0.25 + (0.5625 − 0.25) × 0.4 = 0.375（式子是 0.36）
    const sq: FigureSpec = { view: VIEW, animation: { duration: 2, fps: 4 }, elements: [{ type: "point", at: ["t^2", 0] as unknown as [number, number] }] };
    const strip = frameStrip(sq, { times: [0.5, 0.6, 0.75] });
    const [a, b, c] = [0, 1, 2].map((k) => cxOf(frameOf(strip.svg, k)));
    expect((b - a) / (c - a)).toBeCloseTo((0.375 - 0.25) / (0.5625 - 0.25), 3);
  });

  // 第 22 輪起：四格照存下來的檔案取樣（不重新畫）
  it("AI 看圖、PDF（stillFigureSvg）照存下來的檔案取樣：格數和存下來的一樣，不重新畫", () => {
    const sq: FigureSpec = { view: VIEW, animation: { duration: 2 }, elements: [{ type: "point", at: ["t^2", 0] as unknown as [number, number] }] };
    const r = renderAnimatedFigure(sq, { frames: 7 });
    const saved = wrapFigure(r.svg, { format: "wb-figure", version: 1, origin: "dsl", caption: "點", spec: sq, createdBy: "agent", createdAt: "2026-11-21T00:00:00Z" });
    expect(stillFigureSvg(saved)).toBe(frameStrip(sq, { frames: 7 }).svg);
    expect(stillFigureSvg(saved)).not.toBe(frameStrip(sq).svg); // 預設格數的不一樣
  });

  it("show、flash 照那時候的顯示和透明度；重複播放時一輪的終點就是開頭，播完停住時是最後一格", () => {
    const sp = (loop: boolean): FigureSpec => ({
      view: VIEW,
      animation: { duration: 4, ...(loop ? {} : { loop: false }) },
      elements: [
        { type: "point", at: ["t / 2", 0] as unknown as [number, number] },
        { type: "circle", center: [0, 1], radius: 0.5, style: { fill: "blue-4" }, flash: [1], show: [0.5, 3] },
      ],
    });
    const strip = frameStrip(sp(true), { times: [0, 1.2, 3.5, 4] });
    // 還沒出現、已經消失：那一組整個拿掉（第 23 輪）
    expect(frameOf(strip.svg, 0)).not.toContain('<g data-el="1"');
    expect(groupOf(frameOf(strip.svg, 1), "1")).toMatchObject({ display: "inline", opacity: "0.15" }); // 閃到最淡
    expect(frameOf(strip.svg, 2)).not.toContain('<g data-el="1"');
    expect(cxOf(frameOf(strip.svg, 3))).toBe(cxOf(frameOf(strip.svg, 0))); // 重複播放：4 秒就是 0 秒
    const once = frameStrip(sp(false), { times: [0, 4] });
    expect(cxOf(frameOf(once.svg, 1))).toBeGreaterThan(cxOf(frameOf(once.svg, 0))); // 播完停住：最後一格
  });

  it("逐格播放的那幾段（visibility 逐格切換）：用那時候顯示的那一段；播完停住時是最後一段", () => {
    const dur = `dur="2s" fill="freeze"`;
    const svg =
      `<svg data-wb-anim="2"><g data-el="0" display="none"><animate attributeName="display" values="none;inline" keyTimes="0;0.25" calcMode="discrete" ${dur}/>` +
      `<g visibility="visible"><animate attributeName="visibility" values="visible;hidden" keyTimes="0;0.5" calcMode="discrete" ${dur}/>A</g>` +
      `<g visibility="hidden"><animate attributeName="visibility" values="hidden;visible;hidden" keyTimes="0;0.5;1" calcMode="discrete" ${dur}/>B</g>` +
      `<g visibility="hidden"><animate attributeName="visibility" values="hidden;visible" keyTimes="0;1" calcMode="discrete" ${dur}/>C</g></g></svg>`;
    // 第 23 輪起看不到的部分整個拿掉：留下來的就是看得到的
    const shown = (t: number) => {
      const s = svgAt(svg, t);
      return `${/<g data-el="0" display="(\w+)"/.exec(s)?.[1] ?? "-"}:${[...s.matchAll(/<g visibility="(\w+)">(\w)/g)].map((m) => (m[1] === "visible" ? m[2] : "?")).join("")}`;
    };
    expect(shown(0.2)).toBe("-:");
    expect(shown(0.7)).toBe("inline:A");
    expect(shown(1.2)).toBe("inline:B");
    expect(shown(2)).toBe("inline:C"); // 播完停住：最後一段
    expect(shown(5)).toBe("inline:C");
  });
});

describe("2. 逐格播放判斷透明度最高的時候", () => {
  // 檢查者的例子：2 秒、一秒 4 格，#00000002 的圓在 0.5 秒才有半徑（逐格播放），flash 在 0.35 秒，show 是 [0.56, 0.735]：
  // 0.56 秒剛出現時閃到很淡（約 0.19），0.73 秒已經亮回約 0.92（有像素）；show 在 0.735 秒結束時透明度已經是 0
  const spec: FigureSpec = {
    view: VIEW,
    animation: { duration: 2, fps: 4 },
    elements: [{ type: "circle", center: [0, 0], radius: "t >= 0.5 ? 1 : 0" as unknown as number, style: { fill: "#00000002", color: "none" }, flash: [0.35], show: [0.56, 0.735] }],
  };

  it("檢查者的例子：看得到（看 show 結束之前的最高點）；重畫成功", async () => {
    const r = renderAnimatedFigure(spec);
    expect(r.flipbook).toEqual([0]);
    expect(r.drawn).toBe(true);
    const host = memoryHost("![原圖](figures/fig-old.svg)", { "figures/fig-old.svg": "<svg/>" });
    expect((await executeTool("draw_figure", { spec, caption: "圓", replace_path: "figures/fig-old.svg" }, host, { mode: "teach", boardEdits: 0 })).ok).toBe(true);
  });

  it("show 結束得早一點（還在最淡的時候）：看不到", () => {
    const early = { ...spec, elements: [{ ...spec.elements[0], show: [0.56, 0.6] }] } as FigureSpec;
    expect(renderAnimatedFigure(early).drawn).toBe(false);
  });
});
