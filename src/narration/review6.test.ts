// @vitest-environment jsdom
/**
 * 另一個 AI 第六次複查（2026-11-25；1 個 P2）的重現與修正（SPEC §11.6）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCurrentVoice } from "../attach/voiceGuard";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { ttsTestKey } from "../lib/ttsTest";
import { MemoryStore } from "../storage/memory";
import { wrapFigure } from "../figure/svgFile";
import { fileVoiceStore, narrationAccess, whiteboardNarration } from "./host";
import { parseNarration } from "./spec";
import { loadLine } from "./synth";
import { pcmToWavFile } from "./audio";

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
const narr = (lines: Array<{ at: number; text: string }>) => parseNarration({ animation: { duration: 8 }, narration: lines }, 8).lines;

/**
 * 替身服務：LONG 第一次 2.4 秒、之後 0.6 秒（地端放不下時重產較短的）；其他句 0.5 秒。
 * 對齊照送來的聲音長度回傳逐字時間：看得出逐字時間是哪一批聲音的
 */
function services(o: { hold?: (text: string) => Promise<void> } = {}) {
  const count = new Map<string, number>();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/audio/speech")) {
      const input = JSON.parse(String(init.body)).input as string;
      const n = (count.get(input) ?? 0) + 1;
      count.set(input, n);
      await o.hold?.(input);
      return speech(input === LONG ? (n === 1 ? 2.4 : 0.6) : 0.5);
    }
    const form = init.body as FormData;
    const seconds = ((await (form.get("file") as Blob).arrayBuffer()).byteLength - 44) / 2 / 24000;
    const chars = [...String(form.get("text"))].filter((c) => /\p{L}/u.test(c));
    return new Response(JSON.stringify({ words: chars.map((word, i) => ({ word, start: (seconds * i) / chars.length, end: (seconds * (i + 1)) / chars.length })) }));
  });
  return count;
}

/** 寫檔前可以卡住或失敗的 MemoryStore */
class HookStore extends MemoryStore {
  onWrite: ((path: string) => Promise<void> | void) | null = null;
  async writeBytes(path: string, data: Uint8Array) {
    await this.onWrite?.(path);
    return super.writeBytes(path, data);
  }
}

/** 存著的聲音與逐字時間是同一批：最後一個字結束在聲音的長度 */
async function consistent(store: MemoryStore, dir: string, key: string) {
  const l = await loadLine(fileVoiceStore(store, dir), key);
  expect(l).not.toBeNull();
  expect(l!.words.chars.at(-1)!.end).toBeCloseTo(l!.pcm.data.length / l!.pcm.rate, 2);
}

