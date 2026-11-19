// @vitest-environment jsdom
/** 第十八輪審查：線上影片的結束時間、Vimeo 原有的片段參數、系統語音的字幕計時。每一條對應回歸測試。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSlides } from "../pack/markdown";
import { END_MANUAL_WARNING, START_MANUAL_WARNING } from "../pack/onlineVideo";
import { makePack, setText } from "../pack/testing";
import { validatePack } from "../pack/validate";
import { openExternal } from "../platform/openExternal";
import { packPath } from "../projects/projects";
import { MemoryStore } from "../storage/memory";
import { Player } from "./SlidesPlayer";
import { onlineRange, urlWithRange, type SlidesDeck } from "./video";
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
// #1、#2 線上影片的起點與結束
// ---------------------------------------------------------------------------

describe("#1 直接的影音檔：只有結束時間也帶入", () => {
  it("只有 end、start 是 0：#t=0,90；兩個都有：#t=30,90", () => {
    expect(urlWithRange("https://cdn.example.com/a.mp4", undefined, 90)).toBe("https://cdn.example.com/a.mp4#t=0,90");
    expect(urlWithRange("https://cdn.example.com/a.mp4", 0, 90)).toBe("https://cdn.example.com/a.mp4#t=0,90");
    expect(urlWithRange("https://cdn.example.com/a.mp4", 30, 90)).toBe("https://cdn.example.com/a.mp4#t=30,90");
    expect(urlWithRange("https://cdn.example.com/a.mp4", 30)).toBe("https://cdn.example.com/a.mp4#t=30");
    // 網址原本有 #：都不加
    expect(urlWithRange("https://cdn.example.com/a.mp4#intro", 0, 90)).toBe("https://cdn.example.com/a.mp4#intro");
    // YouTube、Bilibili 一般的網址沒辦法停在 end：只帶起點
    expect(urlWithRange("https://www.youtube.com/watch?v=abc12345678", 30, 90)).toBe("https://www.youtube.com/watch?v=abc12345678&t=30s");
    expect(urlWithRange("https://www.youtube.com/watch?v=abc12345678", 0, 90)).toBe("https://www.youtube.com/watch?v=abc12345678");
    expect(urlWithRange("https://www.bilibili.com/video/BV1?p=2", 30, 90)).toBe("https://www.bilibili.com/video/BV1?p=2&t=30");
    expect(onlineRange("https://cdn.example.com/a.mp4")).toEqual({ start: true, end: true });
    expect(onlineRange("https://www.youtube.com/watch?v=abc12345678")).toEqual({ start: true, end: false });
    expect(onlineRange("https://example.com/v")).toEqual({ start: false, end: false });
  });
});

describe("#2 Vimeo：只改 t（和 end），原有的其他參數保留", () => {
  it("原網址的結束時間與 share 參數都留著", () => {
    expect(urlWithRange("https://vimeo.com/123#t=1m30s&end=3m10s&share=copy", 100)).toBe("https://vimeo.com/123#t=1m40s&end=3m10s&share=copy");
  });

  it("學習包有 end 就寫進 end；只有 end 時補上 t=0m0s（官方的片段寫法 t 和 end 一起用）", () => {
    expect(urlWithRange("https://vimeo.com/123#share=copy", 100, 300)).toBe("https://vimeo.com/123#t=1m40s&end=5m0s&share=copy");
    expect(urlWithRange("https://vimeo.com/123", 0, 90)).toBe("https://vimeo.com/123#t=0m0s&end=1m30s");
    expect(urlWithRange("https://vimeo.com/123", 3725)).toBe("https://vimeo.com/123#t=1h2m5s");
  });

  it("新的起點已經超過網址原有的結束時間：拿掉原有的 end（不然是空的片段）", () => {
    expect(urlWithRange("https://vimeo.com/123#t=1m30s&end=3m10s&share=copy", 200)).toBe("https://vimeo.com/123#t=3m20s&share=copy");
  });
});

describe("#1、#2 線上影片頁：起點與結束照實說", () => {
  async function openOnline(item: Record<string, unknown>) {
    const store = new MemoryStore();
    await store.writeBytes(packPath("p", "lec/video/video.json"), new TextEncoder().encode(JSON.stringify({ items: [{ kind: "online", ...item }] })));
    await act(async () => root!.render(createElement(VideoPage, { store, projectId: "p", lectureDir: "lec", language: "zh-TW" })));
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    return [...host.querySelectorAll(".online-range")].map((e) => e.textContent);
  }

  it("線上 MP4 只設 end：畫面寫播到 1:30 停止，交給瀏覽器的網址帶 #t=0,90", async () => {
    expect(await openOnline({ url: "https://cdn.example.com/lecture.mp4", end: 90 })).toEqual(["播到 1:30 停止"]);
    await click(host.querySelector(".online-card .btn")!);
    expect(vi.mocked(openExternal)).toHaveBeenLastCalledWith("https://cdn.example.com/lecture.mp4#t=0,90");
  });

  it("起點和結束都能帶入：合成一句", async () => {
    expect(await openOnline({ url: "https://vimeo.com/123", start: 30, end: 90 })).toEqual(["從 0:30 播到 1:30"]);
    await click(host.querySelector(".online-card .btn")!);
    expect(vi.mocked(openExternal)).toHaveBeenLastCalledWith("https://vimeo.com/123#t=0m30s&end=1m30s");
  });

  it("YouTube 設了結束時間：起點自動跳，結束請使用者自己停下", async () => {
    const lines = await openOnline({ url: "https://www.youtube.com/watch?v=abc12345678", start: 30, end: 90 });
    expect(lines[0]).toBe("從 0:30 開始");
    expect(lines[1]).toContain("看到 1:30 為止");
    expect(lines[1]).toContain("請自己停下");
  });

  it("學習包檢查器：沒辦法停在 end 的網站給警告（不是錯誤）；Vimeo、直接的影音檔不警告", () => {
    const f = makePack();
    const v = "ch01/s01/video/video.json";
    const items = [
      { kind: "online", url: "https://www.youtube.com/watch?v=abc12345678", start: 30, end: 90 },
      { kind: "online", url: "https://example.com/watch?id=1", end: 90 },
      { kind: "online", url: "https://vimeo.com/123", start: 30, end: 90 },
      { kind: "online", url: "https://cdn.example.com/a.mp4", end: 90 },
    ];
    setText(f, v, JSON.stringify({ items }));
    const r = validatePack(f);
    expect(r.ok).toBe(true);
    const warns = r.issues.filter((i) => i.level === "warning" && (i.message.includes(END_MANUAL_WARNING) || i.message.includes(START_MANUAL_WARNING)));
    expect(warns.map((i) => `${i.path}：${i.message}`)).toEqual([`${v}：items[0]：${END_MANUAL_WARNING}`, `${v}：items[1]：${END_MANUAL_WARNING}`]);
  });
});

// ---------------------------------------------------------------------------
// #3 系統語音的字幕計時
// ---------------------------------------------------------------------------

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

/** 一頁、兩句旁白（19 字，預估 4.2 秒：第一句約 0～2.2 秒，第二句約 2.2～4.2 秒） */
async function mountTwoSentences() {
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  const { front, slides } = parseSlides(`# 一\n\n<!-- ${FIRST}${SECOND} -->`);
  const deck: SlidesDeck = { slidesPath: "lec/video/slides.md", front, slides, timing: null };
  await act(async () => root!.render(createElement(Player, { deck, assets: { images: new Map(), audio: new Map() }, language: "zh-TW" })));
  return {
    play: () => click(host.querySelector(".play-btn")!),
    subtitle: () => host.querySelector(".slide-subtitle")?.textContent ?? "",
    clock: () => host.querySelector(".clock")?.textContent ?? "",
  };
}

