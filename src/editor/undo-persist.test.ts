// @vitest-environment jsdom
/**
 * 白板的復原紀錄跟著存檔（2026-11-21 桌面版實測：關掉程式再打開，人類與 AI 的修改都不能復原）。
 * 復原紀錄存在每一刷的 undo.json，重新打開時和 note.md 對得上就接著用；最多 500 步。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Transaction } from "@codemirror/state";
import { BoardController, hashText, UNDO_DEPTH, undoFits } from "./board";
import { emptyAttempt, loadAttemptAt, saveAttemptAt } from "../session/attempts";
import { MemoryStore } from "../storage/memory";
import type { UndoSnapshot } from "../session/types";
import { leftUnsavedEntries } from "../session/unsaved";

function makeBoard(initialText: string, initialUndo?: UndoSnapshot | null): BoardController {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  return new BoardController({ parent, initialText, checkpoints: [], initialUndo, handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => undefined });
}

/** 學生打字（一般的輸入，不是工具視窗、AI） */
function type(b: BoardController, text: string): void {
  const end = b.view.state.doc.length;
  b.view.dispatch({ changes: { from: end, insert: text }, annotations: [Transaction.userEvent.of("input.type"), Transaction.time.of(Date.now() + Math.random() * 1e6)] });
}

describe("重新打開後還能復原、重做", () => {
  it("學生打的字、AI 的修改，存下復原紀錄後在新的白板上都能復原與重做", () => {
    const a = makeBoard("");
    type(a, "學生寫的");
    a.replaceAll("學生寫的\nAI 補充", "agent", "AI");
    const snap = a.undoSnapshot();
    const text = a.getText();
    a.destroy();
    // 「關掉再打開」：新的白板、同一份內容、存下的復原紀錄
    const b = makeBoard(text, JSON.parse(JSON.stringify(snap)) as UndoSnapshot);
    b.undo();
    expect(b.getText()).toBe("學生寫的");
    b.undo();
    expect(b.getText()).toBe("");
    b.redo();
    b.redo();
    expect(b.getText()).toBe("學生寫的\nAI 補充");
    b.destroy();
  });

  it("沒有存下的復原紀錄：和以前一樣從空的開始", () => {
    const b = makeBoard("內容");
    b.undo();
    expect(b.getText()).toBe("內容");
    b.destroy();
  });

  it("note.md 被別的程式改過（內容對不上）：不套用存下的紀錄，從空的開始", () => {
    const a = makeBoard("");
    type(a, "原本");
    const snap = a.undoSnapshot();
    a.destroy();
    const b = makeBoard("原本（在別處改過）", snap);
    b.undo();
    expect(b.getText()).toBe("原本（在別處改過）");
    b.destroy();
  });

  it("紀錄讀不懂（格式壞掉但雜湊對得上）：不會打不開，從空的開始", () => {
    const text = "內容";
    const broken: UndoSnapshot = { version: 1, docLength: text.length, docHash: hashText(text), history: { done: "壞掉", undone: 3 } };
    const b = makeBoard(text, broken);
    expect(b.getText()).toBe(text);
    b.undo();
    expect(b.getText()).toBe(text);
    b.destroy();
  });

  it("undoFits：版本、長度、雜湊都要對", () => {
    const text = "abc";
    const ok: UndoSnapshot = { version: 1, docLength: 3, docHash: hashText(text), history: {} };
    expect(undoFits(ok, text)).toBe(true);
    expect(undoFits({ ...ok, docLength: 4 }, text)).toBe(false);
    expect(undoFits({ ...ok, docHash: "00000000" }, text)).toBe(false);
    expect(undoFits({ ...ok, version: 2 as 1 }, text)).toBe(false);
    expect(undoFits(null, text)).toBe(false);
  });
});

