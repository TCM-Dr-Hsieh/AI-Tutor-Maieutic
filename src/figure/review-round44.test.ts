// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 44 輪審查（docs/review/mixed-shapes.md §53）：
 * 1. 用第 43 輪以前的復原紀錄（沒有每一步拿掉的行）重開，復原「貼上、AI」兩張一樣的圖，兩張都標成 AI，「看完整詳解」放行刪除
 *    → 沒有每一步拿掉的行（或對不上）時整個復原紀錄不用，不猜；那一步沒記到的行（不應該發生）寧可當成學生的
 * 2. 標題加句號、刪掉貼上的答案末尾的 2 又重打，存成版本點後復原最後一步：文字一樣、作者放回「貼上」卻被捨棄，重開後也是手打
 *    → 文字一樣、作者不一樣時也存一個只改作者的版本點
 */
import { undoDepth } from "@codemirror/commands";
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
  return { b, host, authors, revealRefuses, reopen, replayMatches };
}

/** 學生先貼一張，AI 再插入同一張；兩張一起刪掉 */
async function pasteThenAgent() {
  const o = open("題目\n");
  o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: `\n${FIG}\n` }, userEvent: "input.paste", annotations: own() });
  await executeTool("edit_whiteboard", { operations: [{ op: "insert", line: o.b.getText().split("\n").length, content: `\n${FIG}` }] }, o.host, { mode: "chat", boardEdits: 0 });
  expect(o.authors()).toEqual(["題目:import", "圖:paste", "圖:agent"]);
  o.b.view.dispatch({ changes: { from: o.b.view.state.doc.line(1).to, to: o.b.view.state.doc.length }, userEvent: "delete", annotations: own() });
  expect(o.authors()).toEqual(["題目:import"]);
  return o;
}

describe("舊版的復原紀錄（沒有每一步拿掉的行）：不套用，不猜作者", () => {
  it("檢查者的例子：用舊版紀錄重開，不能復原（不會把學生的圖放回來標成 AI）；新版紀錄重開照常放回「貼上、AI」", async () => {
    const o = await pasteThenAgent();
    const { lines: _, ...old } = copy(o.b.undoSnapshot());
    const r = o.reopen(old as UndoSnapshot);
    expect(undoDepth(r.b.view.state)).toBe(0);
    r.b.undo();
    expect(r.b.getText()).toBe(o.b.getText());
    expect(r.authors()).toEqual(["題目:import"]);
    // 新版紀錄
    const n = o.reopen();
    n.b.undo();
    expect(n.authors()).toEqual(["題目:import", "圖:paste", "圖:agent"]);
    expect(await n.revealRefuses(FIG, 0)).toBe(true);
  });

  it("那一步沒記到放回的行（存檔被改過）：這段文字學生寫過就當成學生的；只有 AI 寫過才是 AI", async () => {
    const o = await pasteThenAgent();
    const snap = copy(o.b.undoSnapshot());
    const tamper = (s: UndoSnapshot): UndoSnapshot => {
      const t = copy(s);
      const top = t.lines!.undo[t.lines!.undo.length - 1];
      for (const r of top) r[0] = `${r[0]}（改過）`;
      return t;
    };
    const r = o.reopen(tamper(snap));
    r.b.undo();
    expect(r.authors()).toEqual(["題目:import", "圖:paste", "圖:paste"]);
    expect(await r.revealRefuses(FIG, 0)).toBe(true);
    // 只有 AI 寫過的文字
    const a = open("題目\n");
    a.b.replaceAll("題目\nAI 寫的\n", "agent", "AI");
    a.b.view.dispatch({ changes: { from: a.b.view.state.doc.line(1).to, to: a.b.view.state.doc.length }, userEvent: "delete", annotations: own() });
    const ra = a.reopen(tamper(copy(a.b.undoSnapshot())));
    ra.b.undo();
    expect(ra.authors()).toEqual(["題目:import", "AI 寫的:agent"]);
  });
});

describe("復原只改回作者（文字和最後一個版本點一樣）：存一個只改作者的版本點", () => {
  /** 貼上答案；標題加句號；刪掉答案末尾的 2 又馬上重打（合成一步）；存成版本點 */
  function retypeTwo() {
    const o = open("題目\n");
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: "答案：12\n" }, userEvent: "input.paste", annotations: own() });
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.line(1).to, insert: "。" }, userEvent: "input.type", annotations: own() });
    const end = o.b.view.state.doc.line(2).to;
    const t = (clock += 5000);
    o.b.view.dispatch({ changes: { from: end - 1, to: end }, userEvent: "delete.backward", annotations: Transaction.time.of(t) });
    o.b.view.dispatch({ changes: { from: end - 1, insert: "2" }, userEvent: "input.type", annotations: Transaction.time.of(t + 10) });
    o.b.flushTyping();
    expect(o.authors()).toEqual(["題目。:typing", "答案：12:typing"]);
    return o;
  }

  it("檢查者的例子：復原最後一步，答案回到「貼上」；重開後也是；重做回到手打", () => {
    const o = retypeTwo();
    const count = o.b.checkpoints.length;
    o.b.undo();
    expect(o.b.getText()).toBe("題目。\n答案：12\n");
    expect(o.authors()).toEqual(["題目。:typing", "答案：12:paste"]);
    expect(o.b.checkpoints.length).toBe(count + 1);
    const last = o.b.checkpoints[o.b.checkpoints.length - 1];
    expect([last.source, last.note, last.text, last.seq]).toEqual(["undo", "復原", o.b.checkpoints[count - 1].text, o.b.checkpoints[count - 1].seq + 1]);
    o.replayMatches();
    expect(o.reopen().authors()).toEqual(["題目。:typing", "答案：12:paste"]);
    o.b.redo();
    expect(o.authors()).toEqual(["題目。:typing", "答案：12:typing"]);
    o.replayMatches();
    const r = o.reopen();
    expect(r.authors()).toEqual(["題目。:typing", "答案：12:typing"]);
    r.b.undo();
    expect(r.authors()).toEqual(["題目。:typing", "答案：12:paste"]);
  });

  it("作者也都一樣時不存（沒有標題的句號：打了又刪掉照最後一個點，復原時作者沒變）", () => {
    const o = open("題目\n");
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: "答案：12\n" }, userEvent: "input.paste", annotations: own() });
    const end = o.b.view.state.doc.line(2).to;
    const t = (clock += 5000);
    o.b.view.dispatch({ changes: { from: end - 1, to: end }, userEvent: "delete.backward", annotations: Transaction.time.of(t) });
    o.b.view.dispatch({ changes: { from: end - 1, insert: "2" }, userEvent: "input.type", annotations: Transaction.time.of(t + 10) });
    o.b.flushTyping();
    expect(o.authors()).toEqual(["題目:import", "答案：12:paste"]);
    const count = o.b.checkpoints.length;
    o.b.undo();
    expect(o.b.getText()).toBe("題目\n答案：12\n");
    expect(o.authors()).toEqual(["題目:import", "答案：12:paste"]);
    expect(o.b.checkpoints.length).toBe(count);
    o.replayMatches();
  });
});