describe("[P2] 地端重產較短的旁白", () => {
  it("逐字時間寫不進去：不留下新聲音配舊逐字時間；圖用的那一段讀得出來、是同一批", async () => {
    const store = new HookStore();
    const dir = "a/b";
    const s = settings();
    setCurrentVoice(s);
    const count = services();
    let json = 0;
    store.onWrite = (path) => {
      if (path.endsWith(".json") && ++json === 3) throw new Error("寫不進去"); // 第三次：重產較短的那一版
    };
    const figures: Record<string, string> = {};
    const r = await narrationAccess({ store, dir, settings: () => s, figures: () => figures }).prepare(narr([{ at: 0, text: LONG }, { at: 1, text: "第二句" }]), {});
    expect(count.get(LONG)).toBe(2); // 真的重產了
    figures["figures/a.svg"] = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", narration: r.meta, createdBy: "agent", createdAt: "x" });
    r.release?.();
    const keys = r.meta.lines.map((l) => l.key!);
    const wb = whiteboardNarration({ store, dir, settings: () => s, figures: () => figures, saveFigure: () => {}, locked: () => false });
    expect(await wb.missing!(keys)).toEqual([]);
    for (const k of keys) await consistent(store, dir, k);
  });

  it("別的圖照用的那一段：重產時正在寫，播放讀到的照樣是同一批；兩張圖之後都讀得出來", async () => {
    const store = new HookStore();
    const dir = "a/c";
    const s = settings();
    setCurrentVoice(s);
    let openSecond: () => void = () => {};
    const second = new Promise<void>((r) => (openSecond = r));
    const asked: string[] = [];
    services({
      hold: async (text) => {
        asked.push(text);
        if (text === "第二句") await second;
      },
    });
    const figures: Record<string, string> = {};
    const access = () => narrationAccess({ store, dir, settings: () => s, figures: () => figures });
    const a = access().prepare(narr([{ at: 0, text: LONG }, { at: 1, text: "第二句" }]), {});
    await vi.waitFor(() => expect(asked).toContain("第二句")); // 甲存好第一版、在等第二句
    const rb = await access().prepare(narr([{ at: 0, text: LONG }]), {}); // 乙照用甲的第一版
    expect(rb.lines[0].status).toBe("reused");
    const shared = rb.meta.lines[0].key!;
    figures["figures/b.svg"] = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", narration: rb.meta, createdBy: "agent", createdAt: "x" });
    rb.release?.();
    // 甲重產較短的那一版時，逐字時間卡住還沒寫
    let json = 0;
    let waiting = false;
    let openJson: () => void = () => {};
    const jsonGate = new Promise<void>((r) => (openJson = r));
    store.onWrite = async (path) => {
      if (path.endsWith(".json") && ++json === 2) {
        waiting = true;
        await jsonGate;
      }
    };
    openSecond();
    await vi.waitFor(() => expect(waiting).toBe(true));
    const wb = whiteboardNarration({ store, dir, settings: () => s, figures: () => figures, saveFigure: () => {}, locked: () => false });
    const playing = (await wb.load(shared))!; // 乙的圖這時播放
    expect(playing.words.chars.at(-1)!.end).toBeCloseTo(playing.pcm.data.length / playing.pcm.rate, 2);
    openJson();
    const ra = await a;
    figures["figures/a.svg"] = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", narration: ra.meta, createdBy: "agent", createdAt: "x" });
    ra.release?.();
    for (const k of [shared, ...ra.meta.lines.map((l) => l.key!)]) await consistent(store, dir, k);
    // 甲改用較短的那一版（新的一段），乙照舊
    expect(ra.meta.lines[0].key).not.toBe(shared);
    const short = (await loadLine(fileVoiceStore(store, dir), ra.meta.lines[0].key!))!;
    expect(short.pcm.data.length / short.pcm.rate).toBeCloseTo(0.6, 2);
    const long = (await loadLine(fileVoiceStore(store, dir), shared))!;
    expect(long.pcm.data.length / long.pcm.rate).toBeCloseTo(2.4, 2);
  });
});

describe("[P2] 聲音檔與逐字時間對不上", () => {
  it("聲音檔換了、逐字時間還是舊的（寫逐字時間失敗）：算成還沒配音，補配音時重產", async () => {
    const store = new MemoryStore();
    const dir = "a/d";
    const s = settings();
    setCurrentVoice(s);
    const count = services();
    // 先配好一句，再把聲音檔換成另一個解得開的聲音（逐字時間沒跟著換）
    const r = await narrationAccess({ store, dir, settings: () => s, figures: () => ({}) }).prepare(narr([{ at: 0, text: "第二句" }]), {});
    r.release?.();
    const key = r.meta.lines[0].key!;
    await store.writeBytes(`${dir}/voice/${key}.wav`, pcmToWavFile({ rate: 24000, data: new Float32Array(24000).fill(0.2) }));
    const spec = { animation: { duration: 8 }, elements: [], narration: [{ at: 0, text: "第二句" }] };
    let figure = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", spec: spec as never, narration: r.meta, createdBy: "agent", createdAt: "x" });
    const wb = whiteboardNarration({ store, dir, settings: () => s, figures: () => ({ "figures/f.svg": figure }), saveFigure: (_p, svg) => void (figure = svg), locked: () => false });
    expect(await wb.missing!([key])).toEqual([key]);
    expect(await wb.redub!("figures/f.svg")).toBeNull();
    expect(count.get("第二句")).toBe(2);
    expect(await wb.missing!([key])).toEqual([]);
    await consistent(store, dir, key);
  });
});
