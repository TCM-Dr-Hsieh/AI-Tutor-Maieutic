// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 46 輪審查（docs/review/mixed-shapes.md §55）：
 * 某一步復原連文字和作者都沒變（打了又刪掉合成的一步）時，當下的復原步數從 2 減到 1，關閉再開又回到 2，要多按一次
 * → 白板沒有通知畫面，畫面不存檔，undo.json 還是舊的步數。改成這種復原也通知（不存版本點）
 * 存讀照家教、總導師的做法：白板通知就標成要存，存檔時帶上 undoSnapshot()（專案的儲存函式、記憶體檔案庫）
 */
import { undoDepth } from "@codemirror/commands";
import { Transaction } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import { BoardController, type BoardChange } from "../editor/board";
import { emptyAttempt, loadAttemptAt, saveAttemptAt } from "../session/attempts";
import type { Attempt } from "../session/types";
import { MemoryStore } from "../storage/memory";

let boards: BoardController[] = [];
afterEach(() => {
  boards.forEach((b) => b.destroy());
  boards = [];
  document.body.innerHTML = "";
});

const DIR = "projects/p/sessions/notes/a1";
let clock = Date.now() + 100_000;

/** 一刷：白板通知就標成要存；save() 照畫面的做法存（白板內容、版本點、復原紀錄） */
function session(store: MemoryStore, attempt: Attempt) {
  let a = attempt;
  let dirty = false;
  const changes: BoardChange[] = [];
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const b = new BoardController({
    parent,
    initialText: a.markdown,
    checkpoints: a.checkpoints,
    initialUndo: a.undo,
    handlers: { resolveAsset: () => undefined, edit: () => undefined },
    onChange: (c) => {
      changes.push(c);
      dirty = true;
    },
  });
  boards.push(b);
  const save = async () => {
    b.flushTyping();
    if (!dirty) return false;
    dirty = false;
    const rev = await saveAttemptAt(store, DIR, { ...a, markdown: b.getText(), checkpoints: [...b.checkpoints], undo: b.undoSnapshot() }, new Set());
    a = { ...a, rev };
    return true;
  };
  return { b, save, changes };
}

describe("沒有改到字、作者也沒變的復原：一樣存檔，重開後步數一樣", () => {
  it("檢查者的例子：貼上答案、在末尾打 0 又刪掉；復原一次後存檔重開，再按一次復原就拿掉貼上的答案", async () => {
    const store = new MemoryStore();
    const s = session(store, { ...emptyAttempt("a1"), markdown: "題目\n" });
    s.b.view.dispatch({ changes: { from: s.b.view.state.doc.length, insert: "答案：12\n" }, userEvent: "input.paste", annotations: Transaction.time.of((clock += 5000)) });
    const end = s.b.view.state.doc.line(2).to;
    const t = (clock += 5000);
    s.b.view.dispatch({ changes: { from: end, insert: "0" }, userEvent: "input.type", annotations: Transaction.time.of(t) });
    s.b.view.dispatch({ changes: { from: end, to: end + 1 }, userEvent: "delete.backward", annotations: Transaction.time.of(t + 10) });
    expect(await s.save()).toBe(true);
    expect(undoDepth(s.b.view.state)).toBe(2);
    s.changes.length = 0;
    s.b.undo(); // 沒有改到字、作者也沒變
    expect(s.b.getText()).toBe("題目\n答案：12\n");
    expect(undoDepth(s.b.view.state)).toBe(1);
    // 通知了（沒有存版本點），畫面存檔
    expect(s.changes.map((c) => [c.markdown, c.checkpointAdded])).toEqual([["題目\n答案：12\n", false]]);
    expect(await s.save()).toBe(true);
    // 關閉再開：步數一樣，按一次復原就拿掉貼上的答案
    const reopened = session(store, await loadAttemptAt(store, DIR, "a1"));
    expect(undoDepth(reopened.b.view.state)).toBe(1);
    reopened.b.undo();
    expect(reopened.b.getText()).toBe("題目\n");
  });

  it("沒有可以復原的步驟時按復原：不通知、不存檔", async () => {
    const store = new MemoryStore();
    const s = session(store, { ...emptyAttempt("a1"), markdown: "題目\n" });
    s.b.undo();
    expect(s.changes).toEqual([]);
    expect(await s.save()).toBe(false);
  });
});
