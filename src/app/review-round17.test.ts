// @vitest-environment jsdom
/** 第十七輪審查：系統語音不能用時的投影片、切走時釋放媒體網址、線上影片的起點。每一條對應回歸測試。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSlides } from "../pack/markdown";
import { START_MANUAL_WARNING } from "../pack/onlineVideo";
import { makePack, setText } from "../pack/testing";
import { validatePack } from "../pack/validate";
import { openExternal } from "../platform/openExternal";
import { packPath } from "../projects/projects";
import { MemoryStore } from "../storage/memory";
import SlidesPlayer, { Player } from "./SlidesPlayer";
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

async function wait(ms: number) {
  await act(async () => void vi.advanceTimersByTime(ms));
}

// ---------------------------------------------------------------------------
// #1 系統語音：jsdom 沒有語音引擎，用模擬的（事件由測試觸發）
// ---------------------------------------------------------------------------

class FakeUtterance {
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  lang = "";
  rate = 1;
  voice: unknown = null;
  constructor(public text: string) {}
}

/** 模擬的語音引擎。cancelFires：停止朗讀時當場對唸到一半的那一句送出的事件（有些瀏覽器會送「唸完」或「中斷」） */
function fakeSpeech(cancelFires: "none" | "end" | "interrupted" = "none") {
  const engine = {
    spoken: [] as FakeUtterance[],
    speak(u: FakeUtterance) {
      engine.spoken.push(u);
    },
    cancel() {
      const last = engine.spoken[engine.spoken.length - 1];
      if (cancelFires === "end") last?.onend?.();
      if (cancelFires === "interrupted") last?.onerror?.({ error: "interrupted" });
    },
    getVoices: () => [],
  };
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: engine });
  (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = FakeUtterance;
  return engine;
}

/** 沒有 timing.json 的投影片（用系統語音朗讀旁白）；旁白很短，每頁預估 3 秒 */
function speechDeck(pages = 3): SlidesDeck {
  const md = Array.from({ length: pages }, (_, i) => `# 第 ${i + 1} 頁\n\n<!-- 第${i + 1}頁旁白 -->`).join("\n\n---\n\n");
  const { front, slides } = parseSlides(md);
  return { slidesPath: "lecture/video/slides.md", front, slides, timing: null };
}

async function mountSpeech(pages = 3) {
  vi.useFakeTimers();
  await act(async () => root!.render(createElement(Player, { deck: speechDeck(pages), assets: { images: new Map(), audio: new Map() }, language: "zh-TW" })));
  return {
    playButton: () => host.querySelector(".play-btn") as HTMLButtonElement,
    segments: () => [...host.querySelectorAll<HTMLButtonElement>(".slides-progress button")],
    page: () => [...host.querySelectorAll(".slides-progress button")].findIndex((b) => b.classList.contains("on")),
    playing: () => (host.querySelector(".play-btn")?.textContent ?? "").includes("⏸"),
    note: () => host.textContent ?? "",
  };
}

const VOICE_FAILED = "系統語音無法使用";

