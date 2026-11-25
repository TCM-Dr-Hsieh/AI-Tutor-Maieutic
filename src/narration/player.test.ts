// @vitest-environment jsdom
/**
 * 旁白的播放（SPEC §11.6）：排好的（每句都有聲音）照時間表、在同步點讓動畫等、字幕、播完停在最後一格；
 * 現唸的（系統語音）每句到時間才唸、前一句沒唸完或還沒說到關鍵詞時動畫等；停止、暫停；圖被拿掉時自己停
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playNarration, type PlayerDeps } from "./player";
import { parseNarration } from "./spec";
import { DEFAULT_SETTINGS } from "../lib/settings";
import type { Pcm } from "./audio";
import type { WordsFile } from "./synth";

let now = 0;
let frames: Array<() => void> = [];
let sources: Array<{ at: number; duration: number }> = [];
let ctxTime = 0;

class FakeAudioContext {
  state = "running";
  destination = {};
  get currentTime() {
    return ctxTime;
  }
  resume() {
    this.state = "running";
    return Promise.resolve();
  }
  suspend() {
    this.state = "suspended";
    return Promise.resolve();
  }
  close() {
    this.state = "closed";
    return Promise.resolve();
  }
  createBuffer(_c: number, n: number, rate: number) {
    const data = new Float32Array(n);
    return { duration: n / rate, getChannelData: () => data };
  }
  createBufferSource() {
    return {
      buffer: null as { duration: number } | null,
      onended: null as null | (() => void),
      connect() {},
      start(at?: number) {
        sources.push({ at: at ?? ctxTime, duration: this.buffer!.duration });
      },
      stop() {},
    };
  }
}

/** 假的 SVG 時鐘：時間由測試推進 */
function fakeSvg() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg") as SVGSVGElement & { t: number; p: boolean };
  svg.t = 0;
  svg.p = false;
  Object.assign(svg, {
    getCurrentTime: () => svg.t,
    setCurrentTime: (t: number) => void (svg.t = t),
    pauseAnimations: () => void (svg.p = true),
    unpauseAnimations: () => void (svg.p = false),
  });
  document.body.appendChild(svg);
  return svg;
}

/** 時間往前走 dt 秒（每 20 毫秒跑一次畫面） */
async function advance(svg: { t: number; p: boolean }, seconds: number) {
  for (let k = 0; k < Math.round(seconds / 0.02); k++) {
    now += 20;
    ctxTime += 0.02;
    if (!svg.p) svg.t += 0.02;
    const run = frames;
    frames = [];
    for (const f of run) f();
    await Promise.resolve();
  }
}

beforeEach(() => {
  now = 0;
  ctxTime = 0;
  frames = [];
  sources = [];
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => {
    frames.push(f);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    frames = [];
  });
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

/** 一句的聲音：長度 seconds，每個字平均分 */
function voice(text: string, seconds: number): { pcm: Pcm; words: WordsFile } {
  const rate = 1000;
  const data = Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => (i % 2 ? 0.3 : -0.3));
  const n = [...text].length;
  return { pcm: { rate, data }, words: { v: 1, text, chars: [...text].map((_, i) => ({ index: i, start: (i * seconds) / n, end: ((i + 1) * seconds) / n })), timing: "align", wav: "" } };
}

function deps(narration: unknown[], duration: number, audio: Record<string, { pcm: Pcm; words: WordsFile }> | null, extra: Partial<PlayerDeps> = {}): PlayerDeps {
  const { lines } = parseNarration({ animation: { duration }, narration }, duration);
  const order = [...new Set(lines.map((l) => l.speaker))];
  return {
    lines,
    duration,
    meta: audio ? { engine: "api", lines: lines.map((_, i) => ({ key: `k${i}`, voice: "v", slot: 0 })) } : { engine: "system", lines: lines.map((l) => ({ key: null, voice: "", slot: order.indexOf(l.speaker) })) },
    loadLine: async (k) => audio?.[k] ?? null,
    settings: () => DEFAULT_SETTINGS,
    ...extra,
  };
}

