/** 第二輪外部審查找到的問題的回歸測試。 */
import { describe, expect, it } from "vitest";
import { executeTool, satisfies, substituteVar, type WhiteboardHost } from "./tools";
import { blameCheckpoints, makeCheckpoint, type Checkpoint } from "../lib/history";
import { effectiveApiKey, DEFAULT_SETTINGS } from "../lib/settings";

function host(board: string, sources?: string[]): WhiteboardHost & { board: string } {
  const h = {
    board,
    figures: new Map<string, string>(),
    getMarkdown: () => h.board,
    applyAgentEdit(md: string) {
      h.board = md;
    },
    saveFigure(path: string, svg: string) {
      h.figures.set(path, svg);
    },
    getFigure: (path: string) => h.figures.get(path),
    svgToPng: async () => null,
    generateImage: async () => ({ dataUrl: "data:image/png;base64,AAAA", width: 100, height: 80 }),
    getLineSources: sources ? () => sources : undefined,
  };
  return h;
}

const SPEC = { elements: [{ type: "segment", from: [0, 0], to: [1, 1] }] };

describe("calculate: relative check and implicit multiplication", () => {
  it("rejects x = 2 for 10⁻⁷x² = 2×10⁻⁷", async () => {
    const r = await executeTool("calculate", { equations: ["1e-7*x^2=2e-7", "y=0"], variables: ["x", "y"] }, host(""), { mode: "hint", boardEdits: 0 });
    expect(r.content).toContain("sqrt(2)");
    expect(r.content).not.toMatch(/x = 2[、，]/);
    expect(satisfies("1e-7*x^2=2e-7", { x: 2 })).toBe(false);
    expect(satisfies("1e-7*x^2=2e-7", { x: Math.SQRT2 })).toBe(true);
  });

  it("accepts correct irrational roots in factored form", () => {
    expect(satisfies("(x^2-2)*(x+1)=0", { x: Math.SQRT2 })).toBe(true);
    expect(satisfies("x^2-5x+6=0", { x: 2 })).toBe(true);
    expect(satisfies("x+y=3", { x: 1 })).toBeNull();
  });

  it("solves systems written without multiplication signs", async () => {
    const r = await executeTool("calculate", { equations: ["2x^2 + 2y = 10", "2x + 2y = 8"], variables: ["x", "y"] }, host(""), { mode: "hint", boardEdits: 0 });
    expect(r.content).toContain("x ≈ 1.618033989");
    expect(r.content).toContain("x ≈ -0.618033989");
  });

  it("adds the missing multiplication signs when substituting", () => {
    expect(substituteVar("2x+x(x+1)", "x", "5-y")).toBe("2*(5-y)+(5-y)*((5-y)+1)");
    expect(substituteVar("exp(x)+max", "x", "1")).toBe("exp((1))+max");
  });
});

describe("dev key", () => {
  it("is only used for the default OpenRouter endpoint", () => {
    expect(effectiveApiKey({ ...DEFAULT_SETTINGS }, "dev")).toBe("dev");
    expect(effectiveApiKey({ ...DEFAULT_SETTINGS, baseUrl: "https://openrouter.ai/api/v1/" }, "dev")).toBe("dev");
    expect(effectiveApiKey({ ...DEFAULT_SETTINGS, baseUrl: "https://example.com/v1" }, "dev")).toBe("");
    expect(effectiveApiKey({ ...DEFAULT_SETTINGS, baseUrl: "https://example.com/v1", apiKey: "mine" }, "dev")).toBe("mine");
  });
});

describe("one-step mode protects the student's work", () => {
  it("does not let drawing tools replace the student's figure", async () => {
    const lines = ["![我的圖](figures/fig-student.svg)", "AI 的步驟"];
    const h = host(lines.join("\n"), ["figure", "agent"]);
    const r = await executeTool("draw_figure", { spec: SPEC, caption: "新圖", replace_path: "figures/fig-student.svg" }, h, { mode: "step", boardEdits: 0 });
    expect(r.modified).toBe(false);
    expect(h.board.split("\n")[0]).toBe(lines[0]);
    const chat = await executeTool("draw_figure", { spec: SPEC, caption: "新圖", replace_path: "figures/fig-student.svg" }, h, { mode: "chat", boardEdits: 0 });
    expect(chat.modified).toBe(true);
  });

  it("rejects fractional line numbers instead of rounding them", async () => {
    const h = host(["學生寫的", "AI 寫的"].join("\n"), ["typing", "agent"]);
    const r = await executeTool("edit_whiteboard", { operations: [{ op: "replace", line: "1.5", content: "改掉" }] }, h, { mode: "step", boardEdits: 0 });
    expect(r.ok).toBe(false);
    expect(h.board.split("\n")[0]).toBe("學生寫的");
  });
});

describe("history: identical lines keep their own authors", () => {
  function build(steps: Array<[string, Checkpoint["source"]]>): Checkpoint[] {
    const cps: Checkpoint[] = [];
    for (const [text, source] of steps) {
      const cp = makeCheckpoint(cps, text, source);
      if (cp) cps.push(cp);
    }
    return cps;
  }

  it("restores a whole version line by line", () => {
    const both = ["x = 2", "所以", "x = 2"].join("\n");
    const cps = build([
      ["x = 2", "typing"],
      [both, "agent"],
      ["", "restore"],
      [both, "restore"],
    ]);
    expect(blameCheckpoints(cps).map((b) => b.source)).toEqual(["typing", "agent", "agent"]);
  });

  it("hands out each known author once when restoring part of a version", () => {
    const cps = build([
      ["x = 2", "typing"],
      [["x = 2", "所以", "x = 2"].join("\n"), "agent"],
      ["", "restore"],
      [["x = 2", "x = 2"].join("\n"), "undo"],
    ]);
    expect(blameCheckpoints(cps).map((b) => b.source)).toEqual(["typing", "agent"]);
  });
});
