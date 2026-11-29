// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * AI 畫圖用的色票（SPEC §11.2）：10 個色系 × 7 階（1 最淡 → 7 最深），另有黑、白。
 * AI 可以寫色票名稱（"blue-5"、"藍5"），也可以寫任何色碼；人用的圖案視窗只有幾個常用色（AI 的選擇比人多）。
 * 顏色取自常見的介面色階（由淡到深均勻分布），同一個色系的階數可以做「一層比一層深／淡」。
 */

export interface PaletteFamily {
  key: string;
  zh: string;
  /** 1～7 階 */
  shades: [string, string, string, string, string, string, string];
}

export const PALETTE: PaletteFamily[] = [
  { key: "red", zh: "紅", shades: ["#fee2e2", "#fecaca", "#fca5a5", "#f87171", "#ef4444", "#dc2626", "#b91c1c"] },
  { key: "orange", zh: "橘", shades: ["#ffedd5", "#fed7aa", "#fdba74", "#fb923c", "#f97316", "#ea580c", "#c2410c"] },
  { key: "yellow", zh: "黃", shades: ["#fef3c7", "#fde68a", "#fcd34d", "#fbbf24", "#f59e0b", "#d97706", "#b45309"] },
  { key: "green", zh: "綠", shades: ["#dcfce7", "#bbf7d0", "#86efac", "#4ade80", "#22c55e", "#16a34a", "#15803d"] },
  { key: "teal", zh: "青", shades: ["#ccfbf1", "#99f6e4", "#5eead4", "#2dd4bf", "#14b8a6", "#0d9488", "#0f766e"] },
  { key: "blue", zh: "藍", shades: ["#dbeafe", "#bfdbfe", "#93c5fd", "#60a5fa", "#3b82f6", "#2563eb", "#1d4ed8"] },
  { key: "indigo", zh: "靛", shades: ["#e0e7ff", "#c7d2fe", "#a5b4fc", "#818cf8", "#6366f1", "#4f46e5", "#4338ca"] },
  { key: "purple", zh: "紫", shades: ["#ede9fe", "#ddd6fe", "#c4b5fd", "#a78bfa", "#8b5cf6", "#7c3aed", "#6d28d9"] },
  { key: "pink", zh: "粉", shades: ["#fce7f3", "#fbcfe8", "#f9a8d4", "#f472b6", "#ec4899", "#db2777", "#be185d"] },
  { key: "gray", zh: "灰", shades: ["#f1f5f9", "#e2e8f0", "#cbd5e1", "#94a3b8", "#64748b", "#475569", "#334155"] },
];

const SINGLE: Record<string, string> = { black: "#111827", 黑: "#111827", white: "#ffffff", 白: "#ffffff" };

const BY_NAME = new Map<string, PaletteFamily>();
for (const f of PALETTE) {
  BY_NAME.set(f.key, f);
  BY_NAME.set(f.zh, f);
}
BY_NAME.set("grey", BY_NAME.get("gray")!);
BY_NAME.set("橙", BY_NAME.get("orange")!);

/** 色票名稱 → 色碼（"blue-5"、"blue5"、"藍5"、"藍-5"、"black"、"白"）；不是色票名稱回傳 null */
export function paletteColor(token: string): string | null {
  const s = token.trim().toLowerCase();
  if (SINGLE[s]) return SINGLE[s];
  const m = /^([a-z]+|[\u4e00-\u9fff])\s*-?\s*([1-7])$/.exec(s);
  if (!m) return null;
  const fam = BY_NAME.get(m[1]);
  return fam ? fam.shades[Number(m[2]) - 1] : null;
}

/** 顏色：色票名稱換成色碼，其他（色碼、CSS 顏色名稱、none）照原樣 */
export function resolveColor(c: string): string {
  return paletteColor(c) ?? c;
}
