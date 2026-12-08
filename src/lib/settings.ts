// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 使用者設定（存在這台裝置的 localStorage）。
 * 金鑰由玩家自己提供（BYOK），只存在本機，請求直接送到玩家設定的 API（預設 OpenRouter），不經過我們的伺服器。
 */
import { defaultQueryPrefix, isLocalUrl, SEMANTIC_DEFAULTS, type SemanticConfig } from "../agent/semantic";
import { RERANK_DEFAULTS, RERANK_RANGE, type RerankConfig } from "../agent/rerank";
import type { VoiceServiceConfig } from "../agent/voiceServices";
import { DEFAULT_FONT_SIZE, DEFAULT_THEME, type FontSize, type ThemeId } from "./theme";
import { clampLimit, DEFAULT_ROUND_LIMITS, type RoundLimits } from "../agent/roundLimits";

export type ToolProtocol = "auto" | "native" | "json";
export type ImageFormat = "openrouter" | "openai";

export interface Settings {
  apiKey: string;
  baseUrl: string;
  agentModel: string;
  /** 產圖模型（設定「🖼 圖片與動畫」；空白＝不使用 AI 產圖） */
  imageModel: string;
  /**
   * 產圖服務（2026-11-26 使用者定案，比照語音辨識、朗讀）：網址空白（或和上面的 AI 服務一樣）＝用上面的 AI 服務，
   * 沿用它的金鑰與同意；填別的網址＝另外的服務，用 imageKey，不是本機時要另外同意（imageConsentUrl）
   */
  imageUrl: string;
  imageKey: string;
  imageConsentUrl?: string;
  /** 產圖請求的格式：OpenRouter（chat/completions＋modalities）或 OpenAI（images/generations、images/edits） */
  imageFormat: ImageFormat;
  /** 每一輪的次數上限（1～50）：畫圖（圖形、化學式、標籤）、AI 產圖（產圖、微調）、動畫 */
  drawLimit: number;
  imageLimit: number;
  animLimit: number;
  /** 各角色的模型（SPEC §16.1）；空白 = 用家教 agent 的模型 */
  redPenModel: string;
  assessModel: string;
  coverageModel: string;
  quizModel: string;
  reviewModel: string;
  /** 學習總導師（SPEC §12.5） */
  mentorModel: string;
  /** AI 每次讀取資料的字數上限（總導師的資料、對話附件；超過就截斷並註明；模型更強時可以拉高） */
  readLimit: number;
  /** 上下文壓縮門檻（token，SPEC §12.8）：有效門檻 = min(這個值, 模型上下文長度 × 80%) */
  contextLimit: number;
  /** 每次回應最多幾個 token（SPEC §12.8）：所有語言模型的呼叫共用；實際送出的見 agent/context.ts 的 outputTokens */
  maxTokens: number;
  /** Python 資料分析（SPEC §12.9）：每次執行的時間上限（秒） */
  pythonTimeout: number;
  /** Python 資料分析：每輪對話最多執行幾次 */
  pythonMaxRuns: number;
  /** 語音輸入（SPEC §12.6）：browser = 瀏覽器內建（免費、即時）；asr = 錄音後送 AI 語音辨識模型 */
  speechMode: "browser" | "asr";
  /**
   * 語音辨識服務（SPEC §12.6，2026-11-24 合併成一組）：OpenRouter 的 /audio/transcriptions 格式。
   * 網址空白（或和上面的 AI 服務一樣）＝用上面的 AI 服務，沿用它的金鑰與同意；有填就是另外的服務（例如自己架的 Qwen3-ASR）
   */
  asrUrl: string;
  /** 語音辨識模型；空白用 qwen/qwen3-asr-1.7b */
  asrModel: string;
  /** 另外的語音辨識服務的金鑰（選填，網址有填時才用；上面的金鑰不會送到別的網址）：桌面版存在系統的安全儲存，不寫進設定 */
  asrKey: string;
  /** 同意把錄音與前後文送去辨識的外部服務網址（本機不用同意） */
  asrConsentUrl?: string;
  /** 語音輸入時附上前後文（白板插入位置前後的字、最近兩輪對話），幫助辨識專有名詞；模型不支援時沒有影響 */
  asrContext: boolean;
  /** 朗讀 AI 的回覆（SPEC §12.6，2026-11-25）：system = 系統語音（免費）；api = OpenAI／OpenRouter 相容的 /audio/speech */
  ttsService: "system" | "api";
  /** 系統語音的名字（空白＝自動挑中文（台灣）的，微軟的線上自然語音優先） */
  ttsSystemVoice: string;
  /** 語速（0.5～2；系統語音與朗讀 API 共用，2026-11-28） */
  ttsRate: number;
  /** 朗讀 API：網址空白（或和上面的 AI 服務一樣）＝用上面的 AI 服務，沿用它的金鑰與同意 */
  ttsUrl: string;
  ttsModel: string;
  ttsVoice: string;
  /** 語氣指示（選填，例如「溫和清楚，適合教學」） */
  ttsInstructions: string;
  /** 另外的朗讀服務的金鑰（網址有填時才用；上面的金鑰不會送到別的網址）：桌面版存在系統的安全儲存 */
  ttsKey: string;
  /** 同意把要朗讀的文字送到的外部服務網址（本機不用同意） */
  ttsConsentUrl?: string;
  /** 主要聲音（旁白）的描述（選填；做動畫對話時給 AI 分配角色用，SPEC §11.6） */
  ttsVoiceNote: string;
  /** 動畫對話用的第 2、3 個聲音與描述（朗讀 API；空白＝不用） */
  ttsVoice2: string;
  ttsVoice2Note: string;
  ttsVoice3: string;
  ttsVoice3Note: string;
  /** 動畫對話用的第 2、3 個系統語音（空白＝不用；只有一個聲音時各角色用不同的音高） */
  ttsSystemVoice2: string;
  ttsSystemVoice3: string;
  /** 朗讀 API 的測試結果（JSON，lib/ttsTest.ts 的 TtsTestResult）；網址、模型、金鑰、聲音改了就不算數（SPEC §11.6） */
  ttsTest: string;
  /** 對齊服務（強制對齊：聲音＋原稿 → 逐字時間，SPEC §11.6）；空白＝用語音辨識服務的逐字時間 */
  alignUrl: string;
  alignModel: string;
  /** 同意把旁白的聲音與原稿送到的外部對齊服務網址（本機不用同意） */
  alignConsentUrl?: string;
  /** LLM 校稿（預設關閉）：AI 語音辨識的結果再請 LLM 參考前後文修正聽錯的字；OpenAI 相容的 /chat/completions */
  proofEnabled: boolean;
  proofUrl: string;
  proofModel: string;
  /** 校稿服務的金鑰（選填）：桌面版存在系統的安全儲存，不寫進設定 */
  proofKey: string;
  /** 同意把前後文與辨識結果送去校稿的外部服務網址（本機不用同意） */
  proofConsentUrl?: string;
  /**
   * AI 看影片（SPEC §9.2）：frames = 在本機截圖、附上字幕（所有能讀圖的模型）；
   * native = 直接看影片：一次最多 60 秒，整支在 60 秒、20 MB 以內送原檔，其他的錄下那一段；模型不能看影片時改用截圖（SPEC §9.2）
   */
  videoInput: "frames" | "native";
  /** AI 看影片時，沒有字幕就用語音辨識模型把那一段的聲音轉成文字 */
  videoAsr: boolean;
  /** 嚴格模式（SPEC §12.4）：家教寫上白板前先送內容審查員 */
  strictMode: boolean;
  /** 免費模式（SPEC §16.3）：用「使用免費模型」套用的整組免費模型 */
  freeMode: boolean;
  protocol: ToolProtocol;
  maxSteps: number;
  /** 已同意把內容送給 consentBaseUrl 這個 AI 服務 */
  aiConsent: boolean;
  /** 同意時的 API 網址；換了網址就要重新同意 */
  consentBaseUrl?: string;
  /** 允許用化合物名稱查 PubChem（只送出名稱） */
  pubchem: boolean;
  /** 語意搜尋（SPEC §12.8），預設關閉 */
  semanticEnabled: boolean;
  /** 向量服務（OpenAI 相容的 /embeddings；預設本機的 LM Studio） */
  semanticUrl: string;
  semanticModel: string;
  /** 向量服務的金鑰（選填）：桌面版存在系統的安全儲存，不寫進設定 */
  semanticKey: string;
  /** 每段長度（字）、重疊（字）、最相近的幾段 */
  semanticChunk: number;
  semanticOverlap: number;
  semanticTopK: number;
  /** 查詢前綴；沒有設定（undefined）時依模型自動決定 */
  semanticPrefix?: string;
  /** 同意把資料送去算向量的外部服務網址（本機不用同意） */
  semanticConsentUrl?: string;
  /** LLM Rerank（SPEC §12.8），預設關閉：OpenAI 相容的 /chat/completions */
  rerankEnabled: boolean;
  rerankUrl: string;
  rerankModel: string;
  /** Rerank 服務的金鑰（選填）：桌面版存在系統的安全儲存，不寫進設定 */
  rerankKey: string;
  /** Rerank 數量（先照向量相似度取幾段來打分；要大於匯入片段數量）、並行數 */
  rerankCount: number;
  rerankConcurrency: number;
  /** 同意把問題與片段送去打分的外部服務網址（本機不用同意） */
  rerankConsentUrl?: string;
  /** 休息提醒（SPEC §7.4）：App 畫面看得到的時間累計到 breakInterval 分鐘，就跳出休息畫面（休息 breakLength 分鐘） */
  breakEnabled: boolean;
  breakInterval: number;
  breakLength: number;
  /** 外觀（SPEC §7.5）：色調（lib/theme.ts 的 THEMES；不認得的當作預設）與字體大小（小／中／大） */
  theme: ThemeId;
  fontSize: FontSize;
}

