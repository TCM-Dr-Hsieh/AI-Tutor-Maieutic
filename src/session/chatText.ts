// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 對話紀錄給 AI 讀（SPEC §12.8）：虛擬檔案系統的 /this/chat.md 與各刷的 chat.md 都用這一份文字（read、search 的行號一致），
 * 行號一致。每則開頭「#n 學生〔模式〕（11/19 17:20）」；出錯的訊息不列。
 */
import { attachmentFileNames } from "../attach/agent";
import { allAttachments } from "../attach/store";
import type { ChatMessage } from "./types";
import { simLogForAi } from "../interactive/reports";

export const MODE_NAME: Record<string, string> = {
  hint: "💡 提示",
  step: "✍️ 寫一步",
  reveal: "📖 看詳解",
  teach: "🎓 教我",
  feynman: "🧑‍🏫 挑毛病",
  chat: "自由對話",
  review: "🖍 批改",
  quiz: "🙋 口試",
  assess: "📝 評分",
};

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const two = (n: number) => String(n).padStart(2, "0");
  return `（${d.getMonth() + 1}/${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}）`;
}

/** 對話的全文；assistant：AI 的稱呼（家教、總導師） */
export function chatTranscript(chat: ReadonlyArray<ChatMessage>, assistant: string): string {
  const out: string[] = [];
  // 附件寫虛擬檔案系統的檔名（同名的「（2）」），和 view、read 認得的名稱一致（Q66）
  const names = attachmentFileNames(allAttachments(chat));
  let n = 0;
  for (const m of chat) {
    if (m.error) continue;
    n++;
    const who = m.role === "user" ? `學生${m.mode ? `〔${MODE_NAME[m.mode] ?? m.mode}〕` : ""}` : m.quiz ? "口試官" : m.role === "system" ? "系統" : assistant;
    if (out.length) out.push("");
    out.push(`#${n} ${who}${when(m.time)}`);
    out.push(m.text.trim() || "（沒有文字）");
    if (m.attachments?.length) out.push(`（附上：${m.attachments.map((a) => names.get(a.id) ?? a.name).join("、")}）`);
    if (m.simLog?.items.length) out.push(simLogForAi(m.simLog));
    if (m.stopped) out.push("（這一輪被學生停止）");
    if (m.role === "assistant" && m.actions?.length) out.push(`（這一輪做了：${m.actions.join("；")}）`);
  }
  return out.join("\n");
}
