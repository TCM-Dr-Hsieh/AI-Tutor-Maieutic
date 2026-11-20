import { describe, expect, it } from "vitest";
import type { Annotations, RedPenMark } from "../session/annotations";
import { renderMarkdown } from "../lib/markdown";
import { applyRedPen, printHtml } from "./redPen";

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

describe("匯出 Markdown 的紅筆", () => {
  it("一般文字包成紅色 span，旁註寫成註腳", () => {
    const { markdown, notes } = applyRedPen("負數乘負數等於負數。", ann(mark({ quote: "等於負數", comment: "負 × 負 = 正" })), "md");
    expect(markdown).toBe(
      '負數乘負數<span style="color:#d22;text-decoration:underline wavy #d22">等於負數</span>[^rp1]。\n\n[^rp1]: 🖍 ✗ 錯誤（重大）：負 × 負 = 正\n',
    );
    expect(notes).toHaveLength(1);
  });
  it("碰到行內公式、含 Markdown 符號：不包起來，註腳放在行尾", () => {
    const md = "速度 $v = 3$ m/s 很快\n**粗體**錯了";
    const { markdown } = applyRedPen(md, ann(mark({ quote: "$v = 3$ m/s", line: 1 }), mark({ type: "underline", quote: "粗體**錯", line: 2 })), "md");
    expect(markdown.split("\n").slice(0, 2)).toEqual(["速度 $v = 3$ m/s 很快 [^rp1]", "**粗體**錯了 [^rp2]"]);
  });
  it("程式區塊、公式區塊、圖：註腳放在區塊下一行；表格放在最後一個 | 之前", () => {
    const md = ["```smiles", "CCO", "```", "$$", "x=1", "$$", "![圖](figures/a.svg)", "| a | b |", "|---|---|", "| 錯的 | 對的 |"].join("\n");
    const { markdown } = applyRedPen(
      md,
      ann(mark({ quote: "CCO", line: 2 }), mark({ quote: "x=1", line: 5 }), mark({ quote: "圖", line: 7 }), mark({ quote: "| 錯的", line: 10 })),
      "md",
    );
    const lines = markdown.split("\n");
    // 程式碼、公式區塊之後的註腳行再空一行（後面的內容照原樣另起一段；2026-11-20 第九輪審查 Q86）；圖是一般段落，不用空行
    expect(lines.slice(0, 5)).toEqual(["```smiles", "CCO", "```", "🖍 [^rp1]", ""]);
    expect(lines.slice(5, 10)).toEqual(["$$", "x=1", "$$", "🖍 [^rp2]", ""]);
    expect(lines.slice(10, 12)).toEqual(["![圖](figures/a.svg)", "🖍 [^rp3]"]);
    expect(lines[14]).toBe("| 錯的 | 對的 [^rp4] |");
  });
  it("✓ 沒有旁註就不寫註腳；找不到原文的、已略過的不匯出", () => {
    const { markdown, notes } = applyRedPen(
      "這段講得很好\n第二行",
      ann(mark({ type: "check", severity: undefined, quote: "講得很好", comment: "" }), mark({ quote: "不存在", line: 2 }), mark({ quote: "第二行", line: 2, status: "dismissed" })),
      "md",
    );
    expect(markdown).toBe('這段<span style="color:#d22">講得很好 ✓</span>\n第二行');
    expect(notes).toEqual([]);
  });
});

describe("PDF 的紅筆", () => {
  it("記號在算繪後換成紅色 HTML", () => {
    const { markdown, notes } = applyRedPen("負數乘負數等於負數", ann(mark({ type: "strike", severity: "minor", quote: "等於負數" })), "print");
    const html = printHtml(renderMarkdown(markdown));
    expect(html).toContain('<span class="pr-rp pr-rp-strike">等於負數</span><sup class="pr-rp-ref">1</sup>');
    expect(notes[0].text).toBe("🖍 ⌫ 刪除（小錯）：說明");
  });
  it("學生的白板裡如果剛好有私用區字元，先去掉（避免和記號混淆）", () => {
    const { markdown } = applyRedPen("ab", ann(), "print");
    expect(markdown).toBe("ab");
  });
});
