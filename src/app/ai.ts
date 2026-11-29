// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 畫面使用 AI 的入口（SPEC §11：所有 AI 呼叫集中在 agent/ 與這裡）。
 * App 負責設定與「使用 AI 前的同意」；session 畫面每次要送出請求時呼叫 connect()，拿到「當下」同意過的連線設定。
 */
import type { LlmConfig } from "../agent/openrouter";
import type { Settings } from "../lib/settings";

export interface AiConnection {
  settings: Settings;
  llm: LlmConfig;
}

export interface AiAccess {
  /** 有沒有可用的金鑰（自己的，或開發模式的） */
  hasKey: boolean;
  /** 現在用的金鑰（自己的，或開發模式的）：用量列照網址、模型、金鑰取查過的模型能力（不另外送請求） */
  apiKey?: string;
  settings: Settings;
  /** 先確認同意，再讀取當下的設定；不同意、沒有金鑰時丟出錯誤。 */
  connect(signal: AbortSignal, purpose: string): Promise<AiConnection>;
  openSettings(): void;
}

export class ConsentDeclinedError extends Error {
  constructor(purpose: string) {
    super(`需要先同意把內容送給 AI 服務，才能${purpose}。`);
    this.name = "ConsentDeclinedError";
  }
}
