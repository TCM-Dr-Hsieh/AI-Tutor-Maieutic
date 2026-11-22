// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 36 輪審查（docs/review/mixed-shapes.md §45）：
 * AI 在圖那一行的開頭插入段落，圖那一行沒變，播放器還是重建 → 改到的範圍碰到區塊時 CodeMirror 重新畫區塊。
 * 畫好的內容記在編輯器裡（rendered），同一個區塊重建時搬過去沿用；影片也是（播放器、播放位置留著）
 */
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { livePreview, type PreviewHandlers } from "../editor/livePreview";

const SVG_NS = "http://www.w3.org/2000/svg";
let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
  document.body.innerHTML = "";
});

function open(doc: string, media?: PreviewHandlers["media"]) {
  const calls: string[] = [];
  const built: SVGSVGElement[] = [];
  const handlers: PreviewHandlers = {
    resolveAsset: () => undefined,
    edit: (kind, from, to, content) => calls.push(`edit ${kind} ${from}-${to} ${content}`),
    figureActions: () => ["crop"],
    figureAction: (action, from, to, path) => calls.push(`${action} ${from}-${to} ${path}`),
    animatedFigure: (path) => {
      const svg = document.createElementNS(SVG_NS, "svg") as SVGSVGElement;
      svg.dataset.n = String(built.length);
      svg.dataset.path = path;
      built.push(svg);
      return svg;
    },
    media: media ?? (async () => null),
  };
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  view = new EditorView({ state: EditorState.create({ doc, extensions: [livePreview(handlers)] }), parent });
  const v = view;
  /** 在第 n 行的開頭插入（AI 編輯的寫法） */
  const insertAt = (n: number, text: string) => v.dispatch({ changes: { from: v.state.doc.line(n).from, insert: text } });
  const lineOf = (prefix: string) => {
    for (let n = 1; n <= v.state.doc.lines; n++) if (v.state.doc.line(n).text.startsWith(prefix)) return v.state.doc.line(n);
    throw new Error(prefix);
  };
  return { view: v, calls, built, insertAt, lineOf, dom: v.dom };
}

const click = (el: Element | null | undefined) => (el as HTMLElement).click();

describe("同一個區塊重建時沿用畫好的內容", () => {
  it("檢查者的例子：在圖那一行的開頭插入段落：還是同一個播放器（暫停的狀態留著）", () => {
    const { built, insertAt, dom } = open("Title\n\n![動畫](images/a.svg)\n");
    const player = dom.querySelector("svg");
    insertAt(3, "AI 加的段落\n\n");
    expect(built).toHaveLength(1);
    expect(dom.querySelector("svg")).toBe(player);
    expect(dom.querySelectorAll(".cm-preview-figure")).toHaveLength(1);
  });

  it("搬過去以後，按鈕、點圖用現在的位置", () => {
    const { calls, insertAt, lineOf, dom, view: v } = open("Title\n\n![動畫](images/a.svg)\n");
    insertAt(3, "AI 加的段落\n\n");
    const line = lineOf("![動畫]");
    for (const b of dom.querySelectorAll(".cm-preview-actions button")) click(b);
    expect(calls).toEqual([`edit figure ${line.from}-${line.to} 動畫`, `crop ${line.from}-${line.to} images/a.svg`]);
    click(dom.querySelector(".cm-preview-figure .cm-preview-body"));
    expect(v.state.selection.main.anchor).toBe(line.from);
  });

  it("一樣的兩張圖：在任一張那一行的開頭插入，兩張各自留著自己的播放器（不會被另一張搬走）", () => {
    for (const line of [1, 3]) {
      const { built, insertAt, dom } = open("![a](images/a.svg)\n\n![a](images/a.svg)\n");
      insertAt(line, "插入的段落\n\n");
      expect(built).toHaveLength(2);
      expect([...dom.querySelectorAll(".cm-preview-figure svg")].map((s) => (s as SVGSVGElement).dataset.n)).toEqual(["0", "1"]);
      view?.destroy();
      view = null;
    }
  });

  it("圖那一行改了才畫新的", () => {
    const { built, lineOf, view: v, dom } = open("Title\n\n![動畫](images/a.svg)\n");
    v.dispatch({ changes: { from: lineOf("![動畫]").from + 2, insert: "新" } });
    expect(built).toHaveLength(2);
    expect(dom.querySelector("svg")).toBe(built[1]);
  });

  it("影片：在那一行的開頭插入，還是同一個播放器、不釋放影片；關掉白板時才釋放；範圍用現在的位置", async () => {
    const release = vi.fn();
    const { insertAt, lineOf, dom, view: v } = open("Title\n\n![影片](media/a.mp4#t=1,2)\n", async () => ({ url: "blob:video", release }));
    await Promise.resolve();
    const player = dom.querySelector(".cm-preview-video > :first-child");
    insertAt(3, "說明\n\n");
    expect(dom.querySelector(".cm-preview-video > :first-child")).toBe(player);
    expect(dom.querySelectorAll(".cm-preview-video")).toHaveLength(1);
    expect(release).not.toHaveBeenCalled();
    click([...dom.querySelectorAll(".cm-preview-video button")].find((b) => b.textContent?.includes("清除範圍")));
    expect(lineOf("![影片]").text).toBe("![影片](media/a.mp4)");
    v.destroy();
    view = null;
    await Promise.resolve();
    expect(release).toHaveBeenCalled();
  });
});
