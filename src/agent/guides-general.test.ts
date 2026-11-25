/**
 * 工具指引的通用規則（SPEC §12.10）：繪圖分兩層（進階功能才要讀）、化學與 Python 每次都要讀；缺的指引一次補齊、不算次數；
 * 一次讀好幾篇；工具清單只在用得到時才有 read_tool_guide；指引裡的繪圖範例都畫得出來
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { executeTool, toolsForMode, type TurnState, type WhiteboardHost } from "./tools";
import { GUIDES, guidesForTools, requiredGuides } from "./guides";
import { advancedFeatures } from "../figure/advanced";
import { renderFigure } from "../figure/dsl";

function host(extra: Partial<WhiteboardHost> = {}): WhiteboardHost {
  let md = "第一行";
  return {
    getMarkdown: () => md,
    applyAgentEdit: (m) => {
      md = m;
    },
    saveFigure: () => undefined,
    getFigure: () => undefined,
    svgToPng: async () => null,
    generateImage: async () => {
      throw new Error("no");
    },
    ...extra,
  };
}
/** loaded：哪些指引這一輪已經送過、全文還在上下文裡 */
const turnWith = (loaded: string[]): TurnState => ({ mode: "teach", boardEdits: 0, guidesDelivered: new Set(loaded), hasInContext: (t) => loaded.some((n) => GUIDES[n].text.trim() === t) });

const BASIC = { view: { xMin: -3, xMax: 3, yMin: -3, yMax: 3 }, elements: [{ type: "circle", center: [0, 0], radius: 2 }, { type: "inequality", exprs: ["y>=x"] }, { type: "parametric", x: "cos(t)", y: "sin(t)", t: [0, 3] }] };
const SURFACE = { axes3d: true, elements: [{ type: "surface", expr: "x^2-y^2", x: [-1, 1], y: [-1, 1] }] };

describe("繪圖的進階功能", () => {
  it("3D、混合曲線、漸層算進階；隱函數、不等式、參數式、一般的多邊形與折線不算", () => {
    expect(advancedFeatures(BASIC)).toEqual([]);
    expect(advancedFeatures({ elements: [{ type: "polygon", points: [[0, 0]], curve: false }, { type: "polyline", points: [[0, 0]] }] })).toEqual([]);
    expect(advancedFeatures(SURFACE)).toEqual(["3D（axes3d）", "3D（surface）"]);
    expect(advancedFeatures({ view3d: { azimuth: 1 }, elements: [{ type: "point3d", at: [0, 0, 0] }] })).toEqual(["3D（view3d）", "3D（point3d）"]);
    expect(advancedFeatures({ elements: [{ type: "polygon", points: [], curve: [false, true], corners: [0], smooth: [1] }, { type: "polyline", points: [], arc: true }] })).toEqual([
      "混合曲線（curve）",
      "混合曲線（corners）",
      "混合曲線（smooth）",
      "混合曲線（arc）",
    ]);
    expect(advancedFeatures({ elements: [{ type: "rect", style: { fill: { type: "linear", colors: ["red-1", "red-5"] } } }, { type: "rect", style: { fill: "red-1" } }] })).toEqual(["漸層填色"]);
    expect(advancedFeatures(null)).toEqual([]);
  });

  it("要讀哪些：進階功能→進階繪圖、動畫→動畫、兩個都有→兩篇（進階繪圖在前）；化學、Python 每次", () => {
    expect(requiredGuides("draw_figure", BASIC)).toEqual([]);
    expect(requiredGuides("draw_figure", SURFACE)).toEqual(["figure"]);
    expect(requiredGuides("draw_figure", { ...SURFACE, animation: { duration: 3 } })).toEqual(["figure", "animation"]);
    expect(requiredGuides("draw_chem")).toEqual(["chem"]);
    expect(requiredGuides("run_python")).toEqual(["python"]);
    expect(requiredGuides("edit_whiteboard")).toEqual([]);
  });
});

