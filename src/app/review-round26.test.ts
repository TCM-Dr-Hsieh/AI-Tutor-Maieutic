// @vitest-environment jsdom
/** 第二十六輪審查：YouTube 直播回放網址 /live/<ID> 也是單支影片，能帶起點。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BAD_VIDEO_ID_WARNING, badVideoIds, END_MANUAL_WARNING, START_MANUAL_WARNING } from "../pack/onlineVideo";
import { makePack, setText } from "../pack/testing";
import { validatePack } from "../pack/validate";
import { openExternal } from "../platform/openExternal";
import { packPath } from "../projects/projects";
import { MemoryStore } from "../storage/memory";
import { onlineRange, urlWithRange } from "./video";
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
});

function warningsFor(items: Array<Record<string, unknown>>, ...kinds: string[]): string[] {
  const f = makePack();
  setText(f, "ch01/s01/video/video.json", JSON.stringify({ items: items.map((it) => ({ kind: "online", ...it })) }));
  const r = validatePack(f);
  return r.issues.filter((i) => i.level === "warning" && kinds.some((k) => i.message.includes(k))).map((i) => i.message);
}

const GOOD = "M7lc1UVf-VE";
const LIVE = `https://www.youtube.com/live/${GOOD}`;

describe("#1 直播回放 /live/<ID>：和觀看網址一樣能帶起點", () => {
  it("帶上 t、保留原有參數；結束時間一樣帶不進去", () => {
    expect(onlineRange(LIVE)).toEqual({ start: true, end: false });
    expect(urlWithRange(LIVE, 6)).toBe(`${LIVE}?t=6s`);
    expect(urlWithRange(`${LIVE}?si=abc`, 6, 15)).toBe(`${LIVE}?si=abc&t=6s`);
    expect(urlWithRange(`https://m.youtube.com/live/${GOOD}`, 6)).toBe(`https://m.youtube.com/live/${GOOD}?t=6s`);
  });

  it("ID 截短：起點帶不進去，列出不合格的 ID", () => {
    for (const [url, bad] of [
      // 第二十八輪：後面沒有 ID 的 /live、/live/ 是 YouTube 的入口頁，不算 ID 空白（見 review-round28.test.ts）
      ["https://www.youtube.com/live/M7lc1UVf-V", "M7lc1UVf-V"],
    ]) {
      expect(onlineRange(url).start).toBe(false);
      expect(urlWithRange(url, 6)).toBe(url);
      expect(badVideoIds(url)).toEqual([bad]);
    }
    expect(badVideoIds(LIVE)).toEqual([]);
  });

  it("頻道的直播頁（/@頻道/live）不是單支影片：行為不變", () => {
    const url = "https://www.youtube.com/@SomeChannel/live";
    expect(onlineRange(url).start).toBe(false);
    expect(badVideoIds(url)).toEqual([]);
  });

  it("線上影片頁：從 0:06 開始，送出的網址帶 t=6s", async () => {
    const store = new MemoryStore();
    await store.writeBytes(packPath("p", "lec/video/video.json"), new TextEncoder().encode(JSON.stringify({ items: [{ kind: "online", url: LIVE, start: 6 }] })));
    await act(async () => root!.render(createElement(VideoPage, { store, projectId: "p", lectureDir: "lec", language: "zh-TW" })));
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    expect(host.querySelector(".online-range")?.textContent).toBe("從 0:06 開始");
    await act(async () => void host.querySelector(".online-card .btn.primary")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(vi.mocked(openExternal)).toHaveBeenLastCalledWith(`${LIVE}?t=6s`);
  });

  it("學習包檢查器：start 不警告；end 照舊警告；ID 截短照舊警告", () => {
    expect(warningsFor([{ url: LIVE, start: 6 }], START_MANUAL_WARNING, BAD_VIDEO_ID_WARNING, END_MANUAL_WARNING)).toEqual([]);
    expect(warningsFor([{ url: LIVE, start: 6, end: 15 }], END_MANUAL_WARNING)).toEqual([`items[0]：${END_MANUAL_WARNING}`]);
    expect(warningsFor([{ url: "https://www.youtube.com/live/M7lc1UVf-V", start: 6 }], START_MANUAL_WARNING, BAD_VIDEO_ID_WARNING)).toEqual([
      `items[0]：${START_MANUAL_WARNING}`,
      `items[0]：${BAD_VIDEO_ID_WARNING}M7lc1UVf-V`,
    ]);
  });
});
