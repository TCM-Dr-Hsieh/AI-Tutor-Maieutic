/**
 * 混合圖形與 SVG 動畫：第 14 輪審查（docs/review/mixed-shapes.md §23）
 * 1. 公式（巢狀 <svg>）裡的東西用公式的框判斷在不在畫布裡：MathJax 公式裡都有 transform，
 *    原本先看 transform、範圍算不出來就當作看得到，整個在畫布外的公式也算看得到 → 空白圖取代原圖
 * 2. 混合標籤（文字＋公式）的一般文字先照瀏覽器處理空白再量寬：尾端的空白不再把整組往左拉
 */
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { renderAnimatedFigure } from "./animate";
import { mixedSegments, renderFigure, type FigureSpec } from "./dsl";
import { setDrawTools } from "./measure";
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

async function redraw(spec: FigureSpec): Promise<{ ok: boolean; kept: boolean }> {
  const original = "<svg><circle r='3'/></svg>";
  const host = memoryHost("前面\n![原圖](figures/fig-old.svg)\n後面", { "figures/fig-old.svg": original });
  const r = await executeTool("draw_figure", { spec, caption: "新圖", replace_path: "figures/fig-old.svg" }, host, { mode: "teach", boardEdits: 0 });
  return { ok: r.ok, kept: host.board === "前面\n![原圖](figures/fig-old.svg)\n後面" && host.figures.get("figures/fig-old.svg") === original && host.figures.size === 1 };
}

afterEach(() => setDrawTools(undefined));

/** 像 MathJax 輸出的公式：巢狀 <svg>，裡面的 <g> 有 transform */
const formula = (x: number, attrs = "", inner = `<path d="M0 0L500 500"/>`) =>
  `<svg x="${x}" y="100" width="45" height="38" viewBox="0 -833 1008 844"${attrs}><g stroke="currentColor" fill="currentColor" stroke-width="0" transform="scale(1,-1)">${inner}</g></svg>`;

