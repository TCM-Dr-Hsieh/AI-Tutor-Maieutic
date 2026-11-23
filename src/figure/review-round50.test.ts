// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 50 輪審查（docs/review/mixed-shapes.md §59）。
 * 1. [P2] 關窗正在重存上一刷的草稿時，在第二刷加的字漏存 → 重存之後再看目前的畫面，有沒存的再來一輪
 * 2. [P2] 上一個版本點只有 AI 的那張，學生貼了一張一樣的、加一行說明，存檔中斷後重開，學生的圖被標成 AI
 *    → 照比對猜的時候，這一次新的、一樣的行（來源不是 AI）也算「學生寫過」
 * 3. [P3] 設定視窗上面出現關窗提示時，Esc 關掉的是底下的設定 → 只有最上面的對話視窗處理 Esc、Tab
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Transaction } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import ConfirmDialog from "../app/ConfirmDialog";
import { guardClose, type CloseDeps } from "../app/closeGuard";
import Modal from "../components/Modal";
import { BoardController } from "../editor/board";
import type { LineEditPlan } from "../lib/lineOps";
import { emptyAttempt, loadAttemptAt, resaveLeftUnsaved, saveAttemptAt } from "../session/attempts";
import type { Attempt } from "../session/types";
import { forgetUnsavedUnder, leftUnsavedEntries } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { waitForAllSaves } from "../storage/saveQueue";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FIG = "![a](images/a.svg)";
const DIR1 = "projects/p/sessions/notes/a1";
const DIR2 = "projects/p/sessions/notes/a2";
let boards: BoardController[] = [];
let roots: Root[] = [];
afterEach(() => {
  boards.forEach((b) => b.destroy());
  boards = [];
  roots.forEach((r) => act(() => r.unmount()));
  roots = [];
  forgetUnsavedUnder("projects");
  document.body.innerHTML = "";
});
let clock = Date.now() + 100_000;

