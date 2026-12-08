/**
 * 語音輸入的流程（SPEC §12.6，2026-11-24）：自訂語音辨識服務、附上前後文、LLM 校稿（失敗用原文、逾時、取消）、
 * 外部服務要同意、設定改了結果不採用、AI 看影片不附前後文也不校稿。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { VIDEO_ASR_OFF, videoAsr, VOICE_MODE_CHANGED, voiceAccess } from "./browser";
import { setCurrentVoice } from "./voiceGuard";
import { VOICE_REVOKED } from "../agent/voiceServices";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { startAsrSpeech } from "../lib/speech";
import type { AiAccess } from "../app/ai";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setCurrentVoice(undefined);
});

const WAV = new Uint8Array([82, 73, 70, 70]);
const LOCAL_ASR = { asrUrl: "http://127.0.0.1:7100/v1", asrModel: "qwen3-asr-1.7b" } as const;
const PROOF = { proofEnabled: true, proofUrl: "http://127.0.0.1:1234/v1", proofModel: "qwen3.8-27b" } as const;

function makeAi(over: Partial<Settings> = {}, hasKey = true): AiAccess {
  const settings = { ...DEFAULT_SETTINGS, speechMode: "asr", ...over } as Settings;
  return {
    hasKey,
    settings,
    connect: vi.fn(async (signal: AbortSignal) => ({ settings, llm: { apiKey: "k", baseUrl: settings.baseUrl, signal } })),
    openSettings: () => undefined,
  };
}

type Route = (body: Record<string, unknown>, init: RequestInit) => Promise<Response> | Response;
/** 依網址回應：語音辨識（/audio/transcriptions）、校稿（/chat/completions） */
function routes(asr: Route, proof?: Route) {
  const calls: Array<{ url: string; body: Record<string, unknown>; init: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      calls.push({ url, body, init });
      if (url.endsWith("/audio/transcriptions")) return asr(body, init);
      if (proof && url.endsWith("/chat/completions")) return proof(body, init);
      throw new Error(`沒有預期的請求：${url}`);
    }),
  );
  return calls;
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
const proofReply = (text: string) => () => json({ choices: [{ message: { content: text } }] });
/** 一直等到被中止的請求 */
const hang: Route = (_b, init) =>
  new Promise((_r, reject) => {
    const signal = init.signal!;
    if (signal.aborted) reject(new DOMException("已中止", "AbortError"));
    signal.addEventListener("abort", () => reject(new DOMException("已中止", "AbortError")));
  });
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("用哪一層：自訂的語音辨識服務不需要 AI 服務的金鑰", () => {
  it("自訂服務：沒有金鑰、免費模式也用 AI 語音辨識；AI 看影片也能轉文字", () => {
    const ai = makeAi({ ...LOCAL_ASR, freeMode: true }, false);
    expect(voiceAccess(ai).mode).toBe("asr");
    expect(videoAsr(ai)).toBeTypeOf("function");
  });

  it("上面的 AI 服務：沒有金鑰或免費模式時改用瀏覽器內建", () => {
    expect(voiceAccess(makeAi({}, false)).mode).toBe("browser");
    expect(voiceAccess(makeAi({ freeMode: true })).mode).toBe("browser");
    expect(videoAsr(makeAi({}, false))).toBeUndefined();
    expect(voiceAccess(makeAi()).mode).toBe("asr");
  });
});

