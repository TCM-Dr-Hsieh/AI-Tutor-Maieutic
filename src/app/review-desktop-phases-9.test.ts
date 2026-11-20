/**
 * 桌面版加強第 1～3 階段的第九輪審查（2026-11-20）：每一條對應回歸測試（Q86～Q89）。
 */
import { describe, expect, it } from "vitest";
import type { Annotations, RedPenMark } from "../session/annotations";
import { applyRedPen } from "../export/redPen";
import { transformNote } from "../export/markdown";
import { exportMarkdown, type CollectedAttempt } from "../export/run";
import type { AttemptMedia } from "../export/media";
import { markdownLayout, renderMarkdown } from "../lib/markdown";
import type { Attempt, AttemptMeta } from "../session/types";

const media = { exists: async (p: string) => ["media/a.mp4", "media/b.mp4", "media/real.mp4"].includes(p), url: async () => ({ url: "", release: () => undefined }) };
const renderer = { svgToPng: async () => new Uint8Array([1]), blockSvg: async () => null };
const FIG = { "figures/a.svg": "<svg/>" };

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

/** 匯出一刷：影片複製一律失敗（磁碟空間不足） */
async function exportFailing(markdown: string) {
  const failing: AttemptMedia = {
    exists: async () => true,
    url: async () => ({ url: "", release: () => undefined }),
    blob: async () => {
      throw new Error("磁碟空間不足");
    },
  };
  const item: CollectedAttempt = {
    unit: { session: { kind: "notes", node: "n" }, dirs: ["n"], crumbs: ["n"] },
    meta: { id: "1", name: "第 1 刷", createdAt: "2026-11-20T00:00:00Z" } as AttemptMeta,
    attempt: { markdown, figures: {}, chat: [], checkpoints: [] } as unknown as Attempt,
    records: [],
    media: failing,
  };
  const files = new Map<string, unknown>();
  await exportMarkdown({
    pack: { title: "t" },
    items: [item],
    full: false,
    sink: { begin: async (x) => x, write: async (p, d) => void files.set(p, d), finish: async () => ({ location: "mem" }) },
    renderer: { svgToPng: async () => null, blockSvg: async () => null },
  });
  return String(files.get("n/第 1 刷/note.md"));
}
const NOTE = "（影片沒有匯出：磁碟空間不足）";

// ---------------------------------------------------------------------------
// #1（Q86）紅筆另起一行的註腳不會吃掉後面的內容
// ---------------------------------------------------------------------------

describe("#1 紅筆另起一行的註腳", () => {
  it("兩個參照式定義緊接在一起：第二個仍然是定義，兩支影片都匯出", async () => {
    const md = ["![甲][a] ![乙][b]", "", "[a]: media/a.mp4", "[b]: media/b.mp4"].join("\n");
    const { markdown } = applyRedPen(md, ann(mark({ quote: "media", line: 3 })), "md");
    expect(markdown.split("\n").slice(2, 6)).toEqual(["[a]: media/a.mp4", "🖍 [^rp1]", "", "[b]: media/b.mp4"]);
    const r = await transformNote(markdown, {}, renderer, media);
    expect(r.text.split("\n")[0]).toBe("[🎬 甲](media/a.mp4) [🎬 乙](media/b.mp4)");
    expect(r.unconverted).toEqual([]);
  });

  it("程式碼區塊後面的分隔線 --- 不會變成標題", () => {
    const { markdown } = applyRedPen(["```", "x", "```", "---", "後文"].join("\n"), ann(mark({ quote: "x", line: 2 })), "md");
    const html = renderMarkdown(markdown);
    expect(html).toContain("<hr>");
    expect(html).not.toContain("<h2>");
  });

  it("引文裡的程式碼區塊：註腳行留在同一個引文裡，不會切成兩段", () => {
    const md = ["> ```", "> x", "> ```", "> 後文"].join("\n");
    const { markdown } = applyRedPen(md, ann(mark({ quote: "x", line: 2 })), "md");
    expect(markdown.split("\n").slice(0, 6)).toEqual(["> ```", "> x", "> ```", "> 🖍 [^rp1]", ">", "> 後文"]);
    expect(renderMarkdown(markdown).match(/<blockquote>/g)).toHaveLength(1);
  });

  it("輸出 PDF（print）也一樣", () => {
    const { markdown } = applyRedPen(["[a]: media/a.mp4", "[b]: media/b.mp4"].join("\n"), ann(mark({ quote: "media", line: 1 })), "print");
    expect(markdown.split("\n")[2]).toBe("");
    expect(markdown.split("\n")[3]).toBe("[b]: media/b.mp4");
  });
});

// ---------------------------------------------------------------------------
// #2（Q87）CRLF 換行
// ---------------------------------------------------------------------------

