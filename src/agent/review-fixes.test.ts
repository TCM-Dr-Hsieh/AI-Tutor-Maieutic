/** 針對外部審查找到的問題所加的回歸測試。 */
import { describe, expect, it } from "vitest";
import { asSurd, executeTool, residual, type TurnState, type WhiteboardHost } from "./tools";
import { advanceBlame, blameCheckpoints, blameStats, createOrigins, makeCheckpoint, unifiedDiff, type Checkpoint } from "../lib/history";
import { renderFigure, safeStep } from "../figure/dsl";
import { assetAliases, imagePaths } from "../lib/problems";
import { adoptOrphans, addSession, referencedFigures } from "../lib/workspace";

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

describe("calculate verifies solutions", () => {
  it("solves x^2+y^2=25, y=4 correctly instead of trusting the solver", async () => {
    const r = await executeTool("calculate", { equations: ["x^2+y^2=25", "y=4"], variables: ["x", "y"] }, host(""), { mode: "hint", boardEdits: 0 });
    expect(r.content).toContain("x = 3、y = 4");
    expect(r.content).toContain("x = -3、y = 4");
    expect(r.content).not.toMatch(/實數解[^\n]*x = 21/);
  });

  it("checks residuals and recognizes square roots", () => {
    expect(residual("x^2+y^2=25", { x: 3, y: 4 })).toBe(0);
    expect(residual("x^2+y^2=25", { x: 21, y: 4 })).toBeGreaterThan(1);
    expect(asSurd(Math.sqrt(12))).toBe("2sqrt(3)");
    expect(asSurd(-Math.sqrt(2))).toBe("-sqrt(2)");
    expect(asSurd(3)).toBeNull();
  });
});

describe("one-step mode limits", () => {
  it("counts annotate_image as a board change", async () => {
    const h = host("");
    const turn: TurnState = { mode: "step", boardEdits: 0 };
    await executeTool("generate_image", { prompt: "heart", caption: "心臟", insert_before_line: 1 }, h, turn);
    const path = /\((figures\/[^)]+)\)/.exec(h.board)![1];
    await executeTool("annotate_image", { path, labels: [{ text: "右心房", at: [0.1, 0.1] }] }, h, turn);
    expect(turn.boardEdits).toBe(2);
    const third = await executeTool("annotate_image", { path: /\((figures\/[^)]+)\)/.exec(h.board)![1], labels: [] }, h, turn);
    expect(third.ok).toBe(false);
  });

  it("refuses to rewrite the student's lines in step mode, but allows it in chat", async () => {
    const lines = ["我的算式 3x=12", "AI 的步驟"];
    const h = host(lines.join("\n"), ["typing", "agent"]);
    const step = await executeTool("edit_whiteboard", { operations: [{ op: "replace", line: 1, content: "改掉" }] }, h, { mode: "step", boardEdits: 0 });
    expect(step.ok).toBe(false);
    expect(h.board.split("\n")[0]).toBe("我的算式 3x=12");
    const own = await executeTool("edit_whiteboard", { operations: [{ op: "replace", line: 2, content: "AI 的步驟（修正）" }] }, h, { mode: "step", boardEdits: 0 });
    expect(own.ok).toBe(true);
    const chat = await executeTool("edit_whiteboard", { operations: [{ op: "replace", line: 1, content: "學生要求修正" }] }, h, { mode: "chat", boardEdits: 0 });
    expect(chat.ok).toBe(true);
  });
});

describe("history", () => {
  function build(steps: Array<[string, Checkpoint["source"]]>): Checkpoint[] {
    const cps: Checkpoint[] = [];
    for (const [text, source] of steps) {
      const cp = makeCheckpoint(cps, text, source);
      if (cp) cps.push(cp);
    }
    return cps;
  }

  it("keeps AI authorship when a version is restored after clearing", () => {
    const cps = build([
      ["學生寫的", "typing"],
      [["學生寫的", "AI 寫的步驟"].join("\n"), "agent"],
      ["", "restore"],
      [["學生寫的", "AI 寫的步驟"].join("\n"), "restore"],
    ]);
    const blame = blameCheckpoints(cps);
    expect(blame.map((b) => b.source)).toEqual(["typing", "agent"]);
    expect(blameStats(blame)).toEqual({ typing: 1, agent: 1 });
  });

  it("does not treat new text written during a restore as known", () => {
    const b = advanceBlame([], "全新的一行", "restore", 1, createOrigins());
    expect(b[0].source).toBe("restore");
  });

  it("keeps deleted '---' lines in the diff", () => {
    const d = unifiedDiff(["標題", "---", "內容"].join("\n"), ["標題", "內容"].join("\n"));
    expect(d.split("\n")).toContain("----");
  });
});

describe("drawing guards", () => {
  it("falls back to an automatic step for zero, negative or tiny steps", () => {
    expect(safeStep(0, 10)).toBeGreaterThan(0);
    expect(safeStep(-1, 10)).toBeGreaterThan(0);
    expect(safeStep(0.0001, 10)).toBeGreaterThan(0.01);
    expect(safeStep(2, 10)).toBe(2);
  });

  it("renders quickly with hostile parameters", () => {
    const t0 = Date.now();
    renderFigure({
      view: { xMin: 1e20, xMax: 1e20 + 100, yMin: 0, yMax: 10, aspect: "fit" },
      axes: { x: { step: 1 }, y: { step: 0 }, grid: 0.000001 },
      elements: [{ type: "arc", center: [0, 0], radius: 1, start: 0, end: 1e9 }],
    });
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe("problem images", () => {
  it("finds image references that have a title", () => {
    expect(imagePaths(`![圖一](images/a.png "圖一說明") 與 ![](<images/b c.png>)`)).toEqual(["images/a.png", "images/b c.png"]);
    expect(imagePaths(`![圖](images/x.png)`)).toEqual(["images/x.png"]);
  });

  it("maps bare file names to images/ paths for multi-file imports", () => {
    const a = assetAliases({ "fig1.png": "blob:1" });
    expect(a["images/fig1.png"]).toBe("blob:1");
    expect(a["fig1.png"]).toBe("blob:1");
  });
});

describe("workspace recovery and export", () => {
  it("adopts orphaned sessions into the index", () => {
    const idx = addSession(null, undefined, "a");
    const fixed = adoptOrphans(idx, [{ id: "a" }, { id: "lost" }]);
    expect(fixed.sessions.map((s) => s.name)).toEqual(["第 1 刷", "復原的紀錄 1"]);
  });

  it("exports figures referenced by older versions too", () => {
    const figs = referencedFigures({
      markdown: "![新](figures/new.svg)",
      checkpoints: [{ seq: 1, time: "", source: "figure", text: "![舊](figures/old.svg)" }],
      figures: { "figures/new.svg": "<svg/>", "figures/old.svg": "<svg/>", "figures/unused.svg": "<svg/>" },
    });
    expect(figs.sort()).toEqual(["figures/new.svg", "figures/old.svg"]);
  });
});
