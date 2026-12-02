// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 上下文的管理（SPEC §12.8）：
 *
 * - 對話歷史分批移除：16 輪以內全帶，之後每滿 16 輪一次移掉最舊的 8 輪（快取每 8 輪才失效一次）。
 * - 同一輪依大小修剪：送出前估計大小，超過有效門檻的 70% 時，從最舊的工具結果開始換成一行說明，
 *   降到 50% 以下為止；最近 2 個結果一定保留。
 * - 改白板的工具只回傳修改過程；最新的白板與塗鴉牆每一步重新附在最後（loop.ts），前面的訊息不用改。
 * - 要另外標記才快取的模型（Claude 等），在固定內容與對話歷史的結尾加快取標記。
 */
import type { ChatMsg, ContentPart } from "./openrouter";
import { clampMaxTokens, READ_LIMIT_RANGE, readLimit, type Settings } from "../lib/settings";

/** 對話歷史至少保留幾輪、一次移掉幾輪 */
export const HISTORY_MIN = 8;
export const HISTORY_BATCH = 8;

/** 對話歷史保留幾輪（總共 n 輪）：16 輪以內全帶；之後保留 8～15 輪 */
export function historyKeep(n: number): number {
  if (n < HISTORY_MIN + HISTORY_BATCH) return n;
  return n - Math.floor((n - HISTORY_MIN) / HISTORY_BATCH) * HISTORY_BATCH;
}

/** 上下文壓縮門檻的預設值與範圍（token） */
export const CONTEXT_LIMIT_DEFAULT = 128000;
export const CONTEXT_LIMIT_RANGE = { min: 16000, max: 2000000 } as const;

/** 有效門檻 = min(設定, 模型上下文長度 × 80%) */
export function effectiveLimit(setting: number | undefined, modelContext?: number): number {
  const s = Number.isFinite(setting) && setting! > 0 ? setting! : CONTEXT_LIMIT_DEFAULT;
  return modelContext ? Math.min(s, Math.floor(modelContext * 0.8)) : s;
}

/**
 * 每次回應實際送出的上限（max_tokens；2026-11-27）：設定的「每次回應最多幾個 token」；模型的上下文長度查得到時，
 * 不超過「模型上下文 − 有效門檻」（輸入最多到門檻，輸入加輸出才不會超過模型的上下文；有些服務超過就直接回錯誤）；
 * 模型每次最多能輸出的量（maxOutput）查得到時也不超過它（很多 128k 的模型只能輸出 8k、16k；subagent P2）。
 * 家教安排對話歷史時預留給回答的空間也是這個數字
 */
/** 送出前估算請求大小時留的餘裕（模型上下文的比例）：估算是用字數算的，不是模型真正的 token */
export const OUTPUT_MARGIN = 0.05;

/**
 * 這次組好的請求之外，模型的上下文還剩多少給回答（複查 P2）：模型上下文 − 訊息與工具定義的估算 − 餘裕。
 * 白板一改，同一步會附改前、改後兩份白板，輸入可能超過壓縮門檻，只照門檻算的上限會讓輸入加輸出超過模型的上下文
 */
export function roomForOutput(modelContext: number, messages: ChatMsg[], tools?: unknown): number {
  const prompt = estimateMessages(messages) + (tools ? estimateTokens(JSON.stringify(tools)) : 0);
  return modelContext - prompt - Math.ceil(modelContext * OUTPUT_MARGIN);
}

export function outputTokens(setting: number | undefined, contextSetting: number | undefined, modelContext?: number, maxOutput?: number): number {
  const s = clampMaxTokens(setting);
  // 有效門檻最多是模型上下文的 80%，所以至少留兩成給輸出
  const room = modelContext ? Math.min(s, modelContext - effectiveLimit(contextSetting, modelContext)) : s;
  return maxOutput ? Math.min(room, maxOutput) : room;
}

/** 每次讀取最多佔有效門檻的幾成（字數照 token 算：中文一字約一 token） */
export const READ_SHARE = 0.2;

/**
 * 這一輪每次讀取的字數上限（SPEC §12.8）：設定值，但不超過有效門檻的 1/5，最少照設定的下限。
 * 同一輪的修剪一定留最近兩筆結果，兩筆最多佔有效門檻的 2/5（2026-11-25 複查 P2：讀取上限調到 12,000 之後，
 * 24k 的小模型連讀兩份中文教材就超過視窗）。一般的模型（128k）照設定
 */
export function readLimitFor(s: Settings, modelContext?: number): number {
  const cap = Math.floor(effectiveLimit(s.contextLimit, modelContext) * READ_SHARE);
  return Math.max(READ_LIMIT_RANGE.min, Math.min(readLimit(s), cap));
}

const CJK = /[⺀-鿿　-〿가-힯豈-﫿＀-￯]/g;
/** 每張圖大約算幾個 token（估算用） */
const IMAGE_TOKENS = 1000;
/** 直接看影片（view_video）：一段影片大約的 token 數 */
const VIDEO_TOKENS = 20000;

