// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 43 輪審查（docs/review/mixed-shapes.md §52）：
 * 1. 一次復原放回兩張一樣的圖（AI 的在前、學生貼的在後），作者對調；重開後也錯，「看完整詳解」放行刪除學生的圖
 * 2. AI 把「答案：2」改成「答案：3」，學生改回 2、隔 1.1 秒補 0：兩個復原步驟只存成一個版本點，復原到中間的「答案：2」被標成 AI
 * → 作者原本照版本點（比編輯器的復原步驟粗）算、照文字找。改成白板每一筆修改都照實際的修改記作者，
 *   編輯器的復原紀錄每一步拿掉的行一起記（存進 undo.json）；版本點記下新的行的作者（authors），重播時不用猜
 */
import { isolateHistory, redoDepth, undoDepth } from "@codemirror/commands";
import { Transaction } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { BoardController } from "../editor/board";
import { blameCheckpoints, decodeAuthors, decodeLineFrames, type Checkpoint, type LineBlame } from "../lib/history";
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
  const reopen = () => open(b.getText(), copy(b.checkpoints), copy(b.undoSnapshot()));
  return { b, host, authors, revealRefuses, reopen };
}

type Opened = ReturnType<typeof open>;

/** 重播存下的版本紀錄和白板記的一樣（文字、來源、seq） */
function replayMatches(o: Opened) {
  o.b.flushTyping();
  const replay = blameCheckpoints(copy(o.b.checkpoints));
  const key = (l: LineBlame) => `${l.text}|${l.source}|${l.seq}`;
  expect(replay.map(key)).toEqual(o.b.currentBlame().map(key));
}

/** 第一張由 AI 插入，第二張由學生貼上 */
async function twoFigures() {
  const o = open("題目\n");
  await executeTool("edit_whiteboard", { operations: [{ op: "insert", line: 2, content: `\n${FIG}` }] }, o.host, { mode: "chat", boardEdits: 0 });
  o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: `\n${FIG}\n` }, userEvent: "input.paste", annotations: isolateHistory.of("full") });
  expect(o.authors()).toEqual(["題目:import", "圖:agent", "圖:paste"]);
  return o;
}

/** 兩張一起刪掉（同一次操作） */
function deleteBoth(o: Opened) {
  const from = o.b.view.state.doc.line(1).to;
  o.b.view.dispatch({ changes: { from, to: o.b.view.state.doc.length }, userEvent: "delete", annotations: isolateHistory.of("full") });
  expect(o.authors()).toEqual(["題目:import"]);
}

/** AI 把「答案：2」改成「答案：3」；學生改回 2，隔 1.1 秒再補 0（兩個復原步驟，還沒存成版本點） */
async function retype() {
  const o = open("題目\n答案：2\n");
  await executeTool("edit_whiteboard", { operations: [{ op: "replace", line: 2, content: "答案：3" }] }, o.host, { mode: "chat", boardEdits: 0 });
  expect(o.authors()).toEqual(["題目:import", "答案：3:agent"]);
  const line = o.b.view.state.doc.line(2);
  const t0 = Date.now() + 10_000;
  o.b.view.dispatch({ changes: { from: line.to - 1, to: line.to, insert: "2" }, userEvent: "input.type", annotations: Transaction.time.of(t0) });
  o.b.view.dispatch({ changes: { from: line.to, insert: "0" }, userEvent: "input.type", annotations: Transaction.time.of(t0 + 1100) });
  expect(o.authors()).toEqual(["題目:import", "答案：20:typing"]);
  expect(undoDepth(o.b.view.state)).toBe(3);
  return o;
}

