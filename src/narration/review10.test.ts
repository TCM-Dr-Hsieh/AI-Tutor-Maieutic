// @vitest-environment jsdom
/**
 * 另一個 AI 第十次複查（2026-11-25；2 個 P3）的重現與修正（SPEC §11.6）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCurrentVoice } from "../attach/voiceGuard";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { ttsTestKey } from "../lib/ttsTest";
import { MemoryStore } from "../storage/memory";
import { wrapFigure } from "../figure/svgFile";
import { narrationAccess } from "./host";
import { parseNarration } from "./spec";
import { cleanLine } from "./clean";
import type { Pcm } from "./audio";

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
const narr = (lines: Array<{ at: number; text: string }>) => parseNarration({ animation: { duration: 8 }, narration: lines }, 8).lines;

describe("[P3] 逐字時間順序倒退", () => {
  it("整理：兩個字都在聲音裡但順序倒退，改照音量（不切掉有聲音的部分）", () => {
    const c = cleanLine(pcmOf(1), [
      { index: 0, start: 0.6, end: 0.9 },
      { index: 1, start: 0.1, end: 0.4 },
    ]);
    expect(c.length).toBeGreaterThan(0.85);
    expect(c.timed).toBe(false);
  });

  it("整理：後一個字的結束早於開始（切得出聲音、但會切掉後面的話）也改照音量", () => {
    const c = cleanLine(pcmOf(1), [
      { index: 0, start: 0.1, end: 0.5 },
      { index: 1, start: 0.6, end: 0.55 },
    ]);
    expect(c.length).toBeGreaterThan(0.85);
    expect(c.timed).toBe(false);
  });

  it("整理：順序對、前後字的時間有一點重疊時照逐字時間（沒有變）", () => {
    const c = cleanLine(pcmOf(1), [
      { index: 0, start: 0.2, end: 0.5 },
      { index: 1, start: 0.45, end: 0.7 },
    ]);
    expect(c.timed).toBe(true);
    expect(c.length).toBeCloseTo(0.6, 2);
  });

  it("產生時對齊服務回傳的時間順序倒退：不用這份逐字時間，說明原因", async () => {
    const s = settings({ alignUrl: "http://127.0.0.1:7200/v1" });
    setCurrentVoice(s);
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/audio/speech")) return speech(1);
      const text = String((init.body as FormData).get("text"));
      const n = [...text].length;
      return new Response(JSON.stringify({ words: [...text].map((word, i) => ({ word, start: 0.85 - ((i + 1) * 0.75) / n, end: 0.85 - (i * 0.75) / n })) }));
    });
    const r = await narrationAccess({ store: new MemoryStore(), dir: "a/b", settings: () => s, figures: () => ({}) }).prepare(narr([{ at: 0, text: "倒過來" }]), {});
    expect(r.lines[0].timing).toBe("volume");
    expect(r.notes.join("\n")).toMatch(/對齊服務.*對不上/);
    expect(r.plan.lines[0].end - r.plan.lines[0].start).toBeGreaterThan(0.8);
    r.release?.();
  });
});

describe("[P3] 重產失敗時丟掉已經找到的短版", () => {
  it("乙找到甲的較短版本、這張放不下想再重產，朗讀服務出錯：照用找到的那一版", async () => {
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
      if (input === LONG && k === 3) return new Response("壞掉了", { status: 500 });
      return speech(input === LONG ? [3.2, 1.5][k - 1] : 0.5);
    });
    const store = new MemoryStore();
    const dir = "a/c";
    const s = settings();
    setCurrentVoice(s);
    const figures: Record<string, string> = {};
    const prepare = (lines: Array<{ at: number; text: string }>) => narrationAccess({ store, dir, settings: () => s, figures: () => figures }).prepare(narr(lines), {});
    const z = await prepare([{ at: 0, text: LONG }]); // 只存著較長的
    figures["figures/z.svg"] = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", narration: z.meta, createdBy: "agent", createdAt: "x" });
    z.release?.();
    const a = prepare([{ at: 0, text: LONG }, { at: 1.2, text: "第二句" }]); // 1.5 秒的放得下
    const b = prepare([{ at: 0, text: LONG }, { at: 0.6, text: "第二句" }]); // 1.5 秒的也放不下
    await vi.waitFor(() => expect(count.get("第二句")).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    openSecond();
    await vi.waitFor(() => expect(count.get(LONG)).toBe(2));
    await new Promise((r) => setTimeout(r, 20));
    openRegen();
    const [ra, rb] = await Promise.all([a, b]);
    expect(count.get(LONG)).toBe(3); // 乙想再重產、出錯
    expect(rb.meta.lines[0].key).toBe(ra.meta.lines[0].key);
    expect(rb.plan.lines[0].overflow).toBeLessThan(1);
    ra.release?.();
    rb.release?.();
  });

  it("重產時按停止：照樣停（不當成服務出錯、照用找到的）", async () => {
    const s = settings();
    setCurrentVoice(s);
    const stop = new AbortController();
    let n = 0;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      if (JSON.parse(String(init.body)).input !== LONG) return speech(0.5);
      if (++n === 2) {
        stop.abort();
        throw new DOMException("已停止", "AbortError");
      }
      return speech(3.2);
    });
    const access = narrationAccess({ store: new MemoryStore(), dir: "a/d", settings: () => s, figures: () => ({}), signal: stop.signal });
    await expect(access.prepare(narr([{ at: 0, text: LONG }, { at: 1, text: "第二句" }]), {})).rejects.toThrow(/停止/);
    expect(n).toBe(2);
  });
});
