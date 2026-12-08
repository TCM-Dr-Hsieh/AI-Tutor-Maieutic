// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * OpenAI 相容的 Chat Completions 客戶端（預設 OpenRouter）。瀏覽器與 Node 都能用。
 * 玩家自備金鑰，請求直接從玩家裝置送出。
 */
import { DATA_POLICY_MESSAGE, FREE_QUOTA_MESSAGE, isFreeModel } from "../lib/freeModels";
import { clampMaxTokens } from "../lib/settings";
import { outputTokens, roomForOutput } from "./context";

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
  /** 可以不用金鑰（另外填網址的產圖服務，例如本機的；2026-11-26）：沒有金鑰時不帶 Authorization */
  keyless?: boolean;
  /**
   * 只帶 Content-Type 與 Authorization，網址是 OpenRouter 也不帶 X-Title（另外填網址的產圖服務；複查 P2）。
   * 其他請求的 X-Title 照網址判斷，只送給 OpenRouter（isOpenRouterUrl，v1.0.1）
   */
  bareHeaders?: boolean;
  /** 設定的「每次回應最多幾個 token」（沒有帶用預設）：chatCompletion 沒有指定 max_tokens 時照這個送（2026-11-27） */
  maxTokens?: number;
  /** 設定的上下文壓縮門檻：模型的上下文長度查得到時，用來收小送出的上限（outputTokens） */
  contextLimit?: number;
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
  /** 這次請求裡有、但沒有送出的媒體（這個模型不能看圖、不能直接看影片，或服務沒有收；SPEC §12.6） */
  mediaDropped?: Media[];
  /**
   * 其中不是「確定不能看」的（服務沒有收：錯誤訊息沒有明確說不支援，例如太大、張數太多、超過上下文，
   * 或模型清單明確寫了能看；外部複查 P2）：只這次拿掉、不記
   */
  mediaRefused?: Media[];
}

export class LlmError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

/**
 * 網址的主機是 OpenRouter（openrouter.ai 或它的子網域）。X-Title 只送給它（SPEC §16.1，v1.0.1）：
 * 自架服務的 CORS 常只准 Authorization、Content-Type，多帶一個標頭瀏覽器的預檢就不通過，請求根本沒送出
 * （2026-12-02 使用者用自架的 qwen3.8-27b 實測：只看到「Failed to fetch」）。
 */
export function isOpenRouterUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
}

function headers(cfg: LlmConfig): Record<string, string> {
  if (!cfg.apiKey && !cfg.keyless) throw new LlmError("尚未設定 API 金鑰：請到「設定」輸入你的 OpenRouter（或相容服務）金鑰。");
  return {
    ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
    "Content-Type": "application/json",
    ...(!cfg.bareHeaders && isOpenRouterUrl(cfg.baseUrl) ? { "X-Title": "AI-Tutor-Maieutic" } : {}),
  };
}

const REDIRECT_HINT_PREFIX = "連線失敗：";
/** 連不上時的說明：網址會轉到別的地方時，App 不跟過去（瀏覽器分不出這和連不上） */
export const REDIRECT_HINT = "如果這個 API 網址會轉到別的網址，App 不會跟過去（你同意的是這個網址）：請在設定填轉過去之後的最終 API 網址，並重新同意。";
/**
 * 網址不是 OpenRouter 時再多一句（v1.0.1）：自架的服務沒開、連不到，或 CORS 擋下，瀏覽器一樣只說 Failed to fetch。
 * App 的來源：桌面版是 http://tauri.localhost（瀏覽器開發模式是 http://localhost:5183）
 */
export const SELF_HOSTED_HINT =
  "自架的服務也可能是沒有開、這台電腦連不到，或 CORS 設定擋下：CORS 要允許 App 的來源（桌面版是 http://tauri.localhost），以及 Authorization、Content-Type 標頭。";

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
  // multipart（OpenAI 格式的 images/edits 送參考圖）：Content-Type 交給瀏覽器（要帶 boundary）
  const form = payload instanceof FormData;
  const h = headers(cfg);
  if (form) delete h["Content-Type"];
  let res: Response;
  try {
    // 不跟隨重新導向：使用者同意的是這個 API 網址，轉到別的網址時不把白板、對話送過去（SPEC §16.4；
    // LLM Rerank 第二輪複查）。要重新導向時 fetch 丟出 TypeError，和連不上一樣處理
    res = await fetch(url, { method: "POST", headers: h, body: form ? payload : JSON.stringify(payload), signal: cfg.signal, redirect: "error" });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    if (attempt < 1) return postJson(cfg, path, body, attempt + 1);
    throw new LlmError(`${REDIRECT_HINT_PREFIX}${(e as Error).message}。${REDIRECT_HINT}${isOpenRouterUrl(cfg.baseUrl) ? "" : SELF_HOSTED_HINT}`);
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
    // 餘額不夠（OpenRouter 會先保留這次最多可能用到的費用，max_tokens 越大越多；2026-11-27）
    if (status === 402) {
      // 有送 max_tokens 的才提調低（OpenRouter 格式的產圖也送到 /chat/completions，但不送 max_tokens；subagent P3）
      const sent = (payload as { max_tokens?: unknown } | null)?.max_tokens !== undefined;
      const lower = sent ? "，或到「設定 → AI 行為」調低「每次回應最多幾個 token」" : "";
      throw new LlmError(`餘額不夠（402）：請到服務的網站儲值${lower}。（服務的說明：${err?.message ?? text.slice(0, 300)}）`, status);
    }
    throw new LlmError(`API 錯誤 ${status}：${err?.message ?? text.slice(0, 300)}`, status);
  }
  return json;
}

