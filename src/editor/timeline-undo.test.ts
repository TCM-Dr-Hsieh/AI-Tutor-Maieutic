// @vitest-environment jsdom
/**
 * 給 AI 讀的時間軸：連續的復原、重做併成一筆（2026-11-23 定案，SPEC §12.2）。
 * 每按一次復原、重做白板都記一個 diff 點，家教只看最後 8 筆：連按幾次復原，前面真正的作答就被擠掉。
 * 檔案和白板上的版本歷史照舊每一步都記 → 真的在白板上打字、刪字、復原、重做，再看時間軸
 */
import { describe, expect, it } from "vitest";
import { Transaction } from "@codemirror/state";
import { BoardController } from "./board";
import { formatTimelineForAI } from "../lib/history";

function makeBoard(initialText = ""): BoardController {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  return new BoardController({ parent, initialText, checkpoints: [], handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => undefined });
}

/** 每一筆修改隔 1 秒（編輯器的復原紀錄把 0.5 秒內的修改併成一步） */
let clock = Date.now();
const later = () => (clock += 1000);

/** 學生在最後面打字（每次是編輯器復原紀錄裡獨立的一步） */
function type(b: BoardController, text: string): void {
  const end = b.view.state.doc.length;
  b.view.dispatch({ changes: { from: end, insert: text }, annotations: [Transaction.userEvent.of("input.type"), Transaction.time.of(later())] });
}

/** 學生打完一段、停下來（停 3 秒就存成一個點） */
function typeAndPause(b: BoardController, text: string): void {
  type(b, text);
  b.flushTyping();
}

/** 學生用 Backspace 刪掉一段 */
function erase(b: BoardController, text: string): void {
  const doc = b.view.state.doc.toString();
  const from = doc.indexOf(text);
  b.view.dispatch({ changes: { from, to: from + text.length, insert: "" }, annotations: [Transaction.userEvent.of("delete.backward"), Transaction.time.of(later())] });
}

