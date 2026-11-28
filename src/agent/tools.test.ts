import { describe, expect, it } from "vitest";
import { executeTool, latexWarnings, repairLatexEscapes, type TurnState, type WhiteboardHost } from "./tools";
import { readFigureMeta } from "../figure/svgFile";

function memoryHost(initial = ""): WhiteboardHost & { board: string; figures: Map<string, string>; edits: string[] } {
  const h = {
    board: initial,
    figures: new Map<string, string>(),
    edits: [] as string[],
    getMarkdown: () => h.board,
    applyAgentEdit(md: string, note: string) {
      h.board = md;
      h.edits.push(note);
    },
    saveFigure(path: string, svg: string) {
      h.figures.set(path, svg);
    },
    getFigure: (path: string) => h.figures.get(path),
    svgToPng: async () => null,
    generateImage: async () => ({ dataUrl: "data:image/png;base64,AAAA", width: 100, height: 80 }),
  };
  return h;
}

describe("repairLatexEscapes", () => {
  it("restores backslashes that JSON turned into control characters", () => {
    const broken = { content: "$\frac{1}{2} \times 3$", nested: ["\beta", "\right)"] };
    const fixed = repairLatexEscapes(broken);
    expect(fixed.content).toBe("$\\frac{1}{2} \\times 3$");
    expect(fixed.nested).toEqual(["\\beta", "\\right)"]);
  });

  it("leaves normal newlines alone", () => {
    expect(repairLatexEscapes({ c: "a\nb" }).c).toBe("a\nb");
  });
});

describe("latexWarnings", () => {
  it("flags only new lines whose formulas do not parse", () => {
    const before = "$\\frac{1}{2$";
    const after = ["$\\frac{1}{2$", "$x^{2$"].join("\n");
    const w = latexWarnings(before, after);
    expect(w).toHaveLength(1);
    expect(w[0]).toContain("第 2 行");
  });

  // $$ 公式區塊的開頭、結尾和白板顯示一樣（lib/mathBlock.ts；2026-11-28 子 agent 第四次複查 P2）：
  // 原本只認整行剛好是 $$，下面兩種寫法最後那行被當成新的開頭，把後面的段落吞進去檢查，回報假的錯誤
  it("$$\\begin{aligned} … 單獨 $$、單獨 $$ … \\end{cases}$$：顯示正常就不警告", () => {
    for (const block of [
      ["$$\\begin{aligned}", "a &= b \\\\", "c &= d", "\\end{aligned}", "$$"],
      ["$$", "f = \\begin{cases}", "1 & x>0 \\\\", "0 & x\\le 0", "\\end{cases}$$"],
    ]) {
      const after = ["前言", ...block, "", "後面的段落 $y$", "", "$$", "z^2", "$$"].join("\n");
      expect(latexWarnings("", after)).toEqual([]);
    }
  });

  it("這種寫法裡真的寫錯：照樣報出來（第一行、最後一行 $$ 前面的內容也檢查）", () => {
    const wrongInside = ["$$\\begin{aligned}", "a &= \\frac{1", "\\end{aligned}", "$$", "", "後面的段落 $y$"].join("\n");
    const w = latexWarnings("", wrongInside);
    expect(w).toHaveLength(1);
    expect(w[0]).toContain("第 1 行");
    // 錯字只在開頭那一行（$$ 後面）、只在結尾那一行（$$ 前面）：漏看那一行就抓不到
    expect(latexWarnings("", ["$$\\frac{1{2", "x", "$$"].join("\n"))).toHaveLength(1);
    expect(latexWarnings("", ["$$", "x", "\\frac{1$$"].join("\n"))).toHaveLength(1);
  });

  // 程式碼、公式區塊的範圍照閱讀模式的解析器（和白板顯示、結構檢查同一套；另一個 AI 第 2 次複查記下的既有差異）
  it("清單裡、縮排四格的程式碼範例裡的 $ 不當成公式檢查", () => {
    expect(latexWarnings("", ["- 範例：", "", "  ```js", "  const s = `$x^{2$`;", "  ```", "", "- ```sh", "  echo $x^{2$", "  ```"].join("\n"))).toEqual([]);
    expect(latexWarnings("", ["文字", "", "    price = $x^{2$", "", "$y$"].join("\n"))).toEqual([]);
  });

  it("清單項目同一行開頭的 $$ 公式（閱讀模式是公式）照樣檢查；警告照行號排", () => {
    const w = latexWarnings("", ["文字 $x^{2$", "", "- $$", "  \\frac{1", "  $$"].join("\n"));
    expect(w).toHaveLength(2);
    expect(w[0]).toContain("第 1 行");
    expect(w[1]).toContain("第 3 行");
    // 沒改到的公式區塊（本來就寫錯）不重複警告
    const broken = ["$$", "\\frac{1", "$$"].join("\n");
    expect(latexWarnings(broken, `${broken}\n新的一行`)).toEqual([]);
  });

  it("程式碼區塊照 CommonMark 結束：```` 包住 ``` 的範例裡的公式不檢查", () => {
    const after = ["````md", "```", "$x^{2$", "```", "````", "$y$"].join("\n");
    expect(latexWarnings("", after)).toEqual([]);
  });
});