export const DEFAULT_SETTINGS: Settings = {
  apiKey: "",
  baseUrl: "https://openrouter.ai/api/v1",
  agentModel: "deepseek/deepseek-v4.1-flash-1017",
  imageModel: "bytedance-seed/seedream-5-0-flash",
  imageUrl: "",
  imageKey: "",
  imageFormat: "openrouter",
  drawLimit: DEFAULT_ROUND_LIMITS.draw,
  imageLimit: DEFAULT_ROUND_LIMITS.image,
  animLimit: DEFAULT_ROUND_LIMITS.anim,
  redPenModel: "",
  assessModel: "",
  coverageModel: "",
  quizModel: "",
  reviewModel: "",
  mentorModel: "",
  readLimit: 12000,
  contextLimit: 128000,
  maxTokens: 25000,
  pythonTimeout: 60,
  pythonMaxRuns: 8,
  speechMode: "browser",
  asrUrl: "",
  asrModel: "qwen/qwen3-asr-1.7b",
  asrKey: "",
  asrContext: true,
  ttsService: "system",
  ttsSystemVoice: "",
  ttsRate: 1,
  ttsUrl: "",
  ttsModel: "google/gemini-3.8-flash-lite-tts",
  ttsVoice: "Kore",
  ttsInstructions: "",
  ttsKey: "",
  ttsVoiceNote: "",
  ttsVoice2: "",
  ttsVoice2Note: "",
  ttsVoice3: "",
  ttsVoice3Note: "",
  ttsSystemVoice2: "",
  ttsSystemVoice3: "",
  ttsTest: "",
  alignUrl: "",
  alignModel: "",
  proofEnabled: false,
  proofUrl: SEMANTIC_DEFAULTS.baseUrl,
  proofModel: "",
  proofKey: "",
  videoInput: "frames",
  videoAsr: true,
  strictMode: false,
  freeMode: false,
  protocol: "auto",
  maxSteps: 10,
  aiConsent: false,
  pubchem: true,
  semanticEnabled: false,
  semanticUrl: SEMANTIC_DEFAULTS.baseUrl,
  semanticModel: "",
  semanticKey: "",
  semanticChunk: SEMANTIC_DEFAULTS.chunkChars,
  semanticOverlap: SEMANTIC_DEFAULTS.overlapChars,
  semanticTopK: SEMANTIC_DEFAULTS.topK,
  rerankEnabled: false,
  rerankUrl: SEMANTIC_DEFAULTS.baseUrl,
  rerankModel: "",
  rerankKey: "",
  rerankCount: RERANK_DEFAULTS.count,
  rerankConcurrency: RERANK_DEFAULTS.concurrency,
  breakEnabled: true,
  breakInterval: 45,
  breakLength: 10,
  theme: DEFAULT_THEME,
  fontSize: DEFAULT_FONT_SIZE,
};

