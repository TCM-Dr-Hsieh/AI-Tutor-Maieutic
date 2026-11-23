// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 54 輪審查（docs/review/mixed-shapes.md §63）。
 * 1. [P2] 關窗重存時重新打開另一刷再打字，新字遺失：背景照樣重存那一刷的舊草稿，畫面的新存檔被當成版本衝突
 *    → 畫面接手的草稿（重新打開時 peekUnsaved）不再重存
 * 2. [P2] 舊畫面能蓋過完整的新交易紀錄：交易紀錄寫好、版本號還沒更新時，舊畫面加一則對話就能存，白板退回舊的
 *    → 交易紀錄寫好就算存好了（這一次的版本號）；存檔前的版本檢查也算交易紀錄的版本號
 * 3. [P3] 版本檔原本就壞掉時存檔中斷，重開拿到舊的白板和新的對話 → 版本檔壞掉時也照完整的交易紀錄
 */
import { undoDepth } from "@codemirror/commands";
import { Transaction } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import { guardClose } from "../app/closeGuard";
import { BoardController } from "../editor/board";
import { emptyAttempt, loadAttemptAt, resaveLeftUnsaved, SaveConflictError, saveAttemptAt } from "../session/attempts";
import type { Attempt, ChatMessage } from "../session/types";
import { forgetUnsavedUnder, leftUnsavedEntries, peekUnsaved } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { waitForAllSaves } from "../storage/saveQueue";

const DIR = "projects/p/sessions/notes/a1";
const DIR2 = "projects/p/sessions/notes/a2";
let boards: BoardController[] = [];
afterEach(() => {
  boards.forEach((b) => b.destroy());
  boards = [];
  forgetUnsavedUnder("projects");
  document.body.innerHTML = "";
});
let clock = Date.now() + 100_000;
const tick = () => new Promise((r) => setTimeout(r, 0));
const msg = (text: string): ChatMessage => ({ id: text, role: "user", text, time: "2026-11-22T00:00:00Z" });

/** 寫入某個檔案（路徑結尾）時停住直到放行；照 fail 寫入失敗 */
function controlledStore() {
  const store = new MemoryStore();
  const write = store.writeBytes.bind(store);
  const holds = new Map<string, (() => void) | null>();
  const ctl = {
    fail: null as string | null,
    hold: (k: string) => void holds.set(k, null),
    release: (k: string) => {
      const r = holds.get(k);
      holds.delete(k);
      r?.();
    },
    waiting: (k: string) => !!holds.get(k),
  };
  store.writeBytes = async (path: string, data: Uint8Array) => {
    for (const [k, r] of holds) if (r === null && path.endsWith(k)) await new Promise<void>((res) => holds.set(k, res));
    if (ctl.fail && path.endsWith(ctl.fail)) throw new Error(`${ctl.fail} 寫入失敗`);
    return write(path, data);
  };
  return { store, ctl };
}

/** 照家教的做法打開一刷：白板通知就標成要存；存檔失敗時保留「還沒存」 */
function openAttempt(store: MemoryStore, dir: string, attempt: Attempt) {
  let a = attempt;
  let dirty = false;
  let last: Promise<void> = Promise.resolve();
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const b = new BoardController({
    parent,
    initialText: a.markdown,
    checkpoints: a.checkpoints,
    initialUndo: a.undo,
    handlers: { resolveAsset: () => undefined, edit: () => undefined },
    onChange: () => void (dirty = true),
  });
  boards.push(b);
  const rev = { current: a.rev };
  const flush = (): Promise<void> => {
    b.flushTyping();
    if (!dirty) return last;
    dirty = false;
    last = saveAttemptAt(store, dir, { ...a, markdown: b.getText(), checkpoints: [...b.checkpoints], undo: b.undoSnapshot() }, new Set(), { rev, closed: () => false }).then(() => undefined);
    last.catch(() => void (dirty = true));
    return last;
  };
  const type = (text: string) =>
    b.view.dispatch({ changes: { from: b.view.state.doc.length, insert: text }, userEvent: "input.type", annotations: Transaction.time.of((clock += 5000)) });
  const setChat = (chat: ChatMessage[]) => {
    a = { ...a, chat };
    dirty = true;
  };
  return { b, flush, type, setChat, rev, steps: () => undoDepth(b.view.state), pending: () => dirty };
}

/** 和畫面打開時一樣：讀磁碟，再看記憶體裡有沒有沒存成功的內容（有就接手） */
async function reopen(store: MemoryStore, dir: string, id: string) {
  const disk = await loadAttemptAt(store, dir, id);
  return openAttempt(store, dir, peekUnsaved(dir, disk.rev, disk.revUnknown) ?? disk);
}

