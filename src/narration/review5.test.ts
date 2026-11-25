// @vitest-environment jsdom
/**
 * 另一個 AI 第五次複查（2026-11-25；2 個 P2、1 個 P3）的重現與修正（SPEC §11.6）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCurrentVoice } from "../attach/voiceGuard";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { hash53, ttsTestKey } from "../lib/ttsTest";
import { MemoryStore } from "../storage/memory";
import { wrapFigure } from "../figure/svgFile";
import { fileVoiceStore, narrationAccess, whiteboardNarration } from "./host";
import { parseNarration } from "./spec";
import { lineKey, loadLine, saveLine, wavName, wordsName } from "./synth";
import { pcmToWavFile } from "./audio";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCurrentVoice(undefined);
});

const base = (over: Partial<Settings> = {}): Settings => {
  const s = { ...DEFAULT_SETTINGS, ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsModel: "tts", ttsVoice: "vivian", ...over } as Settings;
  return { ...s, ttsTest: JSON.stringify({ key: ttsTestKey(s), at: 1, voices: [], timing: "volume" }) };
};
/** 幾秒的聲音（24000 Hz），中間有聲音 */
const speech = (seconds = 1) => {
  const n = Math.round(seconds * 24000);
  const pcm = new Uint8Array(n * 2);
  const v = new DataView(pcm.buffer);
  for (let i = Math.round(n * 0.05); i < Math.round(n * 0.95); i++) v.setInt16(i * 2, i % 2 ? 6000 : -6000, true);
  return new Response(pcm, { headers: { "content-type": "audio/pcm", "x-sample-rate": "24000" } });
};
const narr = (texts: string[]) => parseNarration({ animation: { duration: 8 }, narration: texts.map((text, i) => ({ at: i * 3, text })) }, 8).lines;
const keyOf = (text: string) => lineKey(text, { baseUrl: "http://127.0.0.1:7500/v1", model: "tts", voice: "vivian" });

async function cache(store: MemoryStore, dir: string, text: string) {
  const k = keyOf(text);
  await saveLine(fileVoiceStore(store, dir), k, pcmToWavFile({ rate: 24000, data: new Float32Array(2400).fill(0.1) }), { v: 1, text, chars: [], timing: "volume" });
  return k;
}

describe("[P2] 兩張圖同時配同一句", () => {
  it("同一句只產生一次，另一張等它產好照用：存下的聲音與逐字時間是同一批", async () => {
    const store = new MemoryStore();
    const dir = "a/b";
    const s = base({ alignUrl: "http://127.0.0.1:7200/v1" });
    setCurrentVoice(s);
    let openFirst: () => void = () => {};
    const first = new Promise<void>((r) => (openFirst = r));
    let tts = 0;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/audio/speech")) {
        tts++;
        if (tts === 1) {
          await first;
          return speech(0.6);
        }
        return speech(1.6);
      }
      // 對齊：照送來的聲音長度回傳逐字時間（看得出是哪一批）
      const seconds = ((await ((init.body as FormData).get("file") as Blob).arrayBuffer()).byteLength - 44) / 2 / 24000;
      return new Response(JSON.stringify({ words: [..."同一句"].map((word, i) => ({ word, start: (seconds * i) / 3, end: (seconds * (i + 1)) / 3 })) }));
    });
    const access = () => narrationAccess({ store, dir, settings: () => s, figures: () => ({}) });
    const a = access().prepare(narr(["同一句"]), {});
    await vi.waitFor(() => expect(tts).toBe(1)); // 甲在等朗讀服務
    const b = access().prepare(narr(["同一句"]), {});
    await new Promise((r) => setTimeout(r, 20));
    openFirst();
    const [ra, rb] = await Promise.all([a, b]);
    expect(tts).toBe(1);
    expect(rb.meta.lines[0].key).toBe(ra.meta.lines[0].key);
    expect(rb.lines[0].status).toBe("reused");
    const saved = (await loadLine(fileVoiceStore(store, dir), ra.meta.lines[0].key!))!;
    const seconds = saved.pcm.data.length / saved.pcm.rate;
    expect(saved.words.chars.at(-1)!.end).toBeCloseTo(seconds, 2);
    ra.release?.();
    rb.release?.();
  });
});

