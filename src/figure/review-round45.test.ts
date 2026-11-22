// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 45 輪審查（docs/review/mixed-shapes.md §54）：
 * 1. 復原紀錄只缺學生那張圖的一行（同一步裡 AI 的相同圖還在）：復原後學生的圖被標成 AI，「看完整詳解」放行刪除
 *    → 位置對得上的先配好，對不上的才用猜的；猜的時候不拿別的行的紀錄，寧可多保護學生
 * 2. 標題加句號、在貼上的答案末尾打 0 又馬上刪掉（合成的一步沒有改到字），存成版本點後復原：作者當下回到「貼上」，重開變回「手打」
 *    → 沒有改到字的復原、重做也照一般的復原存點（作者不一樣時存一個只改作者的點）
 */
import { redoDepth, undoDepth } from "@codemirror/commands";
import { Transaction } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { BoardController } from "../editor/board";
import { blameCheckpoints, type Checkpoint, type LineBlame } from "../lib/history";
import type { LineEditPlan } from "../lib/lineOps";
import type { UndoSnapshot } from "../session/types";

const FIG = "![a](images/a.svg)";
let boards: BoardController[] = [];
afterEach(() => {
  boards.forEach((b) => b.destroy());
  boards = [];
  document.body.innerHTML = "";
});

const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));
let clock = Date.now() + 100_000;
/** 各自一步（和上一筆隔 5 秒） */
const own = () => Transaction.time.of((clock += 5000));

function open(initialText: string, checkpoints: Checkpoint[] = [], initialUndo?: UndoSnapshot) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  let emitted = 0;
  const b = new BoardController({ parent, initialText, checkpoints, initialUndo, handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => void emitted++ });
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
  /** 「看完整詳解」請 AI 刪第 nth 個 text 那一行：拒絕時 true */
  const revealRefuses = async (text: string, nth = 0) => {
    const lines = b.getText().split("\n");
    const idx = lines.map((l, i) => (l === text ? i : -1)).filter((i) => i >= 0)[nth];
    return !(await executeTool("edit_whiteboard", { operations: [{ op: "delete", line: idx + 1 }] }, host, { mode: "reveal", boardEdits: 0 })).ok;
  };
  const reopen = (undo: UndoSnapshot = copy(b.undoSnapshot())) => open(b.getText(), copy(b.checkpoints), undo);
  /** 重播存下的版本紀錄和白板記的一樣（文字、來源、seq） */
  const replayMatches = () => {
    b.flushTyping();
    const key = (l: LineBlame) => `${l.text}|${l.source}|${l.seq}`;
    expect(blameCheckpoints(copy(b.checkpoints)).map(key)).toEqual(b.currentBlame().map(key));
  };
  return { b, host, authors, revealRefuses, reopen, replayMatches, emitted: () => emitted };
}

/** 兩張一樣的圖（first 那個先放），一起刪掉 */
async function twoFigures(first: "paste" | "agent") {
  const o = open("題目\n");
  const paste = () => o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: `\n${FIG}\n` }, userEvent: "input.paste", annotations: own() });
  const agent = () => executeTool("edit_whiteboard", { operations: [{ op: "insert", line: o.b.getText().split("\n").length, content: `\n${FIG}` }] }, o.host, { mode: "chat", boardEdits: 0 });
  if (first === "paste") {
    paste();
    await agent();
  } else {
    await agent();
    paste();
  }
  o.b.view.dispatch({ changes: { from: o.b.view.state.doc.line(1).to, to: o.b.view.state.doc.length }, userEvent: "delete", annotations: own() });
  return o;
}

/** 存下的紀錄裡，最上面那一步拿掉某個作者的圖那一行 */
function dropEntry(snap: UndoSnapshot, source: string): UndoSnapshot {
  const t = copy(snap);
  const top = t.lines!.undo[t.lines!.undo.length - 1];
  const i = top.findIndex(([text, s]) => text === FIG && s === source);
  expect(i).toBeGreaterThanOrEqual(0);
  top.splice(i, 1);
  return t;
}

describe("復原紀錄缺了一行：位置對得上的先配好，對不上的寧可當成學生的", () => {
  it("檢查者的例子：只拿掉學生那張圖的紀錄（學生的在前），復原後學生的圖是貼上、AI 的是 AI；「看完整詳解」不能刪學生的", async () => {
    const o = await twoFigures("paste");
    const r = o.reopen(dropEntry(o.b.undoSnapshot(), "paste"));
    r.b.undo();
    expect(r.authors()).toEqual(["題目:import", "圖:paste", "圖:agent"]);
    expect(await r.revealRefuses(FIG, 0)).toBe(true);
  });

  it("學生的在後面、拿掉學生的紀錄：一樣；拿掉 AI 的紀錄：AI 的那張當成學生的（寧可多保護），學生的照記的", async () => {
    const o = await twoFigures("agent");
    let r = o.reopen(dropEntry(o.b.undoSnapshot(), "paste"));
    r.b.undo();
    expect(r.authors()).toEqual(["題目:import", "圖:agent", "圖:paste"]);
    expect(await r.revealRefuses(FIG, 1)).toBe(true);
    r = o.reopen(dropEntry(o.b.undoSnapshot(), "agent"));
    r.b.undo();
    expect(r.authors()).toEqual(["題目:import", "圖:paste", "圖:paste"]);
  });

  it("位置都對不上時：一樣的文字有學生寫過就都當成學生的（不照順序分給 AI）", async () => {
    const o = await twoFigures("agent");
    const snap = copy(o.b.undoSnapshot());
    const lines = { undo: snap.lines!.undo.map((f) => f.map(([a, b, c]) => [a, b, c, 0] as [string, string, number, number])), redo: snap.lines!.redo };
    const r = o.reopen({ ...snap, lines });
    r.b.undo();
    expect(r.authors()).toEqual(["題目:import", "圖:paste", "圖:paste"]);
    expect(await r.revealRefuses(FIG, 0)).toBe(true);
    expect(await r.revealRefuses(FIG, 1)).toBe(true);
  });
});

