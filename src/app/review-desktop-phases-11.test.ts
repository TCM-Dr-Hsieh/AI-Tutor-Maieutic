// @vitest-environment jsdom
/**
 * 桌面版加強第 1～3 階段的第十一輪審查（2026-11-20）：每一條對應回歸測試（Q94～Q97）。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import VideoDialog, { type WhiteboardVideo } from "../components/VideoDialog";
import type { Annotations, RedPenMark } from "../session/annotations";
import { applyRedPen } from "../export/redPen";
import { transformNote } from "../export/markdown";
import { parseVideoLine, videoLine, type VideoRef } from "../figure/video";
import { renderMarkdown } from "../lib/markdown";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host.remove();
});

const media = { exists: async (p: string) => p === "media/real.mp4", url: async () => ({ url: "", release: () => undefined }) };
const renderer = { svgToPng: async () => new Uint8Array([1]), blockSvg: async () => null };

let n = 0;
const mark = (p: Partial<RedPenMark>): RedPenMark => ({
  id: `m${++n}`,
  type: "cross",
  severity: "major",
  quote: "",
  line: 1,
  comment: "說明",
  suggestion: null,
  by: "agent",
  runId: "r",
  createdAt: "t",
  status: "active",
  ...p,
});
const ann = (...marks: RedPenMark[]): Annotations => ({ version: 1, marks, runs: [] });

// ---------------------------------------------------------------------------
// #1（Q94）網址含「)」、空白的線上影片寫進白板
// ---------------------------------------------------------------------------

describe("#1 寫進白板的線上影片網址", () => {
  const URL_RAW = "https://example.test/1)%20Homework.mp4";

  it("影片視窗存檔後寫進白板：仍是一支完整的影片（白板顯示影片卡片），讀回來是原本的網址", async () => {
    const source: WhiteboardVideo = { media: async () => null, importFile: async () => "media/x.mp4" };
    const saved: VideoRef[] = [];
    await act(async () => root!.render(createElement(VideoDialog, { source, onSave: (r) => void saved.push(r), onClose: () => undefined })));
    const tab = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("線上影片網址"))!;
    await act(async () => void tab.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const input = document.querySelector<HTMLInputElement>("input.full")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, URL_RAW);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const save = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("完成並存檔"))!;
    await act(async () => void save.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const line = videoLine({ ...saved[0], caption: "作業" });
    expect(line).toBe("![作業](https://example.test/1%29%20Homework.mp4)");
    const html = renderMarkdown(line);
    expect(html).toContain("wb-video-slot");
    expect(html).not.toContain("<img");
    expect(parseVideoLine(line)?.online).toBe(true);
  });

  it("網址含空白：寫進白板時編碼；匯出的連結也完整", async () => {
    const line = videoLine({ caption: "作業", src: "https://example.test/my clip (1).mp4", online: true, start: 5 });
    expect(line).toBe('![作業](https://example.test/my%20clip%20%281%29.mp4 "t=5")');
    expect(renderMarkdown(line)).toContain("wb-video-slot");
    const r = await transformNote(line, {}, renderer, media);
    expect(r.text).toBe("[🎬 作業（從 0:05 開始）](https://example.test/my%20clip%20%281%29.mp4#t=5)");
  });
});

// ---------------------------------------------------------------------------
// #2（Q95）文末沒有結尾圍欄的程式碼區塊
// ---------------------------------------------------------------------------

describe("#2 文末沒關的程式碼區塊", () => {
  it("標記在程式碼裡：先補上結尾圍欄，註腳行與註腳內容都在程式碼外面", () => {
    const { markdown } = applyRedPen(["說明", "", "```python", "print(7)"].join("\n"), ann(mark({ quote: "print(7)", line: 4 })), "md");
    expect(markdown.split("\n").slice(0, 6)).toEqual(["說明", "", "```python", "print(7)", "```", "🖍 [^rp1]"]);
    expect(renderMarkdown(markdown)).toContain('<pre><code class="language-python">print(7)\n</code></pre>');
  });

  it("標記在別處、只有註腳內容加在最後：一樣先補上結尾", () => {
    const { markdown } = applyRedPen(["錯的說明", "", "```", "code"].join("\n"), ann(mark({ quote: "錯的" })), "md");
    expect(markdown.split("\n").slice(2, 6)).toEqual(["```", "code", "```", ""]);
  });

  it("引文裡的區塊：結尾圍欄也加上「> 」；本來就有結尾的不動", () => {
    const quoted = applyRedPen(["> ```", "> code"].join("\n"), ann(mark({ quote: "code", line: 2 })), "md").markdown;
    expect(quoted.split("\n").slice(0, 4)).toEqual(["> ```", "> code", "> ```", "> 🖍 [^rp1]"]);
    const closed = applyRedPen(["```", "code", "```"].join("\n"), ann(mark({ quote: "code", line: 2 })), "md").markdown;
    expect(closed.split("\n").slice(0, 4)).toEqual(["```", "code", "```", "🖍 [^rp1]"]);
  });

  it("輸出 PDF（print）也一樣", () => {
    const { markdown } = applyRedPen(["```", "code"].join("\n"), ann(mark({ quote: "code", line: 2 })), "print");
    expect(markdown.split("\n")[2]).toBe("```");
  });
});

// ---------------------------------------------------------------------------
// #3（Q96）影片連結的起訖
// ---------------------------------------------------------------------------

describe("#3 影片連結的起訖", () => {
  it("本機：外層明寫 #t=0（從頭播）照外層的", async () => {
    const r = await transformNote("[![選段](media/real.mp4#t=5,20)](media/real.mp4#t=0)", {}, renderer, media);
    expect(r.text).toBe("[🎬 選段（0:05–0:20）](media/real.mp4)");
  });

  it("線上：外層連到同一支、自己沒寫時間，帶上裡面那支的起訖", async () => {
    const mp4 = await transformNote("[![選段](https://cdn.example.com/a.mp4#t=5,20)](https://cdn.example.com/a.mp4)", {}, renderer, media);
    expect(mp4.text).toBe("[🎬 選段（0:05–0:20）](https://cdn.example.com/a.mp4#t=5,20)");
    const yt = await transformNote("[![選段](https://youtu.be/abc12345678?t=5)](https://youtu.be/abc12345678)", {}, renderer, media);
    expect(yt.text).toBe("[🎬 選段（從 0:05 開始）](https://youtu.be/abc12345678?t=5s)");
  });

  it("線上：外層自己寫了時間（就算是 0）、或連到別支：照原樣", async () => {
    expect((await transformNote("[![選段](https://cdn.example.com/a.mp4#t=5,20)](https://cdn.example.com/a.mp4#t=0)", {}, renderer, media)).text).toBe(
      "[🎬 選段（0:05–0:20）](https://cdn.example.com/a.mp4#t=0)",
    );
    expect((await transformNote("[![選段](https://cdn.example.com/a.mp4#t=5,20)](https://cdn.example.com/b.mp4)", {}, renderer, media)).text).toBe(
      "[🎬 選段（0:05–0:20）](https://cdn.example.com/b.mp4)",
    );
  });
});

// ---------------------------------------------------------------------------
// #4（Q97）直接標紅表格多寫的欄位
// ---------------------------------------------------------------------------

describe("#4 表格多寫的欄位", () => {
  const md = ["| a | b |", "|---|---|", "| 錯的 | 對的 | 草稿 |"].join("\n");

  it("不包起來，編號放進最後一個會顯示的格子，算繪後看得到", () => {
    const { markdown } = applyRedPen(md, ann(mark({ quote: "草稿", line: 3 })), "md");
    expect(markdown.split("\n")[2]).toBe("| 錯的 | 對的 [^rp1] | 草稿 |");
    expect(renderMarkdown(markdown)).toContain("<td>對的 [^rp1]</td>");
  });

  it("會顯示的格子裡照常包起來；輸出 PDF（print）也一樣", () => {
    const shown = applyRedPen(md, ann(mark({ quote: "錯的", line: 3 })), "md").markdown;
    expect(shown.split("\n")[2]).toContain('<span style="color:#d22;text-decoration:underline wavy #d22">錯的</span>[^rp1]');
    const printed = applyRedPen(md, ann(mark({ quote: "草稿", line: 3 })), "print").markdown;
    // 編號（PDF 用的記號）在第二格；多寫的「草稿」沒有被包起來
    expect(printed.split("\n")[2]).toMatch(/^\| 錯的 \| 對的 .+1.+ \| 草稿 \|$/u);
  });
});
