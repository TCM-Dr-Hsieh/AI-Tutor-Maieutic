// @vitest-environment jsdom
/** 第二十一輪審查：YouTube 內嵌網址改用觀看網址打開、引擎回報的句子長度與英文縮寫、時鐘不超過頁長。每一條對應回歸測試。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSlides } from "../pack/markdown";
import { END_MANUAL_WARNING, playableUrl, START_MANUAL_WARNING } from "../pack/onlineVideo";
import { makePack, setText } from "../pack/testing";
import { validatePack } from "../pack/validate";
import { openExternal } from "../platform/openExternal";
import { packPath } from "../projects/projects";
import { MemoryStore } from "../storage/memory";
import { Player } from "./SlidesPlayer";
import { narrationCues, onlineRange, splitSentences, urlWithRange, type SlidesDeck } from "./video";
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

const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

// ---------------------------------------------------------------------------
// #1 YouTube 內嵌網址：直接打開沒有 Referer（錯誤 153），一律改用一般觀看網址
// ---------------------------------------------------------------------------

describe("#1 YouTube 內嵌網址改用一般觀看網址打開", () => {
  it("影片、youtube-nocookie、播放清單、網址自己的起點", () => {
    expect(playableUrl("https://www.youtube.com/embed/M7lc1UVf-VE")).toBe("https://www.youtube.com/watch?v=M7lc1UVf-VE");
    expect(playableUrl("https://www.youtube-nocookie.com/embed/abc12345678?rel=0")).toBe("https://www.youtube.com/watch?v=abc12345678");
    expect(playableUrl("https://www.youtube.com/embed/abc12345678?start=6&end=15&list=PL1")).toBe("https://www.youtube.com/watch?v=abc12345678&list=PL1&t=6s");
    expect(playableUrl("https://www.youtube.com/embed/videoseries?list=PL1")).toBe("https://www.youtube.com/playlist?list=PL1");
    // 轉不了的（沒有影片 ID、也沒有播放清單）原樣；其他網址原樣
    expect(playableUrl("https://www.youtube.com/embed/")).toBe("https://www.youtube.com/embed/");
    expect(playableUrl("https://www.youtube.com/watch?v=abc12345678")).toBe("https://www.youtube.com/watch?v=abc12345678");
    expect(playableUrl("https://vimeo.com/123")).toBe("https://vimeo.com/123");
  });

  it("起點、結束：和一般觀看網址相同（起點用 t，結束帶不進去）；播放清單頁沒有起點", () => {
    expect(urlWithRange("https://www.youtube.com/embed/abc12345678?start=30&end=60", 6, 15)).toBe("https://www.youtube.com/watch?v=abc12345678&t=6s");
    expect(urlWithRange("https://www.youtube.com/embed/abc12345678?start=30", 0, 15)).toBe("https://www.youtube.com/watch?v=abc12345678");
    expect(urlWithRange("https://www.youtube.com/embed/videoseries?list=PL1", 6)).toBe("https://www.youtube.com/playlist?list=PL1");
    expect(onlineRange("https://www.youtube.com/embed/abc12345678")).toEqual({ start: true, end: false });
    expect(onlineRange("https://www.youtube.com/embed/videoseries?list=PL1")).toEqual({ start: false, end: false });
    expect(onlineRange("https://www.youtube.com/playlist?list=PL1")).toEqual({ start: false, end: false });
  });

  it("線上影片頁（YouTube 官方範例的格式）：畫面照實說，送出的是一般觀看網址", async () => {
    const store = new MemoryStore();
    const items = [{ kind: "online", url: "https://www.youtube.com/embed/M7lc1UVf-VE", start: 6, end: 15 }];
    await store.writeBytes(packPath("p", "lec/video/video.json"), new TextEncoder().encode(JSON.stringify({ items })));
    await act(async () => root!.render(createElement(VideoPage, { store, projectId: "p", lectureDir: "lec", language: "zh-TW" })));
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    const lines = [...host.querySelectorAll(".online-range")].map((e) => e.textContent);
    expect(lines[0]).toBe("從 0:06 開始");
    expect(lines[1]).toContain("看到 0:15 為止");
    await click(host.querySelector(".online-card .btn")!);
    expect(vi.mocked(openExternal)).toHaveBeenLastCalledWith("https://www.youtube.com/watch?v=M7lc1UVf-VE&t=6s");
  });

  it("學習包檢查器：內嵌網址的 end 警告；播放清單的 start 也警告", () => {
    const f = makePack();
    const v = "ch01/s01/video/video.json";
    const items = [
      { kind: "online", url: "https://www.youtube.com/embed/abc12345678", start: 6, end: 15 },
      { kind: "online", url: "https://www.youtube.com/embed/videoseries?list=PL1", start: 6 },
    ];
    setText(f, v, JSON.stringify({ items }));
    const r = validatePack(f);
    const warns = r.issues.filter((i) => i.level === "warning" && (i.message.includes(END_MANUAL_WARNING) || i.message.includes(START_MANUAL_WARNING)));
    expect(warns.map((i) => `${i.path}：${i.message}`)).toEqual([`${v}：items[0]：${END_MANUAL_WARNING}`, `${v}：items[1]：${START_MANUAL_WARNING}`]);
  });
});

// ---------------------------------------------------------------------------
// #2 引擎回報的句子長度、英文縮寫
// ---------------------------------------------------------------------------

describe("#2 斷句：英文縮寫後面的句點不算句尾", () => {
  it("縮寫不斷句；原有的斷句照舊", () => {
    expect(splitSentences("Dr. Lee explains the first rule. Next one.")).toEqual(["Dr. Lee explains the first rule.", "Next one."]);
    expect(splitSentences("Mr. and Mrs. Smith agree, e.g. on rules (cf. Fig. 2). Done.")).toEqual(["Mr. and Mrs. Smith agree, e.g. on rules (cf. Fig. 2).", "Done."]);
    expect(splitSentences("Take vitamin C. It helps.")).toEqual(["Take vitamin C.", "It helps."]);
    expect(splitSentences("Hello there. How are you? Fine!")).toEqual(["Hello there.", "How are you?", "Fine!"]);
    expect(splitSentences("第一句。第二句！第三句？Really!? Wait... Then.")).toEqual(["第一句。", "第二句！", "第三句？", "Really!?", "Wait...", "Then."]);
    expect(splitSentences("價格 3.14 元。")).toEqual(["價格 3.14 元。"]);
  });
});

class FakeUtterance {
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onboundary: ((e: { charIndex: number; charLength?: number; name?: string }) => void) | null = null;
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

async function mountNarration(narration: string) {
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  const { front, slides } = parseSlides(`# 一\n\n<!--\n${narration}\n-->`);
  const deck: SlidesDeck = { slidesPath: "lec/video/slides.md", front, slides, timing: null };
  await act(async () => root!.render(createElement(Player, { deck, assets: { images: new Map(), audio: new Map() }, language: "en" })));
  return {
    narration: slides[0].narration,
    play: () => click(host.querySelector(".play-btn")!),
    subtitle: () => host.querySelector(".slide-subtitle")?.textContent ?? "",
  };
}

async function watch(p: { subtitle: () => string }, ms: number): Promise<string[]> {
  const seen: string[] = [];
  for (let t = 0; t < ms; t += 200) {
    await wait(200);
    const s = p.subtitle();
    if (seen[seen.length - 1] !== s) seen.push(s);
  }
  return seen;
}

describe("#2 引擎回報了句子的長度：界線照引擎自己的斷句", () => {
  it("我們切成兩句、引擎說是一句（Take vitamin C. It helps a lot.）：兩段都照估計出現，不跨到下一句", async () => {
    const engine = fakeSpeech();
    const first = "Take vitamin C. It helps a lot.";
    const p = await mountNarration(`${first} Next part.`);
    expect(narrationCues(p.narration, 1).map((c) => c.text)).toEqual(["Take vitamin C.", "It helps a lot.", "Next part."]);
    await p.play();
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 0, charLength: first.length, name: "sentence" }));
    expect(await watch(p, 12000)).toEqual(["Take vitamin C.", "It helps a lot."]);
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: p.narration.indexOf("Next"), charLength: 10, name: "sentence" }));
    expect(p.subtitle()).toBe("Next part.");
  });

  it("沒回報長度、只回報句首：Dr. Lee … 整句是同一段字幕，不會整句期間只顯示 Dr.", async () => {
    const engine = fakeSpeech();
    const p = await mountNarration("Dr. Lee explains the first rule. Next one.");
    await p.play();
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 0, name: "sentence" }));
    expect(await watch(p, 12000)).toEqual(["Dr. Lee explains the first rule."]);
  });
});

// ---------------------------------------------------------------------------
// #3 時鐘不超過這一頁的長度
// ---------------------------------------------------------------------------

describe("#3 時鐘不超過這一頁的長度", () => {
  function timedDeck(duration: number, audio: string | null = null): SlidesDeck {
    const { front, slides } = parseSlides("# 一");
    return { slidesPath: "lec/video/slides.md", front, slides, timing: [{ audio, duration }] };
  }

  it("停留 3.8 秒的無聲投影片：播完顯示 0:03 / 0:03（換頁前的停頓不算）", async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    await act(async () => root!.render(createElement(Player, { deck: timedDeck(3.8), assets: { images: new Map(), audio: new Map() }, language: "zh-TW" })));
    await click(host.querySelector(".play-btn")!);
    for (let i = 0; i < 25; i++) await wait(200);
    expect(host.querySelector(".slide-finished")).not.toBeNull();
    expect(host.querySelector(".clock")?.textContent).toContain("0:03 / 0:03");
  });

  it("音檔實際比 timing 記的長：畫面時間停在這一頁的長度", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const assets = { images: new Map(), audio: new Map([["a/1.mp3", "blob:one"]]) };
    await act(async () => root!.render(createElement(Player, { deck: timedDeck(3, "a/1.mp3"), assets, language: "zh-TW" })));
    const audio = host.querySelector("audio")!;
    Object.defineProperty(audio, "currentTime", { configurable: true, get: () => 4.6 });
    await act(async () => void audio.dispatchEvent(new Event("timeupdate")));
    expect(host.querySelector(".clock")?.textContent).toContain("0:03 / 0:03");
    expect((host.querySelector(".slides-progress .fill") as HTMLElement | null)?.style.width ?? "100%").toBe("100%");
  });
});
