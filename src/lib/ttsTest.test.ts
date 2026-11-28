/**
 * 朗讀 API 的測試（SPEC §11.6）：測試過的設定才能用；網址、模型、金鑰、聲音改了要重測；量每秒幾字
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, ttsCastVoices, type Settings } from "./settings";
import { describeTtsTest, hash53, parseTtsTest, runTtsTest, speakingSeconds, spokenLength, TTS_TEST_SAMPLE, ttsReady, ttsTestKey } from "./ttsTest";

afterEach(() => vi.unstubAllGlobals());

const LOCAL: Partial<Settings> = { ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsModel: "qwen3-tts", ttsVoice: "vivian" };
const make = (over: Partial<Settings> = {}) => ({ ...DEFAULT_SETTINGS, ...LOCAL, ...over }) as Settings;
const tested = (s: Settings): Settings => ({ ...s, ttsTest: JSON.stringify({ key: ttsTestKey(s), at: 1, voices: [], timing: "volume" }) });

describe("測試過才能用", () => {
  it("系統語音不用測試；朗讀 API 沒測試、或測試的設定不一樣就不行", () => {
    expect(ttsReady({ ...DEFAULT_SETTINGS, ttsService: "system" })).toBe(true);
    const s = make();
    expect(ttsReady(s)).toBe(false);
    expect(ttsReady(tested(s))).toBe(true);
    expect(ttsReady({ ...tested(s), ttsTest: "壞掉的 JSON" })).toBe(false);
  });

  it("網址、金鑰、模型、主要聲音、對話用的聲音改了要重測；語氣指示、同意、聲音的描述不算", () => {
    const s = tested(make({ ttsKey: "k1" }));
    for (const change of [{ ttsUrl: "http://127.0.0.1:7600/v1" }, { ttsKey: "k2" }, { ttsModel: "other" }, { ttsVoice: "serena" }, { ttsVoice2: "uncle_fu" }, { ttsService: "api" as const, ttsUrl: "" }])
      expect(ttsReady({ ...s, ...change }), JSON.stringify(change)).toBe(false);
    for (const same of [{ ttsInstructions: "溫和" }, { ttsConsentUrl: "x" }, { ttsVoiceNote: "年輕女聲" }, { ttsUrl: "http://127.0.0.1:7500/v1/" }]) expect(ttsReady({ ...s, ...same }), JSON.stringify(same)).toBe(true);
  });

  it("網址空白（上面的 AI 服務）：照上面的網址與金鑰；設定裡不存金鑰本身", () => {
    const s = tested(make({ ttsUrl: "", apiKey: "主金鑰-秘密" }));
    expect(ttsReady(s)).toBe(true);
    expect(ttsReady({ ...s, apiKey: "別的" })).toBe(false);
    expect(s.ttsTest).not.toContain("秘密");
    expect(hash53("a")).not.toBe(hash53("b"));
  });

  it("對話用的聲音：去掉空白、重複的；系統語音用系統的聲音", () => {
    expect(ttsCastVoices(make({ ttsVoice2: " vivian ", ttsVoice3: "eric", ttsVoice3Note: "男聲" }))).toEqual([
      { voice: "vivian", note: "" },
      { voice: "eric", note: "男聲" },
    ]);
    expect(ttsCastVoices({ ...DEFAULT_SETTINGS, ttsSystemVoice2: "Zhiwei" }).map((v) => v.voice)).toEqual(["", "Zhiwei"]);
  });
});

describe("每秒幾字", () => {
  it("說話的時間扣掉頭尾與超過 0.35 秒的停頓；沒有逐字時間時照音量", () => {
    const pcm = { rate: 100, data: new Float32Array(500) };
    const chars = [
      { index: 0, start: 0.2, end: 0.4 },
      { index: 1, start: 0.4, end: 0.6 },
      { index: 2, start: 1.6, end: 1.8 }, // 停了 1 秒，只算 0.35
    ];
    expect(speakingSeconds(pcm, chars)).toBeCloseTo(0.95, 5);
    expect(speakingSeconds(pcm, [])).toBe(0); // 都是靜音
    expect(spokenLength("你好，AI 家教。")).toBe(6);
  });

  it("跑測試：每個聲音唸一次範例，用對齊服務的逐字時間算每秒幾字；讀聲音清單；只記雜湊", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      asked.push(url);
      if (url.endsWith("/audio/speech")) return new Response(new Uint8Array(24000 * 2 * 4), { headers: { "content-type": "audio/pcm", "x-sample-rate": "24000" } });
      if (url.endsWith("/audio/alignments")) {
        const n = spokenLength(TTS_TEST_SAMPLE);
        // 每個字 0.2 秒，從 0.1 秒開始
        const chars = [...TTS_TEST_SAMPLE].filter((c) => /[\p{L}\p{N}]/u.test(c));
        expect(chars).toHaveLength(n);
        return new Response(JSON.stringify({ words: chars.map((c, i) => ({ word: c, start: 0.1 + i * 0.2, end: 0.3 + i * 0.2 })) }));
      }
      if (url.endsWith("/audio/voices")) return new Response(JSON.stringify({ voices: ["vivian", "eric"] }));
      throw new Error(`沒想到的請求 ${url} ${String(init?.method)}`);
    });
    const s = make({ ttsVoice2: "eric", alignUrl: "http://127.0.0.1:7200/v1" });
    const r = await runTtsTest(s);
    expect(r.key).toBe(ttsTestKey(s));
    expect(r.voices.map((v) => [v.voice, v.cps, v.seconds])).toEqual([
      ["vivian", 5, 4],
      ["eric", 5, 4],
    ]);
    expect([r.timing, r.list]).toEqual(["align", ["vivian", "eric"]]);
    expect(asked.filter((u) => u.endsWith("/audio/speech"))).toHaveLength(2);
    expect(ttsReady({ ...s, ttsTest: JSON.stringify(r) })).toBe(true);
    expect(parseTtsTest({ ...s, ttsTest: JSON.stringify(r) })?.voices).toHaveLength(2);
    expect(describeTtsTest(r, s)).toMatch(/測試通過：「vivian」每秒 5 字、「eric」每秒 5 字；逐字時間用對齊服務/);
  });

  it("對齊服務連不上：改用另外的語音辨識服務的逐字時間，記下原因；外部服務沒同意時不測、不送", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      if (url.endsWith("/audio/speech")) return new Response(new Uint8Array(24000 * 2), { headers: { "content-type": "audio/pcm" } });
      if (url.endsWith("/audio/alignments")) throw new TypeError("Failed to fetch");
      if (url.endsWith("/audio/transcriptions")) return new Response(JSON.stringify({ text: "x", words: [{ word: "你", start: 0, end: 0.2 }] }));
      return new Response("{}", { status: 404 });
    });
    const r = await runTtsTest(make({ alignUrl: "http://127.0.0.1:7200/v1", asrUrl: "http://127.0.0.1:7100/v1" }));
    expect(r.timing).toBe("asr");
    expect(r.timingNote).toMatch(/對齊服務：對齊服務連不上/);
    expect(r.list).toBeUndefined();
    asked.length = 0;
    await expect(runTtsTest(make({ ttsUrl: "https://tts.example.com/v1" }))).rejects.toThrow(/請先勾選同意/);
    expect(asked).toEqual([]);
  });

  it("朗讀服務出錯：說明是哪個聲音", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { message: "unknown voice" } }), { status: 400 }));
    await expect(runTtsTest(make({ ttsVoice: "Kore" }))).rejects.toThrow(/聲音「Kore」/);
  });
});
