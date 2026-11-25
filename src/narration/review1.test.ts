// @vitest-environment jsdom
/**
 * 另一個 AI 第一次複查（2026-11-25；1 個 P1、3 個 P2、2 個 P3）的重現與修正（SPEC §11.6、§12.10）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setCurrentVoice } from "../attach/voiceGuard";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { ttsTestKey } from "../lib/ttsTest";
import { MemoryStore } from "../storage/memory";
import { wrapFigure, readFigureMeta } from "../figure/svgFile";
import { executeTool, type TurnState, type WhiteboardHost } from "../agent/tools";
import { GUIDES } from "../agent/guides";
import { messagesContain } from "../agent/loop";
import { narrationServices, whiteboardNarration } from "./host";
import { lineKey, prepareNarration, saveLine, type VoiceStore } from "./synth";
import { fileVoiceStore } from "./host";
import { parseNarration } from "./spec";
import { mixTrack } from "./render";
import { playNarration } from "./player";
import { pcmToWavFile } from "./audio";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCurrentVoice(undefined);
  document.body.innerHTML = "";
});

const base = (over: Partial<Settings> = {}): Settings => {
  const s = { ...DEFAULT_SETTINGS, ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsModel: "tts", ttsVoice: "vivian", ...over } as Settings;
  return { ...s, ttsTest: JSON.stringify({ key: ttsTestKey(s), at: 1, voices: [], timing: "asr" }) };
};
const lines = (texts: string[]) => parseNarration({ animation: { duration: 8 }, narration: texts.map((text, i) => ({ at: i * 3, text })) }, 8).lines;
const memVoice = (): VoiceStore & { files: Map<string, Uint8Array> } => {
  const files = new Map<string, Uint8Array>();
  return { files, read: async (n) => files.get(n) ?? null, write: async (n, d) => void files.set(n, d), list: async () => [...files.keys()], remove: async (n) => void files.delete(n) };
};
/** 1 秒、有聲音的 PCM */
const speech = () => {
  const pcm = new Uint8Array(24000 * 2);
  const v = new DataView(pcm.buffer);
  for (let i = 2400; i < 21600; i++) v.setInt16(i * 2, i % 2 ? 6000 : -6000, true);
  return new Response(pcm, { headers: { "content-type": "audio/pcm", "x-sample-rate": "24000" } });
};

describe("[P1] 旁白合成到一半撤回對齊、語音辨識的同意", () => {
  it.each(["送出時", "等回應時"])("%s撤回：送到一半的對齊請求立刻中止；之後的句子不再送往對齊服務與語音辨識服務", async (when) => {
    const s = base({ alignUrl: "https://align.example.com/v1", alignConsentUrl: "https://align.example.com/v1", asrUrl: "https://asr.example.com/v1", asrConsentUrl: "https://asr.example.com/v1" });
    setCurrentVoice(s);
    const calls: string[] = [];
    let alignAborted = false;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      calls.push(url.replace(/^https?:\/\/([^/]+).*\/(\w+)$/, "$1 $2"));
      if (url.endsWith("/audio/speech")) return Promise.resolve(speech());
      if (url.endsWith("/audio/alignments")) {
        // 第一次對齊時撤回同意（對齊與語音辨識都撤回）
        const revoke = () => setCurrentVoice({ ...s, alignConsentUrl: undefined, asrConsentUrl: undefined });
        if (calls.filter((c) => c.endsWith("alignments")).length === 1) {
          if (when === "送出時") revoke();
          else setTimeout(revoke, 20);
        }
        return new Promise((resolve, reject) => {
          // 和真的 fetch 一樣：已經中止的 signal 馬上失敗
          if (init.signal?.aborted) {
            alignAborted = true;
            return reject(new DOMException("aborted", "AbortError"));
          }
          const t = setTimeout(() => resolve(new Response(JSON.stringify({ words: [{ word: "一", start: 0.1, end: 0.3 }] }))), 80);
          init.signal?.addEventListener("abort", () => {
            alignAborted = true;
            clearTimeout(t);
            reject(new DOMException("aborted", "AbortError"));
          });
        });
      }
      return Promise.resolve(new Response(JSON.stringify({ text: "一二", words: [] })));
    });
    const r = await prepareNarration({ ...narrationServices(s), lines: lines(["一二", "三四"]), voices: [{ voice: "vivian", slot: 0 }, { voice: "vivian", slot: 0 }], store: memVoice() });
    expect(alignAborted).toBe(true);
    expect(calls.filter((c) => c.includes("align.example.com"))).toHaveLength(1);
    expect(calls.filter((c) => c.includes("asr.example.com"))).toHaveLength(0);
    expect(r.lines.map((l) => l.status)).toEqual(["saved", "saved"]); // 朗讀本身照常（地端、沒撤回）
    expect(r.notes.join()).toMatch(/對齊服務的設定已經變更（或撤回了同意）/);
  });
});

