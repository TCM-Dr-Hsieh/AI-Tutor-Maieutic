import { describe, expect, it } from "vitest";
import { importPack, planImport } from "../projects/projects";
import { makePack } from "../pack/testing";
import { MemoryStore } from "../storage/memory";
import { cueAt, formatClock, loadSlidesDeck, loadVideoItems, narrationCues, parseVideoJson, splitSentences, urlWithRange } from "./video";

describe("video.json", () => {
  it("補上預設值、略過不認得的項目", () => {
    const items = parseVideoJson(JSON.stringify({ items: [{ kind: "slides" }, { kind: "online", url: "https://x.y/v", start: 30 }, { kind: "dvd" }, { kind: "file", path: "a.mp4" }] }));
    expect(items).toEqual([
      { kind: "slides", slides: "slides.md", timing: "timing.json" },
      { kind: "online", url: "https://x.y/v", title: undefined, start: 30, end: undefined },
      { kind: "file", path: "a.mp4", subtitles: undefined },
    ]);
  });
});

describe("投影片", () => {
  it("讀取投影片與 timing，音檔路徑轉成學習包內的路徑", async () => {
    const s = new MemoryStore();
    const files = makePack();
    await importPack(s, files, await planImport(s, files));
    const [item] = await loadVideoItems(s, "test-pack-abc123", "ch01/s01");
    expect(item.kind).toBe("slides");
    const deck = await loadSlidesDeck(s, "test-pack-abc123", "ch01/s01", item as Extract<typeof item, { kind: "slides" }>);
    expect(deck.slidesPath).toBe("ch01/s01/video/slides.md");
    expect(deck.slides).toHaveLength(2);
    expect(deck.timing).toEqual([
      { audio: "ch01/s01/video/audio/001.mp3", duration: 3.2 },
      { audio: "ch01/s01/video/audio/002.mp3", duration: 2.1 },
    ]);
    expect(await loadVideoItems(s, "test-pack-abc123", "overview")).toEqual([]);
  });
});

describe("字幕", () => {
  it("依句子切開，時間依字數比例分配", () => {
    const cues = narrationCues("第一句話。第二句比較長一點的話！第三句？", 6);
    expect(cues.map((c) => c.text)).toEqual(["第一句話。", "第二句比較長一點的話！", "第三句？"]);
    expect(cues[0].start).toBe(0);
    expect(cues[2].end).toBeCloseTo(6);
    expect(cueAt(cues, 0.1)?.text).toBe("第一句話。");
    expect(cueAt(cues, 99)?.text).toBe("第三句？");
  });
  it("太長的句子在逗號處切開", () => {
    const long = "這是一個非常非常長的句子，裡面有很多很多的內容需要被切開才能顯示在畫面上，否則字幕會太長而看不完。";
    const cues = narrationCues(long, 10, 20);
    expect(cues.length).toBeGreaterThan(1);
    expect(cues.every((c) => c.text.length <= 20)).toBe(true);
    expect(cues.map((c) => c.text).join("")).toBe(long);
  });
  it("英文句子", () => {
    expect(splitSentences("Hello there. How are you? Fine!")).toEqual(["Hello there.", "How are you?", "Fine!"]);
  });
});

describe("線上影片", () => {
  it("YouTube 加上起始秒數，其他網站不變", () => {
    expect(urlWithRange("https://www.youtube.com/watch?v=abc12345678", 75)).toBe("https://www.youtube.com/watch?v=abc12345678&t=75s");
    expect(urlWithRange("https://youtu.be/abc12345678", 10)).toBe("https://youtu.be/abc12345678?t=10s");
    expect(urlWithRange("https://example.com/v", 10)).toBe("https://example.com/v");
    expect(urlWithRange("https://www.youtube.com/watch?v=abc12345678")).toBe("https://www.youtube.com/watch?v=abc12345678");
  });
  it("時間格式", () => {
    expect(formatClock(65)).toBe("1:05");
    expect(formatClock(3725)).toBe("1:02:05");
  });
});
