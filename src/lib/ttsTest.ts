// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 朗讀 API 的測試（SPEC §11.6、§12.6，2026-11-25 定案）：朗讀 API 要先按「測試」通過，才能用朗讀相關的功能
 * （訊息朗讀、動畫旁白）。網址、模型、金鑰、聲音（主要與對話的）改了要重新測試；語氣指示、同意、語速不算（不影響連不連得上；
 * 語速照現在的設定送，每秒字數照比例換算。OpenRouter 還沒確認模型有沒有語速功能時例外：照測試時的語速，改了要重測）。
 *
 * 測試：每個挑選的聲音唸一句範例、量每秒唸幾字（扣掉停頓）；有對齊服務（或另外的語音辨識服務）時也送去取逐字時間。
 * 結果存在設定（ttsTest，JSON）；只記雜湊，不記金鑰。
 */
import { alignConfig, asrCustomConfig, ttsCastVoices, ttsRate, ttsUsesAiService, voiceServiceConsented, type Settings } from "./settings";
import { fetchSpeech, isOpenRouter, speechModelInfo, speedFor, type SpeechApiConfig, type SpeedRange } from "./tts";
import { pcmToWavFile, pcmSeconds, speechToPcm, voicedSpans, type Pcm } from "../narration/audio";
import { charTimes, requestAlignment, requestAsrWords, type CharTime } from "../narration/words";

/** 測試唸的句子（不用學習資料） */
export const TTS_TEST_SAMPLE = "你好，我是你的 AI 家教。光合作用分成光反應和碳反應。";

/** 逐字時間從哪裡來：對齊服務、語音辨識服務、或只能照音量 */
export type TimingSource = "align" | "asr" | "volume";

export interface TtsTestResult {
  /** 測試時的設定（雜湊）；和現在的不一樣就不算數 */
  key: string;
  /** 測試的時間（ms） */
  at: number;
  /** 每個聲音每秒唸幾字（扣掉停頓）、範例的長度（秒） */
  voices: Array<{ voice: string; cps: number; seconds: number }>;
  /** 服務的聲音清單（讀不到時沒有） */
  list?: string[];
  /** 逐字時間從哪裡來；對齊或辨識失敗時記下原因 */
  timing: TimingSource;
  timingNote?: string;
  /**
   * 測試時的語速（沒有＝1）。改了語速不用重測：給 AI 的每秒字數照「現在實際用的語速 ÷ 測試時的語速」換算（2026-11-28；
   * 自己架的 Qwen3-TTS 是產生後用 ffmpeg 變速，長度照比例變）。OpenRouter 還沒確認語速功能時例外：照這個語速，改了要重測（見 speedUnconfirmed）
   */
  speed?: number;
  /**
   * 這個模型的語速功能（OpenRouter 的模型資料；2026-11-28 subagent P2）：null＝模型資料寫了支援的參數、但沒有語速（例如預設的
   * Gemini 朗讀：送了會被忽略），朗讀 API 照 1× 唸；有範圍時限制在範圍內；{}＝有語速、沒寫範圍，照設定送。
   * 沒有：自己架的服務照設定送；OpenRouter（讀不到模型資料、舊的測試結果）照測試時的語速（另一個 AI 複查 P2，見 ttsApiSpeed）
   */
  speedRange?: SpeedRange | null;
  /** 測試時的服務與模型（雜湊）：重測時暫時讀不到模型資料，同一個服務、同一個模型上次讀到的照用（另一個 AI 複查 P2） */
  modelKey?: string;
}

/** 測試時的語速（沒有記＝1×：舊的測試結果還沒有送語速） */
export const testedSpeed = (r: TtsTestResult): number => (Number.isFinite(r.speed) && r.speed! > 0 ? r.speed! : 1);

/**
 * OpenRouter 還沒確認這個模型有沒有語速功能（測試時讀不到模型資料、模型資料沒寫支援的參數、舊的測試結果）：
 * 送了語速可能被默默忽略，照新語速換算的每秒字數會讓旁白太擠，所以照測試時的語速，改了語速要重測（另一個 AI 複查 P2）。
 * 自己架的服務不算（模型資料本來就不寫語速；不收時會出錯、有提示）
 */