describe("一次復原放回兩張一樣的圖：照原本的順序放回作者", () => {
  it("檢查者的例子：AI 的、學生貼的一起刪掉後復原，還是「AI、貼上」；「看完整詳解」不能刪學生的那張，可以刪 AI 的", async () => {
    const o = await twoFigures();
    deleteBoth(o);
    o.b.undo();
    expect(o.authors()).toEqual(["題目:import", "圖:agent", "圖:paste"]);
    expect(await o.revealRefuses(FIG, 1)).toBe(true);
    replayMatches(o);
    // 重做、再復原：一樣
    o.b.redo();
    expect(o.authors()).toEqual(["題目:import"]);
    o.b.undo();
    expect(o.authors()).toEqual(["題目:import", "圖:agent", "圖:paste"]);
    expect(await o.revealRefuses(FIG, 0)).toBe(false);
  });

  it("重開後：版本紀錄重播照存下的作者；刪掉後重開再復原也對", async () => {
    const o = await twoFigures();
    deleteBoth(o);
    o.b.undo();
    const r = o.reopen();
    expect(r.authors()).toEqual(["題目:import", "圖:agent", "圖:paste"]);
    expect(await r.revealRefuses(FIG, 1)).toBe(true);
    // 刪掉後就重開，再復原
    const o2 = await twoFigures();
    deleteBoth(o2);
    const r2 = o2.reopen();
    r2.b.undo();
    expect(r2.authors()).toEqual(["題目:import", "圖:agent", "圖:paste"]);
    expect(await r2.revealRefuses(FIG, 1)).toBe(true);
    replayMatches(r2);
  });
});

describe("按住刪除鍵一路刪掉兩張一樣的圖（合成一個復原步驟）：照原本的位置放回作者", () => {
  /** 從第二張圖的最後一個字往前刪到「題目」後面，一次一個字（連續按，編輯器合成一步） */
  function backspaceBoth(o: Opened) {
    const depth = undoDepth(o.b.view.state);
    const stop = o.b.view.state.doc.line(1).to;
    const t0 = Date.now() + 10_000;
    for (let pos = o.b.view.state.doc.line(5).to, k = 0; pos > stop; pos--, k++)
      o.b.view.dispatch({ changes: { from: pos - 1, to: pos }, userEvent: "delete.backward", annotations: Transaction.time.of(t0 + 10 * k) });
    expect(o.authors()).toEqual(["題目:import"]);
    expect(undoDepth(o.b.view.state)).toBe(depth + 1);
  }

  it("復原一次：還是「AI、貼上」；「看完整詳解」不能刪學生的那張", async () => {
    const o = await twoFigures();
    backspaceBoth(o);
    o.b.undo();
    expect(o.authors()).toEqual(["題目:import", "圖:agent", "圖:paste"]);
    expect(await o.revealRefuses(FIG, 1)).toBe(true);
    replayMatches(o);
  });

  it("刪掉後用存下的復原紀錄重開再復原：一樣", async () => {
    const o = await twoFigures();
    backspaceBoth(o);
    const r = o.reopen();
    r.b.undo();
    expect(r.authors()).toEqual(["題目:import", "圖:agent", "圖:paste"]);
    expect(await r.revealRefuses(FIG, 1)).toBe(true);
  });

  it("從「題目」後面往後刪（後面的行一直往前移）：記的位置換算回這一步開始時的位置", async () => {
    const o = await twoFigures();
    const p = o.b.view.state.doc.line(1).to;
    const n = o.b.view.state.doc.line(5).to - p;
    const t0 = Date.now() + 10_000;
    for (let k = 0; k < n; k++) o.b.view.dispatch({ changes: { from: p, to: p + 1 }, userEvent: "delete.forward", annotations: Transaction.time.of(t0 + 10 * k) });
    expect(o.b.getText()).toBe("題目\n");
    // 這一步開始時：題目 0、空行 3、AI 的圖 4、空行 23、學生的圖 24（空行和圖是一起插入、貼上的）
    const top = o.b.undoSnapshot().lines!.undo.at(-1)!;
    expect(top.map(([text, source, , at]) => `${text === FIG ? "圖" : text}:${source}@${at}`).sort()).toEqual([":agent@3", ":paste@23", "圖:agent@4", "圖:paste@24", "題目:import@0"].sort());
    // 「題目」在這一步中間改過又改回一樣的字：復原時沒有動到它，作者照這一步開始時的；重做時照這一步結束時的（手打）
    o.b.undo();
    expect(o.authors()).toEqual(["題目:import", "圖:agent", "圖:paste"]);
    expect(await o.revealRefuses(FIG, 1)).toBe(true);
    replayMatches(o);
    o.b.redo();
    expect(o.authors()).toEqual(["題目:typing"]);
    o.b.undo();
    expect(o.authors()).toEqual(["題目:import", "圖:agent", "圖:paste"]);
    replayMatches(o);
  });

  it("存下的位置對不上（存檔被改過）：用猜的，寧可多保護學生（第 45 輪：原本照文字從前面的開始拿）", async () => {
    const o = await twoFigures();
    deleteBoth(o);
    const snap = copy(o.b.undoSnapshot());
    const lines = { undo: snap.lines!.undo.map((f) => f.map(([a, b, c]) => [a, b, c, 0] as [string, string, number, number])), redo: snap.lines!.redo };
    const r = open(o.b.getText(), copy(o.b.checkpoints), { ...snap, lines });
    r.b.undo();
    expect(r.authors()).toEqual(["題目:import", "圖:paste", "圖:paste"]);
  });
});

