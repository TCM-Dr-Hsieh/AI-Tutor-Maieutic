// @vitest-environment jsdom
/** 第二十二輪審查：不帶斜線的 YouTube 內嵌播放清單、原網址的結束時間、英文縮寫的句尾。每一條對應回歸測試。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSlides } from "../pack/markdown";
import { EMBED_END_WARNING, END_MANUAL_WARNING, playableUrl, START_MANUAL_WARNING, UNPLAYABLE_EMBED_WARNING } from "../pack/onlineVideo";
import { makePack, setText } from "../pack/testing";
import { validatePack } from "../pack/validate";
import { openExternal } from "../platform/openExternal";
import { packPath } from "../projects/projects";
import { MemoryStore } from "../storage/memory";
import { Player } from "./SlidesPlayer";
import { effectiveRange, narrationCues, onlineRange, splitSentences, unplayableEmbed, urlWithRange, type SlidesDeck } from "./video";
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

async function openOnline(item: Record<string, unknown>) {
  const store = new MemoryStore();
  await store.writeBytes(packPath("p", "lec/video/video.json"), new TextEncoder().encode(JSON.stringify({ items: [{ kind: "online", ...item }] })));
  await act(async () => root!.render(createElement(VideoPage, { store, projectId: "p", lectureDir: "lec", language: "zh-TW" })));
  await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  return {
    lines: [...host.querySelectorAll(".online-range")].map((e) => e.textContent),
    embedNote: host.querySelector(".online-embed")?.textContent ?? null,
  };
}

function warningsFor(items: Array<Record<string, unknown>>, ...kinds: string[]): string[] {
  const f = makePack();
  setText(f, "ch01/s01/video/video.json", JSON.stringify({ items: items.map((it) => ({ kind: "online", ...it })) }));
  const r = validatePack(f);
  return r.issues.filter((i) => i.level === "warning" && kinds.some((k) => i.message.includes(k))).map((i) => i.message);
}

// ---------------------------------------------------------------------------
// #1 不帶斜線的 /embed?listType=…
// ---------------------------------------------------------------------------

const OFFICIAL_PLAYLIST = "https://www.youtube.com/embed?listType=playlist&list=PLC77007E23FF423C6";

describe("#1 YouTube 官方的播放清單內嵌格式（/embed?listType=playlist&list=…）", () => {
  it("改開播放清單頁；沒寫 listType 也一樣", () => {
    expect(playableUrl(OFFICIAL_PLAYLIST)).toBe("https://www.youtube.com/playlist?list=PLC77007E23FF423C6");
    expect(playableUrl("https://www.youtube-nocookie.com/embed?list=PL1")).toBe("https://www.youtube.com/playlist?list=PL1");
    expect(urlWithRange(OFFICIAL_PLAYLIST, 90)).toBe("https://www.youtube.com/playlist?list=PLC77007E23FF423C6");
    expect(onlineRange(OFFICIAL_PLAYLIST)).toEqual({ start: false, end: false });
    expect(unplayableEmbed(OFFICIAL_PLAYLIST)).toBe(false);
  });

  it("轉不了的內嵌網址（user_uploads、沒有影片也沒有播放清單）：原樣、標成可能無法播放", () => {
    for (const url of ["https://www.youtube.com/embed?listType=user_uploads&list=SomeUser", "https://www.youtube.com/embed", "https://www.youtube.com/embed/"]) {
      expect(playableUrl(url)).toBe(url);
      expect(unplayableEmbed(url)).toBe(true);
      expect(onlineRange(url).start).toBe(false);
    }
    expect(unplayableEmbed("https://www.youtube.com/embed/abc12345678")).toBe(false);
    expect(unplayableEmbed("https://www.youtube.com/watch?v=abc12345678")).toBe(false);
  });

  it("線上影片頁：官方播放清單範例設了 start，畫面請使用者自己拖到起點，送出的是播放清單頁", async () => {
    const page = await openOnline({ url: OFFICIAL_PLAYLIST, start: 90 });
    expect(page.lines[0]).toContain("起點 1:30");
    expect(page.lines[0]).toContain("請自己拖到這個時間");
    expect(page.embedNote).toBeNull();
    await click(host.querySelector(".online-card .btn")!);
    expect(vi.mocked(openExternal)).toHaveBeenLastCalledWith("https://www.youtube.com/playlist?list=PLC77007E23FF423C6");
  });

  it("線上影片頁：轉不了的內嵌網址顯示可能無法播放的提示", async () => {
    const page = await openOnline({ url: "https://www.youtube.com/embed?listType=user_uploads&list=SomeUser" });
    expect(page.embedNote).toContain("播放錯誤 153");
  });

  it("學習包檢查器：播放清單的 start 警告；轉不了的內嵌網址警告", () => {
    expect(warningsFor([{ url: OFFICIAL_PLAYLIST, start: 90 }], START_MANUAL_WARNING, UNPLAYABLE_EMBED_WARNING)).toEqual([`items[0]：${START_MANUAL_WARNING}`]);
    expect(warningsFor([{ url: "https://www.youtube.com/embed?listType=user_uploads&list=SomeUser" }], UNPLAYABLE_EMBED_WARNING)).toEqual([
      `items[0]：${UNPLAYABLE_EMBED_WARNING}`,
    ]);
  });
});

// ---------------------------------------------------------------------------
// #2 原網址自己帶的結束時間
// ---------------------------------------------------------------------------

describe("#2 YouTube 內嵌網址自己帶的 end：畫面照實說、檢查器警告", () => {
  const CLIP = "https://www.youtube.com/embed/abc12345678?start=6&end=15";

  it("實際要看的範圍：學習包沒填的部分用原網址的", () => {
    expect(effectiveRange(CLIP)).toEqual({ start: 6, end: 15 });
    expect(effectiveRange(CLIP, 10)).toEqual({ start: 10, end: 15 });
    expect(effectiveRange(CLIP, 20)).toEqual({ start: 20, end: 0 }); // 原網址的 end 早於新起點：不算
    expect(effectiveRange(CLIP, 0, 30)).toEqual({ start: 0, end: 30 }); // 學習包有 end：整段用學習包的
    expect(effectiveRange("https://www.youtube.com/watch?v=abc12345678")).toEqual({ start: 0, end: 0 });
  });

  it("線上影片頁：從 0:06 開始、看到 0:15 為止（請自己停下）；送出的網址從 0:06 開始", async () => {
    const page = await openOnline({ url: CLIP });
    expect(page.lines[0]).toBe("從 0:06 開始");
    expect(page.lines[1]).toContain("看到 0:15 為止");
    expect(page.lines[1]).toContain("請自己停下");
    await click(host.querySelector(".online-card .btn")!);
    expect(vi.mocked(openExternal)).toHaveBeenLastCalledWith("https://www.youtube.com/watch?v=abc12345678&t=6s");
  });

  it("學習包檢查器：原網址的 end 帶不進去時警告；學習包自己有 end 時只給原本的 end 警告", () => {
    expect(warningsFor([{ url: CLIP }], EMBED_END_WARNING, END_MANUAL_WARNING)).toEqual([`items[0]：${EMBED_END_WARNING}`]);
    expect(warningsFor([{ url: CLIP, end: 30 }], EMBED_END_WARNING, END_MANUAL_WARNING)).toEqual([`items[0]：${END_MANUAL_WARNING}`]);
    expect(warningsFor([{ url: CLIP, start: 20 }], EMBED_END_WARNING)).toEqual([]);
    expect(warningsFor([{ url: "https://www.youtube.com/embed/abc12345678?start=6" }], EMBED_END_WARNING)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// #3 英文縮寫：看下一個字決定是不是句尾
// ---------------------------------------------------------------------------

describe("#3 斷句：縮寫後面的句點看下一個字", () => {
  it("真正的句尾照切；縮寫照接", () => {
    expect(splitSentences("No. Check the sign.")).toEqual(["No.", "Check the sign."]);
    expect(splitSentences("Bring gloves, masks, etc. Then start.")).toEqual(["Bring gloves, masks, etc.", "Then start."]);
    expect(splitSentences("See No. 5 and Fig. 2 on p. 10. Done.")).toEqual(["See No. 5 and Fig. 2 on p. 10.", "Done."]);
    expect(splitSentences("Use tools, etc. and more. Done.")).toEqual(["Use tools, etc. and more.", "Done."]);
    expect(splitSentences("Apple vs. Microsoft, e.g. Paris, i.e. France. Done.")).toEqual(["Apple vs. Microsoft, e.g. Paris, i.e. France.", "Done."]);
    expect(splitSentences("I live on Main St. It is quiet.")).toEqual(["I live on Main St.", "It is quiet."]);
    // 上一輪的案例照舊
    expect(splitSentences("Dr. Lee explains the first rule. Next one.")).toEqual(["Dr. Lee explains the first rule.", "Next one."]);
    expect(splitSentences("Mr. and Mrs. Smith agree, e.g. on rules (cf. Fig. 2). Done.")).toEqual(["Mr. and Mrs. Smith agree, e.g. on rules (cf. Fig. 2).", "Done."]);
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

describe("#3 引擎回報第一句的完整範圍時，字幕不會提前顯示第二句", () => {
  it("No. Check the sign.：回報 No. 的範圍，字幕只顯示 No.", async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    const engine = { spoken: [] as FakeUtterance[], speak: (u: FakeUtterance) => void engine.spoken.push(u), cancel() {}, getVoices: () => [] };
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: engine });
    (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = FakeUtterance;
    const { front, slides } = parseSlides("# 一\n\n<!-- No. Check the sign. -->");
    expect(narrationCues(slides[0].narration, 1).map((c) => c.text)).toEqual(["No.", "Check the sign."]);
    const deck: SlidesDeck = { slidesPath: "lec/video/slides.md", front, slides, timing: null };
    await act(async () => root!.render(createElement(Player, { deck, assets: { images: new Map(), audio: new Map() }, language: "en" })));
    await click(host.querySelector(".play-btn")!);
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 0, charLength: 3, name: "sentence" }));
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      await act(async () => void vi.advanceTimersByTime(200));
      seen.add(host.querySelector(".slide-subtitle")?.textContent ?? "");
    }
    expect([...seen]).toEqual(["No."]);
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 4, charLength: 15, name: "sentence" }));
    expect(host.querySelector(".slide-subtitle")?.textContent).toBe("Check the sign.");
  });
});
