// @vitest-environment jsdom
/** 第二十八輪審查：/shorts、/live 後面沒有 ID 是 YouTube 的入口頁，不是貼漏的網址。 */
import { describe, expect, it } from "vitest";
import { BAD_VIDEO_ID_WARNING, badVideoIds, EMPTY_VIDEO_ID, START_MANUAL_WARNING } from "../pack/onlineVideo";
import { makePack, setText } from "../pack/testing";
import { validatePack } from "../pack/validate";
import { onlineRange, urlWithRange } from "./video";

function warningsFor(items: Array<Record<string, unknown>>, ...kinds: string[]): string[] {
  const f = makePack();
  setText(f, "ch01/s01/video/video.json", JSON.stringify({ items: items.map((it) => ({ kind: "online", ...it })) }));
  const r = validatePack(f);
  return r.issues.filter((i) => i.level === "warning" && kinds.some((k) => i.message.includes(k))).map((i) => i.message);
}

const ENTRY_PAGES = ["https://www.youtube.com/shorts/", "https://www.youtube.com/shorts", "https://www.youtube.com/live/", "https://www.youtube.com/live"];

describe("#1 /shorts、/live 入口頁：不算影片 ID 空白，但也不是單支影片", () => {
  it("不列不合格 ID；不能帶起點（網址原樣送出）", () => {
    for (const url of ENTRY_PAGES) {
      expect(badVideoIds(url)).toEqual([]);
      expect(onlineRange(url).start).toBe(false);
      expect(urlWithRange(url, 30)).toBe(url);
    }
  });

  it("真的貼漏或截短的網址照舊列出", () => {
    expect(badVideoIds("https://www.youtube.com/watch?v=")).toEqual([EMPTY_VIDEO_ID]);
    expect(badVideoIds("https://youtu.be/")).toEqual([EMPTY_VIDEO_ID]);
    expect(badVideoIds("https://www.youtube.com/shorts/iGbiFtk2CU")).toEqual(["iGbiFtk2CU"]);
    expect(badVideoIds("https://www.youtube.com/live/M7lc1UVf-V")).toEqual(["M7lc1UVf-V"]);
  });

  it("學習包檢查器：入口頁不警告 ID 空白；設了 start 只給起點帶不進去的警告", () => {
    expect(warningsFor(ENTRY_PAGES.map((url) => ({ url })), BAD_VIDEO_ID_WARNING, START_MANUAL_WARNING)).toEqual([]);
    expect(warningsFor([{ url: "https://www.youtube.com/live", start: 30 }], BAD_VIDEO_ID_WARNING, START_MANUAL_WARNING)).toEqual([`items[0]：${START_MANUAL_WARNING}`]);
    expect(warningsFor([{ url: "https://www.youtube.com/watch?v=" }], BAD_VIDEO_ID_WARNING)).toEqual([`items[0]：${BAD_VIDEO_ID_WARNING}${EMPTY_VIDEO_ID}`]);
  });
});
