// @vitest-environment jsdom
/** 第十六輪審查（日常操作）：投影片播放器的造訪與播放請求、同一講多份投影片的頁籤。每一條對應一個回歸測試。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSlides } from "../pack/markdown";
import type { FileStore } from "../storage/fs";
import { Player } from "./SlidesPlayer";
import VideoPage from "./VideoPage";
import { loadSlidesDeck, loadVideoItems, type SlidesDeck, type VideoItem } from "./video";

// 頁籤測試：讀投影片換成可控制的模擬版本，播放器換成只顯示投影片路徑的替身（Player 本身保留給播放器測試）
vi.mock("./video", async (importOriginal) => ({ ...(await importOriginal<typeof import("./video")>()), loadVideoItems: vi.fn(), loadSlidesDeck: vi.fn() }));
vi.mock("./SlidesPlayer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./SlidesPlayer")>()),
  default: (p: { deck: SlidesDeck }) => createElement("div", { className: "stub-deck" }, p.deck.slidesPath),
}));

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
});

async function click(el: Element) {
  await act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

// ---------------------------------------------------------------------------
// 播放器：jsdom 沒有真的音檔，播放、暫停、播完、播放位置用模擬的
// ---------------------------------------------------------------------------

const fake = { ended: false, currentTime: 0, plays: 0 };

function fakeAudio() {
  vi.useFakeTimers();
  Object.assign(fake, { ended: false, currentTime: 0, plays: 0 });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function () {
    fake.plays++;
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  Object.defineProperty(HTMLMediaElement.prototype, "ended", { configurable: true, get: () => fake.ended });
  Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
    configurable: true,
    get: () => fake.currentTime,
    set: (v: number) => {
      fake.currentTime = v;
      fake.ended = false;
    },
  });
}

function deckOf(audio: Array<string | null>, slidesPath = "lecture/video/slides.md"): SlidesDeck {
  const { front, slides } = parseSlides(audio.map((_, i) => `# 第 ${i + 1} 頁`).join("\n\n---\n\n"));
  return { slidesPath, front, slides, timing: audio.map((a) => ({ audio: a, duration: 3 })) };
}

async function mountPlayer(audio: Array<string | null>, urls: Record<string, string>) {
  const assets = { images: new Map<string, string>(), audio: new Map(Object.entries(urls)) };
  await act(async () => root!.render(createElement(Player, { deck: deckOf(audio), assets, language: "zh-TW" })));
  return {
    audio: host.querySelector("audio") as HTMLAudioElement,
    playButton: host.querySelector(".play-btn") as HTMLButtonElement,
    segments: () => [...host.querySelectorAll<HTMLButtonElement>(".slides-progress button")],
    page: () => [...host.querySelectorAll(".slides-progress button")].findIndex((b) => b.classList.contains("on")),
    playing: () => (host.querySelector(".play-btn")?.textContent ?? "").includes("⏸"),
  };
}

async function finishNarration(audio: HTMLAudioElement) {
  fake.ended = true;
  await act(async () => void audio.dispatchEvent(new Event("ended")));
}

describe("#1 從無聲頁切回有旁白的頁面", () => {
  beforeEach(fakeAudio);

  it("切到無聲頁再切回來：旁白從頭播，不是接著舊進度", async () => {
    const p = await mountPlayer(["audio/1.mp3", null], { "audio/1.mp3": "blob:one" });
    await click(p.playButton);
    fake.currentTime = 1.5;
    await click(p.segments()[1]);
    expect(p.page()).toBe(1);
    await click(p.segments()[0]);
    expect(p.page()).toBe(0);
    expect(fake.currentTime).toBe(0);
    expect(fake.plays).toBe(2);
  });

  it("整份播完再按播放：第一頁的旁白重新播，不會直接跳到下一頁", async () => {
    const p = await mountPlayer(["audio/1.mp3", null], { "audio/1.mp3": "blob:one" });
    await click(p.playButton);
    await finishNarration(p.audio);
    await act(async () => void vi.advanceTimersByTime(500));
    expect(p.page()).toBe(1); // 無聲頁：停留 3 秒
    await act(async () => void vi.advanceTimersByTime(4000));
    expect(p.playing()).toBe(false); // 播完了
    await click(p.playButton); // 從頭播
    expect(p.page()).toBe(0);
    expect(fake.ended).toBe(false);
    expect(fake.currentTime).toBe(0);
    expect(fake.plays).toBe(2);
    await act(async () => void vi.advanceTimersByTime(1000));
    expect(p.page()).toBe(0); // 還在播第一頁的旁白
  });
});

describe("#2 音檔還在載入時換頁", () => {
  beforeEach(fakeAudio);

  function pendingPlays() {
    const calls: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(
      () => new Promise<void>((resolve, reject) => void calls.push({ resolve, reject })),
    );
    return calls;
  }

  it("上一頁的播放請求被換頁中斷（AbortError）：新的一頁照常播放", async () => {
    const calls = pendingPlays();
    const p = await mountPlayer(["audio/1.mp3", "audio/2.mp3"], { "audio/1.mp3": "blob:one", "audio/2.mp3": "blob:two" });
    await click(p.playButton);
    expect(calls).toHaveLength(1);
    await click(p.segments()[1]); // 第一頁的音檔還在載入就按下一頁
    expect(calls).toHaveLength(2);
    expect(p.audio.getAttribute("src")).toBe("blob:two");
    await act(async () => {
      calls[0].reject(new DOMException("The play() request was interrupted by a new load request.", "AbortError"));
      calls[1].resolve();
    });
    expect(p.playing()).toBe(true);
    expect(p.page()).toBe(1);
  });

  it("被換頁作廢的舊請求就算是別的錯誤也不理會；最新的請求真的播不了才暫停", async () => {
    const calls = pendingPlays();
    const p = await mountPlayer(["audio/1.mp3", "audio/2.mp3"], { "audio/1.mp3": "blob:one", "audio/2.mp3": "blob:two" });
    await click(p.playButton);
    await click(p.segments()[1]);
    await act(async () => calls[0].reject(new DOMException("old", "NotAllowedError")));
    expect(p.playing()).toBe(true);
    await act(async () => calls[1].reject(new DOMException("blocked", "NotAllowedError")));
    expect(p.playing()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 同一講有多份投影片
// ---------------------------------------------------------------------------

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("#3 同一講有多份投影片：頁籤與內容一致", () => {
  const items: VideoItem[] = [
    { kind: "slides", slides: "part1.md", timing: "part1.json" },
    { kind: "slides", slides: "part2.md", timing: "part2.json" },
  ];
  let loads: Array<{ slides: string; d: ReturnType<typeof deferred<SlidesDeck>> }>;

  beforeEach(() => {
    loads = [];
    vi.mocked(loadVideoItems).mockResolvedValue(items);
    vi.mocked(loadSlidesDeck).mockImplementation((_store, _pid, _dir, item) => {
      const d = deferred<SlidesDeck>();
      loads.push({ slides: item.slides, d });
      return d.promise;
    });
  });

  async function mountPage() {
    await act(async () => root!.render(createElement(VideoPage, { store: {} as FileStore, projectId: "p", lectureDir: "ch01/s01", language: "zh-TW" })));
    return {
      tabs: () => [...host.querySelectorAll<HTMLButtonElement>("[role=tab]")],
      shown: () => host.querySelector(".stub-deck")?.textContent ?? null,
      selected: () => [...host.querySelectorAll("[role=tab]")].findIndex((b) => b.getAttribute("aria-selected") === "true"),
    };
  }

  it("點第二份後切回第一份：第二份晚讀完也不會蓋掉畫面", async () => {
    const v = await mountPage();
    await act(async () => loads[0].d.resolve(deckOf(["a"], "part1.md")));
    expect(v.shown()).toBe("part1.md");
    await click(v.tabs()[1]); // 第二份開始讀
    await click(v.tabs()[0]); // 讀完前切回第一份
    const again = loads.filter((l) => l.slides === "part1.md").at(-1)!;
    await act(async () => again.d.resolve(deckOf(["a"], "part1.md")));
    await act(async () => loads.find((l) => l.slides === "part2.md")!.d.resolve(deckOf(["b"], "part2.md")));
    expect(v.selected()).toBe(0);
    expect(v.shown()).toBe("part1.md");
  });

  it("第二份讀取失敗後切回第一份：顯示第一份，不會卡在錯誤訊息", async () => {
    const v = await mountPage();
    await act(async () => loads[0].d.resolve(deckOf(["a"], "part1.md")));
    await click(v.tabs()[1]);
    await act(async () => loads.find((l) => l.slides === "part2.md")!.d.reject(new Error("讀不到")));
    expect(host.querySelector(".warn")?.textContent).toContain("讀不到");
    await click(v.tabs()[0]);
    const again = loads.filter((l) => l.slides === "part1.md").at(-1)!;
    await act(async () => again.d.resolve(deckOf(["a"], "part1.md")));
    expect(host.querySelector(".warn")).toBeNull();
    expect(v.shown()).toBe("part1.md");
  });
});
