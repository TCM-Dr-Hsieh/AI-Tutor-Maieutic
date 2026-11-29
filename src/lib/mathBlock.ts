// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * $$ 公式區塊的開頭（2026-11-28 子 agent 第三次複查 P2）：白板的即時預覽（editor/livePreview.ts）、閱讀模式（lib/markdown.ts）、
 * AI 改白板時的結構檢查與 PDF 每頁的收尾（lib/lineOps.ts）三邊共用，規則才不會各說各話。
 * 結尾是之後第一個結尾是 $$ 的行（三邊都是）。
 */

/**
 * 這一行（去掉前後空白）是不是 $$ 公式區塊的開頭：開頭是 $$、同一行後面沒有 $$（$$x$$、$$x$$ 是平方 是寫在一行裡的公式）。
 * 是的話回傳那一行 $$ 後面的內容（$$\begin{aligned} → \begin{aligned}；單獨的 $$ → 空字串），不是回傳 null
 */
export function mathBlockOpen(line: string): string | null {
  if (!line.startsWith("$$") || line.slice(2).includes("$$")) return null;
  return line.slice(2);
}
