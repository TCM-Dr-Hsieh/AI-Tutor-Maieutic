// @vitest-environment jsdom
/**
 * 另一個 AI 第十一次複查（2026-11-25；2 個 P3）的重現與修正（SPEC §11.6）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCurrentVoice } from "../attach/voiceGuard";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { PAUSE_CAP, ttsTestKey } from "../lib/ttsTest";
import { MemoryStore } from "../storage/memory";
import { wrapFigure } from "../figure/svgFile";
import { narrationAccess } from "./host";
import { parseNarration } from "./spec";
import { lineKey } from "./synth";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCurrentVoice(undefined);
});

const settings = (): Settings => {
  const s = { ...DEFAULT_SETTINGS, ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsModel: "tts", ttsVoice: "vivian" } as Settings;
  return { ...s, ttsTest: JSON.stringify({ key: ttsTestKey(s), at: 1, voices: [], timing: "volume" }) };
};
/** seconds 秒的聲音（5%～95% 有聲音） */
const speech = (seconds: number) => {
  const n = Math.round(seconds * 24000);
  const bytes = new Uint8Array(n * 2);
  const v = new DataView(bytes.buffer);
  for (let i = Math.round(n * 0.05); i < Math.round(n * 0.95); i++) v.setInt16(i * 2, i % 2 ? 6000 : -6000, true);
  return new Response(bytes, { headers: { "content-type": "audio/pcm", "x-sample-rate": "24000" } });
};
const LONG = "這一句比較長";
const SECOND = "這裡先說很多字才到{重點@2}";
const narr = (lines: Array<{ at: number; text: string }>) => parseNarration({ animation: { duration: 8 }, narration: lines }, 8).lines;

/** 替身朗讀：每句第幾次回幾秒照 lengths（沒列到的 0.5 秒） */
function tts(lengths: Record<string, number[]>, fail?: (text: string, n: number) => boolean) {
  const count = new Map<string, number>();
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body)).input as string;
    const n = (count.get(input) ?? 0) + 1;
    count.set(input, n);
    if (fail?.(input, n)) return new Response("壞掉了", { status: 500 });
    return speech(lengths[input]?.[n - 1] ?? 0.5);
  });
  return count;
}

describe("[P3] 前一句縮短後，後一句照舊的排程判斷", () => {
  it("第一句換成較短的之後，等待改算在第二句（關鍵詞之前話比較多）：同一次就重產第二句", async () => {
    const count = tts({ [LONG]: [3.2, 1.2], 這裡先說很多字才到重點: [3.0, 1.2] });
    const s = settings();
    setCurrentVoice(s);
    const r = await narrationAccess({ store: new MemoryStore(), dir: "a/b", settings: () => s, figures: () => ({}) }).prepare(narr([{ at: 0, text: LONG }, { at: 0.5, text: SECOND }]), {});
    expect(count.get(LONG)).toBe(2);
    expect(count.get("這裡先說很多字才到重點")).toBe(2);
    expect(r.plan.lines[1].overflow).toBeLessThanOrEqual(PAUSE_CAP);
    r.release?.();
  });
});

/** 寫檔前可以失敗的 MemoryStore */
class HookStore extends MemoryStore {
  onWrite: ((path: string) => void) | null = null;
  async writeBytes(path: string, data: Uint8Array) {
    this.onWrite?.(path);
    return super.writeBytes(path, data);
  }
}

describe("[P3] 新的短版寫檔失敗時丟掉已經找到的短版", () => {
  it("乙找到甲的較短版本、再重產成功但逐字時間寫不進去：照用找到的那一版", async () => {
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
      return speech(input === LONG ? [3.2, 1.5, 0.6][k - 1] : 0.5);
    });
    const store = new HookStore();
    const dir = "a/c";
    const K = lineKey(LONG, { baseUrl: "http://127.0.0.1:7500/v1", model: "tts", voice: "vivian" });
    let variants = 0;
    store.onWrite = (path) => {
      if (path.startsWith(`${dir}/voice/${K}-`) && path.endsWith(".json") && ++variants === 2) throw new Error("寫不進去"); // 乙的新短版
    };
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
    expect(count.get(LONG)).toBe(3); // 乙重產成功
    expect(variants).toBe(2); // 寫檔失敗
    expect(rb.meta.lines[0].key).toBe(ra.meta.lines[0].key);
    expect(rb.meta.lines[0].key).not.toBe(K);
    ra.release?.();
    rb.release?.();
  });
});