describe("#1 系統語音不能用時，投影片照樣依時間翻頁", () => {
  it("引擎報錯：這一頁從已經播過的秒數繼續計時，之後各頁依時間翻頁，按鈕仍是暫停", async () => {
    const engine = fakeSpeech();
    const p = await mountSpeech();
    await click(p.playButton());
    expect(engine.spoken).toHaveLength(1);
    await act(async () => engine.spoken[0].onstart?.()); // 第十八輪：時鐘從真的開始唸才開始走
    await wait(1000);
    await act(async () => engine.spoken[0].onerror?.({ error: "synthesis-unavailable" }));
    expect(p.note()).toContain(VOICE_FAILED);
    expect(p.playing()).toBe(true);
    // 預估 3 秒 + 換頁停頓 0.4 秒，已經過 1 秒：再 2.4 秒換頁（不是從頭再等 3.4 秒）
    await wait(2300);
    expect(p.page()).toBe(0);
    await wait(200);
    expect(p.page()).toBe(1);
    // 之後的頁面不再呼叫語音引擎，依時間翻頁
    await wait(3500);
    expect(p.page()).toBe(2);
    expect(engine.spoken).toHaveLength(1);
    expect(p.playing()).toBe(true);
  });

  it("引擎完全沒有反應（沒有任何事件）：5 秒後改為依時間翻頁、這一頁從頭計時", async () => {
    const engine = fakeSpeech();
    const p = await mountSpeech();
    await click(p.playButton());
    await wait(4900);
    expect(p.page()).toBe(0);
    expect(p.note()).not.toContain(VOICE_FAILED);
    await wait(200);
    await wait(10);
    expect(p.note()).toContain(VOICE_FAILED);
    // 第十八輪：一直沒開始唸，這一頁從 0 秒算起，完整停留 3 + 0.4 秒
    expect(p.page()).toBe(0);
    await wait(3300);
    expect(p.page()).toBe(0);
    await wait(200);
    expect(p.page()).toBe(1);
    expect(engine.spoken).toHaveLength(1);
  });

  it("開始唸了卻停住、不再送出事件：超過預估長度 ×2 + 10 秒就換頁，語音照常使用", async () => {
    const engine = fakeSpeech();
    const p = await mountSpeech();
    await click(p.playButton());
    await act(async () => engine.spoken[0].onstart?.());
    await wait(15900);
    expect(p.page()).toBe(0);
    await wait(200);
    expect(p.page()).toBe(1);
    expect(p.note()).not.toContain(VOICE_FAILED);
    expect(engine.spoken).toHaveLength(2);
  });

  it("正常唸完照常換頁（不會被停住的保護提早換頁）", async () => {
    const engine = fakeSpeech();
    const p = await mountSpeech();
    await click(p.playButton());
    await act(async () => engine.spoken[0].onstart?.());
    await wait(8000); // 唸得比預估慢
    expect(p.page()).toBe(0);
    await act(async () => engine.spoken[0].onend?.());
    await wait(500);
    expect(p.page()).toBe(1);
  });

  it("暫停時引擎當場送出「唸完」：不會換頁", async () => {
    const engine = fakeSpeech("end");
    const p = await mountSpeech();
    await click(p.playButton());
    await act(async () => engine.spoken[0].onstart?.());
    await wait(1000);
    await click(p.playButton());
    expect(p.playing()).toBe(false);
    await wait(2000);
    expect(p.page()).toBe(0);
  });

  it("停止朗讀收到的「中斷」不算故障：暫停後再播放照常用系統語音", async () => {
    const engine = fakeSpeech("interrupted");
    const p = await mountSpeech();
    await click(p.playButton());
    await act(async () => engine.spoken[0].onstart?.());
    await click(p.playButton());
    await click(p.playButton());
    expect(engine.spoken).toHaveLength(2);
    expect(p.note()).not.toContain(VOICE_FAILED);
  });

  it("換頁後，舊的朗讀晚到的「唸完」「錯誤」都不理", async () => {
    const engine = fakeSpeech();
    const p = await mountSpeech();
    await click(p.playButton());
    await act(async () => engine.spoken[0].onstart?.());
    await click(p.segments()[2]);
    expect(engine.spoken).toHaveLength(2);
    await act(async () => {
      engine.spoken[0].onend?.();
      engine.spoken[0].onerror?.({ error: "synthesis-failed" });
    });
    await wait(1000);
    expect(p.page()).toBe(2);
    expect(p.note()).not.toContain(VOICE_FAILED);
    // 目前這一句唸完：最後一頁，播完
    await act(async () => engine.spoken[1].onend?.());
    await wait(500);
    expect(p.playing()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// #2 切走時釋放媒體網址（瀏覽器版用 Blob 網址）
// ---------------------------------------------------------------------------

/** 讀檔要等測試放行的記憶體儲存（沒有 fileUrl：和瀏覽器版一樣走 Blob 網址） */
class GatedStore extends MemoryStore {
  reads: string[] = [];
  private gates: Array<() => void> = [];
  override async readBlob(path: string, type = ""): Promise<Blob> {
    this.reads.push(path);
    await new Promise<void>((resolve) => this.gates.push(resolve));
    return new Blob([new Uint8Array([1, 2, 3])], { type });
  }
  /** 放行目前在等的讀取 */
  async release() {
    await act(async () => {
      this.gates.splice(0).forEach((go) => go());
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

function blobUrls() {
  let n = 0;
  const made: string[] = [];
  const revoked: string[] = [];
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: () => {
      const u = `blob:test-${++n}`;
      made.push(u);
      return u;
    },
  });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: (u: string) => void revoked.push(u) });
  return { made, revoked };
}

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

describe("#2 載入中切走：還在讀的檔案讀完立刻釋放，剩下的不再讀", () => {
  function audioDeck(): SlidesDeck {
    const { front, slides } = parseSlides("# 一\n\n---\n\n# 二\n\n---\n\n# 三");
    return { slidesPath: "lec/video/slides.md", front, slides, timing: ["a/1.mp3", "a/2.mp3", "a/3.mp3"].map((audio) => ({ audio, duration: 3 })) };
  }

  it("投影片：讀第一個音檔時切走", async () => {
    const urls = blobUrls();
    const store = new GatedStore();
    await act(async () => root!.render(createElement(SlidesPlayer, { store, projectId: "p", deck: audioDeck(), language: "zh-TW" })));
    await settle();
    expect(store.reads).toHaveLength(1);
    await act(async () => root!.render(createElement("div")));
    await store.release();
    await settle();
    expect(store.reads).toHaveLength(1); // 剩下的兩個不再讀
    expect(urls.made).toHaveLength(1);
    expect(urls.revoked).toEqual(urls.made); // 切走後才建好的網址立刻釋放
  });

  it("投影片：全部讀完後關掉，每個網址都釋放", async () => {
    const urls = blobUrls();
    const store = new GatedStore();
    await act(async () => root!.render(createElement(SlidesPlayer, { store, projectId: "p", deck: audioDeck(), language: "zh-TW" })));
    for (let i = 0; i < 3; i++) {
      await settle();
      await store.release();
    }
    expect(host.querySelector(".slides-player")).not.toBeNull();
    expect(urls.made).toHaveLength(3);
    expect(urls.revoked).toEqual([]);
    await act(async () => root!.render(createElement("div")));
    expect([...urls.revoked].sort()).toEqual([...urls.made].sort());
  });

  it("影片檔頁籤：讀影片時切到別的頁籤，影片網址釋放、字幕不再讀", async () => {
    const urls = blobUrls();
    const store = new GatedStore();
    const items = [
      { kind: "file", path: "a.mp4", subtitles: "a.vtt" },
      { kind: "online", url: "https://example.com/v" },
    ];
    await store.writeBytes(packPath("p", "lec/video/video.json"), new TextEncoder().encode(JSON.stringify({ items })));
    await act(async () => root!.render(createElement(VideoPage, { store, projectId: "p", lectureDir: "lec", language: "zh-TW" })));
    await settle();
    expect(store.reads).toHaveLength(1);
    await click(host.querySelectorAll(".video-tabs button")[1]);
    await store.release();
    await settle();
    expect(store.reads).toHaveLength(1);
    expect(urls.made).toHaveLength(1);
    expect(urls.revoked).toEqual(urls.made);
    expect(host.querySelector(".online-card")).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// #3 線上影片的起點
// ---------------------------------------------------------------------------

describe("#3 線上影片：能帶入起點的網址都帶入，不能的照實說", () => {
  it("各種網址", () => {
    // 第十八輪：Vimeo 的時間改用官方說明的寫法（1m30s）
    expect(urlWithRange("https://vimeo.com/123456", 90)).toBe("https://vimeo.com/123456#t=1m30s");
    expect(urlWithRange("https://www.bilibili.com/video/BV1xx411c7mD", 90)).toBe("https://www.bilibili.com/video/BV1xx411c7mD?t=90");
    expect(urlWithRange("https://cdn.example.com/v/lecture.mp4", 90)).toBe("https://cdn.example.com/v/lecture.mp4#t=90");
    expect(urlWithRange("https://cdn.example.com/v/lecture.MP4?sig=1", 90, 120)).toBe("https://cdn.example.com/v/lecture.MP4?sig=1#t=90,120");
    expect(urlWithRange("https://m.youtube.com/watch?v=abc12345678", 75.8)).toBe("https://m.youtube.com/watch?v=abc12345678&t=75s");
    // 帶不進去：原樣回傳
    expect(urlWithRange("https://cdn.example.com/a.mp4#intro", 90)).toBe("https://cdn.example.com/a.mp4#intro");
    expect(urlWithRange("https://example.com/watch?id=1", 90)).toBe("https://example.com/watch?id=1");
    expect(urlWithRange("https://notyoutube.com/watch?v=abc12345678", 90)).toBe("https://notyoutube.com/watch?v=abc12345678");
    expect(onlineRange("https://cdn.example.com/a.mp4#intro").start).toBe(false);
    expect(onlineRange("https://example.com/watch?id=1").start).toBe(false);
    expect(onlineRange("https://player.vimeo.com/video/1").start).toBe(true);
  });

  async function openOnline(url: string, start: number) {
    const store = new MemoryStore();
    await store.writeBytes(packPath("p", "lec/video/video.json"), new TextEncoder().encode(JSON.stringify({ items: [{ kind: "online", url, start }] })));
    await act(async () => root!.render(createElement(VideoPage, { store, projectId: "p", lectureDir: "lec", language: "zh-TW" })));
    await settle();
    return [...host.querySelectorAll(".online-range")].map((e) => e.textContent).join(" / ");
  }

  it("線上 MP4 設 start: 90：畫面寫從 1:30 開始，交給瀏覽器的網址也帶著起點", async () => {
    expect(await openOnline("https://cdn.example.com/lecture.mp4", 90)).toBe("從 1:30 開始");
    await click(host.querySelector(".online-card .btn")!);
    expect(vi.mocked(openExternal)).toHaveBeenLastCalledWith("https://cdn.example.com/lecture.mp4#t=90");
  });

  it("帶不進起點的網站：畫面請使用者自己拖到起點", async () => {
    const text = await openOnline("https://example.com/watch?id=1", 90);
    expect(text).toContain("起點 1:30");
    expect(text).toContain("請自己拖到這個時間");
    await click(host.querySelector(".online-card .btn")!);
    expect(vi.mocked(openExternal)).toHaveBeenLastCalledWith("https://example.com/watch?id=1");
  });

  it("學習包檢查器：帶不進起點的網站設了 start 給警告（不是錯誤）", () => {
    const f = makePack();
    const v = "ch01/s01/video/video.json";
    const items = [
      { kind: "online", url: "https://example.com/watch?id=1", start: 90 },
      { kind: "online", url: "https://www.youtube.com/watch?v=abc12345678", start: 90 },
      { kind: "online", url: "https://cdn.example.com/a.mp4", start: 90 },
      { kind: "online", url: "https://example.com/other", start: 0 },
    ];
    setText(f, v, JSON.stringify({ items }));
    const r = validatePack(f);
    expect(r.ok).toBe(true);
    const warns = r.issues.filter((i) => i.level === "warning" && i.message.includes(START_MANUAL_WARNING));
    expect(warns.map((i) => `${i.path}：${i.message}`)).toEqual([`${v}：items[0]：${START_MANUAL_WARNING}`]);
  });
});
