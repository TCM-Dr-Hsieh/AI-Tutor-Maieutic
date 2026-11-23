// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 49 輪審查（docs/review/mixed-shapes.md §58）。
 * 1. 自動存檔已經開始時關窗，等的時候的新字可能漏存 → 看畫面還有沒有沒存的修改（不是看有沒有新的存檔）
 * 2. 存檔失敗時按 Enter 會放棄內容 → App 內的確認視窗：焦點不在按鈕上，Esc、✕、點背景都是「等一下」
 * 3. 一樣的圖張數沒變（對調、刪一張又貼一張）時，存檔中斷後學生的圖還是可能被標成 AI → 一樣的行都留著也當成學生的
 * 4. [P3] 離開白板時存檔失敗，磁碟恢復後關窗，選「等一下」只關掉提示，草稿留在記憶體 → 關窗前照匯出前的做法重存
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Transaction } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import ConfirmDialog from "../app/ConfirmDialog";
import { guardClose, type CloseDeps } from "../app/closeGuard";
import { BoardController } from "../editor/board";
import type { LineEditPlan } from "../lib/lineOps";
import { emptyAttempt, loadAttemptAt, resaveLeftUnsaved, saveAttemptAt } from "../session/attempts";
import type { Attempt } from "../session/types";
import { forgetUnsavedUnder, leftUnsavedEntries } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { waitForAllSaves } from "../storage/saveQueue";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FIG = "![a](images/a.svg)";
const DIR = "projects/p/sessions/notes/a1";
let boards: BoardController[] = [];
let root: Root | null = null;
afterEach(() => {
  boards.forEach((b) => b.destroy());
  boards = [];
  if (root) act(() => root!.unmount());
  root = null;
  forgetUnsavedUnder("projects");
  document.body.innerHTML = "";
});
let clock = Date.now() + 100_000;

/** 寫入某個檔案時失敗，或停住直到放行 */
function controlledStore() {
  const store = new MemoryStore();
  const base = store.writeBytes.bind(store);
  const ctl = { fail: null as string | null, hold: null as string | null, release: () => undefined as void };
  store.writeBytes = async (path: string, data: Uint8Array) => {
    if (ctl.fail && path.endsWith(`/${ctl.fail}`)) throw new Error(`${ctl.fail} 寫入失敗`);
    if (ctl.hold && path.endsWith(`/${ctl.hold}`)) {
      ctl.hold = null;
      await new Promise<void>((r) => (ctl.release = r));
    }
    return base(path, data);
  };
  return { store, ctl };
}

/** 照家教的做法打開一刷：白板通知就標成要存；存檔失敗時保留「還沒存」；沒有新的修改時 flush 回傳上一次的存檔 */
function openAttempt(store: MemoryStore, attempt: Attempt) {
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
  const flush = (): Promise<void> => {
    b.flushTyping();
    if (!dirty) return last;
    dirty = false;
    last = saveAttemptAt(store, DIR, { ...a, markdown: b.getText(), checkpoints: [...b.checkpoints], undo: b.undoSnapshot() }, new Set()).then((rev) => void (a = { ...a, rev }));
    last.catch(() => void (dirty = true));
    return last;
  };
  const type = (text: string) => b.view.dispatch({ changes: { from: b.view.state.doc.length, insert: text }, userEvent: "input.type" });
  const authors = () =>
    b
      .currentBlame()
      .filter((l) => l.text.trim())
      .map((l) => `${l.text === FIG ? "圖" : l.text}:${l.source}`);
  const deleteFig = async (mode: "chat" | "reveal", nth: number) => {
    const idx = b
      .getText()
      .split("\n")
      .map((l, i) => (l === FIG ? i : -1))
      .filter((i) => i >= 0)[nth];
    return (await executeTool("edit_whiteboard", { operations: [{ op: "delete", line: idx + 1 }] }, host, { mode, boardEdits: 0 })).ok;
  };
  return { b, host, flush, type, authors, deleteFig, pending: () => dirty };
}

