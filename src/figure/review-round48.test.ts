// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 48 輪審查（docs/review/mixed-shapes.md §57）。
 * 1. 等待關窗時再打字，新增的字會漏存 → 照畫面的做法存讀（白板通知就標成要存），寫入暫停時打字
 * 2. 舊的關窗警告讓之後的存檔失敗直接關窗 → src/app/closeGuard.test.ts
 * 3. 「AI、學生、AI」三張一樣的圖刪掉第一張後存檔中斷：留下的學生的圖被標成 AI，「看完整詳解」放行刪除
 *    → 照比對猜的時候，一樣的行只留下幾行、學生寫過時，留下的每一行都當成學生的
 */
import { Transaction } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { guardClose } from "../app/closeGuard";
import { BoardController } from "../editor/board";
import type { LineEditPlan } from "../lib/lineOps";
import { emptyAttempt, loadAttemptAt, saveAttemptAt } from "../session/attempts";
import type { Attempt } from "../session/types";
import { MemoryStore } from "../storage/memory";
import { waitForAllSaves } from "../storage/saveQueue";

const FIG = "![a](images/a.svg)";
const DIR = "projects/p/sessions/notes/a1";
let boards: BoardController[] = [];
afterEach(() => {
  boards.forEach((b) => b.destroy());
  boards = [];
  document.body.innerHTML = "";
});
let clock = Date.now() + 100_000;

/** 照畫面的做法打開一刷：白板通知就標成要存；flush() 和畫面的一樣（先收打字，有修改才存） */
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
    return last;
  };
  const authors = () =>
    b
      .currentBlame()
      .filter((l) => l.text.trim())
      .map((l) => `${l.text === FIG ? "圖" : l.text}:${l.source}`);
  const figLine = (nth: number) =>
    b
      .getText()
      .split("\n")
      .map((l, i) => (l === FIG ? i : -1))
      .filter((i) => i >= 0)[nth];
  const deleteFig = async (mode: "chat" | "reveal", nth: number) =>
    (await executeTool("edit_whiteboard", { operations: [{ op: "delete", line: figLine(nth) + 1 }] }, host, { mode, boardEdits: 0 })).ok;
  return { b, host, flush, authors, figLine, deleteFig, pending: () => dirty };
}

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

describe("等待關窗時再打字：存好最後的內容才關", () => {
  it("檢查者的例子：第一次寫入停住時加一行，放行後 App 關閉，磁碟上有新加的那一行", async () => {
    const { store, ctl } = controlledStore();
    const o = openAttempt(store, { ...emptyAttempt("a1"), markdown: "題目\n" });
    let closed = false;
    let handler!: (e: { preventDefault(): void }) => Promise<void>;
    await guardClose({ onCloseRequested: async (h) => ((handler = h), () => undefined) }, { flush: o.flush, waitAll: waitForAllSaves, pending: o.pending, saveLeft: async () => [], leftover: () => false, confirmClose: async () => false });
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: "第一行\n" }, userEvent: "input.type" });
    ctl.hold = "note.md";
    let prevented = false;
    const closing = handler({ preventDefault: () => void (prevented = true) }).then(() => void (closed = !prevented));
    await new Promise((r) => setTimeout(r, 0));
    // 寫入停住、視窗還能編輯時又加了一行
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: "等的時候加的\n" }, userEvent: "input.type" });
    ctl.release();
    await closing;
    expect(closed).toBe(true);
    expect((await loadAttemptAt(store, DIR, "a1")).markdown).toBe("題目\n第一行\n等的時候加的\n");
  });
});