/** 休息提醒的範圍（分鐘）：每隔 15～120 分鐘提醒一次，休息 3～30 分鐘 */
export const BREAK_RANGE = { interval: { min: 15, max: 120 }, length: { min: 3, max: 30 } } as const;

/** 休息提醒的設定（分鐘，超出範圍的調回範圍內）；關閉時回傳 null */
export function breakConfig(s: Settings): { intervalMin: number; lengthMin: number } | null {
  if (s.breakEnabled === false) return null;
  const clamp = (v: unknown, r: { min: number; max: number }, d: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.min(r.max, Math.max(r.min, Math.round(n))) : d;
  };
  return {
    intervalMin: clamp(s.breakInterval, BREAK_RANGE.interval, DEFAULT_SETTINGS.breakInterval),
    lengthMin: clamp(s.breakLength, BREAK_RANGE.length, DEFAULT_SETTINGS.breakLength),
  };
}

/** 家教 agent 每輪最多幾步：3～50（步驟越多，一輪越久、費用越高） */
/** 每一輪畫圖、AI 產圖、動畫的次數上限（設定的值收進 1～50；沒填用預設 4、4、10） */
export function roundLimits(s: Pick<Settings, "drawLimit" | "imageLimit" | "animLimit">): RoundLimits {
  return {
    draw: clampLimit(s.drawLimit, DEFAULT_ROUND_LIMITS.draw),
    image: clampLimit(s.imageLimit, DEFAULT_ROUND_LIMITS.image),
    anim: clampLimit(s.animLimit, DEFAULT_ROUND_LIMITS.anim),
  };
}