describe("1. 公式用它的框判斷在不在畫布裡", () => {
  // 第 15 輪起：裡面的東西照公式的座標換算（這個路徑在框的左半邊：x 到 x + 22.3）
  it("svgPaints：框整個在畫布外 → 看不到；跨在邊上、在裡面 → 看得到（裡面的 transform 照公式的座標換算）", () => {
    expect(svgPaints(formula(540), VP)).toBe(false);
    expect(svgPaints(formula(480), VP)).toBe(false); // 剛好碰到邊：一個像素也沒有
    expect(svgPaints(formula(460), VP)).toBe(true);
    expect(svgPaints(formula(200), VP)).toBe(true);
    expect(svgPaints(formula(-45), VP)).toBe(false);
    expect(svgPaints(formula(-44), VP)).toBe(false); // 框露出 1 px，但裡面的路徑在 −44～−21.7
    expect(svgPaints(formula(-20), VP)).toBe(true);
  });

  it("框算不出來時當作看得到：它自己有 transform、寬高不是數字；overflow 是 visible 或 auto 時不裁（第 15 輪起照座標算）", () => {
    expect(svgPaints(`<g transform="translate(-400,0)">${formula(540)}</g>`, VP)).toBe(true); // 第 15 輪起照上層的 transform 換算：在 140
    expect(svgPaints(`<g transform="translate(100,0)">${formula(400)}</g>`, VP)).toBe(false); // 在 500
    expect(svgPaints(formula(540, ` transform="translate(-400,0)"`), VP)).toBe(true);
    expect(svgPaints(formula(540).replace(`width="45"`, `width="100%"`), VP)).toBe(true);
    expect(svgPaints(formula(540).replace(`width="45"`, `width="8ex"`), VP)).toBe(true);
    expect(svgPaints(formula(540).replace(` width="45"`, ""), VP)).toBe(true);
    // 不裁時，伸出框外的部分也畫（這個路徑從框往左伸 893 px）
    const wide = `<path d="M-20000 0H0V-500H-20000Z"/>`;
    expect(svgPaints(formula(540, "", wide), VP)).toBe(false);
    expect(svgPaints(formula(540, ` overflow="visible"`, wide), VP)).toBe(true);
    expect(svgPaints(formula(540, ` overflow="auto"`, wide), VP)).toBe(true);
    expect(svgPaints(formula(540, ` style="color: red; overflow: visible"`, wide), VP)).toBe(true);
    expect(svgPaints(formula(540, ` overflow="visible"`), VP)).toBe(false);
    // 寫了 hidden、px 單位：照框判斷
    expect(svgPaints(formula(540, ` overflow="hidden"`, wide), VP)).toBe(false);
    expect(svgPaints(formula(540, "", wide).replace(`width="45"`, `width="45px"`), VP)).toBe(false);
    // 框算不出來時，裡面沒有 transform 的圖形也不能照公式裡的座標算（d 的座標在 0～500，看起來在畫布裡）
    expect(svgPaints(`<svg x="540" y="100" viewBox="0 0 10 10"><path d="M600 100L700 200"/></svg>`, VP)).toBe(true);
  });

  it("寬或高是 0 的公式：什麼也不畫，但填色本身看得到（paintable：動畫裡寬度從 0 長出來時中間會看得到）", () => {
    const zeroW = formula(200).replace(`width="45"`, `width="0"`);
    const zeroH = formula(200).replace(`height="38"`, `height="0"`);
    expect(svgPaints(zeroW, VP)).toBe(false);
    expect(svgPaints(zeroH, VP)).toBe(false);
    expect(paintInfo(zeroW, VP)).toMatchObject({ paints: false, paintable: true, visible: false });
    expect(paintInfo(zeroW, VP).allBox).not.toBeNull();
  });

  // 第 15 輪起：照公式的座標換算後實際畫一次（review-round15.test.ts）
  it("公式裡的文字（\\text{中文}）：照公式的座標換算後實際畫一次，不用外層座標", () => {
    const drawn: number[][] = [];
    let answer = false;
    setDrawTools({
      ink: () => ({ left: 0, right: 800, ascent: 700, descent: 100 }),
      paintsInside: (_shape, _paint, m) => (drawn.push([...m]), answer),
    });
    const text = `<text transform="scale(1,-1)" font-size="884px" font-family="serif">中</text>`;
    expect(svgPaints(formula(460, "", text), VP)).toBe(false); // 跨在右邊：照實際畫的結果
    answer = true;
    expect(svgPaints(formula(460, "", text), VP)).toBe(true);
    expect(drawn.length).toBe(2);
    expect(drawn[0][0]).toBeCloseTo(45 / 1008); // 公式的縮放
    expect(drawn[0][4]).toBeCloseTo(460);
    expect(svgPaints(formula(540, "", text), VP)).toBe(false); // 整個在畫布外：不用畫
    expect(drawn.length).toBe(2);
    // 一般的文字（不在公式裡）跨在邊上時照舊實際畫一次
    expect(svgPaints(`<text x="470" y="50">A</text>`, VP)).toBe(true);
    expect(drawn.at(-1)).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it("paintInfo：整個在畫布外的公式範圍算得出來（動畫判斷兩格都在畫布同一邊外面用）", () => {
    const info = paintInfo(formula(540), VP);
    expect(info.visible).toBe(false);
    expect(info.allBox).not.toBeNull();
    expect(info.allBox!.x0).toBeGreaterThanOrEqual(539);
    expect(paintInfo(`<g transform="rotate(10)">${formula(540)}</g>`, VP).allBox).toBeNull(); // 第 15 輪起：上面只有平移時算得出來
    expect(paintInfo(`<g transform="translate(1,0)">${formula(540)}</g>`, VP).allBox!.x0).toBeGreaterThanOrEqual(540);
  });

  // 畫布 480×360、view -2～2：x = 3.95 約 540 px（公式 540～586），x = 3 約 468 px（468～514，跨在右邊）
  const VIEW = { xMin: -2, xMax: 2, yMin: -2, yMax: 2 };
  const outside: FigureSpec = { view: VIEW, elements: [{ type: "text", at: [3.95, 0], text: "$x^2$", size: 40, anchor: "start" }] };
  const straddle: FigureSpec = { view: VIEW, elements: [{ type: "text", at: [3, 0], text: "$x^2$", size: 40, anchor: "start" }] };

  it("檢查者的例子：靠左放在 x = 540 px 的 $x^2$：看不到；draw_figure 重畫（靜態圖、動畫）回報失敗、原圖不變", async () => {
    expect(renderFigure(outside).svg).toMatch(/<svg x="540\.2"[^>]*>[^<]*<g [^>]*transform="scale\(1,-1\)"/); // MathJax 的公式裡有 transform
    expect(renderFigure(outside).drawn).toBe(false);
    expect(renderAnimatedFigure({ ...outside, animation: { duration: 2 } }).drawn).toBe(false);
    expect(await redraw(outside)).toEqual({ ok: false, kept: true });
    expect(await redraw({ ...outside, animation: { duration: 2 } })).toEqual({ ok: false, kept: true });
  });

  it("跨在畫布邊上的公式照常畫出來", async () => {
    expect(renderFigure(straddle).drawn).toBe(true);
    expect(renderAnimatedFigure({ ...straddle, animation: { duration: 2 } }).drawn).toBe(true);
    expect((await redraw(straddle)).ok).toBe(true);
  });

  it("其他圖形的標籤是公式、整個在畫布外：標籤看不到（點在畫布裡照常畫）", () => {
    const r = renderFigure({ view: VIEW, elements: [{ type: "point", at: [0, 0], label: "$x^2$" }, { type: "text", at: [3.95, 0], text: "$y$", size: 40 }] });
    expect(r.drawn).toBe(true);
    expect(r.visibleElements).toEqual([0]);
  });
});

describe("2. 混合標籤的空白", () => {
  const VIEW = { xMin: -2, xMax: 2, yMin: -2, yMax: 2 };
  const label = (text: string, anchor: "start" | "middle" | "end") => renderFigure({ view: VIEW, elements: [{ type: "text", at: [0, 0], text, size: 40, anchor }] }).svg;

  it("mixedSegments：整個標籤開頭、結尾的空白拿掉，連續空白合一、換行和 Tab 變空白，分隔空白留著，不換行空白照留", () => {
    expect(mixedSegments([{ tex: false, text: "A " }, { tex: true, text: "x" }, { tex: false, text: "        " }])).toEqual([
      { tex: false, text: "A " },
      { tex: true, text: "x" },
    ]);
    expect(mixedSegments([{ tex: false, text: " \t A\n\n" }, { tex: true, text: "x" }, { tex: false, text: "  B  " }])).toEqual([
      { tex: false, text: "A " },
      { tex: true, text: "x" },
      { tex: false, text: " B" },
    ]);
    expect(mixedSegments([{ tex: true, text: "x" }, { tex: false, text: "   " }, { tex: true, text: "y" }])).toEqual([
      { tex: true, text: "x" },
      { tex: false, text: " " },
      { tex: true, text: "y" },
    ]);
    expect(mixedSegments([{ tex: false, text: "A " }, { tex: true, text: "x" }, { tex: false, text: "  " }])).toEqual([
      { tex: false, text: "A " },
      { tex: true, text: "x" },
      { tex: false, text: "  " },
    ]);
    expect(mixedSegments([{ tex: true, text: "x  y" }])).toEqual([{ tex: true, text: "x  y" }]); // 公式裡的空白不動
  });

  it("檢查者的例子：40 px、靠右對齊的「A $x$」加八個空白：和沒有空白時一模一樣；開頭的空白、換行也一樣", () => {
    for (const anchor of ["start", "middle", "end"] as const) {
      const plain = label("A $x$", anchor);
      expect(label("A $x$        ", anchor)).toBe(plain);
      expect(label("   A $x$", anchor)).toBe(plain);
      expect(label("A\n\t $x$\n", anchor)).toBe(plain);
    }
  });

  it("文字和公式之間的分隔空白留著：公式在「A 」後面一個空白；「$x$ B」的 B 在公式後面一個空白（瀏覽器不畫開頭的空白，改挪位置）", () => {
    // 靠右對齊在 240：總寬 = 「A 」44 + 公式 25.88
    // 第 15 輪起寬度照字型量；沒有瀏覽器時照字元估、寧可寬（「A 」38.84、空白 11.12）
    const a = label("A $x$", "end");
    expect(a).toContain(`<text x="175.28" y="180" font-size="40" fill="#1f2937">A</text><svg x="214.12"`);
    // 靠左在 240：公式 240～265.88，B 在一個空白後面
    const b = label("$x$ B", "start");
    expect(b).toMatch(/<svg x="240"[\s\S]*<text x="277" y="180" font-size="40" fill="#1f2937">B<\/text>/);
    // 兩個公式中間的空白：沒有空的 <text>，第二個公式挪一個空白
    const c = label("$x$   $x$", "start");
    expect(c).not.toMatch(/<text[^>]*>\s*<\/text>/);
    expect(c).toMatch(/<svg x="240"[\s\S]*<svg x="277"/);
  });

  it("不換行空白照留（瀏覽器會畫它的寬度）", () => {
    expect(label("A $x$", "start")).toContain(`>A </text>`);
  });

  it("只有文字的標籤照舊交給瀏覽器處理空白（不改）", () => {
    expect(label("  W   ", "end")).toContain(`text-anchor="end" fill="#1f2937">  W   </text>`);
  });
});
