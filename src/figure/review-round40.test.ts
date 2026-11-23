// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 40 輪審查（docs/review/mixed-shapes.md §49）：
 * AI 插入第一張圖、學生貼上一樣的第二張，AI 刪了第一張：播放器對了，留下那一行的作者卻被標成 AI；
 * 用同一份版本紀錄重開也一樣；「看完整詳解」的保護學生內容因此放行刪除學生的圖 →
 * 逐行作者原本照比對文字，一樣的兩行刪了哪一個是猜的。改成照白板實際的修改（keptLines），存在 diff 點裡（kept），重開時照這個重播
 */
import { ChangeSet, Text } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type TurnState, type WhiteboardHost } from "../agent/tools";
import { BoardController } from "../editor/board";
import { keptLines } from "../editor/lineMap";
import { advanceBlame, blameCheckpoints, decodeKept, encodeKept, type Checkpoint } from "../lib/history";
import type { LineEditPlan } from "../lib/lineOps";

const FIG = "![a](images/a.svg)";
let boards: BoardController[] = [];
afterEach(() => {
  boards.forEach((b) => b.destroy());
  boards = [];
  document.body.innerHTML = "";
});

function open(initialText: string, checkpoints: Checkpoint[] = []) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const b = new BoardController({ parent, initialText, checkpoints, handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => undefined });
  boards.push(b);
  const host = {
    getMarkdown: () => b.getText(),
    applyAgentEdit: (md: string, note: string, plan?: LineEditPlan) => b.replaceAll(md, "agent", note, { plan }),
    getLineSources: () => b.currentBlame().map((l) => l.source),
    saveFigure: () => undefined,
    getFigure: () => undefined,
    svgToPng: async () => null,
  } as unknown as WhiteboardHost;
  /** 每一行（有字的）是誰寫的 */
  const authors = () =>
    b
      .currentBlame()
      .filter((l) => l.text.trim())
      .map((l) => `${l.text}:${l.source}`);
  return { b, host, authors };
}

const turn = (mode: TurnState["mode"]): TurnState => ({ mode, boardEdits: 0 });

/** AI 插入第一張圖，學生貼上一樣的第二張 */
async function aiThenStudent() {
  const o = open("題目\n");
  await executeTool("edit_whiteboard", { operations: [{ op: "insert", line: 2, content: `\n${FIG}` }] }, o.host, turn("chat"));
  o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: `\n${FIG}\n` }, userEvent: "input.paste" });
  expect(o.authors()).toEqual(["題目:import", `${FIG}:agent`, `${FIG}:paste`]);
  return o;
}

