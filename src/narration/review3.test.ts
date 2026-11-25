// @vitest-environment jsdom
/**
 * 另一個 AI 第三次複查（2026-11-25；1 個 P2、3 個 P3）的重現與修正（SPEC §11.6）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCurrentVoice } from "../attach/voiceGuard";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { ttsTestKey } from "../lib/ttsTest";
import { MemoryStore } from "../storage/memory";
import { wrapFigure, readFigureMeta } from "../figure/svgFile";
import { animationControls } from "../figure/animPlayer";
import { executeTool } from "../agent/tools";
import { busyVoiceKeys, fileVoiceStore, narrationAccess, whiteboardNarration } from "./host";
import { parseNarration } from "./spec";
import { saveLine, wavName, wordsName } from "./synth";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCurrentVoice(undefined);
  document.body.innerHTML = "";
});

const base = (over: Partial<Settings> = {}): Settings => {
  const s = { ...DEFAULT_SETTINGS, ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsModel: "tts", ttsVoice: "vivian", ...over } as Settings;
  return { ...s, ttsTest: JSON.stringify({ key: ttsTestKey(s), at: 1, voices: [], timing: "volume" }) };
};
const speech = () => {
  const pcm = new Uint8Array(24000 * 2);
  const v = new DataView(pcm.buffer);
  for (let i = 2400; i < 21600; i++) v.setInt16(i * 2, i % 2 ? 6000 : -6000, true);
  return new Response(pcm, { headers: { "content-type": "audio/pcm", "x-sample-rate": "24000" } });
};
const narr = (texts: string[]) => parseNarration({ animation: { duration: 8 }, narration: texts.map((text, i) => ({ at: i * 3, text })) }, 8).lines;

/**
 * 列檔可以卡住的 MemoryStore（模擬檔案系統慢）：只卡設好 gate 之後的下一次列檔。
 * 照用快取時也會列檔（找較短的版本，第七次複查），所以在乙合成時才設 gate，卡住的是乙清檔的那一次
 */
class SlowListStore extends MemoryStore {
  gate: Promise<void> | null = null;
  listing = false;
  async list(dir: string) {
    const g = this.gate;
    if (g) {
      this.gate = null;
      this.listing = true;
      await g;
    }
    return super.list(dir);
  }
}

describe("[P2] 清檔時，列檔期間別的圖才存的聲音", () => {
  it("乙清檔在等列檔時，甲才寫入第一句：乙不會刪掉甲的聲音", async () => {
    const store = new SlowListStore();
    const dir = "a/b";
    const s = base();
    setCurrentVoice(s);
    let openSecond: () => void = () => {};
    const second = new Promise<void>((r) => (openSecond = r));
    let openList: () => void = () => {};
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/audio/speech")) {
        const input = JSON.parse(String(init.body)).input;
        if (input === "乙的一句") store.gate = new Promise<void>((r) => (openList = r));
        if (input === "甲的第二句") await second;
        return speech();
      }
      return new Response("{}", { status: 404 });
    });
    const figures: Record<string, string> = {};
    const access = () => narrationAccess({ store, dir, settings: () => s, figures: () => figures });
    const b = access().prepare(narr(["乙的一句"]), {});
    await vi.waitFor(() => expect(store.listing).toBe(true)); // 乙在等列檔
    const a = access().prepare(narr(["甲的第一句", "甲的第二句"]), {});
    await vi.waitFor(async () => expect((await MemoryStore.prototype.list.call(store, `${dir}/voice`)).length).toBe(4)); // 乙的一句＋甲的第一句
    store.gate = null;
    openList();
    const rb = await b;
    figures["figures/b.svg"] = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", narration: rb.meta, createdBy: "agent", createdAt: "x" });
    rb.release?.();
    openSecond();
    const ra = await a;
    for (const k of ra.meta.lines.map((l) => l.key!)) {
      expect(await store.exists(`${dir}/voice/${wavName(k)}`)).toBe(true);
      expect(await store.exists(`${dir}/voice/${wordsName(k)}`)).toBe(true);
    }
    ra.release?.();
  });
});

describe("[P2] 清檔時，列檔期間別的圖才存好", () => {
  it("乙清檔在等列檔時，甲做完、存好圖、放開：乙照當下的圖檔判斷，不刪甲用到的聲音", async () => {
    const store = new SlowListStore();
    const dir = "a/e";
    const s = base();
    setCurrentVoice(s);
    let openList: () => void = () => {};
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      if (JSON.parse(String(init.body)).input === "乙的一句") store.gate = new Promise<void>((r) => (openList = r));
      return speech();
    });
    const figures: Record<string, string> = {};
    const access = () => narrationAccess({ store, dir, settings: () => s, figures: () => figures });
    const b = access().prepare(narr(["乙的一句"]), {});
    await vi.waitFor(() => expect(store.listing).toBe(true)); // 乙清檔在等列檔（甲之後的列檔不卡）
    const ra = await access().prepare(narr(["甲的一句"]), {});
    figures["figures/a.svg"] = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", narration: ra.meta, createdBy: "agent", createdAt: "x" });
    ra.release?.();
    openList();
    (await b).release?.();
    const k = ra.meta.lines[0].key!;
    expect(await store.exists(`${dir}/voice/${wavName(k)}`)).toBe(true);
  });
});