/** 估算 token：中日韓文字一個字算 1，其他每 4 個字元算 1 */
export function estimateTokens(text: string): number {
  const cjk = (text.match(CJK) ?? []).length;
  return Math.ceil(cjk + (text.length - cjk) / 4);
}

const CJK_ONE = new RegExp(CJK.source);

/**
 * 從開頭（fromEnd 時從結尾）取多少個字元，估算的 token 不超過 tokens：和 estimateTokens 同一套算法逐字累計，
 * 中英混雜時也準（Q65）。不會切在兩個 UTF-16 單位中間（表情符號等）。
 */
export function charsWithinTokens(text: string, tokens: number, fromEnd = false): number {
  let used = 0;
  let n = 0;
  while (n < text.length) {
    const w = CJK_ONE.test(text[fromEnd ? text.length - 1 - n : n]) ? 1 : 0.25;
    if (used + w > tokens) break;
    used += w;
    n++;
  }
  if (n > 0 && n < text.length) {
    const edge = text.charCodeAt(fromEnd ? text.length - n : n - 1);
    if (fromEnd ? edge >= 0xdc00 && edge <= 0xdfff : edge >= 0xd800 && edge <= 0xdbff) n--;
  }
  return n;
}

export function estimateMessage(m: ChatMsg): number {
  let n = 4;
  if (typeof m.content === "string") n += estimateTokens(m.content);
  else if (Array.isArray(m.content)) for (const p of m.content) n += p.type === "text" ? estimateTokens(p.text) : p.type === "video_url" ? VIDEO_TOKENS : IMAGE_TOKENS;
  for (const c of m.tool_calls ?? []) n += estimateTokens(c.function.arguments) + 8;
  return n;
}

export function estimateMessages(msgs: ChatMsg[], from = 0): number {
  let n = 0;
  for (let i = from; i < msgs.length; i++) n += estimateMessage(msgs[i]);
  return n;
}

/** 這一輪的一個工具結果（或工具產生的圖片）在訊息裡的位置 */
export interface StepRecord {
  index: number;
  /** 例如「第 3 步 read /course/ch01/s01/lecture.md 第 1–120 行」 */
  label: string;
  trimmed?: boolean;
  /** 第幾步 */
  step?: number;
  /** 工具產生的圖片與影片（原生工具協定另外放一則訊息），跟著同一步的工具結果保留 */
  media?: boolean;
  /**
   * 附了指引全文、還沒送給模型過：這次送出前不修剪，送出之後照一般的規則（SPEC §12.10）。
   * 同一步「讀指引＋好幾次 run_python」時全文只附在第一筆，不在最近兩筆裡；被裁掉的話模型從沒看過指引，
   * 下一步又被擋、又附在第一筆，可能整輪都執行不到（另一個 AI 第三次審查 P2）
   */
  holdUntilSent?: boolean;
}

/**
 * 依大小修剪：estimate 超過 limit 的 70% 時，從最舊的工具結果開始換成一行說明，降到 50% 以下為止。
 * 最近 2 個工具結果一定保留，它們那一步產生的圖片與影片也一起保留。回傳修剪後的估計值與換掉了幾個。
 */
export function trimToolResults(msgs: ChatMsg[], records: StepRecord[], estimate: number, limit: number): { estimate: number; trimmed: number } {
  if (estimate <= limit * 0.7) return { estimate, trimmed: 0 };
  const recent = records.filter((r) => !r.media).slice(-2);
  const steps = new Set(recent.map((r) => r.step).filter((s) => s != null));
  const keep = new Set([...recent.map((r) => r.index), ...records.filter((r) => r.media && r.step != null && steps.has(r.step)).map((r) => r.index)]);
  let est = estimate;
  let trimmed = 0;
  for (const r of records) {
    if (est <= limit * 0.5) break;
    if (r.trimmed || r.holdUntilSent || keep.has(r.index)) continue;
    const m = msgs[r.index];
    const before = estimateMessage(m);
    m.content = `（${r.label}：結果已省略以節省空間；需要時再執行一次）`;
    r.trimmed = true;
    est -= before - estimateMessage(m);
    trimmed++;
  }
  return { estimate: est, trimmed };
}

/** 要另外標記才快取的模型（OpenRouter 的 cache_control） */
export function needsCacheMarkers(model: string): boolean {
  return /^(anthropic|google)\//i.test(model.trim()) || /claude/i.test(model);
}

/** 在指定的訊息結尾加上快取標記（回傳新的陣列，原本的訊息不變） */
export function withCacheMarkers(msgs: ChatMsg[], indices: number[]): ChatMsg[] {
  const marks = new Set(indices.filter((i) => i >= 0 && i < msgs.length));
  return msgs.map((m, i) => {
    if (!marks.has(i) || m.content == null) return m;
    const parts: ContentPart[] = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content.map((p) => ({ ...p }));
    for (let k = parts.length - 1; k >= 0; k--) {
      const p = parts[k];
      if (p.type === "text") {
        parts[k] = { ...p, cache_control: { type: "ephemeral" } };
        return { ...m, content: parts };
      }
    }
    return m;
  });
}
