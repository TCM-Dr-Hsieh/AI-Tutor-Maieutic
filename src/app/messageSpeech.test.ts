// @vitest-environment jsdom
/**
 * 朗讀 AI 回覆的流程（SPEC §12.6，2026-11-25）：分段送、邊收邊播（Web Audio 的一條時間軸）、上一段開始播了才產生下一段、
 * 唸過的不重新產生（不重複收費）、再按一下停止、外部服務要同意、上面的 AI 服務沿用它的同意與金鑰、設定改了就停、系統語音。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetSpeechCache, useMessageSpeech, type MessageSpeechState } from "./useMessageSpeech";
import { setCurrentVoice } from "../attach/voiceGuard";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { ttsReady, ttsTestKey } from "../lib/ttsTest";
import type { AiAccess } from "./ai";

// 朗讀 API 要先測試通過（SPEC §11.6）：這裡的流程測試當成已經測試過；沒測試過的情況另外測
vi.mock("../lib/ttsTest", async (orig) => ({ ...(await orig<typeof import("../lib/ttsTest")>()), ttsReady: vi.fn(() => true) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  setCurrentVoice(undefined);
  forgetSpeechCache();
});

/** 假的 Web Audio：時間由測試控制（clock）；記下每一塊排在哪裡、多長 */
let clock = 0;
let contexts: FakeAudioContext[] = [];
class FakeAudioContext {
  state = "running";
  destination = {};
  started: Array<{ at: number; duration: number }> = [];
  constructor() {
    contexts.push(this);
  }
  get currentTime() {
    return this.state === "closed" ? 0 : clock;
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    this.state = "closed";
    return Promise.resolve();
  }
  createBuffer(channels: number, frames: number, rate: number) {
    const data = Array.from({ length: channels }, () => new Float32Array(frames));
    return { duration: frames / rate, getChannelData: (c: number) => data[c] };
  }
  decodeAudioData() {
    return Promise.resolve({ duration: 0.1 });
  }
  createBufferSource() {
    const started = this.started;
    return {
      buffer: null as { duration: number } | null,
      connect() {},
      start(at: number) {
        started.push({ at, duration: this.buffer!.duration });
      },
    };
  }
}

const LOCAL = { ttsService: "api", ttsUrl: "http://127.0.0.1:7300/v1", ttsModel: "qwen3-tts", ttsVoice: "Vivian" } as const;
const TWO_CHUNKS = `${"第一段的句子。".repeat(30)}${"第二段的句子。".repeat(10)}`;
/** 0.1 秒的 PCM（24000 Hz 單聲道） */
const PCM_01S = 4800;

function makeAi(over: Partial<Settings> = {}, hasKey = true): AiAccess {
  const settings = { ...DEFAULT_SETTINGS, ...over } as Settings;
  return {
    hasKey,
    settings,
    connect: vi.fn(async (signal: AbortSignal) => ({ settings, llm: { apiKey: "主金鑰", baseUrl: settings.baseUrl, signal } })),
    openSettings: vi.fn(),
  };
}

function mount(ai: AiAccess): { get(): MessageSpeechState } {
  let api: MessageSpeechState | null = null;
  function Probe() {
    api = useMessageSpeech(ai);
    return null;
  }
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(Probe)));
  return { get: () => api! };
}

function stubSpeech(body: () => Uint8Array = () => new Uint8Array(PCM_01S), type = "audio/pcm;rate=24000;channels=1") {
  clock = 0;
  contexts = [];
  vi.stubGlobal("AudioContext", FakeAudioContext);
  const calls: Array<{ url: string; body: Record<string, unknown>; init: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)), init });
      return new Response(body() as BodyInit, { headers: { "content-type": type } });
    }),
  );
  return calls;
}

