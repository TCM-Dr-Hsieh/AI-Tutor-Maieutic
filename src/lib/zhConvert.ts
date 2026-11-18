/**
 * 簡體 → 繁體（台灣用語）。AI 語音辨識模型（例如 qwen3-asr）常輸出簡體字，App 是繁體中文，
 * 所以辨識結果一律轉一次（OpenCC，cn → twp：字形與用語都轉，例如 软件 → 軟體）。只在用到時才載入字典。
 */
let converter: Promise<(s: string) => string> | null = null;

export function toTaiwanTraditional(text: string): Promise<string> {
  converter ??= import("opencc-js/cn2t").then((m) => m.Converter({ from: "cn", to: "twp" }));
  return converter.then((c) => c(text));
}