describe("[P2] 🔄 配音只補還沒配音的句子", () => {
  async function setup() {
    const store = new MemoryStore();
    const dir = "a/b";
    const s = base();
    // 第一句已經配好（舊的聲音），第二句還沒配音
    const key = lineKey("第一句", { baseUrl: "http://127.0.0.1:7500/v1", model: "tts", voice: "old" });
    const wav = pcmToWavFile({ rate: 24000, data: new Float32Array(24000).fill(0.1) });
    await saveLine(fileVoiceStore(store, dir), key, wav, { v: 1, text: "第一句", chars: [], timing: "volume" });
    const spec = { animation: { duration: 8 }, elements: [], narration: [{ at: 0, text: "第一句" }, { at: 3, text: "第二句" }] };
    let figure = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", spec: spec as never, narration: { engine: "api", lines: [{ key, voice: "old", slot: 0 }, { key: null, voice: "old", slot: 0 }] }, createdBy: "agent", createdAt: "x" });
    const tts: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/audio/speech")) {
        tts.push(JSON.parse(String(init.body)).input);
        return speech();
      }
      return new Response("{}", { status: 404 });
    });
    const wb = (settings: Settings) =>
      whiteboardNarration({ store, dir, settings: () => settings, figures: () => ({ "figures/f.svg": figure }), saveFigure: (_p, svg) => void (figure = svg), locked: () => false });
    return { key, s, wb, tts, figure: () => figure };
  }

  it("換了聲音（也改了語氣）後按：已經配好的那句不重產、不換掉、記的聲音不變，只補第二句", async () => {
    const t = await setup();
    const msg = await t.wb({ ...t.s, ttsInstructions: "溫和一點" }).redub!("figures/f.svg");
    expect(msg).toBeNull();
    expect(t.tts).toEqual(["第二句"]);
    const lines = readFigureMeta(t.figure())!.narration!.lines;
    expect(lines[0]).toMatchObject({ key: t.key, voice: "old" });
    expect(lines[1].key).toMatch(/^n/);
    expect(lines[1].key).not.toBe(t.key);
  });

  it("切到系統語音再按：不能配音，說明原因；原本的配音不動、不顯示「配好了」", async () => {
    const t = await setup();
    const before = t.figure();
    const msg = await t.wb({ ...t.s, ttsService: "system" }).redub!("figures/f.svg");
    expect(msg).toMatch(/系統語音/);
    expect(t.figure()).toBe(before);
    expect(t.tts).toEqual([]);
  });
});