describe("沒有改到字的復原：作者改回來時也存版本點", () => {
  /** 貼上答案；標題加句號；在答案末尾打 0 又馬上刪掉（合成一步，沒有改到字）；存成版本點 */
  function typeZero() {
    const o = open("題目\n");
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: "答案：12\n" }, userEvent: "input.paste", annotations: own() });
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.line(1).to, insert: "。" }, userEvent: "input.type", annotations: own() });
    const end = o.b.view.state.doc.line(2).to;
    const t = (clock += 5000);
    o.b.view.dispatch({ changes: { from: end, insert: "0" }, userEvent: "input.type", annotations: Transaction.time.of(t) });
    o.b.view.dispatch({ changes: { from: end, to: end + 1 }, userEvent: "delete.backward", annotations: Transaction.time.of(t + 10) });
    o.b.flushTyping();
    expect(o.authors()).toEqual(["題目。:typing", "答案：12:typing"]);
    return o;
  }

  it("檢查者的例子：復原後是貼上，存了一個只改作者的點；重開後也是貼上", () => {
    const o = typeZero();
    const count = o.b.checkpoints.length;
    const emitted = o.emitted();
    const depth = undoDepth(o.b.view.state);
    o.b.undo();
    expect(o.b.getText()).toBe("題目。\n答案：12\n");
    expect(undoDepth(o.b.view.state)).toBe(depth - 1);
    expect(o.authors()).toEqual(["題目。:typing", "答案：12:paste"]);
    expect(o.b.checkpoints.length).toBe(count + 1);
    const last = o.b.checkpoints[count];
    expect([last.source, last.note, last.text, last.seq]).toEqual(["undo", "復原", o.b.checkpoints[count - 1].text, o.b.checkpoints[count - 1].seq + 1]);
    // 通知了畫面（存檔、左邊的標色）
    expect(o.emitted()).toBeGreaterThan(emitted);
    o.replayMatches();
    const r = o.reopen();
    expect(r.authors()).toEqual(["題目。:typing", "答案：12:paste"]);
    // 再復原：拿掉句號，題目回到原本的
    r.b.undo();
    expect(r.authors()).toEqual(["題目:import", "答案：12:paste"]);
  });

  it("作者也一樣時不存點，但通知存檔（復原紀錄少了一步：第 46 輪）", () => {
    const o = open("題目\n");
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: "答案：12\n" }, userEvent: "input.paste", annotations: own() });
    const end = o.b.view.state.doc.line(2).to;
    const t = (clock += 5000);
    o.b.view.dispatch({ changes: { from: end, insert: "0" }, userEvent: "input.type", annotations: Transaction.time.of(t) });
    o.b.view.dispatch({ changes: { from: end, to: end + 1 }, userEvent: "delete.backward", annotations: Transaction.time.of(t + 10) });
    o.b.flushTyping();
    expect(o.authors()).toEqual(["題目:import", "答案：12:paste"]);
    const count = o.b.checkpoints.length;
    const emitted = o.emitted();
    o.b.undo();
    expect(o.authors()).toEqual(["題目:import", "答案：12:paste"]);
    expect(o.b.checkpoints.length).toBe(count);
    expect(o.emitted()).toBe(emitted + 1);
    expect(redoDepth(o.b.view.state)).toBe(0);
  });

  it("還沒存成版本點就按復原（沒有改到字）：先把手打存成點，再存只改作者的點", () => {
    const o = open("題目\n");
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: "答案：12\n" }, userEvent: "input.paste", annotations: own() });
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.line(1).to, insert: "。" }, userEvent: "input.type", annotations: own() });
    const end = o.b.view.state.doc.line(2).to;
    const t = (clock += 5000);
    o.b.view.dispatch({ changes: { from: end, insert: "0" }, userEvent: "input.type", annotations: Transaction.time.of(t) });
    o.b.view.dispatch({ changes: { from: end, to: end + 1 }, userEvent: "delete.backward", annotations: Transaction.time.of(t + 10) });
    o.b.undo();
    expect(o.b.checkpoints.slice(-2).map((c) => c.source)).toEqual(["typing", "undo"]);
    expect(o.authors()).toEqual(["題目。:typing", "答案：12:paste"]);
    o.replayMatches();
    expect(o.reopen().authors()).toEqual(["題目。:typing", "答案：12:paste"]);
  });
});
