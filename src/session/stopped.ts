// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 學生按 ⏹ 停止的那一輪（參考 TCM-Meridian 的手動中斷）：保留停止前已經完成的步驟，下一輪 AI 也知道。 */
import { t } from "../i18n";
import { uid } from "./attempts";
import type { AgentTraceItem, ChatMessage } from "./types";

/** 下一輪給 AI 看的：上一輪被停止了 */
export const STOPPED_HISTORY_REPLY = "（這一輪還沒完成，就被學生按 ⏹ 手動停止了）";

/** 這一輪已經完成的步驟（工具的結果，不含回覆） */
const doneActions = (trace: AgentTraceItem[]) => trace.filter((x) => x.kind === "observation" && x.title !== "回覆學生").map((x) => x.title);

export function stoppedMessage(trace: AgentTraceItem[]): ChatMessage {
  const actions = doneActions(trace);
  return { id: uid(), role: "assistant", text: actions.length ? t("chat.stoppedDone") : t("chat.stopped"), time: new Date().toISOString(), stopped: true, trace: [...trace], actions };
}

/** 這一輪 Python 產生、已經存好的檔案（SPEC §12.9）：回覆、停止、出錯的訊息都附上，才有下載按鈕 */
export function outputsField(paths: string[]): Pick<ChatMessage, "outputs"> {
  return paths.length ? { outputs: [...new Set(paths)] } : {};
}

/**
 * 這一輪沒有正常結束時的訊息：按了 ⏹ 是停止的訊息，其他是錯誤訊息。
 * kept：這一輪已經做了、要照樣顯示的（Python 存好的檔案、寫進學習者畫像的內容）
 */
export function interruptedMessage(err: Error, trace: AgentTraceItem[], kept: Partial<ChatMessage> = {}): ChatMessage {
  if (err.name === "AbortError") return { ...stoppedMessage(trace), ...kept };
  // 出錯之前的步驟紀錄也留下來（和停止一樣）：AI 已經顯示過思考、工具呼叫（例如詳解）時，評分照樣算用過（2026-11-25 程式複查）
  const actions = doneActions(trace);
  const done = { ...(trace.length ? { trace: [...trace] } : {}), ...(actions.length ? { actions } : {}) };
  return { id: uid(), role: "assistant", text: t("chat.error", { message: err.message }), time: new Date().toISOString(), error: true, ...done, ...kept };
}