/** 三張一樣的圖照 order 放（agent：AI 插入，paste：學生貼上），存好；AI 刪掉第 del 張（AI 的） */
async function threeFigures(order: ("agent" | "paste")[], del: number, interrupt: boolean) {
  const { store, ctl } = controlledStore();
  const o = openAttempt(store, { ...emptyAttempt("a1"), markdown: "題目\n" });
  for (const who of order) {
    if (who === "paste") o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: `\n${FIG}\n` }, userEvent: "input.paste", annotations: Transaction.time.of((clock += 5000)) });
    else await executeTool("edit_whiteboard", { operations: [{ op: "insert", line: o.b.getText().split("\n").length, content: `\n${FIG}` }] }, o.host, { mode: "chat", boardEdits: 0 });
  }
  expect(o.authors().slice(1)).toEqual(order.map((w) => `圖:${w}`));
  await o.flush();
  expect(order[del]).toBe("agent");
  expect(await o.deleteFig("chat", del)).toBe(true);
  const left = order.filter((_, i) => i !== del);
  if (interrupt) {
    ctl.fail = "saving.json";
    await expect(o.flush()).rejects.toThrow("saving.json 寫入失敗");
    ctl.fail = null;
    // 白板比所有的版本點都新、也沒有交易紀錄（白板在別處改過、舊的資料）：自己寫進新的白板、拿掉交易紀錄（第 52 輪起存檔中斷時照交易紀錄）
    await store.writeBytes(`${DIR}/note.md`, new TextEncoder().encode(o.b.getText()));
    await store.remove(`${DIR}/saving.json`);
  } else await o.flush();
  return { r: openAttempt(store, await loadAttemptAt(store, DIR, "a1")), left };
}

describe("存檔中斷後重開：一樣的圖只留下幾張時，學生的圖不會被標成 AI", () => {
  it("檢查者的例子：「AI、學生、AI」刪掉第一張；留下的學生的圖不是 AI，「看完整詳解」不能刪", async () => {
    const { r } = await threeFigures(["agent", "paste", "agent"], 0, true);
    expect(r.authors()).toEqual(["題目:import", "圖:paste", "圖:paste"]);
    expect(await r.deleteFig("reveal", 0)).toBe(false);
  });

  it("對照：完整存好時照記的作者（學生的不能刪、AI 的可以）", async () => {
    const { r } = await threeFigures(["agent", "paste", "agent"], 0, false);
    expect(r.authors()).toEqual(["題目:import", "圖:paste", "圖:agent"]);
    expect(await r.deleteFig("reveal", 0)).toBe(false);
    expect(await r.deleteFig("reveal", 1)).toBe(true);
  });

  it("一樣的圖都留著（只改了別的行）時也看不出有沒有對調：都當成學生的（第 49 輪）", async () => {
    const { store, ctl } = controlledStore();
    const o = openAttempt(store, { ...emptyAttempt("a1"), markdown: "題目\n" });
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: `\n${FIG}\n` }, userEvent: "input.paste", annotations: Transaction.time.of((clock += 5000)) });
    await executeTool("edit_whiteboard", { operations: [{ op: "insert", line: o.b.getText().split("\n").length, content: `\n${FIG}` }] }, o.host, { mode: "chat", boardEdits: 0 });
    await o.flush();
    o.b.view.dispatch({ changes: { from: o.b.view.state.doc.line(1).to, insert: "（改）" }, userEvent: "input.type" });
    ctl.fail = "saving.json";
    await expect(o.flush()).rejects.toThrow();
    ctl.fail = null;
    await store.writeBytes(`${DIR}/note.md`, new TextEncoder().encode(o.b.getText()));
    await store.remove(`${DIR}/saving.json`);
    const r = openAttempt(store, await loadAttemptAt(store, DIR, "a1"));
    expect(r.authors()).toEqual(["題目（改）:typing", "圖:paste", "圖:paste"]);
  });

  it("各種排列、刪掉任何一張 AI 的：留下的學生的圖都不是 AI", async () => {
    for (const order of [["agent", "agent", "paste"], ["agent", "paste", "agent"], ["paste", "agent", "agent"]] as ("agent" | "paste")[][])
      for (let del = 0; del < 3; del++) {
        if (order[del] !== "agent") continue;
        const { r, left } = await threeFigures(order, del, true);
        const student = left.indexOf("paste");
        const sources = r.b.currentBlame().filter((l) => l.text === FIG).map((l) => l.source);
        expect(sources[student], `${order.join("、")} 刪第 ${del + 1} 張`).not.toBe("agent");
        expect(await r.deleteFig("reveal", student)).toBe(false);
      }
  });
});