describe("排好的（每句都有存好的聲音）", () => {
  it("照時間表排聲音；前一句太長時動畫在下一句的 at 停下來等；字幕跟著換；播完停在最後一格", async () => {
    const svg = fakeSvg();
    const captions: string[] = [];
    let ended: string | undefined | null = null;
    // 第一句 2 秒的話（整理後約 2 秒，1.3 倍要 1.5 秒），第二句在 1 秒：等約 0.65 秒
    playNarration(svg, deps([{ at: 0, text: "一二三四五六七八九十" }, { at: 1, text: "好" }], 3, { k0: voice("一二三四五六七八九十", 2), k1: voice("好", 0.3) }), {
      caption: (t) => {
        if (captions[captions.length - 1] !== t) captions.push(t);
      },
      ended: (m) => {
        ended = m;
      },
    });
    await advance(svg, 0.1);
    expect(sources.length).toBeGreaterThanOrEqual(2);
    // 等的時候動畫停在 1 秒
    await advance(svg, 1.4);
    expect(svg.p).toBe(true);
    expect(svg.t).toBeCloseTo(1, 1);
    await advance(svg, 1);
    expect(svg.p).toBe(false);
    await advance(svg, 2.5);
    expect(ended).toBeUndefined();
    expect(svg.p).toBe(true);
    expect(svg.t).toBeCloseTo(3 - 0.001, 3); // 最後一格
    expect(captions.filter(Boolean)).toEqual(["一二三四五六七八九十", "好"]);
    expect(captions.at(-1)).toBe("");
  });

  it("按停止：動畫回到平常的播放、字幕清掉、說明是空的", async () => {
    const svg = fakeSvg();
    let ended: string | undefined | null = null;
    const run = playNarration(svg, deps([{ at: 0, text: "好" }], 3, { k0: voice("好", 0.5) }), { caption: () => {}, ended: (m) => (ended = m) });
    await advance(svg, 0.3);
    run.stop();
    expect(ended).toBeUndefined();
    expect(svg.p).toBe(false);
    expect(frames).toEqual([]);
  });

  it("圖被拿掉（重畫、離開閱讀模式）：自己停", async () => {
    const svg = fakeSvg();
    let ended = false;
    playNarration(svg, deps([{ at: 0, text: "好" }], 3, { k0: voice("好", 0.5) }), { caption: () => {}, ended: () => (ended = true) });
    await advance(svg, 0.3);
    svg.remove();
    await advance(svg, 0.1);
    expect(ended).toBe(true);
  });
});

describe("現唸的（系統語音）", () => {
  let spoken: Array<SpeechSynthesisUtterance & { fire(kind: "end" | "boundary", charIndex?: number): void }>;
  beforeEach(() => {
    spoken = [];
    class Utterance {
      text: string;
      voice: unknown = null;
      lang = "";
      rate = 1;
      pitch = 1;
      onend: null | (() => void) = null;
      onerror: null | (() => void) = null;
      onboundary: null | ((e: { charIndex: number }) => void) = null;
      constructor(text: string) {
        this.text = text;
      }
      fire(kind: "end" | "boundary", charIndex = 0) {
        if (kind === "end") this.onend?.();
        else this.onboundary?.({ charIndex });
      }
    }
    vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
    vi.stubGlobal("speechSynthesis", { speak: (u: never) => spoken.push(u), cancel: () => {}, pause: () => {}, resume: () => {}, getVoices: () => [{ name: "中文", lang: "zh-TW" }], addEventListener: () => {} });
    Object.defineProperty(window, "speechSynthesis", { value: (globalThis as unknown as { speechSynthesis: unknown }).speechSynthesis, configurable: true });
  });

  it("朗讀 API 還沒配音的對話（免費模式、還沒測試）：都用同一個系統語音唸，各角色的音高不同（2026-11-25 審查）", async () => {
    const svg = fakeSvg();
    const meta = { engine: "api" as const, lines: [{ key: null, voice: "vivian", slot: 0 }, { key: null, voice: "uncle_fu", slot: 1 }] };
    playNarration(svg, deps([{ at: 0, text: "第一句" }, { at: 1, text: "第二句", speaker: "學生" }], 3, null, { meta }), { caption: () => {}, ended: () => {} });
    await advance(svg, 0.2);
    spoken[0].fire("end");
    await advance(svg, 1);
    expect(spoken.map((u) => u.text)).toEqual(["第一句", "第二句"]);
    expect([spoken[0].pitch, spoken[1].pitch]).toEqual([1, 1.3]);
  });

  it("配過音、但聲音檔不見了的對話：照實際唸的系統語音判斷，各角色的音高不同", async () => {
    const svg = fakeSvg();
    const meta = { engine: "api" as const, lines: [{ key: "k0", voice: "vivian", slot: 0 }, { key: "k1", voice: "uncle_fu", slot: 1 }] };
    playNarration(svg, deps([{ at: 0, text: "第一句" }, { at: 1, text: "第二句", speaker: "學生" }], 3, null, { meta }), { caption: () => {}, ended: () => {} });
    await advance(svg, 0.2);
    spoken[0].fire("end");
    await advance(svg, 1);
    expect(spoken.map((u) => u.text)).toEqual(["第一句", "第二句"]);
    expect([spoken[0].pitch, spoken[1].pitch]).toEqual([1, 1.3]);
  });

  it("每句到時間才唸；前一句還沒唸完時動畫在下一句的 at 等；兩個角色同一個聲音時音高不同", async () => {
    const svg = fakeSvg();
    let ended = false;
    playNarration(svg, deps([{ at: 0, text: "第一句" }, { at: 1, text: "第二句", speaker: "學生" }], 3, null), { caption: () => {}, ended: () => (ended = true) });
    await advance(svg, 0.2);
    expect(spoken.map((u) => u.text)).toEqual(["第一句"]);
    await advance(svg, 1);
    expect(svg.p).toBe(true);
    expect(svg.t).toBeCloseTo(1, 5);
    spoken[0].fire("end");
    await advance(svg, 0.3);
    expect(spoken.map((u) => u.text)).toEqual(["第一句", "第二句"]);
    expect(svg.p).toBe(false);
    expect([spoken[0].pitch, spoken[1].pitch]).toEqual([1, 1.3]);
    spoken[1].fire("end");
    await advance(svg, 2.5);
    expect(ended).toBe(true);
    expect(svg.p).toBe(true);
  });

  it("還沒說到關鍵詞：動畫停在關鍵詞的時間，引擎回報唸到那個字才繼續", async () => {
    const svg = fakeSvg();
    playNarration(svg, deps([{ at: 0, text: "到了{最高點@1}了" }], 3, null), { caption: () => {}, ended: () => {} });
    // 照估的（每秒 4.5 字）往前推，讓「最高點」在 1 秒說出：約 0.47 秒開始唸
    await advance(svg, 0.4);
    expect(spoken).toHaveLength(0);
    await advance(svg, 0.2);
    expect(spoken).toHaveLength(1);
    spoken[0].fire("boundary", 0);
    await advance(svg, 0.6);
    expect(svg.p).toBe(true);
    expect(svg.t).toBeCloseTo(1, 5);
    spoken[0].fire("boundary", 2);
    await advance(svg, 0.1);
    expect(svg.p).toBe(false);
  });
});

