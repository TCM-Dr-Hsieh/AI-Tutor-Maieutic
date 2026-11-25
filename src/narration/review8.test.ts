// @vitest-environment jsdom
/**
 * 另一個 AI 第八次複查（2026-11-25；3 個 P3）的重現與修正（SPEC §11.6）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCurrentVoice } from "../attach/voiceGuard";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { ttsTestKey } from "../lib/ttsTest";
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

const settings = (over: Partial<Settings> = {}): Settings => {
  const s = { ...DEFAULT_SETTINGS, ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsModel: "tts", ttsVoice: "vivian", ...over } as Settings;
  return { ...s, ttsTest: JSON.stringify({ key: ttsTestKey(s), at: 1, voices: [], timing: "volume" }) };
};
/** seconds 秒的聲音，只有 from～to 秒有聲音（其他是靜音） */
const speech = (seconds: number, from = seconds * 0.05, to = seconds * 0.95) => {
  const pcm = new Uint8Array(Math.round(seconds * 24000) * 2);
  const v = new DataView(pcm.buffer);
  for (let i = Math.round(from * 24000); i < Math.round(to * 24000); i++) v.setInt16(i * 2, i % 2 ? 6000 : -6000, true);
  return new Response(pcm, { headers: { "content-type": "audio/pcm", "x-sample-rate": "24000" } });
};
const LONG = "這一句比較長";
const K = lineKey(LONG, { baseUrl: "http://127.0.0.1:7500/v1", model: "tts", voice: "vivian" });
const narr = (lines: Array<{ at: number; text: string }>) => parseNarration({ animation: { duration: 8 }, narration: lines }, 8).lines;

/** 替身服務：LONG 第幾次回什麼聲音由 long(n) 決定；其他句 0.5 秒。語音辨識照 heard(n) 回傳 */
function services(o: { long: (n: number) => Response; hold?: (text: string, n: number) => Promise<void> | void; heard?: (n: number) => string }) {
  const count = new Map<string, number>();
  let last = { text: "", n: 0 };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/audio/speech")) {
      const input = JSON.parse(String(init.body)).input as string;
      const n = (count.get(input) ?? 0) + 1;
      count.set(input, n);
      last = { text: input, n };
      await o.hold?.(input, n);
      return input === LONG ? o.long(n) : speech(0.5);
    }
    // 語音辨識：念對時照原稿，否則照 heard
    const text = last.text === LONG && o.heard ? o.heard(last.n) : last.text;
    return new Response(JSON.stringify({ text, words: [] }));
  });
  return count;
}

function setup(dir: string, s = settings()) {
  const store = new MemoryStore();
  setCurrentVoice(s);
  const figures: Record<string, string> = {};
  const prepare = (lines: Array<{ at: number; text: string }>) => narrationAccess({ store, dir, settings: () => s, figures: () => figures }).prepare(narr(lines), {});
  const save = (name: string, r: Awaited<ReturnType<typeof prepare>>) => {
    figures[`figures/${name}.svg`] = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", narration: r.meta, createdBy: "agent", createdAt: "x" });
    r.release?.();
    return r;
  };
  return { store, prepare, save };
}

describe("[P3] 快取照整理後的長度挑", () => {
  it("較短的版本原始檔比較長（頭尾靜音多）、整理後比較短：照用它，不再呼叫朗讀服務", async () => {
    // 第一次 1.9 秒（幾乎都有聲音）；重產的 2.0 秒，只有中間 0.8 秒有聲音
    const count = services({ long: (n) => (n === 1 ? speech(1.9) : speech(2.0, 0.6, 1.4)) });
    const { prepare, save } = setup("a/b");
    const a = save("a", await prepare([{ at: 0, text: LONG }, { at: 1, text: "第二句" }]));
    expect(count.get(LONG)).toBe(2);
    expect(a.meta.lines[0].key).not.toBe(K); // 換成了整理後較短的那一版
    const b = save("b", await prepare([{ at: 0, text: LONG }, { at: 1, text: "第二句" }]));
    expect(count.get(LONG)).toBe(2);
    expect(b.meta.lines[0].key).toBe(a.meta.lines[0].key);
    expect(b.plan.lines[0].waited).toBe(0);
  });
});

describe("[P3] 兩張圖同時縮短同一句", () => {
  it("同一句的鎖內重查快取：後到的照用先到的重產結果，不再送一次", async () => {
    let openSecond: () => void = () => {};
    const secondGate = new Promise<void>((r) => (openSecond = r));
    let openRegen: () => void = () => {};
    const regenGate = new Promise<void>((r) => (openRegen = r));
    const count = services({
      long: (n) => speech(n % 2 ? 2.4 : 1.2),
      hold: async (text, n) => {
        if (text === "第二句" && n === 1) await secondGate;
        if (text === LONG && n === 2) await regenGate;
      },
    });
    const { prepare, save } = setup("a/c");
    save("z", await prepare([{ at: 0, text: LONG }])); // 只存著較長的
    const a = prepare([{ at: 0, text: LONG }, { at: 1, text: "第二句" }]);
    const b = prepare([{ at: 0, text: LONG }, { at: 1, text: "第二句" }]);
    await vi.waitFor(() => expect(count.get("第二句")).toBe(1)); // 甲在合成第二句，乙在等
    await new Promise((r) => setTimeout(r, 20));
    openSecond();
    await vi.waitFor(() => expect(count.get(LONG)).toBe(2)); // 甲在重產
    await new Promise((r) => setTimeout(r, 20)); // 乙也到了要重產的時候
    openRegen();
    const [ra, rb] = await Promise.all([a, b]);
    expect(count.get(LONG)).toBe(2);
    expect(rb.meta.lines[0].key).toBe(ra.meta.lines[0].key);
    expect(ra.meta.lines[0].key).not.toBe(K);
    save("a", ra);
    save("b", rb);
  });
});

describe("[P3] 換上念對的版本", () => {
  it("照用的快取念錯、放不下重產出念對的較短版本：回報不再說念錯", async () => {
    const count = services({ long: (n) => speech(n <= 2 ? 2.4 : 1.2), heard: (n) => (n <= 2 ? "完全不對的字" : LONG) });
    const { prepare, save } = setup("a/d", settings({ asrUrl: "http://127.0.0.1:7100/v1" }));
    const z = save("z", await prepare([{ at: 0, text: LONG }])); // 念錯兩次，存下念錯的
    expect(z.lines[0].heard).toBe("完全不對的字");
    const b = save("b", await prepare([{ at: 0, text: LONG }, { at: 1, text: "第二句" }]));
    expect(count.get(LONG)).toBe(3);
    expect(b.meta.lines[0].key).not.toBe(K);
    expect(b.lines[0].heard).toBeUndefined();
  });
});
