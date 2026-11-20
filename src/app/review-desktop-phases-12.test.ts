/**
 * 桌面版加強第 1～3 階段的第十二輪審查（2026-11-20）：每一條對應回歸測試（Q98、Q99）。
 */
import { describe, expect, it } from "vitest";
import type { Annotations, RedPenMark } from "../session/annotations";
import { applyRedPen } from "../export/redPen";
import { transformNote } from "../export/markdown";
import { renderMarkdown } from "../lib/markdown";

const media = { exists: async () => false, url: async () => ({ url: "", release: () => undefined }) };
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
/** 算繪後所有程式碼區塊的內容 */
const codeOf = (md: string) => [...renderMarkdown(md).matchAll(/<code[^>]*>([\s\S]*?)<\/code>/g)].map((m) => m[1]);

// ---------------------------------------------------------------------------
// #1（Q98）沒有結尾圍欄的程式碼區塊：結尾圍欄補在區塊最後一行後面
// ---------------------------------------------------------------------------

describe("#1 沒關的程式碼區塊", () => {
  it("文末多一個換行：結尾圍欄在「🖍」之前，程式碼只有原本的內容", () => {
    const { markdown } = applyRedPen("```\nprint(7)\n", ann(mark({ quote: "print(7)", line: 2 })), "md");
    expect(markdown.split("\n").slice(0, 4)).toEqual(["```", "print(7)", "```", "🖍 [^rp1]"]);
    expect(codeOf(markdown)).toEqual(["print(7)\n"]);
  });

  it("引文裡沒關的程式碼、後面接著正文：結尾圍欄加上「> 」，正文照常是段落", () => {
    const { markdown } = applyRedPen("> ```\n> code\n\n正文", ann(mark({ quote: "code", line: 2 })), "md");
    expect(markdown.split("\n").slice(0, 6)).toEqual(["> ```", "> code", "> ```", "> 🖍 [^rp1]", "", "正文"]);
    expect(codeOf(markdown)).toEqual(["code\n"]);
    expect(renderMarkdown(markdown)).toContain("<p>正文</p>");
  });

  it("標記在別處、只有註腳內容加在文件結尾：結尾圍欄一樣補在區塊後面", () => {
    const { markdown } = applyRedPen("錯的\n\n```\ncode\n", ann(mark({ quote: "錯的" })), "md");
    expect(markdown.split("\n").slice(2, 5)).toEqual(["```", "code", "```"]);
    expect(codeOf(markdown)).toEqual(["code\n"]);
  });

  it("輸出 PDF（print）也一樣", () => {
    const { markdown } = applyRedPen("```\nprint(7)\n", ann(mark({ quote: "print(7)", line: 2 })), "print");
    expect(markdown.split("\n")[2]).toBe("```");
  });
});

// ---------------------------------------------------------------------------
// #2（Q99）檔名含空白的線上 MP4：有編碼、沒編碼的同一個網址視為同一支
// ---------------------------------------------------------------------------

describe("#2 網址的不同寫法", () => {
  const MP4 = "https://cdn.example.com/Course%20Intro.mp4";

  it("外層連到同一支、自己沒寫時間：帶上裡面那支的起訖", async () => {
    const r = await transformNote(`[![選段](${MP4}#t=5,20)](${MP4})`, {}, renderer, media);
    expect(r.text).toBe(`[🎬 選段（0:05–0:20）](${MP4}#t=5,20)`);
  });

  it("外層自己寫了時間：照原樣", async () => {
    const r = await transformNote(`[![選段](${MP4}#t=5,20)](${MP4}#t=0)`, {}, renderer, media);
    expect(r.text).toBe(`[🎬 選段（0:05–0:20）](${MP4}#t=0)`);
  });
});
