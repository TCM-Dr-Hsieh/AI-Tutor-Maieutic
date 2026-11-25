// @vitest-environment jsdom
/**
 * 另一個 AI 第七次複查（2026-11-25；2 個 P3）的重現與修正（SPEC §11.6）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCurrentVoice } from "../attach/voiceGuard";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { ttsTestKey } from "../lib/ttsTest";
import { MemoryStore } from "../storage/memory";
import { readFigureMeta, wrapFigure } from "../figure/svgFile";
import { fileVoiceStore, narrationAccess, whiteboardNarration } from "./host";
import { parseNarration } from "./spec";
import { lineKey, loadLine, wavName, wordsName } from "./synth";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCurrentVoice(undefined);
});

const settings = (): Settings => {
  const s = { ...DEFAULT_SETTINGS, ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsModel: "tts", ttsVoice: "vivian", alignUrl: "http://127.0.0.1:7200/v1" } as Settings;
  return { ...s, ttsTest: JSON.stringify({ key: ttsTestKey(s), at: 1, voices: [], timing: "align" }) };
};
const speech = (seconds: number) => {
  const n = Math.round(seconds * 24000);
  const pcm = new Uint8Array(n * 2);
  const v = new DataView(pcm.buffer);
  for (let i = Math.round(n * 0.05); i < Math.round(n * 0.95); i++) v.setInt16(i * 2, i % 2 ? 6000 : -6000, true);
  return new Response(pcm, { headers: { "content-type": "audio/pcm", "x-sample-rate": "24000" } });
};
const LONG = "這一句比較長";
const K = lineKey(LONG, { baseUrl: "http://127.0.0.1:7500/v1", model: "tts", voice: "vivian" });
const narr = (lines: Array<{ at: number; text: string }>) => parseNarration({ animation: { duration: 8 }, narration: lines }, 8).lines;
const secondsOf = async (store: MemoryStore, dir: string, key: string) => {
  const l = (await loadLine(fileVoiceStore(store, dir), key))!;
  return l.pcm.data.length / l.pcm.rate;
};

/**
 * 替身服務：LONG 第單數次 2.4 秒、第雙數次 1.2 秒（每次的位元組都一樣）；其他句 0.5 秒。
 * 對齊照送來的聲音長度回傳逐字時間，乘上 scale（換了對齊設定時逐字時間不一樣）
 */
function services() {
  const count = new Map<string, number>();
  const align = { scale: 1 };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/audio/speech")) {
      const input = JSON.parse(String(init.body)).input as string;
      const n = (count.get(input) ?? 0) + 1;
      count.set(input, n);
      return speech(input === LONG ? (n % 2 ? 2.4 : 1.2) : 0.5);
    }
    const form = init.body as FormData;
    const seconds = ((await (form.get("file") as Blob).arrayBuffer()).byteLength - 44) / 2 / 24000;
    const chars = [...String(form.get("text"))].filter((c) => /\p{L}/u.test(c));
    return new Response(JSON.stringify({ words: chars.map((word, i) => ({ word, start: (align.scale * seconds * i) / chars.length, end: (align.scale * seconds * (i + 1)) / chars.length })) }));
  });
  return { count, align };
}

function setup(dir: string) {
  const store = new MemoryStore();
  const s = settings();
  setCurrentVoice(s);
  const figures: Record<string, string> = {};
  const draw = async (name: string, lines: Array<{ at: number; text: string }>) => {
    const r = await narrationAccess({ store, dir, settings: () => s, figures: () => figures }).prepare(narr(lines), {});
    figures[`figures/${name}.svg`] = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", narration: r.meta, createdBy: "agent", createdAt: "x" });
    r.release?.();
    return r;
  };
  return { store, draw };
}

