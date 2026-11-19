// @vitest-environment jsdom
/** 第二十輪審查：只回報句首或位置 0 的語音引擎、唸完時的時鐘、YouTube 內嵌網址。每一條對應回歸測試。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSlides } from "../pack/markdown";
import { END_MANUAL_WARNING } from "../pack/onlineVideo";
import { makePack, setText } from "../pack/testing";
import { validatePack } from "../pack/validate";
import { openExternal } from "../platform/openExternal";
import { packPath } from "../projects/projects";
import { MemoryStore } from "../storage/memory";
import { Player } from "./SlidesPlayer";
import { narrationCues, onlineRange, sentenceEnd, urlWithRange, type SlidesDeck } from "./video";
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
// 系統語音（模擬引擎；位置回報由測試觸發）
// ---------------------------------------------------------------------------

class FakeUtterance {
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onboundary: ((e: { charIndex: number; name?: string }) => void) | null = null;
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
/** 一個長句（超過 40 字）：字幕切成三段 */
const LONG = `${"甲".repeat(30)}，${"乙".repeat(30)}，${"丙".repeat(30)}。`;
const NEXT = "下一句話。";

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
    finished: () => !!host.querySelector(".slide-finished"),
  };
}

const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

/** 每 200 毫秒記一次字幕，回傳依序出現過的字幕（連續相同的只記一次） */
async function watch(p: { subtitle: () => string }, ms: number): Promise<string[]> {
  const seen: string[] = [];
  for (let t = 0; t < ms; t += 200) {
    await wait(200);
    const s = p.subtitle();
    if (seen[seen.length - 1] !== s) seen.push(s);
  }
  return seen;
}

describe("#1 引擎只回報句首：長句的每一段照估計依序出現，但不跨句", () => {
  it("每一段字幕記下它屬於哪一句", () => {
    const cues = narrationCues(LONG + NEXT, 20);
    expect(cues.map((c) => c.sentence)).toEqual([0, 0, 0, 1]);
    expect(sentenceEnd(cues, cues[0])).toBe(cues[2].end);
  });

  it("只回報句首（以句為單位）：三段依序出現，停在第一句的最後一段，等下一句的回報才換", async () => {
    const engine = fakeSpeech();
    const p = await mountNarration(LONG + NEXT);
    const segments = narrationCues(p.narration, 1).map((c) => c.text);
    expect(segments).toHaveLength(4);
    await p.play();
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 0, name: "sentence" }));
    // 預估 21.8 秒，第一句約 20.7 秒；多等一會兒：照估計早就該到下一句了
    expect(await watch(p, 26000)).toEqual(segments.slice(0, 3));
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: p.narration.indexOf(NEXT), name: "sentence" }));
    expect(p.subtitle()).toBe(NEXT);
  });

  it("引擎沒說明單位：當作以句回報（一樣不跨句）", async () => {
    const engine = fakeSpeech();
    const p = await mountNarration(FIRST + SECOND);
    await p.play();
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 0 }));
    expect(await watch(p, 4000)).toEqual([FIRST]);
  });
});

describe("#1 引擎不提供位置（一律回報 0）：改回純估計", () => {
  it("以詞回報、位置都是 0：字幕照估計換句，時鐘不會卡在開頭", async () => {
    const engine = fakeSpeech();
    const p = await mountNarration(FIRST + SECOND);
    await p.play();
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 0, name: "word" }));
    await wait(300);
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 0, name: "word" }));
    expect(await watch(p, 3000)).toEqual([FIRST, SECOND]);
    expect(p.clock().startsWith("0:03")).toBe(true);
  });

  it("以句回報、位置都是 0：第二句的回報（還是 0）之後改回估計", async () => {
    const engine = fakeSpeech();
    const p = await mountNarration(FIRST + SECOND);
    await p.play();
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 0, name: "sentence" }));
    await wait(2600);
    expect(p.subtitle()).toBe(FIRST); // 第一句的回報設了界線
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 0, name: "sentence" }));
    expect(await watch(p, 1000)).toEqual([SECOND]);
  });

  it("同一處先回報句、再回報詞（位置都是 0）不算不提供位置：之後的位置照常使用", async () => {
    const engine = fakeSpeech();
    const p = await mountNarration(FIRST + SECOND);
    await p.play();
    await act(async () => {
      engine.spoken[0].onboundary?.({ charIndex: 0, name: "sentence" });
      engine.spoken[0].onboundary?.({ charIndex: 0, name: "word" });
      engine.spoken[0].onboundary?.({ charIndex: 3, name: "word" });
    });
    // 以詞回報：最多走到這一段的結尾，停頓時不會先跑進第二句
    expect(await watch(p, 4000)).toEqual([FIRST]);
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: FIRST.length, name: "word" }));
    expect(p.subtitle()).toBe(SECOND);
  });

  it("以詞回報：同一段裡位置落在時鐘後面時不往回拉", async () => {
    const engine = fakeSpeech();
    const p = await mountNarration(FIRST + SECOND);
    await p.play();
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 5, name: "word" }));
    await wait(1000);
    const before = p.clock();
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 1, name: "word" }));
    expect(p.clock()).toBe(before);
  });
});