const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

describe("#3 系統語音：字幕從真的開始唸才開始走", () => {
  it("引擎準備了 2.5 秒才開始唸：開始時字幕還在第一句，時鐘還是 0:00", async () => {
    const engine = fakeSpeech();
    const p = await mountTwoSentences();
    await p.play();
    await wait(2500);
    expect(p.subtitle()).toBe(FIRST);
    expect(p.clock()).toContain("0:00 /");
    await act(async () => engine.spoken[0].onstart?.());
    await wait(1000);
    expect(p.subtitle()).toBe(FIRST);
    await wait(1500);
    expect(p.subtitle()).toBe(SECOND);
  });

  it("引擎回報唸到的位置：字幕直接對齊到那一句（唸得比估計快也跟得上）", async () => {
    const engine = fakeSpeech();
    const p = await mountTwoSentences();
    await p.play();
    await act(async () => engine.spoken[0].onstart?.());
    expect(p.subtitle()).toBe(FIRST);
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: FIRST.length + 1 }));
    expect(p.subtitle()).toBe(SECOND);
    expect(p.clock()).toContain("0:02 /");
  });

  it("唸得比估計慢：回報的位置還在第一句，字幕就留在第一句", async () => {
    const engine = fakeSpeech();
    const p = await mountTwoSentences();
    await p.play();
    await act(async () => engine.spoken[0].onstart?.());
    await wait(2400); // 依估計已經該到第二句
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 6 }));
    expect(p.subtitle()).toBe(FIRST);
  });
});
