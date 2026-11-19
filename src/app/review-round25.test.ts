// @vitest-environment jsdom
/** 第二十五輪審查：空白的 YouTube 影片 ID（只有單支影片的網址能帶起點）、驚嘆號後的省略號。每一條對應回歸測試。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSlides } from "../pack/markdown";
import { BAD_VIDEO_ID_WARNING, badVideoIds, EMPTY_VIDEO_ID, START_MANUAL_WARNING } from "../pack/onlineVideo";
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

function warningsFor(items: Array<Record<string, unknown>>, ...kinds: string[]): string[] {
  const f = makePack();
  setText(f, "ch01/s01/video/video.json", JSON.stringify({ items: items.map((it) => ({ kind: "online", ...it })) }));
  const r = validatePack(f);
  return r.issues.filter((i) => i.level === "warning" && kinds.some((k) => i.message.includes(k))).map((i) => i.message);
}

const GOOD = "qlzSMFWs0xQ";

// ---------------------------------------------------------------------------
// #1 只有單支影片的網址能帶起點；空白的影片 ID 要警告
// ---------------------------------------------------------------------------

describe("#1 空白的影片 ID、不是單支影片的 YouTube 網址", () => {
  it("watch?v=、youtu.be/ 沒有 ID：起點帶不進去，送出的網址不加 t", () => {
    for (const url of ["https://www.youtube.com/watch?v=", "https://www.youtube.com/watch", "https://youtu.be/"]) {
      expect(onlineRange(url)).toEqual({ start: false, end: false });
      expect(urlWithRange(url, 90)).toBe(url);
      expect(badVideoIds(url)).toEqual([EMPTY_VIDEO_ID]);
    }
  });

  // 第二十七輪：Shorts 實測加 t 會跳到起點，改算單支影片（見 review-round27.test.ts），從這裡移除
  it("頻道、首頁：起點帶不進去（不是影片 ID 的問題，不列不合格 ID）", () => {
    for (const url of ["https://www.youtube.com/@SomeChannel", "https://www.youtube.com/"]) {
      expect(onlineRange(url).start).toBe(false);
      expect(urlWithRange(url, 90)).toBe(url);
      expect(badVideoIds(url)).toEqual([]);
    }
  });

  it("單支影片的網址照舊能帶起點", () => {
    expect(urlWithRange(`https://www.youtube.com/watch?v=${GOOD}`, 90)).toBe(`https://www.youtube.com/watch?v=${GOOD}&t=90s`);
    expect(urlWithRange(`https://youtu.be/${GOOD}`, 90)).toBe(`https://youtu.be/${GOOD}?t=90s`);
    expect(urlWithRange(`https://m.youtube.com/watch?v=${GOOD}&list=PL1`, 90)).toBe(`https://m.youtube.com/watch?v=${GOOD}&list=PL1&t=90s`);
    expect(onlineRange(`https://www.youtube.com/embed/${GOOD}`).start).toBe(true);
  });

  it("線上影片頁：watch?v= 加 start: 90，畫面請使用者自己拖到 1:30，送出的網址不加 t", async () => {
    const store = new MemoryStore();
    const items = [{ kind: "online", url: "https://www.youtube.com/watch?v=", start: 90 }];
    await store.writeBytes(packPath("p", "lec/video/video.json"), new TextEncoder().encode(JSON.stringify({ items })));
    await act(async () => root!.render(createElement(VideoPage, { store, projectId: "p", lectureDir: "lec", language: "zh-TW" })));
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    expect(host.querySelector(".online-range")?.textContent).toContain("起點 1:30");
    await click(host.querySelector(".online-card .btn.primary")!);
    expect(vi.mocked(openExternal)).toHaveBeenLastCalledWith("https://www.youtube.com/watch?v=");
  });

  it("學習包檢查器：空白的 ID 警告（標成空白），start 帶不進去也警告", () => {
    expect(warningsFor([{ url: "https://www.youtube.com/watch?v=", start: 90 }, { url: "https://youtu.be/" }], BAD_VIDEO_ID_WARNING, START_MANUAL_WARNING)).toEqual([
      `items[0]：${START_MANUAL_WARNING}`,
      `items[0]：${BAD_VIDEO_ID_WARNING}${EMPTY_VIDEO_ID}`,
      `items[1]：${BAD_VIDEO_ID_WARNING}${EMPTY_VIDEO_ID}`,
    ]);
    expect(warningsFor([{ url: "https://www.youtube.com/@SomeChannel", start: 90 }], BAD_VIDEO_ID_WARNING, START_MANUAL_WARNING)).toEqual([`items[0]：${START_MANUAL_WARNING}`]);
    expect(warningsFor([{ url: `https://www.youtube.com/watch?v=${GOOD}`, start: 90 }], BAD_VIDEO_ID_WARNING, START_MANUAL_WARNING)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// #2 句尾標點後面的省略號算同一個句尾
// ---------------------------------------------------------------------------

describe("#2 斷句：驚嘆號、問號後接省略號不拆開", () => {
  it("英文、中文；之前的案例照舊", () => {
    expect(splitSentences("Wait!... Check the sign.")).toEqual(["Wait!...", "Check the sign."]);
    expect(splitSentences("等一下！...再看一次。")).toEqual(["等一下！...", "再看一次。"]);
    expect(splitSentences("等一下！……再看一次。")).toEqual(["等一下！……", "再看一次。"]);
    expect(splitSentences("Really?... Yes.")).toEqual(["Really?...", "Yes."]);
    expect(splitSentences("她問：「真的嗎？！」")).toEqual(["她問：「真的嗎？！」"]);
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

describe("#2 朗讀結束時不會只顯示 ...", () => {
  it("等一下！...：整段一個字幕", async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    const engine = { spoken: [] as FakeUtterance[], speak: (u: FakeUtterance) => void engine.spoken.push(u), cancel() {}, getVoices: () => [] };
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: engine });
    (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = FakeUtterance;
    const line = "等一下！...";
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
