// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 圖形、動畫測試共用的工具（只給測試用）。
 */
import { vi } from "vitest";
import { base64ToText } from "../lib/base64";

/**
 * 畫動畫時第一格花的時間一律算 0，格數不會因為機器忙而提前減少。
 * 第 23 輪審查：和建置同時跑時第一格比較慢，大型動畫提前減格，測試還沒驗到要驗的地方就失敗。
 * 直接呼叫 renderAnimatedFigure 的測試傳 { budgetMs: Infinity }；經過 draw_figure 等工具的測試用這個。
 */
export async function withSteadyClock<T>(fn: () => T | Promise<T>): Promise<T> {
  const spy = vi.spyOn(performance, "now").mockReturnValue(0);
  try {
    return await fn();
  } finally {
    spy.mockRestore();
  }
}

/** 四格並排裡每一格的 SVG 文件（第 25 輪起每一格是 <image> 裡的 base64） */
export function stripFrames(strip: string): string[] {
  return [...strip.matchAll(/<image [^>]*href="data:image\/svg\+xml;base64,([^"]*)"/g)].map((m) => base64ToText(m[1]));
}