describe("#2 CRLF 換行", () => {
  it("表格裡的影片與圖檔照常匯出（換行統一成 LF）", async () => {
    const md = ["| 甲 | 乙 |", "|---|---|", "| ![v](media/real.mp4) | ![圖](figures/a.svg) |"].join("\r\n");
    const r = await transformNote(md, FIG, renderer, media);
    expect(r.text.split("\n")[2]).toBe("| [🎬 v](media/real.mp4) | ![圖](images/a.png) |");
    expect(r.text).not.toContain("\r");
    expect(r.videos.map((v) => v.from)).toEqual(["media/real.mp4"]);
    expect(r.unconverted).toEqual([]);
  });

  it("markdownLayout 與紅筆也一樣", () => {
    const md = ["> | a | b |", "> |---|---|", "> | x | ![v](media/x.mp4) |"].join("\r\n");
    const lines = md.replace(/\r\n/g, "\n").split("\n");
    expect(markdownLayout(md).spans.map((s) => lines[s.line]?.slice(s.from, s.to))).toEqual(["![v](media/x.mp4)"]);
    const { markdown } = applyRedPen("第一行\r\n第二行錯了", ann(mark({ quote: "錯了", line: 2 })), "md");
    expect(markdown.split("\n")[1]).toBe('第二行<span style="color:#d22;text-decoration:underline wavy #d22">錯了</span>[^rp1]');
    expect(markdown).not.toContain("\r");
  });
});

// ---------------------------------------------------------------------------
// #3（Q88）寫在連結文字裡的影片
// ---------------------------------------------------------------------------

describe("#3 連結文字裡的影片", () => {
  it("外層下載連結保持有效：裡面的影片寫成「🎬 說明」，影片照常複製", async () => {
    const r = await transformNote("[![影片](media/real.mp4)](https://e.com/dl.zip)", {}, renderer, media);
    expect(r.text).toBe("[🎬 影片](https://e.com/dl.zip)");
    expect(r.videos.map((v) => v.from)).toEqual(["media/real.mp4"]);
    expect(renderMarkdown(r.text).match(/<a /g)).toHaveLength(1);
  });

  it("外層連到同一支影片：外層就是播放連結", async () => {
    const r = await transformNote("[![影片](media/real.mp4#t=5)](media/real.mp4#t=5)", {}, renderer, media);
    expect(r.text).toBe("[🎬 影片（從 0:05 開始）](media/real.mp4#t=5)");
  });

  it("複製失敗：同一支影片只寫一次原因；不同影片各自寫；外層是一般連結時，連結照留", async () => {
    expect(await exportFailing("[![影片](media/a.mp4)](media/a.mp4)")).toBe(`🎬 影片${NOTE}`);
    expect(await exportFailing("[![甲](media/b.mp4)](media/a.mp4)")).toBe(`🎬 甲${NOTE}${NOTE}`);
    expect(await exportFailing("[![甲](media/a.mp4)](https://e.com)")).toBe(`[🎬 甲${NOTE}](https://e.com)`);
  });
});

// ---------------------------------------------------------------------------
// #4（Q89）紅筆在表格的列（markdown-it 判斷）
// ---------------------------------------------------------------------------

describe("#4 紅筆與表格的列", () => {
  it("引文裡的表格：編號放進最後一格", () => {
    const md = ["> | a | b |", "> |---|---|", "> | 錯的 | 對的 |"].join("\n");
    const { markdown } = applyRedPen(md, ann(mark({ quote: "| 錯的", line: 3 })), "md");
    expect(markdown.split("\n")[2]).toBe("> | 錯的 | 對的 [^rp1] |");
    // App 的 Markdown 不算繪註腳（匯出的檔案在別的編輯器裡才算繪）：確認編號在最後一格裡
    expect(renderMarkdown(markdown)).toContain("<td>對的 [^rp1]</td>");
  });

  it("沒有外框 | 的表格：接在最後一格後面", () => {
    const md = ["a | b", "--|--", "錯的 | 對的"].join("\n");
    const { markdown } = applyRedPen(md, ann(mark({ quote: "錯的 |", line: 3 })), "md");
    expect(markdown.split("\n")[2]).toBe("錯的 | 對的 [^rp1]");
  });

  it("標記在分隔列：不包起來（表格不會失效），編號放到表頭那一列", () => {
    const md = ["| a | b |", "|---|---|", "| 1 | 2 |"].join("\n");
    const { markdown } = applyRedPen(md, ann(mark({ quote: "---", line: 2 })), "md");
    expect(markdown.split("\n").slice(0, 2)).toEqual(["| a | b [^rp1] |", "|---|---|"]);
    expect(renderMarkdown(markdown)).toContain("<table>");
  });
});
