/**
 * 使用者設定（存在這台裝置的 localStorage）。
 * 金鑰由玩家自己提供（BYOK），只存在本機，請求直接送到玩家設定的 API（預設 OpenRouter），不經過我們的伺服器。
 */
export type ToolProtocol = "auto" | "native" | "json";

export interface Settings {
  apiKey: string;
  baseUrl: string;
  agentModel: string;
  imageModel: string;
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
  /** 語音輸入（SPEC §12.6）：browser = 瀏覽器內建（免費、即時）；asr = 錄音後送 AI 語音辨識模型 */
  speechMode: "browser" | "asr";
  asrModel: string;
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
}

export const DEFAULT_SETTINGS: Settings = {
  apiKey: "",
  baseUrl: "https://openrouter.ai/api/v1",
  agentModel: "deepseek/deepseek-v4.1-flash-1017",
  imageModel: "bytedance-seed/seedream-5-0-flash",
  redPenModel: "",
  assessModel: "",
  coverageModel: "",
  quizModel: "",
  reviewModel: "",
  mentorModel: "",
  readLimit: 8000,
  speechMode: "browser",
  asrModel: "qwen/qwen3-asr-1.7b",
  strictMode: false,
  freeMode: false,
  protocol: "auto",
  maxSteps: 10,
  aiConsent: false,
  pubchem: true,
};

const KEY = "wb.settings.v1";
export const SETTINGS_KEY = KEY;

const isFreeId = (id: string) => /:free$/.test(id.trim()) || id.trim() === "openrouter/free";

/**
 * 免費模式（SPEC §16.3）：家教與各角色都是免費模型（或空白＝用家教的），而且沒有付費的產圖模型。
 * 只把家教改成 :free、產圖仍是付費模型時，不算免費模式（不能標示「🆓 免費模式」）。
 */
export function isFreeSetup(s: Settings): boolean {
  const roles = [s.redPenModel, s.assessModel, s.coverageModel, s.quizModel, s.reviewModel, s.mentorModel];
  return isFreeId(s.agentModel) && !s.imageModel.trim() && roles.every((m) => !m?.trim() || isFreeId(m));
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
    localStorage.setItem(KEY, JSON.stringify(tauri ? { ...s, apiKey: "" } : s));
  } catch {
    /* 私密模式等情況存不了，就只在這次使用 */
  }
}
