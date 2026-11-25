/**
 * 每次讀取的字數上限照模型的上下文收小（SPEC §12.8；2026-11-25 複查 P2：讀取上限調到 12,000 之後，
 * 24k 的小模型連讀兩份中文教材，第三次請求約 27,200 token 超過視窗；同一輪的修剪保留最近兩筆，擋不住）
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, READ_LIMIT_RANGE, type Settings } from "../lib/settings";
import { readLimitFor } from "./context";
import { Vfs, type VFile } from "./vfs";

const s = (over: Partial<Settings> = {}) => ({ ...DEFAULT_SETTINGS, ...over }) as Settings;

describe("讀取上限照上下文收小", () => {
  it("小模型：不超過有效門檻的 1/5（24k 的模型約 3,800 字）；兩筆讀取加起來不超過有效門檻的 2/5", () => {
    const limit = readLimitFor(s(), 24000);
    expect(limit).toBe(Math.floor(24000 * 0.8 * 0.2));
    expect(limit * 2).toBeLessThanOrEqual(24000 * 0.8 * 0.4);
  });

  it("一般的模型、不知道上下文長度：照設定（預設 12,000）", () => {
    expect(readLimitFor(s(), 128000)).toBe(12000);
    expect(readLimitFor(s(), 1000000)).toBe(12000);
    expect(readLimitFor(s())).toBe(12000);
  });

  it("設定的上下文壓縮門檻比較小時也照它收小；設定的讀取上限比較小時照設定", () => {
    expect(readLimitFor(s({ contextLimit: 16000 }))).toBe(3200);
    expect(readLimitFor(s({ readLimit: 3000 }), 128000)).toBe(3000);
  });

  it("最少照讀取上限的下限（2,000 字）", () => {
    expect(readLimitFor(s(), 8000)).toBe(READ_LIMIT_RANGE.min);
  });
});

describe("[P3] 列表的標題很長時", () => {
  const long = "第一章".repeat(1000);
  const files: VFile[] = [{ path: "/course/ch01/s01/lecture.md", title: long, text: async () => "內容" }];
  const mount = async () => ({ files, dirs: [{ path: "/course/ch01", title: long }] });

  it("標題截短，路徑與檔名照樣列得出來（讀取上限 2,000）", async () => {
    const vfs = new Vfs([mount], 2000);
    const tree = (await vfs.list({ path: "/course", depth: 3 })).content;
    expect(tree).toContain("  ch01/　");
    expect(tree).toContain("      lecture.md　");
    expect(tree).not.toContain("結果超過");
    const hit = (await vfs.list({ path: "/course", pattern: "lecture.md" })).content;
    expect(hit).toContain("/course/ch01/s01/lecture.md　");
    expect(hit).not.toContain("結果超過");
  });

  it("直接列單一檔案：也不超過讀取上限", async () => {
    const one = (await new Vfs([mount], 2000).list({ path: "/course/ch01/s01/lecture.md" })).content;
    expect(one.length).toBeLessThanOrEqual(2000);
    expect(one).toContain("/course/ch01/s01/lecture.md　");
  });
});
