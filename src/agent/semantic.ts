// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 語意搜尋（SPEC §12.8）：在虛擬檔案系統的文字檔上切段、算向量、找最相近的幾段。
 *
 * - 向量模型：任何 OpenAI 相容的 /v1/embeddings 服務（例如本機的 LM Studio），用 HTTP 取得，不需要額外的套件。
 * - 切段：盡量整行放進一段（每段長度是上限）；單一行太長時切開，盡量切在句尾；重疊也盡量是整行。
 * - 向量依段落內容的雜湊快取；模型或切段設定不同時，舊的全部作廢。
 * - 相似度：向量先正規化，比內積（餘弦相似度），直接逐段算。
 */
import { textLines } from "./paging";
import type { RerankConfig } from "./rerank";

export interface SemanticConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  /** 每段最多幾個字 */
  chunkChars: number;
  /** 重疊約幾個字 */
  overlapChars: number;
  topK: number;
  /** 查詢前綴（Qwen3 的向量模型建議加一句檢索指令） */
  queryPrefix: string;
  /** LLM Rerank（開啟、有模型、本機或已同意時才有） */
  rerank?: RerankConfig;
}

export const SEMANTIC_DEFAULTS = { baseUrl: "http://127.0.0.1:1234/v1", chunkChars: 500, overlapChars: 100, topK: 10 } as const;
export const QWEN3_QUERY_PREFIX = "Instruct: Given a question, retrieve passages that answer the question\nQuery: ";

/** 模型名稱含 qwen3-embedding 時預設加檢索指令 */
export function defaultQueryPrefix(model: string): string {
  return /qwen3[-_]?embedding/i.test(model) ? QWEN3_QUERY_PREFIX : "";
}

/** 本機的網址：資料不出電腦，不用另外同意。只認 localhost、::1 與 127.x.x.x（127.example.com 這種網域名稱不算） */
export function isLocalUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return h === "localhost" || h === "::1" || /^127(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(h);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 切段
// ---------------------------------------------------------------------------

export interface Chunk {
  /** 第幾行到第幾行（1 起算） */
  from: number;
  to: number;
  text: string;
}

const SENTENCE_END = /[。！？!?；;]/;

/** 太長的一行切成幾段，盡量切在句尾 */
function splitLong(line: string, max: number): string[] {
  const out: string[] = [];
  let rest = line;
  while (rest.length > max) {
    let cut = -1;
    for (let i = max; i > max / 2; i--) {
      if (SENTENCE_END.test(rest[i - 1])) {
        cut = i;
        break;
      }
    }
    if (cut < 0) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) out.push(rest);
  return out;
}

export function chunkText(text: string, chunkChars: number, overlapChars: number): Chunk[] {
  const max = Math.max(50, Math.round(chunkChars));
  const overlap = Math.max(0, Math.min(Math.round(overlapChars), Math.floor(max / 2)));
  const segs: Array<{ line: number; text: string }> = [];
  textLines(text).forEach((l, i) => {
    if (l.length > max) for (const piece of splitLong(l, max)) segs.push({ line: i + 1, text: piece });
    else segs.push({ line: i + 1, text: l });
  });
  const size = (list: typeof segs) => list.reduce((n, s) => n + s.text.length + 1, 0);
  const out: Chunk[] = [];
  let cur: typeof segs = [];
  const emit = () => {
    const body = cur.map((s) => s.text).join("\n");
    if (body.trim()) out.push({ from: cur[0].line, to: cur[cur.length - 1].line, text: body });
  };
  for (const seg of segs) {
    if (cur.length && size(cur) + seg.text.length > max) {
      emit();
      // 重疊：從上一段的結尾往回取整行，約 overlap 字
      const tail: typeof segs = [];
      for (let k = cur.length - 1; k >= 0 && size(tail) + cur[k].text.length + 1 <= overlap; k--) tail.unshift(cur[k]);
      cur = size(tail) + seg.text.length > max ? [] : tail;
    }
    cur.push(seg);
  }
  if (cur.length) emit();
  return out;
}

// ---------------------------------------------------------------------------
// 向量
// ---------------------------------------------------------------------------

export class EmbeddingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmbeddingError";
  }
}