export function speedUnconfirmed(r: TtsTestResult, s: Settings): boolean {
  return r.speedRange === undefined && isOpenRouter(ttsEndpoint(s).baseUrl);
}

/**
 * 這個服務、這個模型已知的語速功能：測試通過時照測試的結果；換了聲音、金鑰還沒重測時，同一個服務、同一個模型上次測試讀到的照用
 * （另一個 AI 複查 P3：換了聲音先試聽是常用的操作，原本照設定送、超出範圍，服務回 422）；不知道時 undefined
 */
export function knownSpeedRange(s: Settings): SpeedRange | null | undefined {
  const r = parseTtsTest(s);
  return r && (ttsReady(s) || r.modelKey === ttsModelKey(s)) ? r.speedRange : undefined;
}

/**
 * 朗讀 API 實際用的語速：設定的語速，照讀到的模型資料調整（沒有語速功能 1×、有範圍時限制在範圍內，見 knownSpeedRange）；
 * OpenRouter 還沒確認語速功能時照測試時的語速；都不知道照設定
 */
export function ttsApiSpeed(s: Settings): number {
  const r = ttsReady(s) ? parseTtsTest(s) : null;
  if (r && speedUnconfirmed(r, s)) return testedSpeed(r);
  return speedFor(ttsRate(s), knownSpeedRange(s));
}

/** 53 位元的雜湊（cyrb53）：比對設定有沒有改（不會把金鑰寫進設定）；也算位元組的（旁白聲音檔的指紋） */
export function hash53(text: string | Uint8Array): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = typeof text === "string" ? text.charCodeAt(i) : text[i];
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** 朗讀 API 實際送去的網址與金鑰（網址空白＝上面的 AI 服務） */
export function ttsEndpoint(s: Settings): { baseUrl: string; apiKey?: string; aiService: boolean } {
  const aiService = ttsUsesAiService(s);
  return aiService ? { baseUrl: s.baseUrl, apiKey: s.apiKey || undefined, aiService } : { baseUrl: (s.ttsUrl ?? "").trim(), apiKey: s.ttsKey || undefined, aiService };
}

/** 測試要對得上的設定：網址、金鑰、模型、聲音（主要與對話的） */
export function ttsTestKey(s: Settings): string {
  const e = ttsEndpoint(s);
  return hash53(JSON.stringify([e.aiService ? "ai" : "custom", e.baseUrl.trim().replace(/\/+$/, ""), e.apiKey ?? "", (s.ttsModel ?? "").trim(), ttsCastVoices(s).map((v) => v.voice)]));
}

/** 服務與模型（模型的語速功能、聲音清單照這個記）：網址、模型 */
export function ttsModelKey(s: Settings): string {
  return hash53(JSON.stringify([ttsEndpoint(s).baseUrl.trim().replace(/\/+$/, ""), (s.ttsModel ?? "").trim()]));
}

/** 設定裡存的測試結果（壞掉的當成沒有） */
export function parseTtsTest(s: Settings): TtsTestResult | null {
  try {
    const r = JSON.parse(s.ttsTest || "null") as TtsTestResult | null;
    return r && typeof r.key === "string" && Array.isArray(r.voices) ? r : null;
  } catch {
    return null;
  }
}

/** 現在的設定測試過、通過了嗎（系統語音不用測試） */
export function ttsReady(s: Settings): boolean {
  if (s.ttsService !== "api") return true;
  return parseTtsTest(s)?.key === ttsTestKey(s);
}

/** 免費模式、朗讀 API 用上面的 AI 服務時的說明（SPEC §16.3） */
export const TTS_FREE_MODE = "免費模式沒有免費的朗讀模型：用上面的 AI 服務的朗讀 API 停用，先用系統語音；要配音請到「設定」改用自己架的朗讀服務，或換成付費模型。";

/** 還沒測試時的說明 */
export const TTS_NOT_TESTED = "朗讀 API 要先到「設定」→「🎤 語音與影片」按「測試」，通過之後才能用（網址、模型、金鑰、聲音改了要重新測試）。";