/** 寫入某個檔案（完整路徑的結尾）時失敗，或停住直到放行 */
function controlledStore() {
  const store = new MemoryStore();
  const base = store.writeBytes.bind(store);
  const ctl = { fail: null as string | null, hold: null as string | null, release: () => undefined as void };
  store.writeBytes = async (path: string, data: Uint8Array) => {
    if (ctl.fail && path.endsWith(ctl.fail)) throw new Error(`${ctl.fail} 寫入失敗`);
    if (ctl.hold && path.endsWith(ctl.hold)) {
      ctl.hold = null;
      await new Promise<void>((r) => (ctl.release = r));
    }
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
  const flush = (): Promise<void> => {
    b.flushTyping();
    if (!dirty) return last;
    dirty = false;
    last = saveAttemptAt(store, dir, { ...a, markdown: b.getText(), checkpoints: [...b.checkpoints], undo: b.undoSnapshot() }, new Set()).then((rev) => void (a = { ...a, rev }));
    last.catch(() => void (dirty = true));
    return last;
  };
  const type = (text: string) => b.view.dispatch({ changes: { from: b.view.state.doc.length, insert: text }, userEvent: "input.type" });
  const figSources = () => b.currentBlame().filter((l) => l.text === FIG).map((l) => l.source);
  const deleteFig = async (mode: "chat" | "reveal", nth: number) => {
    const idx = b
      .getText()
      .split("\n")
      .map((l, i) => (l === FIG ? i : -1))
      .filter((i) => i >= 0)[nth];
    return (await executeTool("edit_whiteboard", { operations: [{ op: "delete", line: idx + 1 }] }, host, { mode, boardEdits: 0 })).ok;
  };
  return { b, host, flush, type, figSources, deleteFig, pending: () => dirty };
}

async function closer(deps: CloseDeps) {
  let handler!: (e: { preventDefault(): void }) => Promise<void>;
  await guardClose({ onCloseRequested: async (h) => ((handler = h), () => undefined) }, deps);
  return async () => {
    let prevented = false;
    await handler({ preventDefault: () => void (prevented = true) });
    return !prevented;
  };
}

describe("關窗正在重存上一刷的草稿時，在目前這一刷打的字也存", () => {
  it("檢查者的例子：上一刷的草稿寫入停住時在第二刷加一行，寫完後關窗，兩刷都存好", async () => {
    const { store, ctl } = controlledStore();
    // 上一刷：離開時存檔失敗，草稿留在記憶體
    ctl.fail = `${DIR1}/saving.json`;
    await expect(saveAttemptAt(store, DIR1, { ...emptyAttempt("a1"), markdown: "上一刷的草稿\n" }, new Set(), { rev: { current: 0 }, closed: () => true })).rejects.toThrow();
    ctl.fail = null;
    expect(leftUnsavedEntries()).toHaveLength(1);
    // 第二刷開著
    const o = openAttempt(store, DIR2, { ...emptyAttempt("a2"), markdown: "第二刷\n" });
    const close = await closer({ flush: o.flush, waitAll: waitForAllSaves, pending: o.pending, saveLeft: () => resaveLeftUnsaved(store), leftover: () => leftUnsavedEntries().length > 0, confirmClose: async () => false });
    ctl.hold = `${DIR1}/note.md`;
    const closing = close();
    await new Promise((r) => setTimeout(r, 0));
    o.type("重存的時候加的\n");
    ctl.release();
    expect(await closing).toBe(true);
    expect((await loadAttemptAt(store, DIR1, "a1")).markdown).toBe("上一刷的草稿\n");
    expect((await loadAttemptAt(store, DIR2, "a2")).markdown).toBe("第二刷\n重存的時候加的\n");
  });
});

/** 上一個版本點只有 AI 的那張；學生貼一張一樣的（above：貼在前面）、加一行說明；interrupt：這次 history.json 沒寫成功 */
async function pastedCopy(above: boolean, interrupt: boolean) {
  const { store, ctl } = controlledStore();
  const o = openAttempt(store, DIR1, { ...emptyAttempt("a1"), markdown: "題目\n" });
  await executeTool("edit_whiteboard", { operations: [{ op: "insert", line: 2, content: FIG }] }, o.host, { mode: "chat", boardEdits: 0 });
  expect(o.b.getText()).toBe(`題目\n${FIG}\n`);
  await o.flush();
  // 貼在前面：「題目、學生的圖、說明、AI 的圖」，比對從頭對下來會把學生的圖對到 AI 的那一行
  const at = above ? o.b.view.state.doc.line(2).from : o.b.view.state.doc.length;
  const text = `${FIG}\n學生的說明\n`;
  o.b.view.dispatch({ changes: { from: at, insert: text }, userEvent: "input.paste", annotations: Transaction.time.of((clock += 5000)) });
  const truth = o.figSources();
  if (interrupt) {
    ctl.fail = "saving.json";
    await expect(o.flush()).rejects.toThrow("saving.json 寫入失敗");
    ctl.fail = null;
    // 白板比所有的版本點都新、也沒有交易紀錄（白板在別處改過、舊的資料）：自己寫進新的白板、拿掉交易紀錄（第 52 輪起存檔中斷時照交易紀錄）
    await store.writeBytes(`${DIR1}/note.md`, new TextEncoder().encode(o.b.getText()));
    await store.remove(`${DIR1}/saving.json`);
  } else await o.flush();
  return { r: openAttempt(store, DIR1, await loadAttemptAt(store, DIR1, "a1")), truth };
}

describe("上一個版本點只有 AI 的那張，學生新貼一張一樣的：存檔中斷後學生的圖不會被標成 AI", () => {
  it.each([true, false])("檢查者的例子（貼在 AI 那張前面：%s）：學生的圖不是 AI，「看完整詳解」不能刪", async (above) => {
    const { r, truth } = await pastedCopy(above, true);
    const student = truth.indexOf("paste");
    expect(student).toBeGreaterThanOrEqual(0);
    expect(r.figSources()[student]).not.toBe("agent");
    expect(await r.deleteFig("reveal", student)).toBe(false);
  });

  it("對照：完整存好時照記的作者（學生的不能刪、AI 的可以）", async () => {
    const { r, truth } = await pastedCopy(true, false);
    expect(r.figSources()).toEqual(truth);
    expect(await r.deleteFig("reveal", truth.indexOf("paste"))).toBe(false);
    expect(await r.deleteFig("reveal", truth.indexOf("agent"))).toBe(true);
  });
});

describe("對話視窗疊在一起時，只有最上面的處理 Esc、Tab", () => {
  function render(el: ReturnType<typeof createElement>) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    act(() => root.render(el));
    return root;
  }
  const key = (k: string, shiftKey = false) => act(() => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true })));

  it("檢查者的例子：設定視窗上面開了關窗提示，Esc 只關提示（等一下），設定留著；再按 Esc 才關設定", () => {
    const calls: string[] = [];
    // 設定視窗：每次關閉都會讓 App 重畫（原本重畫時重新註冊按鍵，上面的視窗輪不到）
    const settings = render(createElement(Modal, { title: "設定", onClose: () => calls.push("設定關了"), children: createElement("input", { defaultValue: "模型名稱" }) }));
    const prompt = render(
      createElement(ConfirmDialog, { title: "內容還沒存好", message: "…", confirmLabel: "不存直接關閉", cancelLabel: "等一下", danger: true, onCancel: () => calls.push("等一下"), onConfirm: () => calls.push("不存") }),
    );
    key("Escape");
    expect(calls).toEqual(["等一下"]);
    act(() => prompt.unmount());
    roots = roots.filter((r) => r !== prompt);
    key("Escape");
    expect(calls).toEqual(["等一下", "設定關了"]);
    void settings;
  });

  it("Tab 只在最上面的視窗裡循環", () => {
    render(createElement(Modal, { title: "設定", onClose: () => undefined, children: createElement("input", { id: "under" }) }));
    render(createElement(ConfirmDialog, { title: "內容還沒存好", message: "…", cancelLabel: "等一下", confirmLabel: "不存直接關閉", onCancel: () => undefined, onConfirm: () => undefined }));
    const top = document.querySelectorAll<HTMLElement>('[role="dialog"]')[1];
    const buttons = [...top.querySelectorAll<HTMLButtonElement>("button")];
    buttons[buttons.length - 1].focus();
    key("Tab");
    expect(top.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(buttons[0]);
  });
});
