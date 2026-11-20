/**
 * 桌面版加強第 1～3 階段的第十輪審查（2026-11-20）：每一條對應回歸測試（Q90～Q93）。
 */
import { describe, expect, it } from "vitest";
import type { Annotations, RedPenMark } from "../session/annotations";
import { applyRedPen } from "../export/redPen";
import { transformNote } from "../export/markdown";
import { renderMarkdown } from "../lib/markdown";

const media = { exists: async (p: string) => ["media/real.mp4", "media/other.mp4"].includes(p), url: async () => ({ url: "", release: () => undefined }) };
const renderer = { svgToPng: async () => new Uint8Array([1]), blockSvg: async () => null };
const STYLE = "color:#d22;text-decoration:underline wavy #d22";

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
// #1（Q90）網址裡的括號、空白
// ---------------------------------------------------------------------------

describe("#1 匯出連結的網址", () => {
  it("線上 MP4 網址的 %29 不會讓連結提早結束", async () => {
    const r = await transformNote("![講解](https://example.test/clip%29.mp4)", {}, renderer, media);
    expect(r.text).toBe("[🎬 講解](https://example.test/clip%29.mp4)");
    expect(renderMarkdown(r.text)).toContain('href="https://example.test/clip%29.mp4"');
  });

  it("括號與空白都編碼回去，起點照樣帶上", async () => {
    const r = await transformNote('![講解](https://example.test/a%20(b).mp4 "t=5")', {}, renderer, media);
    expect(r.text).toBe("[🎬 講解（從 0:05 開始）](https://example.test/a%20%28b%29.mp4#t=5)");
  });
});

// ---------------------------------------------------------------------------
// #2（Q91）縮排程式碼的紅筆註腳
// ---------------------------------------------------------------------------

describe("#2 縮排程式碼的紅筆註腳", () => {
  it("註腳不沿用程式碼自己的四格縮排，不會變成程式碼的一部分", () => {
    const { markdown } = applyRedPen("    print(7)", ann(mark({ quote: "print(7)" })), "md");
    expect(markdown.split("\n").slice(0, 2)).toEqual(["    print(7)", "🖍 [^rp1]"]);
    const html = renderMarkdown(markdown);
    expect(html).toContain("<pre><code>print(7)\n</code></pre>");
    expect(html).not.toMatch(/<code>[^<]*🖍/);
  });

  it("程式碼內容自己多縮排、在清單裡、在引文裡：只沿用外層的部分", () => {
    const at = (md: string, line: number) => applyRedPen(md, ann(mark({ quote: "print(7)", line })), "md").markdown.split("\n");
    expect(at("        print(7)", 1)[1]).toBe("🖍 [^rp1]");
    expect(at("- 範例：\n\n      print(7)", 3)[3]).toBe("  🖍 [^rp1]");
    expect(at(">     print(7)", 1)[1]).toBe("> 🖍 [^rp1]");
  });

  it("輸出 PDF（print）也一樣", () => {
    const { markdown } = applyRedPen("    print(7)", ann(mark({ quote: "print(7)" })), "print");
    expect(markdown.split("\n")[1].startsWith("🖍 ")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// #3（Q92）外層連結用裡面影片的起訖
// ---------------------------------------------------------------------------

describe("#3 影片片段的外層連結", () => {
  it("外層連到同一支、自己沒寫起訖：用裡面影片的起訖", async () => {
    const r = await transformNote("[![選段](media/real.mp4#t=5,20)](media/real.mp4)", {}, renderer, media);
    expect(r.text).toBe("[🎬 選段（0:05–0:20）](media/real.mp4#t=5,20)");
  });

  it("外層自己寫了起訖、或連到別支影片：照外層的", async () => {
    expect((await transformNote("[![選段](media/real.mp4#t=5,20)](media/real.mp4#t=30)", {}, renderer, media)).text).toBe("[🎬 選段（0:05–0:20）](media/real.mp4#t=30)");
    expect((await transformNote("[![選段](media/real.mp4#t=5,20)](media/other.mp4)", {}, renderer, media)).text).toBe("[🎬 選段（0:05–0:20）](media/other.mp4)");
  });
});

// ---------------------------------------------------------------------------
// #4（Q93）表格資料列多一欄：編號放進最後一個會顯示的格子
// ---------------------------------------------------------------------------

describe("#4 表格多寫的欄", () => {
  const head = ["| a | b |", "|---|---|"];

  it("資料列多一欄：編號放在第二欄（表頭的欄數），算繪後看得到", () => {
    const { markdown } = applyRedPen([...head, "| 錯的 | 對的 | 多的 |"].join("\n"), ann(mark({ quote: "| 錯的", line: 3 })), "md");
    expect(markdown.split("\n")[2]).toBe("| 錯的 | 對的 [^rp1] | 多的 |");
    expect(renderMarkdown(markdown)).toContain("<td>對的 [^rp1]</td>");
  });

  it("資料列比表頭少一欄：放在最後一個有寫的格子", () => {
    const { markdown } = applyRedPen([...head, "| 只有一格 |"].join("\n"), ann(mark({ quote: "| 只有一格", line: 3 })), "md");
    expect(markdown.split("\n")[2]).toBe("| 只有一格 [^rp1] |");
  });

  it("同一列還有紅色標記：位置照樣對", () => {
    const md = [...head, "| 錯的 | 對的 | 多的 |"].join("\n");
    const { markdown } = applyRedPen(md, ann(mark({ quote: "| 錯的", line: 3 }), mark({ quote: "對的", line: 3 })), "md");
    expect(markdown.split("\n")[2]).toBe(`| 錯的 | <span style="${STYLE}">對的</span>[^rp2] [^rp1] | 多的 |`);
  });

  it("標記在多寫的那一欄（第十一輪 Q97 起）：不包起來，編號也放進最後一個會顯示的格子", () => {
    const md = [...head, "| 錯的 | 對的 | 多的 |"].join("\n");
    const { markdown } = applyRedPen(md, ann(mark({ quote: "| 錯的", line: 3 }), mark({ quote: "多的", line: 3 })), "md");
    expect(markdown.split("\n")[2]).toBe("| 錯的 | 對的 [^rp1][^rp2] | 多的 |");
  });
});