/** 句中超過這個長度的停頓，只算這麼長（和旁白整理時一樣，SPEC §11.6） */
export const PAUSE_CAP = 0.35;

/** 說話的時間（扣掉頭尾與長停頓）：照逐字時間，沒有時照音量 */
export function speakingSeconds(pcm: Pcm, chars: CharTime[]): number {
  const spans: Array<[number, number]> = chars.length ? chars.map((c) => [c.start, c.end]) : voicedSpans(pcm);
  if (!spans.length) return 0;
  let total = spans[spans.length - 1][1] - spans[0][0];
  for (let i = 1; i < spans.length; i++) total -= Math.max(0, spans[i][0] - spans[i - 1][1] - PAUSE_CAP);
  return Math.max(0, total);
}

/** 原稿有幾個要唸的字（標點、空白不算） */
export const spokenLength = (text: string): number => [...text].filter((c) => /[\p{L}\p{N}]/u.test(c)).length;

/**
 * 跑一次測試。用上面的 AI 服務時送一句範例（和試聽一樣，不用學習資料）；另外的服務不是本機時要先同意。
 * 失敗時丟出說明（Error）
 */
export async function runTtsTest(s: Settings, opts: { signal?: AbortSignal } = {}): Promise<TtsTestResult> {
  const e = ttsEndpoint(s);
  if (!e.baseUrl) throw new Error("請先填朗讀服務的網址。");
  if (!(s.ttsModel ?? "").trim()) throw new Error("請先填模型。");
  if (!e.aiService && !voiceServiceConsented(e.baseUrl, s.ttsConsentUrl)) throw new Error("朗讀服務不是本機的服務：請先勾選同意。");
  const align = alignConfig(s);
  const asr = asrCustomConfig(s);
  // 停止、或 2 分鐘逾時：丟出中止的原因（逾時是 TimeoutError，設定頁顯示「2 分鐘沒有完成」），不當成讀不到、服務出錯
  // （subagent 複查：原本只認 AbortError，逾時被當成讀不到模型資料，接著送朗讀、顯示「連不上」）
  const throwIfStopped = (err: unknown) => {
    if (opts.signal?.aborted) throw opts.signal.reason ?? err;
    if ((err as Error).name === "AbortError") throw err;
  };
  const voices: TtsTestResult["voices"] = [];
  let timing: TimingSource = "volume";
  let timingNote: string | undefined;
  // 先讀模型資料（聲音清單、OpenRouter 的語速範圍）：照它決定這次送的語速（沒有語速功能的模型不送；2026-11-28 subagent P2）。讀不到照設定
  const modelKey = ttsModelKey(s);
  let info: { voices?: string[]; speed?: SpeedRange | null } | undefined;
  try {
    // 帶著測試的中止訊號：服務接了連線卻不回應時，2 分鐘逾時、關掉設定視窗照樣停得下來（subagent 複查 P3）
    info = await speechModelInfo(e.baseUrl, s.ttsModel.trim(), e.apiKey, opts.signal);
  } catch (err) {
    throwIfStopped(err);
    // 暫時讀不到（例如 503）：同一個服務、同一個模型上次讀到的照用，已知的「沒有語速功能」不會被蓋掉（另一個 AI 複查 P2）
    const prev = parseTtsTest(s);
    info = prev?.modelKey === modelKey ? { voices: prev.list, ...(prev.speedRange !== undefined ? { speed: prev.speedRange } : {}) } : undefined;
  }
  const speed = speedFor(ttsRate(s), info?.speed);
  for (const v of ttsCastVoices(s)) {
    const cfg: SpeechApiConfig = { baseUrl: e.baseUrl, apiKey: e.apiKey, model: s.ttsModel.trim(), voice: v.voice, instructions: s.ttsInstructions, speed };
    let pcm: Pcm;
    try {
      pcm = await speechToPcm(await fetchSpeech(cfg, TTS_TEST_SAMPLE, { signal: opts.signal }));
    } catch (err) {
      throwIfStopped(err);
      throw new Error(`聲音「${v.voice || "預設"}」：${(err as Error).message}`);
    }
    if (!pcm.data.length) throw new Error(`聲音「${v.voice || "預設"}」沒有回傳聲音。`);
    // 逐字時間：對齊服務優先，再來是另外的語音辨識服務（上面的 AI 服務不給逐字時間）；失敗時照音量，記下原因
    let chars: CharTime[] = [];
    const wav = pcmToWavFile(pcm);
    if (align && voiceServiceConsented(align.baseUrl, s.alignConsentUrl)) {
      try {
        chars = charTimes(TTS_TEST_SAMPLE, await requestAlignment(align, wav, TTS_TEST_SAMPLE, { signal: opts.signal }));
        if (chars.length) timing = "align";
      } catch (err) {
        throwIfStopped(err);
        timingNote = `對齊服務：${(err as Error).message}`;
      }
    } else if (align) timingNote = "對齊服務不是本機的服務，還沒有同意";
    if (!chars.length && asr && voiceServiceConsented(asr.baseUrl, s.asrConsentUrl)) {
      try {
        chars = charTimes(TTS_TEST_SAMPLE, (await requestAsrWords(asr, wav, { signal: opts.signal })).words);
        if (chars.length && timing !== "align") timing = "asr";
      } catch (err) {
        throwIfStopped(err);
        timingNote = [timingNote, `語音辨識服務：${(err as Error).message}`].filter(Boolean).join("；");
      }
    }
    const speaking = speakingSeconds(pcm, chars);
    voices.push({ voice: v.voice, cps: speaking > 0 ? Math.round((spokenLength(TTS_TEST_SAMPLE) / speaking) * 10) / 10 : 0, seconds: Math.round(pcmSeconds(pcm) * 100) / 100 });
  }
  return { key: ttsTestKey(s), at: Date.now(), voices, list: info?.voices, timing, timingNote, speed, ...(info && info.speed !== undefined ? { speedRange: info.speed } : {}), modelKey };
}

