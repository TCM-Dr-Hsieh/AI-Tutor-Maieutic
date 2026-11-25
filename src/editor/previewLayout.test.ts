// @vitest-environment jsdom
/**
 * 白板預覽區塊的版面（2026-11-26 使用者回報：圖片下面的字點不準、左邊的語音標記歪掉）：
 * 區塊原本有上下 margin，CodeMirror 量高度時不算，每多一個區塊，下面的字就比它記的位置多往下 8px。
 * 改成外層（cm-preview-outer）用內距留間距，外層掛尺寸監聽，區塊變高時請 CodeMirror 重新量。
 * jsdom 量不到版面：這裡只測結構與監聽的掛上、關掉（實際的偏移在開發版用瀏覽器量過，見 docs/review/board-click-selection.md）
 */
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { livePreview, type PreviewHandlers } from "./livePreview";
import { redPen, setRedPenMarks } from "./redPen";
import { BoardController } from "./board";
import type { RedPenMark } from "../session/annotations";

class FakeResizeObserver {
  static all: FakeResizeObserver[] = [];
  observed: Element[] = [];
  disconnected = false;
  constructor(readonly cb: () => void) {
    FakeResizeObserver.all.push(this);
  }
  observe(el: Element) {
    this.observed.push(el);
  }
  unobserve() {}
  disconnect() {
    this.disconnected = true;
  }
}

/** 量預覽區塊的那些監聽（CodeMirror 自己也有一個看捲動框的，不算） */
const blockWatchers = () => FakeResizeObserver.all.filter((o) => o.observed.some((el) => el.classList.contains("cm-preview-block")));

let view: EditorView | null = null;
beforeEach(() => {
  FakeResizeObserver.all = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});
afterEach(() => {
  view?.destroy();
  view = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function open(doc: string) {
  const handlers: PreviewHandlers = { resolveAsset: () => undefined, edit: () => undefined, media: async () => null };
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  view = new EditorView({ state: EditorState.create({ doc, extensions: [livePreview(handlers)] }), parent });
  return view;
}

it("圖、公式、影片區塊都包在外層裡：外層是 CodeMirror 量的那一個，裡面才是原本的區塊（類名不變）", () => {
  const v = open("第一段\n\n$$\nx^2\n$$\n\n![圖](figures/a.svg)\n\n![影片](media/a.mp4#t=1,2)\n\n最後一行");
  const outers = [...v.contentDOM.querySelectorAll(":scope > .cm-preview-outer")];
  expect(outers).toHaveLength(3);
  expect(outers.map((o) => [...o.children].map((c) => c.className))).toEqual([
    ["cm-preview-block cm-preview-math"],
    ["cm-preview-block cm-preview-figure"],
    ["cm-preview-block cm-preview-video"],
  ]);
  // 沒有區塊直接放在 contentDOM 底下（不然又會帶著 margin、或少了尺寸監聽）
  expect(v.contentDOM.querySelectorAll(":scope > .cm-preview-block")).toHaveLength(0);
});

it("每個區塊掛一個尺寸監聽，量的是裡面的區塊；區塊變高時請 CodeMirror 重新量", () => {
  const v = open("$$\nx\n$$\n\n![圖](figures/a.svg)\n");
  const inners = [...v.contentDOM.querySelectorAll(".cm-preview-outer > .cm-preview-block")];
  const watching = blockWatchers();
  expect(watching.flatMap((o) => o.observed)).toEqual(inners);
  expect(watching.every((o) => !o.disconnected)).toBe(true);
  const measure = vi.spyOn(v, "requestMeasure");
  watching[0].cb();
  expect(measure).toHaveBeenCalledTimes(1);
});

it("區塊拿掉時關掉它的尺寸監聽", () => {
  const v = open("前面\n\n$$\nx\n$$\n\n後面");
  const [watch] = blockWatchers();
  expect(watch.observed).toHaveLength(1);
  const from = v.state.doc.line(3).from;
  const to = v.state.doc.line(5).to;
  v.dispatch({ changes: { from, to, insert: "" } });
  expect(v.contentDOM.querySelectorAll(".cm-preview-outer")).toHaveLength(0);
  expect(watch.disconnected).toBe(true);
});

it("沒有 ResizeObserver 的環境照樣畫得出來", () => {
  vi.stubGlobal("ResizeObserver", undefined);
  const v = open("$$\nx\n$$\n");
  expect(v.contentDOM.querySelectorAll(".cm-preview-outer > .cm-preview-math")).toHaveLength(1);
});

it("樣式：區塊與外層都沒有 margin（間距用外層的內距；有 margin 時 CodeMirror 量不到，下面的字會偏）", () => {
  const css = readFileSync("src/styles.css", "utf8");
  const rule = (sel: string) => {
    const at = css.indexOf(`
${sel} {`);
    expect(at, sel).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf("}", at));
  };
  expect(rule(".cm-preview-outer")).toMatch(/padding: 4px 0;/);
  for (const sel of [".cm-preview-outer", ".cm-preview-block"]) expect(rule(sel), sel).not.toMatch(/margin/);
  // 紅筆旁註也是白板上的區塊：上下間距在外層的內距，內層只有左邊的 margin
  expect(rule(".cm-rp-notes-outer")).toMatch(/padding: 2px 0 8px;/);
  expect(rule(".cm-rp-notes-outer")).not.toMatch(/margin/);
  expect(rule(".cm-rp-notes")).not.toMatch(/margin(-top|-bottom)?:/);
});

it("紅筆旁註也包在外層裡（外層是 CodeMirror 量的那一個）", () => {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  view = new EditorView({ state: EditorState.create({ doc: ["第一行有錯", "第二行", "第三行也有錯"].join("\n"), extensions: [redPen({ dismiss: () => undefined })] }), parent });
  const mark = (id: string, quote: string, line: number): RedPenMark => ({ id, type: "cross", severity: "minor", quote, line, comment: "再想想", suggestion: null, by: "agent", runId: "r", createdAt: "t", status: "active" });
  view.dispatch({ effects: setRedPenMarks.of([mark("a", "有錯", 1), mark("b", "也有錯", 3)]) });
  const outers = [...view.contentDOM.querySelectorAll(":scope > .cm-rp-notes-outer")];
  expect(outers).toHaveLength(2);
  expect(outers.every((o) => o.children.length === 1 && o.children[0].className === "cm-rp-notes")).toBe(true);
  expect(view.contentDOM.querySelectorAll(":scope > .cm-rp-notes")).toHaveLength(0);
});

it("白板的內容區掛一個尺寸監聽：改字級等讓內容變高、變矮時請 CodeMirror 重新量；白板關掉時關掉監聽（第一次複查）", () => {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const board = new BoardController({ parent, initialText: ["第一行", "第二行"].join("\n"), checkpoints: [],handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => undefined });
  const watch = FakeResizeObserver.all.find((o) => o.observed.includes(board.view.contentDOM));
  expect(watch, "內容區沒有尺寸監聽").toBeDefined();
  const measure = vi.spyOn(board.view, "requestMeasure");
  watch!.cb();
  expect(measure).toHaveBeenCalledTimes(1);
  board.view.destroy();
  expect(watch!.disconnected).toBe(true);
});
