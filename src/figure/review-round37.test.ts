// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 37 輪審查（docs/review/mixed-shapes.md §46）：
 * 一樣的兩張圖（或兩段影片），改了、刪了第一個，第二個就拿走第一個的播放器 → 第 36 輪照「第幾個一樣的區塊」編號，
 * 第一個改了之後第二個變成第一個。改成編號跟著區塊自己的文字走（blocksField：RangeSet 照修改對應位置，
 * 範圍剛好對上、內容一樣才沿用）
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

const FIG = "![a](images/a.svg)";

function open(doc: string, media?: PreviewHandlers["media"]) {
  let n = 0;
  const handlers: PreviewHandlers = {
    resolveAsset: () => undefined,
    edit: () => undefined,
    animatedFigure: () => {
      const svg = document.createElementNS(SVG_NS, "svg") as SVGSVGElement;
      svg.dataset.n = String(n++);
      return svg;
    },
    media: media ?? (async () => null),
  };
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  view = new EditorView({ state: EditorState.create({ doc, extensions: [livePreview(handlers)] }), parent });
  const v = view;
  /** 畫面上每張動畫是哪一個播放器（建立的順序） */
  const players = () => [...v.dom.querySelectorAll(".cm-preview-figure svg")].map((s) => (s as SVGSVGElement).dataset.n);
  return { view: v, players, dom: v.dom, built: () => n };
}

describe("編號跟著區塊自己的文字走", () => {
  it("檢查者的例子：改了第一張的圖說：第一張畫新的，第二張留著自己的播放器", () => {
    const { view: v, players } = open(`${FIG}\n\n${FIG}\n`);
    v.dispatch({ changes: { from: 2, insert: "新" } });
    expect(players()).toEqual(["2", "1"]);
  });

  it("檢查者的例子：刪了第一張（整段或只刪那一行）：留下的是第二張自己的播放器", () => {
    for (const to of [(v: EditorView) => v.state.doc.line(3).from, (v: EditorView) => v.state.doc.line(1).to]) {
      const { view: v, players } = open(`${FIG}\n\n${FIG}\n`);
      v.dispatch({ changes: { from: 0, to: to(v) } });
      expect(players()).toEqual(["1"]);
      v.destroy();
      view = null;
    }
  });

  it("AI 在圖那一行的結尾接著加段落（\\n\\n 段落）：圖那一行沒變，還是同一個播放器", () => {
    const { view: v, players } = open(`Title\n\n${FIG}\n`);
    v.dispatch({ changes: { from: v.state.doc.line(3).to, insert: "\n\nAI 加在後面的段落" } });
    expect(players()).toEqual(["0"]);
  });

  it("上面插入一樣的圖：新的畫新的，原本的兩張各自留著；第二張改了，第一張不受影響", () => {
    const { view: v, players } = open(`${FIG}\n\n${FIG}\n`);
    v.dispatch({ changes: { from: 0, insert: `${FIG}\n\n` } });
    expect(players()).toEqual(["2", "0", "1"]);
    v.dispatch({ changes: { from: v.state.doc.line(5).from + 2, insert: "新" } });
    expect(players()).toEqual(["2", "0", "3"]);
  });

  it("檢查者的例子：一樣的兩段影片，改了第一段的範圍：第二段留著自己的播放器（沒有被釋放），第一段畫新的", async () => {
    const released: string[] = [];
    let count = 0;
    const media = async () => {
      const name = `video${count++}`;
      return { url: `blob:${name}`, release: () => released.push(name) };
    };
    const line = "![影片](media/a.mp4#t=1,2)";
    const { dom, view: v } = open(`${line}\n\n${line}\n`, vi.fn(media));
    await Promise.resolve();
    const [first, second] = [...dom.querySelectorAll(".cm-preview-video > :first-child")];
    const buttons = dom.querySelector(".cm-preview-video")!.querySelectorAll("button");
    ([...buttons].find((b) => b.textContent?.includes("清除範圍")) as HTMLElement).click();
    expect(v.state.doc.line(1).text).toBe("![影片](media/a.mp4)");
    const after = [...dom.querySelectorAll(".cm-preview-video > :first-child")];
    expect(after[1]).toBe(second);
    expect(after[0]).not.toBe(first);
    await Promise.resolve();
    expect(released).toEqual(["video0"]);
  });
});
