/**
 * 桌面版加強第 1～3 階段的第十四輪審查（2026-11-20）：回歸測試（Q102）。
 */
import { describe, expect, it } from "vitest";
import { transformNote } from "../export/markdown";
import { hasOwnTime } from "../pack/onlineVideo";

const media = { exists: async (p: string) => p === "media/real.mp4", url: async () => ({ url: "", release: () => undefined }) };
const renderer = { svgToPng: async () => new Uint8Array([1]), blockSvg: async () => null };
const out = async (md: string) => (await transformNote(md, {}, renderer, media)).text;

describe("Q102 外層網址的時間參數留空", () => {
  it("線上 MP4、YouTube：空白的 #t=、?t= 不算寫了時間，帶上裡面那支的起訖", async () => {
    expect(await out("[![選段](https://cdn.example.com/a.mp4#t=5,20)](https://cdn.example.com/a.mp4#t=)")).toBe(
      "[🎬 選段（0:05–0:20）](https://cdn.example.com/a.mp4#t=5,20)",
    );
    expect(await out("[![選段](https://youtu.be/abc12345678?t=5)](https://youtu.be/abc12345678?t=)")).toBe("[🎬 選段（從 0:05 開始）](https://youtu.be/abc12345678?t=5s)");
  });

  it("本機影片：空白的 #t= 一樣不算；#t=0、只寫結束的 #t=,20 照原值", async () => {
    expect(await out("[![選段](media/real.mp4#t=5,20)](media/real.mp4#t=)")).toBe("[🎬 選段（0:05–0:20）](media/real.mp4#t=5,20)");
    expect(await out("[![選段](media/real.mp4#t=5,20)](media/real.mp4#t=0)")).toBe("[🎬 選段（0:05–0:20）](media/real.mp4)");
    expect(await out("[![選段](media/real.mp4#t=5,20)](media/real.mp4#t=,20)")).toBe("[🎬 選段（0:05–0:20）](media/real.mp4#t=0,20)");
  });

  it("hasOwnTime：讀得出秒數才算（0 也算）", () => {
    expect(hasOwnTime("https://cdn.example.com/a.mp4#t=")).toBe(false);
    expect(hasOwnTime("https://cdn.example.com/a.mp4#t=abc")).toBe(false);
    expect(hasOwnTime("https://cdn.example.com/a.mp4#t=0")).toBe(true);
    expect(hasOwnTime("https://cdn.example.com/a.mp4#t=,20")).toBe(true);
    expect(hasOwnTime("https://youtu.be/abc12345678?t=")).toBe(false);
    expect(hasOwnTime("https://vimeo.com/1#t=&end=")).toBe(false);
    expect(hasOwnTime("https://vimeo.com/1#t=0m0s")).toBe(true);
    expect(hasOwnTime("https://www.youtube.com/embed/abc12345678?start=")).toBe(false);
    expect(hasOwnTime("https://www.youtube.com/embed/abc12345678?start=0")).toBe(true);
  });
});
