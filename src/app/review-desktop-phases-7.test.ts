/**
 * 桌面版加強第 1～3 階段的第七輪審查（2026-11-20）：每一條對應回歸測試（Q77～Q81）。
 * Q79、Q80 的根本解法：哪裡是圖片、連結，由 markdown-it 記下的確切位置決定（lib/markdown.ts 的 markdownSpans）。
 */
import { describe, expect, it } from "vitest";
import type { Annotations, RedPenMark } from "../session/annotations";
import { applyRedPen } from "../export/redPen";
import { transformNote } from "../export/markdown";
import { markdownSpans } from "../lib/markdown";
import { t } from "../i18n";
import { zhTW } from "../i18n/zh-TW";

const media = { exists: async (p: string) => p === "media/heart.mp4" || p === "media/real.mp4" || p === "attachments/x.mp4", url: async () => ({ url: "", release: () => undefined }) };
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

// ---------------------------------------------------------------------------
// #1（Q77）紅筆不包進圖片語法、連結網址、網址
// ---------------------------------------------------------------------------

describe("#1 紅筆與影片路徑", () => {
  it("同一個詞先出現在影片檔名：不包起來（改成註腳），匯出照常認得影片", async () => {
    const md = "![心音](media/heart.mp4) 這裡的 heart 拼錯了";
    const { markdown } = applyRedPen(md, ann(mark({ quote: "heart", line: 1 })), "md");
    expect(markdown.split("\n")[0]).toBe("![心音](media/heart.mp4) 這裡的 heart 拼錯了 [^rp1]");
    const r = await transformNote(markdown, {}, renderer, media);
    expect(r.videos.map((v) => v.from)).toEqual(["media/heart.mp4"]);
    expect(r.unconverted).toEqual([]);
  });

  it("連結的網址、<網址>、一般網址、參照式定義：都不包；連結的文字可以包", () => {
    const md = ["看 [heart 講義](figures/heart.svg) 與 <https://e.com/heart> 和 https://e.com/heart", "[ref]: media/heart.mp4"].join("\n");
    const marks = [mark({ quote: "heart", line: 1 }), mark({ quote: "heart", line: 2, comment: "" , type: "underline" })];
    const { markdown } = applyRedPen(md, ann(...marks), "md");
    const [l1, l2] = markdown.split("\n");
    // 第一個 heart 在連結文字裡（可以包）；網址都沒有被插入標記
    expect(l1).toContain('[<span style="color:#d22;text-decoration:underline wavy #d22">heart</span>[^rp1] 講義](figures/heart.svg)');
    expect(l1).toContain("<https://e.com/heart>");
    expect(l1.endsWith("https://e.com/heart")).toBe(true);
    expect(l2).toBe("[ref]: media/heart.mp4");
  });

  it("網址裡有成對的括號：靠 markdown-it 的確切位置保護（簡單的規則只看到第一個「)」）", () => {
    const { markdown } = applyRedPen("[下載](media/a(1)heart.mp4) heart", ann(mark({ quote: "heart", line: 1 })), "md");
    expect(markdown.split("\n")[0]).toBe("[下載](media/a(1)heart.mp4) heart [^rp1]");
  });

  it("圖片語法本身跨行（markdown-it 對不回位置）：靠備用規則保護", () => {
    const { markdown } = applyRedPen("![心\n音](media/heart.mp4) heart", ann(mark({ quote: "heart", line: 2 })), "md");
    expect(markdown.split("\n")[1]).toBe("音](media/heart.mp4) heart [^rp1]");
  });

  it("輸出 PDF（print）也一樣不插進路徑", () => {
    const { markdown } = applyRedPen("![心音](media/heart.mp4) heart", ann(mark({ quote: "heart", line: 1 })), "print");
    expect(markdown.split("\n")[0].startsWith("![心音](media/heart.mp4) heart")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// #2（Q78）連到這一刷圖檔、影片的連結
// ---------------------------------------------------------------------------

describe("#2 連到圖檔、影片的連結", () => {
  it("參照式共用定義：圖片轉成 images/，下載連結改連原始 SVG", async () => {
    const md = ["![圖][graph] 和 [下載原圖][graph]", "", "[graph]: figures/a.svg"].join("\n");
    const r = await transformNote(md, FIG, renderer, media);
    expect(r.text.split("\n")[0]).toBe("![圖](images/a.png) 和 [下載原圖](images/_source/a.svg)");
  });

  it("一般連結、只被連結的檔案也匯出；圖片包在連結裡也可以；外部連結不動", async () => {
    const md = ["[原圖](figures/a.svg) [下載影片](attachments/x.mp4#t=5) [外部](https://e.com/a.svg)", "", "[![圖](figures/a.svg)](figures/a.svg)"].join("\n");
    const r = await transformNote(md, FIG, renderer, media);
    expect(r.text.split("\n")).toEqual([
      "[原圖](images/_source/a.svg) [下載影片](media/x.mp4#t=5) [外部](https://e.com/a.svg)",
      "",
      "[![圖](images/a.png)](images/_source/a.svg)",
    ]);
    expect(r.files.map((f) => f.path)).toEqual(["images/a.png", "images/_source/a.svg"]);
    expect(r.videos).toEqual([
      { from: "attachments/x.mp4", to: "media/x.mp4", uses: [{ line: 0, col: 27, text: "[下載影片](media/x.mp4#t=5)", label: "下載影片", kind: "link" }] },
    ]);
  });

  it("連結的標題照留", async () => {
    const r = await transformNote('[原圖](figures/a.svg "原始 \\"SVG\\"")', FIG, renderer, media);
    expect(r.text).toBe('[原圖](images/_source/a.svg "原始 \\"SVG\\"")');
  });
});

// ---------------------------------------------------------------------------
// #3（Q79）連結標題裡的影片範例
// ---------------------------------------------------------------------------

describe("#3 連結標題裡的範例", () => {
  it("標題原樣保留，後面真正的影片換成播放連結", async () => {
    const md = '[文字](https://e.com "![範例](media/real.mp4#t=5)") 和 ![真的](media/real.mp4#t=5)';
    const r = await transformNote(md, {}, renderer, media);
    expect(r.text).toBe('[文字](https://e.com "![範例](media/real.mp4#t=5)") 和 [🎬 真的（從 0:05 開始）](media/real.mp4#t=5)');
    expect(r.videos[0].uses).toHaveLength(1);
    expect(r.unconverted).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// #4（Q80）表格不同儲存格的反引號
// ---------------------------------------------------------------------------

describe("#4 表格儲存格的反引號", () => {
  it("第一欄和第三欄各有一個反引號：中間欄的影片與圖照常轉換", async () => {
    const md = ["| 甲 | 乙 | 丙 |", "|---|---|---|", "| a`b | ![v](media/real.mp4) ![圖](figures/a.svg) | c`d |"].join("\n");
    const r = await transformNote(md, FIG, renderer, media);
    expect(r.text.split("\n")[2]).toBe("| a`b | [🎬 v](media/real.mp4) ![圖](images/a.png) | c`d |");
    expect(r.unconverted).toEqual([]);
  });

  it("同一列兩個內容相同的儲存格：兩個都轉換", async () => {
    const md = ["| 一 | 二 |", "|---|---|", "| ![v](media/real.mp4) | ![v](media/real.mp4) |"].join("\n");
    const r = await transformNote(md, {}, renderer, media);
    expect(r.text.split("\n")[2]).toBe("| [🎬 v](media/real.mp4) | [🎬 v](media/real.mp4) |");
    expect(r.videos[0].uses.map((u) => u.col)).toEqual([2, 27]);
  });

  it("markdownSpans：每個圖片、連結都對得回原文的位置", () => {
    const md = ["> 引文 ![q](media/q.mp4)", "| a`b | ![v](media/x.mp4) |", "|---|---|", "| [連結](figures/a.svg) | ![r][ref] |", "", "[ref]: media/ref.mp4"].join("\n");
    const lines = md.split("\n");
    const got = markdownSpans(md).map((s) => [s.kind, s.line, lines[s.line]?.slice(s.from, s.to)]);
    expect(got).toEqual([
      ["image", 0, "![q](media/q.mp4)"],
      ["image", 1, "![v](media/x.mp4)"],
      ["link", 3, "](figures/a.svg)"],
      ["image", 3, "![r][ref]"],
    ]);
  });
});

// ---------------------------------------------------------------------------
// #5（Q81）匯出完成畫面的文字
// ---------------------------------------------------------------------------

describe("#5 完成畫面的標題", () => {
  it("標題不再寫「影片沒有匯出」；只有複製失敗那一條說筆記改成文字", () => {
    expect(t("export.warnings", { n: 1 })).toBe("匯出完成，有 1 項要注意：");
    expect(Object.keys(zhTW)).not.toContain("export.videoWarnings");
    expect(Object.values(zhTW).some((v) => String(v).includes("影片沒有匯出"))).toBe(false);
  });
});