export const MAX_STEPS_RANGE = { min: 3, max: 50 } as const;
export function maxSteps(s: Settings): number {
  const n = Number(s.maxSteps);
  return Number.isFinite(n) && n > 0 ? Math.min(MAX_STEPS_RANGE.max, Math.max(MAX_STEPS_RANGE.min, Math.round(n))) : DEFAULT_SETTINGS.maxSteps;
}

/** 語意搜尋的範圍限制 */
export const SEMANTIC_RANGE = { chunk: { min: 100, max: 4000 }, topK: { min: 1, max: 50 } } as const;

/**
 * 語意搜尋的設定（SPEC §12.8）：沒有開啟、沒有模型，或外部服務還沒同意時回傳 null。
 * 本機的網址（127.0.0.1、localhost、::1）不用另外同意。
 */
export function semanticConfig(s: Settings): SemanticConfig | null {
  const url = (s.semanticUrl ?? "").trim();
  const model = (s.semanticModel ?? "").trim();
  if (!s.semanticEnabled || !url || !model) return null;
  if (!isLocalUrl(url) && s.semanticConsentUrl !== url) return null;
  const clamp = (v: unknown, lo: number, hi: number, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : d);
  const chunkChars = clamp(s.semanticChunk, SEMANTIC_RANGE.chunk.min, SEMANTIC_RANGE.chunk.max, SEMANTIC_DEFAULTS.chunkChars);
  const topK = semanticTopK(s);
  const rerank = rerankConfig(s);
  return {
    baseUrl: url,
    model,
    apiKey: s.semanticKey || undefined,
    chunkChars,
    overlapChars: Math.min(Math.floor(chunkChars / 2), Math.max(0, Math.round(Number(s.semanticOverlap) || 0))),
    topK,
    queryPrefix: s.semanticPrefix ?? defaultQueryPrefix(model),
    ...(rerank ? { rerank } : {}),
  };
}

/** Rerank 數量：至少「匯入片段數量 + 1」，最多 100 */
export function rerankCount(s: Pick<Settings, "rerankCount" | "semanticTopK">): number {
  const topK = semanticTopK(s);
  const n = Number(s.rerankCount);
  const v = Number.isFinite(n) && n > 0 ? Math.round(n) : RERANK_DEFAULTS.count;
  return Math.min(RERANK_RANGE.count.max, Math.max(topK + 1, v));
}

/** 並行數：1～20 */
export function rerankConcurrency(s: Pick<Settings, "rerankConcurrency">): number {
  const n = Number(s.rerankConcurrency);
  return Number.isFinite(n) && n > 0 ? Math.min(RERANK_RANGE.concurrency.max, Math.max(RERANK_RANGE.concurrency.min, Math.round(n))) : RERANK_DEFAULTS.concurrency;
}

