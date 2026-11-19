// @vitest-environment jsdom
/** 第十九輪審查：學習包的結束時間取代網址原有的片段、字幕跟著系統語音回報的位置走。每一條對應回歸測試。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSlides } from "../pack/markdown";
import { openExternal } from "../platform/openExternal";
import { packPath } from "../projects/projects";
import { MemoryStore } from "../storage/memory";
import { Player } from "./SlidesPlayer";
import { cueAtChar, narrationCues, timeAtChar, urlWithRange, type SlidesDeck } from "./video";
import VideoPage from "./VideoPage";

vi.mock("../platform/openExternal", () => ({ openExternal: vi.fn(() => Promise.resolve()) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete (window as { speechSynthesis?: unknown }).speechSynthesis;
  delete (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
});

async function click(el: Element) {
  await act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

// ---------------------------------------------------------------------------
// #1 學習包有 end：學習包的範圍整段取代網址原有的片段
// ---------------------------------------------------------------------------

describe("#1 學習包設了結束時間：起點用學習包的（沒填就是從頭），不沿用網址原有的起點", () => {
  const CLIP = "https://vimeo.com/123#t=2m0s&end=3m0s&share=copy";

  it("Vimeo 片段從 2:00 播到 3:00，學習包改成 0～90 秒：t=0m0s&end=1m30s，其他參數照留", () => {
    expect(urlWithRange(CLIP, 0, 90)).toBe("https://vimeo.com/123#t=0m0s&end=1m30s&share=copy");
    expect(urlWithRange(CLIP, undefined, 90)).toBe("https://vimeo.com/123#t=0m0s&end=1m30s&share=copy");
    expect(urlWithRange(CLIP, 30, 90)).toBe("https://vimeo.com/123#t=0m30s&end=1m30s&share=copy");
  });

  it("只有 start：只換起點，網址原有、晚於新起點的 end 照留；兩個都沒填：網址原樣", () => {
    expect(urlWithRange(CLIP, 150)).toBe("https://vimeo.com/123#t=2m30s&end=3m0s&share=copy");
    expect(urlWithRange(CLIP, 200)).toBe("https://vimeo.com/123#t=3m20s&share=copy");
    expect(urlWithRange(CLIP, 0)).toBe(CLIP);
    expect(urlWithRange(CLIP)).toBe(CLIP);
  });

  it("YouTube、Bilibili：學習包有 end、起點是 0 時拿掉網址原有的 t（其他參數照留）", () => {
    expect(urlWithRange("https://youtu.be/abc12345678?t=120", 0, 90)).toBe("https://youtu.be/abc12345678");
    expect(urlWithRange("https://www.youtube.com/watch?v=abc12345678&t=120s&list=x", 0, 90)).toBe("https://www.youtube.com/watch?v=abc12345678&list=x");
    expect(urlWithRange("https://youtu.be/abc12345678?t=120", 30, 90)).toBe("https://youtu.be/abc12345678?t=30s");
    expect(urlWithRange("https://www.bilibili.com/video/BV1?t=120&p=2", 0, 90)).toBe("https://www.bilibili.com/video/BV1?p=2");
    // 只有 start 是 0、沒有 end：網址原樣（包括網址自己的起點）
    expect(urlWithRange("https://youtu.be/abc12345678?t=120", 0)).toBe("https://youtu.be/abc12345678?t=120");
  });

  it("線上影片頁：畫面寫播到 1:30 停止，送出的網址也是從頭播到 1:30", async () => {
    const store = new MemoryStore();
    const items = [{ kind: "online", url: CLIP, start: 0, end: 90 }];
    await store.writeBytes(packPath("p", "lec/video/video.json"), new TextEncoder().encode(JSON.stringify({ items })));
    await act(async () => root!.render(createElement(VideoPage, { store, projectId: "p", lectureDir: "lec", language: "zh-TW" })));
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    expect([...host.querySelectorAll(".online-range")].map((e) => e.textContent)).toEqual(["播到 1:30 停止"]);
    await click(host.querySelector(".online-card .btn")!);
    expect(vi.mocked(openExternal)).toHaveBeenLastCalledWith("https://vimeo.com/123#t=0m0s&end=1m30s&share=copy");
  });
});

// ---------------------------------------------------------------------------
// #2 字幕跟著系統語音回報的位置走
// ---------------------------------------------------------------------------

describe("#2 字幕的字元範圍（原文位置，含換行、縮排）", () => {
  it("每一句記下它在原文裡的位置；句間的空白算前一句", () => {
    const text = "第一句。\n   第二句。";
    const cues = narrationCues(text, 4);
    expect(cues.map((c) => c.chars)).toEqual([
      [0, 4],
      [8, 12],
    ]);
    expect(cues.map((c) => text.slice(...c.chars!))).toEqual(["第一句。", "第二句。"]);
    expect(cueAtChar(cues, 6)?.text).toBe("第一句。");
    expect(cueAtChar(cues, 8)?.text).toBe("第二句。");
    expect(timeAtChar(cues, 8)).toBe(2);
    expect(timeAtChar(cues, 10)).toBe(3);
  });

  it("長句切段後，每一段的位置仍對得上原文", () => {
    const text = `${"甲".repeat(20)}，${"乙".repeat(30)}。\n下一句。`;
    const cues = narrationCues(text, 10);
    for (const c of cues) expect(text.slice(...c.chars!)).toBe(c.text);
  });
});

class FakeUtterance {
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onboundary: ((e: { charIndex: number }) => void) | null = null;
  lang = "";
  rate = 1;
  voice: unknown = null;
  constructor(public text: string) {}
}

function fakeSpeech() {
  const engine = {
    spoken: [] as FakeUtterance[],
    speak(u: FakeUtterance) {
      engine.spoken.push(u);
    },
    cancel() {},
    getVoices: () => [],
  };
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: engine });
  (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = FakeUtterance;
  return engine;
}

const FIRST = "第一句話在這裡說明。";
const SECOND = "第二句話接著說明。";
const THIRD = "第三句話最後總結。";

async function mountNarration(narration: string, pages = 1) {
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  const md = [`# 一\n\n<!--\n${narration}\n-->`, ...Array.from({ length: pages - 1 }, (_, i) => `# ${i + 2}\n\n<!-- 下一頁。 -->`)].join("\n\n---\n\n");
  const { front, slides } = parseSlides(md);
  const deck: SlidesDeck = { slidesPath: "lec/video/slides.md", front, slides, timing: null };
  await act(async () => root!.render(createElement(Player, { deck, assets: { images: new Map(), audio: new Map() }, language: "zh-TW" })));
  return {
    narration: slides[0].narration,
    play: () => click(host.querySelector(".play-btn")!),
    subtitle: () => host.querySelector(".slide-subtitle")?.textContent ?? "",
    clock: () => (host.querySelector(".clock")?.textContent ?? "").split("　")[1] ?? "",
    page: () => [...host.querySelectorAll(".slides-progress button")].findIndex((b) => b.classList.contains("on")),
    note: () => host.textContent ?? "",
  };
}

const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

describe("#2 引擎回報過位置後，字幕和時鐘只跟著位置走", () => {
  it("第一句中間停頓很久：字幕不會先跑到第二句再跳回來，時鐘也不會自己往前跑", async () => {
    const engine = fakeSpeech();
    const p = await mountNarration(FIRST + SECOND);
    await p.play();
    await act(async () => engine.spoken[0].onstart?.());
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 2 }));
    const seen = new Set<string>();
    for (let i = 0; i < 15; i++) {
      await wait(200); // 共 3 秒：依估計早就該到第二句
      seen.add(p.subtitle());
    }
    expect([...seen]).toEqual([FIRST]);
    // 第二十輪：時鐘照估計往前走，但停在第一句的結尾（約 2.2 秒），不會跑進第二句
    expect(p.clock()).toBe("0:02 / 0:04");
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: FIRST.length }));
    expect(p.subtitle()).toBe(SECOND);
  });

  it("跨行、縮排的旁白：回報第二句開頭時字幕就是第二句", async () => {
    const engine = fakeSpeech();
    const p = await mountNarration(`${FIRST}\n${SECOND}\n                    ${THIRD}`);
    await p.play();
    await act(async () => engine.spoken[0].onstart?.());
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: p.narration.indexOf(SECOND) }));
    expect(p.subtitle()).toBe(SECOND);
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: p.narration.indexOf(SECOND) - 1 }));
    expect(p.subtitle()).toBe(FIRST); // 句間的換行算前一句
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: p.narration.indexOf(THIRD) }));
    expect(p.subtitle()).toBe(THIRD);
  });

  it("唸完：時鐘走到這一頁的結尾、字幕停在最後一句，照常換頁", async () => {
    const engine = fakeSpeech();
    const p = await mountNarration(FIRST + SECOND, 2);
    await p.play();
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 0 }));
    await act(async () => engine.spoken[0].onend?.());
    expect(p.subtitle()).toBe(SECOND);
    expect(p.clock().startsWith("0:04")).toBe(true); // 19 字，預估 4.2 秒
    await wait(500);
    expect(p.page()).toBe(1);
  });

  it("引擎只回報位置、沒送「開始唸」：不會在 5 秒後誤判成語音不能用", async () => {
    const engine = fakeSpeech();
    const p = await mountNarration(FIRST + SECOND);
    await p.play();
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 0 }));
    await wait(6000);
    expect(p.note()).not.toContain("系統語音無法使用");
    expect(engine.spoken).toHaveLength(1);
  });

  it("沒回報位置的引擎：維持估計的時間（字幕照時間換句）", async () => {
    const engine = fakeSpeech();
    const p = await mountNarration(FIRST + SECOND);
    await p.play();
    await act(async () => engine.spoken[0].onstart?.());
    await wait(1000);
    expect(p.subtitle()).toBe(FIRST);
    await wait(1600);
    expect(p.subtitle()).toBe(SECOND);
  });
});