/** 一次送幾段 */
export const EMBED_BATCH = 16;

export type EmbedFn = (inputs: string[], signal?: AbortSignal) => Promise<Float32Array[]>;

/** 向量長度變成 1（之後比內積就是餘弦相似度） */
export function normalize(v: ArrayLike<number>): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  const s = n > 0 ? 1 / Math.sqrt(n) : 0;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] * s;
  return out;
}

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

/** 設定已經改了（撤回同意、換了服務或模型）：已停止送出 */
export const EMBEDDING_REVOKED = "向量服務的設定已經變更（或撤回了同意），已停止送出資料";

/**
 * OpenAI 相容的 /embeddings（LM Studio、OpenRouter 等）。
 * allowed：每一批送出前再確認一次設定還有效（使用者撤回同意後，進行中的工作不會再送資料）。
 */
export function httpEmbed(cfg: Pick<SemanticConfig, "baseUrl" | "model" | "apiKey">, allowed?: () => boolean): EmbedFn {
  return async (inputs, signal) => {
    const out: Float32Array[] = [];
    for (let i = 0; i < inputs.length; i += EMBED_BATCH) {
      if (allowed && !allowed()) throw new EmbeddingError(EMBEDDING_REVOKED);
      const batch = inputs.slice(i, i + EMBED_BATCH);
      let res: Response;
      try {
        res = await fetch(`${cfg.baseUrl.replace(/\/$/, "")}/embeddings`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}) },
          body: JSON.stringify({ model: cfg.model, input: batch }),
          signal,
          // 不跟隨重新導向：同意的是這個網址（LLM Rerank 第一輪複查，向量服務一起改）
          redirect: "error",
        });
      } catch (e) {
        if ((e as Error).name === "AbortError") throw e;
        throw new EmbeddingError(`向量服務連不上（${cfg.baseUrl}；LM Studio 有開嗎？網址會轉到別的地方時也不送）`);
      }
      // 讀回應內容時被中止：照樣往外丟
      const json = (await res.json().catch((e: unknown) => {
        if ((e as Error).name === "AbortError") throw e;
        return {};
      })) as { data?: Array<{ embedding?: number[]; index?: number }>; error?: { message?: string } | string };
      if (!res.ok || !json.data) {
        const msg = typeof json.error === "string" ? json.error : json.error?.message;
        throw new EmbeddingError(`向量服務回傳錯誤 ${res.status}${msg ? `：${msg}` : ""}`);
      }
      const rows = [...json.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      if (rows.length !== batch.length || rows.some((r) => !Array.isArray(r.embedding))) throw new EmbeddingError("向量服務回傳的筆數不對");
      for (const r of rows) out.push(normalize(r.embedding!));
    }
    return out;
  };
}

/** 服務上的模型清單（設定頁用） */
export async function listEmbeddingModels(baseUrl: string, apiKey?: string): Promise<string[]> {
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/models`, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, redirect: "error" });
  // 錯誤的回應不當成空清單（2026-11-26 第一次複查 P3）
  if (!res.ok) throw new Error(`服務回應 ${res.status}`);
  const json = (await res.json()) as { data?: Array<{ id?: string }> };
  return (json.data ?? []).map((m) => String(m.id ?? "")).filter(Boolean);
}

/** 段落內容的雜湊（cyrb53，16 個十六進位字） */
export function chunkKey(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

/** 向量快取的設定簽名：服務網址、模型、切段設定不同時，舊的全部作廢（不同服務上同名的模型，向量也不一樣） */
export function cacheSignature(cfg: Pick<SemanticConfig, "baseUrl" | "model" | "chunkChars" | "overlapChars">): string {
  return `${cfg.baseUrl.trim().replace(/\/+$/, "")}|${cfg.model.trim()}|${Math.round(cfg.chunkChars)}|${Math.round(cfg.overlapChars)}`;
}