describe("[P2] 系統語音還在唸、動畫已經到結尾（一秒的循環動畫）", () => {
  let frames: Array<() => void> = [];
  let now = 0;
  beforeEach(() => {
    frames = [];
    now = 0;
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => frames.push(f));
    vi.stubGlobal("cancelAnimationFrame", () => (frames = []));
    vi.spyOn(performance, "now").mockImplementation(() => now);
    class U {
      onend: null | (() => void) = null;
      onerror = null;
      onboundary = null;
      rate = 1;
      pitch = 1;
      voice = null;
      lang = "";
      constructor(public text: string) {}
    }
    vi.stubGlobal("SpeechSynthesisUtterance", U);
    vi.stubGlobal("AudioContext", undefined);
    const synth = { speak: () => {}, cancel: () => {}, pause: () => {}, resume: () => {}, getVoices: () => [{ name: "中文", lang: "zh-TW" }], addEventListener: () => {} };
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  });

  it("停在最後一格不動，不在最後一格與下一輪開頭之間跳", async () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg") as SVGSVGElement & { t: number; p: boolean };
    svg.t = 0;
    svg.p = false;
    Object.assign(svg, { getCurrentTime: () => svg.t, setCurrentTime: (x: number) => void (svg.t = x), pauseAnimations: () => void (svg.p = true), unpauseAnimations: () => void (svg.p = false) });
    document.body.appendChild(svg);
    const { lines: l } = parseNarration({ animation: { duration: 1 }, narration: [{ at: 0, text: "這一句要唸很久很久" }] }, 1);
    playNarration(svg, { lines: l, duration: 1, meta: { engine: "system", lines: [{ key: null, voice: "", slot: 0 }] }, loadLine: async () => null, settings: () => DEFAULT_SETTINGS }, { caption: () => {}, ended: () => {} });
    const states: string[] = [];
    for (let k = 0; k < 120; k++) {
      now += 20;
      if (!svg.p) svg.t += 0.02;
      const run = frames;
      frames = [];
      for (const f of run) f();
      await Promise.resolve();
      if (k >= 70) states.push(`${svg.p ? "停" : "走"}${svg.t.toFixed(3)}`);
    }
    expect(new Set(states)).toEqual(new Set(["停0.999"]));
  });
});

describe("[P2] 匯出的旁白音軌：取樣率不同的句子", () => {
  it("合成時換成同一個取樣率：16 kHz 的一秒照樣是一秒", () => {
    const a = { line: 0, start: 0, pcm: { rate: 24000, data: new Float32Array(24000).fill(0.2) } };
    const b = { line: 1, start: 1.5, pcm: { rate: 16000, data: new Float32Array(16000).fill(0.3) } };
    const track = mixTrack([a, b]);
    expect(track.data.length / track.rate).toBeCloseTo(2.5, 2);
    const at = (sec: number) => track.data[Math.round(sec * track.rate)];
    expect(at(2.4)).toBeCloseTo(0.3, 3);
    expect(at(1.2)).toBe(0);
  });
});

describe("[P3] 只引用版本標記不算讀過指引", () => {
  it("使用者訊息裡只有標記：照樣擋、附上指引全文；工具真的送過、還在上下文裡才算", async () => {
    const msgs: Array<{ role: string; content: string }> = [{ role: "user", content: `請畫動畫 ${GUIDES.animation.marker}` }];
    const turn: TurnState = { mode: "teach", boardEdits: 0, hasInContext: (t) => messagesContain(msgs as never, t) };
    const host: WhiteboardHost = { getMarkdown: () => "", applyAgentEdit: () => {}, saveFigure: () => {}, getFigure: () => undefined, svgToPng: async () => null, generateImage: async () => ({ dataUrl: "", width: 0, height: 0 }) };
    const spec = { animation: { duration: 2 }, view: { xMin: -1, xMax: 1, yMin: -1, yMax: 1 }, elements: [{ type: "point", at: ["t", 0] }] };
    const r = await executeTool("draw_figure", { spec, caption: "動畫" }, host, turn);
    expect(r.ok).toBe(false);
    expect(r.content).toContain(GUIDES.animation.text.trim().slice(0, 200));
    msgs.push({ role: "tool", content: r.content });
    expect((await executeTool("draw_figure", { spec, caption: "動畫" }, host, turn)).ok).toBe(true);
  });
});

describe("[P3] narration 不是陣列", () => {
  it("單一物件：回錯誤、不畫、不算次數", async () => {
    const turn: TurnState = { mode: "teach", boardEdits: 0 };
    const host: WhiteboardHost = { getMarkdown: () => "", applyAgentEdit: () => {}, saveFigure: vi.fn(), getFigure: () => undefined, svgToPng: async () => null, generateImage: async () => ({ dataUrl: "", width: 0, height: 0 }) };
    const r = await executeTool("draw_figure", { spec: { animation: { duration: 2 }, elements: [{ type: "point", at: ["t", 0] }], narration: { at: 0, text: "好" } }, caption: "動畫" }, host, turn);
    expect(r.ok).toBe(false);
    expect(r.content).toMatch(/narration 要是陣列/);
    expect([turn.drawCalls, turn.animCalls]).toEqual([undefined, undefined]);
    expect(host.saveFigure).not.toHaveBeenCalled();
  });
});
