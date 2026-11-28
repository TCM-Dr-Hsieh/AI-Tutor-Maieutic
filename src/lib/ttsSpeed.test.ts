/**
 * 朗讀 API 的語速（2026-11-28 使用者實測 13.3：朗讀 API 不能變語速；自己架的 Qwen3-TTS 收 speed 0.25～4.0）：
 * - 和系統語音共用同一個「語速」設定；1× 以外才送 OpenAI 標準的 speed（不支援的服務在 1× 時不會出錯）
 * - 服務回 400／422、這次有送語速：錯誤說明提示改回 1× 試試
 * - 測試照現在的語速送、記下測試時的語速；改了語速不用重測，給 AI 的每秒字數照比例換算（OpenRouter 還沒確認語速功能時例外：照測試時的語速）
 * - 旁白的聲音檔：語速不同是不同的檔案（雜湊不同）；1× 和原本一樣
 * - 設定改了語速：送到一半的朗讀停下（和換聲音、語氣一樣）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type Settings } from "./settings";
import { fetchSpeech, speechModelInfo, speedFor } from "./tts";
import { describeTtsTest, runTtsTest, ttsApiSpeed, ttsReady, ttsTestKey } from "./ttsTest";
import { narrationServices, narrationStatus } from "../narration/host";
import { lineKey } from "../narration/synth";
import { setCurrentVoice, ttsTarget } from "../attach/voiceGuard";

afterEach(() => {
  vi.unstubAllGlobals();
  setCurrentVoice(undefined);
});

const LOCAL: Partial<Settings> = { ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsModel: "qwen/qwen3-tts-1.7b", ttsVoice: "vivian" };
const make = (over: Partial<Settings> = {}) => ({ ...DEFAULT_SETTINGS, ...LOCAL, ...over }) as Settings;
const CFG = { baseUrl: "http://127.0.0.1:7500/v1", model: "qwen/qwen3-tts-1.7b", voice: "vivian" };

/** 假的朗讀服務：記下送出的內容；回 0.1 秒的 PCM，或指定的錯誤 */
function stub(status = 200, error = "") {
  const bodies: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/audio/voices")) return new Response(JSON.stringify({ voices: ["vivian"] }));
    bodies.push(JSON.parse(String(init?.body)));
    if (status !== 200) return new Response(JSON.stringify({ error: { message: error } }), { status });
    return new Response(new Uint8Array(24000 * 2), { headers: { "content-type": "audio/pcm", "x-sample-rate": "24000" } });
  });
  return bodies;
}

describe("送出", () => {
  it("1× 以外送 speed；1×、沒有給時不送", async () => {
    const bodies = stub();
    await fetchSpeech({ ...CFG, speed: 1.25 }, "你好");
    await fetchSpeech({ ...CFG, speed: 1 }, "你好");
    await fetchSpeech(CFG, "你好");
    await fetchSpeech({ ...CFG, speed: 0.75 }, "你好");
    expect(bodies.map((b) => b.speed)).toEqual([1.25, undefined, undefined, 0.75]);
    expect(bodies.map((b) => "speed" in b)).toEqual([true, false, false, true]);
  });

  it("服務回 400／422、這次有送語速：提示改回 1× 試試；沒送語速、或是別的錯誤不提示", async () => {
    stub(400, "unknown parameter: speed");
    await expect(fetchSpeech({ ...CFG, speed: 1.5 }, "你好")).rejects.toThrow(/朗讀服務回傳錯誤 400：unknown parameter: speed（這個服務可能不支援語速，到「設定」→「🎤 語音與影片」把語速改回 1× 試試）/);
    await expect(fetchSpeech({ ...CFG, speed: 1 }, "你好")).rejects.not.toThrow(/語速/);
    stub(422, "bad");
    await expect(fetchSpeech({ ...CFG, speed: 2 }, "你好")).rejects.toThrow(/改回 1× 試試/);
    stub(500, "boom");
    await expect(fetchSpeech({ ...CFG, speed: 2 }, "你好")).rejects.not.toThrow(/語速/);
  });
});

