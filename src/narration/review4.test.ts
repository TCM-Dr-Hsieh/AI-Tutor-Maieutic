// @vitest-environment jsdom
/**
 * 另一個 AI 第四次複查（2026-11-25；1 個 P2、1 個 P3）的重現與修正（SPEC §11.6）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCurrentVoice } from "../attach/voiceGuard";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { ttsTestKey } from "../lib/ttsTest";
import { MemoryStore } from "../storage/memory";
import { readFigureMeta, wrapFigure } from "../figure/svgFile";
import { fileVoiceStore, narrationAccess, whiteboardNarration } from "./host";
import { parseNarration } from "./spec";
import { lineKey, saveLine, wavName, wordsName } from "./synth";
import { pcmToWavFile } from "./audio";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCurrentVoice(undefined);
});

const base = (): Settings => {
  const s = { ...DEFAULT_SETTINGS, ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsModel: "tts", ttsVoice: "vivian" } as Settings;
  return { ...s, ttsTest: JSON.stringify({ key: ttsTestKey(s), at: 1, voices: [], timing: "volume" }) };
};
const speech = () => {
  const pcm = new Uint8Array(24000 * 2);
  const v = new DataView(pcm.buffer);
  for (let i = 2400; i < 21600; i++) v.setInt16(i * 2, i % 2 ? 6000 : -6000, true);
  return new Response(pcm, { headers: { "content-type": "audio/pcm", "x-sample-rate": "24000" } });
};
const narr = (texts: string[]) => parseNarration({ animation: { duration: 8 }, narration: texts.map((text, i) => ({ at: i * 3, text })) }, 8).lines;
const keyOf = (text: string) => lineKey(text, { baseUrl: "http://127.0.0.1:7500/v1", model: "tts", voice: "vivian" });

/** 先存好一句（沒有任何圖用到的快取） */
async function cache(store: MemoryStore, dir: string, text: string) {
  const k = keyOf(text);
  await saveLine(fileVoiceStore(store, dir), k, pcmToWavFile({ rate: 24000, data: new Float32Array(2400).fill(0.1) }), { v: 1, text, chars: [], timing: "volume" });
  return k;
}

/** 刪除可以卡住的 MemoryStore */
class SlowRemoveStore extends MemoryStore {
  gate: Promise<void> | null = null;
  removing = false;
  async remove(path: string) {
    if (this.gate) {
      this.removing = true;
      await this.gate;
    }
    return super.remove(path);
  }
}

describe("[P2] 同時補配音：另一張圖正在用的快取聲音", () => {
  it("甲沿用快取的第一句、正在等第二句時，乙做完清檔：不刪甲正在用的快取", async () => {
    const store = new MemoryStore();
    const dir = "a/b";
    const s = base();
    setCurrentVoice(s);
    const cached = await cache(store, dir, "甲的第一句");
    let openSecond: () => void = () => {};
    const second = new Promise<void>((r) => (openSecond = r));
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const input = JSON.parse(String(init.body)).input;
      asked.push(input);
      if (input === "甲的第二句") await second;
      return speech();
    });
    const figures: Record<string, string> = {};
    const access = () => narrationAccess({ store, dir, settings: () => s, figures: () => figures });
    const a = access().prepare(narr(["甲的第一句", "甲的第二句"]), {});
    await vi.waitFor(() => expect(asked).toContain("甲的第二句")); // 甲已經沿用第一句、正在等第二句
    (await access().prepare(narr(["乙的一句"]), {})).release?.();
    openSecond();
    const ra = await a;
    expect(ra.meta.lines[0].key).toBe(cached);
    expect(await store.exists(`${dir}/voice/${wavName(cached)}`)).toBe(true);
    expect(await store.exists(`${dir}/voice/${wordsName(cached)}`)).toBe(true);
    ra.release?.();
  });

  it("乙已經開始刪、還沒刪完時，甲要沿用同一段：甲等刪完、重產，存好的圖用得到的檔案都在", async () => {
    const store = new SlowRemoveStore();
    const dir = "a/c";
    const s = base();
    setCurrentVoice(s);
    const cached = await cache(store, dir, "甲的一句");
    vi.stubGlobal("fetch", async () => speech());
    const figures: Record<string, string> = {};
    const access = () => narrationAccess({ store, dir, settings: () => s, figures: () => figures });
    let openRemove: () => void = () => {};
    store.gate = new Promise<void>((r) => (openRemove = r));
    const b = access().prepare(narr(["乙的一句"]), {});
    await vi.waitFor(() => expect(store.removing).toBe(true)); // 乙正在刪快取
    const a = access().prepare(narr(["甲的一句"]), {});
    await new Promise((r) => setTimeout(r, 20));
    store.gate = null;
    openRemove();
    (await b).release?.();
    const ra = await a;
    figures["figures/a.svg"] = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", narration: ra.meta, createdBy: "agent", createdAt: "x" });
    ra.release?.();
    expect(ra.meta.lines[0].key).toBe(cached);
    expect(await store.exists(`${dir}/voice/${wavName(cached)}`)).toBe(true);
    expect(await store.exists(`${dir}/voice/${wordsName(cached)}`)).toBe(true);
  });
});