describe("缺指引時擋下", () => {
  it("一般的圖不用讀；用到 3D 沒讀：不畫、不算次數、說明用到哪些進階功能、附上進階繪圖指引", async () => {
    const t = turnWith([]);
    expect((await executeTool("draw_figure", { spec: BASIC, caption: "圖" }, host(), t)).ok).toBe(true);
    const t2 = turnWith([]);
    const r = await executeTool("draw_figure", { spec: SURFACE, caption: "圖" }, host(), t2);
    expect(r.ok).toBe(false);
    expect(r.content).toMatch(/^這一輪還沒有讀「進階繪圖指引」，這次沒有畫、不算次數（用到的進階功能：3D（axes3d）、3D（surface））。/);
    expect(r.content).toContain(GUIDES.figure.marker);
    expect([t2.drawCalls, t2.animCalls]).toEqual([undefined, undefined]);
    const t3 = turnWith(["figure"]);
    expect((await executeTool("draw_figure", { spec: SURFACE, caption: "圖" }, host(), t3)).ok).toBe(true);
  });

  it("3D 動畫兩篇都沒讀：一次附上兩篇；動畫讀過了只補進階繪圖", async () => {
    const spec = { ...SURFACE, animation: { duration: 2 } };
    const both = await executeTool("draw_figure", { spec, caption: "圖" }, host(), turnWith([]));
    expect(both.content).toMatch(/還沒有讀「進階繪圖指引」「動畫製作技巧指引」/);
    expect(both.content.indexOf(GUIDES.figure.marker)).toBeLessThan(both.content.indexOf(GUIDES.animation.marker));
    const one = await executeTool("draw_figure", { spec, caption: "圖" }, host(), turnWith(["animation"]));
    expect(one.content).toContain(GUIDES.figure.marker);
    expect(one.content).not.toContain(GUIDES.animation.marker);
  });

  it("化學：沒讀不畫；讀過照常（格式錯照樣回化學圖的錯誤）", async () => {
    const t = { ...turnWith([]), chem: true };
    const r = await executeTool("draw_chem", { chem: { items: [] }, caption: "機構" }, host(), t);
    expect(r.content).toMatch(/^這一輪還沒有讀「化學機構圖指引」，這次沒有畫、不算次數。/);
    expect(t.drawCalls).toBeUndefined();
    const ok = await executeTool("draw_chem", { chem: { items: [] }, caption: "機構" }, host(), { ...turnWith(["chem"]), chem: true });
    expect(ok.content).toMatch(/化學圖沒有畫出來/);
  });

  it("Python：沒讀不執行、不算次數，附上這一輪最多執行幾次；讀過照常", async () => {
    const run = { maxRuns: () => 5, run: async () => ({ ok: true, content: "結果", summary: "Python" }) };
    const t = { ...turnWith([]), python: true } as TurnState;
    const h = host({ python: run as never });
    const r = await executeTool("run_python", { code: "1+1" }, h, t);
    expect(r.content).toMatch(/^這一輪還沒有讀「Python 資料分析指引」，這次沒有執行、不算次數。/);
    expect(r.content).toMatch(/## 目前的狀態\n- 這一輪最多執行 5 次/);
    expect(t.pythonRuns).toBeUndefined();
  });
});

describe("讀指引", () => {
  it("一次讀好幾篇；已經在上面的不重送；不認得的名稱另外說", async () => {
    const r = await executeTool("read_tool_guide", { names: ["figure", "animation", "music"] }, host(), turnWith(["animation"]));
    expect(r.ok).toBe(true);
    expect(r.content).toContain(GUIDES.figure.marker);
    expect(r.content).not.toContain(GUIDES.animation.marker);
    expect(r.content).toMatch(/「動畫製作技巧指引」已經在上面/);
    expect(r.content).toMatch(/沒有這個指引：「music」/);
    expect((await executeTool("read_tool_guide", { names: ["music"] }, host(), turnWith([]))).ok).toBe(false);
  });

  it("工具清單：用得到指引時才有 read_tool_guide，名稱只列這一輪用得到的；放在 reply 前面", () => {
    const names = (mode: Parameters<typeof toolsForMode>[0], o: Parameters<typeof toolsForMode>[1] = {}) => toolsForMode(mode, o).map((t) => t.function.name);
    const enumOf = (mode: Parameters<typeof toolsForMode>[0], o: Parameters<typeof toolsForMode>[1] = {}) =>
      (toolsForMode(mode, o).find((t) => t.function.name === "read_tool_guide")?.function.parameters as { properties: { names: { items: { enum: string[] } } } } | undefined)?.properties.names.items.enum;
    expect(enumOf("teach", { chem: true, python: true } as never)).toEqual(["figure", "animation", "chem", "python"]);
    expect(enumOf("teach")).toEqual(["figure", "animation"]);
    expect(names("hint")).not.toContain("read_tool_guide");
    expect(enumOf("hint", { python: true } as never)).toEqual(["python"]);
    expect(names("teach").slice(-2)).toEqual(["read_tool_guide", "reply"]);
    expect(guidesForTools(["draw_chem"])).toEqual(["chem"]);
  });
});

describe("工具說明瘦身", () => {
  it("draw_figure、draw_chem、run_python 的說明變短，寫了用之前先讀哪一篇", () => {
    const all = toolsForMode("teach", { chem: true, python: true } as never);
    const desc = (n: string) => all.find((t) => t.function.name === n)!.function.description;
    expect(desc("draw_figure").length).toBeLessThan(2900);
    expect(desc("draw_chem").length).toBeLessThan(400);
    expect(desc("run_python").length).toBeLessThan(300);
    expect(desc("draw_chem")).toContain('read_tool_guide(["chem"])');
    expect(desc("run_python")).toContain('read_tool_guide(["python"])');
  });
});

describe("指引裡的範例都畫得出來", () => {
  it("進階繪圖指引：每個 spec 都畫得出來、沒有警告", () => {
    const md = readFileSync("src/agent/guides/figure.md", "utf8");
    const blocks = [...md.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => m[1]);
    expect(blocks.length).toBeGreaterThanOrEqual(10);
    for (const b of blocks) {
      const r = renderFigure(JSON.parse(b));
      expect(r.drawn, b.slice(0, 60)).toBe(true);
      expect(r.warnings, b.slice(0, 60)).toEqual([]);
    }
  });
});
