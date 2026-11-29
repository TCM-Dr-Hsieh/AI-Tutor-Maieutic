// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 簡體 → 繁體（台灣字形）。AI 語音辨識模型（例如 qwen3-asr）常輸出簡體字，App 是繁體中文，
 * 所以辨識結果一律轉一次（OpenCC，cn → tw）。只在用到時才載入字典。
 *
 * 只轉字形、不換用語（2026-11-24 定案）：辨識是照學生說的話轉，台灣學生說「影片」，模型就輸出「影片」；
 * 原本的 cn → twp 會連用語一起換成電腦用語，把專業名詞改錯（血液循環 → 血液迴圈、手術程序 → 手術程式）。
 */
let converter: Promise<(s: string) => string> | null = null;

export function toTaiwanTraditional(text: string): Promise<string> {
  converter ??= import("opencc-js/cn2t").then((m) => m.Converter({ from: "cn", to: "tw" }));
  return converter.then((c) => c(text));
}
