// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * LLM Rerank（SPEC §12.8，2026-11-24 定案；參考 TCM-Meridian）：語意搜尋先照向量相似度取「Rerank 數量」段，
 * 每段請 LLM 打一個 0～1 的分數，再取分數最高的「匯入片段數量」段。
 *
 * - 每段送一次 OpenAI 相容的 /chat/completions（30 段放在同一個請求裡，4B 的模型幾乎全給 1，分不出好壞）。
 * - 不設溫度（用服務的預設值）；取回覆裡的第一個數字當分數，thinking 模型的 <think>…</think> 先拿掉。
 * - 並行數：同時送出幾段（預設 1）；結果照原本的順序收回。
 * - 某一段失敗：算 0 分。服務連不上、設定錯誤（401、403、404、400）：後面的不再送，由呼叫的人改照向量相似度。
 * - 不跟隨重新導向（redirect: "error"）：同意的是這個網址，轉到別的網址時不能把問題和片段送過去（第一輪複查）。
 */

export interface RerankConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  /** 先照向量相似度取幾段來打分（大於匯入片段數量） */
  count: number;
  /** 同時送出幾段 */
  concurrency: number;
}

export const RERANK_DEFAULTS = { count: 30, concurrency: 1 } as const;
/** Rerank 數量最多 100；並行數 1～20 */
export const RERANK_RANGE = { count: { max: 100 }, concurrency: { min: 1, max: 20 } } as const;

/** 評分量表（學習用的通用版） */
export const RERANK_SYSTEM = `你是學習資料的搜尋評分員。給你一個問題和一段資料，判斷這段資料能不能用來回答這個問題。
評分（0 到 1）：
- 1.0：直接、完整地回答了問題。
- 0.8：回答了問題的主要部分，細節不完整。
- 0.6：和問題的主題相符，有一部分可以用來回答。
- 0.4：提到問題裡的概念或名詞，但沒有回答問題。
- 0.2：只是沾上邊，幾乎沒有用。
- 0.0：和問題無關。
只輸出一個 0 到 1 的數字（例如 0.6），不要解釋、不要單位、不要其他文字。`;

export function rerankMessages(query: string, passage: string): Array<{ role: "system" | "user"; content: string }> {
  return [
    { role: "system", content: RERANK_SYSTEM },
    { role: "user", content: `問題：${query}\n\n資料：${passage}\n\n分數（0～1）：` },
  ];
}

/** 回覆 → 分數（0～1，帶符號讀：-0.65 算 0）；找不到數字時 null。thinking 模型的 <think>…</think>（含沒寫完的）先拿掉 */
export function parseScore(text: string): number | null {
  const clean = text.replace(/<think>[\s\S]*?(<\/think>|$)/gi, " ");
  const m = /[-−]?\d*\.?\d+/.exec(clean);
  if (!m) return null;
  const n = Number(m[0].replace("−", "-"));
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
}

/** 整個 Rerank 不能做（服務連不上、設定錯誤、設定已經變更）：呼叫的人改照向量相似度 */
export class RerankUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RerankUnavailable";
  }
}

/** 打一段的分數；回覆裡沒有數字時 null（算失敗） */
export type ScoreFn = (query: string, passage: string, signal?: AbortSignal) => Promise<number | null>;

/** 設定已經改了（撤回同意、換了服務或模型）：已停止送出 */
export const RERANK_REVOKED = "Rerank 的設定已經變更（或撤回了同意），已停止送出資料";

/**
 * OpenAI 相容的 /chat/completions 打分。allowed：每一段送出前再確認一次設定還有效。
 * 連不上、401／403／404／400 丟出 RerankUnavailable（後面的不再送）；其他錯誤（429、5xx）這一段算失敗（null）
 */
