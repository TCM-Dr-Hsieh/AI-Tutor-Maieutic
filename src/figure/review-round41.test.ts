// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 41 輪審查（docs/review/mixed-shapes.md §50）：
 * 1. [P2] 學生貼圖、AI 加一樣的副本、學生刪原圖，連按兩次復原回到只剩學生的圖，作者卻變成 AI；重開後「看完整詳解」放行刪除 →
 *    復原時照「最近一次出現這份全文的版本」找作者，三個版本有兩個全文一樣、作者不同，挑到了錯的那個。
 *    改成從最近的往前找，要和實際的修改（kept）留下的行的作者對得上
 * 2. [P3] kept 格式不對時，學生沒改的內容被算成這個點的來源 → 有一筆不對就整個不用（照比對）
 */
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { BoardController } from "../editor/board";
import { advanceBlame, createOrigins, decodeKept, type Checkpoint, type LineBlame } from "../lib/history";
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
  const authors = () =>
    b
      .currentBlame()
      .filter((l) => l.text.trim())
      .map((l) => `${l.text === FIG ? "圖" : l.text}:${l.source}`);
  return { b, host, authors };
}

/** 學生貼圖 → AI 在前面加一樣的副本 → 學生刪了自己的（後面那張和前面的空行）：全文和第一步一樣，圖是 AI 的 */
async function scenario() {
  const o = open("題目\n");
  o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: `\n${FIG}\n` }, userEvent: "input.paste" });
  const first = o.b.getText();
  await executeTool("edit_whiteboard", { operations: [{ op: "insert", line: first.split("\n").indexOf(FIG) + 1, content: `${FIG}\n` }] }, o.host, { mode: "chat", boardEdits: 0 });
  expect(o.authors()).toEqual(["題目:import", "圖:agent", "圖:paste"]);
  const second = o.b.getText().split("\n").lastIndexOf(FIG) + 1;
  const doc = o.b.view.state.doc;
  o.b.view.dispatch({ changes: { from: doc.line(second - 1).from, to: doc.line(second).to + 1 } });
  o.b.flushTyping();
  expect(o.b.getText()).toBe(first);
  expect(o.authors()).toEqual(["題目:import", "圖:agent"]);
  return o;
}

describe("1. 復原時照實際的修改找作者", () => {
  it("檢查者的例子：連按兩次復原：回到學生的圖（貼上）；重做也對", async () => {
    const { b, authors } = await scenario();
    b.undo();
    expect(authors()).toEqual(["題目:import", "圖:agent", "圖:paste"]);
    b.undo();
    expect(authors()).toEqual(["題目:import", "圖:paste"]);
    b.redo();
    expect(authors()).toEqual(["題目:import", "圖:agent", "圖:paste"]);
    b.redo();
    expect(authors()).toEqual(["題目:import", "圖:agent"]);
  });

  it("檢查者的例子：用這份版本紀錄重開：還是學生的；「看完整詳解」不能刪", async () => {
    const { b } = await scenario();
    b.undo();
    b.undo();
    const reopened = open(b.getText(), JSON.parse(JSON.stringify(b.checkpoints)));
    expect(reopened.authors()).toEqual(["題目:import", "圖:paste"]);
    const line = reopened.b.getText().split("\n").indexOf(FIG) + 1;
    const out = await executeTool("edit_whiteboard", { operations: [{ op: "delete", line }] }, reopened.host, { mode: "reveal", boardEdits: 0 });
    expect(out.ok).toBe(false);
  });

  it("advanceBlame：全文一樣、作者不同的兩個版本，挑和 kept 對得上的；沒有 kept 時照最近的", () => {
    const origins = createOrigins();
    const v = (source: LineBlame["source"], seq: number): LineBlame[] => [{ text: "x", source, seq }];
    let blame = advanceBlame([], "x", "paste", 1, origins);
    blame = advanceBlame(blame, "x\nx", "agent", 2, origins, { kept: [null, 0] });
    blame = advanceBlame(blame, "x", "typing", 3, origins, { kept: [0] });
    expect(blame).toEqual(v("agent", 2));
    // 復原兩次：中間的版本（兩張），再回到只有學生的那一張（留下的是第二行，學生的）
    const both = advanceBlame(blame, "x\nx", "undo", 4, origins, { kept: [0, null] });
    expect(both.map((l) => l.source)).toEqual(["agent", "paste"]);
    // 沒有 kept（舊的紀錄）：照最近一次出現這份全文的版本（第 3 個，AI 的；seq -1 不記成版本）
    expect(advanceBlame(both, "x", "undo", -1, origins)).toEqual(v("agent", 2));
    expect(advanceBlame(both, "x", "undo", 5, origins, { kept: [1] })).toEqual(v("paste", 1));
  });

  it("復原放回的行：作者照「較早的、對得上的那個版本」（最近的對不上時要往前找，不是照文字隨便挑一個）", () => {
    const origins = createOrigins();
    const v0 = advanceBlame([], "a", "agent", 1, origins);
    const v1 = advanceBlame(v0, "a\nb", "typing", 2, origins, { kept: [null, null] });
    const v2 = advanceBlame(v1, "b", "typing", 3, origins, { kept: [1] });
    const v3 = advanceBlame(v2, "a\nb", "agent", 4, origins, { kept: [null, null] });
    advanceBlame(v3, "b", "agent", 5, origins, { kept: [1] });
    // 從 v2（b 是學生的）復原到 a\nb：最近的 v3 的 b 是 AI 的，對不上；v1 對得上，放回的 a 是學生的
    expect(advanceBlame(v2, "a\nb", "undo", 6, origins, { kept: [null, 0] }).map((l) => `${l.text}:${l.source}`)).toEqual(["a:typing", "b:typing"]);
  });
});

describe("2. kept 格式不對時整個不用", () => {
  it("decodeKept：不是陣列、有一筆不對、超出範圍、重疊、幾行是 0：null", () => {
    expect(decodeKept([[0, 0, 2]], 3)).toEqual([0, 1, null]);
    for (const bad of ["壞掉", [["a", 0, 1]], [[0, 0]], [[0, -1, 1]], [[2, 0, 2]], [[0, 0, 2], [1, 5, 1]], [[0, 0, 0]], [[0, 0.5, 1]]]) expect(decodeKept(bad, 3), JSON.stringify(bad)).toBeNull();
  });

  it("檢查者的例子：版本紀錄的 kept 壞掉後重開：學生沒改的內容照原本的作者（照比對），不會被算成 AI", async () => {
    const o = open("題目\n");
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: `\n${FIG}\n學生的話\n` }, userEvent: "input.paste" });
    await executeTool("edit_whiteboard", { operations: [{ op: "insert", line: 1, content: "AI 的標題" }] }, o.host, { mode: "chat", boardEdits: 0 });
    const expected = ["AI 的標題:agent", "題目:import", "圖:paste", "學生的話:paste"];
    expect(o.authors()).toEqual(expected);
    for (const kept of [[["壞", 0, 1]], [[0, 0, 999]], "x"]) {
      const cps = (JSON.parse(JSON.stringify(o.b.checkpoints)) as Checkpoint[]).map((c) => (c.kept ? { ...c, kept: kept as never } : c));
      expect(open(o.b.getText(), cps).authors(), JSON.stringify(kept)).toEqual(expected);
    }
  });
});