describe("[P3] 聲音檔在、但壞掉了", () => {
  it("逐字時間 JSON 壞掉（或 WAV 壞掉）：算成還沒配音，補配音時重產", async () => {
    const store = new MemoryStore();
    const dir = "a/d";
    const s = base();
    setCurrentVoice(s);
    const good = await cache(store, dir, "一");
    const badJson = await cache(store, dir, "二");
    await store.writeBytes(`${dir}/voice/${wordsName(badJson)}`, new TextEncoder().encode("{壞掉"));
    const badWav = await cache(store, dir, "三");
    await store.writeBytes(`${dir}/voice/${wavName(badWav)}`, new Uint8Array([1, 2, 3]));
    const spec = { animation: { duration: 9 }, elements: [], narration: [{ at: 0, text: "一" }, { at: 3, text: "二" }, { at: 6, text: "三" }] };
    let figure = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", spec: spec as never, narration: { engine: "api", lines: [good, badJson, badWav].map((key) => ({ key, voice: "vivian", slot: 0 })) }, createdBy: "agent", createdAt: "x" });
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      asked.push(JSON.parse(String(init.body)).input);
      return speech();
    });
    const wb = whiteboardNarration({ store, dir, settings: () => s, figures: () => ({ "figures/f.svg": figure }), saveFigure: (_p, svg) => void (figure = svg), locked: () => false });
    expect(await wb.missing!([good, badJson, badWav])).toEqual([badJson, badWav]);
    expect(await wb.redub!("figures/f.svg")).toBeNull();
    expect(asked.sort()).toEqual(["三", "二"]);
    expect(await wb.missing!([good, badJson, badWav])).toEqual([]);
  });

  it("換成只有新聲音的服務：壞掉的那句用新的聲音重產（不送舊的聲音名稱）；好的那句照用", async () => {
    const store = new MemoryStore();
    const dir = "a/e";
    const s = { ...base(), ttsVoice: "new" } as Settings;
    const ready = { ...s, ttsTest: JSON.stringify({ key: ttsTestKey(s), at: 1, voices: [], timing: "volume" }) };
    setCurrentVoice(ready);
    const good = await cache(store, dir, "一");
    const bad = await cache(store, dir, "二");
    await store.writeBytes(`${dir}/voice/${wordsName(bad)}`, new TextEncoder().encode("{壞掉"));
    const spec = { animation: { duration: 8 }, elements: [], narration: [{ at: 0, text: "一" }, { at: 3, text: "二" }] };
    let figure = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", spec: spec as never, narration: { engine: "api", lines: [good, bad].map((key) => ({ key, voice: "vivian", slot: 0 })) }, createdBy: "agent", createdAt: "x" });
    const voices: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      voices.push(body.voice);
      if (body.voice !== "new") return new Response(JSON.stringify({ error: { message: "unknown voice" } }), { status: 400 });
      return speech();
    });
    const wb = whiteboardNarration({ store, dir, settings: () => ready, figures: () => ({ "figures/f.svg": figure }), saveFigure: (_p, svg) => void (figure = svg), locked: () => false });
    expect(await wb.redub!("figures/f.svg")).toBeNull();
    expect(voices).toEqual(["new"]);
    const lines = readFigureMeta(figure)!.narration!.lines;
    expect(lines[0]).toMatchObject({ key: good, voice: "vivian" });
    expect(lines[1].voice).toBe("new");
    expect(await wb.missing!(lines.map((l) => l.key!))).toEqual([]);
  });
});
