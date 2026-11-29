// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 旁白的逐字時間與念錯檢查（SPEC §11.6）。
 *
 * - 對齊服務（強制對齊）：聲音＋原稿 → 每個字的開始、結束時間（自己架的 qwen3-forced-aligner，`POST /audio/alignments`，
 *   只收 multipart/form-data；2026-11-25 實測約 0.25 秒）。
 * - 語音辨識服務的逐字時間（OpenAI 相容的 verbose_json＋timestamp_granularities[]=word，JSON 的 input_audio）：
 *   辨識出的字用編輯距離對回原稿。也用來檢查念錯（轉回的文字和原稿差多少）。
 */
import { VoiceServiceError, VOICE_REVOKED, type VoiceServiceConfig } from "../agent/voiceServices";

export interface WordTime {
  word: string;
  /** 秒 */
  start: number;
  end: number;
}

/** 原稿裡一個字（標點、空白以外）的時間 */
export interface CharTime {
  /** 在原稿裡的位置 */
  index: number;
  start: number;
  end: number;
}

const authHeader = (key?: string): Record<string, string> => (key ? { Authorization: `Bearer ${key}` } : {});

/** 標點、符號、空白不算字（念錯比對、逐字時間都跳過） */
export const isSpoken = (ch: string): boolean => /[\p{L}\p{N}]/u.test(ch);

function readWords(json: unknown): WordTime[] {
  const list = (json as { words?: unknown })?.words;
  if (!Array.isArray(list)) return [];
  const out: WordTime[] = [];
  for (const w of list) {
    const r = w as Record<string, unknown>;
    const word = typeof r.word === "string" ? r.word : typeof r.text === "string" ? r.text : "";
    const start = Number(r.start);
    const end = Number(r.end);
    if (word && Number.isFinite(start) && Number.isFinite(end) && end >= start) out.push({ word, start, end });
  }
  return out;
}

async function post(url: string, init: RequestInit, what: string): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, method: "POST", redirect: "error" });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new VoiceServiceError(`${what}連不上（${url}；服務有開嗎？要允許跨來源請求（CORS）；網址會轉到別的地方時也不送）`);
  }
  const json = (await res.json().catch((e: unknown) => {
    if ((e as Error).name === "AbortError") throw e;
    return {};
  })) as Record<string, unknown>;
  if (!res.ok) {
    const err = json.error as { message?: string } | string | undefined;
    const msg = typeof err === "string" ? err : (err?.message ?? "");
    throw new VoiceServiceError(`${what}回傳錯誤 ${res.status}${msg ? `：${msg}` : ""}`);
  }
  return json;
}

/** 強制對齊：聲音（WAV）＋原稿 → 逐字時間 */
export async function requestAlignment(
  cfg: VoiceServiceConfig,
  wav: Uint8Array,
  text: string,
  opts: { signal?: AbortSignal; allowed?: () => boolean } = {},
): Promise<WordTime[]> {
  if (opts.allowed && !opts.allowed()) throw new VoiceServiceError(VOICE_REVOKED);
  const form = new FormData();
  form.append("model", cfg.model);
  form.append("language", "Chinese");
  form.append("text", text);
  form.append("file", new Blob([wav.slice()], { type: "audio/wav" }), "narration.wav");
  const json = await post(`${cfg.baseUrl.replace(/\/+$/, "")}/audio/alignments`, { headers: authHeader(cfg.apiKey), body: form, signal: opts.signal }, "對齊服務");
  if (opts.allowed && !opts.allowed()) throw new VoiceServiceError(VOICE_REVOKED);
  const words = readWords(json);
  if (!words.length) throw new VoiceServiceError("對齊服務沒有回傳逐字時間");
  return words;
}

