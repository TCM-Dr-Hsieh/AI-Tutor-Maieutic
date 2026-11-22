// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 22 輪審查（docs/review/mixed-shapes.md §31）
 * 四格並排（給 AI 看、PDF）直接照存下來的動畫 SVG 取樣（svgAt：照檔案裡的 SMIL 算那時候的值），不再從 spec 重新畫：
 * 1. 重新畫時又依檔案大小減格 → 和存下來的不一樣
 * 2. 檔頭記的格數沒有上限 → 不再讀格數
 * 3. 重複播放時取餘數讓時間偏到切換點之前 → 一輪之內的時間照原本的，剛好在切換點上（只差浮點誤差）算已經切換
 */
import { describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { animationStrip, frameStrip, renderAnimatedFigure, stillFigureSvg } from "./animate";
import { stripFrames, withSteadyClock } from "./testing";
import { svgAt } from "./svgAt";
import type { FigureSpec } from "./dsl";
import { stripFigureMeta, wrapFigure } from "./svgFile";

function memoryHost(): WhiteboardHost & { figures: Map<string, string>; pngs: string[] } {
  const h = {
    board: "",
    figures: new Map<string, string>(),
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
const save = (svg: string, spec: FigureSpec) => wrapFigure(svg, { format: "wb-figure", version: 1, origin: "dsl", caption: "圖", spec, createdBy: "agent", createdAt: "2026-11-21T00:00:00Z" });
/** 一個屬性在時間 t 的值（svgAt 之後） */
const attrAt = (svg: string, t: number, attr: string) => new RegExp(`<rect[^>]* ${attr}="([^"]*)"`).exec(svgAt(svg, t))?.[1];
const anim = (a: string, rest = `dur="2s" repeatCount="indefinite"`) => `<svg data-wb-anim="2"><rect x="0" y="0" width="5" height="5"><animate ${a} ${rest}/></rect></svg>`;
/** 四格並排裡第 k 格看得到的圓（ellipse）有幾個：上層沒有 display="none"、最近的 visibility 不是 hidden */
function shownEllipses(strip: string, k: number): number {
  const doc = new DOMParser().parseFromString(stripFrames(strip)[k] ?? "<svg/>", "image/svg+xml");
  return [...doc.querySelectorAll("ellipse")].filter((e) => {
    for (let n: Element | null = e; n; n = n.parentElement) if (n.getAttribute("display") === "none") return false;
    return e.closest("[visibility]")?.getAttribute("visibility") !== "hidden";
  }).length;
}

describe("svgAt：照檔案裡的 SMIL 算那時候的值", () => {
  it("線性補間：沒有 keyTimes 時平均分配；有 keyTimes 時照它；數字的骨架一樣的字串（路徑）逐個補間", () => {
    const even = anim(`attributeName="x" values="0;10;20"`);
    expect([0, 0.5, 1, 1.5].map((t) => Number(attrAt(even, t, "x")))).toEqual([0, 5, 10, 15]);
    const keyed = anim(`attributeName="x" values="0;0;10" keyTimes="0;0.5;1"`);
    expect([0.5, 1, 1.5].map((t) => Number(attrAt(keyed, t, "x")))).toEqual([0, 0, 5]);
    const d = `<svg data-wb-anim="2"><path d="M0 0L10 10"><animate attributeName="d" values="M0 0L10 10;M10 0L20 10" dur="2s" fill="freeze"/></path></svg>`;
    expect(svgAt(d, 1)).toContain(`<path d="M5 0L15 10">`);
  });

  it("逐格切換：照 keyTimes 切換，剛好在切換點上算已經切換（只差浮點誤差也算）", () => {
    const disc = anim(`attributeName="fill" values="red;green;blue" keyTimes="0;0.25;0.5" calcMode="discrete"`);
    expect([0, 0.49, 0.5, 0.99, 1, 1.9].map((t) => attrAt(disc, t, "fill"))).toEqual(["red", "red", "green", "green", "blue", "blue"]);
    // 1.1 秒：0.825 秒就是 keyTime 0.75；0.825 / 1.1 算出來是 0.7499999999999999 也要算到了
    expect(0.825 / 1.1).toBeLessThan(0.75);
    const odd = `<svg data-wb-anim="1.1"><rect width="5" height="5"><animate attributeName="fill" values="red;blue" keyTimes="0;0.75" calcMode="discrete" dur="1.1s" repeatCount="indefinite"/></rect></svg>`;
    expect(attrAt(odd, 0.825, "fill")).toBe("blue");
    expect(attrAt(odd, 0.82, "fill")).toBe("red");
    // 數字也是逐格切換（不補間）
    const num = anim(`attributeName="x" values="0;10" keyTimes="0;0.5" calcMode="discrete"`);
    expect([0.5, 0.99, 1].map((t) => attrAt(num, t, "x"))).toEqual(["0", "0", "10"]);
    // 沒有 keyTimes：n 個值平均分成 n 段（第 i 個從 i / n 開始；SMIL 的規定）
    const plain = anim(`attributeName="x" values="0;10" calcMode="discrete"`);
    expect([0.9, 1, 1.9].map((t) => attrAt(plain, t, "x"))).toEqual(["0", "10", "10"]);
  });

  it("重複播放：一輪之內照原本的時間，超過一輪才換算；播完停住：停在最後的值", () => {
    const loop = anim(`attributeName="x" values="0;10"`);
    expect([0, 1, 2, 3, 5].map((t) => Number(attrAt(loop, t, "x")))).toEqual([0, 5, 0, 5, 5]);
    const freeze = anim(`attributeName="x" values="0;10"`, `dur="2s" fill="freeze"`);
    expect([1, 2, 7].map((t) => Number(attrAt(freeze, t, "x")))).toEqual([5, 10, 10]);
  });

  it("寫進元素的屬性：有就換掉、沒有就加上；拿掉 <animate>；其他內容照舊", () => {
    const svg = `<svg data-wb-anim="2"><g display="none" data-el="0"><animate attributeName="display" values="none;inline" keyTimes="0;0.5" calcMode="discrete" dur="2s" fill="freeze"/><animate attributeName="opacity" values="1;0" dur="2s" fill="freeze"/><circle r="3"/>文字 &amp; 符號</g></svg>`;
    expect(svgAt(svg, 1.5)).toBe(`<svg data-wb-anim="2"><g display="inline" data-el="0" opacity="0.25"><circle r="3"/>文字 &amp; 符號</g></svg>`);
  });
});

describe("四格並排照存下來的檔案取樣", () => {
  it("draw_figure 給 AI 看的四格、AI 看圖和 PDF 的四格，都是照存下來的那一份取樣", async () => {
    const spec: FigureSpec = { view: VIEW, animation: { duration: 2 }, elements: [{ type: "point", at: ["t^2 / 2", 0] as unknown as [number, number] }] };
    const host = memoryHost();
    expect((await executeTool("draw_figure", { spec, caption: "點" }, host, { mode: "teach", boardEdits: 0 })).ok).toBe(true);
    const saved = [...host.figures.values()][0];
    const strip = animationStrip(stripFigureMeta(saved))!.svg;
    expect(host.pngs[0]).toBe(strip);
    expect(stillFigureSvg(saved)).toBe(strip);
  });

  // 格數照預設的算（不照實際花的時間減格：第 23 輪審查）
  it("檢查者的例子 1：六條 2000 點的曲線 + 短暫出現的紅圓：檔案太大減到 25 格；四格照這 25 格取樣，1.25 秒有紅圓", () => withSteadyClock(async () => {
    const curves = [1, 2, 3, 4, 5, 6].map((k) => ({ type: "function" as const, expr: `sin(${k}*x + t) / ${k}`, samples: 2000 }));
    const spec: FigureSpec = {
      view: { xMin: -4, xMax: 4, yMin: -2, yMax: 2 },
      animation: { duration: 5 },
      elements: [...curves, { type: "circle", center: [0, 0], radius: "t >= 1.2 ? 1 : 0" as unknown as number, style: { fill: "red-4" }, show: [1.2, 1.4] }],
    };
    const host = memoryHost();
    expect((await executeTool("draw_figure", { spec, caption: "曲線" }, host, { mode: "teach", boardEdits: 0 })).ok).toBe(true);
    const saved = stripFigureMeta([...host.figures.values()][0]);
    expect(saved.length).toBeGreaterThan(2_500_000); // 減了兩次還是很大（重新畫時原本會再減到 10 格）
    expect(stripFrames(host.pngs[0]).length).toBe(4);
    expect(shownEllipses(host.pngs[0], 1)).toBe(1); // 給 AI 看的四格：1.25 秒有紅圓（播放的 25 格裡 1.2～1.4 秒那一格）
    expect(shownEllipses(stillFigureSvg(saved, { note: true }), 1)).toBe(1); // PDF、AI 看圖
    expect(shownEllipses(frameStrip(spec, { frames: 10 }).svg, 1)).toBe(0); // 原本重新畫成 10 格時：1.25 秒那一格（1 秒）沒有圓
  }), 60000);

  it("不重新畫：存下來的檔案和 spec 對不上時（例如舊版畫的），照檔案", () => {
    const spec: FigureSpec = { view: VIEW, animation: { duration: 2 }, elements: [{ type: "circle", center: [0, 0], radius: 0.5, style: { fill: "red-4" }, show: [0, 2] }] };
    const r = renderAnimatedFigure(spec);
    // 把檔案裡圓的顯示時間改成 0.5 秒才出現（spec 還是一開始就出現）
    const showAll = `<animate attributeName="display" values="inline;none" keyTimes="0;1" calcMode="discrete" dur="2s" repeatCount="indefinite"/>`;
    expect(r.svg).toContain(`<g data-el="0">${showAll}`);
    const edited = r.svg.replace(showAll, showAll.replace(`values="inline;none" keyTimes="0;1"`, `values="none;inline;none" keyTimes="0;0.25;1"`));
    const frames = stripFrames(stillFigureSvg(save(edited, spec)));
    expect(frames[0]).not.toContain('<g data-el="0"'); // 第 0 秒：照檔案還沒出現（第 23 輪起那一組整個拿掉）
    expect(frames[1]).toMatch(/<g data-el="0" display="inline">/); // 0.5 秒：出現
    expect(stripFrames(stillFigureSvg(save(r.svg, spec)))[0]).toMatch(/<g data-el="0" display="inline">/); // 沒改過的：一開始就有
  });

  it("檢查者的例子 2：檔頭的格數（舊版寫的 data-wb-frames）不再讀，很大的值也不會重新畫", () => {
    const spec: FigureSpec = { view: VIEW, animation: { duration: 2 }, elements: [{ type: "point", at: ["t", 0] as unknown as [number, number] }] };
    const saved = save(renderAnimatedFigure(spec).svg, spec);
    const huge = saved.replace(/data-wb-anim="2"/, `data-wb-anim="2" data-wb-frames="999999999"`);
    const t0 = performance.now();
    expect(stillFigureSvg(huge)).toBe(stillFigureSvg(saved));
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(renderAnimatedFigure(spec).svg).not.toContain("data-wb-frames");
  });

  it("檢查者的例子 3：1.1 秒的重複播放、show 是 [0, 0.275]：0.275 秒（第二格）已經隱藏", () => {
    const spec: FigureSpec = { view: VIEW, animation: { duration: 1.1 }, elements: [{ type: "circle", center: [0, 0], radius: 0.5, style: { fill: "red-4" }, show: [0, 0.275] }] };
    const strip = frameStrip(spec);
    expect(strip.times[1]).toBe(0.275);
    const frames = stripFrames(strip.svg);
    expect(frames[0]).toMatch(/<g data-el="0"[^>]*display="inline"/);
    expect(frames[1]).not.toContain('<g data-el="0"'); // 第 23 輪起看不到的那一組整個拿掉
  });
});