describe("#2 唸完時，時鐘一律走到這一頁的結尾", () => {
  it("沒有位置回報、唸得比估計快：唸完顯示 0:04 / 0:04（不是 0:01）", async () => {
    const engine = fakeSpeech();
    const p = await mountNarration(FIRST + SECOND);
    await p.play();
    await act(async () => engine.spoken[0].onstart?.());
    await wait(1000);
    await act(async () => engine.spoken[0].onend?.());
    expect(p.clock()).toBe("0:04 / 0:04");
    await wait(500);
    expect(p.finished()).toBe(true);
    expect(p.clock()).toBe("0:04 / 0:04");
  });

  it("唸得比估計慢：時鐘最多到這一頁的長度（不會出現 0:08 / 0:04）", async () => {
    const engine = fakeSpeech();
    const p = await mountNarration(FIRST + SECOND);
    await p.play();
    await act(async () => engine.spoken[0].onstart?.());
    await wait(8000);
    expect(p.clock()).toBe("0:04 / 0:04");
    expect(p.subtitle()).toBe(SECOND);
    await act(async () => engine.spoken[0].onend?.());
    await wait(500);
    expect(p.finished()).toBe(true);
    expect(p.clock()).toBe("0:04 / 0:04");
  });
});

// ---------------------------------------------------------------------------
// #3 YouTube 內嵌網址
// ---------------------------------------------------------------------------

describe("#3 YouTube 內嵌網址（第二十一輪改成：一律用一般觀看網址打開）", () => {
  // 內嵌播放器要求 Referer，直接打開會出現錯誤 153（第二十一輪審查）：上一輪寫入 start、end 的做法實際播不了
  const EMBED = "https://www.youtube.com/embed/abc12345678?start=30&end=60&rel=0";

  it("學習包改成 90～120 秒：打開一般觀看網址、起點用 t，結束帶不進去", () => {
    expect(urlWithRange(EMBED, 90, 120)).toBe("https://www.youtube.com/watch?v=abc12345678&t=90s");
    expect(urlWithRange(EMBED, 0, 45)).toBe("https://www.youtube.com/watch?v=abc12345678");
    expect(urlWithRange("https://www.youtube-nocookie.com/embed/abc12345678", 90, 120.5)).toBe("https://www.youtube.com/watch?v=abc12345678&t=90s");
  });

  it("只有 start：起點用 t；兩個都沒填：網址自己的 start 轉成 t", () => {
    expect(urlWithRange(EMBED, 40)).toBe("https://www.youtube.com/watch?v=abc12345678&t=40s");
    expect(urlWithRange(EMBED)).toBe("https://www.youtube.com/watch?v=abc12345678&t=30s");
  });

  it("內嵌網址和一般觀看網址一樣：能跳到起點、不能停在結束時間", () => {
    expect(onlineRange(EMBED)).toEqual({ start: true, end: false });
    expect(onlineRange("https://www.youtube-nocookie.com/embed/abc12345678")).toEqual({ start: true, end: false });
    expect(onlineRange("https://www.youtube.com/watch?v=abc12345678")).toEqual({ start: true, end: false });
  });

  it("線上影片頁：起點自動跳、結束請使用者自己停下，送出的是一般觀看網址", async () => {
    const store = new MemoryStore();
    const items = [{ kind: "online", url: EMBED, start: 90, end: 120 }];
    await store.writeBytes(packPath("p", "lec/video/video.json"), new TextEncoder().encode(JSON.stringify({ items })));
    await act(async () => root!.render(createElement(VideoPage, { store, projectId: "p", lectureDir: "lec", language: "zh-TW" })));
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    const lines = [...host.querySelectorAll(".online-range")].map((e) => e.textContent);
    expect(lines[0]).toBe("從 1:30 開始");
    expect(lines[1]).toContain("看到 2:00 為止");
    await click(host.querySelector(".online-card .btn")!);
    expect(vi.mocked(openExternal)).toHaveBeenLastCalledWith("https://www.youtube.com/watch?v=abc12345678&t=90s");
  });

  it("學習包檢查器：內嵌網址設了 end 一樣警告（和一般觀看網址相同）", () => {
    const f = makePack();
    const v = "ch01/s01/video/video.json";
    const items = [
      { kind: "online", url: EMBED, start: 90, end: 120 },
      { kind: "online", url: "https://www.youtube.com/watch?v=abc12345678", start: 90, end: 120 },
    ];
    setText(f, v, JSON.stringify({ items }));
    const r = validatePack(f);
    const warns = r.issues.filter((i) => i.level === "warning" && i.message.includes(END_MANUAL_WARNING));
    expect(warns.map((i) => `${i.path}：${i.message}`)).toEqual([`${v}：items[0]：${END_MANUAL_WARNING}`, `${v}：items[1]：${END_MANUAL_WARNING}`]);
  });
});
