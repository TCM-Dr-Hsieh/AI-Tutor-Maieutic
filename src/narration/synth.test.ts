/**
 * 旁白的合成、逐字時間、念錯檢查、存檔與給 AI 的回報（SPEC §11.6）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { lineKey, loadLine, narrationReport, prepareNarration, wavName, wordsName, type PrepareOptions, type VoiceStore } from "./synth";
import { parseNarration } from "./spec";

afterEach(() => vi.unstubAllGlobals());

function memoryStore(): VoiceStore & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  return {
    files,
    read: async (n) => files.get(n) ?? null,
    write: async (n, d) => void files.set(n, d),
    list: async () => [...files.keys()],
    remove: async (n) => void files.delete(n),
  };
}

/** 每秒 4 個字的假聲音：PCM（24000 Hz），長度照字數；對齊與辨識照字數回傳逐字時間 */
function stubServices(o: { heard?: (text: string, n: number) => string; ttsFails?: (text: string) => boolean; alignFails?: boolean } = {}) {
  const calls = { tts: 0, align: 0, asr: 0 };
  const spoken = (t: string) => [...t].filter((c) => /[\p{L}\p{N}]/u.test(c));
  let lastText = "";
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/audio/speech")) {
      calls.tts++;
      const text = JSON.parse(String(init.body)).input as string;
      lastText = text;
      if (o.ttsFails?.(text)) throw new TypeError("Failed to fetch");
      const seconds = spoken(text).length / 4 + 0.4;
      const pcm = new Uint8Array(Math.round(seconds * 24000) * 2);
      const v = new DataView(pcm.buffer);
      for (let i = Math.round(0.2 * 24000); i < Math.round((seconds - 0.2) * 24000); i++) v.setInt16(i * 2, i % 2 ? 8000 : -8000, true);
      return new Response(pcm, { headers: { "content-type": "audio/pcm", "x-sample-rate": "24000" } });
    }
    const words = spoken(lastText).map((c, i) => ({ word: c, start: 0.2 + i * 0.25, end: 0.45 + i * 0.25 }));
    if (url.endsWith("/audio/alignments")) {
      calls.align++;
      if (o.alignFails) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ words }));
    }
    if (url.endsWith("/audio/transcriptions")) {
      calls.asr++;
      return new Response(JSON.stringify({ text: o.heard ? o.heard(lastText, calls.asr) : lastText, words }));
    }
    throw new Error(`沒想到的請求 ${url}`);
  });
  return calls;
}

const narration = (texts: Array<{ at: number; text: string; speaker?: string }>, duration = 8) => parseNarration({ animation: { duration }, narration: texts }, duration).lines;

function options(o: Partial<PrepareOptions> & { lines: PrepareOptions["lines"] }, store = memoryStore()): PrepareOptions {
  return {
    voices: o.lines.map(() => ({ voice: "vivian", slot: 0 })),
    speech: { baseUrl: "http://127.0.0.1:7500/v1", model: "qwen3-tts" },
    align: { baseUrl: "http://127.0.0.1:7200/v1", model: "aligner" },
    asr: { baseUrl: "http://127.0.0.1:7100/v1", model: "asr" },
    store,
    ...o,
  };
}

