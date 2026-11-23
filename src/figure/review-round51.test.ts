// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 51 輪審查（docs/review/mixed-shapes.md §60）。
 * 1. [P2] 目前白板的自動存檔已經開始時，關窗還是可能提早：上一刷的重存停住時在第二刷加一行，第二刷開始自動存檔後才放行，
 *    App 沒等第二刷寫完就關 → 重存之後再等一次排隊中的存檔寫完，才看畫面有沒有還沒存的
 * 2. [P2] 學生用一樣的圖覆蓋 AI 的圖、加一行說明，白板寫進去、版本紀錄沒寫成功後重開，學生的圖被標成 AI
 *    → 版本紀錄先寫、白板最後寫：存檔中斷時白板停在之前存好的那一份，照那個點的作者（不用猜）
 */
import { Transaction } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { guardClose, type CloseDeps } from "../app/closeGuard";
import { BoardController } from "../editor/board";
import type { Checkpoint } from "../lib/history";
import type { LineEditPlan } from "../lib/lineOps";
import { emptyAttempt, loadAttemptAt, resaveLeftUnsaved, saveAttemptAt } from "../session/attempts";
import type { Attempt } from "../session/types";
import { forgetUnsavedUnder, peekUnsaved, leftUnsavedEntries } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { waitForAllSaves } from "../storage/saveQueue";

const FIG = "![a](images/a.svg)";
const DIR1 = "projects/p/sessions/notes/a1";
const DIR2 = "projects/p/sessions/notes/a2";
let boards: BoardController[] = [];
afterEach(() => {
  boards.forEach((b) => b.destroy());
  boards = [];
  forgetUnsavedUnder("projects");
  document.body.innerHTML = "";
});
let clock = Date.now() + 100_000;

/** 寫入某個檔案（路徑結尾）時失敗，或停住直到放行（可以同時停住好幾個） */
function controlledStore() {
  const store = new MemoryStore();
  const base = store.writeBytes.bind(store);
  const order: string[] = [];
  const holds = new Map<string, (() => void) | null>();
  const ctl = {
    fail: null as string | null,
    order,
    hold: (suffix: string) => void holds.set(suffix, null),
    /** 放行；回傳那個寫入有沒有已經停在那裡 */
    release: (suffix: string) => {
      const r = holds.get(suffix);
      holds.delete(suffix);
      r?.();
      return !!r;
    },
    waiting: (suffix: string) => !!holds.get(suffix),
  };
  store.writeBytes = async (path: string, data: Uint8Array) => {
    if (ctl.fail && path.endsWith(ctl.fail)) throw new Error(`${ctl.fail} 寫入失敗`);
    for (const [suffix, r] of holds)
      if (r === null && path.endsWith(suffix)) await new Promise<void>((res) => holds.set(suffix, res));
    order.push(path);
    return base(path, data);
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
  const host = {
    getMarkdown: () => b.getText(),
    applyAgentEdit: (md: string, note: string, plan?: LineEditPlan) => b.replaceAll(md, "agent", note, { plan }),
    getLineSources: () => b.currentBlame().map((l) => l.source),
    saveFigure: () => undefined,
    getFigure: () => undefined,
    svgToPng: async () => null,
  } as unknown as WhiteboardHost;
  const snapshot = (): Attempt => ({ ...a, markdown: b.getText(), checkpoints: [...b.checkpoints], undo: b.undoSnapshot() });
  const flush = (): Promise<void> => {
    b.flushTyping();
    if (!dirty) return last;
    dirty = false;
    last = saveAttemptAt(store, dir, snapshot(), new Set()).then((rev) => void (a = { ...a, rev }));
    last.catch(() => void (dirty = true));
    return last;
  };
  const figSources = () => b.currentBlame().filter((l) => l.text === FIG).map((l) => l.source);
  const deleteFig = async (mode: "chat" | "reveal", nth: number) => {
    const idx = b
      .getText()
      .split("\n")
      .map((l, i) => (l === FIG ? i : -1))
      .filter((i) => i >= 0)[nth];
    return (await executeTool("edit_whiteboard", { operations: [{ op: "delete", line: idx + 1 }] }, host, { mode, boardEdits: 0 })).ok;
  };
  return { b, host, flush, snapshot, figSources, deleteFig, pending: () => dirty, rev: () => a.rev };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("重存上一刷的時候，目前這一刷的自動存檔開始了：等它寫完才關", () => {
  it("檢查者的例子：上一刷的重存停住、第二刷加一行並開始自動存檔，放行上一刷後 App 等第二刷寫完才關", async () => {
    const { store, ctl } = controlledStore();
    ctl.fail = `${DIR1}/saving.json`;
    await expect(saveAttemptAt(store, DIR1, { ...emptyAttempt("a1"), markdown: "上一刷的草稿\n" }, new Set(), { rev: { current: 0 }, closed: () => true })).rejects.toThrow();
    ctl.fail = null;
    const o = openAttempt(store, DIR2, { ...emptyAttempt("a2"), markdown: "第二刷\n" });
    let closed = false;
    let handler!: (e: { preventDefault(): void }) => Promise<void>;
    const deps: CloseDeps = { flush: o.flush, waitAll: waitForAllSaves, pending: o.pending, saveLeft: () => resaveLeftUnsaved(store), leftover: () => leftUnsavedEntries().length > 0, confirmClose: async () => false };
    await guardClose({ onCloseRequested: async (h) => ((handler = h), () => undefined) }, deps);
    ctl.hold(`${DIR1}/note.md`);
    ctl.hold(`${DIR2}/note.md`);
    let prevented = false;
    const closing = handler({ preventDefault: () => void (prevented = true) }).then(() => void (closed = !prevented));
    await tick();
    expect(ctl.waiting(`${DIR1}/note.md`)).toBe(true);
    // 第二刷加一行，0.5 秒後自動存檔開始（寫到 note.md 停住）
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: "重存的時候加的\n" }, userEvent: "input.type" });
    void o.flush();
    await tick();
    expect(ctl.waiting(`${DIR2}/note.md`)).toBe(true);
    // 放行上一刷：App 還要等第二刷
    ctl.release(`${DIR1}/note.md`);
    await tick();
    await tick();
    expect(closed).toBe(false);
    ctl.release(`${DIR2}/note.md`);
    await closing;
    expect(closed).toBe(true);
    expect((await loadAttemptAt(store, DIR1, "a1")).markdown).toBe("上一刷的草稿\n");
    expect((await loadAttemptAt(store, DIR2, "a2")).markdown).toBe("第二刷\n重存的時候加的\n");
  });
});

