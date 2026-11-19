// @vitest-environment jsdom
/** 第二十四輪審查：YouTube 影片 ID 必須 11 碼、連續的句尾標點。每一條對應回歸測試。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSlides } from "../pack/markdown";
import { BAD_VIDEO_ID_WARNING, badVideoIds, playableUrl, UNPLAYABLE_EMBED_WARNING } from "../pack/onlineVideo";
import { makePack, setText } from "../pack/testing";
import { validatePack } from "../pack/validate";
import { openExternal } from "../platform/openExternal";
import { packPath } from "../projects/projects";
import { MemoryStore } from "../storage/memory";
import { Player } from "./SlidesPlayer";
import { followingVideos, narrationCues, splitSentences, unplayableEmbed, type SlidesDeck } from "./video";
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

function warningsFor(items: Array<Record<string, unknown>>, ...kinds: string[]): string[] {
  const f = makePack();
  setText(f, "ch01/s01/video/video.json", JSON.stringify({ items: items.map((it) => ({ kind: "online", ...it })) }));
  const r = validatePack(f);
  return r.issues.filter((i) => i.level === "warning" && kinds.some((k) => i.message.includes(k))).map((i) => i.message);
}

const watch = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const SHORT = "M7lc1UVf-V"; // 截短成 10 碼
const GOOD = "qlzSMFWs0xQ";

// ---------------------------------------------------------------------------
// #1 影片 ID 必須 11 碼
// ---------------------------------------------------------------------------

describe("#1 截短的影片 ID 不會成為第一支、也不會列在接著播放", () => {
  it(`playlist=${SHORT},${GOOD}：第一支是 ${GOOD}，10 碼的略過`, () => {
    const url = `https://www.youtube.com/embed?playlist=${SHORT},${GOOD}`;
    expect(playableUrl(url)).toBe(watch(GOOD));
    expect(followingVideos(url)).toEqual([]);
    expect(badVideoIds(url)).toEqual([SHORT]);
  });

  it("路徑上的 ID 不合格：有 playlist 就退回第一個合格的；有播放清單就開播放清單頁；都沒有就是轉不了", () => {
    expect(playableUrl(`https://www.youtube.com/embed/${SHORT}?playlist=${GOOD}`)).toBe(watch(GOOD));
    expect(playableUrl(`https://www.youtube.com/embed/${SHORT}?list=PL1`)).toBe("https://www.youtube.com/playlist?list=PL1");
    const bad = `https://www.youtube.com/embed/${SHORT}`;
    expect(playableUrl(bad)).toBe(bad);
    expect(unplayableEmbed(bad)).toBe(true);
    expect(badVideoIds(bad)).toEqual([SHORT]);
  });

  it("一般網址（watch?v=、youtu.be）的 ID 不是 11 碼：列出來（App 沒辦法修正，只提醒）", () => {
    expect(badVideoIds(watch(SHORT))).toEqual([SHORT]);
    expect(badVideoIds(`https://youtu.be/${SHORT}?t=5`)).toEqual([SHORT]);
    expect(badVideoIds(watch(GOOD))).toEqual([]);
    expect(badVideoIds(`https://youtu.be/${GOOD}`)).toEqual([]);
    expect(badVideoIds("https://www.youtube.com/playlist?list=PL1")).toEqual([]);
    expect(badVideoIds("https://vimeo.com/123")).toEqual([]);
  });

  it("線上影片頁：送出的是合格的那一支，沒有多出接著播放", async () => {
    const store = new MemoryStore();
    const items = [{ kind: "online", url: `https://www.youtube.com/embed?playlist=${SHORT},${GOOD}` }];
    await store.writeBytes(packPath("p", "lec/video/video.json"), new TextEncoder().encode(JSON.stringify({ items })));
    await act(async () => root!.render(createElement(VideoPage, { store, projectId: "p", lectureDir: "lec", language: "zh-TW" })));
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    expect(host.querySelector(".online-following")).toBeNull();
    await click(host.querySelector(".online-card .btn.primary")!);
    expect(vi.mocked(openExternal)).toHaveBeenLastCalledWith(watch(GOOD));
  });

  it("學習包檢查器：列出不合格的 ID；路徑 ID 不合格又轉不了時另外警告", () => {
    expect(warningsFor([{ url: `https://www.youtube.com/embed?playlist=${SHORT},${GOOD}` }], BAD_VIDEO_ID_WARNING)).toEqual([`items[0]：${BAD_VIDEO_ID_WARNING}${SHORT}`]);
    expect(warningsFor([{ url: watch(SHORT) }], BAD_VIDEO_ID_WARNING)).toEqual([`items[0]：${BAD_VIDEO_ID_WARNING}${SHORT}`]);
    expect(warningsFor([{ url: `https://www.youtube.com/embed/${SHORT}` }], BAD_VIDEO_ID_WARNING, UNPLAYABLE_EMBED_WARNING)).toEqual([
      `items[0]：${BAD_VIDEO_ID_WARNING}${SHORT}`,
      `items[0]：${UNPLAYABLE_EMBED_WARNING}`,
    ]);
    expect(warningsFor([{ url: watch(GOOD) }, { url: `https://www.youtube.com/embed/${GOOD}?loop=1&playlist=${GOOD}` }], BAD_VIDEO_ID_WARNING)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// #2 連續的句尾標點是一個句尾
// ---------------------------------------------------------------------------

describe("#2 斷句：連續的句尾標點不拆開", () => {
  it("中文、英文、引號；之前的案例照舊", () => {
    expect(splitSentences("她問：「真的嗎？！」")).toEqual(["她問：「真的嗎？！」"]);
    expect(splitSentences("她問：「真的嗎？！」他說：「對。」")).toEqual(["她問：「真的嗎？！」", "他說：「對。」"]);
    expect(splitSentences("Really?! Yes!! OK.")).toEqual(["Really?!", "Yes!!", "OK."]);
    expect(splitSentences("等一下。。然後呢？？")).toEqual(["等一下。。", "然後呢？？"]);
    expect(splitSentences("第一句。第二句！第三句？Really!? Wait... Then.")).toEqual(["第一句。", "第二句！", "第三句？", "Really!?", "Wait...", "Then."]);
    expect(splitSentences("She said, “Stop.” Then we left.")).toEqual(["She said, “Stop.”", "Then we left."]);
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

describe("#2 朗讀結束時，最後一段不會只顯示標點", () => {
  it("她問：「真的嗎？！」：整段一個字幕，唸完時還是整句", async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    const engine = { spoken: [] as FakeUtterance[], speak: (u: FakeUtterance) => void engine.spoken.push(u), cancel() {}, getVoices: () => [] };
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: engine });
    (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = FakeUtterance;
    const line = "她問：「真的嗎？！」";
    const { front, slides } = parseSlides(`# 一\n\n<!-- ${line} -->`);
    expect(narrationCues(slides[0].narration, 1).map((c) => c.text)).toEqual([line]);
    const deck: SlidesDeck = { slidesPath: "lec/video/slides.md", front, slides, timing: null };
    await act(async () => root!.render(createElement(Player, { deck, assets: { images: new Map(), audio: new Map() }, language: "zh-TW" })));
    await click(host.querySelector(".play-btn")!);
    await act(async () => engine.spoken[0].onstart?.());
    await act(async () => engine.spoken[0].onend?.());
    expect(host.querySelector(".slide-subtitle")?.textContent).toBe(line);
  });
});