describe("測試", () => {
  it("照現在的語速送、記下測試時的語速；改了語速不用重測", async () => {
    const bodies = stub();
    const s = make({ ttsRate: 1.5 });
    const r = await runTtsTest(s);
    expect(bodies[0].speed).toBe(1.5);
    expect(r.speed).toBe(1.5);
    expect(ttsTestKey({ ...s, ttsRate: 1 })).toBe(ttsTestKey(s));
    expect(ttsReady({ ...s, ttsRate: 0.75, ttsTest: JSON.stringify(r) })).toBe(true);
    await runTtsTest(make());
    expect("speed" in bodies[1]).toBe(false);
  });

  it("給 AI 的每秒字數照比例換算：1× 測的每秒 4 字，1.5× 時每秒約 6 字；1.5× 測的每秒 6 字，改回 1× 時每秒約 4 字；舊的結果沒記語速當成 1×", () => {
    const s = make();
    const result = (speed: number | undefined, cps: number) => JSON.stringify({ key: ttsTestKey(s), at: 1, voices: [{ voice: "vivian", cps, seconds: 3 }], timing: "volume", ...(speed ? { speed } : {}) });
    expect(narrationStatus({ ...s, ttsRate: 1.5, ttsTest: result(1, 4) })).toMatch(/「vivian」，每秒約 6 字/);
    expect(narrationStatus({ ...s, ttsRate: 1, ttsTest: result(1.5, 6) })).toMatch(/「vivian」，每秒約 4 字/);
    expect(narrationStatus({ ...s, ttsRate: 1.25, ttsTest: result(undefined, 4) })).toMatch(/「vivian」，每秒約 5 字/);
    expect(narrationStatus({ ...s, ttsRate: 1, ttsTest: result(1, 4.3) })).toMatch(/「vivian」，每秒約 4\.3 字/);
  });
});

describe("動畫旁白", () => {
  it("合成照現在的語速", () => {
    const s = make({ ttsRate: 1.25 });
    const r = narrationServices({ ...s, ttsTest: JSON.stringify({ key: ttsTestKey(s), at: 1, voices: [], timing: "volume" }) });
    expect(r.speech).toMatchObject({ baseUrl: "http://127.0.0.1:7500/v1", speed: 1.25 });
    // 測試時讀到範圍：照範圍內的語速合成（subagent P2）
    const ranged = make({ ttsRate: 1.5 });
    const inRange = narrationServices({ ...ranged, ttsTest: JSON.stringify({ key: ttsTestKey(ranged), at: 1, voices: [], timing: "volume", speed: 1.2, speedRange: { min: 0.7, max: 1.2 } }) });
    expect(inRange.speech?.speed).toBe(1.2);
  });

  it("聲音檔的雜湊：語速不同就不同；1× 和沒給一樣", () => {
    expect(lineKey("你好", { ...CFG, speed: 1.5 })).not.toBe(lineKey("你好", CFG));
    expect(lineKey("你好", { ...CFG, speed: 1.5 })).not.toBe(lineKey("你好", { ...CFG, speed: 1.25 }));
    expect(lineKey("你好", { ...CFG, speed: 1 })).toBe(lineKey("你好", CFG));
  });
});

