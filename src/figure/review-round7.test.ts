/**
 * 混合圖形與 SVG 動畫：第 7 輪審查（docs/review/mixed-shapes.md §16）
 * 1. 色碼自帶的透明度（rgba(…, 0)、#rrggbbaa、全部透明的漸層）也算：看不到的圖不能取代原圖
 * 2. 整個在畫布外的圖形看不到（顯示期間要進到畫布裡）；部分露出照常算
 * 3. 設成無色（none）的公式真的看不到（改用 transparent；none 不是 CSS 顏色，瀏覽器會退回黑色）
 * 另外：不認得的顏色提醒 AI、改用預設
 */
import { describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { renderAnimatedFigure } from "./animate";
import { parseCssColor } from "./cssColor";
import { renderFigure, type FigureSpec } from "./dsl";
import { svgPaints } from "./visible";

const VIEW = { xMin: -2, xMax: 2, yMin: -2, yMax: 2 };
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

async function redraw(spec: FigureSpec) {
  const original = "<svg><circle r='3'/></svg>";
  const host = memoryHost("前面\n![原圖](figures/fig-old.svg)\n後面", { "figures/fig-old.svg": original });
  const r = await executeTool("draw_figure", { spec, caption: "新圖", replace_path: "figures/fig-old.svg" }, host, { mode: "teach", boardEdits: 0 });
  const kept = host.board === "前面\n![原圖](figures/fig-old.svg)\n後面" && host.figures.size === 1 && host.figures.get("figures/fig-old.svg") === original;
  return { r, kept };
}

describe("parseCssColor", () => {
  it("認得的顏色與透明度；不認得回傳 null", () => {
    expect(parseCssColor("#2563eb")).toEqual({ alpha: 1 });
    expect(parseCssColor("#2563eb00")).toEqual({ alpha: 0 });
    expect(parseCssColor("#2563eb80")?.alpha).toBeCloseTo(0.502, 3);
    expect(parseCssColor("#0000")).toEqual({ alpha: 0 });
    expect(parseCssColor("#fff")).toEqual({ alpha: 1 });
    expect(parseCssColor("rgba(37, 99, 235, 0)")).toEqual({ alpha: 0 });
    expect(parseCssColor("rgba(37,99,235,0.4)")).toEqual({ alpha: 0.4 });
    expect(parseCssColor("rgb(37 99 235 / 0)")).toEqual({ alpha: 0 });
    expect(parseCssColor("rgb(37 99 235 / 50%)")).toEqual({ alpha: 0.5 });
    expect(parseCssColor("hsla(200, 50%, 50%, 0)")).toEqual({ alpha: 0 });
    expect(parseCssColor("rgb(1,2,3)")).toEqual({ alpha: 1 });
    expect(parseCssColor("transparent")).toEqual({ alpha: 0 });
    expect(parseCssColor("SkyBlue")).toEqual({ alpha: 1 });
    for (const bad of ["none", "light-blue", "blue-9", "#12345", "rgb(1,2)", "rgba(a,b,c,d)", ""]) expect(parseCssColor(bad)).toBeNull();
  });
});

describe("1. 色碼自帶的透明度", () => {
  it("svgPaints：rgba(…, 0)、#rrggbbaa、#rgba、hsla、rgb(… / 0) 都看不到；不認得的顏色照瀏覽器的規則用上層的", () => {
    for (const fill of ["rgba(37, 99, 235, 0)", "#2563eb00", "#0000", "hsla(200,50%,50%,0)", "rgb(37 99 235 / 0)", "transparent"])
      expect(svgPaints(`<circle cx="10" cy="10" r="5" stroke="none" fill="${fill}"/>`)).toBe(false);
    expect(svgPaints(`<circle cx="10" cy="10" r="5" stroke="none" fill="rgba(37,99,235,0.3)"/>`)).toBe(true);
    // 不認得的填色：瀏覽器忽略，用預設的黑色（看得到）；不認得的筆畫：用上層的 none（看不到）
    expect(svgPaints(`<circle cx="10" cy="10" r="5" fill="light-blue"/>`)).toBe(true);
    expect(svgPaints(`<path d="M0 0 L5 5" fill="none" stroke="light-blue"/>`)).toBe(false);
    expect(svgPaints(`<g stroke="#000"><path d="M0 0 L5 5" fill="none" stroke="light-blue"/></g>`)).toBe(true);
    // 不認得的 color（例如 none）也忽略：currentColor 用上層的顏色
    expect(svgPaints(`<g color="transparent"><g color="none"><path d="M0 0 L5 0 L5 5 Z" fill="currentColor"/></g></g>`)).toBe(false);
    expect(svgPaints(`<g color="#000"><g color="none"><path d="M0 0 L5 0 L5 5 Z" fill="currentColor"/></g></g>`)).toBe(true);
    // 漸層當作看得到（全部透明的漸層在 dsl.ts 已經換成 none）
    expect(svgPaints(`<circle cx="10" cy="10" r="5" stroke="none" fill="url(#g)"/>`)).toBe(true);
  });

  const circleWith = (fill: unknown): FigureSpec => ({ view: VIEW, elements: [{ type: "circle", center: [0, 0], radius: 1, style: { color: "none", fill: fill as string } }] });

  it("renderFigure：無框線、填色是透明的色碼或全部透明的漸層時看不到；漸層有一個顏色看得到就看得到", () => {
    expect(renderFigure(circleWith("rgba(37, 99, 235, 0)")).drawn).toBe(false);
    expect(renderFigure(circleWith("#2563eb00")).drawn).toBe(false);
    const allClear = renderFigure(circleWith({ type: "linear", colors: ["rgba(37,99,235,0)", "#ffffff00"] }));
    expect(allClear.drawn).toBe(false);
    expect(allClear.svg).not.toContain("linearGradient");
    expect(renderFigure(circleWith({ type: "radial", colors: ["#2563eb00", "blue-5"] })).drawn).toBe(true);
    expect(renderFigure(circleWith("rgba(37, 99, 235, 0.3)")).drawn).toBe(true);
  });

  it("draw_figure 用 replace_path 重畫（靜態圖、動畫）：回報失敗，白板與原圖不變", async () => {
    for (const fill of ["rgba(37, 99, 235, 0)", "#2563eb00", { type: "linear", colors: ["rgba(0,0,0,0)", "#ffffff00"] }]) {
      for (const spec of [circleWith(fill), { ...circleWith(fill), animation: { duration: 2 } }]) {
        const { r, kept } = await redraw(spec);
        expect(r.ok).toBe(false);
        expect(kept).toBe(true);
      }
    }
  });
});

describe("2. 整個在畫布外看不到", () => {
  it("svgPaints：給了畫布大小時，圖形要和畫布有重疊；部分露出、筆畫露出算看得到", () => {
    const c = (cx: number, r: number, extra = "") => `<circle cx="${cx}" cy="100" r="${r}" fill="#000"${extra}/>`;
    expect(svgPaints(c(600, 20), VP)).toBe(false);
    expect(svgPaints(c(600, 20))).toBe(true); // 沒給畫布大小：不檢查範圍
    expect(svgPaints(c(490, 20), VP)).toBe(true); // 部分露出
    expect(svgPaints(c(-30, 20), VP)).toBe(false);
    expect(svgPaints(`<circle cx="490" cy="100" r="5" fill="none" stroke="#000" stroke-width="12"/>`, VP)).toBe(true); // 筆畫的一半露出來
    expect(svgPaints(`<circle cx="500" cy="100" r="5" fill="none" stroke="#000" stroke-width="12"/>`, VP)).toBe(false);
    expect(svgPaints(`<rect x="100" y="400" width="50" height="50" fill="#000"/>`, VP)).toBe(false);
    expect(svgPaints(`<line x1="500" y1="0" x2="600" y2="300" stroke="#000"/>`, VP)).toBe(false);
    expect(svgPaints(`<path d="M 500 10 C 520 20 540 30 560 40" fill="none" stroke="#000"/>`, VP)).toBe(false);
    expect(svgPaints(`<path d="M 500 10 C 400 20 540 30 560 40" fill="none" stroke="#000"/>`, VP)).toBe(true); // 曲線實際伸到 x ≈ 464
    // 第 15 輪起曲線、圓弧算到實際最遠的點：這段圓弧往上彎（y 到 −20），x 一直在 500～560
    expect(svgPaints(`<path d="M 500 10 A 30 30 0 0 1 560 10" fill="none" stroke="#000"/>`, VP)).toBe(false);
    expect(svgPaints(`<path d="M 500 10 A 30 30 0 0 1 500 70" fill="none" stroke="#000"/>`, VP)).toBe(false); // 往右彎
    expect(svgPaints(`<path d="M 500 10 A 30 30 0 0 0 500 70" fill="none" stroke="#000"/>`, VP)).toBe(true); // 往左彎：伸到 470
    expect(svgPaints(`<path d="M 600 10 A 30 30 0 0 1 660 10" fill="none" stroke="#000"/>`, VP)).toBe(false);
    expect(svgPaints(`<text x="700" y="100" font-size="14">遠方</text>`, VP)).toBe(false);
    // 第 11 輪更正：文字照 text-anchor 往一邊長。預設（start）往右長，從 500 開始整段都在畫布外；靠右對齊（end）往左長，伸進畫布
    expect(svgPaints(`<text x="500" y="100" font-size="14">很長很長的文字</text>`, VP)).toBe(false);
    expect(svgPaints(`<text x="500" y="100" font-size="14" text-anchor="end">很長很長的文字</text>`, VP)).toBe(true);
    expect(svgPaints(`<g fill="#000"><svg x="600" y="10" width="20" height="10"><path d="M0 0 L1 0 L1 1 Z"/></svg></g>`, VP)).toBe(false);
    expect(svgPaints(`<g fill="#000"><svg x="470" y="10" width="20" height="10"><path d="M0 0 L1 0 L1 1 Z"/></svg></g>`, VP)).toBe(true);
    // 第 15 輪起 transform、相對座標都照實際的位置算
    expect(svgPaints(`<g transform="translate(-1000 0)"><circle cx="1100" cy="100" r="5" fill="#000"/></g>`, VP)).toBe(true);
    expect(svgPaints(`<g transform="translate(-1000 0)"><circle cx="2100" cy="100" r="5" fill="#000"/></g>`, VP)).toBe(false);
    expect(svgPaints(`<path d="M 700 100 l 600 0" fill="none" stroke="#000"/>`, VP)).toBe(false);
    expect(svgPaints(`<path d="M 700 100 l -600 0" fill="none" stroke="#000"/>`, VP)).toBe(true);
    // transform 寫錯：算不出來，當作看得到
    expect(svgPaints(`<g transform="translate(-1000 0) bogus(1)"><circle cx="2100" cy="100" r="5" fill="#000"/></g>`, VP)).toBe(true);
    // 寫錯的路徑（Z 後面接數字、開頭是數字）：算不出來，當作看得到，不會卡住
    expect(svgPaints(`<path d="M 700 100 L 800 100 Z 5 5" fill="none" stroke="#000"/>`, VP)).toBe(true);
    expect(svgPaints(`<path d="700 100 800 100" fill="none" stroke="#000"/>`, VP)).toBe(true);
  });

  // 4 秒動畫，圓一路往右移（每秒 3 單位），x 範圍到 2，畫布右緣大約在 x = 3.16
  const moving = (show: number[]): FigureSpec => ({
    animation: { duration: 4 },
    view: VIEW,
    elements: [{ type: "circle", center: ["-1 + 3*t", 0] as unknown as [number, number], radius: 0.5, style: { fill: "red-4" }, show }],
  });

  it("第 2 秒才出現、那時已經在畫布外：看不到；第 1.3 秒出現（還露出一部分）：看得到", () => {
    expect(renderAnimatedFigure(moving([2])).drawn).toBe(false);
    expect(renderAnimatedFigure(moving([1.3])).drawn).toBe(true);
    // 靜態圖：整個在畫布外
    expect(renderFigure({ view: VIEW, elements: [{ type: "circle", center: [5, 0], radius: 0.5, style: { fill: "red-4" } }] }).drawn).toBe(false);
    expect(renderFigure({ view: VIEW, elements: [{ type: "circle", center: [3.4, 0], radius: 0.5, style: { fill: "red-4" } }] }).drawn).toBe(true);
  });

  it("draw_figure 用 replace_path 重畫：在畫布外才出現的回報失敗，部分露出的成功", async () => {
    const out = await redraw(moving([2]));
    expect(out.r.ok).toBe(false);
    expect(out.kept).toBe(true);
    const ok = await redraw(moving([1.3]));
    expect(ok.r.ok).toBe(true);
  });
});

describe("3. 無色的公式", () => {
  it("color:\"none\" 的公式、混合文字輸出成 transparent，看不到", () => {
    for (const text of ["$x^2$", "面積 $x^2$"]) {
      const r = renderFigure({ view: VIEW, elements: [{ type: "text", at: [0, 0], text, style: { color: "none" } }] });
      expect(r.svg).toContain('color="transparent"');
      expect(r.svg).not.toContain('color="none"');
      expect(r.drawn).toBe(false);
    }
    const plain = renderFigure({ view: VIEW, elements: [{ type: "text", at: [0, 0], text: "說明", style: { color: "none" } }] });
    expect(plain.svg).toMatch(/<text [^>]*fill="transparent">說明<\/text>/);
    expect(plain.drawn).toBe(false);
    expect(renderFigure({ view: VIEW, elements: [{ type: "text", at: [0, 0], text: "$x^2$" }] }).drawn).toBe(true);
  });
});

describe("不認得的顏色", () => {
  it("提醒 AI、改用預設：線色用墨色、填色不填、漸層去掉那個顏色、背景用白色", () => {
    const r = renderFigure({
      view: VIEW,
      background: "paper",
      elements: [
        { type: "segment", from: [0, 0], to: [1, 1], style: { color: "light-blue" } },
        { type: "circle", center: [0, 0], radius: 1, style: { fill: "bluish" } },
        { type: "rect", from: [-1, -1], to: [0, 0], style: { fill: { type: "linear", colors: ["blue-2", "bleu", "blue-6"] } } },
      ],
    });
    const w = r.warnings.join("\n");
    expect(w).toContain("elements[0]（segment）.style.color：顏色「light-blue」不認得");
    expect(w).toContain("elements[1]（circle）.style.fill：顏色「bluish」不認得");
    expect(w).toContain("elements[2]（rect）.style.fill.colors：顏色「bleu」不認得");
    expect(w).toContain("background：顏色「paper」不認得");
    expect(r.svg).toMatch(/<line [^>]*stroke="#1f2937"/);
    expect(r.svg).toMatch(/<ellipse [^>]*fill="none"/);
    expect(r.svg).toContain('<stop offset="100%" stop-color="#2563eb"/>');
    expect(r.svg).not.toContain("bleu");
    expect(r.svg).toContain('fill="#ffffff"/>');
    // 認得的照舊（色票、CSS 名稱、none）
    const ok = renderFigure({ view: VIEW, elements: [{ type: "circle", center: [0, 0], radius: 1, style: { color: "skyblue", fill: "blue-2" } }] });
    expect(ok.warnings).toEqual([]);
  });
});