/** 只有第一次刪除會卡住的 MemoryStore */
class SlowFirstRemoveStore extends MemoryStore {
  gate: Promise<void> | null = null;
  removing = false;
  async remove(path: string) {
    const g = this.gate;
    if (g) {
      this.gate = null;
      this.removing = true;
      await g;
    }
    return super.remove(path);
  }
}

describe("[P2] 兩次清檔刪同一段快取", () => {
  it("較快的那次刪完不會讓別的圖提早重產：等兩次都刪完才重產，存好的圖用得到的檔案都在", async () => {
    const store = new SlowFirstRemoveStore();
    const dir = "a/c";
    const s = base();
    setCurrentVoice(s);
    const cached = await cache(store, dir, "丙的一句");
    vi.stubGlobal("fetch", async () => speech());
    const figures: Record<string, string> = {};
    const access = () => narrationAccess({ store, dir, settings: () => s, figures: () => figures });
    let openRemove: () => void = () => {};
    store.gate = new Promise<void>((r) => (openRemove = r));
    const a = access().prepare(narr(["甲的一句"]), {});
    await vi.waitFor(() => expect(store.removing).toBe(true)); // 甲在刪快取（卡住）
    (await access().prepare(narr(["乙的一句"]), {})).release?.(); // 乙也刪同一段、先刪完
    const c = access().prepare(narr(["丙的一句"]), {});
    await new Promise((r) => setTimeout(r, 20));
    openRemove();
    const rc = await c;
    figures["figures/c.svg"] = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", narration: rc.meta, createdBy: "agent", createdAt: "x" });
    rc.release?.();
    (await a).release?.();
    expect(rc.meta.lines[0].key).toBe(cached);
    expect(await store.exists(`${dir}/voice/${wavName(cached)}`)).toBe(true);
    expect(await store.exists(`${dir}/voice/${wordsName(cached)}`)).toBe(true);
  });
});

describe("[P3] 逐字時間 JSON 解得開、內容卻壞掉", () => {
  it("逐字裡有 null、少了時間、時間不是數字、timing 不認得、聲音是空的：算成還沒配音，補配音時重產", async () => {
    const store = new MemoryStore();
    const dir = "a/d";
    const s = base();
    setCurrentVoice(s);
    const texts = ["好", "一", "二", "三", "四", "五"];
    const keys = await Promise.all(texts.map((t) => cache(store, dir, t)));
    const bad = [{ chars: [null] }, { chars: [{ index: 0, start: 0 }] }, { chars: [{ index: 0, start: "0", end: 1 }] }, { chars: [], timing: "magic" }];
    const wavOf = async (k: string) => hash53(await store.readBytes(`${dir}/voice/${wavName(k)}`));
    for (const [i, b] of bad.entries()) await store.writeBytes(`${dir}/voice/${wordsName(keys[i + 1])}`, new TextEncoder().encode(JSON.stringify({ v: 1, text: texts[i + 1], timing: "volume", wav: await wavOf(keys[i + 1]), ...b })));
    await store.writeBytes(`${dir}/voice/${wavName(keys[5])}`, pcmToWavFile({ rate: 24000, data: new Float32Array(0) }));
    const spec = { animation: { duration: 9 }, elements: [], narration: texts.map((text, i) => ({ at: i * 1.5, text })) };
    let figure = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", spec: spec as never, narration: { engine: "api", lines: keys.map((key) => ({ key, voice: "vivian", slot: 0 })) }, createdBy: "agent", createdAt: "x" });
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      asked.push(JSON.parse(String(init.body)).input);
      return speech(0.5);
    });
    const wb = whiteboardNarration({ store, dir, settings: () => s, figures: () => ({ "figures/f.svg": figure }), saveFigure: (_p, svg) => void (figure = svg), locked: () => false });
    expect(await wb.missing!(keys)).toEqual(keys.slice(1));
    expect(await wb.redub!("figures/f.svg")).toBeNull();
    expect(asked.sort()).toEqual(["一", "三", "二", "四", "五"].sort());
    expect(await wb.missing!(keys)).toEqual([]);
  });
});
