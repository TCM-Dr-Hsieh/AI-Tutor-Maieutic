// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 每一輪畫圖、AI 產圖、動畫的次數上限（2026-11-26 使用者定案：拆成三個，設定頁「🖼 圖片與動畫」可以調，1～50）。
 *
 * - 畫圖：draw_figure（靜態圖）、draw_chem、annotate_image（本機畫，不花錢）
 * - AI 產圖：generate_image、edit_image（要花錢、比較慢）
 * - 動畫：draw_figure 有 animation（含重畫）
 *
 * 原本畫圖與產圖共用每輪 4 次（畫了 3 張圖形就只剩 1 次產圖），而且數字寫死在系統提示、工具說明、指引裡。
 * 現在那些文字寫佔位符（LIMIT_TOKENS），送給模型前用 fillLimits 換成設定的數字，AI 才知道實際的上限。
 */

export interface RoundLimits {
  /** 畫圖（圖形、化學式、標籤）每輪幾次 */
  draw: number;
  /** AI 產圖（產圖、微調）每輪幾次 */
  image: number;
  /** 動畫每輪幾次（含重畫） */
  anim: number;
}

export const DEFAULT_ROUND_LIMITS: RoundLimits = { draw: 4, image: 4, anim: 10 };
export const ROUND_LIMIT_RANGE = { min: 1, max: 50 } as const;

/** 說明文字裡的佔位符 → 哪一個上限 */
export const LIMIT_TOKENS: Record<string, keyof RoundLimits> = {
  "{{畫圖上限}}": "draw",
  "{{產圖上限}}": "image",
  "{{動畫上限}}": "anim",
};

/**
 * 一個上限：超出範圍時收進 1～50；沒填、0、負數、不是數字（或讀不出來）用預設。
 * 0 也用預設：設定頁的欄位清空時存成 0，和「每輪最多步驟」一樣回到預設（第一次檢查 P3：原本變成 1）
 */
export function clampLimit(v: unknown, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0 || (typeof v === "string" && !v.trim())) return fallback;
  return Math.min(ROUND_LIMIT_RANGE.max, Math.max(ROUND_LIMIT_RANGE.min, Math.round(n)));
}

/** 文字裡的佔位符換成實際的上限（沒有給 limits 時用預設） */
export function fillLimits(text: string, limits: RoundLimits = DEFAULT_ROUND_LIMITS): string {
  let out = text;
  for (const [token, key] of Object.entries(LIMIT_TOKENS)) out = out.split(token).join(String(limits[key]));
  return out;
}
