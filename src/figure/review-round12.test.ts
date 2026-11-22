/**
 * 混合圖形與 SVG 動畫：第 12 輪審查（docs/review/mixed-shapes.md §21）
 * 文字的寬度：
 * - SVG 文字裡的 &amp; 是一個字（原本當成五個字，畫布外的「A & B」算看得到 → 空白圖取代原圖）
 * - 照字元估寬（W 約 0.94、i 約 0.22 個字級），不再一律 0.7（部分露出的 W 被判成看不到）
 * - App 裡（瀏覽器）用 canvas 實際量，和畫 SVG 的是同一套字型
 */
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { renderAnimatedFigure } from "./animate";
import { renderFigure, type FigureSpec } from "./dsl";
import { decodeEntities, estimateTextInk, estimateTextWidth, setDrawTools, textInk } from "./measure";
import { svgPaints } from "./visible";
import { FIGURE_FONT } from "./font";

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

afterEach(() => setDrawTools(undefined));

describe("文字的寬度", () => {
  it("decodeEntities：字元參照換回原本的字", () => {
    expect(decodeEntities("A &amp; B")).toBe("A & B");
    expect(decodeEntities("&lt;x&gt; &quot;y&quot; &apos;z&apos;")).toBe(`<x> "y" 'z'`);
    expect(decodeEntities("&#38;&#x26;&#X3C;")).toBe("&&<");
    expect(decodeEntities("&nbsp; &bogus; &#99999999;")).toBe("&nbsp; &bogus; &#99999999;");
  });

  it("照字元估：寬字、窄字、中日韓、其他", () => {
    expect(estimateTextWidth("W", 40)).toBeCloseTo(37.76);
    expect(estimateTextWidth("i", 40)).toBeCloseTo(8.88);
    expect(estimateTextWidth("A & B", 40)).toBeCloseTo((667 + 278 + 667 + 278 + 667) * 0.04);
    expect(estimateTextWidth("中文", 20)).toBe(40);
    expect(estimateTextWidth("αβ", 10)).toBeCloseTo(13);
  });

  it("有量文字的方法時用量的墨水範圍（App 裡是瀏覽器的 canvas），量不出來時用估的；測試環境預設用估的", () => {
    const seen: string[] = [];
    setDrawTools({
      ink: (text, size, family, anchor) => {
        seen.push(`${text}|${size}|${family}|${anchor}`);
        return text === "?" ? null : { left: 1, right: 2, ascent: 3, descent: 4 };
      },
    });
    expect(textInk("W", 40, FIGURE_FONT, "end")).toEqual({ left: 1, right: 2, ascent: 3, descent: 4 });
    expect(textInk("?", 40, FIGURE_FONT, "end")).toEqual(estimateTextInk("?", 40, "end"));
    // svgPaints 量的是換回來的字、繼承下來的字級、字型、對齊方式
    svgPaints(`<g font-family="X" text-anchor="middle"><text x="0" y="50" font-size="30">A &amp; B</text></g>`, VP);
    expect(seen).toContain("A & B|30|X|middle");
    svgPaints(`<text x="0" y="50" font-size="30">Q</text>`, VP);
    expect(seen).toContain(`Q|30|${FIGURE_FONT}|start`);
    // 量到的範圍決定看不看得到：墨水在 x 的左邊 1、右邊 2（x = 481 時墨水剛好從 480 開始，一個像素也沒有）
    expect(svgPaints(`<text x="480.5" y="50" font-size="30">Q</text>`, VP)).toBe(true);
    expect(svgPaints(`<text x="481" y="50" font-size="30">Q</text>`, VP)).toBe(false);
    setDrawTools(undefined);
    expect(textInk("W", 40, FIGURE_FONT, "end")).toEqual({ left: 37.76, right: 0, ascent: 40, descent: 12 }); // jsdom／Node：沒有瀏覽器可以量
  });

  it("和畫布有重疊的文字實際畫一次（App 裡用 canvas 看有沒有像素；第 17 輪起整個在裡面也畫）；整個在外面不用畫", () => {
    const drawn: number[] = [];
    let answer: boolean | null = false;
    setDrawTools({
      ink: () => ({ left: 0, right: 20, ascent: 10, descent: 2 }),
      paintsInside: (shape) => {
        drawn.push(shape.kind === "text" ? shape.x : NaN);
        return answer;
      },
    });
    expect(svgPaints(`<text x="100" y="50">A</text>`, VP)).toBe(false); // 整個在裡面：照實際畫的結果（這裡回答沒有像素）
    expect(svgPaints(`<text x="500" y="50">A</text>`, VP)).toBe(false); // 整個在外面：不用畫
    expect(drawn).toEqual([100]);
    expect(svgPaints(`<text x="470" y="50">A</text>`, VP)).toBe(false); // 跨在右邊：照實際畫的結果（沒有像素）
    answer = true;
    expect(svgPaints(`<text x="470" y="50">A</text>`, VP)).toBe(true);
    answer = null; // 畫不出來：照範圍（有重疊就算）
    expect(svgPaints(`<text x="470" y="50">A</text>`, VP)).toBe(true);
    expect(drawn).toEqual([100, 470, 470, 470]);
  });

  it("估的範圍：依對齊方式往哪邊長", () => {
    expect(estimateTextInk("W", 40, "start")).toMatchObject({ left: 0, right: 37.76 });
    expect(estimateTextInk("W", 40, "middle")).toMatchObject({ left: 18.88, right: 18.88 });
  });

  it("只有空白的文字什麼也不畫", () => {
    expect(svgPaints(`<text x="100" y="100" font-size="20">   </text>`, VP)).toBe(false);
    expect(svgPaints(`<text x="100" y="100" font-size="20"> &#32; </text>`, VP)).toBe(false);
    expect(svgPaints(`<text x="100" y="100" font-size="20"> a </text>`, VP)).toBe(true);
  });
});

