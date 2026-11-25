/** 白板一鍵複製（SPEC §11，2026-11-25）：Markdown 照原文、圖片影片 PDF 換成說明；純文字拿掉 Markdown 的效果。 */
import { describe, expect, it } from "vitest";
import { boardMarkdownForCopy, boardPlainText } from "./boardCopy";

const BOARD = [
  "## 光合作用",
  "",
  "**光反應**在類囊體膜上進行，產生 *ATP* 和 $\\mathrm{NADPH}$。",
  "",
  "- 第一點",
  "- 第二點",
  "  - 巢狀",
  "",
  "1. 甲",
  "2. 乙",
  "",
  "![光合作用示意](figures/fig-1.svg)",
  "",
  "![講解](media/a.mp4#t=80,120)",
  "",
  '![線上](https://www.youtube.com/watch?v=abc "t=10,20")',
  "",
  "見 [講義第 3 頁](documents/abc.pdf#page=3) 與 [維基百科](https://zh.wikipedia.org)，或 https://example.com/x。",
  "",
  "| 階段 | 位置 |",
  "|---|---|",
  "| 光反應 | 類囊體 |",
  "| 碳反應 | ![圖](figures/b.svg) |",
  "",
  "$$",
  "6CO_2 + 6H_2O \\to C_6H_{12}O_6",
  "$$",
  "",
  "```python",
  'print("**不是粗體**")',
  "```",
  "",
  "> 引文",
  "",
  "---",
  "結尾 \\*不是斜體\\*",
].join("\n");

describe("白板一鍵複製：Markdown", () => {
  it("原文照舊（含 ** ## 符號），圖片、影片、PDF 換成一行說明；一般連結不動", () => {
    const out = boardMarkdownForCopy(BOARD);
    expect(out).toContain("## 光合作用");
    expect(out).toContain("**光反應**在類囊體膜上進行，產生 *ATP* 和 $\\mathrm{NADPH}$。");
    expect(out).toContain("〔圖：光合作用示意〕");
    expect(out).toContain("〔影片：講解〕");
    expect(out).toContain("〔影片：線上〕");
    expect(out).toContain("見 〔PDF：講義第 3 頁〕 與 [維基百科](https://zh.wikipedia.org)");
    expect(out).not.toMatch(/figures\/|media\/|documents\/|youtube/);
    expect(out).toContain("| 碳反應 | 〔圖：圖〕 |");
    expect(out).toContain('print("**不是粗體**")');
    // 只換這幾處，其他每一行都和原文一樣
    expect(out.split("\n")).toHaveLength(BOARD.split("\n").length);
  });

  it("程式碼裡的圖片語法不換（不是圖片）", () => {
    const src = "```\n![不是圖](figures/x.svg)\n```";
    expect(boardMarkdownForCopy(src)).toBe(src);
  });

  it("跨行的圖片、引文裡跨行的圖片、用圖片當封面的 PDF 連結、跨行的 PDF 連結也換成一行說明（複查）", () => {
    const src = [
      "前文",
      "![第一行",
      "第二行](figures/a.svg) 後文",
      "",
      "見 [![封面圖](figures/cover.svg)](documents/abc.pdf) 與 [![講解](media/a.mp4)](https://example.com)",
      "",
      "> 引文 ![說明",
      "> 續行](figures/b.svg) 結尾",
      "",
      "[講義",
      "第 3 頁](documents/abc.pdf#page=3)",
      "",
      "![講解",
      "影片](media/a.mp4#t=80,120)",
    ].join("\n");
    const out = boardMarkdownForCopy(src);
    expect(out).toBe(
      ["前文", "〔圖：第一行 第二行〕 後文", "", "見 〔PDF：封面圖〕 與 [〔影片：講解〕](https://example.com)", "", "> 引文 〔圖：說明 續行〕 結尾", "", "〔PDF：講義 第 3 頁〕", "", "〔影片：講解 影片〕"].join("\n"),
    );
    expect(out).not.toMatch(/figures\/|media\/|documents\//);
    // 純文字本來就對
    expect(boardPlainText(src)).toContain("〔圖：第一行 第二行〕 後文");
    expect(boardPlainText(src)).toContain("見 〔PDF：封面圖〕");
  });

  it("PDF 的路徑放在下一行：說明照樣用連結文字（第二輪複查：原本變成檔名）", () => {
    const src = ["見 [酸鹼滴定講義](", "documents/titration.pdf) 後文", "", "> [講義](", "> documents/abc.pdf#page=3)"].join("\n");
    const out = boardMarkdownForCopy(src);
    expect(out).toBe(["見 〔PDF：酸鹼滴定講義〕 後文", "", "> 〔PDF：講義〕"].join("\n"));
    expect(boardPlainText(src)).toContain("見 〔PDF：酸鹼滴定講義〕 後文");
  });
});

describe("白板一鍵複製：純文字", () => {
  const out = boardPlainText(BOARD);
  it("標題、粗體、斜體只留文字；數學式留 LaTeX 原文（去掉 $）；跳脫字元還原", () => {
    expect(out).toContain("光合作用\n\n光反應在類囊體膜上進行，產生 ATP 和 \\mathrm{NADPH}。");
    // 程式碼區塊以外沒有 Markdown 符號
    expect(out.replace('print("**不是粗體**")', "")).not.toMatch(/\*\*|##|\$/);
    expect(out).toContain("結尾 *不是斜體*");
    expect(out).toContain("6CO_2 + 6H_2O \\to C_6H_{12}O_6");
  });

  it("清單保留項目符號與編號（巢狀縮排），項目之間不空行", () => {
    expect(out).toContain("• 第一點\n• 第二點\n  • 巢狀");
    expect(out).toContain("1. 甲\n2. 乙");
  });

  it("表格轉成 Tab 分隔；圖片、影片、PDF 換成說明；一般連結寫成「文字（網址）」，自動連結不重複", () => {
    expect(out).toContain("階段\t位置\n光反應\t類囊體\n碳反應\t〔圖：圖〕");
    expect(out).toContain("〔圖：光合作用示意〕");
    expect(out).toContain("〔影片：講解〕");
    expect(out).toContain("見 〔PDF：講義第 3 頁〕 與 維基百科（https://zh.wikipedia.org），或 https://example.com/x。");
  });

  it("程式碼留原文；分隔線；引文只留文字", () => {
    expect(out).toContain('print("**不是粗體**")');
    expect(out).toContain("———");
    expect(out).toContain("\n\n引文\n\n");
  });
});