describe("至少 500 步", () => {
  it("改了 600 次：存下再打開後，可以連續復原 500～520 步（CodeMirror 到 520 步才一次丟掉最舊的 20 步；審查第 1 輪）", () => {
    expect(UNDO_DEPTH).toBe(500);
    const a = makeBoard("");
    for (let i = 1; i <= 600; i++) a.replaceAll(`第 ${i} 次`, "agent", "AI");
    const b = makeBoard(a.getText(), a.undoSnapshot());
    a.destroy();
    let steps = 0;
    for (let i = 0; i < 600; i++) {
      const before = b.getText();
      b.undo();
      if (b.getText() === before) break;
      steps++;
    }
    expect(steps).toBeGreaterThanOrEqual(500);
    expect(steps).toBeLessThanOrEqual(520);
    b.destroy();
  });
});

describe("走不通的復原紀錄（審查第 1 輪）", () => {
  /** 一份正常的紀錄（兩步），回傳白板內容與可以改壞的紀錄 */
  const sample = () => {
    const a = makeBoard("");
    type(a, "第一段");
    a.replaceAll("第一段\n第二段", "agent", "AI");
    const out = { text: a.getText(), snap: JSON.parse(JSON.stringify(a.undoSnapshot())) as UndoSnapshot & { history: { done: Array<Record<string, unknown>> } } };
    a.destroy();
    return out;
  };
  /** 把 JSON 裡的數字都換掉（長度、位置） */
  const bump = (v: unknown): unknown => (typeof v === "number" ? v + 999 : Array.isArray(v) ? v.map(bump) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, bump(x)])) : v);

  it("格式合法、雜湊也對，但某一步的長度和白板對不上：打開時就不套用，按 ↶ 不會報錯", () => {
    const { text, snap } = sample();
    const last = snap.history.done[snap.history.done.length - 1];
    last.changes = bump(last.changes);
    const b = makeBoard(text, snap);
    expect(() => b.undo()).not.toThrow();
    expect(b.getText()).toBe(text);
    b.destroy();
  });

  it("選取範圍超出白板：一樣不套用", () => {
    const { text, snap } = sample();
    for (const ev of snap.history.done) if (ev.selectionsAfter) ev.selectionsAfter = bump(ev.selectionsAfter);
    const b = makeBoard(text, snap);
    expect(() => {
      b.undo();
      b.redo();
    }).not.toThrow();
    b.destroy();
  });

  it("先復原、再重做時才用到的選取超出白板（格式合法）：一樣不套用，↶ 之後按 ↷ 不會報錯（審查第 2 輪）", () => {
    const { text, snap } = sample();
    // 只改游標位置（不改「第幾個選取」），JSON 格式照樣合法；復原時帶給新的重做步驟，重做時才用到
    for (const ev of snap.history.done) {
      const sels = ev.selectionsAfter as Array<{ ranges: Array<{ anchor: number; head: number }>; main: number }> | undefined;
      for (const sel of sels ?? []) for (const r of sel.ranges) Object.assign(r, { anchor: r.anchor + 999, head: r.head + 999 });
    }
    const b = makeBoard(text, snap);
    expect(() => {
      b.undo();
      b.redo();
    }).not.toThrow();
    expect(b.getText()).toBe(text);
    b.destroy();
  });

  it("試走用只有歷史模組的精簡狀態（不跑 Markdown 解析等），走兩輪「全部重做 → 全部復原」（審查第 2 輪）", () => {
    const src = readFileSync("src/editor/board.ts", "utf8");
    const fn = src.slice(src.indexOf("function historyReplays("), src.indexOf("/** 白板內容的雜湊"));
    expect(fn).toContain("{ extensions: [historyExtension()] }");
    expect(fn).toMatch(/for \(let round = 0; round < 2; round\+\+\) \{\n\s+for \(let i = 0; i < limit && run\(redo\); i\+\+\);\n\s+for \(let i = 0; i < limit && run\(undo\); i\+\+\);/);
    // 試走通過才建立正式的白板
    expect(src).toContain("if (undoFits(undo, doc) && historyReplays(doc, undo.history)) {");
  });

  it("可以重做的那幾步壞掉（離開前按過復原）：一樣不套用，按 ↷ 不會報錯", () => {
    const a = makeBoard("");
    type(a, "第一段");
    a.replaceAll("第一段\n第二段", "agent", "AI");
    a.undo();
    const text = a.getText();
    const snap = JSON.parse(JSON.stringify(a.undoSnapshot())) as UndoSnapshot & { history: { undone: Array<Record<string, unknown>> } };
    a.destroy();
    snap.history.undone[0].changes = bump(snap.history.undone[0].changes);
    const b = makeBoard(text, snap);
    expect(() => b.redo()).not.toThrow();
    expect(b.getText()).toBe(text);
    b.destroy();
  });

  it("正常的紀錄（含已經復原過、可以重做的）：試走一遍之後照樣能用", () => {
    const a = makeBoard("");
    type(a, "第一段");
    a.replaceAll("第一段\n第二段", "agent", "AI");
    a.undo(); // 離開前按過復原：重新打開後要能接著重做
    const b = makeBoard(a.getText(), a.undoSnapshot());
    a.destroy();
    expect(b.getText()).toBe("第一段");
    b.redo();
    expect(b.getText()).toBe("第一段\n第二段");
    b.undo();
    b.undo();
    expect(b.getText()).toBe("");
    b.destroy();
  });
});