describe("OpenRouter 的模型資料（subagent P2：預設的 Gemini 朗讀沒有語速功能，送了會被默默忽略，給 AI 的每秒字數卻照新語速換算）", () => {
  /** OpenRouter 的 /audio/speech/models/{模型}（2026-11-28 實際的格式：外面沒有 data） */
  const model = (speed?: unknown) => ({
    id: "x",
    output_modalities: [{ type: "speech", supported_parameters: { voice: { type: "enum", values: ["Kore", "Puck"] }, response_format: { type: "enum", values: ["pcm"] }, ...(speed ? { speed } : {}) } }],
  });
  const OR = "https://openrouter.ai/api/v1";

  it("讀出聲音與語速：沒有 speed＝沒有語速功能（null）；有範圍＝範圍；有 speed 沒寫範圍＝有語速功能（{}）；舊格式、自己架的＝不知道", async () => {
    const answer: { body: unknown } = { body: null };
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(answer.body)));
    answer.body = model();
    expect(await speechModelInfo(OR, "google/gemini-3.8-flash-lite-tts")).toEqual({ voices: ["Kore", "Puck"], speed: null });
    answer.body = model({ type: "range", min: 0.7, max: 1.2 });
    expect(await speechModelInfo(OR, "elevenlabs/eleven-v3")).toEqual({ voices: ["Kore", "Puck"], speed: { min: 0.7, max: 1.2 } });
    // 另一個 AI 複查 P2：OpenRouter 沒寫語速時要照測試時的語速，所以「有語速、沒寫範圍」要和「不知道」分開
    answer.body = model({ type: "unknown" });
    expect((await speechModelInfo(OR, "m")).speed).toEqual({});
    answer.body = model({ type: "range", min: 0.7 });
    expect((await speechModelInfo(OR, "m")).speed).toEqual({});
    answer.body = { data: { supported_voices: ["Kore"] } };
    expect(await speechModelInfo(OR, "m")).toEqual({ voices: ["Kore"] });
    answer.body = { voices: ["vivian"] };
    expect(await speechModelInfo("http://127.0.0.1:7500/v1", "m")).toEqual({ voices: ["vivian"] });
    // 自己架的服務就算回了同樣格式的資料，也不照它判斷語速（只有 OpenRouter 的模型資料寫的是支援的參數）
    answer.body = model();
    expect(await speechModelInfo("http://127.0.0.1:7500/v1", "m")).toEqual({ voices: ["Kore", "Puck"] });
  });

  it("實際的語速：沒有語速功能 1×；有範圍時限制在範圍內；不知道照設定", () => {
    expect(speedFor(1.5, null)).toBe(1);
    expect(speedFor(1.5, { min: 0.7, max: 1.2 })).toBe(1.2);
    expect(speedFor(0.5, { min: 0.7, max: 1.2 })).toBe(0.7);
    expect(speedFor(1.1, { min: 0.7, max: 1.2 })).toBe(1.1);
    expect(speedFor(1.5, undefined)).toBe(1.5);
    expect(speedFor(1.5, {})).toBe(1.5);
  });

  it("測試預設的 Gemini 朗讀（1.5×）：不送 speed、記成沒有語速功能；之後朗讀照 1×、每秒字數不換算；說明寫出來", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === `${OR}/audio/speech/models/google/gemini-3.8-flash-lite-tts`) return new Response(JSON.stringify(model()));
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(new Uint8Array(24000 * 2), { headers: { "content-type": "audio/pcm" } });
    });
    const s = make({ ttsUrl: "", apiKey: "主金鑰", ttsModel: "google/gemini-3.8-flash-lite-tts", ttsVoice: "Kore", ttsRate: 1.5 });
    const r = await runTtsTest(s);
    expect("speed" in bodies[0]).toBe(false);
    expect([r.speed, r.speedRange, r.list]).toEqual([1, null, ["Kore", "Puck"]]);
    const done = { ...s, ttsTest: JSON.stringify({ ...r, voices: [{ voice: "Kore", cps: 4, seconds: 3 }] }) };
    expect(ttsApiSpeed(done)).toBe(1);
    expect(narrationStatus(done)).toMatch(/「Kore」，每秒約 4 字/);
    expect(describeTtsTest(r, s)).toMatch(/每秒字數照 1× 量的.*這個模型沒有語速功能：朗讀 API 照 1× 唸/);
    // 換成有語速的模型要重測（模型改了），重測之前照設定
    expect(ttsApiSpeed({ ...done, ttsModel: "elevenlabs/eleven-v3" })).toBe(1.5);
  });

  it("測試有範圍的模型（1.5×，範圍 0.7～1.2）：送 1.2、記下範圍；之後照 1.2 送、每秒字數照 1.2 算", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.includes("/audio/speech/models/")) return new Response(JSON.stringify(model({ type: "range", min: 0.7, max: 1.2 })));
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(new Uint8Array(24000 * 2), { headers: { "content-type": "audio/pcm" } });
    });
    const s = make({ ttsUrl: "", apiKey: "主金鑰", ttsModel: "elevenlabs/eleven-v3", ttsVoice: "Kore", ttsRate: 1.5 });
    const r = await runTtsTest(s);
    expect(bodies[0].speed).toBe(1.2);
    expect([r.speed, r.speedRange]).toEqual([1.2, { min: 0.7, max: 1.2 }]);
    const done = { ...s, ttsTest: JSON.stringify({ ...r, voices: [{ voice: "Kore", cps: 6, seconds: 3 }] }) };
    expect(ttsApiSpeed(done)).toBe(1.2);
    expect(ttsApiSpeed({ ...done, ttsRate: 1 })).toBe(1);
    expect(narrationStatus({ ...done, ttsRate: 1 })).toMatch(/「Kore」，每秒約 5 字/);
    expect(describeTtsTest(r, s)).toMatch(/這個模型的語速 0\.7～1\.2×，超出時照最接近的/);
  });

  /** 假的 OpenRouter：模型資料回 info（函式，每次問的時候決定）；朗讀回 0.1 秒的 PCM */
  function openrouter(info: (url: string) => Response) {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.includes("/audio/speech/models/")) return info(url);
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(new Uint8Array(24000 * 2), { headers: { "content-type": "audio/pcm" } });
    });
    return bodies;
  }
  const GEMINI: Partial<Settings> = { ttsUrl: "", apiKey: "主金鑰", ttsModel: "google/gemini-3.8-flash-lite-tts", ttsVoice: "Kore" };
  const withCps = (r: object, cps = 4) => JSON.stringify({ ...r, voices: [{ voice: "Kore", cps, seconds: 3 }] });

  it("另一個 AI 複查 P2：讀不到模型資料時測試，照設定送、記下測試時的語速；之後改了語速照測試時的（不知道服務收不收），說明要重測", async () => {
    const bodies = openrouter(() => new Response("x", { status: 503 }));
    const s = make({ ...GEMINI, ttsRate: 1.5 });
    const r = await runTtsTest(s);
    expect(bodies[0].speed).toBe(1.5);
    expect([r.speed, "speedRange" in r, r.list]).toEqual([1.5, false, undefined]);
    const done = { ...s, ttsRate: 1, ttsTest: withCps(r) };
    expect(ttsApiSpeed(done)).toBe(1.5);
    expect(narrationStatus(done)).toMatch(/「Kore」，每秒約 4 字/);
    expect(ttsTarget(done)).toBe(ttsTarget({ ...done, ttsRate: 2 }));
    expect(describeTtsTest(r, s)).toMatch(/每秒字數照 1\.5× 量的。還沒確認這個模型的語速功能.*朗讀 API 照 1\.5× 唸，改了語速要重新測試/);
    expect(describeTtsTest(r, s)).not.toMatch(/不用重測/);
  });

  it("另一個 AI 複查 P2：OpenRouter 舊的測試結果（沒記語速與語速功能）照 1×：改成 1.5× 不送 speed、每秒字數不換算、朗讀的對象不變；自己架的照設定", () => {
    const s = make({ ...GEMINI, ttsRate: 1.5 });
    const old = { ...s, ttsTest: withCps({ key: ttsTestKey(s), at: 1, timing: "volume" }) };
    expect(ttsApiSpeed(old)).toBe(1);
    expect(narrationStatus(old)).toMatch(/「Kore」，每秒約 4 字/);
    expect(ttsTarget(old)).toBe(ttsTarget({ ...old, ttsRate: 1 }));
    expect(describeTtsTest(JSON.parse(old.ttsTest), old)).toMatch(/還沒確認這個模型的語速功能.*朗讀 API 照 1× 唸，改了語速要重新測試/);
    const local = make({ ttsRate: 1.5 });
    const localOld = { ...local, ttsTest: withCps({ key: ttsTestKey(local), at: 1, timing: "volume" }) };
    expect(ttsApiSpeed(localOld)).toBe(1.5);
    expect(describeTtsTest(JSON.parse(localOld.ttsTest), localOld)).not.toMatch(/還沒確認/);
  });

  it("另一個 AI 複查 P2：重測時讀不到模型資料，同一個模型已知的語速功能與聲音清單保留；換了模型不保留", async () => {
    let down = false;
    const bodies = openrouter(() => (down ? new Response("x", { status: 503 }) : new Response(JSON.stringify(model()))));
    const s = make({ ...GEMINI, ttsRate: 1.5 });
    const first = await runTtsTest(s);
    expect(first.speedRange).toBeNull();
    down = true;
    // 換了聲音（要重測），模型沒換
    const again = await runTtsTest({ ...s, ttsVoice: "Puck", ttsTest: JSON.stringify(first) });
    expect(bodies.map((b) => "speed" in b)).toEqual([false, false]);
    expect([again.speed, again.speedRange, again.list]).toEqual([1, null, ["Kore", "Puck"]]);
    expect(ttsApiSpeed({ ...s, ttsVoice: "Puck", ttsTest: JSON.stringify(again) })).toBe(1);
    // 再重測一次照樣保留（保留下來的也算已知的）
    const third = await runTtsTest({ ...s, ttsTest: JSON.stringify(again) });
    expect(third.speedRange).toBeNull();
    // 換了模型：之前的不算
    const other = await runTtsTest({ ...s, ttsModel: "elevenlabs/eleven-v3", ttsTest: JSON.stringify(first) });
    expect(bodies[3].speed).toBe(1.5);
    expect(["speedRange" in other, other.list]).toEqual([false, undefined]);
    // 換了網址（另外的服務，同一個模型名稱）：之前的不算
    const elsewhere = await runTtsTest({ ...s, ttsUrl: "https://eu.openrouter.ai/api/v1", ttsConsentUrl: "https://eu.openrouter.ai/api/v1", ttsTest: JSON.stringify(first) });
    expect("speedRange" in elsewhere).toBe(false);
  });

  it("另一個 AI 複查 P2：模型資料有 speed、沒寫範圍：有語速功能，照設定送，改了語速不用重測", async () => {
    const bodies = openrouter(() => new Response(JSON.stringify(model({ type: "unknown" }))));
    const s = make({ ...GEMINI, ttsModel: "x/y", ttsRate: 1.5 });
    const r = await runTtsTest(s);
    expect(bodies[0].speed).toBe(1.5);
    expect(r.speedRange).toEqual({});
    expect(ttsApiSpeed({ ...s, ttsRate: 1.25, ttsTest: withCps(r) })).toBe(1.25);
    expect(describeTtsTest(r, s)).not.toMatch(/還沒確認|這個模型的語速/);
  });

  it("subagent 複查 P3：讀模型資料時服務接了連線卻不回應，按停止（或 2 分鐘逾時）照樣停下，不再送朗讀", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      asked.push(url);
      return new Promise<Response>((_ok, fail) => init?.signal?.addEventListener("abort", () => fail(new DOMException("已停止", "AbortError"))));
    });
    const stop = new AbortController();
    const run = runTtsTest(make({ ttsUrl: "", apiKey: "主金鑰" }), { signal: stop.signal });
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    stop.abort();
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(asked).toEqual([`${OR}/audio/speech/models/qwen/qwen3-tts-1.7b`]);
  });

  it("subagent 複查：2 分鐘逾時（TimeoutError）照原樣丟出去（設定頁顯示「2 分鐘沒有完成」），不當成讀不到、服務出錯", async () => {
    // 讀模型資料時逾時：不再送朗讀
    const asked: string[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      asked.push(url);
      return new Promise<Response>((_ok, fail) => init?.signal?.addEventListener("abort", () => fail(init.signal!.reason)));
    });
    const timeout = () => new DOMException("逾時", "TimeoutError");
    let stop = new AbortController();
    let run = runTtsTest(make({ ttsUrl: "", apiKey: "主金鑰" }), { signal: stop.signal });
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    stop.abort(timeout());
    await expect(run).rejects.toMatchObject({ name: "TimeoutError" });
    expect(asked).toHaveLength(1);
    // 朗讀時逾時：不包成「聲音「X」：……」
    const slow = vi.fn((url: string, init?: RequestInit) =>
      url.includes("/audio/speech/models/") ? Promise.resolve(new Response(JSON.stringify(model()))) : new Promise<Response>((_ok, fail) => init?.signal?.addEventListener("abort", () => fail(init.signal!.reason))),
    );
    vi.stubGlobal("fetch", slow);
    stop = new AbortController();
    run = runTtsTest(make({ ...GEMINI }), { signal: stop.signal });
    await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(2));
    stop.abort(timeout());
    await expect(run).rejects.toMatchObject({ name: "TimeoutError" });
    // 對齊服務時逾時：對齊服務把錯誤包成「連不上」，照樣丟出逾時
    const align = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith("/audio/voices")) return Promise.resolve(new Response(JSON.stringify({ voices: ["vivian"] })));
      if (url.endsWith("/audio/speech")) return Promise.resolve(new Response(new Uint8Array(24000 * 2), { headers: { "content-type": "audio/pcm" } }));
      return new Promise<Response>((_ok, fail) => init?.signal?.addEventListener("abort", () => fail(init.signal!.reason)));
    });
    vi.stubGlobal("fetch", align);
    stop = new AbortController();
    run = runTtsTest(make({ alignUrl: "http://127.0.0.1:7200/v1" }), { signal: stop.signal });
    await vi.waitFor(() => expect(align.mock.calls.some(([u]) => u.endsWith("/audio/alignments"))).toBe(true));
    stop.abort(timeout());
    await expect(run).rejects.toMatchObject({ name: "TimeoutError" });
    // 試聽（60 秒逾時）也是：不說成「朗讀服務連不上」
    vi.stubGlobal("fetch", slow);
    stop = new AbortController();
    const speech = fetchSpeech(CFG, "你好", { signal: stop.signal });
    stop.abort(timeout());
    await expect(speech).rejects.toMatchObject({ name: "TimeoutError" });
    // 另一個 AI 複查 P3：服務先回 422、錯誤內文還沒傳完就逾時：丟出逾時，不只說 422
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({ start: (c) => init?.signal?.addEventListener("abort", () => c.error(init.signal!.reason)) });
      return new Response(body, { status: 422 });
    });
    stop = new AbortController();
    const slowError = fetchSpeech({ ...CFG, speed: 1.5 }, "你好", { signal: stop.signal });
    await new Promise((r) => setTimeout(r, 10));
    stop.abort(timeout());
    await expect(slowError).rejects.toMatchObject({ name: "TimeoutError" });
    // 錯誤內文讀不出來（不是中止）：照樣說 422
    vi.stubGlobal("fetch", async () => {
      const body = new ReadableStream<Uint8Array>({ start: (c) => c.error(new TypeError("斷線")) });
      return new Response(body, { status: 422 });
    });
    await expect(fetchSpeech({ ...CFG, speed: 1.5 }, "你好")).rejects.toThrow(/朗讀服務回傳錯誤 422.*改回 1× 試試/);
  });

  it("另一個 AI 複查 P3：換了聲音、金鑰還沒重測時，試聽照同一個服務、同一個模型已知的語速功能（不超出範圍、沒有語速功能不送）", async () => {
    openrouter(() => new Response(JSON.stringify(model({ type: "range", min: 0.7, max: 1.2 }))));
    const s = make({ ...GEMINI, ttsModel: "elevenlabs/eleven-v3", ttsRate: 1.5 });
    const done = { ...s, ttsTest: withCps(await runTtsTest(s)) };
    expect(ttsApiSpeed(done)).toBe(1.2);
    // 換了聲音、金鑰：要重測（還不能正式用），試聽照已知的範圍
    expect(ttsReady({ ...done, ttsVoice: "Puck" })).toBe(false);
    expect(ttsApiSpeed({ ...done, ttsVoice: "Puck" })).toBe(1.2);
    expect(ttsApiSpeed({ ...done, apiKey: "別的金鑰" })).toBe(1.2);
    // 沒有語速功能的模型：換了聲音照樣 1×
    openrouter(() => new Response(JSON.stringify(model())));
    const g = make({ ...GEMINI, ttsRate: 1.5 });
    expect(ttsApiSpeed({ ...g, ttsTest: withCps(await runTtsTest(g)), ttsVoice: "Puck" })).toBe(1);
    // 換了模型、網址，或舊的結果（沒記服務與模型）：不知道，照設定
    expect(ttsApiSpeed({ ...done, ttsModel: "elevenlabs/other" })).toBe(1.5);
    expect(ttsApiSpeed({ ...done, ttsUrl: "https://eu.openrouter.ai/api/v1", ttsConsentUrl: "https://eu.openrouter.ai/api/v1" })).toBe(1.5);
    const old = JSON.parse(done.ttsTest) as Record<string, unknown>;
    delete old.modelKey;
    expect(ttsApiSpeed({ ...done, ttsVoice: "Puck", ttsTest: JSON.stringify(old) })).toBe(1.5);
  });

  it("朗讀的對象照實際的語速：沒有語速功能的模型改語速不算改了（不中止、唸過的照用）", () => {
    const s = make({ ttsUrl: "", ttsModel: "google/gemini-3.8-flash-lite-tts" });
    const tested = (x: Settings) => ({ ...x, ttsTest: JSON.stringify({ key: ttsTestKey(x), at: 1, voices: [], timing: "volume", speed: 1, speedRange: null }) });
    expect(ttsTarget(tested({ ...s, ttsRate: 1.5 }))).toBe(ttsTarget(tested(s)));
  });
});

describe("設定改了就停", () => {
  it("朗讀 API 改了語速是新的對象（送到一半的停下）；系統語音不送，照樣是 null", () => {
    expect(ttsTarget(make({ ttsRate: 1.5 }))).not.toBe(ttsTarget(make()));
    expect(ttsTarget(make({ ttsRate: 1.5, ttsUrl: "" }))).not.toBe(ttsTarget(make({ ttsUrl: "" })));
    expect(ttsTarget(make({ ttsService: "system", ttsRate: 1.5 }))).toBeNull();
  });
});