describe("暫停中被停掉（2026-11-25 SPEC 審查：開始休息、別的聲音開始播）", () => {
  it("排好的：動畫照樣停著，結束時告訴控制列停著（按鈕是「▶ 播放」）", async () => {
    const svg = fakeSvg();
    let held: boolean | undefined;
    const run = playNarration(svg, deps([{ at: 0, text: "一二三四" }], 3, { k0: voice("一二三四", 1) }), { caption: () => {}, ended: (_m, h) => void (held = h) });
    await advance(svg, 0.5);
    run.pause();
    expect(svg.p).toBe(true);
    run.stop();
    expect(svg.p).toBe(true);
    expect(held).toBe(true);
  });

  it("沒有暫停時停掉：照舊回到平常的播放", async () => {
    const svg = fakeSvg();
    let held: boolean | undefined;
    const run = playNarration(svg, deps([{ at: 0, text: "一二三四" }], 3, { k0: voice("一二三四", 1) }), { caption: () => {}, ended: (_m, h) => void (held = h) });
    await advance(svg, 0.5);
    run.stop();
    expect(svg.p).toBe(false);
    expect(held).toBe(false);
  });

  it("系統語音：暫停中停掉時先 cancel 再 resume（Chromium 只 cancel 會一直停在暫停，之後的系統語音唸不出來）", async () => {
    const calls: string[] = [];
    class Utterance {
      text: string;
      onend: null | (() => void) = null;
      onerror: null | (() => void) = null;
      onboundary: null | (() => void) = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
    vi.stubGlobal("speechSynthesis", { speak: () => {}, cancel: () => calls.push("cancel"), pause: () => calls.push("pause"), resume: () => calls.push("resume"), getVoices: () => [{ name: "中文", lang: "zh-TW" }], addEventListener: () => {} });
    const before = Object.getOwnPropertyDescriptor(window, "speechSynthesis");
    Object.defineProperty(window, "speechSynthesis", { value: (globalThis as unknown as { speechSynthesis: unknown }).speechSynthesis, configurable: true });
    try {
      const svg = fakeSvg();
      const run = playNarration(svg, deps([{ at: 0, text: "一二三四" }], 3, null), { caption: () => {}, ended: () => {} });
      await advance(svg, 0.2);
      run.pause();
      calls.length = 0;
      run.stop();
      expect(calls).toEqual(["cancel", "resume"]);
    } finally {
      if (before) Object.defineProperty(window, "speechSynthesis", before);
      else delete (window as unknown as { speechSynthesis?: unknown }).speechSynthesis;
    }
  });
});