/**
 * 選用參數被拒時（SPEC §16.1，v1.0.2）：對話請求帶的 parallel_tool_calls、tool_choice（指定函式）、response_format，
 * 有的服務不接受、回 400（2026-12-02 實測：NInfer 三個都不收；LM Studio 不收後兩個）。
 * 錯誤指名這次請求裡有的參數時才拿掉重送，照「API 網址＋模型」記在記憶體裡，之後直接不帶。
 * tool_choice 分兩級：指定函式的先改成 auto（tool_choice_forced），auto 也被指名拒絕才整個拿掉（tool_choice）
 */
type OptionalParam = "parallel_tool_calls" | "tool_choice_forced" | "tool_choice" | "response_format";
const rejectedParams = new Map<string, Set<OptionalParam>>();
const rejectedKey = (cfg: LlmConfig, model: string) => `${cfg.baseUrl.trim().replace(/\/+$/, "")}\n${model}`;

/** 照記住的被拒參數調整請求（不改原本的 body）。指定函式被拿掉時，最後加一則提醒，請模型呼叫那個工具 */
function withoutRejected(body: Record<string, unknown>, rejected: Set<OptionalParam>): Record<string, unknown> {
  if (!rejected.size) return body;
  const out = { ...body };
  if (rejected.has("parallel_tool_calls")) delete out.parallel_tool_calls;
  if (rejected.has("response_format")) delete out.response_format;
  const choice = out.tool_choice;
  const forced = choice && typeof choice === "object" ? (choice as { function?: { name?: unknown } }).function?.name : undefined;
  if (rejected.has("tool_choice") || (choice && typeof choice === "object" && rejected.has("tool_choice_forced"))) {
    if (rejected.has("tool_choice")) delete out.tool_choice;
    else out.tool_choice = "auto";
    if (typeof forced === "string" && forced) out.messages = [...((out.messages ?? []) as ChatMsg[]), { role: "user", content: `請現在呼叫 ${forced} 工具。` }];
  }
  return out;
}

/** 這次是不是某個選用參數被拒：400 或 422，而且錯誤寫了這次請求裡有的參數名稱（沒指名的不猜） */
function rejectedParam(e: unknown, req: Record<string, unknown>): OptionalParam | undefined {
  if (!(e instanceof LlmError) || (e.status !== 400 && e.status !== 422)) return undefined;
  for (const p of ["parallel_tool_calls", "tool_choice", "response_format"] as const) {
    if (req[p] === undefined || !e.message.includes(p)) continue;
    if (p === "tool_choice") return req.tool_choice !== null && typeof req.tool_choice === "object" ? "tool_choice_forced" : "tool_choice";
    return p;
  }
  return undefined;
}

/** 正在查的模型清單：同時送出的請求（例如評分時紅筆與涵蓋度一起跑）等同一次查詢（subagent P2） */
const capsPending = new Map<string, Promise<ModelCaps | undefined>>();

/**
 * 模型能力：查過的直接用；清單拿到了、但裡面沒有這個模型的，不再重查；其他的查一次（只送 GET /models，不帶內容）。
 * 連不上、被中止時不記，下一次再查（subagent P2：原本先記成查過，第一次失敗之後整個 App 開著期間都不收小）
 */
async function capsOnce(cfg: LlmConfig, model: string): Promise<ModelCaps | undefined> {
  const key = capsKey(cfg, model);
  if (capsCache.has(key) || capsMissing.has(key)) return capsCache.get(key);
  let pending = capsPending.get(key);
  if (!pending) {
    pending = listedCapabilities(cfg, model).finally(() => capsPending.delete(key));
    capsPending.set(key, pending);
  }
  return pending;
}

/**
 * 對話。沒有指定 max_tokens 時照設定的「每次回應最多幾個 token」送：模型清單查得到的話，不超過「模型上下文 − 壓縮門檻」
 * 與模型每次最多能輸出的量（outputTokens；沒查過的模型先查一次），也不超過這次組好的請求之外剩下的上下文（roomForOutput：
 * 白板一改，同一步會附改前、改後兩份白板，輸入可能超過壓縮門檻；複查 P2）。這樣送出的回應寫到上限被截斷（finish_reason: length）時
 * 丟出說明。指定了 max_tokens 的（測試連線的 1）照指定、不查、不檢查截斷
 */
