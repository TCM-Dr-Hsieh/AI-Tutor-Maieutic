// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 介面文字查詢：t("key", { 變數 })。 */
import { zhTW, type MessageKey } from "./zh-TW";

export type { MessageKey };

const messages: Record<MessageKey, string> = zhTW;

export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const template = messages[key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
}

/** 不在對照表裡的動態鍵（例如科目代碼）：查不到時回傳 fallback。 */
export function tOr(key: string, fallback: string): string {
  return (messages as Record<string, string>)[key] ?? fallback;
}
