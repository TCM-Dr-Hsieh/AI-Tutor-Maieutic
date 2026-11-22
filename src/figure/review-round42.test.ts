// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 42 輪審查（docs/review/mixed-shapes.md §51）：
 * 學生貼圖、另一次操作刪掉它、AI 插入同一張；連按兩次復原，放回學生的原圖，作者卻是 AI，「看完整詳解」放行刪除；
 * 從存下的復原紀錄重開後再操作也一樣 → 放回的行原本照「全文一樣、和留下的行對得上的版本」找作者，學生和 AI 的版本都對得上。
 * 改成和編輯器的復原紀錄一樣記拿掉的行（第 43 輪改成白板每一筆修改都記、和復原步驟一步對一步，見 review-round43.test.ts）
 */
import { isolateHistory } from "@codemirror/commands";
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { BoardController } from "../editor/board";
import type { Checkpoint } from "../lib/history";
import type { LineEditPlan } from "../lib/lineOps";
import type { UndoSnapshot } from "../session/types";

const FIG = "![a](images/a.svg)";
let boards: BoardController[] = [];
afterEach(() => {
  boards.forEach((b) => b.destroy());
  boards = [];
  document.body.innerHTML = "";
});

function open(initialText: string, checkpoints: Checkpoint[] = [], initialUndo?: UndoSnapshot) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const b = new BoardController({ parent, initialText, checkpoints, initialUndo, handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => undefined });
  boards.push(b);
  const host = {
    getMarkdown: () => b.getText(),
    applyAgentEdit: (md: string, note: string, plan?: LineEditPlan) => b.replaceAll(md, "agent", note, { plan }),
    getLineSources: () => b.currentBlame().map((l) => l.source),
    saveFigure: () => undefined,
    getFigure: () => undefined,
    svgToPng: async () => null,
  } as unknown as WhiteboardHost;
  const authors = () =>
    b
      .currentBlame()
      .filter((l) => l.text.trim())
      .map((l) => `${l.text === FIG ? "圖" : l.text}:${l.source}`);
  /** 「看完整詳解」請 AI 刪那張圖：拒絕時 true */
  const revealRefuses = async () => {
    const line = b.getText().split("\n").indexOf(FIG) + 1;
    return !(await executeTool("edit_whiteboard", { operations: [{ op: "delete", line }] }, host, { mode: "reveal", boardEdits: 0 })).ok;
  };
  return { b, host, authors, revealRefuses };
}

/** 學生貼圖 → 另一次操作刪掉它 → AI 插入同一張（各自是一個復原步驟，像檢查者在桌面版隔一段時間操作） */
async function scenario() {
  const o = open("題目\n");
  const own = isolateHistory.of("full");
  o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: `\n${FIG}\n` }, userEvent: "input.paste", annotations: own });
  const doc = o.b.view.state.doc;
  const line = doc.line(o.b.getText().split("\n").indexOf(FIG) + 1);
  o.b.view.dispatch({ changes: { from: doc.line(line.number - 1).from, to: line.to + 1 }, userEvent: "delete", annotations: own });
  o.b.flushTyping();
  await executeTool("edit_whiteboard", { operations: [{ op: "insert", line: o.b.getText().split("\n").length, content: `\n${FIG}` }] }, o.host, { mode: "chat", boardEdits: 0 });
  expect(o.authors()).toEqual(["題目:import", "圖:agent"]);
  return o;
}

describe("復原、重做放回的行照編輯器的復原紀錄找作者", () => {
  it("檢查者的例子：連按兩次復原，放回的是學生的圖（貼上）；「看完整詳解」不能刪；重做兩次回到 AI 的", async () => {
    const o = await scenario();
    o.b.undo();
    expect(o.authors()).toEqual(["題目:import"]);
    o.b.undo();
    expect(o.authors()).toEqual(["題目:import", "圖:paste"]);
    expect(await o.revealRefuses()).toBe(true);
    o.b.redo();
    o.b.redo();
    expect(o.authors()).toEqual(["題目:import", "圖:agent"]);
  });

  it("檢查者的例子：用存下的版本紀錄和復原紀錄重開後再復原兩次：一樣是學生的；再重開後重做兩次：AI 的", async () => {
    const o = await scenario();
    const reopened = open(o.b.getText(), JSON.parse(JSON.stringify(o.b.checkpoints)), JSON.parse(JSON.stringify(o.b.undoSnapshot())));
    reopened.b.undo();
    reopened.b.undo();
    expect(reopened.authors()).toEqual(["題目:import", "圖:paste"]);
    expect(await reopened.revealRefuses()).toBe(true);
    const again = open(reopened.b.getText(), JSON.parse(JSON.stringify(reopened.b.checkpoints)), JSON.parse(JSON.stringify(reopened.b.undoSnapshot())));
    expect(again.authors()).toEqual(["題目:import", "圖:paste"]);
    again.b.redo();
    again.b.redo();
    expect(again.authors()).toEqual(["題目:import", "圖:agent"]);
  });
});
