/**
 * 朗讀 API 的測試（SPEC §11.6、§12.6，2026-11-25 定案）：朗讀 API 要先按「測試」通過，才能用朗讀相關的功能
 * （訊息朗讀、動畫旁白）。網址、模型、金鑰、聲音（主要與對話的）改了要重新測試；語氣指示、同意不算（不影響連不連得上）。
 *
 * 測試：每個挑選的聲音唸一句範例、量每秒唸幾字（扣掉停頓）；有對齊服務（或另外的語音辨識服務）時也送去取逐字時間。
 * 結果存在設定（ttsTest，JSON）；只記雜湊，不記金鑰。
 */
import { alignConfig, asrCustomConfig, ttsCastVoices, ttsUsesAiService, voiceServiceConsented, type Settings } from "./settings";
import { fetchSpeech, listSpeechVoices, type SpeechApiConfig } from "./tts";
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
  const voices: TtsTestResult["voices"] = [];
  let timing: TimingSource = "volume";
  let timingNote: string | undefined;
  for (const v of ttsCastVoices(s)) {
    const cfg: SpeechApiConfig = { baseUrl: e.baseUrl, apiKey: e.apiKey, model: s.ttsModel.trim(), voice: v.voice, instructions: s.ttsInstructions };
    let pcm: Pcm;
    try {
      pcm = await speechToPcm(await fetchSpeech(cfg, TTS_TEST_SAMPLE, { signal: opts.signal }));
    } catch (err) {
      if ((err as Error).name === "AbortError") throw err;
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
        if ((err as Error).name === "AbortError") throw err;
        timingNote = `對齊服務：${(err as Error).message}`;
      }
    } else if (align) timingNote = "對齊服務不是本機的服務，還沒有同意";
    if (!chars.length && asr && voiceServiceConsented(asr.baseUrl, s.asrConsentUrl)) {
      try {
        chars = charTimes(TTS_TEST_SAMPLE, (await requestAsrWords(asr, wav, { signal: opts.signal })).words);
        if (chars.length && timing !== "align") timing = "asr";
      } catch (err) {
        if ((err as Error).name === "AbortError") throw err;
        timingNote = [timingNote, `語音辨識服務：${(err as Error).message}`].filter(Boolean).join("；");
      }
    }
    const speaking = speakingSeconds(pcm, chars);
    voices.push({ voice: v.voice, cps: speaking > 0 ? Math.round((spokenLength(TTS_TEST_SAMPLE) / speaking) * 10) / 10 : 0, seconds: Math.round(pcmSeconds(pcm) * 100) / 100 });
  }
  let list: string[] | undefined;
  try {
    list = await listSpeechVoices(e.baseUrl, s.ttsModel.trim(), e.apiKey);
  } catch {
    list = undefined;
  }
  return { key: ttsTestKey(s), at: Date.now(), voices, list, timing, timingNote };
}

/** 測試結果的說明（設定頁顯示） */
export function describeTtsTest(r: TtsTestResult): string {
  const rates = r.voices.map((v) => `「${v.voice || "預設的聲音"}」每秒 ${v.cps} 字`).join("、");
  const timing = r.timing === "align" ? "逐字時間用對齊服務" : r.timing === "asr" ? "逐字時間用語音辨識服務" : "沒有逐字時間（照音量處理）";
  return `測試通過：${rates}；${timing}${r.timingNote ? `（${r.timingNote}）` : ""}。`;
}
