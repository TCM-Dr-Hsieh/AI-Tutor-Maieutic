// @vitest-environment jsdom
/**
 * 另一個 AI 第九次複查（2026-11-25；2 個 P3）的重現與修正（SPEC §11.6）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCurrentVoice } from "../attach/voiceGuard";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { PAUSE_CAP, ttsTestKey } from "../lib/ttsTest";
import { MemoryStore } from "../storage/memory";
import { wrapFigure } from "../figure/svgFile";
import { fileVoiceStore, narrationAccess } from "./host";
import { parseNarration } from "./spec";
import { lineKey, saveLine } from "./synth";
import { cleanLine } from "./clean";
import { pcmToWavFile, type Pcm } from "./audio";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCurrentVoice(undefined);
});

const settings = (over: Partial<Settings> = {}): Settings => {
  const s = { ...DEFAULT_SETTINGS, ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsModel: "tts", ttsVoice: "vivian", ...over } as Settings;
  return { ...s, ttsTest: JSON.stringify({ key: ttsTestKey(s), at: 1, voices: [], timing: "volume" }) };
};
/** seconds 秒的聲音（5%～95% 有聲音） */
const pcmOf = (seconds: number): Pcm => {
  const n = Math.round(seconds * 24000);
  return { rate: 24000, data: Float32Array.from({ length: n }, (_, i) => (i > n * 0.05 && i < n * 0.95 ? (i % 2 ? 0.2 : -0.2) : 0)) };
};
const speech = (seconds: number) => {
  const p = pcmOf(seconds);
  const bytes = new Uint8Array(p.data.length * 2);
  const v = new DataView(bytes.buffer);
  p.data.forEach((x, i) => v.setInt16(i * 2, Math.round(x * 30000), true));
  return new Response(bytes, { headers: { "content-type": "audio/pcm", "x-sample-rate": "24000" } });
};
const LONG = "這一句比較長";
const K = lineKey(LONG, { baseUrl: "http://127.0.0.1:7500/v1", model: "tts", voice: "vivian" });
const narr = (lines: Array<{ at: number; text: string }>) => parseNarration({ animation: { duration: 8 }, narration: lines }, 8).lines;
/** 逐字時間：從 from 秒開始，每字 0.2 秒 */
const charsFrom = (text: string, from: number) => [...text].map((_, index) => ({ index, start: from + index * 0.2, end: from + (index + 1) * 0.2 }));

describe("[P3] 對齊時間超出音檔", () => {
  it("整理：逐字時間整段在聲音外面時，改照音量切（不切成 0 秒）", () => {
    const c = cleanLine(pcmOf(2.4), charsFrom(LONG, 2.46));
    expect(c.length).toBeGreaterThan(2);
    expect(c.timed).toBe(false);
  });

  it("整理：只有後面幾個字超出聲音時也不用（照用會把前面的話切掉）", () => {
    const c = cleanLine(pcmOf(2.4), charsFrom(LONG, 1.5)); // 1.5～2.7 秒
    expect(c.length).toBeGreaterThan(2);
    expect(c.timed).toBe(false);
  });

  it("整理：前面幾個字在聲音開始之前（負的時間）也不用", () => {
    const c = cleanLine(pcmOf(2.4), charsFrom(LONG, -0.9)); // -0.9～0.3 秒
    expect(c.length).toBeGreaterThan(2);
    expect(c.timed).toBe(false);
  });

  it("整理：逐字時間在聲音裡、照它卻切不出聲音（時間倒退）：改照音量", () => {
    const c = cleanLine(pcmOf(2.4), [{ index: 0, start: 2.0, end: 1.0 }]);
    expect(c.length).toBeGreaterThan(2);
  });

  it("整理：逐字時間對得上時照逐字時間（沒有變）", () => {
    const c = cleanLine(pcmOf(2.4), charsFrom(LONG, 0.5)); // 0.5～1.7 秒
    expect(c.timed).toBe(true);
    expect(c.length).toBeCloseTo(1.3, 2);
  });

  it("存好的那一段逐字時間超出音檔：挑版本時不當成最短的", async () => {
    const store = new MemoryStore();
    const dir = "a/b";
    const s = settings();
    setCurrentVoice(s);
    const vs = fileVoiceStore(store, dir);
    await saveLine(vs, K, pcmToWavFile(pcmOf(2.4)), { v: 1, text: LONG, chars: charsFrom(LONG, 2.46), timing: "align" });
    const short = `${K}-short`;
    await saveLine(vs, short, pcmToWavFile(pcmOf(1.2)), { v: 1, text: LONG, chars: [], timing: "volume" });
    vi.stubGlobal("fetch", async () => speech(0.5));
    const r = await narrationAccess({ store, dir, settings: () => s, figures: () => ({}) }).prepare(narr([{ at: 0, text: LONG }]), {});
    expect(r.meta.lines[0].key).toBe(short);
    r.release?.();
  });

  it("產生時對齊服務回傳的時間超出音檔：不用這份逐字時間（說明原因），這一句照樣唸、放不下照樣重產", async () => {
    const store = new MemoryStore();
    const dir = "a/c";
    const s = settings({ alignUrl: "http://127.0.0.1:7200/v1" });
    setCurrentVoice(s);
    let n = 0;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/audio/speech")) {
        if (JSON.parse(String(init.body)).input === LONG) n++;
        return speech(JSON.parse(String(init.body)).input === LONG ? (n === 1 ? 2.4 : 1.2) : 0.5);
      }
      // 對齊：第一次的時間整段往後偏 2.46 秒（超出 2.4 秒的音檔）
      const text = String((init.body as FormData).get("text"));
      const from = text === LONG && n === 1 ? 2.46 : 0.1;
      return new Response(JSON.stringify({ words: [...text].map((word, i) => ({ word, start: from + i * 0.15, end: from + (i + 1) * 0.15 })) }));
    });
    const r = await narrationAccess({ store, dir, settings: () => s, figures: () => ({}) }).prepare(narr([{ at: 0, text: LONG }, { at: 1, text: "第二句" }]), {});
    expect(n).toBe(2); // 第一版照音量整理後放不下，重產了
    expect(r.notes.join("\n")).toMatch(/對齊服務.*超出/);
    expect(r.plan.lines[0].end - r.plan.lines[0].start).toBeGreaterThan(0.5);
    r.release?.();
  });
});

