// @vitest-environment jsdom
/** 第十五輪審查（日常操作）：匯出連結的括號與格式字元、投影片播放器的音檔與鍵盤。每一條對應一個回歸測試。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatMarkdown, linkPath } from "../export/markdown";
import { renderMarkdown } from "../lib/markdown";
import { parseSlides } from "../pack/markdown";
import type { ChatMessage } from "../session/types";
import { Player } from "./SlidesPlayer";
import type { SlidesDeck } from "./video";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("#1 附件檔名含括號或格式字元的匯出連結", () => {
  it("括號也編碼：不成對的 ) 不會截斷連結網址", () => {
    expect(linkPath("appendix/1) Homework.txt")).toBe("appendix/1%29%20Homework.txt");
    expect(linkPath("appendix/Homework (draft.txt")).toBe("appendix/Homework%20%28draft.txt");
  });

  it("用 App 的 Markdown 實際顯示：連結指到正確的檔案，連結文字就是原檔名", () => {
    const names = ["1) Homework.txt", "Homework (draft.txt", "*重點*_v2 `x` $5 與 $10 ~~刪~~ <b> &amp; [final].txt"];
    const chat = [
      {
        role: "user",
        text: "請看作業",
        time: "2026-11-19T10:00:00Z",
        attachments: names.map((name, i) => ({ id: `a${i}`, name, kind: "text", mime: "text/plain", size: 1, path: `attachments/a${i}.txt` })),
      },
    ] as unknown as ChatMessage[];
    const links = new Map(names.map((name, i) => [`a${i}`, `appendix/${name}`]));
    const box = document.createElement("div");
    box.innerHTML = renderMarkdown(chatMarkdown("第 1 刷", chat, links));
    const anchors = [...box.querySelectorAll("a")];
    expect(anchors.map((a) => a.textContent)).toEqual(names);
    expect(anchors.map((a) => decodeURIComponent(a.getAttribute("href") ?? ""))).toEqual(names.map((n) => `appendix/${n}`));
    // 沒有被當成強調、程式碼、數學式或 HTML
    expect(box.querySelector("em, strong, code, s, del, .katex, b")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 播放器：jsdom 沒有真的音檔，播放、暫停、播完、播放位置用模擬的
// ---------------------------------------------------------------------------

interface FakeAudio {
  ended: boolean;
  currentTime: number;
  plays: number;
}

let fake: FakeAudio;
let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  fake = { ended: false, currentTime: 0, plays: 0 };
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
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function deckOf(audio: Array<string | null>): SlidesDeck {
  const { front, slides } = parseSlides(audio.map((_, i) => `# 第 ${i + 1} 頁`).join("\n\n---\n\n"));
  return { slidesPath: "lecture/video/slides.md", front, slides, timing: audio.map((a) => ({ audio: a, duration: 3 })) };
}

async function mount(audio: Array<string | null>, urls: Record<string, string>) {
  root = createRoot(host);
  const assets = { images: new Map<string, string>(), audio: new Map(Object.entries(urls)) };
  await act(async () => root!.render(createElement(Player, { deck: deckOf(audio), assets, language: "zh-TW" })));
  const q = <T extends Element>(sel: string) => host.querySelector(sel) as T;
  return {
    audio: q<HTMLAudioElement>("audio"),
    playButton: q<HTMLButtonElement>(".play-btn"),
    rate: q<HTMLSelectElement>("select"),
    subs: q<HTMLInputElement>("input[type=checkbox]"),
    shell: q<HTMLDivElement>(".slides-player"),
    segments: () => [...host.querySelectorAll<HTMLButtonElement>(".slides-progress button")],
    page: () => [...host.querySelectorAll(".slides-progress button")].findIndex((b) => b.classList.contains("on")),
  };
}

async function click(el: Element) {
  await act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

async function pressKey(el: Element, key: string): Promise<KeyboardEvent> {
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  await act(async () => void el.dispatchEvent(e));
  return e;
}

async function setRate(select: HTMLSelectElement, value: string) {
  select.value = value;
  await act(async () => void select.dispatchEvent(new Event("change", { bubbles: true })));
}

async function finishNarration(audio: HTMLAudioElement) {
  fake.ended = true;
  await act(async () => void audio.dispatchEvent(new Event("ended")));
}

describe("#2 旁白播完、等換頁時調速或暫停", () => {
  it("調速不會重播這一頁，照樣換到下一頁", async () => {
    const p = await mount(["audio/1.mp3", "audio/2.mp3"], { "audio/1.mp3": "blob:one", "audio/2.mp3": "blob:two" });
    await click(p.playButton);
    expect(fake.plays).toBe(1);
    await finishNarration(p.audio);
    await setRate(p.rate, "2");
    expect(fake.plays).toBe(1); // 沒有對播完的音檔再呼叫 play()（那會從頭播）
    await act(async () => void vi.advanceTimersByTime(250)); // 停頓 0.4 秒 ÷ 2×
    expect(p.page()).toBe(1);
    expect(p.audio.getAttribute("src")).toBe("blob:two");
    expect(fake.plays).toBe(2);
  });

  it("暫停後又按播放：不重播，直接換頁", async () => {
    const p = await mount(["audio/1.mp3", "audio/2.mp3"], { "audio/1.mp3": "blob:one", "audio/2.mp3": "blob:two" });
    await click(p.playButton);
    await finishNarration(p.audio);
    await click(p.playButton); // 暫停（排好的換頁取消）
    await act(async () => void vi.advanceTimersByTime(1000));
    expect(p.page()).toBe(0);
    await click(p.playButton); // 播放
    expect(fake.plays).toBe(1);
    await act(async () => void vi.advanceTimersByTime(500));
    expect(p.page()).toBe(1);
  });

  it("播放中調速只改速度，不會從頭播", async () => {
    const p = await mount(["audio/1.mp3"], { "audio/1.mp3": "blob:one" });
    await click(p.playButton);
    fake.currentTime = 1.5;
    await setRate(p.rate, "1.5");
    expect(fake.currentTime).toBe(1.5);
    expect(p.audio.playbackRate).toBe(1.5);
  });
});

describe("#3 兩頁共用同一個音檔", () => {
  it("手動切到另一頁從頭播；點目前這一頁也從頭播", async () => {
    const p = await mount(["audio/same.mp3", "audio/same.mp3"], { "audio/same.mp3": "blob:same" });
    await click(p.playButton);
    fake.currentTime = 1.5;
    await click(p.segments()[1]);
    expect(p.page()).toBe(1);
    expect(p.audio.getAttribute("src")).toBe("blob:same");
    expect(fake.currentTime).toBe(0);
    fake.currentTime = 2;
    await click(p.segments()[1]); // 點目前這一頁：重播
    expect(fake.currentTime).toBe(0);
  });

  it("自動換到用同一個音檔的下一頁：從頭播，不會因為上一頁播完而直接跳過", async () => {
    const p = await mount(["audio/same.mp3", "audio/same.mp3", null], { "audio/same.mp3": "blob:same" });
    await click(p.playButton);
    await finishNarration(p.audio);
    await act(async () => void vi.advanceTimersByTime(500));
    expect(p.page()).toBe(1);
    expect(fake.ended).toBe(false);
    expect(fake.plays).toBe(2);
    await act(async () => void vi.advanceTimersByTime(1000));
    expect(p.page()).toBe(1); // 還在播第 2 頁的旁白
  });
});

describe("#4 鍵盤：表單元件自己的按鍵", () => {
  it("字幕勾選框上的空白鍵不會播放（也不攔下勾選）；← → 仍然換頁", async () => {
    const p = await mount(["audio/1.mp3", "audio/2.mp3"], { "audio/1.mp3": "blob:one", "audio/2.mp3": "blob:two" });
    const e = await pressKey(p.subs, " ");
    expect(e.defaultPrevented).toBe(false);
    expect(fake.plays).toBe(0);
    expect(p.playButton.textContent).toContain("▶");
    await pressKey(p.subs, "ArrowRight");
    expect(p.page()).toBe(1);
  });

  it("語速選單上的按鍵全部交給選單：→ 不換頁、空白鍵不播放", async () => {
    const p = await mount(["audio/1.mp3", "audio/2.mp3"], { "audio/1.mp3": "blob:one", "audio/2.mp3": "blob:two" });
    await pressKey(p.rate, "ArrowRight");
    expect(p.page()).toBe(0);
    const e = await pressKey(p.rate, " ");
    expect(e.defaultPrevented).toBe(false);
    expect(fake.plays).toBe(0);
  });

  it("播放器本身與按鈕上：空白鍵仍是播放／暫停", async () => {
    const p = await mount(["audio/1.mp3", "audio/2.mp3"], { "audio/1.mp3": "blob:one", "audio/2.mp3": "blob:two" });
    const e = await pressKey(p.shell, " ");
    expect(e.defaultPrevented).toBe(true);
    expect(fake.plays).toBe(1);
    await pressKey(p.segments()[1], " "); // 焦點在進度條的按鈕上：暫停，不是再換一頁
    expect(p.page()).toBe(0);
    expect(p.playButton.textContent).toContain("▶");
  });
});