describe("兩次打字合成一個版本點：復原到中間的狀態照實際的作者", () => {
  it("檢查者的例子：復原一次回到學生打的「答案：2」，是手打；「看完整詳解」不能刪", async () => {
    const o = await retype();
    o.b.undo();
    expect(o.b.getText()).toBe("題目\n答案：2\n");
    expect(o.authors()).toEqual(["題目:import", "答案：2:typing"]);
    expect(await o.revealRefuses("答案：2")).toBe(true);
    replayMatches(o);
    // 再復原一次回到 AI 的「答案：3」、重做回到學生的
    o.b.undo();
    expect(o.authors()).toEqual(["題目:import", "答案：3:agent"]);
    o.b.redo();
    expect(o.authors()).toEqual(["題目:import", "答案：2:typing"]);
    replayMatches(o);
  });

  it("用存下的復原紀錄重開（還沒存成版本點、已經存成版本點都一樣）再復原：手打", async () => {
    for (const flush of [false, true]) {
      const o = await retype();
      if (flush) o.b.flushTyping();
      const r = o.reopen();
      expect(r.authors()).toEqual(["題目:import", "答案：20:typing"]);
      r.b.undo();
      expect(r.authors()).toEqual(["題目:import", "答案：2:typing"]);
      expect(await r.revealRefuses("答案：2")).toBe(true);
      // 復原後重開，重播存下的版本紀錄也是手打
      const r2 = r.reopen();
      expect(r2.authors()).toEqual(["題目:import", "答案：2:typing"]);
      r2.b.undo();
      expect(r2.authors()).toEqual(["題目:import", "答案：3:agent"]);
    }
  });
});