describe("executeTool", () => {
  it("edits the board with line ops and reports the new numbering", async () => {
    const host = memoryHost(["a", "b"].join("\n"));
    const turn: TurnState = { mode: "step", boardEdits: 0 };
    const r = await executeTool("edit_whiteboard", { operations: [{ op: "insert", line: 3, content: "c" }], summary: "加一行" }, host, turn);
    expect(r.ok).toBe(true);
    expect(host.board).toBe(["a", "b", "c"].join("\n"));
    // 新的行號在修改過程裡；最新的整份白板由 agent 迴圈附在所有訊息的最後面
    expect(r.content).toContain("+ 3: c");
  });

  it("does not offer board tools in hint mode", async () => {
    const host = memoryHost("a");
    const r = await executeTool("edit_whiteboard", { operations: [{ op: "delete", line: 1 }] }, host, { mode: "hint", boardEdits: 0 });
    expect(r.ok).toBe(false);
    expect(host.board).toBe("a");
  });

  it("stops a step turn from writing a third step", async () => {
    const host = memoryHost("");
    const turn: TurnState = { mode: "step", boardEdits: 0 };
    for (let i = 0; i < 2; i++) await executeTool("edit_whiteboard", { operations: [{ op: "insert", line: i + 1, content: `s${i}` }] }, host, turn);
    const third = await executeTool("edit_whiteboard", { operations: [{ op: "insert", line: 3, content: "s3" }] }, host, turn);
    expect(third.ok).toBe(false);
  });

  it("draws a figure, stores its spec and inserts it with blank lines around it", async () => {
    const host = memoryHost(["### 步驟 1", "說明"].join("\n"));
    const r = await executeTool(
      "draw_figure",
      { spec: { elements: [{ type: "point", at: [0, 0], name: "A" }, { type: "point", at: [2, 1], name: "B" }, { type: "segment", from: "A", to: "B" }] }, caption: "線段 AB", insert_before_line: 2 },
      host,
      { mode: "chat", boardEdits: 0 },
    );
    expect(r.ok).toBe(true);
    const lines = host.board.split("\n");
    expect(lines[1]).toBe("");
    expect(lines[2]).toMatch(/^!\[線段 AB\]\(figures\/fig-.+\.svg\)$/);
    expect(lines[3]).toBe("");
    const path = /\((figures\/[^)]+)\)/.exec(lines[2])![1];
    const meta = readFigureMeta(host.figures.get(path)!);
    expect(meta?.origin).toBe("dsl");
    expect(meta?.spec?.elements).toHaveLength(3);
  });

  it("annotates a generated image by replacing it with a new version", async () => {
    const host = memoryHost("");
    const gen = await executeTool("generate_image", { prompt: "a heart", caption: "心臟", insert_before_line: 1 }, host, { mode: "chat", boardEdits: 0 });
    expect(gen.ok).toBe(true);
    const oldPath = /\((figures\/[^)]+)\)/.exec(host.board)![1];
    const ann = await executeTool("annotate_image", { path: oldPath, labels: [{ text: "右心房", at: [0.1, 0.4], pointTo: [0.3, 0.45] }] }, host, { mode: "chat", boardEdits: 0 });
    expect(ann.ok).toBe(true);
    const newPath = /\((figures\/[^)]+)\)/.exec(host.board)![1];
    expect(newPath).not.toBe(oldPath);
    expect(host.figures.get(newPath)).toContain("右心房");
    expect(readFigureMeta(host.figures.get(newPath)!)?.labels).toHaveLength(1);
  });

  it("verifies arithmetic and solves equations", async () => {
    const host = memoryHost("");
    const r1 = await executeTool("calculate", { expression: "(180+15*sqrt(3))*2/sqrt(3)" }, host, { mode: "hint", boardEdits: 0 });
    expect(r1.content).toContain("237.846");
    const r2 = await executeTool("calculate", { equations: ["x+y=3", "x-y=1"], variables: ["x", "y"] }, host, { mode: "hint", boardEdits: 0 });
    expect(r2.content).toContain("x = 2");
  });
});