describe("[P3] 兩張圖同時配音，後到的照用了仍然放不下的版本", () => {
  /** 甲（第二句在 1.2 秒）、乙（第二句在 0.6 秒）同時配音，LONG 每次的長度照 durations；兩張都等到要重產時才放行 */
  async function race(durations: number[]) {
    const count = new Map<string, number>();
    let openSecond: () => void = () => {};
    const secondGate = new Promise<void>((r) => (openSecond = r));
    let openRegen: () => void = () => {};
    const regenGate = new Promise<void>((r) => (openRegen = r));
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const input = JSON.parse(String(init.body)).input as string;
      const k = (count.get(input) ?? 0) + 1;
      count.set(input, k);
      if (input === "第二句" && k === 1) await secondGate;
      if (input === LONG && k === 2) await regenGate;
      return speech(input === LONG ? durations[k - 1] : 0.5);
    });
    const store = new MemoryStore();
    const dir = "a/d";
    const s = settings();
    setCurrentVoice(s);
    const figures: Record<string, string> = {};
    const prepare = (lines: Array<{ at: number; text: string }>) => narrationAccess({ store, dir, settings: () => s, figures: () => figures }).prepare(narr(lines), {});
    const z = await prepare([{ at: 0, text: LONG }]); // 只存著較長的
    figures["figures/z.svg"] = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", narration: z.meta, createdBy: "agent", createdAt: "x" });
    z.release?.();
    const a = prepare([{ at: 0, text: LONG }, { at: 1.2, text: "第二句" }]); // 1.5 秒的版本放得下
    const b = prepare([{ at: 0, text: LONG }, { at: 0.6, text: "第二句" }]); // 要 0.6 秒的版本才放得下
    await vi.waitFor(() => expect(count.get("第二句")).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    openSecond();
    await vi.waitFor(() => expect(count.get(LONG)).toBe(2)); // 甲在重產
    await new Promise((r) => setTimeout(r, 20));
    openRegen();
    const [ra, rb] = await Promise.all([a, b]);
    ra.release?.();
    rb.release?.();
    return { ra, rb, count };
  }

  it("先到的重產好的版本這張還是放不下：再重產一次，換成更短的", async () => {
    const { ra, rb, count } = await race([2.4, 1.5, 0.6]);
    expect(ra.plan.lines[0].overflow).toBeLessThanOrEqual(PAUSE_CAP);
    expect(count.get(LONG)).toBe(3);
    expect(rb.meta.lines[0].key).not.toBe(ra.meta.lines[0].key);
    expect(rb.plan.lines[0].overflow).toBeLessThanOrEqual(PAUSE_CAP);
  });

  it("再重產的比先到的那一版還長：照用先到的那一版（挑最短的）", async () => {
    const { ra, rb, count } = await race([2.4, 1.5, 2.0]);
    expect(count.get(LONG)).toBe(3);
    expect(rb.meta.lines[0].key).toBe(ra.meta.lines[0].key);
  });
});