/** 匯入片段數量（原本的 top-k）：1～50 */
export function semanticTopK(s: Pick<Settings, "semanticTopK">): number {
  const n = Number(s.semanticTopK);
  return Number.isFinite(n) && n > 0 ? Math.min(SEMANTIC_RANGE.topK.max, Math.max(SEMANTIC_RANGE.topK.min, Math.round(n))) : SEMANTIC_DEFAULTS.topK;
}

/** LLM Rerank 的設定：沒有開啟、沒有模型，或外部服務還沒同意時 null */
export function rerankConfig(s: Settings): RerankConfig | null {
  const url = (s.rerankUrl ?? "").trim();
  const model = (s.rerankModel ?? "").trim();
  if (!s.rerankEnabled || !url || !model) return null;
  if (!isLocalUrl(url) && s.rerankConsentUrl !== url) return null;
  return { baseUrl: url, model, apiKey: s.rerankKey || undefined, count: rerankCount(s), concurrency: rerankConcurrency(s) };
}

const sameUrl = (a: string, b: string) => a.trim().replace(/\/+$/, "") === b.trim().replace(/\/+$/, "");

/** 語音辨識模型；空白用預設（qwen/qwen3-asr-1.7b） */
export function asrModel(s: Pick<Settings, "asrModel">): string {
  return (s.asrModel ?? "").trim() || DEFAULT_SETTINGS.asrModel;
}

/** 語音辨識用上面的 AI 服務嗎：網址空白，或和上面的 AI 服務一樣（沿用它的金鑰與同意） */
export function asrUsesAiService(s: Pick<Settings, "asrUrl" | "baseUrl">): boolean {
  const url = (s.asrUrl ?? "").trim();
  return !url || sameUrl(url, s.baseUrl ?? "");
}

/**
 * 另外的語音辨識服務（SPEC §12.6）：網址有填、而且不是上面的 AI 服務時回傳；金鑰用這裡填的
 * （上面的金鑰不會送到別的網址）。有沒有同意另外看 voiceServiceConsented
 */
export function asrCustomConfig(s: Settings): VoiceServiceConfig | null {
  if (asrUsesAiService(s)) return null;
  return { baseUrl: s.asrUrl.trim(), model: asrModel(s), apiKey: s.asrKey || undefined };
}

/** 朗讀 API 用上面的 AI 服務嗎：網址空白，或和上面的 AI 服務一樣（沿用它的金鑰與同意） */
/** 產圖用上面的 AI 服務：網址空白、或和上面的 AI 服務一樣（比照語音辨識、朗讀；2026-11-26） */
export function imageUsesAiService(s: Pick<Settings, "imageUrl" | "baseUrl">): boolean {
  const url = (s.imageUrl ?? "").trim();
  return !url || sameUrl(url, s.baseUrl ?? "");
}

/** 產圖送到哪裡：網址、金鑰（用上面的 AI 服務時是它的）、格式、模型；不能送時 problem 是說明 */
export interface ImageService {
  /** 另外填網址的服務（不是上面的 AI 服務） */
  custom: boolean;
  baseUrl: string;
  apiKey: string;
  format: ImageFormat;
  model: string;
  problem?: string;
}

/** 另外的產圖服務不是本機、沒有同意（或換了網址）時的說明 */
export const IMAGE_CONSENT_MESSAGE = "產圖服務不是這台電腦上的服務：要先到「設定」的「🖼 圖片與動畫」打勾同意，才能把產圖的描述與參考圖送過去。";

export function imageService(s: Settings): ImageService {
  const custom = !imageUsesAiService(s);
  const baseUrl = custom ? s.imageUrl.trim() : s.baseUrl;
  return {
    custom,
    baseUrl,
    apiKey: custom ? s.imageKey ?? "" : s.apiKey,
    format: s.imageFormat === "openai" ? "openai" : "openrouter",
    model: (s.imageModel ?? "").trim(),
    ...(custom && !voiceServiceConsented(baseUrl, s.imageConsentUrl) ? { problem: IMAGE_CONSENT_MESSAGE } : {}),
  };
}

/** 有產圖模型，而且送得出去（另外的服務要同意） */
export function imageReady(s: Settings): boolean {
  const svc = imageService(s);
  return !!svc.model && !svc.problem;
}