describe("檢查者的例子", () => {
  it("靠右對齊、整個在畫布外的「A & B」：看不到（不再把 &amp; 算成五個字）", () => {
    // 字級 40，估寬約 102 px：右緣在 590，左緣約 488（畫布 480）
    expect(svgPaints(`<text x="590" y="100" font-size="40" text-anchor="end">A &amp; B</text>`, VP)).toBe(false);
    expect(svgPaints(`<text x="570" y="100" font-size="40" text-anchor="end">A &amp; B</text>`, VP)).toBe(true); // 左緣約 468：露出一部分
  });

  it("40 px 的 W 靠右對齊在 x = 511：部分露出，看得到（寬約 38 px，左緣約 473）", () => {
    expect(svgPaints(`<text x="511" y="100" font-size="40" text-anchor="end">W</text>`, VP)).toBe(true);
    expect(svgPaints(`<text x="511" y="100" font-size="40" text-anchor="end">i</text>`, VP)).toBe(false); // 窄字只有 9 px，在畫布外
  });

  // 畫布 480×360、view -2～2：x = 3.16 約在右緣（480 px）
  const VIEW = { xMin: -2, xMax: 2, yMin: -2, yMax: 2 };
  const label = (x: number, text: string, size: number): FigureSpec => ({ view: VIEW, elements: [{ type: "text", at: [x, 0], text, size, anchor: "end" }] });

  it("draw_figure 用 replace_path 重畫：整個在畫布外的「A & B」（靜態圖、動畫）回報失敗、原圖不變；部分露出的 W 成功", async () => {
    // 4.6 單位約 590 px；字寬約 102 px → 左緣約 488，在畫布外
    const outside = label(4.6, "A & B", 40);
    expect(renderFigure(outside).svg).toContain("A &amp; B");
    for (const spec of [outside, { ...outside, animation: { duration: 2 } }]) {
      const original = "<svg><circle r='3'/></svg>";
      const host = memoryHost("前面\n![原圖](figures/fig-old.svg)\n後面", { "figures/fig-old.svg": original });
      const r = await executeTool("draw_figure", { spec, caption: "新圖", replace_path: "figures/fig-old.svg" }, host, { mode: "teach", boardEdits: 0 });
      expect(r.ok).toBe(false);
      expect(host.board).toBe("前面\n![原圖](figures/fig-old.svg)\n後面");
      expect(host.figures.get("figures/fig-old.svg")).toBe(original);
    }
    // 3.56 單位約 511 px；W 寬約 38 px → 左緣約 473，露出一部分
    const w = label(3.56, "W", 40);
    expect(renderFigure(w).drawn).toBe(true);
    expect(renderAnimatedFigure({ ...w, animation: { duration: 2 } }).drawn).toBe(true);
    const host = memoryHost("![原圖](figures/fig-old.svg)", { "figures/fig-old.svg": "<svg/>" });
    const r = await executeTool("draw_figure", { spec: w, caption: "W", replace_path: "figures/fig-old.svg" }, host, { mode: "teach", boardEdits: 0 });
    expect(r.ok).toBe(true);
  });
});