/** 關窗（假的視窗，照 Tauri 的流程）：回傳有沒有關掉 */
async function closer(deps: CloseDeps) {
  let handler!: (e: { preventDefault(): void }) => Promise<void>;
  await guardClose({ onCloseRequested: async (h) => ((handler = h), () => undefined) }, deps);
  return async () => {
    let prevented = false;
    await handler({ preventDefault: () => void (prevented = true) });
    return !prevented;
  };
}

describe("自動存檔已經開始時關窗：等的時候的新字也存", () => {
  it("檢查者的例子：自動存檔寫到一半時按關閉、又加一行，寫完後 App 關閉，磁碟上有新加的那一行", async () => {
    const { store, ctl } = controlledStore();
    const o = openAttempt(store, { ...emptyAttempt("a1"), markdown: "題目\n" });
    const close = await closer({ flush: o.flush, waitAll: waitForAllSaves, pending: o.pending, saveLeft: () => resaveLeftUnsaved(store), leftover: () => leftUnsavedEntries().length > 0, confirmClose: async () => false });
    o.type("第一行\n");
    ctl.hold = "note.md";
    void o.flush(); // 0.5 秒到了，自動存檔開始（寫到 note.md 停住）
    const closing = close();
    await new Promise((r) => setTimeout(r, 0));
    o.type("等的時候加的\n");
    ctl.release();
    expect(await closing).toBe(true);
    expect((await loadAttemptAt(store, DIR, "a1")).markdown).toBe("題目\n第一行\n等的時候加的\n");
  });
});

describe("離開的白板沒存成功的內容：關窗前重存", () => {
  it("檢查者的例子：離開時存檔失敗，磁碟恢復後關窗，照匯出前的做法重存成功就關，不問", async () => {
    const { store, ctl } = controlledStore();
    ctl.fail = "saving.json";
    // 離開的畫面最後一筆存檔失敗（留在記憶體）
    await expect(saveAttemptAt(store, DIR, { ...emptyAttempt("a1"), markdown: "離開前寫的\n" }, new Set(), { rev: { current: 0 }, closed: () => true })).rejects.toThrow();
    expect(leftUnsavedEntries()).toHaveLength(1);
    ctl.fail = null;
    const asked: string[] = [];
    const close = await closer({ flush: async () => undefined, waitAll: waitForAllSaves, pending: () => false, saveLeft: () => resaveLeftUnsaved(store), leftover: () => leftUnsavedEntries().length > 0, confirmClose: async (m) => (asked.push(m), false) });
    expect(await close()).toBe(true);
    expect(asked).toEqual([]);
    expect(leftUnsavedEntries()).toHaveLength(0);
    expect((await loadAttemptAt(store, DIR, "a1")).markdown).toBe("離開前寫的\n");
  });

  it("重存還是失敗：問使用者，選「等一下」就不關；恢復後再關就存好", async () => {
    const { store, ctl } = controlledStore();
    ctl.fail = "saving.json";
    await expect(saveAttemptAt(store, DIR, { ...emptyAttempt("a1"), markdown: "離開前寫的\n" }, new Set(), { rev: { current: 0 }, closed: () => true })).rejects.toThrow();
    const asked: string[] = [];
    const close = await closer({ flush: async () => undefined, waitAll: waitForAllSaves, pending: () => false, saveLeft: () => resaveLeftUnsaved(store), leftover: () => leftUnsavedEntries().length > 0, confirmClose: async (m) => (asked.push(m), false) });
    expect(await close()).toBe(false);
    expect(asked).toEqual(["還有 1 份離開的白板沒存成功：saving.json 寫入失敗"]);
    ctl.fail = null;
    expect(await close()).toBe(true);
    expect((await loadAttemptAt(store, DIR, "a1")).markdown).toBe("離開前寫的\n");
  });
});