/**
 * 產圖送資料的對象（網址、金鑰、格式、模型、同意）：任何一個改了，進行中的產圖不再送、結果不用（figureAi 的 rev）。
 * 用上面的 AI 服務時也記主 API 的網址、金鑰與同意
 */
export function imageTarget(s: Settings): string {
  const svc = imageService(s);
  return JSON.stringify([svc.custom ? "custom" : "ai", svc.baseUrl.trim().replace(/\/+$/, ""), svc.apiKey, svc.format, svc.model, svc.custom ? !svc.problem : hasAiConsent(s)]);
}

export function ttsUsesAiService(s: Pick<Settings, "ttsUrl" | "baseUrl">): boolean {
  const url = (s.ttsUrl ?? "").trim();
  return !url || sameUrl(url, s.baseUrl ?? "");
}

/**
 * 免費模式（家教與各角色都是免費模型，SPEC §16.3）時，用上面的 AI 服務的朗讀 API 停用（沒有免費的朗讀模型；和語音辨識一樣，
 * 2026-11-25 使用者定案）：訊息朗讀改用系統語音，動畫旁白記成還沒配音、用系統語音唸。自己架的（另外填網址的）朗讀服務照常
 */
export function ttsFreeBlocked(s: Settings): boolean {
  return s.ttsService === "api" && ttsUsesAiService(s) && isFreeSetup(s);
}

/** 動畫旁白可用的一個聲音（SPEC §11.6） */
export interface CastVoice {
  /** 聲音名稱（系統語音是名字；空白＝服務預設或自動挑） */
  voice: string;
  /** 使用者寫的描述（例如「成熟男聲」） */
  note: string;
}

/**
 * 動畫旁白與對話可用的聲音：第 1 個是主要聲音（旁白），再來是對話用的第 2、3 個（空白、重複的不算）。
 * 朗讀 API 用 ttsVoice／ttsVoice2／ttsVoice3，系統語音用 ttsSystemVoice／ttsSystemVoice2／ttsSystemVoice3
 */
export function ttsCastVoices(s: Settings): CastVoice[] {
  const api = s.ttsService === "api";
  const rows: CastVoice[] = api
    ? [
        { voice: (s.ttsVoice ?? "").trim(), note: (s.ttsVoiceNote ?? "").trim() },
        { voice: (s.ttsVoice2 ?? "").trim(), note: (s.ttsVoice2Note ?? "").trim() },
        { voice: (s.ttsVoice3 ?? "").trim(), note: (s.ttsVoice3Note ?? "").trim() },
      ]
    : [
        { voice: (s.ttsSystemVoice ?? "").trim(), note: "" },
        { voice: (s.ttsSystemVoice2 ?? "").trim(), note: "" },
        { voice: (s.ttsSystemVoice3 ?? "").trim(), note: "" },
      ];
  const out: CastVoice[] = [rows[0]];
  for (const r of rows.slice(1)) if (r.voice && !out.some((o) => o.voice === r.voice)) out.push(r);
  return out;
}

/** 預設的對齊模型（自己架的 Qwen3 強制對齊） */
export const DEFAULT_ALIGN_MODEL = "qwen3-forced-aligner-0.6b";

/** 對齊服務（SPEC §11.6）：網址有填時回傳（沒有金鑰欄：對齊服務通常是自己架的）；有沒有同意另外看 voiceServiceConsented */
export function alignConfig(s: Settings): VoiceServiceConfig | null {
  const url = (s.alignUrl ?? "").trim();
  if (!url) return null;
  return { baseUrl: url, model: (s.alignModel ?? "").trim() || DEFAULT_ALIGN_MODEL };
}

/** 語速：0.5～2（系統語音與朗讀 API 共用；朗讀 API 實際送的照模型的語速功能調整，見 ttsTest.ts 的 ttsApiSpeed） */
export function ttsRate(s: Pick<Settings, "ttsRate">): number {
  const n = Number(s.ttsRate);
  return Number.isFinite(n) && n > 0 ? Math.min(2, Math.max(0.5, n)) : 1;
}