/** 時間軸裡每一筆的開頭（#幾號 時間 [來源] …） */
const heads = (t: string) => t.split("\n").filter((l) => /^#\d/.test(l));

describe("給 AI 的時間軸：連續的復原、重做併成一筆", () => {
  it("連按 5 次復原：併成一筆「連續 5 步（復原 5 次）」，前面 7 個作答的點都還在最後 8 筆裡", () => {
    const b = makeBoard();
    for (let i = 1; i <= 6; i++) typeAndPause(b, `第 ${i} 步\n`);
    for (let i = 1; i <= 5; i++) type(b, `草稿 ${i}\n`); // 一口氣打了 5 行
    for (let i = 0; i < 5; i++) b.undo(); // 連按 5 次復原
    expect(b.getText()).toBe(["第 1 步", "第 2 步", "第 3 步", "第 4 步", "第 5 步", "第 6 步", ""].join("\n"));
    const t = formatTimelineForAI(b.checkpoints);
    const h = heads(t);
    expect(h).toHaveLength(8);
    expect(h.filter((l) => l.includes("[復原/重做]"))).toHaveLength(1);
    expect(h.at(-1)).toMatch(/^#8～#12 \S+～\S+ \[復原\/重做\] 連續 5 步（復原 5 次），只列前後的淨變化$/);
    expect(t).toContain("+第 1 步"); // 第一個點沒被擠掉
    expect(t).not.toContain("較早的");
    // 淨變化：5 行草稿全部拿掉
    const last = t.slice(t.lastIndexOf("#8～"));
    for (let i = 1; i <= 5; i++) expect(last).toContain(`-草稿 ${i}`);
    // 檔案（白板的 diff 點）照舊每一步都記
    expect(b.checkpoints.filter((c) => c.source === "undo")).toHaveLength(5);
    b.destroy();
  });

  it("復原之後又重做回原樣：淨變化是零，不列；時間軸和按之前一樣", () => {
    const b = makeBoard();
    typeAndPause(b, "第 1 步\n");
    type(b, "第 2 步\n");
    type(b, "第 3 步\n");
    b.flushTyping();
    const before = formatTimelineForAI(b.checkpoints);
    const n = b.checkpoints.length;
    b.undo();
    b.undo();
    b.redo();
    b.redo();
    expect(b.checkpoints.length).toBe(n + 4); // 檔案照記
    expect(formatTimelineForAI(b.checkpoints)).toBe(before);
    b.destroy();
  });

  it("打了又復原的嘗試照列：先是學生打的「F = ma²」，再是一筆復原拿掉它", () => {
    const b = makeBoard();
    typeAndPause(b, "第一步：牛頓第二定律\n");
    type(b, "F = ma²\n");
    b.undo();
    const h = heads(formatTimelineForAI(b.checkpoints));
    expect(h).toHaveLength(3);
    expect(h[1]).toMatch(/\[手打\]/);
    expect(h[2]).toMatch(/^#3 \S+ \[復原\/重做\] 復原$/); // 只有一步：和以前一樣
    const t = formatTimelineForAI(b.checkpoints);
    expect(t.slice(t.indexOf(h[1]), t.indexOf(h[2]))).toContain("+F = ma²");
    expect(t.slice(t.indexOf(h[2]))).toContain("-F = ma²");
    b.destroy();
  });

  it("復原放回 AI 寫的行：記在復原那一筆，不會併進之後學生打字的那一筆（看起來像學生自己打的）", () => {
    const b = makeBoard();
    typeAndPause(b, "學生的想法\n");
    b.replaceAll("學生的想法\nAI 的補充\n", "agent", "AI");
    erase(b, "AI 的補充\n");
    b.flushTyping();
    b.undo(); // AI 的補充回來了
    b.undo(); // 又拿掉（復原 AI 的修改）
    b.redo(); // 再放回來
    typeAndPause(b, "學生接著寫\n");
    const t = formatTimelineForAI(b.checkpoints);
    const h = heads(t);
    const undoAt = h.findIndex((l) => l.includes("[復原/重做]"));
    expect(h[undoAt]).toContain("連續 3 步（復原 2 次、重做 1 次）");
    expect(t.slice(t.indexOf(h[undoAt]), t.indexOf(h[undoAt + 1]))).toContain("+AI 的補充");
    const typing = t.slice(t.indexOf(h[undoAt + 1]));
    expect(h[undoAt + 1]).toContain("[手打]");
    expect(typing).toContain("+學生接著寫");
    expect(typing).not.toContain("+AI 的補充");
    b.destroy();
  });

  it("只剩 8 筆的上限照合併後的筆數算；更早的照舊註明省略了幾個點", () => {
    const b = makeBoard();
    for (let i = 1; i <= 10; i++) typeAndPause(b, `第 ${i} 步\n`);
    type(b, "草稿\n");
    type(b, "草稿\n");
    b.undo();
    b.undo();
    const t = formatTimelineForAI(b.checkpoints);
    expect(heads(t)).toHaveLength(8);
    // 11 個手打的點 + 1 筆復原 = 12 筆，最後 8 筆：前面 4 筆省略
    expect(t.startsWith("（較早的 4 筆修改省略）")).toBe(true);
    b.destroy();
  });

  it("檢查者的例子：連按 5 次復原、5 次重做回原樣，再做 8 筆新修改：最近 8 筆照送，省略的是合併後的 2 筆（不是 12 個點）", () => {
    const b = makeBoard();
    typeAndPause(b, "第 0 步\n");
    for (let i = 1; i <= 5; i++) type(b, `草稿 ${i}\n`);
    for (let i = 0; i < 5; i++) b.undo();
    for (let i = 0; i < 5; i++) b.redo(); // 回到原樣：這一串不列
    for (let i = 1; i <= 8; i++) typeAndPause(b, `新的第 ${i} 步\n`);
    expect(b.checkpoints.filter((c) => c.source === "undo")).toHaveLength(10); // 檔案照記
    const t = formatTimelineForAI(b.checkpoints);
    const h = heads(t);
    expect(h).toHaveLength(8);
    expect(h.every((l) => l.includes("[手打]"))).toBe(true);
    for (let i = 1; i <= 8; i++) expect(t).toContain(`+新的第 ${i} 步`);
    // 合併後：「第 0 步」「5 行草稿」「新的 8 步」共 10 筆，送最後 8 筆，省略 2 筆
    expect(t.startsWith("（較早的 2 筆修改省略）\n")).toBe(true);
    b.destroy();
  });

  it("沒有超過 8 筆：不註明省略（就算前面有不列的復原、重做）", () => {
    const b = makeBoard();
    typeAndPause(b, "第 1 步\n");
    type(b, "草稿\n");
    b.undo();
    b.redo(); // 回到原樣：不列
    typeAndPause(b, "第 2 步\n");
    const t = formatTimelineForAI(b.checkpoints);
    expect(heads(t)).toHaveLength(3);
    expect(t).not.toContain("較早的");
    b.destroy();
  });
});
