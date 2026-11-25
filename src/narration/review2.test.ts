// @vitest-environment jsdom
/**
 * 另一個 AI 第二次複查（2026-11-25；2 個 P2、1 個 P3）的重現與修正（SPEC §11.6）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setCurrentVoice } from "../attach/voiceGuard";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { ttsTestKey } from "../lib/ttsTest";
import { MemoryStore } from "../storage/memory";
import { wrapFigure } from "../figure/svgFile";
import { animationControls } from "../figure/animPlayer";
import { narrationAccess } from "./host";
import { narrationControl } from "./control";
import { parseNarration } from "./spec";
import { playNarration } from "./player";
import { wavName, wordsName } from "./synth";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCurrentVoice(undefined);
  document.body.innerHTML = "";
});

function fakeSvg() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg") as SVGSVGElement & { t: number; p: boolean };
  svg.t = 0;
  svg.p = false;
  Object.assign(svg, { getCurrentTime: () => svg.t, setCurrentTime: (x: number) => void (svg.t = x), pauseAnimations: () => void (svg.p = true), unpauseAnimations: () => void (svg.p = false) });
  document.body.appendChild(svg);
  return svg;
}

describe("[P2] 排在動畫結尾的句子", () => {
  let frames: Array<() => void> = [];
  let now = 0;
  let spoken: Array<{ text: string; onend: null | (() => void) }> = [];
  beforeEach(() => {
    frames = [];
    now = 0;
    spoken = [];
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
    const synth = { speak: (u: (typeof spoken)[number]) => spoken.push(u), cancel: () => {}, pause: () => {}, resume: () => {}, getVoices: () => [{ name: "中文", lang: "zh-TW" }], addEventListener: () => {} };
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  });
  async function step(svg: { t: number; p: boolean }, n: number) {
    for (let k = 0; k < n; k++) {
      now += 20;
      if (!svg.p) svg.t += 0.02;
      const run = frames;
      frames = [];
      for (const f of run) f();
      await Promise.resolve();
      await Promise.resolve();
    }
  }

  it("一秒的動畫、第二句在第 1 秒：動畫停在最後一格時第一句唸完，第二句照樣唸，唸完才結束", async () => {
    const svg = fakeSvg();
    const { lines } = parseNarration({ animation: { duration: 1 }, narration: [{ at: 0, text: "第一句唸很久" }, { at: 1, text: "第二句" }] }, 1);
    let ended = false;
    playNarration(svg, { lines, duration: 1, meta: { engine: "system", lines: [{ key: null, voice: "", slot: 0 }, { key: null, voice: "", slot: 0 }] }, loadLine: async () => null, settings: () => DEFAULT_SETTINGS }, { caption: () => {}, ended: () => (ended = true) });
    await step(svg, 80); // 動畫到結尾，第一句還在唸
    expect(spoken.map((u) => u.text)).toEqual(["第一句唸很久"]);
    expect([svg.p, svg.t.toFixed(3)]).toEqual([true, "0.999"]);
    spoken[0].onend!();
    await step(svg, 20);
    expect(spoken.map((u) => u.text)).toEqual(["第一句唸很久", "第二句"]);
    expect(ended).toBe(false);
    spoken[1].onend!();
    await step(svg, 30);
    expect(ended).toBe(true);
  });
});

describe("[P2] 兩張圖同時補配音", () => {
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

  it("甲還在等第二句時乙做完：乙清檔不會清掉甲剛存的第一句；甲存好圖之後才可以清", async () => {
    const store = new MemoryStore();
    const dir = "a/b";
    const s = base();
    setCurrentVoice(s);
    let releaseSecond: () => void = () => {};
    const gate = new Promise<void>((r) => (releaseSecond = r));
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/audio/speech")) {
        if (JSON.parse(String(init.body)).input === "甲的第二句") await gate;
        return speech();
      }
      return new Response("{}", { status: 404 });
    });
    const figures: Record<string, string> = {};
    const access = () => narrationAccess({ store, dir, settings: () => s, figures: () => figures });
    const linesA = parseNarration({ animation: { duration: 8 }, narration: [{ at: 0, text: "甲的第一句" }, { at: 3, text: "甲的第二句" }] }, 8).lines;
    const linesB = parseNarration({ animation: { duration: 8 }, narration: [{ at: 0, text: "乙的一句" }] }, 8).lines;
    const a = access().prepare(linesA, {});
    await vi.waitFor(async () => expect((await store.list(`${dir}/voice`)).length).toBe(2)); // 甲的第一句存好了
    const b = await access().prepare(linesB, {});
    figures["figures/b.svg"] = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", narration: b.meta, createdBy: "agent", createdAt: "x" });
    b.release?.();
    releaseSecond();
    const r = await a;
    const firstKey = r.meta.lines[0].key!;
    expect(await store.exists(`${dir}/voice/${wavName(firstKey)}`)).toBe(true);
    expect(await store.exists(`${dir}/voice/${wordsName(firstKey)}`)).toBe(true);
    figures["figures/a.svg"] = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", narration: r.meta, createdBy: "agent", createdAt: "x" });
    r.release?.();
    // 之後另一次清檔：兩張圖用到的都留著
    const c = await access().prepare(linesB, {});
    c.release?.();
    expect((await store.list(`${dir}/voice`)).length).toBe(6);
    // 準備了卻沒有存成圖（放棄了）：放開之後，下一次清檔就清掉
    const linesD = parseNarration({ animation: { duration: 8 }, narration: [{ at: 0, text: "沒有用到的一句" }] }, 8).lines;
    const d = await access().prepare(linesD, {});
    expect((await store.list(`${dir}/voice`)).length).toBe(8);
    d.release?.();
    (await access().prepare(linesB, {})).release?.();
    expect((await store.list(`${dir}/voice`)).length).toBe(6);
  });

  it("draw_figure：圖存好之後才放開這次的聲音", async () => {
    const { executeTool } = await import("../agent/tools");
    const order: string[] = [];
    const host = {
      getMarkdown: () => "",
      applyAgentEdit: () => {},
      saveFigure: () => void order.push("存圖"),
      getFigure: () => undefined,
      svgToPng: async () => null,
      generateImage: async () => ({ dataUrl: "", width: 0, height: 0 }),
      narration: {
        status: () => "",
        prepare: async () => ({ meta: { engine: "system" as const, lines: [{ key: null, voice: "", slot: 0 }] }, lines: [{ key: null, status: "system" as const }], plan: { clips: [], waits: [], lines: [{ start: 0, end: 1, rate: 1, waited: 0, overflow: 0 }], end: 1 }, estimated: true, notes: [], release: () => void order.push("放開") }),
      },
    };
    const r = await executeTool("draw_figure", { spec: { animation: { duration: 2 }, elements: [{ type: "point", at: ["t", 0] }], narration: [{ at: 0, text: "好" }] }, caption: "動畫" }, host as never, { mode: "teach", boardEdits: 0 });
    expect(r.ok).toBe(true);
    expect(order).toEqual(["存圖", "放開"]);
  });

  it("聲音檔不見了（被清掉、復原回舊圖）：控制列照實顯示還沒配音、有「🔄 配音」", async () => {
    const store = new MemoryStore();
    const spec = { animation: { duration: 4 }, elements: [], narration: [{ at: 0, text: "一" }, { at: 2, text: "二" }] };
    const fig = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", spec: spec as never, narration: { engine: "api", lines: [{ key: "nx", voice: "v", slot: 0 }, { key: "ny", voice: "v", slot: 0 }] }, createdBy: "agent", createdAt: "x" });
    await store.writeBytes("a/b/voice/nx.wav", new Uint8Array([1]));
    await store.writeBytes("a/b/voice/nx.json", new Uint8Array([1]));
    const control = narrationControl("figures/f.svg", () => fig, { load: async () => null, settings: () => DEFAULT_SETTINGS, redub: async () => null, missing: async (keys) => keys.filter((k) => k === "ny") }, DEFAULT_SETTINGS)!;
    const svg = fakeSvg();
    const bar = animationControls(svg, control);
    document.body.appendChild(bar);
    await vi.waitFor(() => expect(bar.textContent).toContain("還沒配音 1 句"));
    expect([...bar.querySelectorAll("button")].map((b) => b.textContent)).toContain("🔄 配音");
  });
});

describe("[P3] 旁白自然播完後的播放按鈕", () => {
  it("停在最後一格時按鈕顯示「▶ 播放」，按一次就繼續播", () => {
    const svg = fakeSvg();
    let ui: { ended(message?: string, held?: boolean): void } | null = null;
    const bar = animationControls(svg, {
      pending: 0,
      play: (_svg, u) => {
        ui = u;
        return { stop() {}, pause() {}, resume() {} };
      },
    });
    const buttons = () => [...bar.querySelectorAll("button")];
    buttons().find((b) => b.textContent === "🔊 有旁白播放")!.click();
    svg.p = true; // 播放器停在最後一格
    ui!.ended(undefined, true);
    const toggle = buttons().find((b) => /暫停|播放/.test(b.title))!;
    expect(toggle.textContent).toBe("▶ 播放");
    toggle.click();
    expect(svg.p).toBe(false);
    expect(toggle.textContent).toBe("⏸ 暫停");
  });
});
