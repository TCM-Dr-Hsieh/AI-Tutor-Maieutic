// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 47 輪審查（docs/review/mixed-shapes.md §56）。
 * 1. 剛寫完就關閉 App，最後一筆可能遺失 → src/app/closeGuard.test.ts
 * 2. 存檔中斷（白板文字寫進去了、版本紀錄沒寫成功）後重開：學生和 AI 各有一張一樣的圖，刪掉 AI 的那張，
 *    留下的學生的圖被標成 AI，「看完整詳解」放行刪除 → 不知道實際的修改、照比對猜時，一樣的行猜留下的是學生的
 */
import { Transaction } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, type WhiteboardHost } from "../agent/tools";
import { BoardController } from "../editor/board";
import type { LineEditPlan } from "../lib/lineOps";
import { emptyAttempt, loadAttemptAt, saveAttemptAt } from "../session/attempts";
import type { Attempt } from "../session/types";
import { MemoryStore } from "../storage/memory";

const FIG = "![a](images/a.svg)";
const DIR = "projects/p/sessions/notes/a1";
let boards: BoardController[] = [];
afterEach(() => {
  boards.forEach((b) => b.destroy());
  boards = [];
  document.body.innerHTML = "";
});
let clock = Date.now() + 100_000;

/** 照畫面的做法打開一刷（白板內容、版本紀錄、復原紀錄） */
function openAttempt(a: Attempt) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const b = new BoardController({ parent, initialText: a.markdown, checkpoints: a.checkpoints, initialUndo: a.undo, handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => undefined });
  boards.push(b);
  const host = {
    getMarkdown: () => b.getText(),
    applyAgentEdit: (md: string, note: string, plan?: LineEditPlan) => b.replaceAll(md, "agent", note, { plan }),
    getLineSources: () => b.currentBlame().map((l) => l.source),
    saveFigure: () => undefined,
    getFigure: () => undefined,
    svgToPng: async () => null,
  } as unknown as WhiteboardHost;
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
  const snapshot = (rev: number): Attempt => ({ ...a, rev, markdown: b.getText(), checkpoints: [...b.checkpoints], undo: b.undoSnapshot() });
  return { b, host, authors, deleteFig, snapshot };
}

/** 存檔時某個檔案寫不進去 */
function failingStore(failing: () => string | null) {
  const store = new MemoryStore();
  const base = store.writeBytes.bind(store);
  store.writeBytes = async (path: string, data: Uint8Array) => {
    const f = failing();
    if (f && path.endsWith(`/${f}`)) throw new Error(`${f} 寫入失敗`);
    return base(path, data);
  };
  return store;
}

/** 學生和 AI 各一張一樣的圖（first 先放），存好；AI 刪掉自己的那張，這次存檔 history.json 沒寫成功 */
async function interrupted(first: "paste" | "agent", fail: string | null = "saving.json") {
  let failing: string | null = null;
  const store = failingStore(() => failing);
  const o = openAttempt({ ...emptyAttempt("a1"), markdown: "題目\n" });
  const paste = () => o.b.view.dispatch({ changes: { from: o.b.view.state.doc.length, insert: `\n${FIG}\n` }, userEvent: "input.paste", annotations: Transaction.time.of((clock += 5000)) });
  const agent = () => executeTool("edit_whiteboard", { operations: [{ op: "insert", line: o.b.getText().split("\n").length, content: `\n${FIG}` }] }, o.host, { mode: "chat", boardEdits: 0 });
  if (first === "paste") {
    paste();
    await agent();
  } else {
    await agent();
    paste();
  }
  const rev = await saveAttemptAt(store, DIR, o.snapshot(0), new Set());
  // AI 刪掉自己的那張
  expect(await o.deleteFig("chat", first === "paste" ? 1 : 0)).toBe(true);
  expect(o.authors()).toEqual(["題目:import", "圖:paste"]);
  failing = fail;
  const saved = saveAttemptAt(store, DIR, o.snapshot(rev), new Set());
  if (fail) await expect(saved).rejects.toThrow(`${fail} 寫入失敗`);
  else await saved;
  failing = null;
  // 白板比所有的版本點都新、也沒有交易紀錄（白板在別處改過、舊的資料）：自己寫進新的白板、拿掉交易紀錄（第 52 輪起存檔中斷時照交易紀錄）
  if (fail) await store.writeBytes(`${DIR}/note.md`, new TextEncoder().encode(o.b.getText()));
  if (fail) await store.remove(`${DIR}/saving.json`);
  return openAttempt(await loadAttemptAt(store, DIR, "a1"));
}

describe("存檔中斷後重開：照比對猜的時候，一樣的行猜留下的是學生的", () => {
  it.each(["paste", "agent"] as const)("檢查者的例子（先放的是 %s）：白板寫進去、版本紀錄沒寫成功，留下的學生的圖還是學生的；「看完整詳解」不能刪", async (first) => {
    const r = await interrupted(first);
    expect(r.b.getText().split("\n").filter((l) => l === FIG)).toHaveLength(1);
    expect(r.authors()).toEqual(["題目:import", "圖:paste"]);
    expect(await r.deleteFig("reveal", 0)).toBe(false);
  });

  it("對照：完整存好時照記的作者，一樣拒絕", async () => {
    const r = await interrupted("paste", null);
    expect(r.authors()).toEqual(["題目:import", "圖:paste"]);
    expect(await r.deleteFig("reveal", 0)).toBe(false);
  });

  it("只有 AI 寫過的一樣的行：留下的還是 AI 的（不是每一行都當成學生的）", async () => {
    const store = failingStore(() => null);
    const o = openAttempt({ ...emptyAttempt("a1"), markdown: "題目\n" });
    o.b.replaceAll(`題目\n\n${FIG}\n\n${FIG}\n`, "agent", "AI");
    const rev = await saveAttemptAt(store, DIR, o.snapshot(0), new Set());
    expect(await o.deleteFig("chat", 1)).toBe(true);
    // 白板寫進去，版本紀錄是舊的
    await saveAttemptAt(store, DIR, { ...o.snapshot(rev), checkpoints: (await loadAttemptAt(store, DIR, "a1")).checkpoints }, new Set());
    const r = openAttempt(await loadAttemptAt(store, DIR, "a1"));
    expect(r.authors()).toEqual(["題目:import", "圖:agent"]);
    expect(await r.deleteFig("reveal", 0)).toBe(true);
  });
});