describe("關窗重存時重新打開另一刷：畫面接手的草稿不再重存", () => {
  it("檢查者的例子：第一份重存停住時重新打開第二刷、加一行；關窗後磁碟上是新的，復原步數照畫面上的", async () => {
    const { store, ctl } = controlledStore();
    // 兩刷離開時都存檔失敗（第二刷有 1 步復原）
    const first = openAttempt(store, DIR, { ...emptyAttempt("a1"), markdown: "第一刷\n" });
    const second = openAttempt(store, DIR2, { ...emptyAttempt("a2"), markdown: "第二刷\n" });
    first.type("A\n");
    second.type("B\n");
    ctl.fail = "saving.json";
    for (const [o, dir] of [[first, DIR], [second, DIR2]] as const)
      await expect(saveAttemptAt(store, dir, { ...emptyAttempt(dir === DIR ? "a1" : "a2"), markdown: o.b.getText(), checkpoints: [...o.b.checkpoints], undo: o.b.undoSnapshot() }, new Set(), { rev: { current: 0 }, closed: () => true })).rejects.toThrow();
    ctl.fail = null;
    // 兩刷都已經離開，目前開著的是另一刷（沒有修改）
    let current = openAttempt(store, "projects/p/sessions/notes/a3", { ...emptyAttempt("a3"), markdown: "第三刷\n" });
    const asked: string[] = [];
    let handler!: (e: { preventDefault(): void }) => Promise<void>;
    await guardClose(
      { onCloseRequested: async (h) => ((handler = h), () => undefined) },
      { flush: () => current.flush(), waitAll: waitForAllSaves, pending: () => current.pending(), saveLeft: () => resaveLeftUnsaved(store), leftover: () => leftUnsavedEntries().length > 0, confirmClose: async (m) => (asked.push(m), false) },
    );
    ctl.hold(`${DIR}/note.md`);
    let prevented = false;
    const closing = handler({ preventDefault: () => void (prevented = true) });
    await tick();
    expect(ctl.waiting(`${DIR}/note.md`)).toBe(true);
    // 重新打開第二刷（接手記憶體裡的草稿），加一行
    current = await reopen(store, DIR2, "a2");
    current.type("重新打開後加的\n");
    expect(current.steps()).toBe(2);
    // 還沒到自動存檔（0.5 秒）就放行：背景接著重存，輪到第二刷時畫面已經接手，不能存舊的草稿
    ctl.release(`${DIR}/note.md`);
    await closing;
    expect(prevented).toBe(false);
    expect(asked).toEqual([]);
    const disk = await loadAttemptAt(store, DIR2, "a2");
    expect(disk.markdown).toBe("第二刷\nB\n重新打開後加的\n");
    expect((await reopen(store, DIR2, "a2")).steps()).toBe(2);
  });
});

describe("交易紀錄寫好就算存好：版本檢查也算交易紀錄", () => {
  async function interrupted() {
    const { store, ctl } = controlledStore();
    const o = openAttempt(store, DIR, { ...emptyAttempt("a1"), markdown: "題目\n" });
    o.type("第一步\n");
    await o.flush();
    // 先前開著的舊畫面
    const old = await loadAttemptAt(store, DIR, "a1");
    o.type("第二步\n");
    ctl.fail = "meta.json";
    // 交易紀錄寫好就算存好了（第 55 輪）
    await o.flush();
    ctl.fail = null;
    return { store, ctl, o, old };
  }

  it("檢查者的例子：版本號還沒更新時，舊畫面加一則對話再存被擋下；重開後白板是新的", async () => {
    const { store, old } = await interrupted();
    await expect(saveAttemptAt(store, DIR, { ...old, chat: [msg("舊畫面的")] }, new Set())).rejects.toBeInstanceOf(SaveConflictError);
    const disk = await loadAttemptAt(store, DIR, "a1");
    expect(disk.markdown).toBe("題目\n第一步\n第二步\n");
  });

  it("寫交易紀錄的那個畫面照常接著存（版本號是這一次的）；再中斷一次（交易紀錄比版本檔新兩號）也照最新的", async () => {
    const { store, ctl, o } = await interrupted();
    expect(o.rev.current).toBe(2);
    o.type("第三步\n");
    ctl.fail = "note.md";
    await o.flush();
    ctl.fail = null;
    expect(o.rev.current).toBe(3);
    const disk = await loadAttemptAt(store, DIR, "a1");
    expect([disk.markdown, disk.rev]).toEqual(["題目\n第一步\n第二步\n第三步\n", 3]);
    // 接著照常存好
    o.type("第四步\n");
    await o.flush();
    const done = await loadAttemptAt(store, DIR, "a1");
    expect([done.markdown, done.rev]).toEqual(["題目\n第一步\n第二步\n第三步\n第四步\n", 4]);
    expect(await store.exists(`${DIR}/saving.json`)).toBe(false);
  });
});

describe("版本檔原本就壞掉時存檔中斷：照完整的交易紀錄", () => {
  it("檢查者的例子：重開拿到的是這一次的整份（不是舊的白板配新的對話），再存一次新的字還在", async () => {
    const { store, ctl } = controlledStore();
    const o = openAttempt(store, DIR, { ...emptyAttempt("a1"), markdown: "題目\n" });
    o.type("第一步\n");
    o.setChat([msg("第一則")]);
    await o.flush();
    // 版本檔壞掉
    await store.writeBytes(`${DIR}/meta.json`, new TextEncoder().encode("{壞掉"));
    const r = await reopen(store, DIR, "a1");
    r.type("第二步\n");
    r.setChat([msg("第一則"), msg("第二則")]);
    ctl.fail = "note.md";
    await r.flush();
    ctl.fail = null;
    const disk = await loadAttemptAt(store, DIR, "a1");
    expect(disk.markdown).toBe("題目\n第一步\n第二步\n");
    expect(disk.chat.map((m) => m.text)).toEqual(["第一則", "第二則"]);
    // 從這個畫面再存一次：新的字還在
    const again = openAttempt(store, DIR, disk);
    again.setChat([...disk.chat, msg("第三則")]);
    await again.flush();
    const final = await loadAttemptAt(store, DIR, "a1");
    expect(final.markdown).toBe("題目\n第一步\n第二步\n");
    expect(final.chat.map((m) => m.text)).toEqual(["第一則", "第二則", "第三則"]);
  });
});
