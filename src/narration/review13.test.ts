// @vitest-environment jsdom
/**
 * 另一個 AI 第十三次複查（2026-11-25；1 個 P3）的重現與修正（SPEC §11.6）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCurrentVoice } from "../attach/voiceGuard";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { PAUSE_CAP, ttsTestKey } from "../lib/ttsTest";
import { MemoryStore } from "../storage/memory";
import { fileVoiceStore, narrationAccess } from "./host";
import { parseNarration } from "./spec";
import { lineKey, saveLine } from "./synth";
import { pcmToWavFile } from "./audio";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCurrentVoice(undefined);
});

const settings = (): Settings => {
  const s = { ...DEFAULT_SETTINGS, ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsModel: "tts", ttsVoice: "vivian" } as Settings;
  return { ...s, ttsTest: JSON.stringify({ key: ttsTestKey(s), at: 1, voices: [], timing: "volume" }) };
};
/** seconds 秒的 PCM 位元組（5%～95% 有聲音） */
const pcmBytes = (seconds: number) => {
  const n = Math.round(seconds * 24000);
  const bytes = new Uint8Array(n * 2);
  const v = new DataView(bytes.buffer);
  for (let i = Math.round(n * 0.05); i < Math.round(n * 0.95); i++) v.setInt16(i * 2, i % 2 ? 6000 : -6000, true);
  return bytes;
};
const speech = (seconds: number) => new Response(pcmBytes(seconds), { headers: { "content-type": "audio/pcm", "x-sample-rate": "24000" } });
const LONG = "這一句比較長";
const SECOND = "這裡先說很多字才到重點";
const K = lineKey(LONG, { baseUrl: "http://127.0.0.1:7500/v1", model: "tts", voice: "vivian" });

describe("[P3] 照用別的圖的短版也用掉這一輪的重產機會", () => {
  it("第一句照用別的圖剛存的短版（沒送請求）；第二句縮短後等待轉回第一句：第一句照樣重產一次", async () => {
    const store = new MemoryStore();
    const dir = "a/b";
    const s = settings();
    setCurrentVoice(s);
    const count = new Map<string, number>();
    const lengths: Record<string, number[]> = { [LONG]: [3.6, 1.0], [SECOND]: [2.6, 1.6] };
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const input = JSON.parse(String(init.body)).input as string;
      const n = (count.get(input) ?? 0) + 1;
      count.set(input, n);
      // 合成第二句時，別的圖剛好存好第一句的短版（1.8 秒）
      if (input === SECOND && n === 1) {
        const pcm = new Int16Array(pcmBytes(1.8).buffer);
        await saveLine(fileVoiceStore(store, dir), `${K}-other`, pcmToWavFile({ rate: 24000, data: Float32Array.from(pcm, (x) => x / 32768) }), { v: 1, text: LONG, chars: [], timing: "volume" });
      }
      return speech(lengths[input]?.[n - 1] ?? 0.5);
    });
    const lines = parseNarration({ animation: { duration: 8 }, narration: [{ at: 0, text: LONG }, { at: 0.5, text: "這裡先說很多字才到{重點@2}" }] }, 8).lines;
    const r = await narrationAccess({ store, dir, settings: () => s, figures: () => ({}) }).prepare(lines, {});
    expect(count.get(SECOND)).toBe(2); // 第二句重產了
    expect(count.get(LONG)).toBe(2); // 第一句照用別的圖的短版之後，還有一次重產
    for (const l of r.plan.lines) expect(l.overflow).toBeLessThanOrEqual(PAUSE_CAP);
    r.release?.();
  });
});