/** 讓時間一直往前走，直到條件成立 */
async function playUntil(check: () => void) {
  await vi.waitFor(() => {
    clock += 1;
    check();
  });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("朗讀 API", () => {
  it("分段送、一段一段接在同一條時間軸上；播完後再唸同一則不重新產生（不重複收費）", async () => {
    const calls = stubSpeech();
    const s = mount(makeAi(LOCAL));
    act(() => s.get().toggle("m1", TWO_CHUNKS));
    expect(s.get().current).toBe("m1");
    expect(s.get().preparing).toBe("m1");
    await vi.waitFor(() => expect(contexts[0].started).toHaveLength(1));
    expect(s.get().preparing).toBeNull(); // 第一塊聲音排進去就不是「準備中」
    await playUntil(() => expect(s.get().current).toBeNull());
    expect(calls.map((c) => c.body.input)).toEqual([
      "第一段的句子。".repeat(5),
      `${"第一段的句子。".repeat(25)}${"第二段的句子。".repeat(3)}`,
      "第二段的句子。".repeat(7),
    ]);
    expect(calls[0].body).toMatchObject({ model: "qwen3-tts", voice: "Vivian" });
    expect(contexts[0].started).toHaveLength(3);
    expect(contexts[0].state).toBe("closed");
    expect(s.get().error).toBeNull();
    act(() => s.get().toggle("m1", TWO_CHUNKS));
    expect(s.get().preparing).toBeNull();
    await playUntil(() => expect(s.get().current).toBeNull());
    expect(calls).toHaveLength(3);
    expect(contexts[1].started).toHaveLength(3);
  });

  it("上一段開始播了才產生下一段；段落之間沒有空隙", async () => {
    const calls = stubSpeech();
    const s = mount(makeAi(LOCAL));
    act(() => s.get().toggle("m1", TWO_CHUNKS));
    await vi.waitFor(() => expect(contexts[0].started).toHaveLength(1));
    const first = contexts[0].started[0];
    expect(first.at).toBeCloseTo(0.05);
    await sleep(150);
    expect(calls).toHaveLength(1); // 第一段還沒開始播（時間還在 0）
    clock = 0.06;
    await vi.waitFor(() => expect(contexts[0].started).toHaveLength(2));
    expect(contexts[0].started[1].at).toBeCloseTo(first.at + first.duration);
    await sleep(150);
    expect(calls).toHaveLength(2);
  });

  it("服務串流時，還沒收完就開始排進去播", async () => {
    stubSpeech();
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start: (c) => void (ctrl = c) }), { headers: { "content-type": "audio/pcm", "x-sample-rate": "24000" } })),
    );
    const s = mount(makeAi(LOCAL));
    act(() => s.get().toggle("m1", "你好。"));
    await vi.waitFor(() => expect(ctrl).toBeDefined());
    ctrl.enqueue(new Uint8Array(24000 * 2 * 0.3)); // 0.3 秒：夠一塊了
    await vi.waitFor(() => expect(contexts[0].started).toHaveLength(1));
    expect(contexts[0].started[0].duration).toBeCloseTo(0.3);
    expect(s.get().preparing).toBeNull();
    ctrl.enqueue(new Uint8Array(24000 * 2 * 0.1 + 1)); // 不到一塊：收完才排
    await sleep(50);
    expect(contexts[0].started).toHaveLength(1);
    ctrl.close();
    await vi.waitFor(() => expect(contexts[0].started).toHaveLength(2));
    expect(contexts[0].started[1]).toMatchObject({ at: expect.closeTo(0.35), duration: expect.closeTo(0.1) });
    await sleep(150);
    expect(s.get().current).toBe("m1"); // 收完了但還沒播完：照樣是「⏹ 停止」
    expect(contexts[0].state).toBe("running");
    await playUntil(() => expect(s.get().current).toBeNull());
  });

  it("MP3 這類有格式的檔案：解碼後排進去", async () => {
    const calls = stubSpeech(() => new Uint8Array([73, 68, 51, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0]), "audio/mpeg");
    const s = mount(makeAi(LOCAL));
    act(() => s.get().toggle("m1", "你好。"));
    await vi.waitFor(() => expect(contexts[0].started).toEqual([{ at: expect.closeTo(0.05), duration: 0.1 }]));
    await playUntil(() => expect(s.get().current).toBeNull());
    expect(calls).toHaveLength(1);
    expect(s.get().error).toBeNull();
  });

  it("再按一下停止：聲音停下（播放器關掉）、不再送下一段", async () => {
    const calls = stubSpeech();
    const s = mount(makeAi(LOCAL));
    act(() => s.get().toggle("m1", TWO_CHUNKS));
    await vi.waitFor(() => expect(contexts[0].started).toHaveLength(1));
    act(() => s.get().toggle("m1", TWO_CHUNKS));
    expect(s.get().current).toBeNull();
    expect(contexts[0].state).toBe("closed");
    clock = 100;
    await sleep(150);
    expect(calls).toHaveLength(1);
    expect(contexts[0].started).toHaveLength(1);
  });

  it("唸另一則：先停掉前一則", async () => {
    stubSpeech();
    const s = mount(makeAi(LOCAL));
    act(() => s.get().toggle("m1", "第一則。"));
    await vi.waitFor(() => expect(contexts[0].started).toHaveLength(1));
    act(() => s.get().toggle("m2", "第二則。"));
    expect(contexts[0].state).toBe("closed");
    expect(s.get().current).toBe("m2");
    await vi.waitFor(() => expect(contexts[1].started).toHaveLength(1));
  });

  it("語速（2026-11-28 使用者實測）：照設定的語速送 speed，自己架的、上面的 AI 服務都一樣；改了語速，唸過的要重新產生", async () => {
    const calls = stubSpeech();
    let s = mount(makeAi({ ...LOCAL, ttsRate: 1.5 }));
    act(() => s.get().toggle("m1", "你好。"));
    await playUntil(() => expect(s.get().current).toBeNull());
    expect(calls[0].body).toMatchObject({ model: "qwen3-tts", voice: "Vivian", speed: 1.5 });
    act(() => root!.unmount());
    s = mount(makeAi({ ...LOCAL, ttsRate: 1 }));
    act(() => s.get().toggle("m1", "你好。"));
    await playUntil(() => expect(s.get().current).toBeNull());
    expect(calls).toHaveLength(2);
    expect("speed" in calls[1].body).toBe(false);
    act(() => root!.unmount());
    s = mount(makeAi({ ttsService: "api", ttsRate: 0.75 }));
    act(() => s.get().toggle("m2", "你好。"));
    await playUntil(() => expect(s.get().current).toBeNull());
    expect(calls[2].url).toBe("https://openrouter.ai/api/v1/audio/speech");
    expect(calls[2].body.speed).toBe(0.75);
  });

  it("測試時讀到這個模型沒有語速功能（OpenRouter 預設的 Gemini 朗讀；subagent P2）：照 1× 唸、不送 speed", async () => {
    const calls = stubSpeech();
    const base = { ...DEFAULT_SETTINGS, ttsService: "api", ttsRate: 1.5 } as Settings;
    const s = mount(makeAi({ ttsService: "api", ttsRate: 1.5, ttsTest: JSON.stringify({ key: ttsTestKey(base), at: 1, voices: [], timing: "volume", speed: 1, speedRange: null }) }));
    act(() => s.get().toggle("m1", "你好。"));
    await playUntil(() => expect(s.get().current).toBeNull());
    expect(calls[0].url).toBe("https://openrouter.ai/api/v1/audio/speech");
    expect("speed" in calls[0].body).toBe(false);
    // 另一個 AI 複查 P2：舊的測試結果（沒記語速功能）也照測試時的 1×，不送
    act(() => root!.unmount());
    const t = mount(makeAi({ ttsService: "api", ttsRate: 1.5, ttsTest: JSON.stringify({ key: ttsTestKey(base), at: 1, voices: [], timing: "volume" }) }));
    act(() => t.get().toggle("m2", "你好。"));
    await playUntil(() => expect(t.get().current).toBeNull());
    expect(calls).toHaveLength(2);
    expect("speed" in calls[1].body).toBe(false);
  });

  it("外部的朗讀服務沒有同意：不送，說明要到設定同意", async () => {
    const calls = stubSpeech();
    const s = mount(makeAi({ ...LOCAL, ttsUrl: "http://192.168.125.101:7300/v1" }));
    act(() => s.get().toggle("m1", "你好。"));
    await vi.waitFor(() => expect(s.get().error).toMatch(/不是本機的服務.*同意/));
    expect(calls).toHaveLength(0);
    expect(contexts[0].state).toBe("closed");
  });

  it("網址空白：用上面的 AI 服務（它的同意與金鑰）", async () => {
    const calls = stubSpeech();
    const ai = makeAi({ ttsService: "api" });
    const s = mount(ai);
    act(() => s.get().toggle("m1", "你好。"));
    await playUntil(() => expect(s.get().current).toBeNull());
    expect(ai.connect).toHaveBeenCalled();
    expect(calls[0].url).toBe("https://openrouter.ai/api/v1/audio/speech");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer 主金鑰");
    expect(calls[0].body).toMatchObject({ model: "google/gemini-3.8-flash-lite-tts", voice: "Kore" });
  });

  it("免費模式、朗讀 API 用上面的 AI 服務：停用，改用系統語音（不送、不連 AI 服務；SPEC §16.3）", async () => {
    const calls = stubSpeech();
    const spoken: string[] = [];
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        text: string;
        voice: unknown = null;
        lang = "";
        rate = 1;
        onend: null | (() => void) = null;
        onerror: null | (() => void) = null;
        constructor(text: string) {
          this.text = text;
        }
      },
    );
    vi.stubGlobal("speechSynthesis", { getVoices: () => [{ name: "中文", lang: "zh-TW" }], cancel: () => undefined, speak: (u: { text: string }) => void spoken.push(u.text), addEventListener: () => undefined });
    const before = Object.getOwnPropertyDescriptor(window, "speechSynthesis");
    Object.defineProperty(window, "speechSynthesis", { value: (globalThis as unknown as { speechSynthesis: unknown }).speechSynthesis, configurable: true });
    try {
      const ai = makeAi({ ttsService: "api", agentModel: "openrouter/free", imageModel: "" });
      const s = mount(ai);
      act(() => s.get().toggle("m1", "你好。"));
      await vi.waitFor(() => expect(spoken).toEqual(["你好。"]));
      expect(calls).toHaveLength(0);
      expect(ai.connect).not.toHaveBeenCalled();
    } finally {
      if (before) Object.defineProperty(window, "speechSynthesis", before);
      else delete (window as unknown as { speechSynthesis?: unknown }).speechSynthesis;
    }
  });

  it("免費模式、自己架的朗讀服務：照常用朗讀 API", async () => {
    const calls = stubSpeech();
    const s = mount(makeAi({ ...LOCAL, agentModel: "openrouter/free", imageModel: "" }));
    act(() => s.get().toggle("m1", "你好。"));
    await playUntil(() => expect(s.get().current).toBeNull());
    expect(calls[0].url).toBe("http://127.0.0.1:7300/v1/audio/speech");
  });

  it("朗讀 API 還沒測試（或改了設定沒重測）：不送、不建立播放器，說明要先到設定按「測試」（SPEC §11.6）；系統語音不用測試", async () => {
    const calls = stubSpeech();
    vi.mocked(ttsReady).mockReturnValueOnce(false);
    const s = mount(makeAi(LOCAL));
    act(() => s.get().toggle("m1", "你好。"));
    await vi.waitFor(() => expect(s.get().error).toMatch(/要先到「設定」→「🎤 語音與影片」按「測試」/));
    expect(calls).toHaveLength(0);
    expect(contexts).toHaveLength(0);
    expect(s.get().current).toBeNull();
  });

  it("網址空白但沒有金鑰：打開設定並說明", async () => {
    const calls = stubSpeech();
    const ai = makeAi({ ttsService: "api" }, false);
    const s = mount(ai);
    act(() => s.get().toggle("m1", "你好。"));
    await vi.waitFor(() => expect(s.get().error).toMatch(/金鑰/));
    expect(ai.openSettings).toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it("唸到一半換了聲音：之後的段落不再送；已經收到的聲音照樣播完，再說明設定已經變更", async () => {
    const calls = stubSpeech();
    const settings = { ...DEFAULT_SETTINGS, ...LOCAL } as Settings;
    setCurrentVoice(settings);
    const s = mount(makeAi(LOCAL));
    const three = `${"甲".repeat(150)}。${"乙".repeat(150)}。${"丙".repeat(150)}。`;
    act(() => s.get().toggle("m1", three));
    await vi.waitFor(() => expect(contexts[0].started).toHaveLength(1));
    clock = 0.06; // 第一段開始播：產生第二段
    await vi.waitFor(() => expect(contexts[0].started).toHaveLength(2));
    expect(calls).toHaveLength(2);
    setCurrentVoice({ ...settings, ttsVoice: "Serena" });
    clock = 0.2; // 第二段開始播：要產生第三段時發現設定改了
    await sleep(250);
    expect(s.get().current).toBe("m1"); // 第二段還在播
    expect(s.get().error).toBeNull();
    clock = 1;
    await vi.waitFor(() => expect(s.get().error).toMatch(/朗讀失敗：朗讀的設定已經變更/));
    expect(calls).toHaveLength(2);
    expect(s.get().current).toBeNull();
    expect(contexts[0].state).toBe("closed");
  });

  it("唸到一半換成系統語音、或撤回同意：還在收的這一段立刻停止接收（之後服務送來的不播），下一段不送；收到的播完再說明（複查）", async () => {
    for (const change of ["system", "consent"] as const) {
      stubSpeech();
      const external = { ...LOCAL, ttsUrl: "http://192.168.125.101:7500/v1", ttsConsentUrl: "http://192.168.125.101:7500/v1" };
      const settings = { ...DEFAULT_SETTINGS, ...external } as Settings;
      setCurrentVoice(settings);
      let ctrl!: ReadableStreamDefaultController<Uint8Array>;
      const fetches = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start: (c) => void (ctrl = c) }), { headers: { "content-type": "audio/pcm" } }));
      vi.stubGlobal("fetch", fetches);
      const s = mount(makeAi(external));
      act(() => s.get().toggle("m1", TWO_CHUNKS));
      await vi.waitFor(() => expect(ctrl).toBeDefined());
      ctrl.enqueue(new Uint8Array(24000 * 2 * 0.3));
      await vi.waitFor(() => expect(contexts[0].started).toHaveLength(1));
      setCurrentVoice(change === "system" ? { ...settings, ttsService: "system" } : { ...settings, ttsConsentUrl: undefined });
      try {
        ctrl.enqueue(new Uint8Array(24000 * 2 * 0.3)); // 改了之後服務還送來的：不播（已經停止接收時送不進來）
      } catch {
        /* 已經停止接收 */
      }
      await sleep(150);
      expect(contexts[0].started).toHaveLength(1);
      expect(s.get().current).toBe("m1"); // 收到的那 0.3 秒還在播
      await playUntil(() => expect(s.get().error).toMatch(/朗讀失敗：朗讀的設定已經變更/));
      expect(fetches).toHaveBeenCalledTimes(1);
      expect(s.get().current).toBeNull();
      act(() => root!.unmount());
      root = null;
      setCurrentVoice(undefined);
    }
  });

  it("撤回同意又重新同意、或切到系統語音又切回：第一次改的時候舊的朗讀就失效，不會又繼續送（第二輪複查）", async () => {
    for (const change of ["system", "consent"] as const) {
      stubSpeech();
      const external = { ...LOCAL, ttsUrl: "http://192.168.125.101:7500/v1", ttsConsentUrl: "http://192.168.125.101:7500/v1" };
      const settings = { ...DEFAULT_SETTINGS, ...external } as Settings;
      setCurrentVoice(settings);
      let ctrl!: ReadableStreamDefaultController<Uint8Array>;
      let cancelled = false;
      const fetches = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start: (c) => void (ctrl = c), cancel: () => void (cancelled = true) }), { headers: { "content-type": "audio/pcm" } }));
      vi.stubGlobal("fetch", fetches);
      const s = mount(makeAi(external));
      act(() => s.get().toggle("m1", TWO_CHUNKS));
      await vi.waitFor(() => expect(ctrl).toBeDefined());
      ctrl.enqueue(new Uint8Array(24000 * 2 * 0.3));
      await vi.waitFor(() => expect(contexts[0].started).toHaveLength(1));
      setCurrentVoice(change === "system" ? { ...settings, ttsService: "system" } : { ...settings, ttsConsentUrl: undefined });
      await vi.waitFor(() => expect(cancelled).toBe(true)); // 改的當下就停止接收，不等下一塊
      setCurrentVoice(settings); // 再改回來：舊的朗讀不會又有效
      await playUntil(() => expect(s.get().error).toMatch(/朗讀失敗：朗讀的設定已經變更/));
      expect(contexts[0].started).toHaveLength(1);
      expect(fetches).toHaveBeenCalledTimes(1);
      act(() => root!.unmount());
      root = null;
      setCurrentVoice(undefined);
    }
  });

  it("段落之間（這一段收完、等它開始播）撤回又同意：下一段不送（第二輪複查）", async () => {
    for (const change of ["system", "consent"] as const) {
      const calls = stubSpeech();
      const external = { ...LOCAL, ttsUrl: "http://192.168.125.101:7500/v1", ttsConsentUrl: "http://192.168.125.101:7500/v1" };
      const settings = { ...DEFAULT_SETTINGS, ...external } as Settings;
      setCurrentVoice(settings);
      const s = mount(makeAi(external));
      act(() => s.get().toggle("m1", TWO_CHUNKS));
      await vi.waitFor(() => expect(contexts[0].started).toHaveLength(1));
      setCurrentVoice(change === "system" ? { ...settings, ttsService: "system" } : { ...settings, ttsConsentUrl: undefined });
      setCurrentVoice(settings);
      clock = 0.06; // 第一段開始播：原本會產生第二段
      await playUntil(() => expect(s.get().error).toMatch(/朗讀失敗：朗讀的設定已經變更/));
      expect(calls).toHaveLength(1);
      expect(contexts[0].started).toHaveLength(1);
      act(() => root!.unmount());
      root = null;
      setCurrentVoice(undefined);
    }
  });

  it("網址空白（上面的 AI 服務）：第一次使用時按了同意，不算「設定改了」；之後撤回主 API 的同意就停（第二輪複查）", async () => {
    const calls = stubSpeech();
    const settings = { ...DEFAULT_SETTINGS, ttsService: "api", apiKey: "主金鑰" } as Settings;
    setCurrentVoice(settings);
    const ai = makeAi({ ttsService: "api", apiKey: "主金鑰" });
    // 連上時按了同意：App 立刻用新的設定（有同意）更新
    (ai.connect as ReturnType<typeof vi.fn>).mockImplementation(async (signal: AbortSignal) => {
      setCurrentVoice({ ...settings, aiConsent: true, consentBaseUrl: settings.baseUrl });
      return { settings, llm: { apiKey: "主金鑰", baseUrl: settings.baseUrl, signal } };
    });
    const s = mount(ai);
    act(() => s.get().toggle("m1", TWO_CHUNKS));
    await vi.waitFor(() => expect(contexts[0].started).toHaveLength(1));
    clock = 0.06;
    await vi.waitFor(() => expect(calls).toHaveLength(2)); // 同意之後照常送下一段
    expect(s.get().error).toBeNull();
    setCurrentVoice(settings); // 撤回主 API 的同意
    await playUntil(() => expect(s.get().error).toMatch(/朗讀失敗：朗讀的設定已經變更/));
    expect(calls).toHaveLength(2);
  });

  it("沒有 Web Audio 的環境：說明，可以改用系統語音", async () => {
    const calls = stubSpeech();
    vi.stubGlobal("AudioContext", undefined);
    const s = mount(makeAi(LOCAL));
    act(() => s.get().toggle("m1", "你好。"));
    expect(s.get().error).toMatch(/不能播放聲音/);
    expect(s.get().current).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe("系統語音", () => {
  it("照句子分段排進 speechSynthesis；挑中文（台灣）的聲音、照語速；最後一段唸完就結束", async () => {
    const spoken: Array<{ text: string; voice: unknown; rate: number; onend: (() => void) | null }> = [];
    const voice = { name: "Microsoft Hanhan", lang: "zh-TW" };
    vi.stubGlobal("SpeechSynthesisUtterance", class {
      voice: unknown = null;
      lang = "";
      rate = 1;
      onend: (() => void) | null = null;
      onerror: unknown = null;
      constructor(public text: string) {}
    });
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [voice, { name: "David", lang: "en-US" }],
      cancel: vi.fn(),
      speak: (u: { text: string; voice: unknown; rate: number; onend: (() => void) | null }) => spoken.push(u),
      addEventListener: () => undefined,
    });
    const s = mount(makeAi({ ttsService: "system", ttsRate: 1.25 }));
    act(() => s.get().toggle("m1", TWO_CHUNKS));
    await vi.waitFor(() => expect(spoken).toHaveLength(3));
    expect(spoken.every((u) => u.voice === voice && u.rate === 1.25)).toBe(true);
    expect(spoken[0].onend).toBeNull();
    act(() => spoken[2].onend!());
    expect(s.get().current).toBeNull();
  });
});
