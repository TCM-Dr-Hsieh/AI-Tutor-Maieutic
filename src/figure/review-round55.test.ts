// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 55 輪審查（docs/review/mixed-shapes.md §64）。
 * 1. [P2] 講義載入比較慢時關窗漏存：畫面讀到版本 2、還在等講義時，背景把同一份草稿重存成版本 3；畫面打開後加一行，
 *    存檔被當成版本衝突，App 沒提示就關，磁碟上沒有新的行 → 讀磁碟和接手待存稿在同一步（openAttemptAt），
 *    背景的重存排到時再確認一次
 * 2. [P3] 交易紀錄已經存好，App 還是擋下匯出、關窗時警告會遺失 → 交易紀錄寫好之後的檔案寫不進去不算存檔失敗
 */
import { readFileSync } from "node:fs";
import { undoDepth } from "@codemirror/commands";
import { Transaction } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import { BoardController } from "../editor/board";
import { emptyAttempt, loadAttemptAt, openAttemptAt, resaveLeftUnsaved, saveAttemptAt, saveLeftUnsaved } from "../session/attempts";
import type { Attempt } from "../session/types";
import { forgetUnsavedUnder, leftUnsavedEntries } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";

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

/** 讀、寫某個檔案（路徑結尾）時停住直到放行；照 fail 寫入失敗 */
function controlledStore() {
  const store = new MemoryStore();
  const write = store.writeBytes.bind(store);
  const read = store.readBytes.bind(store);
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
  const gate = async (key: string) => {
    for (const [k, r] of holds) if (r === null && key.endsWith(k)) await new Promise<void>((res) => holds.set(k, res));
  };
  store.writeBytes = async (path: string, data: Uint8Array) => {
    await gate(`write:${path}`);
    if (ctl.fail && path.endsWith(ctl.fail)) throw new Error(`${ctl.fail} 寫入失敗`);
    return write(path, data);
  };
  store.readBytes = async (path: string) => {
    await gate(`read:${path}`);
    return read(path);
  };
  return { store, ctl };
}

/** 一個白板：打兩行（兩步復原） */
function board(text: string, a?: Attempt) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const b = new BoardController({ parent, initialText: a?.markdown ?? text, checkpoints: a?.checkpoints ?? [], initialUndo: a?.undo, handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => undefined });
  boards.push(b);
  const type = (s: string) => b.view.dispatch({ changes: { from: b.view.state.doc.length, insert: s }, userEvent: "input.type", annotations: Transaction.time.of((clock += 5000)) });
  const snapshot = (base: Attempt): Attempt => {
    b.flushTyping();
    return { ...base, markdown: b.getText(), checkpoints: [...b.checkpoints], undo: b.undoSnapshot() };
  };
  return { b, type, snapshot, steps: () => undoDepth(b.view.state) };
}

/** 第二刷先存好一次（版本 1）；再打一行（1 步復原），離開時存檔失敗（交易紀錄沒寫成），草稿留在記憶體 */
async function leftDraft(store: MemoryStore, ctl: ReturnType<typeof controlledStore>["ctl"]) {
  const o = board("第二刷\n");
  const rev = { current: 0 };
  await saveAttemptAt(store, DIR2, o.snapshot(emptyAttempt("a2")), new Set(), { rev, closed: () => false });
  o.type("B\n");
  ctl.fail = `${DIR2}/saving.json`;
  await expect(saveAttemptAt(store, DIR2, o.snapshot(emptyAttempt("a2")), new Set(), { rev, closed: () => true })).rejects.toThrow();
  ctl.fail = null;
  expect(leftUnsavedEntries().map(([d]) => d)).toContain(DIR2);
}

