/**
 * 桌面版加強第 1～3 階段的第十三輪審查（2026-11-20）：每一條對應回歸測試（Q100、Q101）。
 */
import { describe, expect, it } from "vitest";
import type { Annotations, RedPenMark } from "../session/annotations";
import { applyRedPen } from "../export/redPen";
import { transformNote } from "../export/markdown";
import { hasOwnTime } from "../pack/onlineVideo";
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
const codeOf = (md: string) => [...renderMarkdown(md).matchAll(/<code[^>]*>([\s\S]*?)<\/code>/g)].map((m) => m[1]);

// ---------------------------------------------------------------------------
// #1（Q100）清單與引文交錯：插入的行保留每一層
// ---------------------------------------------------------------------------

describe("#1 清單裡的引文", () => {
  it("清單項目裡的引文、沒關的程式碼，後面接著同一項的正文：結尾圍欄與註腳行都加上「  > 」", () => {
    const md = ["- > ```", "  > code", "", "  正文"].join("\n");
    const { markdown } = applyRedPen(md, ann(mark({ quote: "code", line: 2 })), "md");
    expect(markdown.split("\n").slice(0, 6)).toEqual(["- > ```", "  > code", "  > ```", "  > 🖍 [^rp1]", "", "  正文"]);
    expect(codeOf(markdown)).toEqual(["code\n"]);
    expect(renderMarkdown(markdown)).toContain("正文");
    expect(renderMarkdown(markdown)).not.toMatch(/<code>[^<]*正文/);
  });

  it("引文、清單、引文三層：每一層都照原本的位置保留", () => {
    const md = ["> - > ```", ">   > code"].join("\n");
    const { markdown } = applyRedPen(md, ann(mark({ quote: "code", line: 2 })), "md");
    expect(markdown.split("\n").slice(0, 4)).toEqual(["> - > ```", ">   > code", ">   > ```", ">   > 🖍 [^rp1]"]);
    expect(codeOf(markdown)).toEqual(["code\n"]);
  });

  it("輸出 PDF（print）也一樣", () => {
    const { markdown } = applyRedPen(["- > ```", "  > code", "", "  正文"].join("\n"), ann(mark({ quote: "code", line: 2 })), "print");
    expect(markdown.split("\n")[2]).toBe("  > ```");
  });
});

// ---------------------------------------------------------------------------
// #2（Q101）外層網址有沒有自己的時間：直接看時間參數
// ---------------------------------------------------------------------------

describe("#2 外層網址自己的時間", () => {
  it("影音檔網址只有 #intro：不算寫了時間，帶上裡面那支的起訖", async () => {
    const r = await transformNote("[![選段](https://cdn.example.com/a.mp4#t=5,20)](https://cdn.example.com/a.mp4#intro)", {}, renderer, media);
    expect(r.text).toBe("[🎬 選段（0:05–0:20）](https://cdn.example.com/a.mp4#t=5,20)");
  });

  it("hasOwnTime：寫了時間就算（就算是 0），一般片段不算", () => {
    expect(hasOwnTime("https://cdn.example.com/a.mp4#intro")).toBe(false);
    expect(hasOwnTime("https://cdn.example.com/a.mp4#t=0")).toBe(true);
    expect(hasOwnTime("https://cdn.example.com/a.mp4")).toBe(false);
    expect(hasOwnTime("https://vimeo.com/1#t=0m0s")).toBe(true);
    expect(hasOwnTime("https://vimeo.com/1#share=copy")).toBe(false);
    expect(hasOwnTime("https://youtu.be/abc12345678?t=0")).toBe(true);
    expect(hasOwnTime("https://youtu.be/abc12345678")).toBe(false);
    expect(hasOwnTime("https://www.youtube.com/embed/abc12345678?start=0&rel=0")).toBe(true);
    expect(hasOwnTime("https://www.bilibili.com/video/BV1?p=2")).toBe(false);
  });
});