describe("每一步拿掉的行和編輯器的復原紀錄對齊", () => {
  it.each([false, true])("連續打字合成一步：那一步自己新寫的行被拿掉時不記，復原放回的是原本的（中間存成版本點：%s）", (flushBetween) => {
    const o = open("題目\nab\n尾\n");
    o.b.replaceAll("題目\nab\n尾\n", "agent", "AI");
    // AI 寫的 ab：先讓它成為 AI 的
    o.b.replaceAll("題目\nab!\n尾\n", "agent", "AI");
    o.b.replaceAll("題目\nab\n尾\n", "agent", "AI");
    expect(o.authors()).toEqual(["題目:import", "ab:agent", "尾:import"]);
    const p = o.b.view.state.doc.line(2).from;
    const t0 = Date.now() + 10_000;
    const type = (changes: { from: number; to?: number; insert?: string }, dt: number, userEvent = "input.type") =>
      o.b.view.dispatch({ changes, userEvent, annotations: Transaction.time.of(t0 + dt) });
    type({ from: p, insert: "ab\n" }, 0); // 在 AI 的 ab 上面打一行 ab
    if (flushBetween) o.b.flushTyping(); // AI 開始工作前存成版本點：接著打的字還是合成同一步
    type({ from: p, insert: "Q" }, 10); // 改成 Qab（拿掉剛打的 ab）
    type({ from: p + 4, to: p + 7 }, 20, "delete"); // 刪掉 AI 的 ab
    expect(o.authors()).toEqual(["題目:import", "Qab:typing", "尾:import"]);
    expect(undoDepth(o.b.view.state)).toBe(3);
    o.b.undo();
    expect(o.authors()).toEqual(["題目:import", "ab:agent", "尾:import"]);
    replayMatches(o);
  });

  it("沒有改到字的復原（打了又刪掉合成的一步）也是一步：之後的復原放回對的作者", async () => {
    const o = open("題目\n");
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: "p\n" }, userEvent: "input.paste", annotations: isolateHistory.of("full") });
    o.b.replaceAll(`${o.b.getText()}p\nq\n`, "agent", "AI");
    expect(o.authors()).toEqual(["題目:import", "p:paste", "p:agent", "q:agent"]);
    // 學生刪掉自己貼的 p（文字一樣的最近作者是 AI：照文字找會錯）
    const p = o.b.view.state.doc.line(2);
    o.b.view.dispatch({ changes: { from: p.from, to: p.to + 1 }, userEvent: "delete", annotations: isolateHistory.of("full") });
    o.b.flushTyping();
    // 在 q 後面打 x 又刪掉（合成一步，沒有改到字）
    const q = o.b.view.state.doc.line(3);
    const t0 = Date.now() + 10_000;
    o.b.view.dispatch({ changes: { from: q.to, insert: "x" }, userEvent: "input.type", annotations: [Transaction.time.of(t0), isolateHistory.of("before")] });
    o.b.view.dispatch({ changes: { from: q.to, to: q.to + 1 }, userEvent: "delete", annotations: Transaction.time.of(t0 + 10) });
    o.b.flushTyping();
    // 打了又刪掉：照最後一個點的作者
    expect(o.authors()).toEqual(["題目:import", "p:agent", "q:agent"]);
    // 學生再貼一個 p、AI 也在最後加一個 p，都復原（可以重做的有兩步；照文字找最近的作者是 AI）
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: "p\n" }, userEvent: "input.paste", annotations: isolateHistory.of("full") });
    o.b.replaceAll(`${o.b.getText()}p\n`, "agent", "AI");
    expect(o.authors()).toEqual(["題目:import", "p:agent", "q:agent", "p:paste", "p:agent"]);
    o.b.undo();
    o.b.undo();
    const depth = undoDepth(o.b.view.state);
    o.b.undo(); // 沒有改到字：編輯器不加重做的步驟
    expect(undoDepth(o.b.view.state)).toBe(depth - 1);
    expect(redoDepth(o.b.view.state)).toBe(2);
    expect(o.b.getText()).toBe("題目\np\nq\n");
    // 重做放回的是學生貼的 p、再來是 AI 的（重做的步驟沒有被打亂）
    o.b.redo();
    expect(o.authors()).toEqual(["題目:import", "p:agent", "q:agent", "p:paste"]);
    o.b.redo();
    expect(o.authors()).toEqual(["題目:import", "p:agent", "q:agent", "p:paste", "p:agent"]);
    o.b.undo();
    o.b.undo();
    o.b.undo();
    expect(o.authors()).toEqual(["題目:import", "p:paste", "p:agent", "q:agent"]);
    expect(await o.revealRefuses("p", 0)).toBe(true);
    replayMatches(o);
  });

  it("沒有改到字的復原之後重做、再復原：用的是重做那一步記的", () => {
    const o = open("題目\n");
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: "p\n" }, userEvent: "input.paste", annotations: isolateHistory.of("full") });
    o.b.replaceAll(`${o.b.getText()}p\nq\n`, "agent", "AI");
    // 在 q 後面打 x 又刪掉（合成一步，沒有改到字）
    const q = o.b.view.state.doc.line(4);
    const t0 = Date.now() + 10_000;
    o.b.view.dispatch({ changes: { from: q.to, insert: "x" }, userEvent: "input.type", annotations: [Transaction.time.of(t0), isolateHistory.of("before")] });
    o.b.view.dispatch({ changes: { from: q.to, to: q.to + 1 }, userEvent: "delete", annotations: Transaction.time.of(t0 + 10) });
    // 學生刪掉自己貼的 p（文字一樣的最近作者是 AI：照文字找會錯）
    const p = o.b.view.state.doc.line(2);
    o.b.view.dispatch({ changes: { from: p.from, to: p.to + 1 }, userEvent: "delete", annotations: isolateHistory.of("full") });
    o.b.undo();
    o.b.undo(); // 沒有改到字
    o.b.redo(); // 再刪掉學生的 p
    expect(o.authors()).toEqual(["題目:import", "p:agent", "q:agent"]);
    o.b.undo();
    expect(o.authors()).toEqual(["題目:import", "p:paste", "p:agent", "q:agent"]);
    replayMatches(o);
  });

  it("空白板開始：貼上、全部刪掉、復原、重做", () => {
    const o = open("");
    o.b.view.dispatch({ changes: { from: 0, insert: `${FIG}\n` }, userEvent: "input.paste", annotations: isolateHistory.of("full") });
    o.b.view.dispatch({ changes: { from: 0, to: o.b.view.state.doc.length }, userEvent: "delete", annotations: isolateHistory.of("full") });
    expect(o.b.currentBlame()).toEqual([]);
    o.b.undo();
    expect(o.authors()).toEqual(["圖:paste"]);
    o.b.redo();
    expect(o.b.currentBlame()).toEqual([]);
    o.b.undo();
    replayMatches(o);
    expect(o.reopen().authors()).toEqual(["圖:paste"]);
  });

  it("超過 520 步時和編輯器一樣丟掉最舊的；存檔的步數和復原紀錄一樣", () => {
    // 學生貼的 s，AI 也寫了一個 s（照文字找最近的作者是 AI）
    const o = open("題目\n");
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: "s\n" }, userEvent: "input.paste", annotations: isolateHistory.of("full") });
    o.b.replaceAll("題目\ns\ns\n", "agent", "AI");
    expect(o.authors()).toEqual(["題目:import", "s:paste", "s:agent"]);
    /** 在最後打一個 x、再刪掉，各自一步 */
    const toggle = (n: number) => {
      for (let i = 0; i < n; i++) {
        const end = o.b.view.state.doc.length;
        o.b.view.dispatch({ changes: i % 2 ? { from: end - 1, to: end } : { from: end, insert: "x" }, userEvent: "input.type", annotations: isolateHistory.of("full") });
      }
    };
    toggle(512);
    // 學生刪掉自己貼的 s（第 515 步），再打 16 步：超過 520 步，最舊的被丟掉
    const line = o.b.view.state.doc.line(2);
    o.b.view.dispatch({ changes: { from: line.from, to: line.to + 1 }, userEvent: "delete", annotations: isolateHistory.of("full") });
    toggle(16);
    expect(o.b.getText()).toBe("題目\ns\n");
    const snap = o.b.undoSnapshot();
    expect(undoDepth(o.b.view.state)).toBeLessThan(520);
    expect(snap.lines!.undo.length).toBe(undoDepth(o.b.view.state));
    expect(snap.lines!.redo.length).toBe(redoDepth(o.b.view.state));
    for (let i = 0; i < 17; i++) o.b.undo();
    expect(o.authors()).toEqual(["題目:import", "s:paste", "s:agent"]);
    expect(o.b.undoSnapshot().lines!.redo.length).toBe(17);
  });

  it("存下的每一步拿掉的行沒有、格式不對、步數對不上：整個復原紀錄不用（不猜放回的行的作者：第 44 輪），不會出錯", async () => {
    const o = await twoFigures();
    deleteBoth(o);
    const snap = copy(o.b.undoSnapshot());
    for (const lines of [undefined, { undo: snap.lines!.undo.slice(1), redo: [] }, { undo: [[["x", "nope", 1, 0]]], redo: [] }, { undo: "x", redo: [] }] as unknown as UndoSnapshot["lines"][]) {
      const r = open(o.b.getText(), copy(o.b.checkpoints), { ...snap, lines });
      expect(undoDepth(r.b.view.state)).toBe(0);
      r.b.undo();
      expect(r.b.getText()).toBe(o.b.getText());
    }
    expect(decodeLineFrames([[["a", "paste", -1, 3]], []])).toEqual([[{ line: { text: "a", source: "paste", seq: -1 }, at: 3 }], []]);
    for (const bad of [[[["a", "toString", 1, 0]]], [[["a\nb", "paste", 1, 0]]], [[["a", "paste", -2, 0]]], [[["a", "paste", 1, -1]]], [[["a", "paste", 1]]], [["a"]], {}])
      expect(decodeLineFrames(bad)).toBeNull();
  });
});

