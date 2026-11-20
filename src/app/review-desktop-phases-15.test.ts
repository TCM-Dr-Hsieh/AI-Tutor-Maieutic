/**
 * 桌面版加強第 1～3 階段的第十五輪審查（2026-11-20）：回歸測試（Q103）。
 */
import { describe, expect, it } from "vitest";
import { transformNote } from "../export/markdown";
import { hasTimeRange, parseTimeRange } from "../figure/video";

const media = { exists: async (p: string) => p === "media/real.mp4", url: async () => ({ url: "", release: () => undefined }) };
const renderer = { svgToPng: async () => new Uint8Array([1]), blockSvg: async () => null };
const out = async (md: string) => (await transformNote(md, {}, renderer, media)).text;

describe("Q103 本機影片的起訖只有一端有效", () => {
  it("外層 #t=10,invalid、#t=invalid,15：和白板一樣整段不算，帶上裡面那支的起訖", async () => {
    expect(await out("[![選段](media/real.mp4#t=5,20)](media/real.mp4#t=10,invalid)")).toBe("[🎬 選段（0:05–0:20）](media/real.mp4#t=5,20)");
    expect(await out("[![選段](media/real.mp4#t=5,20)](media/real.mp4#t=invalid,15)")).toBe("[🎬 選段（0:05–0:20）](media/real.mp4#t=5,20)");
  });

  it("整段有效的照外層的", async () => {
    expect(await out("[![選段](media/real.mp4#t=5,20)](media/real.mp4#t=10,30)")).toBe("[🎬 選段（0:05–0:20）](media/real.mp4#t=10,30)");
  });

  it("hasTimeRange 和 parseTimeRange 同一個規則：判斷沒寫時間的，讀出來也一定是空的", () => {
    const samples = ["t=", "t=10,invalid", "t=invalid,15", "t=abc", "t=0", "t=,20", "t=10,20", "t=10", "intro"];
    expect(samples.map((s) => [s, hasTimeRange(s)])).toEqual([
      ["t=", false],
      ["t=10,invalid", false],
      ["t=invalid,15", false],
      ["t=abc", false],
      ["t=0", true],
      ["t=,20", true],
      ["t=10,20", true],
      ["t=10", true],
      ["intro", false],
    ]);
    for (const s of samples) if (!hasTimeRange(s)) expect(parseTimeRange(s)).toEqual({});
  });
});