export async function chatCompletion(cfg: LlmConfig, body: Record<string, unknown>, opts: { media?: "strip" | "required"; drop?: Iterable<Media> } = {}): Promise<CompletionResult> {
  const auto = body.max_tokens === undefined;
  const caps = auto ? await capsOnce(cfg, String(body.model ?? "")) : undefined;
  let max = auto ? outputTokens(cfg.maxTokens, cfg.contextLimit, caps?.contextLength, caps?.maxOutput) : Number(body.max_tokens);
  if (auto && caps?.contextLength) max = Math.max(1, Math.min(max, roomForOutput(caps.contextLength, (body.messages ?? []) as ChatMsg[], body.tools)));
  const full = auto ? { ...body, max_tokens: max } : body;
  // 選用參數被拒時拿掉重送，並記住這個網址＋模型（SPEC §16.1，v1.0.2）
  const key = rejectedKey(cfg, String(body.model ?? ""));
  // 圖、影片被拒時拿掉重送（SPEC §12.6）：這次請求裡有的媒體；這一次被拒後拿掉的
  const present = mediaIn(full);
  const stripped = new Set<Media>();
  // 其中錯誤訊息明確說不能看的（cannotSee）：回覆正常才記住。其他的（太大、張數太多、超過上下文、沒說原因）只這次拿掉、不記
  // （外部複查 P2：原本拿掉重送成功就記成不能看，一張太大的圖讓自架模型在重開 App 之前都收不到圖、也不能直接看影片）
  const confirmed = new Set<Media>();
  // 呼叫端這一輪已經拿掉的（家教迴圈：服務沒有收的圖，之後的步驟先拿掉，不再每一步送一次被拒；子 agent 第二輪複查 P3）
  const turnDrop = new Set(opts.drop ?? []);
  const model = String(body.model ?? "");
  let json: Record<string, unknown>;
  let dropped: Media[] = [];
  let refusedKinds: Media[] = [];
  let lastStripped: Media | undefined;
  let lastMsg = "";
  for (let tries = 0; ; tries++) {
    const rejected = rejectedParams.get(key) ?? new Set<OptionalParam>();
    const known = rejectedMedia.get(key);
    const drop = new Set([...present].filter((m) => stripped.has(m) || known?.has(m) || turnDrop.has(m)));
    // 沒有圖就沒意義的請求（PDF 轉寫、重新標註、看圖寫 prompt）：已經知道不能看就不送
    if (opts.media === "required" && drop.size) throw new MediaRejectedError(mediaMessage(drop));
    // 說明文字：確定不能看的（記住的、這次錯誤訊息明確說的）寫「這個模型不能看」；其他寫「服務沒有收」（可能太大、張數太多）。
    // 模型清單明確寫了能看的一律是後者（這種不會記成不能看，見 rememberMedia）
    const listed = drop.size ? await capsOnce(cfg, model).catch(() => undefined) : undefined;
    const refused = (k: Media) => supports(listed, k) || !(known?.has(k) || confirmed.has(k));
    const req = withoutMedia(withoutRejected(full, rejected), drop, refused);
    try {
      json = await postJson(cfg, "/chat/completions", req);
    } catch (e) {
      const p = rejectedParam(e, req);
      if (p && !rejected.has(p) && tries < 8) {
        // 和當下記住的合併：同時送出的請求（家教、總導師）各自學到的不互相蓋掉（子 agent 複查 P3）
        rejectedParams.set(key, new Set([...(rejectedParams.get(key) ?? []), p]));
        continue;
      }
      // 錯誤訊息拿掉模型名稱再判斷（名稱裡有 vision、context、token 這類字時不誤判；子 agent 第三輪複查 P3）
      const msg = errorText(e, model);
      const media = mediaRejected(e, msg);
      // 上一次拿掉的那一種沒有讓請求通過、錯誤也一樣：不是確定不能看（被拒的其實是另一種；子 agent 第三輪複查 P3）。
      // 錯誤變了表示上一次拿對了（兩種各有原因被拒，例如影片沒裝 FFmpeg、圖太大），照樣記住（子 agent 第四輪複查 P3）
      if (media && lastStripped && msg === lastMsg) confirmed.delete(lastStripped);
      // 先拿掉錯誤訊息明確說不收的那一種；再來是錯誤只提到的那一種（例如圖太大時不先拿掉影片）；都沒有就先拿掉影片、
      // 還是被拒再拿掉圖。都拿掉了還是被拒：照服務的錯誤（不記，多半不是圖的問題）
      const left = (["video", "image"] as Media[]).filter((k) => present.has(k) && !drop.has(k));
      const next = media ? (left.find((k) => cannotSee(msg, k)) ?? left.find((k) => mentionsOnly(msg, k)) ?? left[0]) : undefined;
      if (!next || tries >= 8) throw e;
      if (opts.media === "required") {
        // 不拿掉重送（沒有圖就沒意義）：錯誤訊息明確說不能看圖、影片才當成不能看、記住，丟出 MediaRejectedError（呼叫端照不能看圖的做法）；
        // 其他的（上下文太長、模型名稱錯、這張太大）照服務的錯誤，不記（子 agent 複查 P2；外部複查 P2）。
        // 清單明確寫了能看的也照服務的錯誤（子 agent 第二輪複查 P3）。
        // 只認「提到這一種＋說不支援」：沒有重送成功把關，列出內容類型那一條不算（Content-Type 這類錯誤會誤判；子 agent 第三輪複查 P3）
        const listedNow = await capsOnce(cfg, model).catch(() => undefined);
        const cannot = new Set([...present].filter((k) => cannotSee(msg, k, true) && !supports(listedNow, k)));
        if (!cannot.size) throw e;
        await rememberMedia(cfg, model, cannot);
        throw new MediaRejectedError(`${mediaMessage(cannot)}（${(e as Error).message}）`, (e as LlmError).status);
      }
      stripped.add(next);
      lastStripped = next;
      lastMsg = msg;
      if (cannotSee(msg, next)) confirmed.add(next);
      continue;
    }
    dropped = [...drop];
    refusedKinds = dropped.filter(refused);
    break;
  }
  const choice = (json.choices as Array<Record<string, unknown>> | undefined)?.[0];
  if (!choice) throw new LlmError("API 回傳沒有任何結果");
  // 回覆正常才記住這個網址＋模型不能看（和當下記住的合併；清單明確寫了能看的不記）。
  // 重送回了空的結果、整輪報錯時不記（外部複查 P2）
  if (confirmed.size) await rememberMedia(cfg, model, confirmed);
  const message = (choice.message ?? {}) as CompletionResult["message"];
  const finishReason = (choice.finish_reason as string) ?? null;
  if (auto && finishReason === "length") throw new LlmError(truncatedMessage(max, clampMaxTokens(cfg.maxTokens), caps?.maxOutput));
  return { message, finishReason, usage: json.usage as CompletionResult["usage"], ...(dropped.length ? { mediaDropped: dropped } : {}), ...(refusedKinds.length ? { mediaRefused: refusedKinds } : {}) };
}

