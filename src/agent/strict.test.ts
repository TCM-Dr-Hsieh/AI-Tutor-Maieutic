import { describe, expect, it, vi } from "vitest";
import { executeTool, toolsForMode, type TurnState, type WhiteboardHost } from "./tools";
import { changedLines, parseVerdict, verdictText } from "../session/contentReview";

function makeHost(review?: WhiteboardHost["reviewWrite"]) {
  const state = { text: "## 筆記\n學生寫的第一行", figures: {} as Record<string, string> };
  const host: WhiteboardHost = {
    getMarkdown: () => state.text,
    applyAgentEdit: (md) => {
      state.text = md;
    },
    saveFigure: (p, svg) => {
      state.figures[p] = svg;
    },
    getFigure: (p) => state.figures[p],
    svgToPng: async () => null,
    generateImage: async () => ({ dataUrl: "data:image/png;base64,AA", width: 10, height: 10 }),
    getLineSources: () => state.text.split("\n").map(() => "typing"),
    reviewWrite: review,
    lectureImage: async () => ({ path: "ch01/s01/images/a.png", caption: "講義圖", dataUrl: "data:image/png;base64,AA", width: 10, height: 10 }),
  };
  return { host, state };
}

const insert = (text: string) => ({ operations: [{ op: "insert", line: 3, content: text }], summary: "寫一段" });
const turn = (mode: TurnState["mode"] = "teach"): TurnState => ({ mode, boardEdits: 0, lectureImages: true });

describe("嚴格模式：寫上白板前先審查", () => {
  it("沒通過：白板不變，退回審查意見；重寫後通過才寫入", async () => {
    const review = vi
      .fn()
      .mockResolvedValueOnce({ pass: false, feedback: "- 【要改】第 3 行：負負得負是錯的" })
      .mockResolvedValueOnce({ pass: true, feedback: "（沒有問題）" });
    const { host, state } = makeHost(review);
    const t = turn();
    const first = await executeTool("edit_whiteboard", insert("負數乘負數等於負數"), host, t);
    expect(first.ok).toBe(false);
    expect(first.content).toContain("負負得負是錯的");
    expect(first.content).toContain("還可以再試 2 次");
    expect(state.text).not.toContain("負數乘負數");
    expect(t.boardEdits).toBe(0);
    const second = await executeTool("edit_whiteboard", insert("負數乘負數等於正數"), host, t);
    expect(second.ok).toBe(true);
    expect(second.summary).toContain("已審查");
    expect(state.text).toContain("負數乘負數等於正數");
    // 審查員拿到改之前與改之後的白板
    expect(review.mock.calls[1][0]).toMatchObject({ mode: "teach", before: "## 筆記\n學生寫的第一行" });
  });

  it("沒通過 3 次就不能再寫入這一輪", async () => {
    const { host, state } = makeHost(vi.fn().mockResolvedValue({ pass: false, feedback: "- 【要改】錯" }));
    const t = turn("step");
    for (let i = 0; i < 3; i++) await executeTool("edit_whiteboard", insert(`第 ${i} 次`), host, t);
    const fourth = await executeTool("edit_whiteboard", insert("第四次"), host, t);
    expect(fourth.ok).toBe(false);
    expect(fourth.content).toContain("3 次沒有通過審查");
    expect(state.text).toBe("## 筆記\n學生寫的第一行");
  });

  it("審查員出錯：不寫入（fail-closed）", async () => {
    const { host, state } = makeHost(vi.fn().mockRejectedValue(new Error("連線失敗")));
    const out = await executeTool("edit_whiteboard", insert("新內容"), host, turn());
    expect(out.ok).toBe(false);
    expect(out.content).toContain("內容審查員沒有回應");
    expect(state.text).not.toContain("新內容");
  });

  it("圖：插入白板時審查，沒通過的圖檔不會存；只畫好沒插入的不審查", async () => {
    const review = vi.fn().mockResolvedValue({ pass: false, feedback: "- 【要改】圖的標籤指錯" });
    const { host, state } = makeHost(review);
    const spec = { elements: [{ type: "point", at: [0, 0], label: "O" }] };
    const placed = await executeTool("draw_figure", { spec, caption: "原點", insert_before_line: 3 }, host, turn());
    expect(placed.ok).toBe(false);
    expect(Object.keys(state.figures)).toHaveLength(0);
    expect(Object.keys(review.mock.calls[0][0].figures)).toHaveLength(1);
    const notPlaced = await executeTool("draw_figure", { spec, caption: "原點" }, host, turn());
    expect(notPlaced.ok).toBe(true);
    expect(Object.keys(state.figures)).toHaveLength(1);
    expect(review).toHaveBeenCalledTimes(1);
  });

  it("從講義插入的圖不審查；沒開嚴格模式時照常寫入", async () => {
    const review = vi.fn();
    const { host, state } = makeHost(review);
    const out = await executeTool("insert_lecture_image", { path: "images/a.png", insert_before_line: 3 }, host, turn("chat"));
    expect(out.ok).toBe(true);
    expect(review).not.toHaveBeenCalled();
    expect(state.text).toContain("講義圖");
    const plain = makeHost(undefined);
    await executeTool("edit_whiteboard", insert("直接寫入"), plain.host, turn());
    expect(plain.state.text).toContain("直接寫入");
  });
});

describe("內容審查員的輸出", () => {
  it("只有新增或改寫的行要審（考慮重複的行）", () => {
    expect(changedLines("a\nb\nb", "a\nb\nc\nb\nb\n\n")).toEqual([3, 5]);
  });
  it("有「要改」的問題就不通過；說不通過卻沒列原因也當成不通過", () => {
    expect(parseVerdict({ pass: true, issues: [{ problem: "用詞可以更白話", block: false }] }, false).pass).toBe(true);
    expect(parseVerdict({ pass: true, issues: [{ line: 3, problem: "概念錯", block: true }] }, false).pass).toBe(false);
    const v = parseVerdict({ pass: false, issues: [] }, false);
    expect(v.pass).toBe(false);
    expect(verdictText(v)).toContain("【要改】");
    expect(() => parseVerdict({ issues: [] }, false)).toThrow("pass");
  });
});

describe("免費模式：沒有產圖模型", () => {
  it("不提供 generate_image、edit_image（annotate_image 照常）", () => {
    const names = toolsForMode("teach", { imageGen: false }).map((t) => t.function.name);
    expect(names).not.toContain("generate_image");
    expect(names).not.toContain("edit_image");
    expect(names).toContain("annotate_image");
    expect(toolsForMode("teach").map((t) => t.function.name)).toContain("generate_image");
  });
});
