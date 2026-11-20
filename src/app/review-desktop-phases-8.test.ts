/**
 * 桌面版加強第 1～3 階段的第八輪審查（2026-11-20）：每一條對應回歸測試（Q82～Q85）。
 */
import { describe, expect, it } from "vitest";
import type { Annotations, RedPenMark } from "../session/annotations";
import { applyRedPen } from "../export/redPen";
import { transformNote } from "../export/markdown";
import { exportMarkdown, type CollectedAttempt } from "../export/run";
import type { AttemptMedia } from "../export/media";
import { markdownLayout } from "../lib/markdown";
import type { Attempt, AttemptMeta } from "../session/types";

const media = { exists: async (p: string) => p === "media/a.mp4" || p === "media/real.mp4", url: async () => ({ url: "", release: () => undefined }) };
const renderer = { svgToPng: async () => new Uint8Array([1]), blockSvg: async () => null };
const FIG = { "figures/a.svg": "<svg/>" };
const TABLE_HEAD = ["| 甲 | 乙 |", "|---|---|"];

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
  const r = await exportMarkdown({
    pack: { title: "t" },
    items: [item],
    full: false,
    sink: { begin: async (x) => x, write: async (p, d) => void files.set(p, d), finish: async () => ({ location: "mem" }) },
    renderer: { svgToPng: async () => null, blockSvg: async () => null },
  });
  return { note: String(files.get("n/第 1 刷/note.md")), warnings: r.warnings };
}

// ---------------------------------------------------------------------------
// #1（Q82）紅筆碰到跨行的參照式定義
// ---------------------------------------------------------------------------

describe("#1 紅筆與跨行的參照式定義", () => {
  const md = ["看 ![心音][clip] 這段", "", "[clip]:", "  media/a.mp4"].join("\n");

  it("標記在定義的第一行或第二行：註腳都放在整個定義後面，匯出照常認得影片", async () => {
    for (const line of [3, 4]) {
      const { markdown } = applyRedPen(md, ann(mark({ quote: line === 3 ? "clip" : "media", line })), "md");
      expect(markdown.split("\n").slice(0, 5)).toEqual(["看 ![心音][clip] 這段", "", "[clip]:", "  media/a.mp4", "🖍 [^rp1]"]);
      const r = await transformNote(markdown, {}, renderer, media);
      expect(r.text.split("\n")[0]).toBe("看 [🎬 心音](media/a.mp4) 這段");
      expect(r.unconverted).toEqual([]);
    }
  });

  it("輸出 PDF（print）也一樣", () => {
    const { markdown } = applyRedPen(md, ann(mark({ quote: "clip", line: 3 })), "print");
    expect(markdown.split("\n").slice(2, 4)).toEqual(["[clip]:", "  media/a.mp4"]);
  });

  it("markdownLayout 記下定義涵蓋的行", () => {
    expect(markdownLayout(md).definitions).toEqual([[2, 4]]);
  });
});

// ---------------------------------------------------------------------------
// #2（Q83）表格裡的 \|
// ---------------------------------------------------------------------------

describe("#2 表格裡的 \\|", () => {
  it("說明寫成 A \\| B 的影片照常匯出；換上去的說明也寫成 \\|，表格不會被切開", async () => {
    const md = [...TABLE_HEAD, "| x | ![A \\| B](media/real.mp4) |"].join("\n");
    const r = await transformNote(md, {}, renderer, media);
    expect(r.text.split("\n")[2]).toBe("| x | [🎬 A \\| B](media/real.mp4) |");
    expect(r.videos.map((v) => v.from)).toEqual(["media/real.mp4"]);
    expect(r.unconverted).toEqual([]);
  });

  it("前一欄有 \\| 和同一張圖的程式碼範例：範例不動，真正的圖轉換", async () => {
    const md = [...TABLE_HEAD, "| `![圖](figures/a.svg)` \\| 範例 | ![圖](figures/a.svg) |"].join("\n");
    const r = await transformNote(md, FIG, renderer, media);
    expect(r.text.split("\n")[2]).toBe("| `![圖](figures/a.svg)` \\| 範例 | ![圖](images/a.png) |");
  });

  it("表格裡的影片複製失敗：換上去的說明也把「|」寫成 \\|", async () => {
    const r = await exportFailing([...TABLE_HEAD, "| ![A \\| B](media/a.mp4) | x |"].join("\n"));
    expect(r.note.split("\n")[2]).toBe("| 🎬 A \\| B（影片沒有匯出：磁碟空間不足） | x |");
  });

  it("引文裡的表格也對得回位置", () => {
    const md = ["> | 甲 | 乙 |", "> |---|---|", "> | a \\| b | ![v](media/x.mp4) |"].join("\n");
    const lines = md.split("\n");
    expect(markdownLayout(md).spans.map((s) => [s.line, lines[s.line]?.slice(s.from, s.to), s.inTable])).toEqual([[2, "![v](media/x.mp4)", true]]);
  });
});

// ---------------------------------------------------------------------------
// #3（Q84）只被連結用到的影片複製失敗
// ---------------------------------------------------------------------------

describe("#3 連到影片的連結：複製失敗時換成文字", () => {
  it("整個連結換成「連結文字（影片沒有匯出：原因）」", async () => {
    const r = await exportFailing("請按 [下載影片](media/a.mp4) 看");
    expect(r.note).toBe("請按 下載影片（影片沒有匯出：磁碟空間不足） 看");
    expect(r.warnings).toEqual(["n/第 1 刷：影片 a.mp4 沒有匯出（磁碟空間不足；筆記裡改成文字說明）"]);
  });

  it("同一行前面的影片先換過（長度變了）：連結的位置照樣對", async () => {
    const r = await exportFailing("![甲](media/long-video-name.mp4) 和 [下載](media/a.mp4)");
    expect(r.note).toBe("🎬 甲（影片沒有匯出：磁碟空間不足） 和 下載（影片沒有匯出：磁碟空間不足）");
  });

  it("連結文字跨行：拿掉網址、後面加上原因", async () => {
    const r = await exportFailing("[下載\n影片](media/a.mp4)");
    expect(r.note).toBe("[下載\n影片]（影片沒有匯出：磁碟空間不足）");
  });
});

// ---------------------------------------------------------------------------
// #4（Q85）路徑開頭的 ./
// ---------------------------------------------------------------------------

describe("#4 路徑開頭的 ./", () => {
  it("./figures/a.svg 就是 figures/a.svg：連結與圖片都匯出", async () => {
    const r = await transformNote("[下載原圖](./figures/a.svg) ![圖](./figures/a.svg)", FIG, renderer, media);
    expect(r.text).toBe("[下載原圖](images/_source/a.svg) ![圖](images/a.png)");
    expect(r.files.map((f) => f.path)).toEqual(["images/a.png", "images/_source/a.svg"]);
  });

  it("./media/real.mp4 和 media/real.mp4 是同一支，只複製一次", async () => {
    const r = await transformNote("![一](./media/real.mp4) ![二](media/real.mp4)", {}, renderer, media);
    expect(r.videos.map((v) => [v.from, v.to, v.uses.length])).toEqual([["media/real.mp4", "media/real.mp4", 2]]);
  });
});