describe("自訂的語音辨識服務與前後文", () => {
  it("送到自訂服務、附上前後文；辨識結果轉成繁體（只轉字形）", async () => {
    const calls = routes(() => json({ text: "卡尔文循环在基质进行" }));
    const r = await voiceAccess(makeAi(LOCAL_ASR)).transcribe!(WAV, new AbortController().signal, "光合作用的筆記");
    expect(r).toEqual({ text: "卡爾文循環在基質進行" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://127.0.0.1:7100/v1/audio/transcriptions");
    expect(calls[0].body).toMatchObject({ model: "qwen3-asr-1.7b", input_audio: { data: "UklGRg==", format: "wav" }, prompt: "光合作用的筆記" });
  });

  it("關掉「附上前後文」：語音辨識不送前後文", async () => {
    const calls = routes(() => json({ text: "好" }));
    await voiceAccess(makeAi({ ...LOCAL_ASR, asrContext: false })).transcribe!(WAV, new AbortController().signal, "前後文");
    expect("prompt" in calls[0].body).toBe(false);
  });

  it("上面的 AI 服務也附上前後文", async () => {
    const calls = routes(() => json({ text: "好" }));
    await voiceAccess(makeAi()).transcribe!(WAV, new AbortController().signal, "前後文");
    expect(calls[0].url).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(calls[0].body).toMatchObject({ model: DEFAULT_SETTINGS.asrModel, prompt: "前後文" });
  });

  it("外部的自訂服務：沒有同意就不送，說明要到設定同意；同意後才送", async () => {
    const calls = routes(() => json({ text: "好" }));
    const url = "http://192.168.125.101:7100/v1";
    await expect(voiceAccess(makeAi({ ...LOCAL_ASR, asrUrl: url })).transcribe!(WAV, new AbortController().signal)).rejects.toThrow(/不是本機的服務.*同意/);
    expect(calls).toHaveLength(0);
    await voiceAccess(makeAi({ ...LOCAL_ASR, asrUrl: url, asrConsentUrl: url })).transcribe!(WAV, new AbortController().signal);
    expect(calls).toHaveLength(1);
  });

  it("合併成一組欄位：模型空白用 qwen/qwen3-asr-1.7b（兩種服務都是）", async () => {
    const calls = routes(() => json({ text: "好" }));
    await voiceAccess(makeAi({ ...LOCAL_ASR, asrModel: "" })).transcribe!(WAV, new AbortController().signal);
    await voiceAccess(makeAi({ asrModel: "  " })).transcribe!(WAV, new AbortController().signal);
    expect(calls.map((c) => [c.url, c.body.model])).toEqual([
      ["http://127.0.0.1:7100/v1/audio/transcriptions", "qwen/qwen3-asr-1.7b"],
      ["https://openrouter.ai/api/v1/audio/transcriptions", "qwen/qwen3-asr-1.7b"],
    ]);
  });

  it("合併成一組欄位：網址和上面的 AI 服務一樣（結尾斜線不算）時當作空白，沿用上面的金鑰與同意、受免費模式限制", async () => {
    const same = { asrUrl: "https://openrouter.ai/api/v1/", asrKey: "不應該用到" };
    expect(voiceAccess(makeAi(same, false)).mode).toBe("browser");
    expect(voiceAccess(makeAi({ ...same, freeMode: true })).mode).toBe("browser");
    const calls = routes(() => json({ text: "好" }));
    const ai = makeAi(same);
    await voiceAccess(ai).transcribe!(WAV, new AbortController().signal);
    expect(ai.connect).toHaveBeenCalled(); // 走上面的 AI 服務（它的同意與金鑰）
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer k");
  });

  it("合併成一組欄位：上面的 AI 服務金鑰不會送到別的網址；別的網址用這裡填的金鑰", async () => {
    const calls = routes(() => json({ text: "好" }));
    const ai = makeAi({ ...LOCAL_ASR, apiKey: "上面的金鑰" });
    await voiceAccess(ai).transcribe!(WAV, new AbortController().signal);
    expect(ai.connect).not.toHaveBeenCalled();
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBeUndefined();
    await voiceAccess(makeAi({ ...LOCAL_ASR, apiKey: "上面的金鑰", asrKey: "語音的金鑰" })).transcribe!(WAV, new AbortController().signal);
    expect((calls[1].init.headers as Record<string, string>).Authorization).toBe("Bearer 語音的金鑰");
  });

  it("辨識中撤回同意（換了服務）：送到一半的請求中止，結果不採用", async () => {
    const url = "http://192.168.125.101:7100/v1";
    const s = { ...DEFAULT_SETTINGS, speechMode: "asr", ...LOCAL_ASR, asrUrl: url, asrConsentUrl: url } as Settings;
    setCurrentVoice(s);
    let seen: AbortSignal | undefined;
    routes((_b, init) => {
      seen = init.signal!;
      return hang(_b, init);
    });
    const p = voiceAccess(makeAi(s)).transcribe!(WAV, new AbortController().signal);
    await tick();
    setCurrentVoice({ ...s, asrConsentUrl: undefined });
    await expect(p).rejects.toThrow(VOICE_REVOKED);
    expect(seen!.aborted).toBe(true);
  });

  it("AI 看影片：不附前後文、不校稿", async () => {
    const calls = routes(() => json({ text: "影片裡的話" }), proofReply("不應該校稿"));
    expect(await videoAsr(makeAi({ ...LOCAL_ASR, ...PROOF }))!(WAV, new AbortController().signal)).toBe("影片裡的話");
    expect(calls).toHaveLength(1);
    expect("prompt" in calls[0].body).toBe(false);
  });
});

describe("LLM 校稿", () => {
  it("有前後文時校稿：送前後文與（轉成繁體的）辨識結果，採用校稿結果", async () => {
    const calls = routes(() => json({ text: "足阳明胃经从承气穴开始" }), proofReply("足陽明胃經從承泣穴開始"));
    const r = await voiceAccess(makeAi({ ...LOCAL_ASR, ...PROOF })).transcribe!(WAV, new AbortController().signal, "穴位：承泣、地倉");
    expect(r).toEqual({ text: "足陽明胃經從承泣穴開始" });
    expect(calls.map((c) => c.url)).toEqual(["http://127.0.0.1:7100/v1/audio/transcriptions", "http://127.0.0.1:1234/v1/chat/completions"]);
    const user = (calls[1].body.messages as Array<{ content: string }>)[1].content;
    expect(user).toContain("穴位：承泣、地倉");
    expect(user).toContain("足陽明胃經從承氣穴開始");
    expect(calls[1].body.model).toBe("qwen3.8-27b");
  });

  it("關掉「附上前後文」時，校稿照樣用前後文（只是語音辨識不送）", async () => {
    const calls = routes(() => json({ text: "承氣" }), proofReply("承泣"));
    const r = await voiceAccess(makeAi({ ...LOCAL_ASR, ...PROOF, asrContext: false })).transcribe!(WAV, new AbortController().signal, "承泣");
    expect(r).toEqual({ text: "承泣" });
    expect("prompt" in calls[0].body).toBe(false);
  });

  it("沒有前後文（白板、對話都是空的）、沒有開啟校稿：不校稿", async () => {
    let calls = routes(() => json({ text: "好" }), proofReply("不應該"));
    expect(await voiceAccess(makeAi({ ...LOCAL_ASR, ...PROOF })).transcribe!(WAV, new AbortController().signal, undefined)).toEqual({ text: "好" });
    expect(calls).toHaveLength(1);
    calls = routes(() => json({ text: "好" }), proofReply("不應該"));
    expect(await voiceAccess(makeAi({ ...LOCAL_ASR, ...PROOF, proofEnabled: false })).transcribe!(WAV, new AbortController().signal, "前後文")).toEqual({ text: "好" });
    expect(calls).toHaveLength(1);
  });

  it("校稿失敗：用原本的辨識結果，說明「校稿沒有完成」", async () => {
    routes(() => json({ text: "承氣" }), () => json({ error: "boom" }, 500));
    const r = await voiceAccess(makeAi({ ...LOCAL_ASR, ...PROOF })).transcribe!(WAV, new AbortController().signal, "ctx");
    expect(r).toMatchObject({ text: "承氣", notice: expect.stringMatching(/^校稿沒有完成（校稿服務回傳錯誤 500：boom），先用原本的辨識結果。$/) });
  });

  it("校稿 10 秒沒有回應：中止請求、用原本的辨識結果", async () => {
    let seen: AbortSignal | undefined;
    routes(
      () => json({ text: "承氣" }),
      (b, init) => {
        seen = init.signal!;
        return hang(b, init);
      },
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const p = voiceAccess(makeAi({ ...LOCAL_ASR, ...PROOF })).transcribe!(WAV, new AbortController().signal, "ctx");
    await vi.waitFor(() => expect(seen).toBeDefined());
    await vi.advanceTimersByTimeAsync(9_000);
    expect(seen!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await p).toEqual({ text: "承氣", notice: "校稿沒有完成（10 秒沒有回應），先用原本的辨識結果。" });
    expect(seen!.aborted).toBe(true);
  });

  it("校稿時按 🎤 取消：中止校稿，不回傳結果", async () => {
    let seen: AbortSignal | undefined;
    routes(
      () => json({ text: "承氣" }),
      (b, init) => {
        seen = init.signal!;
        return hang(b, init);
      },
    );
    const cancel = new AbortController();
    const p = voiceAccess(makeAi({ ...LOCAL_ASR, ...PROOF })).transcribe!(WAV, cancel.signal, "ctx");
    await vi.waitFor(() => expect(seen).toBeDefined());
    cancel.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(seen!.aborted).toBe(true);
  });

  it("校稿時換了校稿模型：中止校稿，用原本的辨識結果", async () => {
    const s = { ...DEFAULT_SETTINGS, speechMode: "asr", ...LOCAL_ASR, ...PROOF } as Settings;
    setCurrentVoice(s);
    let seen: AbortSignal | undefined;
    routes(
      () => json({ text: "承氣" }),
      (b, init) => {
        seen = init.signal!;
        return hang(b, init);
      },
    );
    const p = voiceAccess(makeAi(s)).transcribe!(WAV, new AbortController().signal, "ctx");
    await vi.waitFor(() => expect(seen).toBeDefined());
    setCurrentVoice({ ...s, proofModel: "別的模型" });
    expect(await p).toEqual({ text: "承氣", notice: "校稿沒有完成（設定已經變更），先用原本的辨識結果。" });
    expect(seen!.aborted).toBe(true);
  });

  it("校稿結果回來時設定已經改了：校稿結果不採用", async () => {
    const s = { ...DEFAULT_SETTINGS, speechMode: "asr", ...LOCAL_ASR, ...PROOF } as Settings;
    setCurrentVoice(s);
    routes(
      () => json({ text: "承氣" }),
      () => {
        setCurrentVoice({ ...s, proofEnabled: false });
        return json({ choices: [{ message: { content: "承泣" } }] });
      },
    );
    const r = await voiceAccess(makeAi(s)).transcribe!(WAV, new AbortController().signal, "ctx");
    expect(r).toMatchObject({ text: "承氣", notice: expect.stringContaining("校稿沒有完成") });
  });

  it("外部的校稿服務沒有同意：不送，用原本的辨識結果並說明", async () => {
    const calls = routes(() => json({ text: "承氣" }), proofReply("不應該"));
    const r = await voiceAccess(makeAi({ ...LOCAL_ASR, ...PROOF, proofUrl: "http://100.64.0.10:8080/v1" })).transcribe!(WAV, new AbortController().signal, "ctx");
    expect(r).toMatchObject({ text: "承氣", notice: expect.stringContaining("還沒有同意") });
    expect(calls).toHaveLength(1);
  });

  it("開了校稿但沒有填模型：用原本的辨識結果並說明", async () => {
    routes(() => json({ text: "承氣" }));
    const r = await voiceAccess(makeAi({ ...LOCAL_ASR, ...PROOF, proofModel: "" })).transcribe!(WAV, new AbortController().signal, "ctx");
    expect(r).toMatchObject({ text: "承氣", notice: expect.stringContaining("還沒有填校稿服務") });
  });
});

describe("第一輪複查：送出後設定改了", () => {
  const AI = { ...DEFAULT_SETTINGS, speechMode: "asr" } as Settings;
  /** 記下每一次語音辨識請求，一直等到被中止 */
  function hangingAsr() {
    const signals: AbortSignal[] = [];
    const calls = routes((b, init) => {
      signals.push(init.signal!);
      return hang(b, init);
    });
    return { calls, signals };
  }

  it("用上面的 AI 服務辨識中改成自訂服務：原請求中止，結果不採用，也不再重送給原服務", async () => {
    setCurrentVoice(AI);
    const { calls, signals } = hangingAsr();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const p = voiceAccess(makeAi(AI)).transcribe!(WAV, new AbortController().signal, "ctx");
    const settled = p.catch((e: Error) => e);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    setCurrentVoice({ ...AI, ...LOCAL_ASR });
    expect(signals[0].aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(((await settled) as Error).message).toBe(VOICE_REVOKED);
    expect(calls).toHaveLength(1);
  });

  it("上面的 AI 服務：辨識中換了語音辨識模型也一樣", async () => {
    setCurrentVoice(AI);
    const { calls, signals } = hangingAsr();
    const p = voiceAccess(makeAi(AI)).transcribe!(WAV, new AbortController().signal);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    setCurrentVoice({ ...AI, asrModel: "別的模型" });
    await expect(p).rejects.toThrow(VOICE_REVOKED);
    expect(signals[0].aborted).toBe(true);
  });

  it("自訂服務辨識中改回上面的 AI 服務：原請求中止，結果不採用", async () => {
    const s = { ...AI, ...LOCAL_ASR } as Settings;
    setCurrentVoice(s);
    const { calls, signals } = hangingAsr();
    const p = voiceAccess(makeAi(s)).transcribe!(WAV, new AbortController().signal);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    setCurrentVoice({ ...s, asrUrl: "" });
    await expect(p).rejects.toThrow(VOICE_REVOKED);
    expect(signals[0].aborted).toBe(true);
  });

  it("結果回來的同時換了服務：結果不採用（兩種服務）", async () => {
    setCurrentVoice(AI);
    routes(() => {
      setCurrentVoice({ ...AI, ...LOCAL_ASR });
      return json({ text: "舊服務的結果" });
    });
    await expect(voiceAccess(makeAi(AI)).transcribe!(WAV, new AbortController().signal)).rejects.toThrow(VOICE_REVOKED);
    // 自訂服務：回應已經到了（讀內容不會被中止），要靠拿到結果後的確認
    const s = { ...AI, ...LOCAL_ASR } as Settings;
    setCurrentVoice(s);
    routes(() => {
      setCurrentVoice({ ...s, asrUrl: "" });
      return json({ text: "舊服務的結果" });
    });
    await expect(voiceAccess(makeAi(s)).transcribe!(WAV, new AbortController().signal)).rejects.toThrow(VOICE_REVOKED);
  });

  it("錄音中改成瀏覽器內建：結束錄音時不送出，說明原因", async () => {
    const calls = routes(() => json({ text: "不應該送出" }));
    const s = { ...AI, ...LOCAL_ASR } as Settings;
    const access = voiceAccess(makeAi(s)); // 開始錄音時是 AI 語音辨識
    setCurrentVoice({ ...s, speechMode: "browser" });
    await expect(access.transcribe!(WAV, new AbortController().signal, "ctx")).rejects.toThrow(VOICE_MODE_CHANGED);
    expect(calls).toHaveLength(0);
  });

  it("看影片：錄影時關掉「沒有字幕時用語音辨識」→ 聲音不送出，說明原因（第三次外部複查 P2）", async () => {
    const calls = routes(() => json({ text: "不應該送出" }));
    const s = { ...AI, ...LOCAL_ASR } as Settings;
    setCurrentVoice(s);
    const transcribe = videoAsr(makeAi(s))!; // 開始看影片時開著
    setCurrentVoice({ ...s, videoAsr: false }); // 錄影時關掉並儲存
    await expect(transcribe(WAV, new AbortController().signal)).rejects.toThrow(VIDEO_ASR_OFF);
    expect(calls).toHaveLength(0);
  });

  it("看影片：第一次送出後（429）才關掉 → 不再重送；說明不寫「沒有送出」（第一次已經送了；第四次外部複查 P3）", async () => {
    setCurrentVoice(AI);
    const calls = routes(() => {
      setCurrentVoice({ ...AI, videoAsr: false }); // 等待中關掉並儲存
      return json({ error: { message: "rate limited", code: 429 } }, 429);
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const settled = videoAsr(makeAi(AI))!(WAV, new AbortController().signal).catch((e: Error) => e);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(((await settled) as Error).message).toBe(VIDEO_ASR_OFF);
    expect(calls).toHaveLength(1);
    expect(VIDEO_ASR_OFF).not.toContain("沒有送出");
    expect(VIDEO_ASR_OFF).toContain("已停止這一段的語音辨識");
  });

  it("看影片：用上面的 AI 服務時改成免費模式 → 不送出；自訂的服務不受免費模式影響", async () => {
    const calls = routes(() => json({ text: "影片裡的話" }));
    setCurrentVoice(AI);
    const transcribe = videoAsr(makeAi(AI))!;
    setCurrentVoice({ ...AI, freeMode: true });
    await expect(transcribe(WAV, new AbortController().signal)).rejects.toThrow(VIDEO_ASR_OFF);
    expect(calls).toHaveLength(0);
    const s = { ...AI, ...LOCAL_ASR } as Settings;
    setCurrentVoice(s);
    const custom = videoAsr(makeAi(s))!;
    setCurrentVoice({ ...s, freeMode: true });
    expect(await custom(WAV, new AbortController().signal)).toBe("影片裡的話");
  });

  it("等待中關掉「附上前後文」：逾時重送時不再附上（照當下的設定）", async () => {
    const s = { ...AI, ...LOCAL_ASR } as Settings;
    setCurrentVoice(s);
    const { calls } = hangingAsr();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const p = voiceAccess(makeAi(s)).transcribe!(WAV, new AbortController().signal, "舊的草稿");
    p.catch(() => undefined);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body.prompt).toBe("舊的草稿");
    setCurrentVoice({ ...s, asrContext: false }); // 送資料的對象沒變：不中止，等逾時重送
    await vi.advanceTimersByTimeAsync(20_000);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect("prompt" in calls[1].body).toBe(false);
  });
});

describe("第二輪複查：主 API 改了、429 重試", () => {
  const AI = { ...DEFAULT_SETTINGS, speechMode: "asr" } as Settings;
  function hangingAsr() {
    const signals: AbortSignal[] = [];
    const calls = routes((b, init) => {
      signals.push(init.signal!);
      return hang(b, init);
    });
    return { calls, signals };
  }

  it("網址留白（用上面的 AI 服務）辨識中換了主 API 網址：原請求中止，不會重送到新網址", async () => {
    setCurrentVoice(AI);
    const { calls, signals } = hangingAsr();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const settled = voiceAccess(makeAi(AI)).transcribe!(WAV, new AbortController().signal, "草稿").catch((e: Error) => e);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    setCurrentVoice({ ...AI, baseUrl: "https://other.example/v1", consentBaseUrl: "https://other.example/v1" });
    expect(signals[0].aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(((await settled) as Error).message).toBe(VOICE_REVOKED);
    expect(calls).toHaveLength(1);
  });

  it("第三輪複查：撤回主 API 的同意並儲存，送到一半的請求立刻中止（不等 20 秒）", async () => {
    const consented = { ...AI, aiConsent: true, consentBaseUrl: AI.baseUrl } as Settings;
    setCurrentVoice(consented);
    const { calls, signals } = hangingAsr();
    const p = voiceAccess(makeAi(consented)).transcribe!(WAV, new AbortController().signal, "草稿");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    setCurrentVoice({ ...consented, aiConsent: false });
    expect(signals[0].aborted).toBe(true);
    await expect(p).rejects.toThrow(VOICE_REVOKED);
    expect(calls).toHaveLength(1);
  });

  it("第三輪複查：第一次使用時才按同意（同意視窗）：照常送出，不被當成設定改了", async () => {
    setCurrentVoice(AI); // 還沒有同意
    const calls = routes(() => json({ text: "好" }));
    const ai = makeAi(AI);
    ai.connect = vi.fn(async (signal: AbortSignal) => {
      const s = { ...AI, aiConsent: true, consentBaseUrl: AI.baseUrl } as Settings;
      setCurrentVoice(s); // 同意視窗按了同意（App 立刻更新）
      return { settings: s, llm: { apiKey: "k", baseUrl: s.baseUrl, signal } };
    });
    expect(await voiceAccess(ai).transcribe!(WAV, new AbortController().signal)).toEqual({ text: "好" });
    expect(calls).toHaveLength(1);
  });

  it("換了主 API 的金鑰也一樣", async () => {
    setCurrentVoice(AI);
    const { calls, signals } = hangingAsr();
    const p = voiceAccess(makeAi(AI)).transcribe!(WAV, new AbortController().signal);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    setCurrentVoice({ ...AI, apiKey: "新的金鑰" });
    await expect(p).rejects.toThrow(VOICE_REVOKED);
    expect(signals[0].aborted).toBe(true);
  });

  it("撤回又同意（設定看起來一樣）：逾時後不重送", async () => {
    setCurrentVoice(AI);
    const { calls } = hangingAsr();
    let epoch = 0;
    const ai = makeAi(AI);
    ai.connect = vi.fn(async (signal: AbortSignal) => {
      const born = epoch;
      return { settings: AI, llm: { apiKey: "k", baseUrl: AI.baseUrl, signal, guard: () => { if (epoch !== born) throw new Error("AI 設定已變更或已撤回同意，已停止送出。"); } } };
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const settled = voiceAccess(ai).transcribe!(WAV, new AbortController().signal).catch((e: Error) => e);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    epoch++; // App 的 AI 存取版本號：撤回、重新同意
    await vi.advanceTimersByTimeAsync(20_000);
    expect(((await settled) as Error).message).toContain("AI 設定已變更或已撤回同意");
    expect(calls).toHaveLength(1);
  });

  it("主 API 回 429 時的重試：照當下的「附上前後文」決定附不附", async () => {
    setCurrentVoice(AI);
    let n = 0;
    const calls = routes(() => {
      if (n++ === 0) {
        setCurrentVoice({ ...AI, asrContext: false }); // 等待中關掉並儲存
        return json({ error: { message: "rate limited", code: 429 } }, 429);
      }
      return json({ text: "好" });
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const p = voiceAccess(makeAi(AI)).transcribe!(WAV, new AbortController().signal, "舊的草稿");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await p).toEqual({ text: "好" });
    expect(calls[0].body.prompt).toBe("舊的草稿");
    expect(calls).toHaveLength(2);
    expect("prompt" in calls[1].body).toBe(false);
  });

  it("主 API 回 429 時的重試：已經改成瀏覽器內建就不送", async () => {
    setCurrentVoice(AI);
    const calls = routes(() => {
      setCurrentVoice({ ...AI, speechMode: "browser" });
      return json({ error: { message: "busy", code: 503 } }, 503);
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const settled = voiceAccess(makeAi(AI)).transcribe!(WAV, new AbortController().signal).catch((e: Error) => e);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(((await settled) as Error).message).toBe(VOICE_MODE_CHANGED);
    expect(calls).toHaveLength(1);
  });
});

describe("錄音流程：校稿的提醒和文字一起回來", () => {
  it("文字照樣放進來，再顯示提醒", async () => {
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } });
    vi.stubGlobal(
      "MediaRecorder",
      class {
        state = "inactive";
        mimeType = "";
        ondataavailable: ((e: { data: Blob }) => void) | null = null;
        onstop: (() => void) | null = null;
        start() {
          this.state = "recording";
        }
        stop() {
          this.state = "inactive";
          this.ondataavailable?.({ data: new Blob([new Uint8Array([1])]) });
          this.onstop?.();
        }
      },
    );
    const order: string[] = [];
    const s = await startAsrSpeech(
      { onText: (t) => order.push(`text:${t}`), onNotice: (t) => order.push(`notice:${t}`), onEnd: vi.fn(), onError: vi.fn() },
      async () => ({ text: "承氣", notice: "校稿沒有完成" }),
      async () => new Uint8Array(44),
    );
    s!.stop();
    await vi.waitFor(() => expect(order).toEqual(["text:承氣", "notice:校稿沒有完成"]));
  });
});
