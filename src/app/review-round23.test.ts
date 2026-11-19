// @vitest-environment jsdom
/** 第二十三輪審查：內嵌網址的 playlist 參數、網址裡的起點也要警告、引號裡的句尾。每一條對應回歸測試。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSlides } from "../pack/markdown";
import { EMBED_PLAYLIST_WARNING, EMBED_START_WARNING, playableUrl, START_MANUAL_WARNING } from "../pack/onlineVideo";
import { makePack, setText } from "../pack/testing";
import { validatePack } from "../pack/validate";
import { openExternal } from "../platform/openExternal";
import { packPath } from "../projects/projects";
import { MemoryStore } from "../storage/memory";
import { Player } from "./SlidesPlayer";
import { followingVideos, narrationCues, splitSentences, urlWithRange, type SlidesDeck } from "./video";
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
}

function warningsFor(items: Array<Record<string, unknown>>, ...kinds: string[]): string[] {
  const f = makePack();
  setText(f, "ch01/s01/video/video.json", JSON.stringify({ items: items.map((it) => ({ kind: "online", ...it })) }));
  const r = validatePack(f);
  return r.issues.filter((i) => i.level === "warning" && kinds.some((k) => i.message.includes(k))).map((i) => i.message);
}

const watch = (id: string) => `https://www.youtube.com/watch?v=${id}`;

// ---------------------------------------------------------------------------
// #1 內嵌網址的 playlist 參數（接著播放的影片）
// ---------------------------------------------------------------------------

describe("#1 內嵌網址的 playlist：第一支開觀看網址，其他的另列連結", () => {
  it("路徑上的影片先播、playlist 的接著播；重複的、和第一支相同的不列", () => {
    const url = "https://www.youtube.com/embed/AAAAAAAAAAA?playlist=BBBBBBBBBBB,CCCCCCCCCCC,AAAAAAAAAAA,BBBBBBBBBBB&start=6";
    expect(playableUrl(url)).toBe("https://www.youtube.com/watch?v=AAAAAAAAAAA&t=6s");
    expect(followingVideos(url)).toEqual([watch("BBBBBBBBBBB"), watch("CCCCCCCCCCC")]);
  });

  it("路徑沒有影片：從 playlist 的第一支開始", () => {
    const url = "https://www.youtube.com/embed?playlist=AAAAAAAAAAA,BBBBBBBBBBB";
    expect(urlWithRange(url, 30)).toBe("https://www.youtube.com/watch?v=AAAAAAAAAAA&t=30s");
    expect(followingVideos(url)).toEqual([watch("BBBBBBBBBBB")]);
  });

  it("loop=1&playlist=<同一支>（官方讓單支影片重複播放的寫法）不算接著播放", () => {
    expect(followingVideos("https://www.youtube.com/embed/AAAAAAAAAAA?loop=1&playlist=AAAAAAAAAAA")).toEqual([]);
    expect(warningsFor([{ url: "https://www.youtube.com/embed/AAAAAAAAAAA?loop=1&playlist=AAAAAAAAAAA" }], EMBED_PLAYLIST_WARNING)).toEqual([]);
  });

  it("不合法的 ID 不列；不是內嵌網址沒有接著播放", () => {
    expect(followingVideos("https://www.youtube.com/embed/AAAAAAAAAAA?playlist=BBBBBBBBBBB,%3Cx%3E,,CCCCCCCCCCC")).toEqual([watch("BBBBBBBBBBB"), watch("CCCCCCCCCCC")]);
    expect(followingVideos("https://www.youtube.com/watch?v=AAAAAAAAAAA&playlist=BBBBBBBBBBB")).toEqual([]);
  });

  it("線上影片頁：列出「接著播放」連結，點下去開對的觀看網址", async () => {
    await openOnline({ url: "https://www.youtube.com/embed/AAAAAAAAAAA?playlist=BBBBBBBBBBB,CCCCCCCCCCC" });
    const row = host.querySelector(".online-following");
    expect(row?.textContent).toContain("接著播放：");
    const links = [...(row?.querySelectorAll("button") ?? [])];
    expect(links.map((b) => b.textContent)).toEqual(["第 2 支 ↗", "第 3 支 ↗"]);
    await click(links[1]);
    expect(vi.mocked(openExternal)).toHaveBeenLastCalledWith(watch("CCCCCCCCCCC"));
    await click(host.querySelector(".online-card .btn.primary")!);
    expect(vi.mocked(openExternal)).toHaveBeenLastCalledWith(watch("AAAAAAAAAAA"));
  });

  it("沒有接著播放的影片時不顯示那一列", async () => {
    await openOnline({ url: "https://www.youtube.com/embed/AAAAAAAAAAA?loop=1&playlist=AAAAAAAAAAA" });
    expect(host.querySelector(".online-following")).toBeNull();
  });

  it("學習包檢查器：playlist 列了其他影片時警告", () => {
    expect(warningsFor([{ url: "https://www.youtube.com/embed/AAAAAAAAAAA?playlist=BBBBBBBBBBB,CCCCCCCCCCC" }], EMBED_PLAYLIST_WARNING)).toEqual([`items[0]：${EMBED_PLAYLIST_WARNING}`]);
  });
});

// ---------------------------------------------------------------------------
// #2 起點只寫在網址裡也要警告
// ---------------------------------------------------------------------------

describe("#2 內嵌播放清單網址自己帶的 start：兩套檢查器都警告", () => {
  const PLAYLIST_AT_90 = "https://www.youtube.com/embed?listType=playlist&list=PLC77007E23FF423C6&start=90";

  it("網址裡的 start 帶不進去（打開的是播放清單頁）：警告", () => {
    expect(warningsFor([{ url: PLAYLIST_AT_90 }], EMBED_START_WARNING, START_MANUAL_WARNING)).toEqual([`items[0]：${EMBED_START_WARNING}`]);
  });

  it("學習包自己有 start：只給原本的 start 警告；學習包有 end（整段用學習包的）：網址的 start 不算", () => {
    expect(warningsFor([{ url: PLAYLIST_AT_90, start: 30 }], EMBED_START_WARNING, START_MANUAL_WARNING)).toEqual([`items[0]：${START_MANUAL_WARNING}`]);
    expect(warningsFor([{ url: PLAYLIST_AT_90, end: 120 }], EMBED_START_WARNING, START_MANUAL_WARNING)).toEqual([]);
  });

  it("影片的內嵌網址：網址的 start 轉成 t、帶得進去，不警告", () => {
    expect(warningsFor([{ url: "https://www.youtube.com/embed/AAAAAAAAAAA?start=90" }], EMBED_START_WARNING, START_MANUAL_WARNING)).toEqual([]);
  });

  it("線上影片頁和檢查器一致：畫面請使用者自己拖到 1:30", async () => {
    await openOnline({ url: PLAYLIST_AT_90 });
    expect(host.querySelector(".online-range")?.textContent).toContain("起點 1:30");
  });
});

// ---------------------------------------------------------------------------
// #3 引號、括號裡的句尾
// ---------------------------------------------------------------------------

describe("#3 斷句：句尾標點後面的右引號、右括號算在同一句", () => {
  it("英文、中文、括號；之前的案例照舊", () => {
    expect(splitSentences("She said, “Stop.” Then we left.")).toEqual(["She said, “Stop.”", "Then we left."]);
    expect(splitSentences('He said "Go." Then left.')).toEqual(['He said "Go."', "Then left."]);
    expect(splitSentences("老師說：「先看題目。」再試一次。")).toEqual(["老師說：「先看題目。」", "再試一次。"]);
    expect(splitSentences("他說：「好！」『真的？』（對。）然後走了。")).toEqual(["他說：「好！」", "『真的？』", "（對。）", "然後走了。"]);
    expect(splitSentences("(See above.) Next one.")).toEqual(["(See above.)", "Next one."]);
    expect(splitSentences("Dr. Lee explains the first rule. Next one.")).toEqual(["Dr. Lee explains the first rule.", "Next one."]);
    expect(splitSentences("Mr. and Mrs. Smith agree, e.g. on rules (cf. Fig. 2). Done.")).toEqual(["Mr. and Mrs. Smith agree, e.g. on rules (cf. Fig. 2).", "Done."]);
    expect(splitSentences("No. Check the sign.")).toEqual(["No.", "Check the sign."]);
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

describe("#3 引擎回報第一句的範圍時，字幕不會提前顯示第二句", () => {
  it("She said, “Stop.” Then we left.", async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    const engine = { spoken: [] as FakeUtterance[], speak: (u: FakeUtterance) => void engine.spoken.push(u), cancel() {}, getVoices: () => [] };
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: engine });
    (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = FakeUtterance;
    const first = "She said, “Stop.”";
    const { front, slides } = parseSlides(`# 一\n\n<!-- ${first} Then we left. -->`);
    expect(narrationCues(slides[0].narration, 1).map((c) => c.text)).toEqual([first, "Then we left."]);
    const deck: SlidesDeck = { slidesPath: "lec/video/slides.md", front, slides, timing: null };
    await act(async () => root!.render(createElement(Player, { deck, assets: { images: new Map(), audio: new Map() }, language: "en" })));
    await click(host.querySelector(".play-btn")!);
    await act(async () => engine.spoken[0].onboundary?.({ charIndex: 0, charLength: first.length, name: "sentence" }));
    const seen = new Set<string>();
    for (let i = 0; i < 25; i++) {
      await act(async () => void vi.advanceTimersByTime(200));
      seen.add(host.querySelector(".slide-subtitle")?.textContent ?? "");
    }
    expect([...seen]).toEqual([first]);
  });
});