function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** 語音辨識＋逐字時間（verbose_json）：辨識出的文字與每個字的時間 */
export async function requestAsrWords(
  cfg: VoiceServiceConfig,
  wav: Uint8Array,
  opts: { signal?: AbortSignal; allowed?: () => boolean } = {},
): Promise<{ text: string; words: WordTime[] }> {
  if (opts.allowed && !opts.allowed()) throw new VoiceServiceError(VOICE_REVOKED);
  const json = await post(
    `${cfg.baseUrl.replace(/\/+$/, "")}/audio/transcriptions`,
    {
      headers: { "Content-Type": "application/json", ...authHeader(cfg.apiKey) },
      body: JSON.stringify({ model: cfg.model, input_audio: { data: base64(wav), format: "wav" }, language: "zh", response_format: "verbose_json", timestamp_granularities: ["word"] }),
      signal: opts.signal,
    },
    "語音辨識服務",
  );
  if (opts.allowed && !opts.allowed()) throw new VoiceServiceError(VOICE_REVOKED);
  return { text: typeof json.text === "string" ? json.text.trim() : "", words: readWords(json) };
}

/** 比對用的字：只留字母、數字、漢字，英文不分大小寫 */
function spokenChars(s: string): Array<{ ch: string; index: number }> {
  const out: Array<{ ch: string; index: number }> = [];
  let index = 0;
  for (const ch of s) {
    if (isSpoken(ch)) out.push({ ch: ch.toLowerCase(), index });
    index += ch.length;
  }
  return out;
}

/** 編輯距離的對應：a 的第 i 個字對到 b 的第幾個（相同或替換才對；插入、刪除的沒有） */
function editAlign(a: string[], b: string[]): { pairs: Array<number | null>; distance: number } {
  const n = a.length;
  const m = b.length;
  const d: number[][] = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  const pairs: Array<number | null> = new Array(n).fill(null);
  for (let i = n, j = m; i > 0 || j > 0; ) {
    if (i > 0 && j > 0 && d[i][j] === d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)) {
      pairs[i - 1] = j - 1;
      i--;
      j--;
    } else if (i > 0 && d[i][j] === d[i - 1][j] + 1) i--;
    else j--;
  }
  return { pairs, distance: d[n][m] };
}

/** 念錯的比例：去掉標點與空白後，和原稿的編輯距離 ÷ 原稿的字數（0～；原稿沒有字時 0） */
export function mismatchRatio(original: string, recognized: string): number {
  const a = spokenChars(original).map((c) => c.ch);
  if (!a.length) return 0;
  return editAlign(a, spokenChars(recognized).map((c) => c.ch)).distance / a.length;
}

/** 超過這個比例才算念錯（漏字、重複、念成別的；異體字只差一兩個字不算，SPEC §11.6） */
export const MISMATCH_LIMIT = 0.15;

/**
 * 原稿每個字的時間：服務回傳的字（一個詞的時間平均分給它的每個字）用編輯距離對回原稿；
 * 對不到的字照前後對到的字內插（開頭、結尾對不到時用最近的）。沒有任何字對到時回傳空陣列
 */
export function charTimes(text: string, words: WordTime[]): CharTime[] {
  const orig = spokenChars(text);
  const got: Array<{ ch: string; start: number; end: number }> = [];
  for (const w of words) {
    const chars = spokenChars(w.word);
    const step = chars.length ? (w.end - w.start) / chars.length : 0;
    chars.forEach((c, k) => got.push({ ch: c.ch, start: w.start + step * k, end: w.start + step * (k + 1) }));
  }
  if (!orig.length || !got.length) return [];
  const { pairs } = editAlign(
    orig.map((c) => c.ch),
    got.map((c) => c.ch),
  );
  if (pairs.every((p) => p === null)) return [];
  const out: CharTime[] = orig.map((c, i) => {
    const p = pairs[i];
    return { index: c.index, start: p === null ? NaN : got[p].start, end: p === null ? NaN : got[p].end };
  });
  // 對不到的：前後對到的字之間平均分
  for (let i = 0; i < out.length; ) {
    if (!Number.isNaN(out[i].start)) {
      i++;
      continue;
    }
    let j = i;
    while (j < out.length && Number.isNaN(out[j].start)) j++;
    const before = i > 0 ? out[i - 1].end : j < out.length ? out[j].start : 0;
    const after = j < out.length ? out[j].start : before;
    const step = (after - before) / (j - i);
    for (let k = i; k < j; k++) {
      out[k].start = before + step * (k - i);
      out[k].end = before + step * (k - i + 1);
    }
    i = j;
  }
  return out;
}
