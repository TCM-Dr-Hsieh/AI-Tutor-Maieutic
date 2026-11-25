/**
 * OpenAI 相容的 Chat Completions 客戶端（預設 OpenRouter）。瀏覽器與 Node 都能用。
 * 玩家自備金鑰，請求直接從玩家裝置送出。
 */
import { DATA_POLICY_MESSAGE, FREE_QUOTA_MESSAGE, isFreeModel } from "../lib/freeModels";

/** cache_control：要另外標記才快取的模型（例如 Claude）用，標在固定內容的結尾（SPEC §12.8） */
export type ContentPart =
  | { type: "text"; text: string; cache_control?: { type: "ephemeral" } }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "video_url"; video_url: { url: string } };

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatMsg {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolDef {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface LlmConfig {
  apiKey: string;
  baseUrl: string;
  signal?: AbortSignal;
  /** 每個請求送出前呼叫；丟出錯誤就不送（例如玩家已撤回同意、換了網址或金鑰） */
  guard?: () => void;
}

/**
 * 這一輪已被停止（按了停止、撤回同意、換了網址或金鑰）時丟出錯誤。
 * 除了送出請求前，收到結果、要寫進白板前也要檢查：停止之後才回來的結果（例如還在壓縮的圖片）不能再用。
 */
export function ensureActive(cfg: LlmConfig): void {
  if (cfg.signal?.aborted) throw new DOMException("已停止", "AbortError");
  cfg.guard?.();
}

export interface CompletionResult {
  message: { content: string | null; tool_calls?: ToolCall[]; reasoning?: string | null };
  finishReason: string | null;
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number; prompt_tokens_details?: { cached_tokens?: number } };
}

export class LlmError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

function headers(cfg: LlmConfig): Record<string, string> {
  if (!cfg.apiKey) throw new LlmError("尚未設定 API 金鑰：請到「設定」輸入你的 OpenRouter（或相容服務）金鑰。");
  return {
    Authorization: `Bearer ${cfg.apiKey}`,
    "Content-Type": "application/json",
    "X-Title": "Study TD Whiteboard",
  };
}

const REDIRECT_HINT_PREFIX = "連線失敗：";
/** 連不上時的說明：網址會轉到別的地方時，App 不跟過去（瀏覽器分不出這兩種情況） */
export const REDIRECT_HINT = "如果這個 API 網址會轉到別的網址，App 不會跟過去（你同意的是這個網址）：請在設定填轉過去之後的最終 API 網址，並重新同意。";

function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** body 可以是產生請求內容的函式：每一次實際送出（包括 429／5xx 重試）前才產生（語音辨識照當下的設定決定附不附前後文） */
async function postJson(cfg: LlmConfig, path: string, body: unknown, attempt = 0): Promise<Record<string, unknown>> {
  ensureActive(cfg);
  const payload: unknown = typeof body === "function" ? (body as () => unknown)() : body;
  const url = `${cfg.baseUrl.replace(/\/$/, "")}${path}`;
  let res: Response;
  try {
    // 不跟隨重新導向：使用者同意的是這個 API 網址，轉到別的網址時不把白板、對話送過去（SPEC §16.4；
    // LLM Rerank 第二輪複查）。要重新導向時 fetch 丟出 TypeError，和連不上一樣處理
    res = await fetch(url, { method: "POST", headers: headers(cfg), body: JSON.stringify(payload), signal: cfg.signal, redirect: "error" });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    if (attempt < 1) return postJson(cfg, path, body, attempt + 1);
    throw new LlmError(`${REDIRECT_HINT_PREFIX}${(e as Error).message}。${REDIRECT_HINT}`);
  }
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* 非 JSON */
  }
  if (!res.ok || json.error) {
    const err = json.error as { message?: string; code?: number } | undefined;
    const status = res.ok ? Number(err?.code ?? 500) : res.status;
    if ((status === 429 || status >= 500) && attempt < 2) {
      await waitForRetry(1500 * (attempt + 1), cfg.signal);
      return postJson(cfg, path, body, attempt + 1);
    }
    // 隱私設定擋下（多半是免費模型：供應商可能用輸入內容訓練，OpenRouter 帳號沒有允許）
    if (status === 404 && /data policy|guardrail/i.test(err?.message ?? text)) throw new LlmError(DATA_POLICY_MESSAGE, status);
    // 次數用完：給好懂的說明（免費模型有每分鐘、每天的上限，SPEC §16.3）
    if (status === 429) {
      const model = String((payload as { model?: unknown })?.model ?? "");
      throw new LlmError(isFreeModel(model) ? FREE_QUOTA_MESSAGE : "請求太頻繁或額度用完了（429），請稍後再試。", status);
    }
    throw new LlmError(`API 錯誤 ${status}：${err?.message ?? text.slice(0, 300)}`, status);
  }
  return json;
}