describe("[P3] 照用快取時放不下", () => {
  it("同樣的文字與時間再做一張：照用之前重產的較短那一版，不用等、不再呼叫朗讀服務", async () => {
    const { count } = services();
    const { store, draw } = setup("a/b");
    const a = await draw("a", [{ at: 0, text: LONG }, { at: 1, text: "第二句" }]);
    expect(count.get(LONG)).toBe(2); // 甲重產了較短的
    const b = await draw("b", [{ at: 0, text: LONG }, { at: 1, text: "第二句" }]);
    expect(count.get(LONG)).toBe(2);
    expect(b.meta.lines[0].key).toBe(a.meta.lines[0].key);
    expect(await secondsOf(store, "a/b", b.meta.lines[0].key!)).toBeCloseTo(1.2, 2);
    expect(b.plan.lines[0].waited).toBe(0);
  });

  it("只存著較長的那一版、這張放不下：照樣重產一次，換成較短的", async () => {
    const { count } = services();
    const { store, draw } = setup("a/c");
    const a = await draw("a", [{ at: 0, text: LONG }]); // 放得下：只存較長的
    expect(a.meta.lines[0].key).toBe(K);
    const b = await draw("b", [{ at: 0, text: LONG }, { at: 1, text: "第二句" }]);
    expect(count.get(LONG)).toBe(2);
    expect(b.lines[0].regenerated).toBe(true);
    expect(b.meta.lines[0].key).not.toBe(K);
    expect(await secondsOf(store, "a/c", b.meta.lines[0].key!)).toBeCloseTo(1.2, 2);
    expect(await secondsOf(store, "a/c", K)).toBeCloseTo(2.4, 2); // 甲照舊
  });

  it("🔄 配音照用配好的句子：放不下也不重產（配好的照用）", async () => {
    const { count } = services();
    const { store, draw } = setup("a/f");
    const a = await draw("a", [{ at: 0, text: LONG }]); // 較長的那一版配好了
    const spec = { animation: { duration: 8 }, elements: [], narration: [{ at: 0, text: LONG }, { at: 1, text: "第二句" }] };
    let figure = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", spec: spec as never, narration: { engine: "api", lines: [a.meta.lines[0], { key: null, voice: "vivian", slot: 0 }] }, createdBy: "agent", createdAt: "x" });
    const s = settings();
    const wb = whiteboardNarration({ store, dir: "a/f", settings: () => s, figures: () => ({ "figures/f.svg": figure }), saveFigure: (_p, svg) => void (figure = svg), locked: () => false });
    expect(await wb.redub!("figures/f.svg")).toBeNull();
    expect(count.get(LONG)).toBe(1);
    expect(readFigureMeta(figure)!.narration!.lines[0].key).toBe(K);
  });
});

describe("[P3] 重產出一樣的短聲音", () => {
  it("長版清掉、換了對齊設定再做一張：不改到舊圖那一段的逐字時間", async () => {
    const { align } = services();
    const { store, draw } = setup("a/d");
    const a = await draw("a", [{ at: 0, text: LONG }, { at: 1, text: "第二句" }]);
    const v1 = a.meta.lines[0].key!;
    const before = await store.readBytes(`a/d/voice/${wordsName(v1)}`);
    await store.remove(`a/d/voice/${wavName(K)}`);
    await store.remove(`a/d/voice/${wordsName(K)}`);
    align.scale = 0.9;
    const b = await draw("b", [{ at: 0, text: LONG }, { at: 1, text: "第二句" }]);
    expect(await store.readBytes(`a/d/voice/${wordsName(v1)}`)).toEqual(before);
    expect(await loadLine(fileVoiceStore(store, "a/d"), b.meta.lines[0].key!)).not.toBeNull();
  });

  it("較短的那一版這張還是放不下、重產出一樣的聲音但逐字時間不同：存成另一段，舊圖那一段不動", async () => {
    const { count, align } = services();
    const { store, draw } = setup("a/e");
    const a = await draw("a", [{ at: 0, text: LONG }, { at: 1, text: "第二句" }]);
    const v1 = a.meta.lines[0].key!;
    const before = await store.readBytes(`a/e/voice/${wordsName(v1)}`);
    align.scale = 0.9;
    count.set(LONG, 1); // 下一次是 1.2 秒，位元組和甲的較短那一版一樣
    const b = await draw("b", [{ at: 0, text: LONG }, { at: 0.4, text: "第二句" }]);
    expect(b.lines[0].regenerated).toBe(true);
    expect(b.meta.lines[0].key).not.toBe(v1);
    expect(await store.readBytes(`a/e/voice/${wordsName(v1)}`)).toEqual(before);
    expect(await loadLine(fileVoiceStore(store, "a/e"), b.meta.lines[0].key!)).not.toBeNull();
  });
});
