/**
 * 旁白的逐字時間與念錯檢查（SPEC §11.6）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { charTimes, mismatchRatio, MISMATCH_LIMIT, requestAlignment, requestAsrWords, type WordTime } from "./words";

afterEach(() => vi.unstubAllGlobals());

const words = (s: string, step = 0.2, from = 0): WordTime[] => [...s].map((w, i) => ({ word: w, start: from + i * step, end: from + (i + 1) * step }));

describe("念錯的比例", () => {
  it("標點、空白不算；異體字只差一個字（黃耆／黃芪）不算念錯；漏了半句算", () => {
    const text = "當歸補血湯重用黃耆，黃耆與當歸的比例是五比一。";
    expect(mismatchRatio(text, "當歸補血湯重用黃耆 黃耆與當歸的比例是五比一")).toBe(0);
    expect(mismatchRatio(text, "當歸補血湯重用黃芪，黃芪與當歸的比例是五比一。")).toBeLessThan(MISMATCH_LIMIT);
    expect(mismatchRatio(text, "當歸補血湯重用黃耆。")).toBeGreaterThan(MISMATCH_LIMIT);
    expect(mismatchRatio(text, "當歸補血湯重用黃耆，黃耆黃耆黃耆與當歸的比例是五比一比一比一。")).toBeGreaterThan(MISMATCH_LIMIT);
    expect(mismatchRatio("ATP 合成", "atp合成")).toBe(0);
    expect(mismatchRatio("，。", "什麼")).toBe(0);
  });
});

describe("原稿每個字的時間", () => {
  it("對齊服務的字照順序對；標點沒有時間；位置是原稿裡的位置", () => {
    const text = "球往上拋，到了最高點";
    const t = charTimes(text, words("球往上拋到了最高點"));
    expect(t.length).toBe(9);
    expect(t.map((c) => text[c.index]).join("")).toBe("球往上拋到了最高點");
    const top = t.find((c) => text[c.index] === "最")!;
    expect(top.index).toBe(7);
    expect(top.start).toBeCloseTo(1.2, 5);
  });

  it("一個詞的時間平均分給它的每個字（英文詞）", () => {
    const t = charTimes("ATP 很重要", [
      { word: "ATP", start: 0, end: 0.6 },
      { word: "很", start: 0.6, end: 0.8 },
      { word: "重要", start: 0.8, end: 1.2 },
    ]);
    expect(t.map((c) => +c.start.toFixed(2))).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
  });

  it("語音辨識少了字、多了字、換了字：對得到的照用，對不到的照前後內插", () => {
    const text = "黃耆與當歸";
    // 辨識成「黃芪與當當歸」：芪換字（照樣對上）、多一個當
    const t = charTimes(text, words("黃芪與當當歸"));
    expect(t.length).toBe(5);
    expect(t[1].start).toBeCloseTo(0.2, 5); // 芪的位置
    expect(t[4].start).toBeCloseTo(1.0, 5); // 歸
    // 漏了中間兩個字
    const u = charTimes("一二三四五", [
      { word: "一", start: 0, end: 0.2 },
      { word: "二", start: 0.2, end: 0.4 },
      { word: "五", start: 1.0, end: 1.2 },
    ]);
    expect(u.map((c) => +c.start.toFixed(2))).toEqual([0, 0.2, 0.4, 0.7, 1]);
    expect(u[2].end).toBeCloseTo(0.7, 5);
  });

  it("沒有字、或一個字都對不到：回傳空的", () => {
    expect(charTimes("你好", [])).toEqual([]);
    expect(charTimes("，", words("好"))).toEqual([]);
  });
});

describe("服務的請求", () => {
  it("強制對齊：multipart（model、language、text、file），讀回 start／end", async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const form = init.body as FormData;
      expect([form.get("model"), form.get("language"), form.get("text")]).toEqual(["aligner", "Chinese", "你好"]);
      expect((form.get("file") as Blob).type).toBe("audio/wav");
      return new Response(JSON.stringify({ text: "你好", words: [{ word: "你", start: 0.1, end: 0.3 }, { word: "好", start: 0.3, end: 0.5 }] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const w = await requestAlignment({ baseUrl: "http://127.0.0.1:7200/v1/", model: "aligner" }, new Uint8Array([1]), "你好");
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:7200/v1/audio/alignments");
    expect(w).toEqual([
      { word: "你", start: 0.1, end: 0.3 },
      { word: "好", start: 0.3, end: 0.5 },
    ]);
  });

  it("強制對齊：連不上、錯誤、沒有回傳逐字時間時丟出說明；設定改了不送", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(requestAlignment({ baseUrl: "http://x/v1", model: "m" }, new Uint8Array([1]), "a")).rejects.toThrow(/對齊服務連不上/);
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { message: "bad" } }), { status: 400 }));
    await expect(requestAlignment({ baseUrl: "http://x/v1", model: "m" }, new Uint8Array([1]), "a")).rejects.toThrow(/400：bad/);
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ words: [] }), { status: 200 }));
    await expect(requestAlignment({ baseUrl: "http://x/v1", model: "m" }, new Uint8Array([1]), "a")).rejects.toThrow(/沒有回傳逐字時間/);
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    await expect(requestAlignment({ baseUrl: "http://x/v1", model: "m" }, new Uint8Array([1]), "a", { allowed: () => false })).rejects.toThrow();
    expect(f).not.toHaveBeenCalled();
  });

  it("語音辨識＋逐字時間：JSON（input_audio、verbose_json、word）", async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      expect([body.response_format, body.timestamp_granularities, body.input_audio.format]).toEqual(["verbose_json", ["word"], "wav"]);
      expect(atob(body.input_audio.data)).toBe("\u0001\u0002");
      expect((init.headers as Record<string, string>).Authorization).toBe("Bearer k");
      return new Response(JSON.stringify({ text: " 你好 ", words: [{ word: "你", start: 0, end: 0.2 }] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const r = await requestAsrWords({ baseUrl: "http://127.0.0.1:7100/v1", model: "asr", apiKey: "k" }, new Uint8Array([1, 2]));
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:7100/v1/audio/transcriptions");
    expect(r).toEqual({ text: "你好", words: [{ word: "你", start: 0, end: 0.2 }] });
  });
});
