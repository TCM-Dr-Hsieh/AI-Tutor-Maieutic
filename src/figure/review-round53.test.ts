// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 53 輪審查（docs/review/mixed-shapes.md §62）。
 * 1. [P2] 讀取和存檔交錯會混用新舊版本：先讀到舊的白板，再讓另一筆存檔完成，拿到舊的白板、新的對話和新的版本號，
 *    復原從 2 步變 0 步；接著只新增一則對話再存，磁碟上的白板退回舊的 → 讀取也排進這一刷的存檔佇列
 * 2. [P2] 關窗重存時刪掉另一刷，卡在重試：舊的清單照樣存已刪的那一刷，被擋下後又加回待存稿 → 存之前確認那一份還在，不在就不存、不加回
 * 3. [P3] 完整的 saving.json 被舊檔擋住：舊的 chat.json 暫時讀不到時打不開 → 先讀交易紀錄，用得到就不讀那些舊檔
 */
import { undoDepth } from "@codemirror/commands";
import { Transaction } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import { guardClose } from "../app/closeGuard";
import { BoardController } from "../editor/board";
import { deleteFolderSafely, emptyAttempt, loadAttemptAt, resaveLeftUnsaved, SaveConflictError, saveAttemptAt } from "../session/attempts";
import type { Attempt, ChatMessage } from "../session/types";
import { forgetUnsavedUnder, leftUnsavedEntries, rememberUnsaved } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { unblockWritesUnder, waitForAllSaves } from "../storage/saveQueue";

const DIR = "projects/p/sessions/notes/a1";
const DIR2 = "projects/p/sessions/notes/a2";
let boards: BoardController[] = [];
afterEach(() => {
  boards.forEach((b) => b.destroy());
  boards = [];
  forgetUnsavedUnder("projects");
  unblockWritesUnder(DIR2);
  document.body.innerHTML = "";
});
let clock = Date.now() + 100_000;
const tick = () => new Promise((r) => setTimeout(r, 0));
const msg = (text: string): ChatMessage => ({ id: text, role: "user", text, time: "2026-11-22T00:00:00Z" });

/** 讀、寫某個檔案（路徑結尾）時停住直到放行；記下讀寫的順序；照 fail 寫入失敗、readFail 暫時讀不到 */
function controlledStore() {
  const store = new MemoryStore();
  const write = store.writeBytes.bind(store);
  const read = store.readBytes.bind(store);
  const holds = new Map<string, (() => void) | null>();
  const ctl = {
    log: [] as string[],
    fail: null as string | null,
    readFail: null as string | null,
    hold: (key: string) => void holds.set(key, null),
    release: (key: string) => {
      const r = holds.get(key);
      holds.delete(key);
      r?.();
    },
    waiting: (key: string) => !!holds.get(key),
  };
  const gate = async (key: string) => {
    for (const [k, r] of holds) if (r === null && key.endsWith(k)) await new Promise<void>((res) => holds.set(k, res));
  };
  store.writeBytes = async (path: string, data: Uint8Array) => {
    await gate(`write:${path}`);
    if (ctl.fail && path.endsWith(ctl.fail)) throw new Error(`${ctl.fail} 寫入失敗`);
    ctl.log.push(`write ${path.split("/").pop()}`);
    return write(path, data);
  };
  store.readBytes = async (path: string) => {
    await gate(`read:${path}`);
    if (ctl.readFail && path.endsWith(ctl.readFail)) throw new Error(`${ctl.readFail} 暫時讀不到`);
    ctl.log.push(`read ${path.split("/").pop()}`);
    return read(path);
  };
  return { store, ctl };
}

/** 一刷：兩步復原、兩則對話，存好 */
async function savedAttempt(store: MemoryStore) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const b = new BoardController({ parent, initialText: "題目\n", checkpoints: [], handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => undefined });
  boards.push(b);
  for (const s of ["第一步\n", "第二步\n"]) b.view.dispatch({ changes: { from: b.view.state.doc.length, insert: s }, userEvent: "input.type", annotations: Transaction.time.of((clock += 5000)) });
  b.flushTyping();
  const a: Attempt = { ...emptyAttempt("a1"), markdown: b.getText(), checkpoints: [...b.checkpoints], chat: [msg("第一則"), msg("第二則")], undo: b.undoSnapshot() };
  const rev = await saveAttemptAt(store, DIR, a, new Set());
  return { ...a, rev };
}