/** 圖、影片（SPEC §12.6） */
export type Media = "image" | "video";
/** 這個網址＋模型確定不能看的媒體（錯誤訊息明確說不支援）：記在記憶體裡（重開 App 會再試一次），之後的請求先拿掉 */
const rejectedMedia = new Map<string, Set<Media>>();

/** 模型清單明確寫了能看這種媒體 */
function supports(listed: ModelCaps | undefined, k: Media): boolean {
  return k === "image" ? listed?.images === true : listed?.video === true;
}

/** 服務沒有收（不是確定不能看：太大、張數太多、沒說原因，或模型清單寫了能看）的圖換成這一句 */
export const IMAGE_REFUSED_TEXT = "（這裡原本附了一張圖，但服務沒有收（可能太大或張數太多），沒有附上；不要猜圖的內容。）";
/** 服務沒有收的影片換成這一句 */
export const VIDEO_REFUSED_TEXT = "（這裡原本附了影片，但服務沒有收（可能太大），沒有附上；要看這一段，請再用一次 view_video（會改用截圖與字幕）。）";

/** 確定不能看圖、拿掉的圖換成這一句 */
export const IMAGE_DROPPED_TEXT = "（這裡原本附了一張圖，但這個模型不能看圖，沒有附上。學生問到這張圖時，請告訴學生：要讓 AI 看圖，請到「設定」換成能讀圖的模型。）";
/** 確定不能直接看影片、拿掉的影片換成這一句 */
export const VIDEO_DROPPED_TEXT = "（這裡原本附了影片，但這個模型不能直接看影片，沒有附上；要看這一段，請再用一次 view_video（會改用截圖與字幕；模型也不能看圖時只有字幕）。）";

/** 沒有圖就沒意義的請求，這個模型不能看圖（或不能直接看影片） */
export class MediaRejectedError extends LlmError {
  constructor(message: string, status?: number) {
    super(message, status);
    this.name = "MediaRejectedError";
  }
}

const mediaMessage = (kinds: Set<Media>) => (kinds.has("image") ? "這個模型不能看圖" : "這個模型不能直接看影片");

/** 請求裡有哪些媒體 */
function mediaIn(body: Record<string, unknown>): Set<Media> {
  const out = new Set<Media>();
  for (const m of (body.messages ?? []) as ChatMsg[])
    if (Array.isArray(m.content))
      for (const p of m.content) {
        if (p.type === "image_url") out.add("image");
        if (p.type === "video_url") out.add("video");
      }
  return out;
}

/** 拿掉這些媒體，換成一句說明（不改原本的 body） */
function withoutMedia(body: Record<string, unknown>, drop: Set<Media>, refused: (k: Media) => boolean): Record<string, unknown> {
  if (!drop.size) return body;
  const image = refused("image") ? IMAGE_REFUSED_TEXT : IMAGE_DROPPED_TEXT;
  const video = refused("video") ? VIDEO_REFUSED_TEXT : VIDEO_DROPPED_TEXT;
  const messages = ((body.messages ?? []) as ChatMsg[]).map((m) =>
    Array.isArray(m.content)
      ? {
          ...m,
          content: m.content.map((p): ContentPart =>
            p.type === "image_url" && drop.has("image") ? { type: "text", text: image } : p.type === "video_url" && drop.has("video") ? { type: "text", text: video } : p,
          ),
        }
      : m,
  );
  return { ...body, messages };
}