/** LLM 校稿（SPEC §12.6）：開啟、網址和模型都有填時回傳；有沒有同意另外看 voiceServiceConsented */
export function proofConfig(s: Settings): VoiceServiceConfig | null {
  if (!s.proofEnabled) return null;
  const url = (s.proofUrl ?? "").trim();
  const model = (s.proofModel ?? "").trim();
  if (!url || !model) return null;
  return { baseUrl: url, model, apiKey: s.proofKey || undefined };
}

/** 自訂語音辨識、校稿服務可以送資料嗎：本機的服務不用同意；外部的要同意過這個網址 */
export function voiceServiceConsented(url: string, consentUrl: string | undefined): boolean {
  return isLocalUrl(url) || (!!consentUrl && consentUrl === url.trim());
}

const KEY = "wb.settings.v1";
export const SETTINGS_KEY = KEY;


const isFreeId = (id: string) => /:free$/.test(id.trim()) || id.trim() === "openrouter/free";

/**
 * 免費模式（SPEC §16.3）：家教與各角色都是免費模型（或空白＝用家教的），而且沒有付費的產圖模型。
 * 只把家教改成 :free、產圖仍是付費模型時，不算免費模式（不能標示「🆓 免費模式」）。
 */
export function isFreeSetup(s: Settings): boolean {
  const roles = [s.redPenModel, s.assessModel, s.coverageModel, s.quizModel, s.reviewModel, s.mentorModel];
  // 另外填網址的產圖服務（用自己的金鑰）不影響免費模式（比照朗讀；2026-11-26）
  return isFreeId(s.agentModel) && (!s.imageModel.trim() || !imageUsesAiService(s)) && roles.every((m) => !m?.trim() || isFreeId(m));
}

function withFreeMode(s: Settings): Settings {
  return { ...s, freeMode: isFreeSetup(s) };
}

export function loadSettings(): Settings {
  let saved: Partial<Settings> = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings>;
  } catch {
    saved = {};
  }
  return withFreeMode({ ...DEFAULT_SETTINGS, ...migrate(saved) });
}

/**
 * 讀出這台裝置上存著的設定（別的分頁可能改過）。raw 不給時直接讀 localStorage。
 * 沒有存過、或讀不到時回傳 null：這時不要拿預設值蓋掉記憶體裡的設定（私密模式等情況，設定只存在這個分頁）。
 */
export function readStoredSettings(raw?: string | null): Settings | null {
  try {
    const text = raw === undefined ? localStorage.getItem(KEY) : raw;
    if (!text) return null;
    return withFreeMode({ ...DEFAULT_SETTINGS, ...migrate(JSON.parse(text) as Partial<Settings>) });
  } catch {
    return null;
  }
}

/** 兩份設定的內容是否相同（不管欄位順序） */
export function sameSettings(a: Settings, b: Settings): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof Settings>;
  for (const k of keys) if (a[k] !== b[k]) return false;
  return true;
}

/** 某個角色實際使用的模型：沒有另外指定就用家教 agent 的模型 */
export type ModelRole = "redPen" | "assess" | "coverage" | "quiz" | "review" | "mentor";
const ROLE_KEY: Record<ModelRole, keyof Settings> = { redPen: "redPenModel", assess: "assessModel", coverage: "coverageModel", quiz: "quizModel", review: "reviewModel", mentor: "mentorModel" };

/** AI 每次讀取資料的字數上限：範圍 2000～100000 */
export const READ_LIMIT_RANGE = { min: 2000, max: 100000 } as const;
export function readLimit(s: Settings): number {
  const n = Number(s.readLimit);
  return Number.isFinite(n) ? Math.min(READ_LIMIT_RANGE.max, Math.max(READ_LIMIT_RANGE.min, Math.round(n))) : DEFAULT_SETTINGS.readLimit;
}

/** Python 每次執行的時間上限（秒）：範圍 10～600（SPEC §12.9） */
export const PYTHON_TIMEOUT_RANGE = { min: 10, max: 600 } as const;
export function pythonTimeout(s: Settings): number {
  const n = Number(s.pythonTimeout);
  return Number.isFinite(n) ? Math.min(PYTHON_TIMEOUT_RANGE.max, Math.max(PYTHON_TIMEOUT_RANGE.min, Math.round(n))) : DEFAULT_SETTINGS.pythonTimeout;
}