describe("[P3] 停止、失敗時解除「準備中」", () => {
  it("等第二句時停止：已經存的聲音不再算準備中（之後沒有圖用到就會清掉）", async () => {
    const store = new MemoryStore();
    const dir = "a/c";
    const s = base();
    setCurrentVoice(s);
    const stop = new AbortController();
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      if (JSON.parse(String(init.body)).input === "第二句") {
        stop.abort();
        throw new DOMException("已停止", "AbortError");
      }
      return speech();
    });
    await expect(narrationAccess({ store, dir, settings: () => s, figures: () => ({}), signal: stop.signal }).prepare(narr(["第一句", "第二句"]), {})).rejects.toThrow();
    expect(busyVoiceKeys(dir)).toEqual([]);
  });

  it("聲音存好、存圖時停止（或失敗）：照樣解除", async () => {
    const released = vi.fn();
    const host = {
      getMarkdown: () => "",
      applyAgentEdit: () => {},
      saveFigure: () => {
        throw new DOMException("已停止", "AbortError");
      },
      getFigure: () => undefined,
      svgToPng: async () => null,
      generateImage: async () => ({ dataUrl: "", width: 0, height: 0 }),
      narration: {
        status: () => "",
        prepare: async () => ({ meta: { engine: "system" as const, lines: [{ key: null, voice: "", slot: 0 }] }, lines: [{ key: null, status: "system" as const }], plan: { clips: [], waits: [], lines: [{ start: 0, end: 1, rate: 1, waited: 0, overflow: 0 }], end: 1 }, estimated: true, notes: [], release: released }),
      },
    };
    await executeTool("draw_figure", { spec: { animation: { duration: 2 }, elements: [{ type: "point", at: ["t", 0] }], narration: [{ at: 0, text: "好" }] }, caption: "動畫" }, host as never, { mode: "teach", boardEdits: 0 }).catch(() => undefined);
    expect(released).toHaveBeenCalledTimes(1);
  });
});

describe("[P3] 補配音時存圖失敗", () => {
  it("照樣解除「準備中」", async () => {
    const store = new MemoryStore();
    const dir = "a/f";
    const s = base();
    setCurrentVoice(s);
    vi.stubGlobal("fetch", async () => speech());
    const spec = { animation: { duration: 8 }, elements: [], narration: [{ at: 0, text: "一" }] };
    const figure = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", spec: spec as never, narration: { engine: "api", lines: [{ key: null, voice: "vivian", slot: 0 }] }, createdBy: "agent", createdAt: "x" });
    const wb = whiteboardNarration({
      store,
      dir,
      settings: () => s,
      figures: () => ({ "figures/f.svg": figure }),
      saveFigure: () => {
        throw new Error("存不了");
      },
      locked: () => false,
    });
    await expect(wb.redub!("figures/f.svg")).rejects.toThrow(/存不了/);
    expect(busyVoiceKeys(dir)).toEqual([]);
  });
});

describe("[P3] 聲音檔不見了的句子補配音時用現在的聲音", () => {
  it("換成只有新聲音的服務：缺檔的那句用新的聲音重產（不送舊的聲音名稱）；配好的那句照用", async () => {
    const store = new MemoryStore();
    const dir = "a/d";
    const s = base({ ttsVoice: "new" });
    setCurrentVoice(s);
    // 第一句配好（檔案在），第二句記了舊聲音的雜湊但檔案不見了
    await saveLine(fileVoiceStore(store, dir), "nkeep", (await import("./audio")).pcmToWavFile({ rate: 24000, data: new Float32Array(2400).fill(0.1) }), { v: 1, text: "一", chars: [], timing: "volume" });
    const spec = { animation: { duration: 8 }, elements: [], narration: [{ at: 0, text: "一" }, { at: 3, text: "二" }] };
    let figure = wrapFigure("<svg/>", { format: "wb-figure", version: 1, origin: "dsl", spec: spec as never, narration: { engine: "api", lines: [{ key: "nkeep", voice: "old", slot: 0 }, { key: "ngone", voice: "old", slot: 0 }] }, createdBy: "agent", createdAt: "x" });
    const voices: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      voices.push(body.voice);
      if (body.voice !== "new") return new Response(JSON.stringify({ error: { message: "unknown voice" } }), { status: 400 });
      return speech();
    });
    const wb = whiteboardNarration({ store, dir, settings: () => s, figures: () => ({ "figures/f.svg": figure }), saveFigure: (_p, svg) => void (figure = svg), locked: () => false });
    expect(await wb.redub!("figures/f.svg")).toBeNull();
    expect(voices).toEqual(["new"]);
    const lines = readFigureMeta(figure)!.narration!.lines;
    expect(lines[0]).toMatchObject({ key: "nkeep", voice: "old" });
    expect(lines[1].voice).toBe("new");
  });
});

describe("[P3] 晚到的缺檔檢查", () => {
  it("補配音成功之後才回來的檢查，不會把畫面改回「還沒配音」", async () => {
    let answer: (n: number) => void = () => {};
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg") as SVGSVGElement;
    Object.assign(svg, { getCurrentTime: () => 0, setCurrentTime: () => {}, pauseAnimations: () => {}, unpauseAnimations: () => {} });
    const bar = animationControls(svg, {
      pending: 1,
      checkPending: () => new Promise<number>((r) => (answer = r)),
      play: () => ({ stop() {}, pause() {}, resume() {} }),
      redub: async () => null,
    });
    document.body.appendChild(bar);
    const redub = [...bar.querySelectorAll("button")].find((b) => b.textContent === "🔄 配音")!;
    redub.click();
    await vi.waitFor(() => expect(bar.textContent).toContain("已經配好音了"));
    answer(2); // 一開始的檢查這時才回來
    await new Promise((r) => setTimeout(r, 10));
    expect(bar.textContent).toContain("已經配好音了");
    expect([...bar.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("🔄 配音");
  });
});