describe("讀磁碟和接手待存稿在同一步：背景的重存插不進來", () => {
  it("檢查者的例子：打開第二刷（讀到之後還在等講義）時背景重存，不會重存畫面接手的那一份；畫面加一行再存，沒有版本衝突", async () => {
    const { store, ctl } = controlledStore();
    await leftDraft(store, ctl);
    // 畫面打開第二刷：讀磁碟、接手（同一步）；講義還沒好，畫面還沒打開
    const opened = await openAttemptAt(store, DIR2, "a2");
    expect(opened.restored?.markdown).toBe("第二刷\nB\n");
    // 背景重存（關窗、匯出前）：畫面接手了，不存
    expect(await resaveLeftUnsaved(store)).toEqual([]);
    expect((await loadAttemptAt(store, DIR2, "a2")).markdown).toBe("第二刷\n");
    // 講義好了，畫面打開，加一行再存
    const v = board("", opened.restored!);
    expect(v.steps()).toBe(1);
    v.type("打開後加的\n");
    const rev = { current: opened.disk.rev };
    await saveAttemptAt(store, DIR2, v.snapshot(opened.restored!), new Set(), { rev, closed: () => false });
    const disk = await loadAttemptAt(store, DIR2, "a2");
    expect(disk.markdown).toBe("第二刷\nB\n打開後加的\n");
    expect(board("", disk).steps()).toBe(2);
  });

  it("背景的重存先確認過、排在畫面打開之後：排到時畫面已經接手，不存", async () => {
    const { store, ctl } = controlledStore();
    await leftDraft(store, ctl);
    // 畫面打開（讀磁碟停住），背景的重存排在它後面
    ctl.hold(`read:${DIR2}/meta.json`);
    const opening = openAttemptAt(store, DIR2, "a2");
    await tick();
    expect(ctl.waiting(`read:${DIR2}/meta.json`)).toBe(true);
    const resaving = resaveLeftUnsaved(store);
    await tick();
    ctl.release(`read:${DIR2}/meta.json`);
    const opened = await opening;
    expect(await resaving).toEqual([]);
    expect(opened.restored?.markdown).toBe("第二刷\nB\n");
    expect((await loadAttemptAt(store, DIR2, "a2")).markdown).toBe("第二刷\n");
  });

  it("背景輪到第二刷時畫面還沒接手（打開排在前面一個工作後面），排到時已經接手：不存", async () => {
    const { store, ctl } = controlledStore();
    // 第一刷也有草稿：背景先重存它（停住）
    const first = board("第一刷\n");
    first.type("A\n");
    ctl.fail = `${DIR}/saving.json`;
    await expect(saveAttemptAt(store, DIR, first.snapshot(emptyAttempt("a1")), new Set(), { rev: { current: 0 }, closed: () => true })).rejects.toThrow();
    ctl.fail = null;
    await leftDraft(store, ctl);
    ctl.hold(`write:${DIR}/saving.json`);
    const resaving = resaveLeftUnsaved(store);
    await tick();
    expect(ctl.waiting(`write:${DIR}/saving.json`)).toBe(true);
    // 第二刷的佇列前面有一個讀取停著，畫面打開排在它後面
    ctl.hold(`read:${DIR2}/meta.json`);
    const other = loadAttemptAt(store, DIR2, "a2");
    await tick();
    const opening = openAttemptAt(store, DIR2, "a2");
    // 放行第一刷：背景輪到第二刷（畫面還沒接手），排在畫面打開後面
    ctl.release(`write:${DIR}/saving.json`);
    await tick();
    ctl.release(`read:${DIR2}/meta.json`);
    await other;
    const opened = await opening;
    expect(await resaving).toEqual([]);
    expect(opened.restored?.markdown).toBe("第二刷\nB\n");
    expect((await loadAttemptAt(store, DIR2, "a2")).markdown).toBe("第二刷\n");
  });

  it("背景先重存好了才打開：讀到的是重存的版本，沒有待存稿可以接手，畫面照磁碟上的版本號存", async () => {
    const { store, ctl } = controlledStore();
    await leftDraft(store, ctl);
    expect(await resaveLeftUnsaved(store)).toEqual([]);
    const opened = await openAttemptAt(store, DIR2, "a2");
    expect(opened.restored).toBeNull();
    expect([opened.disk.markdown, opened.disk.rev]).toEqual(["第二刷\nB\n", 2]);
    const v = board("", opened.disk);
    v.type("打開後加的\n");
    await saveAttemptAt(store, DIR2, v.snapshot(opened.disk), new Set(), { rev: { current: opened.disk.rev }, closed: () => false });
    expect((await loadAttemptAt(store, DIR2, "a2")).markdown).toBe("第二刷\nB\n打開後加的\n");
  });

  it("接手之後畫面沒有打開（已經離開）：還給背景，關窗、匯出前照常重存", async () => {
    const { store, ctl } = controlledStore();
    await leftDraft(store, ctl);
    const opened = await openAttemptAt(store, DIR2, "a2");
    expect(leftUnsavedEntries()).toEqual([]);
    opened.release();
    expect(leftUnsavedEntries().map(([d]) => d)).toEqual([DIR2]);
    expect(await resaveLeftUnsaved(store)).toEqual([]);
    expect((await loadAttemptAt(store, DIR2, "a2")).markdown).toBe("第二刷\nB\n");
  });

  it("家教、總導師打開時都用 openAttempt／openConversation，沒打開就還回去", () => {
    for (const [f, call] of [
      ["src/app/SessionView.tsx", "openAttempt(store, projectId, session, attempt.id)"],
      ["src/mentor/MentorView.tsx", "openConversation(store, conversation.id)"],
    ]) {
      const s = readFileSync(f, "utf8");
      expect(s, f).toContain(call);
      expect(s, f).toContain("release();");
      expect(s, f).not.toContain("peekUnsaved(");
    }
  });
});

describe("交易紀錄寫好之後的檔案寫不進去：不算存檔失敗", () => {
  it.each(["history.json", "chat.json", "note.md", "meta.json"])("檢查者的例子（%s 寫入失敗）：存檔照常完成，沒有待存稿，匯出照常；重開是這一次的", async (fail) => {
    const { store, ctl } = controlledStore();
    const o = board("題目\n");
    o.type("第一步\n");
    ctl.fail = fail;
    const rev = { current: 0 };
    expect(await saveAttemptAt(store, DIR, o.snapshot(emptyAttempt("a1")), new Set(), { rev, closed: () => true })).toBe(1);
    ctl.fail = null;
    expect(rev.current).toBe(1);
    expect(leftUnsavedEntries()).toEqual([]);
    await expect(saveLeftUnsaved(store)).resolves.toBeUndefined();
    expect((await loadAttemptAt(store, DIR, "a1")).markdown).toBe("題目\n第一步\n");
  });

  it("交易紀錄本身寫不進去：照舊是存檔失敗（留下待存稿，匯出前重存不成功就不匯出）", async () => {
    const { store, ctl } = controlledStore();
    const o = board("題目\n");
    o.type("第一步\n");
    ctl.fail = "saving.json";
    await expect(saveAttemptAt(store, DIR, o.snapshot(emptyAttempt("a1")), new Set(), { rev: { current: 0 }, closed: () => true })).rejects.toThrow("saving.json 寫入失敗");
    expect(leftUnsavedEntries().map(([d]) => d)).toEqual([DIR]);
    await expect(saveLeftUnsaved(store)).rejects.toThrow(/先不匯出/);
    ctl.fail = null;
  });
});