/** Python 每輪對話最多執行幾次：範圍 1～30（SPEC §12.9） */
export const PYTHON_RUNS_RANGE = { min: 1, max: 30 } as const;
export function pythonMaxRuns(s: Settings): number {
  const n = Number(s.pythonMaxRuns);
  return Number.isFinite(n) ? Math.min(PYTHON_RUNS_RANGE.max, Math.max(PYTHON_RUNS_RANGE.min, Math.round(n))) : DEFAULT_SETTINGS.pythonMaxRuns;
}

/** 上下文壓縮門檻（token）：範圍 16k～2M（SPEC §12.8） */
export const CONTEXT_LIMIT_RANGE = { min: 16000, max: 2000000 } as const;
export function contextLimit(s: Settings): number {
  const n = Number(s.contextLimit);
  return Number.isFinite(n) && n > 0 ? Math.min(CONTEXT_LIMIT_RANGE.max, Math.max(CONTEXT_LIMIT_RANGE.min, Math.round(n))) : DEFAULT_SETTINGS.contextLimit;
}

/** 每次回應最多幾個 token：範圍 1000～100000；打錯、空白、0 用預設（SPEC §12.8） */
export const MAX_TOKENS_RANGE = { min: 1000, max: 100000 } as const;
export function clampMaxTokens(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(MAX_TOKENS_RANGE.max, Math.max(MAX_TOKENS_RANGE.min, Math.round(n))) : DEFAULT_SETTINGS.maxTokens;
}
export function maxTokens(s: Settings): number {
  return clampMaxTokens(s.maxTokens);
}

/** 舊版的設定欄位改名：mentorToolLimit → readLimit */
function migrate(saved: Partial<Settings> & { mentorToolLimit?: number }): Partial<Settings> {
  const { mentorToolLimit, ...rest } = saved;
  return rest.readLimit === undefined && typeof mentorToolLimit === "number" ? { ...rest, readLimit: mentorToolLimit } : rest;
}

export function roleModel(s: Settings, role: ModelRole): string {
  const own = s[ROLE_KEY[role]];
  return (typeof own === "string" && own.trim()) || s.agentModel;
}

/** 改了金鑰、網址或使用 AI 的同意：進行中的 AI 工作要停止（SPEC §16.4） */
export function aiAccessChanged(a: Settings, b: Settings): boolean {
  return a.apiKey !== b.apiKey || a.baseUrl !== b.baseUrl || hasAiConsent(a) !== hasAiConsent(b);
}

/** 是否已同意使用目前設定的 AI 服務（換了 API 網址就不算） */
export function hasAiConsent(s: Settings): boolean {
  return s.aiConsent && (s.consentBaseUrl ?? DEFAULT_SETTINGS.baseUrl) === s.baseUrl;
}

/** API 網址是不是預設的 OpenRouter（忽略結尾的斜線） */
export function isDefaultEndpoint(baseUrl: string): boolean {
  return baseUrl.trim().replace(/\/+$/, "") === DEFAULT_SETTINGS.baseUrl;
}

/**
 * 實際使用的金鑰：玩家自己填的優先；沒填時，開發金鑰只用在預設的 OpenRouter 網址，
 * 不會被帶到玩家自訂的其他 API。
 */
export function effectiveApiKey(s: Settings, devKey: string): string {
  if (s.apiKey) return s.apiKey;
  return devKey && isDefaultEndpoint(s.baseUrl) ? devKey : "";
}

/**
 * 開發模式：向本機開發伺服器要 .env.local 的開發金鑰（只有 localhost 拿得到，見 vite.config.ts）。
 * 正式版直接回傳空字串。開發金鑰只放在記憶體，不寫進設定。
 */
export async function loadDevKey(): Promise<string> {
  if (!import.meta.env.DEV) return "";
  try {
    const res = await fetch("/__dev/openrouter-key", { cache: "no-store" });
    if (!res.ok) return "";
    return (await res.text()).trim();
  } catch {
    return "";
  }
}

export function saveSettings(s: Settings): void {
  try {
    // 桌面版的金鑰存在 Windows 認證管理員（lib/secrets.ts），不寫進設定
    const tauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    localStorage.setItem(KEY, JSON.stringify(tauri ? { ...s, apiKey: "", semanticKey: "", rerankKey: "", asrKey: "", proofKey: "", ttsKey: "", imageKey: "" } : s));
  } catch {
    /* 私密模式等情況存不了，就只在這次使用 */
  }
}