/** 這個聲音現在的每秒字數：測試量到的，照現在實際用的語速換算（四捨五入到小數一位）；沒測過這個聲音時 undefined */
export function currentCps(r: TtsTestResult | null, voice: string, s: Settings): number | undefined {
  const cps = r?.voices.find((x) => x.voice === voice)?.cps;
  if (!cps) return undefined;
  return Math.round(((cps * ttsApiSpeed(s)) / testedSpeed(r!)) * 10) / 10;
}

/** OpenRouter 還沒確認語速功能時的說明（測試結果、設定頁的語速選單下面） */
export const SPEED_UNCONFIRMED = "還沒確認這個模型的語速功能（測試時讀不到 OpenRouter 的模型資料，或是舊的測試結果）";

/** 測試結果的說明（設定頁顯示） */
export function describeTtsTest(r: TtsTestResult, s: Settings): string {
  const rates = r.voices.map((v) => `「${v.voice || "預設的聲音"}」每秒 ${v.cps} 字`).join("、");
  const timing = r.timing === "align" ? "逐字時間用對齊服務" : r.timing === "asr" ? "逐字時間用語音辨識服務" : "沒有逐字時間（照音量處理）";
  // 量的時候的語速、模型的語速功能（2026-11-28：改了語速之後，這裡的數字是測試時的，給 AI 的照比例換算）
  const unconfirmed = speedUnconfirmed(r, s);
  const measured = r.speed !== undefined ? `每秒字數照 ${r.speed}× 量的${unconfirmed ? "" : "（改了語速不用重測，給 AI 的照比例換算）"}。` : "";
  const sr = r.speedRange;
  const range =
    sr === null
      ? "這個模型沒有語速功能：朗讀 API 照 1× 唸（系統語音照設定的語速）。"
      : sr?.min !== undefined && sr.max !== undefined
        ? `這個模型的語速 ${sr.min}～${sr.max}×，超出時照最接近的。`
        : unconfirmed
          ? `${SPEED_UNCONFIRMED}：朗讀 API 照 ${testedSpeed(r)}× 唸，改了語速要重新測試。`
          : "";
  return `測試通過：${rates}；${timing}${r.timingNote ? `（${r.timingNote}）` : ""}。${measured}${range}`;
}