/**
 * 服務拒絕這次的內容（可能是不收圖、影片）：4xx（金鑰、額度、權限、次數上限的 401、402、403、429 除外），
 * 或 5xx 而且錯誤訊息提到圖、影片或內容的類型（有些自架服務用 500 回，例如舊版 llama.cpp 的 unsupported content[].type；
 * 一般的 5xx 照原本先重試、還是失敗就報錯）。msg：拿掉模型名稱的錯誤訊息（errorText）
 */
function mediaRejected(e: unknown, msg: string): boolean {
  if (!(e instanceof LlmError) || !e.status) return false;
  // 隱私設定擋下（404，OpenRouter）不是內容的問題（子 agent 複查 P2）
  if (e.message === DATA_POLICY_MESSAGE) return false;
  if (e.status >= 400 && e.status < 500) return ![401, 402, 403, 429].includes(e.status);
  return e.status >= 500 && (MEDIA_WORDS.test(msg) || PART_TYPE_WORDS.test(msg));
}

/**
 * 錯誤訊息拿掉模型名稱（名稱裡的 vision、context、token 這類字不算；子 agent 第三輪複查 P3）。
 * 只拿掉完整的名稱（前後不接英數字、連字號；後面接句點可以）
 */
function errorText(e: unknown, model: string): string {
  const m = e instanceof Error ? e.message : String(e);
  return model ? m.replace(new RegExp(`(?<![\\w-])${model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "gi"), " ") : m;
}

/** 錯誤訊息提到圖、影片 */
const MEDIA_WORDS = /image|vision|multimodal|multi-modal|mmproj|video|media|ffmpeg|ffprobe/i;

/**
 * 錯誤訊息說的是哪一種（multimodal 兩種都算；media 不算：415 Unsupported Media Type 是請求格式的問題；
 * ffmpeg、ffprobe 是影片：解影片要用，錯誤可能只說找不到 ffmpeg；子 agent 第四輪複查 P3）
 */
const KIND_WORDS: Record<Media, RegExp> = { image: /image|vision|multi-?modal|mmproj/i, video: /video|multi-?modal|ffmpeg|ffprobe/i };
/**
 * 明確說不支援的說法（llama.cpp 沒載 mmproj：image input is not supported；vLLM：is not a multimodal model、The model is not multimodal、
 * Unknown part type；LM Studio 的純文字模型：does not support image inputs；OpenAI：image_url is only supported by certain models；
 * Unsloth Studio 那台電腦沒裝 FFmpeg：ffmpeg and ffprobe were not found，2026-12-09 實測：裝好之前每次都不收，不記的話每一輪都要先錄一段才被拒。
 * ffmpeg 只認「找不到、沒裝、不能用」：ffmpeg 處理失敗是這一段的問題；子 agent 第三、四輪複查 P3）
 */
const CANNOT_WORDS =
  /n[o']t support|unsupported|not (a )?multi-?modal|only supported|mmproj|not enabled|text[- ]only|no vision|(ffmpeg|ffprobe)[^.]{0,80}not (found|installed|available)|(not (found|installed|available)|could not find|cannot find|can't find)[^.]{0,40}(ffmpeg|ffprobe)|unknown (part|content) type/i;
/**
 * 太大、張數太多、超過上下文、格式讀不出來、編碼或 MIME 類型不收這類：這一張、這一段的問題，不是不能看（外部複查 P2；
 * 編碼與 MIME：第二次外部複查 P2，「Unsupported video codec: VP8」原本記成不能看影片，之後連相容的 MP4 都不送）
 */
const NOT_CAPABILITY_WORDS = /too (large|big|many|long)|exceed|maximum|at most|limit|size|dimension|resolution|pixel|bytes|context|token|format|decod|corrupt|codec|mime/i;
/**
 * vLLM 只看圖的模型不收影片：At most 0 video(s) may be provided（「at most」平常是張數太多，0 是完全不收；子 agent 第三輪複查 P3）。
 * 0 後面接小數（at most 0.5 MB）不算（子 agent 第四輪複查 P3）
 */
const NONE_ALLOWED = /\bat most 0(?![.,]?\d)/i;

/**
 * 錯誤在說內容的類型（LM Studio：'content' objects must have a 'type' field that is either 'text' or 'image_url'；
 * OpenAI：Supported values are: 'text', 'image_url', …）。Content-Type 標頭的錯誤不算（子 agent 第三輪複查 P3）
 */
const PART_TYPE_WORDS = /\b(content|part)s?\b(?!-type).{0,80}\btype\b|supported values/i;
/** 列出可以用的類型的那一段（OpenAI 的訊息前面寫了被拒的 video_url，只看後面列的；子 agent 第三輪複查 P3） */
const ALLOWED_LIST = /(?:supported values|either|one of)([\s\S]*)$/i;

/**
 * 錯誤訊息（拿掉模型名稱的）明確說這個模型不能看這一種（圖、影片）：才記住（記到重開 App）。
 * 沒說原因、說太大或太多的只拿掉這一次（2026-12-09 外部複查 P2）。
 * 錯誤列出可以用的內容類型、裡面沒有這一種（沒有 video_url）也算：LM Studio 的看圖模型不收影片時這樣回
 * （2026-12-09 實測；不記的話每一輪都要先錄一段才被拒）。strict：只認「提到這一種＋說不支援」（沒有重送成功把關的 required 用）
 */
function cannotSee(m: string, k: Media, strict = false): boolean {
  if (KIND_WORDS[k].test(m) && NONE_ALLOWED.test(m)) return true;
  if (NOT_CAPABILITY_WORDS.test(m)) return false;
  if (KIND_WORDS[k].test(m) && CANNOT_WORDS.test(m)) return true;
  if (strict || !PART_TYPE_WORDS.test(m)) return false;
  return !(ALLOWED_LIST.exec(m)?.[1] ?? m).toLowerCase().includes(`${k}_url`);
}

/** 錯誤只提到這一種（另一種沒提到） */
function mentionsOnly(m: string, k: Media): boolean {
  return KIND_WORDS[k].test(m) && !KIND_WORDS[k === "image" ? "video" : "image"].test(m);
}

/**
 * 回應到上限被截斷的說明（max：實際送出的上限；setting：設定值；maxOutput：模型每次最多能輸出的量）。
 * 到了模型的輸出上限（設定剛好等於它也算；複查）調高設定沒有用，建議換模型；照設定送的建議調高；其他是上下文不夠
 */
function truncatedMessage(max: number, setting: number, maxOutput?: number): string {
  const n = max.toLocaleString("en-US");
  if (maxOutput && max >= maxOutput) return `AI 的回應寫到上限（${n} 個 token）被截斷了。這個模型每次最多只能寫這麼多：可以請 AI 分段寫，或換輸出上限更大的模型。`;
  if (max >= setting) return `AI 的回應寫到上限（每次最多 ${n} 個 token）被截斷了。可以到「設定 → AI 行為」調高「每次回應最多幾個 token」。`;
  return `AI 的回應寫到上限（${n} 個 token）被截斷了。這次送出的內容加上回答，只有這麼多空間在模型的上下文裡：可以到「設定 → AI 行為」調低「上下文壓縮門檻」騰出空間，或換上下文更長的模型。`;
}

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

/**
 * 產圖請求的格式（2026-11-26 使用者定案：兩種都支援，設定「🖼 圖片與動畫」選）：
 * - openrouter：chat/completions＋modalities（OpenRouter；參考圖放在訊息裡）
 * - openai：images/generations（JSON）；有參考圖（美化、微調）時 images/edits（multipart，參考圖是檔案）
 */
export type ImageRequestFormat = "openrouter" | "openai";

/**
 * 產圖。referenceImages 給 data URL，可用來「美化」草圖、微調。回傳 data URL（服務回傳網址時下載下來）
 */
export async function generateImage(cfg: LlmConfig, model: string, prompt: string, referenceImages: string[] = [], format: ImageRequestFormat = "openrouter"): Promise<string> {
  const url = format === "openai" ? await openAiImage(cfg, model, prompt, referenceImages) : await openRouterImage(cfg, model, prompt, referenceImages);
  if (url.startsWith("data:")) return url;
  // 有些服務回傳網址：下載後轉 data URL
  cfg.guard?.();
  const res = await fetch(url, { signal: cfg.signal });
  const buf = new Uint8Array(await res.arrayBuffer());
  const type = res.headers.get("content-type") ?? "image/png";
  return `data:${type};base64,${toBase64(buf)}`;
}

async function openRouterImage(cfg: LlmConfig, model: string, prompt: string, referenceImages: string[]): Promise<string> {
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
  return url;
}

/** OpenAI 格式：回傳 b64_json（照 output_format 標類型，預設 png）或網址 */
async function openAiImage(cfg: LlmConfig, model: string, prompt: string, referenceImages: string[]): Promise<string> {
  const json = referenceImages.length
    ? await postJson(cfg, "/images/edits", () => {
        const form = new FormData();
        form.append("model", model);
        form.append("prompt", prompt);
        form.append("n", "1");
        referenceImages.forEach((ref, i) => {
          const blob = dataUrlBlob(ref);
          form.append(referenceImages.length > 1 ? "image[]" : "image", blob, `reference-${i + 1}.${blob.type.split("/")[1] || "png"}`);
        });
        return form;
      })
    : await postJson(cfg, "/images/generations", { model, prompt, n: 1 });
  const first = (json.data as Array<{ b64_json?: string; url?: string }> | undefined)?.[0];
  if (first?.b64_json) return `data:image/${typeof json.output_format === "string" ? json.output_format : "png"};base64,${first.b64_json}`;
  if (first?.url) return first.url;
  throw new LlmError("產圖模型沒有回傳圖片");
}

/** data URL → Blob（送 multipart 用） */
function dataUrlBlob(dataUrl: string): Blob {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl);
  if (!m) throw new LlmError("參考圖的格式不對");
  const type = m[1] || "image/png";
  if (!m[2]) return new Blob([decodeURIComponent(m[3])], { type });
  const bin = atob(m[3]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

/**
 * 產圖模型清單（設定頁用，2026-11-26）：OpenRouter 只列產圖模型（/models?output_modalities=image；/models 有幾百個聊天模型）；
 * 其他服務讀 /models
 */
export async function listImageModels(baseUrl: string, apiKey?: string): Promise<string[]> {
  const base = baseUrl.trim().replace(/\/+$/, "");
  const openrouter = /openrouter\.ai/i.test(base);
  const res = await fetch(openrouter ? `${base}/models?output_modalities=image` : `${base}/models`, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined, redirect: "error" });
  if (!res.ok) throw new Error(`服務回應 ${res.status}`);
  const json = (await res.json()) as { data?: unknown };
  return (Array.isArray(json.data) ? json.data : []).map((m) => String((m as Record<string, unknown> | null)?.id ?? "")).filter(Boolean);
}

/** 對話模型清單的一項（設定頁的家教與各角色模型用）：看圖、工具只有清單寫了才知道（OpenRouter 有；自己架的服務多半沒有） */
export interface ChatModelEntry {
  id: string;
  /** 免費模型（名稱結尾 :free，加上 openrouter/free；和次數上限的說明同一個規則） */
  free: boolean;
  images?: boolean;
  tools?: boolean;
}

/**
 * 對話模型清單（設定頁的「讀取模型清單」，2026-11-28 使用者實測 2.3）：讀 {API 網址}/models（OpenAI 標準格式，
 * OpenRouter、vLLM、LM Studio、llama.cpp、Ollama 都有），照名稱排序（OpenRouter 有幾百個，同一家的排在一起）。
 * 有金鑰就帶上（開了金鑰驗證的服務也讀得到）；不跟隨重新導向
 */
export async function listChatModels(baseUrl: string, apiKey?: string): Promise<ChatModelEntry[]> {
  const base = baseUrl.trim().replace(/\/+$/, "");
  const res = await fetch(`${base}/models`, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined, redirect: "error" });
  if (!res.ok) throw new Error(`服務回應 ${res.status}`);
  const json = (await res.json()) as { data?: unknown };
  const out: ChatModelEntry[] = [];
  for (const raw of Array.isArray(json.data) ? json.data : []) {
    const m = (raw ?? {}) as { id?: unknown; architecture?: { input_modalities?: unknown }; supported_parameters?: unknown };
    const id = String(m.id ?? "");
    if (!id) continue;
    const inputs = m.architecture?.input_modalities;
    const params = m.supported_parameters;
    out.push({ id, free: isFreeModel(id), ...(Array.isArray(inputs) ? { images: inputs.includes("image") } : {}), ...(Array.isArray(params) ? { tools: params.includes("tools") } : {}) });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** 選單上的文字：名稱，後面標上看圖、工具（清單有寫、而且支援的才標） */
export function chatModelLabel(m: ChatModelEntry): string {
  const marks = [m.images ? "👁 看圖" : "", m.tools ? "🔧 工具" : ""].filter(Boolean);
  return marks.length ? `${m.id}（${marks.join("・")}）` : m.id;
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export interface ModelCaps {
  /**
   * 能不能用原生工具呼叫。清單沒寫 supported_parameters（vLLM、LM Studio）時 undefined＝不知道，「自動」協定先用原生的；
   * 服務用 4xx 拒絕、還沒執行任何工具時原本就會改用 JSON 協定重來（第二次複查 P2：原本缺欄位就當成不支援）
   */
  tools?: boolean;
  /**
   * 能不能看圖。清單沒寫輸入類型時是 undefined（不知道），用的地方當成能、照送（2026-12-09 使用者定案；SPEC §12.6）：
   * 送了被拒時 chatCompletion 拿掉重送；錯誤訊息明確說不支援的才記住（rejectedMedia），之後這裡回傳 false。
   * 原本沒寫就當成不能，自架的視覺模型什麼圖都看不到
   */
  images?: boolean;
  /** 能直接看影片（模型清單的 input_modalities 有 video） */
  video?: boolean;
  /** 模型的上下文長度（token）；模型清單沒寫時是 undefined */
  contextLength?: number;
  /** 模型每次最多能輸出幾個 token（OpenRouter 的 top_provider.max_completion_tokens）；沒寫時是 undefined */
  maxOutput?: number;
}

/**
 * 查詢結果照「網址、模型、金鑰」分（複查 P2：查清單會帶金鑰，同一個網址換了金鑰，看得到的模型可能不一樣，
 * 例如每把金鑰能用的模型不同的代理服務）。只在記憶體裡
 */
const capsKey = (cfg: Pick<LlmConfig, "baseUrl" | "apiKey">, model: string) => `${cfg.baseUrl}|${model}|${cfg.apiKey ?? ""}`;
const capsCache = new Map<string, ModelCaps>();
/** 模型清單拿到了、但裡面沒有這個模型（例如自己架的服務）：送出對話前不再重查（capsOnce） */
const capsMissing = new Set<string>();
/**
 * 已經查過的模型能力（不送請求；還沒查過時 undefined）：對話框的用量列顯示上下文門檻用。
 * 照現在的網址、模型、金鑰取（和請求用的同一份；第四次複查 P3：原本另外記一份不分金鑰的，換金鑰後、
 * 送出下一輪之前顯示另一把金鑰的門檻，被取消的請求也會改到顯示）
 */
export function cachedModelCapabilities(baseUrl: string, model: string, apiKey: string | undefined): ModelCaps | undefined {
  return capsCache.get(capsKey({ baseUrl, apiKey: apiKey ?? "" }, model));
}

/** 查詢模型能力（是否支援 tools、是否能讀圖、上下文長度）。查不到時回傳 undefined。 */
export async function modelCapabilities(cfg: LlmConfig, model: string): Promise<ModelCaps | undefined> {
  return withRejectedMedia(cfg, model, await listedCapabilities(cfg, model));
}

/** 送了被拒過的（這個網址＋模型不能看圖、不能直接看影片）蓋過清單寫的；不能看圖的也當成不能看影片（子 agent 複查 P3） */
function withRejectedMedia(cfg: LlmConfig, model: string, caps: ModelCaps | undefined): ModelCaps | undefined {
  const r = rejectedMedia.get(rejectedKey(cfg, model));
  if (!r?.size) return caps;
  return { ...(caps ?? {}), ...(r.has("image") ? { images: false, video: false } : {}), ...(r.has("video") ? { video: false } : {}) };
}

/**
 * 記住這個網址＋模型不能看這些媒體（和當下記住的合併；只有錯誤訊息明確說不支援的才會走到這裡，見 cannotSee）。
 * 模型清單明確寫了能看的不記：多半是這一張太大、張數太多這類，不是不能看
 * （子 agent 複查 P3：原本 Claude 收到 5 MB 以上的圖被拒一次，整個 App 開著期間都不送圖）
 */
async function rememberMedia(cfg: LlmConfig, model: string, kinds: Set<Media>): Promise<void> {
  const listed = await capsOnce(cfg, model).catch(() => undefined);
  const add = [...kinds].filter((k) => !supports(listed, k));
  if (!add.length) return;
  const key = rejectedKey(cfg, model);
  rejectedMedia.set(key, new Set([...(rejectedMedia.get(key) ?? []), ...add]));
}

/** 模型清單寫的能力（查過的記在記憶體裡） */
async function listedCapabilities(cfg: LlmConfig, model: string): Promise<ModelCaps | undefined> {
  const key = capsKey(cfg, model);
  if (capsCache.has(key)) return capsCache.get(key);
  // 清單裡沒有的模型（例如自己架的服務）：不再每一輪重抓整份清單（subagent P3；原本是 vfs-list-depth 記下的已知取捨）
  if (capsMissing.has(key)) return undefined;
  cfg.guard?.();
  try {
    // 有金鑰就帶上（開了金鑰驗證的服務，例如 vLLM，查模型清單也要；複查 P2）；GET，不帶內容。
    // 不跟隨重新導向：帶著金鑰，和其他模型清單一樣（第二次複查 P2）
    const res = await fetch(`${cfg.baseUrl.replace(/\/$/, "")}/models`, { signal: cfg.signal, redirect: "error", ...(cfg.apiKey ? { headers: { Authorization: `Bearer ${cfg.apiKey}` } } : {}) });
    // 服務回錯誤：不讀內容、不記，下一次再查（第三次複查 P3：503 剛好帶了這個模型的資料，原本照用還快取起來）
    if (!res.ok) return undefined;
    const json = (await res.json()) as { data?: Array<{ id: string; context_length?: number; max_model_len?: number; supported_parameters?: string[]; architecture?: { input_modalities?: string[] }; top_provider?: { max_completion_tokens?: number | null } }> };
    // 讀清單時按了停止、撤回同意、換了網址或金鑰：不採用、不記（丟出的錯誤由下面接住；第五次複查 P3：
    // 原本照樣寫進快取，用量列改了，晚到的空清單還會記成「找不到模型」，下一輪跳過查詢）
    ensureActive(cfg);
    const m = json.data?.find((d) => d.id === model);
    if (!m) {
      // 清單真的拿到了才記（不是清單的不記，下一次再查）
      if (Array.isArray(json.data)) capsMissing.add(key);
      return undefined;
    }
    const out = m.top_provider?.max_completion_tokens;
    // 上下文長度：OpenRouter 寫 context_length；vLLM 寫 max_model_len（自己架的 vLLM 也算得出剩下的空間，不會送超過被拒）
    const ctx = m.context_length ?? m.max_model_len;
    const params = m.supported_parameters;
    const inputs = m.architecture?.input_modalities;
    const caps: ModelCaps = {
      tools: Array.isArray(params) ? params.includes("tools") : undefined,
      images: Array.isArray(inputs) ? inputs.includes("image") : undefined,
      video: Array.isArray(inputs) ? inputs.includes("video") : undefined,
      contextLength: typeof ctx === "number" && ctx > 0 ? ctx : undefined,
      maxOutput: typeof out === "number" && out > 0 ? out : undefined,
    };
    capsCache.set(key, caps);
    return caps;
  } catch {
    return undefined;
  }
}