describe("關窗時的確認視窗：只有按「不存直接關閉」才放棄", () => {
  function show() {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const answers: boolean[] = [];
    act(() =>
      root!.render(
        createElement(ConfirmDialog, {
          title: "內容還沒存好",
          message: "最後的內容還沒存好",
          confirmLabel: "不存直接關閉",
          cancelLabel: "等一下",
          danger: true,
          onCancel: () => answers.push(false),
          onConfirm: () => answers.push(true),
        }),
      ),
    );
    return answers;
  }
  const key = (k: string) => act(() => void document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));

  it("打開時焦點在視窗本身（不在按鈕上）：按 Enter 不會按到「不存直接關閉」", () => {
    const answers = show();
    const dialog = document.querySelector('[role="dialog"]');
    expect(document.activeElement).toBe(dialog);
    key("Enter");
    expect(answers).toEqual([]);
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(".modal button")].map((b) => b.textContent);
    expect(buttons).toContain("等一下");
    expect(buttons).toContain("不存直接關閉");
  });

  it("Esc、右上角的 ✕ 都是「等一下」", () => {
    const answers = show();
    key("Escape");
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="關閉"]')!.click());
    expect(answers).toEqual([false, false]);
    act(() => [...document.querySelectorAll<HTMLButtonElement>(".modal button")].find((b) => b.textContent === "不存直接關閉")!.click());
    expect(answers).toEqual([false, false, true]);
  });
});

/** 學生和 AI 各一張一樣的圖（學生的在前），存好；edit 改了之後這次存檔 history.json 沒寫成功 */
async function interrupted(edit: (o: ReturnType<typeof openAttempt>) => Promise<void>) {
  const { store, ctl } = controlledStore();
  const o = openAttempt(store, { ...emptyAttempt("a1"), markdown: "題目\n" });
  o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: `\n${FIG}\n` }, userEvent: "input.paste", annotations: Transaction.time.of((clock += 5000)) });
  await executeTool("edit_whiteboard", { operations: [{ op: "insert", line: o.b.getText().split("\n").length, content: `\n${FIG}` }] }, o.host, { mode: "chat", boardEdits: 0 });
  expect(o.authors()).toEqual(["題目:import", "圖:paste", "圖:agent"]);
  await o.flush();
  await edit(o);
  const truth = o.b.currentBlame().filter((l) => l.text === FIG).map((l) => l.source);
  ctl.fail = "saving.json";
  await expect(o.flush()).rejects.toThrow("saving.json 寫入失敗");
  ctl.fail = null;
  // 白板比所有的版本點都新、也沒有交易紀錄（白板在別處改過、舊的資料）：自己寫進新的白板、拿掉交易紀錄（第 52 輪起存檔中斷時照交易紀錄）
  await store.writeBytes(`${DIR}/note.md`, new TextEncoder().encode(o.b.getText()));
  await store.remove(`${DIR}/saving.json`);
  return { r: openAttempt(store, await loadAttemptAt(store, DIR, "a1")), truth };
}

describe("一樣的圖張數沒變時存檔中斷：學生的圖不會被標成 AI", () => {
  it("學生把自己的圖剪下、貼到 AI 的圖後面（對調）", async () => {
    const { r, truth } = await interrupted(async (o) => {
      const line = o.b.view.state.doc.line(o.b.getText().split("\n").indexOf(FIG) + 1);
      o.b.view.dispatch({ changes: { from: line.from, to: line.to + 1 }, userEvent: "delete.cut", annotations: Transaction.time.of((clock += 5000)) });
      o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: `${FIG}\n` }, userEvent: "input.paste", annotations: Transaction.time.of((clock += 5000)) });
    });
    expect(truth).toEqual(["agent", "paste"]);
    const sources = r.b.currentBlame().filter((l) => l.text === FIG).map((l) => l.source);
    expect(sources[1]).not.toBe("agent");
    expect(await r.deleteFig("reveal", 1)).toBe(false);
  });

  it("AI 刪掉自己的圖、學生在最前面再貼一張", async () => {
    const { r, truth } = await interrupted(async (o) => {
      expect(await o.deleteFig("chat", 1)).toBe(true);
      o.b.view.dispatch({ changes: { from: o.b.view.state.doc.line(1).to, insert: `\n${FIG}` }, userEvent: "input.paste", annotations: Transaction.time.of((clock += 5000)) });
    });
    expect(truth).toEqual(["paste", "paste"]);
    expect(r.authors().filter((a) => a.startsWith("圖"))).toEqual(["圖:paste", "圖:paste"]);
    expect(await r.deleteFig("reveal", 0)).toBe(false);
    expect(await r.deleteFig("reveal", 1)).toBe(false);
  });
});
