// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 35 輪審查（docs/review/mixed-shapes.md §44）：
 * 暫停動畫後在圖上方打字，動畫從頭播放 → 白板預覽的區塊原本照「內容 + 位置」判斷要不要重建，上面打一個字位置就變了。
 * 改成只比內容（eq），按鈕、點擊在那時候才找現在的位置（posAtDOM：currentBlock）。影片、句中公式也是
 */
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { livePreview, type PreviewHandlers } from "../editor/livePreview";

const SVG_NS = "http://www.w3.org/2000/svg";
let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
  document.body.innerHTML = "";
});

function open(doc: string) {
  const calls: string[] = [];
  const built: SVGSVGElement[] = [];
  const handlers: PreviewHandlers = {
    resolveAsset: () => undefined,
    edit: (kind, from, to, content) => calls.push(`edit ${kind} ${from}-${to} ${content}`),
    figureActions: () => ["crop"],
    figureAction: (action, from, to, path) => calls.push(`${action} ${from}-${to} ${path}`),
    animatedFigure: (path) => {
      const svg = document.createElementNS(SVG_NS, "svg") as SVGSVGElement;
      svg.dataset.path = path;
      built.push(svg);
      return svg;
    },
    media: async () => null,
  };
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  view = new EditorView({ state: EditorState.create({ doc, extensions: [livePreview(handlers)] }), parent });
  const v = view;
  const type = (from: number, insert: string) => v.dispatch({ changes: { from, insert } });
  const line = (n: number) => `${v.state.doc.line(n).from}-${v.state.doc.line(n).to}`;
  return { view: v, calls, built, type, line, dom: v.dom };
}

const click = (el: Element | null | undefined) => (el as HTMLElement).click();

describe("白板預覽：上面打字時不重建區塊", () => {
  it("檢查者的例子：暫停的動畫，在圖上方打字：還是同一個播放器（狀態留著）；下面打字也是", () => {
    const { built, type, dom, view: v } = open("Title\n\n![動畫](images/a.svg)\n\nbelow");
    expect(built).toHaveLength(1);
    const player = dom.querySelector("svg");
    type(0, "x");
    type(v.state.doc.length, "y");
    expect(built).toHaveLength(1);
    expect(dom.querySelector("svg")).toBe(player);
  });

  it("圖的那一行改了（圖說、路徑）才重建", () => {
    const { built, view: v } = open("Title\n\n![動畫](images/a.svg)\n");
    const line = v.state.doc.line(3);
    v.dispatch({ changes: { from: line.from + 2, insert: "新" } });
    expect(built).toHaveLength(2);
  });

  it("上面打字後，按鈕用現在的位置：編輯、裁切、點圖把游標移過去", () => {
    const { calls, type, line, dom, view: v } = open("Title\n\n![動畫](images/a.svg)\n");
    type(0, "ABC ");
    for (const b of dom.querySelectorAll(".cm-preview-actions button")) click(b);
    expect(calls).toEqual([`edit figure ${line(3)} 動畫`, `crop ${line(3)} images/a.svg`]);
    click(dom.querySelector(".cm-preview-figure .cm-preview-body"));
    expect(v.state.selection.main.anchor).toBe(v.state.doc.line(3).from);
  });

  it("一樣的兩張圖：各自的按鈕改各自的那一行", () => {
    const { calls, type, line, dom } = open("![a](images/a.svg)\n\n![a](images/a.svg)\n");
    type(0, "x\n");
    const edits = dom.querySelectorAll(".cm-preview-figure button.cm-preview-edit:first-child");
    click(edits[1]);
    click(edits[0]);
    expect(calls).toEqual([`edit figure ${line(4)} a`, `edit figure ${line(2)} a`]);
  });

  it("影片：上面打字不重建；編輯、清除範圍改現在的那一行", () => {
    const { calls, type, line, dom, view: v } = open("Title\n\n![影片](media/a.mp4#t=1,2)\n");
    const video = dom.querySelector(".cm-preview-video");
    type(0, "ABC ");
    expect(dom.querySelector(".cm-preview-video")).toBe(video);
    click(dom.querySelector(".cm-preview-video button.cm-preview-edit"));
    expect(calls).toEqual([`edit video ${line(3)} 影片`]);
    click([...dom.querySelectorAll(".cm-preview-video button")].find((b) => b.textContent?.includes("清除範圍")));
    expect(v.state.doc.line(3).text).toBe("![影片](media/a.mp4)");
  });

  it("句中公式：前面打字不重新排版，點下去用現在的位置", () => {
    const { calls, type, dom } = open("Title $x^2$ ok\n");
    const math = dom.querySelector(".cm-inline-math");
    type(0, "ABC ");
    expect(dom.querySelector(".cm-inline-math")).toBe(math);
    click(math);
    expect(calls).toEqual(["edit inline-math 10-15 x^2"]);
  });
});