export async function chatCompletion(cfg: LlmConfig, body: Record<string, unknown>): Promise<CompletionResult> {
  const json = await postJson(cfg, "/chat/completions", body);
  const choice = (json.choices as Array<Record<string, unknown>> | undefined)?.[0];
  if (!choice) throw new LlmError("API 回傳沒有任何結果");
  const message = (choice.message ?? {}) as CompletionResult["message"];
  return { message, finishReason: (choice.finish_reason as string) ?? null, usage: json.usage as CompletionResult["usage"] };
}

/**
 * 產圖（OpenRouter：chat/completions + modalities）。referenceImages 給 data URL，可用來「美化」草圖。
 * 回傳 data URL。
 */
/**
 * 語音辨識（SPEC §12.6）：OpenRouter 的 /audio/transcriptions，音檔用 base64（不是 data URL）。
 * prompt：前後文（白板插入位置前後的字、最近兩輪對話）；供應商不支援時會被忽略。給函式時，每一次實際送出
 * （包括 429／5xx 重試）前才決定（第二輪複查：關掉「附上前後文」後，重試不能再帶舊草稿）。回傳辨識出的文字。
 */
export async function transcribeAudio(cfg: LlmConfig, model: string, audioBase64: string, format = "wav", language = "zh", prompt?: string | (() => string | undefined)): Promise<string> {
  const json = await postJson(cfg, "/audio/transcriptions", () => {
    const p = typeof prompt === "function" ? prompt() : prompt;
    return { model, input_audio: { data: audioBase64, format }, language, ...(p ? { prompt: p } : {}) };
  });
  const text = typeof json.text === "string" ? json.text : "";
  return text.trim();
}

export async function generateImage(cfg: LlmConfig, model: string, prompt: string, referenceImages: string[] = []): Promise<string> {
  const content: ContentPart[] = [{ type: "text", text: prompt }];
  for (const url of referenceImages) content.push({ type: "image_url", image_url: { url } });
  const json = await postJson(cfg, "/chat/completions", {
    model,
    messages: [{ role: "user", content: referenceImages.length ? content : prompt }],
    modalities: ["image"],
  });
  const choice = (json.choices as Array<Record<string, unknown>> | undefined)?.[0];
  const msg = (choice?.message ?? {}) as { images?: Array<{ image_url?: { url?: string } }>; content?: string };
  const url = msg.images?.[0]?.image_url?.url;
  if (!url) throw new LlmError(`產圖模型沒有回傳圖片${msg.content ? `：${String(msg.content).slice(0, 200)}` : ""}`);
  if (url.startsWith("data:")) return url;
  // 有些服務回傳網址：下載後轉 data URL
  cfg.guard?.();
  const res = await fetch(url, { signal: cfg.signal });
  const buf = new Uint8Array(await res.arrayBuffer());
  const type = res.headers.get("content-type") ?? "image/png";
  return `data:${type};base64,${toBase64(buf)}`;
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export interface ModelCaps {
  tools: boolean;
  images: boolean;
  /** 能直接看影片（模型清單的 input_modalities 有 video） */
  video?: boolean;
  /** 模型的上下文長度（token）；模型清單沒寫時是 undefined */
  contextLength?: number;
}

const capsCache = new Map<string, ModelCaps>();

/** 已經查過的模型能力（不送請求；還沒查過時 undefined）：對話框顯示上下文上限用 */
export function cachedModelCapabilities(baseUrl: string, model: string): ModelCaps | undefined {
  return capsCache.get(`${baseUrl}|${model}`);
}

/** 查詢模型能力（是否支援 tools、是否能讀圖、上下文長度）。查不到時回傳 undefined。 */
export async function modelCapabilities(cfg: LlmConfig, model: string): Promise<ModelCaps | undefined> {
  const key = `${cfg.baseUrl}|${model}`;
  if (capsCache.has(key)) return capsCache.get(key);
  cfg.guard?.();
  try {
    const res = await fetch(`${cfg.baseUrl.replace(/\/$/, "")}/models`, { signal: cfg.signal });
    const json = (await res.json()) as { data?: Array<{ id: string; context_length?: number; supported_parameters?: string[]; architecture?: { input_modalities?: string[] } }> };
    const m = json.data?.find((d) => d.id === model);
    if (!m) return undefined;
    const caps: ModelCaps = {
      tools: (m.supported_parameters ?? []).includes("tools"),
      images: (m.architecture?.input_modalities ?? []).includes("image"),
      video: (m.architecture?.input_modalities ?? []).includes("video"),
      contextLength: typeof m.context_length === "number" && m.context_length > 0 ? m.context_length : undefined,
    };
    capsCache.set(key, caps);
    return caps;
  } catch {
    return undefined;
  }
}