export function httpRerankScore(cfg: Pick<RerankConfig, "baseUrl" | "model" | "apiKey">, allowed?: () => boolean): ScoreFn {
  return async (query, passage, signal) => {
    if (allowed && !allowed()) throw new RerankUnavailable(RERANK_REVOKED);
    let res: Response;
    try {
      res = await fetch(`${cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}) },
        body: JSON.stringify({ model: cfg.model, messages: rerankMessages(query, passage) }),
        signal,
        redirect: "error",
      });
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      throw new RerankUnavailable(`Rerank 服務連不上（${cfg.baseUrl}；LM Studio 有開嗎？網址會轉到別的地方時也不送）`);
    }
    // 讀回應內容時被中止（按了停止、撤回同意）：照樣往外丟，不當成「沒有分數」（第一輪複查）
    const json = (await res.json().catch((e: unknown) => {
      if ((e as Error).name === "AbortError") throw e;
      return {};
    })) as { choices?: Array<{ message?: { content?: string }; finish_reason?: string }>; error?: { message?: string } | string };
    if (!res.ok) {
      const msg = typeof json.error === "string" ? json.error : json.error?.message;
      const text = `Rerank 服務回傳錯誤 ${res.status}${msg ? `：${msg}` : ""}`;
      if ([400, 401, 403, 404].includes(res.status)) throw new RerankUnavailable(text);
      return null;
    }
    // 寫到服務的上限被截斷：分數可能只寫了一半（0.95 截成 0.9），這一段算沒有分數（第二次複查 P3）
    if (json.choices?.[0]?.finish_reason === "length") return null;
    return parseScore(json.choices?.[0]?.message?.content ?? "");
  };
}

export interface RerankResult {
  /** 照原本的順序：每段的分數（失敗是 null） */
  scores: Array<number | null>;
  /** 失敗的段數 */
  failed: number;
  /** 送出前發現不用了、沒有送的段數（skip；分數是 null，不算失敗） */
  skipped: number;
  /** 實際的並行數 */
  concurrency: number;
  ms: number;
}

/**
 * 替每一段打分（並行數 concurrency，結果照原本的順序）。
 * signal 停止時：還沒送出的不送，丟出 AbortError。整個不能做（RerankUnavailable）時：還沒送出的不送，丟出那個錯誤
 */
export async function rerankPassages(
  query: string,
  passages: string[],
  score: ScoreFn,
  opts: { concurrency: number; signal?: AbortSignal; skip?: (i: number) => boolean },
): Promise<RerankResult> {
  const t0 = Date.now();
  const scores: Array<number | null> = passages.map(() => null);
  let failed = 0;
  let skipped = 0;
  let stop: Error | null = null;
  let next = 0;
  const concurrency = Math.max(1, Math.min(Math.round(opts.concurrency) || 1, passages.length || 1));
  const worker = async () => {
    for (;;) {
      if (stop) return;
      if (opts.signal?.aborted) {
        stop = new DOMException("已停止", "AbortError");
        return;
      }
      const i = next++;
      if (i >= passages.length) return;
      // 每一段送出前再確認還要不要（例如那個學習包開始全部重算了）
      if (opts.skip?.(i)) {
        skipped++;
        continue;
      }
      try {
        const s = await score(query, passages[i], opts.signal);
        scores[i] = s;
        if (s === null) failed++;
      } catch (e) {
        if ((e as Error).name === "AbortError" || e instanceof RerankUnavailable) {
          stop ??= e as Error;
          return;
        }
        failed++;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  if (stop) throw stop;
  return { scores, failed, skipped, concurrency, ms: Date.now() - t0 };
}

/** 服務上的模型清單（設定頁用；語音辨識、LLM 校稿、對齊服務也用這個） */
export async function listRerankModels(baseUrl: string, apiKey?: string): Promise<string[]> {
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/models`, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, redirect: "error" });
  // 錯誤的回應（例如 404 加 JSON 的錯誤說明）不當成空清單（2026-11-26 第一次複查 P3）
  if (!res.ok) throw new Error(`服務回應 ${res.status}`);
  const json = (await res.json()) as { data?: Array<{ id?: string }> };
  return (json.data ?? []).map((m) => String(m.id ?? "")).filter(Boolean);
}

/** 「測試 Rerank」的範例（不用學習資料）：一段答得到、一段有關、一段無關 */
export const RERANK_SAMPLE = {
  query: "植物的光合作用需要哪些原料？",
  passages: [
    { label: "答得到", text: "光合作用是植物利用光能，把二氧化碳和水合成葡萄糖，同時放出氧氣的過程，主要在葉綠體中進行。" },
    { label: "有關", text: "葉綠體是植物細胞中含有葉綠素的胞器，葉子看起來是綠色的就是因為葉綠素。" },
    { label: "無關", text: "唐朝的首都是長安，是當時世界上人口最多的城市之一。" },
  ],
} as const;
