// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 52 輪審查（docs/review/mixed-shapes.md §61）。
 * 1. [P2] 等關窗時切換白板，漏掉存檔失敗：第二刷寫入時切到第三刷，再讓第二刷寫入失敗，App 沒問就關，第二刷的新字沒存
 *    → 每一輪最後也看有沒有新的沒存成功的內容，有就再一輪（重存，存不成功就問）
 * 2. [P2] 存檔中斷後新舊資料混在一起：note.md 寫入失敗時重開是舊的白板配新的對話，已經存好的 1 步復原變成 0 步；
 *    meta.json 寫入失敗時白板是新的，復原紀錄也不見 → 先寫整份的交易紀錄，重開時全部或全不
 */
import { undoDepth } from "@codemirror/commands";
import { Transaction } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import { guardClose } from "../app/closeGuard";
import { BoardController } from "../editor/board";
import { emptyAttempt, loadAttemptAt, resaveLeftUnsaved, saveAttemptAt } from "../session/attempts";
import type { Attempt, ChatMessage } from "../session/types";
import { forgetUnsavedUnder, leftUnsavedEntries } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { waitForAllSaves } from "../storage/saveQueue";

const DIR = "projects/p/sessions/notes/a1";
const DIR2 = "projects/p/sessions/notes/a2";
const DIR3 = "projects/p/sessions/notes/a3";
let boards: BoardController[] = [];
let clock = Date.now() + 100_000;
afterEach(() => {
  boards.forEach((b) => b.destroy());
  boards = [];
  forgetUnsavedUnder("projects");
  document.body.innerHTML = "";
});

/** 寫入某個檔案（路徑結尾）時停住直到放行；放行後（或沒停住時）照 fail 失敗 */
function controlledStore() {
  const store = new MemoryStore();
  const base = store.writeBytes.bind(store);
  const holds = new Map<string, (() => void) | null>();
  const ctl = {
    fail: null as string | null,
    /** 只失敗一次 */
    once: false,
    hold: (suffix: string) => void holds.set(suffix, null),
    release: (suffix: string) => {
      const r = holds.get(suffix);
      holds.delete(suffix);
      r?.();
    },
    waiting: (suffix: string) => !!holds.get(suffix),
  };
  store.writeBytes = async (path: string, data: Uint8Array) => {
    for (const [suffix, r] of holds)
      if (r === null && path.endsWith(suffix)) await new Promise<void>((res) => holds.set(suffix, res));
    if (ctl.fail && path.endsWith(ctl.fail)) {
      const f = ctl.fail;
      if (ctl.once) ctl.fail = null;
      throw new Error(`${f} 寫入失敗`);
    }
    return base(path, data);
  };
  return { store, ctl };
}

/**
 * 照家教的做法打開一刷：白板通知就標成要存；存檔失敗時保留「還沒存」；
 * leave()：離開這一刷（畫面卸載時存最後一次，存不成功時內容留在記憶體）
 */
function openAttempt(store: MemoryStore, dir: string, attempt: Attempt) {
  let a = attempt;
  let dirty = false;
  let closed = false;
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
    last = saveAttemptAt(store, dir, { ...a, markdown: b.getText(), checkpoints: [...b.checkpoints], undo: b.undoSnapshot() }, new Set(), { rev, closed: () => closed }).then(() => undefined);
    last.catch(() => void (dirty = true));
    return last;
  };
  /** 打字（各自一步：和上一筆隔 5 秒） */
  const type = (text: string) =>
    b.view.dispatch({ changes: { from: b.view.state.doc.length, insert: text }, userEvent: "input.type", annotations: Transaction.time.of((clock += 5000)) });
  const leave = () => {
    closed = true;
    void flush().catch(() => undefined);
  };
  const setChat = (chat: ChatMessage[]) => {
    a = { ...a, chat };
    dirty = true;
  };
  return { b, flush, type, leave, setChat, pending: () => dirty && !closed };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const msg = (text: string): ChatMessage => ({ id: text, role: "user", text, time: "2026-11-22T00:00:00Z" });