function stepsOf(a: Attempt) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const b = new BoardController({ parent, initialText: a.markdown, checkpoints: a.checkpoints, initialUndo: a.undo, handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => undefined });
  boards.push(b);
  return undoDepth(b.view.state);
}

describe("讀取和存檔不交錯：讀到的一定是同一次存檔的內容", () => {
  it("檢查者的例子：讀到一半時另一筆存檔排進來，要等讀完才寫；讀到的是舊的一整份（2 步復原），之後用舊的內容存檔被擋下，白板不會退回", async () => {
    const { store, ctl } = controlledStore();
    const old = await savedAttempt(store);
    ctl.log.length = 0;
    // 讀到 note.md 之後、chat.json 之前停住
    ctl.hold(`read:${DIR}/chat.json`);
    const loading = loadAttemptAt(store, DIR, "a1");
    await tick();
    expect(ctl.waiting(`read:${DIR}/chat.json`)).toBe(true);
    // 另一筆存檔（新的白板、新的對話）
    const saving = saveAttemptAt(store, DIR, { ...old, markdown: `${old.markdown}第三步\n`, chat: [...old.chat, msg("第三則")] }, new Set());
    await tick();
    expect(ctl.log.filter((l) => l.startsWith("write"))).toEqual([]);
    ctl.release(`read:${DIR}/chat.json`);
    const loaded = await loading;
    await saving;
    // 讀到的是舊的一整份
    expect(loaded.markdown).toBe(old.markdown);
    expect(loaded.chat.map((m) => m.text)).toEqual(["第一則", "第二則"]);
    expect(loaded.rev).toBe(old.rev);
    expect(stepsOf(loaded)).toBe(2);
    // 這一次讀取的每一個檔案都在另一筆存檔的第一個寫入之前
    const firstWrite = ctl.log.findIndex((l) => l.startsWith("write"));
    expect(firstWrite).toBeGreaterThan(ctl.log.indexOf("read chat.json"));
    expect(ctl.log.slice(firstWrite).some((l) => l.startsWith("read"))).toBe(false);
    // 用舊的內容只新增一則對話再存：磁碟上比較新，擋下，白板不會退回舊的
    await expect(saveAttemptAt(store, DIR, { ...loaded, chat: [...loaded.chat, msg("舊畫面的")] }, new Set())).rejects.toBeInstanceOf(SaveConflictError);
    expect((await loadAttemptAt(store, DIR, "a1")).markdown).toBe(`${old.markdown}第三步\n`);
  });
});

