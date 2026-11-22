/**
 * 混合圖形與 SVG 動畫：第 13 輪審查（docs/review/mixed-shapes.md §22）
 * 1. 文字照 App 的瀏覽器引擎處理空白（開頭結尾拿掉、連續合一、換行和 Tab 變空白）之後才量、才畫：
 *    靠右對齊的「W」加八個空白不會因為空白的寬度伸進畫布
 * 2. 字級是 0、量到的墨水沒有寬或高的文字什麼也不畫；負的字級不合法，用上層的
 */
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { renderAnimatedFigure } from "./animate";
import { renderFigure, type FigureSpec } from "./dsl";
import { setDrawTools, svgTextContent } from "./measure";
import { svgPaints } from "./visible";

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

async function redrawFails(spec: FigureSpec): Promise<boolean> {
  const original = "<svg><circle r='3'/></svg>";
  const host = memoryHost("前面\n![原圖](figures/fig-old.svg)\n後面", { "figures/fig-old.svg": original });
  const r = await executeTool("draw_figure", { spec, caption: "新圖", replace_path: "figures/fig-old.svg" }, host, { mode: "teach", boardEdits: 0 });
  return !r.ok && host.board === "前面\n![原圖](figures/fig-old.svg)\n後面" && host.figures.get("figures/fig-old.svg") === original && host.figures.size === 1;
}

afterEach(() => setDrawTools(undefined));

describe("1. 文字的空白", () => {
  it("svgTextContent：開頭結尾的空白拿掉、連續合一、換行和 Tab 變空白、字元參照的空白也算、不換行空白照留", () => {
    expect(svgTextContent("W        ")).toBe("W");
    expect(svgTextContent("   A    B  ")).toBe("A B");
    expect(svgTextContent("A\nB")).toBe("A B");
    expect(svgTextContent("A\r\n\tB")).toBe("A B");
    expect(svgTextContent("&#32;&#32;W&#32;")).toBe("W");
    expect(svgTextContent("A  B ")).toBe("A  B");
    expect(svgTextContent(" \n\t ")).toBe("");
  });

  it("量文字、實際畫一次時用的是處理過的內容", () => {
    const seen: string[] = [];
    setDrawTools({
      ink: (text) => (seen.push(`ink:${text}`), { left: 10, right: 0, ascent: 10, descent: 2 }),
      paintsInside: (shape) => (seen.push(`draw:${shape.kind === "text" ? shape.text : ""}`), false),
    });
    svgPaints(`<text x="485" y="50" font-size="40" text-anchor="end">W        </text>`, VP);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.endsWith(":W"))).toBe(true);
  });

  it("檢查者的例子：40 px 的「W」加八個空白、靠右對齊在 x = 560：看不到（W 在 522～560）", () => {
    expect(svgPaints(`<text x="560" y="100" font-size="40" text-anchor="end">W        </text>`, VP)).toBe(false);
    expect(svgPaints(`<text x="500" y="100" font-size="40" text-anchor="end">W        </text>`, VP)).toBe(true); // W 在 462～500，露出一部分
  });

  // 畫布 480×360、view -2～2：x = 4.4 約 574 px，W 約 38 px 寬 → 536～574，在畫布外
  const VIEW = { xMin: -2, xMax: 2, yMin: -2, yMax: 2 };
  const padded: FigureSpec = { view: VIEW, elements: [{ type: "text", at: [4.4, 0], text: "W        ", size: 40, anchor: "end" }] };

  it("draw_figure 用 replace_path 重畫（靜態圖、動畫）：回報失敗、原圖不變", async () => {
    expect(renderFigure(padded).drawn).toBe(false);
    expect(renderAnimatedFigure({ ...padded, animation: { duration: 2 } }).drawn).toBe(false);
    expect(await redrawFails(padded)).toBe(true);
    expect(await redrawFails({ ...padded, animation: { duration: 2 } })).toBe(true);
  });
});

describe("2. 字級是 0 的文字", () => {
  it("svgPaints：字級 0（自己的或繼承的）看不到；負的字級不合法、用上層的（看得到）", () => {
    expect(svgPaints(`<text x="200" y="150" font-size="0">標籤</text>`, VP)).toBe(false);
    expect(svgPaints(`<g font-size="0"><text x="200" y="150">標籤</text></g>`, VP)).toBe(false);
    expect(svgPaints(`<text x="200" y="150" font-size="-5">標籤</text>`, VP)).toBe(true);
    expect(svgPaints(`<g font-size="0"><text x="200" y="150" font-size="20">標籤</text></g>`, VP)).toBe(true);
  });

  it("量到的墨水沒有寬或高：看不到（就算整個在畫布裡）", () => {
    setDrawTools({ ink: () => ({ left: 0, right: 0, ascent: 0, descent: 0 }) });
    expect(svgPaints(`<text x="200" y="150" font-size="20">標籤</text>`, VP)).toBe(false);
    setDrawTools({ ink: () => ({ left: 0, right: 30, ascent: 0, descent: 0 }) });
    expect(svgPaints(`<text x="200" y="150" font-size="20">標籤</text>`, VP)).toBe(false);
    setDrawTools({ ink: () => ({ left: 0, right: 30, ascent: 12, descent: 2 }) });
    expect(svgPaints(`<text x="200" y="150" font-size="20">標籤</text>`, VP)).toBe(true);
  });

  it("檢查者的例子：size: 0 的標籤放在畫布中央：看不到；draw_figure 重畫回報失敗、原圖不變", async () => {
    const zero: FigureSpec = { view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 }, elements: [{ type: "text", at: [0, 0], text: "標籤", size: 0 }] };
    expect(renderFigure(zero).drawn).toBe(false);
    expect(await redrawFails(zero)).toBe(true);
    expect(await redrawFails({ ...zero, animation: { duration: 2 } })).toBe(true);
  });
});