describe("等關窗時切到別的白板，離開的那一刷最後一筆存檔失敗：照樣重存，存不成功就問", () => {
  async function scenario(stillFailing: boolean) {
    const { store, ctl } = controlledStore();
    // 上一刷離開時存檔失敗（關窗時要重存，讓它停住）
    ctl.fail = `${DIR}/saving.json`;
    await expect(saveAttemptAt(store, DIR, { ...emptyAttempt("a1"), markdown: "上一刷\n" }, new Set(), { rev: { current: 0 }, closed: () => true })).rejects.toThrow();
    ctl.fail = null;
    let current = openAttempt(store, DIR2, { ...emptyAttempt("a2"), markdown: "第二刷\n" });
    const asked: string[] = [];
    let handler!: (e: { preventDefault(): void }) => Promise<void>;
    await guardClose(
      { onCloseRequested: async (h) => ((handler = h), () => undefined) },
      {
        flush: () => current.flush(),
        waitAll: waitForAllSaves,
        pending: () => current.pending(),
        saveLeft: () => resaveLeftUnsaved(store),
        leftover: () => leftUnsavedEntries().length > 0,
        confirmClose: async (m) => (asked.push(m), false),
      },
    );
    ctl.hold(`${DIR}/note.md`);
    let closed = false;
    let prevented = false;
    const closing = handler({ preventDefault: () => void (prevented = true) }).then(() => void (closed = !prevented));
    await tick();
    expect(ctl.waiting(`${DIR}/note.md`)).toBe(true);
    // 第二刷加一行，切到第三刷（第二刷離開時存最後一次，寫入停住）
    current.type("第二刷的新字\n");
    ctl.hold(`${DIR2}/saving.json`);
    const second = current;
    current = openAttempt(store, DIR3, { ...emptyAttempt("a3"), markdown: "第三刷\n" });
    second.leave();
    await tick();
    expect(ctl.waiting(`${DIR2}/saving.json`)).toBe(true);
    ctl.release(`${DIR}/note.md`);
    await tick();
    // 第二刷的寫入失敗（一下子就恢復：只失敗這一次）
    ctl.fail = `${DIR2}/saving.json`;
    ctl.once = !stillFailing;
    ctl.release(`${DIR2}/saving.json`);
    await tick();
    await closing;
    ctl.fail = null;
    return { store, closed, asked };
  }

  it("檢查者的例子：一直寫不進去時，問使用者（不會沒問就關）", async () => {
    const { closed, asked } = await scenario(true);
    expect(closed).toBe(false);
    expect(asked).toEqual(["還有 1 份離開的白板沒存成功：projects/p/sessions/notes/a2/saving.json 寫入失敗"]);
  });

  it("一下子就恢復：重存成功就關，第二刷的新字在磁碟上", async () => {
    const { store, closed, asked } = await scenario(false);
    expect(closed).toBe(true);
    expect(asked).toEqual([]);
    expect((await loadAttemptAt(store, DIR2, "a2")).markdown).toBe("第二刷\n第二刷的新字\n");
  });
});

describe("存檔中斷：先寫交易紀錄，重開時全部或全不", () => {
  /** 存好一份（1 步復原、一則對話）；再改一次（2 步、兩則對話），這一次照 fail 寫入失敗 */
  async function twoSaves(fail: string | null) {
    const { store, ctl } = controlledStore();
    const o = openAttempt(store, DIR, { ...emptyAttempt("a1"), markdown: "題目\n" });
    o.type("第一步\n");
    o.setChat([msg("第一則")]);
    await o.flush();
    o.type("第二步\n");
    o.setChat([msg("第一則"), msg("第二則")]);
    ctl.fail = fail;
    const saving = o.flush();
    // 交易紀錄寫好就算存好了：之後的檔案寫不進去不算存檔失敗（第 55 輪）
    if (fail === "saving.json") await expect(saving).rejects.toThrow();
    else await saving;
    ctl.fail = null;
    const loaded = await loadAttemptAt(store, DIR, "a1");
    const r = openAttempt(store, DIR, loaded);
    return { store, loaded, r, steps: undoDepth(r.b.view.state) };
  }

  it.each(["history.json", "chat.json", "note.md", "meta.json"])("檢查者的例子（%s 寫入失敗）：白板、對話、復原紀錄都是這一次的（不混用）", async (fail) => {
    const { loaded, r, steps } = await twoSaves(fail);
    expect(loaded.markdown).toBe("題目\n第一步\n第二步\n");
    expect(loaded.chat.map((m) => m.text)).toEqual(["第一則", "第二則"]);
    expect(steps).toBe(2);
    r.b.undo();
    expect(r.b.getText()).toBe("題目\n第一步\n");
    expect(loaded.loadNotices).toBeUndefined();
  });

  it("交易紀錄本身沒寫成功：什麼都沒動，重開是上一次存好的（白板、對話、1 步復原）", async () => {
    const { loaded, steps } = await twoSaves("saving.json");
    expect(loaded.markdown).toBe("題目\n第一步\n");
    expect(loaded.chat.map((m) => m.text)).toEqual(["第一則"]);
    expect(steps).toBe(1);
  });

  it("完整存好時交易紀錄刪掉；之後的交易紀錄沒寫完（不是合法的 JSON）、或版本號不是下一號時不用", async () => {
    const { store } = await twoSaves(null);
    expect(await store.exists(`${DIR}/saving.json`)).toBe(false);
    const good = await loadAttemptAt(store, DIR, "a1");
    // 寫了一半的交易紀錄
    await store.writeBytes(`${DIR}/saving.json`, new TextEncoder().encode('{"rev": 3, "attempt": {"markdown": "寫了一'));
    expect((await loadAttemptAt(store, DIR, "a1")).markdown).toBe(good.markdown);
    // 舊的（版本號不是下一號）
    await store.writeBytes(`${DIR}/saving.json`, new TextEncoder().encode(JSON.stringify({ rev: good.rev, attempt: { markdown: "舊的", checkpoints: [], chat: [] } })));
    expect((await loadAttemptAt(store, DIR, "a1")).markdown).toBe(good.markdown);
    // 下一號、完整的：照它
    await store.writeBytes(`${DIR}/saving.json`, new TextEncoder().encode(JSON.stringify({ rev: good.rev + 1, attempt: { markdown: "交易紀錄的", checkpoints: [], chat: [] } })));
    expect((await loadAttemptAt(store, DIR, "a1")).markdown).toBe("交易紀錄的");
  });

  it("寫了一半壞掉的對話檔：照交易紀錄恢復，不提醒「內容壞掉」", async () => {
    const { store } = await twoSaves("note.md");
    await store.writeBytes(`${DIR}/chat.json`, new TextEncoder().encode('[{"id": "寫了一'));
    const loaded = await loadAttemptAt(store, DIR, "a1");
    expect(loaded.chat.map((m) => m.text)).toEqual(["第一則", "第二則"]);
    expect(loaded.loadNotices).toBeUndefined();
  });
});