describe("undo.json 的存檔與讀檔", () => {
  const dir = "projects/p/sessions/notes/a1";

  it("存檔時寫 undo.json，打開時讀回來", async () => {
    const store = new MemoryStore();
    const undo: UndoSnapshot = { version: 1, docLength: 2, docHash: hashText("內容"), history: { done: [], undone: [] } };
    await saveAttemptAt(store, dir, { ...emptyAttempt("a1"), markdown: "內容", undo }, new Set());
    expect(await store.exists(`${dir}/undo.json`)).toBe(true);
    const a = await loadAttemptAt(store, dir, "a1");
    // 記下這次存檔的版本號（和 meta.json 一樣）
    expect(a.undo).toEqual({ ...undo, rev: 1 });
    expect(a.loadNotices).toBeUndefined();
  });

  it("白板文字相同、但這次 undo.json 沒寫成功：留下的舊紀錄（版本號比較舊）不套用，照交易紀錄裡新的那一份（審查第 2 輪、第 61 輪）", async () => {
    const store = new MemoryStore();
    const base = store.writeBytes.bind(store);
    let failUndo = false;
    store.writeBytes = async (path: string, data: Uint8Array) => {
      if (failUndo && path.endsWith("/undo.json")) throw new Error("磁碟滿了");
      return base(path, data);
    };
    const snap = (tag: string): UndoSnapshot => ({ version: 1, docLength: 2, docHash: hashText("內容"), history: { tag } });
    // 第一次：可以重做「舊草稿」的紀錄
    await saveAttemptAt(store, dir, { ...emptyAttempt("a1"), markdown: "內容", undo: snap("舊草稿") }, new Set());
    expect((await loadAttemptAt(store, dir, "a1")).undo?.history).toEqual({ tag: "舊草稿" });
    // 第二次：白板文字一樣，紀錄換成「新修正」，但 undo.json 沒寫成功
    failUndo = true;
    await saveAttemptAt(store, dir, { ...emptyAttempt("a1"), rev: 1, markdown: "內容", undo: snap("新修正") }, new Set());
    const a = await loadAttemptAt(store, dir, "a1");
    expect(a.rev).toBe(2);
    // 磁碟上的 undo.json 還是「舊草稿」（版本號 1）：不套用；交易紀錄留著，裡面是這次的「新修正」
    expect(await store.exists(`${dir}/saving.json`)).toBe(true);
    expect(a.undo?.history).toEqual({ tag: "新修正" });
    // 之後寫成功：版本號對得上，照常套用
    failUndo = false;
    await saveAttemptAt(store, dir, { ...a, undo: snap("再一次") }, new Set());
    expect((await loadAttemptAt(store, dir, "a1")).undo?.history).toEqual({ tag: "再一次" });
  });

  it("版本檔壞掉（版本不明）、或舊版沒有版本號的 undo.json：不套用", async () => {
    const store = new MemoryStore();
    const undo: UndoSnapshot = { version: 1, docLength: 2, docHash: hashText("內容"), history: {} };
    await saveAttemptAt(store, dir, { ...emptyAttempt("a1"), markdown: "內容", undo }, new Set());
    await store.writeBytes(`${dir}/undo.json`, new TextEncoder().encode(JSON.stringify(undo)));
    expect((await loadAttemptAt(store, dir, "a1")).undo).toBeUndefined();
    // 版本檔壞掉時版本號當作 0：就算 undo.json 寫的也是 0，版本不明就不套用
    await store.writeBytes(`${dir}/undo.json`, new TextEncoder().encode(JSON.stringify({ ...undo, rev: 0 })));
    await store.writeBytes(`${dir}/meta.json`, new TextEncoder().encode("{壞掉"));
    expect((await loadAttemptAt(store, dir, "a1")).undo).toBeUndefined();
  });

  it("只有 undo.json 寫不進去：這次存檔照樣成功（交易紀錄寫好了：打開、匯出照它，不留待存稿；審查第 1 輪、第 61 輪）", async () => {
    const store = new MemoryStore();
    const base = store.writeBytes.bind(store);
    store.writeBytes = async (path: string, data: Uint8Array) => {
      if (path.endsWith("/undo.json")) throw new Error("磁碟滿了");
      return base(path, data);
    };
    const undo: UndoSnapshot = { version: 1, docLength: 2, docHash: hashText("內容"), history: { done: [], undone: [] } };
    const rev = await saveAttemptAt(store, dir, { ...emptyAttempt("a1"), markdown: "內容", undo }, new Set(), { rev: { current: 0 }, closed: () => true });
    expect(rev).toBe(1);
    // 寫到復原紀錄就停：交易紀錄留著，打開（匯出也是同一個讀法）照它，白板和復原紀錄都在
    expect(await store.exists(`${dir}/undo.json`)).toBe(false);
    expect(await store.exists(`${dir}/saving.json`)).toBe(true);
    const a = await loadAttemptAt(store, dir, "a1");
    expect(a.rev).toBe(1);
    expect(a.markdown).toBe("內容");
    expect(a.undo?.history).toEqual({ done: [], undone: [] });
    expect(leftUnsavedEntries().map(([d]) => d)).not.toContain(dir);
  });

  it("undo.json 壞掉、格式不對：當作沒有（不備份、不提醒、照樣打開）", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, dir, { ...emptyAttempt("a1"), markdown: "內容" }, new Set());
    await store.writeBytes(`${dir}/undo.json`, new TextEncoder().encode("{壞掉"));
    let a = await loadAttemptAt(store, dir, "a1");
    expect(a.markdown).toBe("內容");
    expect(a.undo).toBeUndefined();
    expect(a.loadNotices).toBeUndefined();
    expect((await store.list(dir)).some((e) => e.name.includes("corrupt"))).toBe(false);
    await store.writeBytes(`${dir}/undo.json`, new TextEncoder().encode(JSON.stringify({ version: 9 })));
    a = await loadAttemptAt(store, dir, "a1");
    expect(a.undo).toBeUndefined();
  });

  it("家教與學習總導師的白板：存檔時帶上復原紀錄，打開時交給白板", () => {
    for (const f of ["src/app/SessionView.tsx", "src/mentor/MentorView.tsx"]) {
      const s = readFileSync(f, "utf8");
      expect(s, f).toContain("undo: boardRef.current?.undoSnapshot() ?? a.undo");
      expect(s, f).toContain("initialUndo={initial.undo}");
    }
    expect(readFileSync("src/components/Whiteboard.tsx", "utf8")).toContain("initialUndo: p.initialUndo,");
  });
});
