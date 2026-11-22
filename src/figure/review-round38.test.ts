// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 38 輪審查（docs/review/mixed-shapes.md §47）：
 * AI 一次改了動畫（影片）前後的兩行說明，中間的播放器重建、從頭播放；復原、重做也是 →
 * 白板的 replaceAll 原本把「第一個不同的字到最後一個不同的字」整段換掉，中間沒動的圖也算被換掉。
 * 改成照行比對，只換真正不同的那幾行（lineChanges）
 */
import { diffArrays } from "diff";
import { afterEach, describe, expect, it } from "vitest";
import { BoardController } from "../editor/board";
import { lineChanges, type TextChange } from "../lib/lineOps";

const SVG_NS = "http://www.w3.org/2000/svg";
/** 照 CodeMirror 的規則套用：位置都是修改前的；同一個位置的照陣列的順序 */
const apply = (text: string, changes: TextChange[]) =>
  changes
    .map((c, i) => ({ c, i }))
    .sort((x, y) => y.c.from - x.c.from || y.i - x.i)
    .reduce((s, { c }) => s.slice(0, c.from) + c.insert + s.slice(c.to), text);

/** 修改有沒有碰到沒動的行（修改的範圍蓋到那一行裡面；插在行首不算） */
function touchesUnchanged(before: string, after: string, changes: TextChange[]): boolean {
  const lines = before.split("\n");
  const starts: number[] = [];
  let pos = 0;
  for (const l of lines) (starts.push(pos), (pos += l.length + 1));
  let i = 0;
  for (const part of diffArrays(lines, after.replace(/\r\n?/g, "\n").split("\n"))) {
    if (part.added) continue;
    if (!part.removed)
      for (let k = i; k < i + part.value.length; k++) {
        const [s, e] = [starts[k], starts[k] + lines[k].length];
        if (changes.some((c) => c.from < e && c.to > s)) return true;
      }
    i += part.value.length;
  }
  return false;
}

describe("lineChanges：只換真正不同的那幾行", () => {
  it("檢查者的例子：改了圖前後的兩行說明：兩個修改，都沒碰到圖那一行", () => {
    const before = "說明一\n\n![動畫](images/a.svg)\n\n說明二\n";
    const after = "說明一（改過）\n\n![動畫](images/a.svg)\n\n說明二（改過）\n";
    const changes = lineChanges(before, after);
    expect(changes).toEqual([
      { from: 3, to: 3, insert: "（改過）" },
      { from: 29, to: 29, insert: "（改過）" },
    ]);
    expect(apply(before, changes)).toBe(after);
  });

  it("加在開頭、中間、最後，刪掉開頭、中間、最後、全部，從空的開始，CRLF", () => {
    const cases: Array<[string, string]> = [
      ["a\nb\n", "x\na\nb\n"],
      ["a\nb\n", "a\nx\nb\n"],
      ["a\nb", "a\nb\nx"],
      ["a\nb\nc", "b\nc"],
      ["a\nb\nc", "a\nc"],
      ["a\nb\nc", "a\nb"],
      ["a\nb", ""],
      ["", "a\nb"],
      ["a\nb", "a\r\nx\r\nb"],
      ["a\n\nb\n\n", "a\n\nc\n\n"],
      // 前後一樣的字重疊（aa → aaa）：去掉的不能比這一段長
      ["aa", "aaa"],
      ["ab\nx", "abab\nx"],
      ["xyx", "xyxyx"],
    ];
    for (const [before, after] of cases) {
      const changes = lineChanges(before, after);
      expect(apply(before, changes), JSON.stringify([before, after])).toBe(after.replace(/\r\n?/g, "\n"));
      expect(touchesUnchanged(before, after, changes)).toBe(false);
    }
    expect(lineChanges("a\nb", "a\nb")).toEqual([]);
  });

  it("隨機的修改（2,000 次）：套用後一定是新的內容，也不碰沒動的行", () => {
    let seed = 7;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    const pool = ["a", "b", "", "![x](images/x.svg)", "c d", "$$", "x"];
    const doc = () => Array.from({ length: rand(8) }, () => pool[rand(pool.length)]).join("\n") + (rand(2) ? "\n" : "");
    for (let k = 0; k < 2000; k++) {
      const before = doc();
      const lines = before.split("\n");
      for (let m = rand(4); m > 0; m--) {
        const at = rand(lines.length + 1);
        const op = rand(3);
        if (op === 0) lines.splice(at, 0, pool[rand(pool.length)]);
        else if (op === 1 && lines.length) lines.splice(Math.min(at, lines.length - 1), 1);
        else if (lines.length) lines[Math.min(at, lines.length - 1)] += "!";
      }
      const after = lines.join("\n");
      const changes = lineChanges(before, after);
      expect(apply(before, changes), JSON.stringify([before, after])).toBe(after);
      expect(touchesUnchanged(before, after, changes), JSON.stringify([before, after])).toBe(false);
      for (let c = 1; c < changes.length; c++) expect(changes[c].from).toBeGreaterThan(changes[c - 1].to);
    }
  });
});

describe("白板：AI 改了播放器前後的內容，播放器留著", () => {
  let board: BoardController | null = null;
  afterEach(() => {
    board?.destroy();
    board = null;
    document.body.innerHTML = "";
  });

  function open(initialText: string) {
    const built: SVGSVGElement[] = [];
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    board = new BoardController({
      parent,
      initialText,
      checkpoints: [],
      handlers: {
        resolveAsset: () => undefined,
        edit: () => undefined,
        animatedFigure: () => {
          const svg = document.createElementNS(SVG_NS, "svg") as SVGSVGElement;
          built.push(svg);
          return svg;
        },
        media: async () => null,
      },
      onChange: () => undefined,
    });
    return { board, built, parent };
  }

  it("檢查者的例子：改了動畫、影片前後的說明，復原、重做：都是同一個播放器", () => {
    const before = "說明一\n\n![動畫](images/a.svg)\n\n說明二\n\n![影片](media/a.mp4#t=1,2)\n\n說明三\n";
    const { board: b, built, parent } = open(before);
    const video = parent.querySelector(".cm-preview-video > :first-child");
    const after = before.replace(/說明(.)/g, "說明$1（改過）");
    b.replaceAll(after, "agent", "改說明");
    b.undo();
    b.redo();
    expect(b.getText()).toBe(after);
    expect(built).toHaveLength(1);
    expect(parent.querySelector("svg")).toBe(built[0]);
    expect(parent.querySelector(".cm-preview-video > :first-child")).toBe(video);
  });

  it("逐行來源照舊：改過的行是 AI 的，沒動的照原本的", () => {
    const { board: b } = open("說明一\n\n![動畫](images/a.svg)\n");
    b.replaceAll("說明一（改過）\n\n![動畫](images/a.svg)\n", "agent", "改說明");
    expect(b.currentBlame().map((l) => l.source)).toEqual(["agent", "import", "import", "import"]);
  });
});