/** 兩張 AI 的圖，存好；學生用一樣的圖覆蓋第一張、加一行說明 */
async function overwrite() {
  const { store, ctl } = controlledStore();
  const o = openAttempt(store, DIR1, { ...emptyAttempt("a1"), markdown: "題目\n" });
  await executeTool("edit_whiteboard", { operations: [{ op: "insert", line: 2, content: `${FIG}\n${FIG}` }] }, o.host, { mode: "chat", boardEdits: 0 });
  await o.flush();
  const saved = o.b.getText();
  const line = o.b.view.state.doc.line(2);
  o.b.view.dispatch({ changes: { from: line.from, to: line.to, insert: `${FIG}\n學生的說明` }, userEvent: "input.paste", annotations: Transaction.time.of((clock += 5000)) });
  expect(o.figSources()).toEqual(["paste", "agent"]);
  return { store, ctl, o, saved };
}

describe("存檔中斷：版本紀錄先寫、白板最後寫，重開時照對得上的點的作者", () => {
  it("每次存檔都先寫版本紀錄、最後寫白板", async () => {
    const { store, ctl, o } = await overwrite();
    ctl.order.length = 0;
    await o.flush();
    const files = ctl.order.map((p) => p.split("/").pop());
    expect(files.indexOf("history.json")).toBeLessThan(files.indexOf("note.md"));
    expect(files.slice(-2)).toEqual(["note.md", "meta.json"]);
    void store;
  });

  it.each(["history.json", "chat.json", "undo.json", "note.md", "meta.json"])("檢查者的例子（%s 寫入失敗）：重開時照交易紀錄，白板、版本紀錄、對話、復原紀錄都是這一次的（全部或全不：第 52 輪）", async (fail) => {
    const { store, ctl, o } = await overwrite();
    ctl.fail = fail;
    // 交易紀錄寫好就算存好了：之後的檔案寫不進去不算存檔失敗（第 55 輪）
    await o.flush();
    ctl.fail = null;
    const r = openAttempt(store, DIR1, await loadAttemptAt(store, DIR1, "a1"));
    expect(r.b.getText()).toBe(o.b.getText());
    expect(r.figSources()).toEqual(["paste", "agent"]);
    expect(await r.deleteFig("reveal", 0)).toBe(false);
  });

  it("離開的畫面最後一筆存檔中斷：重新打開時恢復記憶體裡的內容，學生覆蓋的圖是貼上，「看完整詳解」不能刪", async () => {
    const { store, ctl, o } = await overwrite();
    ctl.fail = "saving.json";
    await expect(saveAttemptAt(store, DIR1, o.snapshot(), new Set(), { rev: { current: o.rev() }, closed: () => true })).rejects.toThrow();
    ctl.fail = null;
    // 和畫面打開時一樣：讀磁碟，再看記憶體裡有沒有沒存成功的內容
    const disk = await loadAttemptAt(store, DIR1, "a1");
    const r = openAttempt(store, DIR1, peekUnsaved(DIR1, disk.rev, disk.revUnknown) ?? disk);
    expect(r.figSources()).toEqual(["paste", "agent"]);
    expect(await r.deleteFig("reveal", 0)).toBe(false);
  });

  it("對照：完整存好時照記的作者（學生覆蓋的不能刪、AI 的可以）", async () => {
    const { store, o } = await overwrite();
    await o.flush();
    const r = openAttempt(store, DIR1, await loadAttemptAt(store, DIR1, "a1"));
    expect(r.figSources()).toEqual(["paste", "agent"]);
    expect(await r.deleteFig("reveal", 0)).toBe(false);
    expect(await r.deleteFig("reveal", 1)).toBe(true);
  });

  it("好幾個點的全文和白板一樣、作者不同：每一行有一個點是學生的就當成學生的", () => {
    const cps: Checkpoint[] = [
      { seq: 1, time: "", source: "paste", text: "x" },
      { seq: 2, time: "", source: "agent", text: "x\nx", kept: [[0, 0, 1]], authors: [] },
      { seq: 3, time: "", source: "typing", text: "", kept: [], authors: [] },
      { seq: 4, time: "", source: "agent", text: "x\nx", kept: [], authors: [] },
      { seq: 5, time: "", source: "agent", text: "x\nx\ny", kept: [[0, 0, 2]], authors: [] },
    ];
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const b = new BoardController({ parent, initialText: "x\nx", checkpoints: cps, handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => undefined });
    boards.push(b);
    expect(b.currentBlame().map((l) => l.source)).toEqual(["paste", "agent"]);
  });
});