describe("版本點記下新的行的作者（authors）", () => {
  it("重播照記的；格式不對、超出範圍時照舊的規則", () => {
    const base: Checkpoint[] = [
      { seq: 1, time: "", source: "paste", text: "x" },
      { seq: 2, time: "", source: "typing", text: "", kept: [] },
      { seq: 3, time: "", source: "agent", text: "x", kept: [] },
      { seq: 4, time: "", source: "undo", note: "復原", text: "", kept: [] },
    ];
    const tail = (cp: Partial<Checkpoint>) => blameCheckpoints([...base, { seq: 5, time: "", source: "undo", text: "x", kept: [], ...cp }]).map((l) => `${l.source}${l.seq}`);
    // 沒有記：照出現過同一份全文的版本找（最近的）
    expect(tail({})).toEqual(["agent3"]);
    expect(tail({ authors: [[0, "paste", 1]] })).toEqual(["paste1"]);
    expect(tail({ authors: [] })).toEqual(["undo5"]);
    for (const authors of [[[1, "paste", 1]], [[0, "toString", 1]], [[0, "paste", -1]], [[0, "agent", 3], [0, "paste", 1]], [[0, "paste"]], "x"])
      expect(tail({ authors } as unknown as Partial<Checkpoint>)).toEqual(["agent3"]);
    expect(decodeAuthors([[0, "paste", 1]], 1)).toEqual(new Map([[0, { source: "paste", seq: 1 }]]));
  });

  it("各種修改混在一起：每一個版本點重播都和白板記的一樣", async () => {
    const o = open("題目\n一\n二\n");
    const ops: (() => unknown)[] = [
      () => o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: "貼\n" }, userEvent: "input.paste" }),
      () => executeTool("edit_whiteboard", { operations: [{ op: "insert", line: 2, content: "AI 一" }] }, o.host, { mode: "chat", boardEdits: 0 }),
      () => o.b.view.dispatch({ changes: { from: o.b.view.state.doc.line(3).from, insert: "改" }, userEvent: "input.type", annotations: isolateHistory.of("full") }),
      () => o.b.undo(),
      () => o.b.undo(),
      () => o.b.redo(),
      () => o.b.view.dispatch({ changes: { from: 0, to: o.b.view.state.doc.line(2).to + 1 }, userEvent: "delete", annotations: isolateHistory.of("full") }),
      () => o.b.flushTyping(),
      () => o.b.undo(),
      () => executeTool("edit_whiteboard", { operations: [{ op: "replace", line: 1, content: "題目" }] }, o.host, { mode: "chat", boardEdits: 0 }),
      () => o.b.undo(),
      () => o.b.undo(),
      () => o.b.redo(),
      () => o.b.redo(),
    ];
    for (const op of ops) {
      await op();
      replayMatches(o);
      const r = o.reopen();
      expect(r.authors()).toEqual(o.authors());
    }
  });
});