describe("關窗重存時刪掉另一刷：已刪的那一份不存、不加回，不會一直重試", () => {
  async function twoDrafts() {
    const { store, ctl } = controlledStore();
    ctl.fail = "saving.json";
    for (const [dir, id] of [[DIR, "a1"], [DIR2, "a2"]])
      await expect(saveAttemptAt(store, dir, { ...emptyAttempt(id), markdown: `${id} 的草稿\n` }, new Set(), { rev: { current: 0 }, closed: () => true })).rejects.toThrow();
    ctl.fail = null;
    expect(leftUnsavedEntries().map(([d]) => d)).toEqual([DIR, DIR2]);
    return { store, ctl };
  }

  it("檢查者的例子：第一份重存時刪掉第二刷；第二刷不存、不加回待存稿，關窗只跑一輪", async () => {
    const { store, ctl } = await twoDrafts();
    let rounds = 0;
    let handler!: (e: { preventDefault(): void }) => Promise<void>;
    const asked: string[] = [];
    await guardClose(
      { onCloseRequested: async (h) => ((handler = h), () => undefined) },
      {
        flush: async () => undefined,
        waitAll: waitForAllSaves,
        pending: () => false,
        saveLeft: () => (rounds++, resaveLeftUnsaved(store)),
        leftover: () => leftUnsavedEntries().length > 0,
        confirmClose: async (m) => (asked.push(m), false),
      },
    );
    ctl.hold(`write:${DIR}/note.md`);
    let prevented = false;
    const closing = handler({ preventDefault: () => void (prevented = true) });
    await tick();
    expect(ctl.waiting(`write:${DIR}/note.md`)).toBe(true);
    // 第一份重存時，刪掉第二刷
    await deleteFolderSafely(store, DIR2, { path: "projects/p/list.json", key: "attempts", id: "a2" });
    ctl.release(`write:${DIR}/note.md`);
    await closing;
    expect(prevented).toBe(false);
    expect(asked).toEqual([]);
    expect(rounds).toBe(1);
    expect(leftUnsavedEntries()).toEqual([]);
    expect(await store.exists(DIR2)).toBe(false);
  });

  it("重存時同一刷換成比較新的一份：舊的不蓋過新的，新的留著等下一輪", async () => {
    const { store, ctl } = await twoDrafts();
    ctl.hold(`write:${DIR}/note.md`);
    const first = resaveLeftUnsaved(store);
    await tick();
    // 第二刷換成比較新的一份（例如重新打開後又離開、存檔又失敗；版本號是打開時的，第 54 輪起交易紀錄寫好就算存好）
    const rev = leftUnsavedEntries().find(([d]) => d === DIR2)![1].attempt.rev;
    const newer = { ...emptyAttempt("a2"), rev, markdown: "a2 比較新的\n" };
    rememberUnsaved(DIR2, newer, true);
    ctl.release(`write:${DIR}/note.md`);
    expect(await first).toEqual([]);
    expect(leftUnsavedEntries().map(([d, u]) => [d, u.attempt.markdown])).toEqual([[DIR2, "a2 比較新的\n"]]);
    expect(await store.exists(`${DIR2}/note.md`)).toBe(false);
    // 下一輪存新的
    expect(await resaveLeftUnsaved(store)).toEqual([]);
    expect((await loadAttemptAt(store, DIR2, "a2")).markdown).toBe("a2 比較新的\n");
  });
});

describe("重存到一半時同一刷換成比較新的一份", () => {
  it.each([true, false])("這一次存好（%s）或沒存成功：都不清掉、不蓋過比較新的那一份", async (succeed) => {
    const { store, ctl } = controlledStore();
    ctl.fail = "saving.json";
    await expect(saveAttemptAt(store, DIR, { ...emptyAttempt("a1"), markdown: "舊的\n" }, new Set(), { rev: { current: 0 }, closed: () => true })).rejects.toThrow();
    ctl.fail = null;
    ctl.hold(`write:${DIR}/saving.json`);
    const saving = resaveLeftUnsaved(store);
    await tick();
    expect(ctl.waiting(`write:${DIR}/saving.json`)).toBe(true);
    rememberUnsaved(DIR, { ...emptyAttempt("a1"), markdown: "比較新的\n" }, true);
    if (!succeed) ctl.fail = "saving.json";
    ctl.release(`write:${DIR}/saving.json`);
    await saving;
    ctl.fail = null;
    expect(leftUnsavedEntries().map(([, u]) => u.attempt.markdown)).toEqual(["比較新的\n"]);
  });
});

describe("先讀交易紀錄：用得到時不讀那些舊檔", () => {
  it("檢查者的例子：舊的 chat.json 暫時讀不到，完整的交易紀錄照樣打開", async () => {
    const { store, ctl } = controlledStore();
    const old = await savedAttempt(store);
    ctl.fail = "note.md";
    // 交易紀錄寫好就算存好了（第 55 輪）
    await saveAttemptAt(store, DIR, { ...old, markdown: `${old.markdown}第三步\n`, chat: [...old.chat, msg("第三則")] }, new Set());
    ctl.fail = null;
    ctl.readFail = "chat.json";
    const loaded = await loadAttemptAt(store, DIR, "a1");
    expect(loaded.markdown).toBe(`${old.markdown}第三步\n`);
    expect(loaded.chat.map((m) => m.text)).toEqual(["第一則", "第二則", "第三則"]);
    expect(ctl.log).not.toContain("read chat.json");
  });

  it("沒有交易紀錄時，暫時讀不到的檔案照樣不打開（免得用空白蓋掉）", async () => {
    const { store, ctl } = controlledStore();
    await savedAttempt(store);
    ctl.readFail = "chat.json";
    await expect(loadAttemptAt(store, DIR, "a1")).rejects.toThrow("讀不到這一刷的內容");
  });
});