describe("逐行作者照白板實際的修改", () => {
  it("檢查者的例子：AI 刪了自己那張（第一張）：留下的是學生貼上的；重開也一樣；「看完整詳解」不能刪它", async () => {
    const { b, host, authors } = await aiThenStudent();
    const first = b.getText().split("\n").indexOf(FIG) + 1;
    await executeTool("edit_whiteboard", { operations: [{ op: "delete", line: first }, { op: "delete", line: first + 1 }] }, host, turn("chat"));
    expect(authors()).toEqual(["題目:import", `${FIG}:paste`]);
    // 同一份版本紀錄重開（存檔是 JSON）
    const reopened = open(b.getText(), JSON.parse(JSON.stringify(b.checkpoints)));
    expect(reopened.authors()).toEqual(["題目:import", `${FIG}:paste`]);
    const fig = reopened.b.getText().split("\n").indexOf(FIG) + 1;
    const out = await executeTool("edit_whiteboard", { operations: [{ op: "delete", line: fig }] }, reopened.host, turn("reveal"));
    expect(out.ok).toBe(false);
    expect(reopened.b.getText()).toContain(FIG);
  });

  it("學生用鍵盤刪了第一張（AI 的）和後面的空行：還沒存成點時、存成點以後，留下的都是學生的（比對會猜成刪第二張）", async () => {
    const { b, authors } = await aiThenStudent();
    const line = b.view.state.doc.line(b.getText().split("\n").indexOf(FIG) + 1);
    b.view.dispatch({ changes: { from: line.from, to: b.view.state.doc.line(line.number + 2).from } });
    expect(authors()).toEqual(["題目:import", `${FIG}:paste`]);
    b.flushTyping();
    expect(authors()).toEqual(["題目:import", `${FIG}:paste`]);
    expect(open(b.getText(), JSON.parse(JSON.stringify(b.checkpoints))).authors()).toEqual(["題目:import", `${FIG}:paste`]);
  });

  it("手打之後接著 AI 修改：手打的那個點和 AI 的點各自照實際的修改", async () => {
    const { b, host, authors } = await aiThenStudent();
    b.view.dispatch({ changes: { from: 0, insert: "我的筆記\n" } });
    const first = b.getText().split("\n").indexOf(FIG) + 1;
    await executeTool("edit_whiteboard", { operations: [{ op: "delete", line: first }, { op: "delete", line: first + 1 }] }, host, turn("chat"));
    expect(authors()).toEqual(["我的筆記:typing", "題目:import", `${FIG}:paste`]);
    expect(open(b.getText(), JSON.parse(JSON.stringify(b.checkpoints))).authors()).toEqual(["我的筆記:typing", "題目:import", `${FIG}:paste`]);
  });

  it("舊的版本紀錄（沒有 kept）照比對（一樣的行只留下幾行時猜留下的是學生的：第 47 輪）；格式不對的 kept 不用", () => {
    const cps: Checkpoint[] = [
      { seq: 1, time: "", source: "agent", text: "x" },
      { seq: 2, time: "", source: "paste", text: "x\nx" },
      { seq: 3, time: "", source: "agent", text: "x" },
    ];
    expect(blameCheckpoints(cps).map((l) => l.source)).toEqual(["paste"]);
    // 每個點都記了 kept：照記的（第 2 點留下的是 AI 的那一行，第 3 點留下的也是它）
    expect(blameCheckpoints([cps[0], { ...cps[1], kept: [[0, 0, 1]] }, { ...cps[2], kept: [[0, 0, 1]] }]).map((l) => l.source)).toEqual(["agent"]);
    expect(blameCheckpoints([...cps.slice(0, 2), { ...cps[2], kept: "壞掉" as never }]).map((l) => l.source)).toEqual(["paste"]);
  });
});

describe("keptLines、encodeKept、advanceBlame", () => {
  const doc = Text.of(["A", "B", "C"]);
  const kept = (spec: Parameters<typeof ChangeSet.of>[0]) => {
    const cs = ChangeSet.of(spec, doc.length);
    return keptLines(doc, cs, cs.apply(doc));
  };

  it("刪掉、整行插在前後：其他行照原本的；同一行開頭、結尾接了字、併成一行：算改過", () => {
    expect(kept({ from: 0, to: 2 })).toEqual([1, 2]);
    expect(kept({ from: 2, insert: "X\n" })).toEqual([0, null, 1, 2]);
    expect(kept({ from: 1, insert: "\nX" })).toEqual([0, null, 1, 2]);
    expect(kept({ from: 2, insert: "X" })).toEqual([0, null, 2]);
    expect(kept({ from: 3, insert: "X" })).toEqual([0, null, 2]);
    expect(kept({ from: 1, to: 2 })).toEqual([null, 2]);
  });

  it("encodeKept、decodeKept 來回一樣；advanceBlame 照 kept（對不上時照比對）", () => {
    const k = [0, 1, null, 3, 4, null, 7];
    expect(encodeKept(k)).toEqual([
      [0, 0, 2],
      [3, 3, 2],
      [6, 7, 1],
    ]);
    expect(decodeKept(encodeKept(k), k.length)).toEqual(k);
    // 存檔被改過：有一筆格式不對就整個不用（第 41 輪起：原本只跳過那一筆，其他的行被當成新寫的）
    expect(decodeKept([[0, "x", 1], [1, 1, 1]], 3)).toBeNull();
    const prev = [
      { text: "x", source: "agent" as const, seq: 1 },
      { text: "x", source: "paste" as const, seq: 2 },
    ];
    expect(advanceBlame(prev, "x", "agent", 3, undefined, { kept: [1] })[0].source).toBe("paste");
    expect(advanceBlame(prev, "x", "agent", 3, undefined, { kept: [0] })[0].source).toBe("agent");
    // 照比對時猜留下的是學生的（第 47 輪）
    expect(advanceBlame(prev, "x", "agent", 3)[0].source).toBe("paste");
    expect(advanceBlame(prev, "y", "agent", 3, undefined, { kept: [1] })[0].source).toBe("agent");
  });
});