describe("合成與存檔", () => {
  it("每句合成一次、用對齊服務的逐字時間、檢查念錯；存成 <雜湊>.wav／.json；一樣的句子第二次直接用存好的", async () => {
    const calls = stubServices();
    const store = memoryStore();
    const lines = narration([
      { at: 0, text: "球往上拋" },
      { at: 2, text: "到了{最高點@3}速度是零" },
    ]);
    const r = await prepareNarration(options({ lines }, store));
    expect(r.lines.map((l) => [l.status, l.timing])).toEqual([
      ["saved", "align"],
      ["saved", "align"],
    ]);
    expect(calls).toEqual({ tts: 2, align: 2, asr: 2 });
    const key = lineKey("球往上拋", { baseUrl: "http://127.0.0.1:7500/v1", model: "qwen3-tts", voice: "vivian" });
    expect(r.meta).toEqual({ engine: "api", lines: [expect.objectContaining({ key, voice: "vivian" }), expect.objectContaining({ voice: "vivian" })] });
    expect([...store.files.keys()].sort()).toEqual([wavName(key), wordsName(key), wavName(r.meta.lines[1].key!), wordsName(r.meta.lines[1].key!)].sort());
    const saved = await loadLine(store, key);
    expect(saved?.words).toMatchObject({ v: 1, text: "球往上拋", timing: "align", mismatch: 0 });
    // 關鍵詞「最高點」在整理後第 0.05＋0.5 秒：從 3 − 0.55 秒開始
    expect(r.plan.lines[1].start).toBeCloseTo(3 - 0.55, 1);
    expect(r.estimated).toBe(false);
    // 第二次：不呼叫服務
    const again = await prepareNarration(options({ lines }, store));
    expect(again.lines.map((l) => l.status)).toEqual(["reused", "reused"]);
    expect(calls.tts).toBe(2);
  });

  it("雜湊照文字、服務、模型、聲音、語氣：換了聲音就重產", () => {
    const base = { baseUrl: "http://x/v1", model: "m", voice: "a" };
    expect(lineKey("好", base)).toBe(lineKey("好", { ...base, baseUrl: "http://x/v1/" }));
    for (const change of [{ voice: "b" }, { model: "n" }, { instructions: "慢" }, { baseUrl: "http://y/v1" }]) expect(lineKey("好", { ...base, ...change })).not.toBe(lineKey("好", base));
    expect(lineKey("好", base)).not.toBe(lineKey("好。", base));
  });

  it("對齊服務連不上：改用語音辨識的逐字時間，記下說明", async () => {
    stubServices({ alignFails: true });
    const r = await prepareNarration(options({ lines: narration([{ at: 0, text: "球往上拋" }]) }));
    expect(r.lines[0].timing).toBe("asr");
    expect(r.notes.join()).toMatch(/對齊服務：對齊服務連不上.*改用語音辨識服務的逐字時間/);
  });

  it("念錯（漏了半句）：地端重產一次，挑比較好的；雲端不重產，回報聽成什麼", async () => {
    const calls = stubServices({ heard: (t, n) => (n === 1 ? t.slice(0, 2) : t) });
    const r = await prepareNarration(options({ lines: narration([{ at: 0, text: "當歸補血湯重用黃耆" }]) }));
    expect(calls.tts).toBe(2);
    expect(r.lines[0]).toMatchObject({ status: "saved", regenerated: true });
    expect(r.lines[0].heard).toBeUndefined();
    const cloud = stubServices({ heard: (t) => t.slice(0, 2) });
    const c = await prepareNarration(options({ lines: narration([{ at: 0, text: "當歸補血湯重用黃耆" }]), speech: { baseUrl: "https://tts.example.com/v1", model: "m" } }));
    expect(cloud.tts).toBe(1);
    expect(c.lines[0].heard).toBe("當歸");
  });

  it("異體字（黃耆／黃芪）不算念錯，不重產", async () => {
    const calls = stubServices({ heard: (t) => t.replace(/耆/g, "芪") });
    const r = await prepareNarration(options({ lines: narration([{ at: 0, text: "當歸補血湯重用黃耆，黃耆與當歸是五比一" }]) }));
    expect(calls.tts).toBe(1);
    expect(r.lines[0].heard).toBeUndefined();
  });

  it("朗讀服務出錯的句子當成還沒配音，其他句子照做；時間用估的", async () => {
    stubServices({ ttsFails: (t) => t.includes("第二") });
    const r = await prepareNarration(options({ lines: narration([{ at: 0, text: "第一句" }, { at: 3, text: "第二句" }]) }));
    expect(r.lines.map((l) => l.status)).toEqual(["saved", "pending"]);
    expect(r.lines[1].note).toMatch(/朗讀服務連不上/);
    expect(r.meta.lines[1].key).toBeNull();
    expect(r.estimated).toBe(true);
  });

  it("地端：放不下（要讓動畫等）的句子重產一次，比較短才換", async () => {
    const calls = stubServices();
    // 20 個字約 5 秒，只有 1 秒：1.3 倍還是要等
    const r = await prepareNarration(options({ lines: narration([{ at: 0, text: "一二三四五六七八九十一二三四五六七八九十" }, { at: 1, text: "好" }]) }));
    expect(calls.tts).toBe(3);
    expect(r.lines[0].regenerated).toBe(true);
    expect(r.plan.waits.length).toBe(1);
  });

  it("系統語音：不合成，時間照每秒 4.5 字估；朗讀 API 還沒測試：當成還沒配音", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    const lines = narration([{ at: 0, text: "一二三四五六七八九" }]);
    const sys = await prepareNarration(options({ lines, speech: null }));
    expect(sys.meta.engine).toBe("system");
    expect(sys.lines[0].status).toBe("system");
    expect(sys.plan.lines[0].end).toBeCloseTo(2, 5);
    const blocked = await prepareNarration(options({ lines, speech: null, speechBlocked: "朗讀 API 還沒測試" }));
    expect(blocked.lines[0]).toMatchObject({ status: "pending", note: "朗讀 API 還沒測試" });
    // 記成 API、還沒配音（之後按「🔄 配音」補上）；回報只在開頭說一次原因
    expect(blocked.meta.engine).toBe("api");
    const report = narrationReport(lines, blocked, 4);
    expect(report).toMatch(/^旁白（還沒配音：朗讀 API 還沒測試。/);
    expect(report.match(/朗讀 API 還沒測試/g)).toHaveLength(1);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("給 AI 的回報", () => {
  it("每句的時間、加快幾倍、等了幾秒、還沒配音、可能念錯；要等時建議怎麼改", () => {
    const lines = narration([
      { at: 0, text: "第一句", speaker: "老師" },
      { at: 2, text: "第二句" },
    ]);
    const text = narrationReport(
      lines,
      {
        meta: { engine: "api", lines: [{ key: "a", voice: "uncle_fu", slot: 0 }, { key: null, voice: "vivian", slot: 1 }] },
        lines: [{ key: "a", status: "saved", heard: "第一" }, { key: null, status: "pending", note: "朗讀服務連不上" }],
        plan: {
          clips: [],
          waits: [{ at: 2, seconds: 1.2 }],
          lines: [
            { start: 0, end: 3.2, rate: 1.3, waited: 0, overflow: 1.2 },
            { start: 3.35, end: 4, rate: 1, waited: 1.2, overflow: 0 },
          ],
          end: 4,
        },
        estimated: true,
        notes: ["對齊服務：連不上"],
      },
      6,
    );
    expect(text).toMatch(/第 1 句（老師／uncle_fu）：0～3\.2 秒；加快 1\.3 倍；太長：動畫要停下來等 1\.2 秒；可能念錯：語音辨識聽成「第一」/);
    expect(text).toMatch(/第 2 句（旁白／vivian）：.*前一句太長，動畫在這句的同步點等了 1\.2 秒；還沒配音（朗讀服務連不上）/);
    expect(text).toMatch(/有些句子還沒配音/);
    expect(text).toMatch(/請縮短太長的句子/);
    expect(text).toMatch(/服務：對齊服務：連不上/);
  });
});
