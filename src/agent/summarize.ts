// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 把較早的對話併進摘要（SPEC §12.8 第 2 階段）：舊摘要＋這一批對話 → 新摘要。
 * 只看對話本身（學生的訊息、AI 的回覆與動作摘要），不含參考答案。
 */
import { chatCompletion, ensureActive, LlmError, type LlmConfig } from "./openrouter";
import type { HistoryTurn } from "./loop";

const SYSTEM = `你是學習對話的記錄員。把較早的對話整理成精簡的摘要，給同一位 AI 之後接著教學時參考（較早的原文之後不會再附上）。

保留：
- 學生問過的問題、已經學會或講清楚的內容
- 學生的誤解、卡住的地方、反覆出錯的點
- AI 已經教過或寫上白板的重點（寫在白板的哪裡）
- 雙方約定或計畫接下來要做的事
- 學生的偏好（例如想要多一點例子、用哪種說法比較懂）

規則：
- 舊的摘要和這一批對話合併成一份新的摘要（取代舊的），刪掉已經不重要的細節。
- 用條列、繁體中文，最多約 1500 字。
- 不要寫參考答案或詳解的內容；只寫對話裡實際發生的事，不要自己補充。
- 只輸出摘要本身。`;

export function turnsTranscript(turns: HistoryTurn[], firstTurn: number): string {
  return turns
    .map((t, i) => [`第 ${firstTurn + i} 輪`, `學生〔${t.mode}〕：${t.user}`, `AI：${t.reply}`, ...(t.actions.length ? [`（這一輪做了：${t.actions.join("；")}）`] : [])].join("\n"))
    .join("\n\n");
}

/** 用指定的模型摘要；回傳新的摘要文字 */
export function makeSummarizer(llm: LlmConfig, model: string) {
  return async (previous: string, turns: HistoryTurn[], firstTurn: number): Promise<string> => {
    const res = await chatCompletion(llm, {
      model,
      messages: [
        { role: "system", content: SYSTEM },
        {
          role: "user",
          content: `【之前的摘要】\n${previous.trim() || "（還沒有）"}\n\n【要併進摘要的對話（第 ${firstTurn}～${firstTurn + turns.length - 1} 輪）】\n${turnsTranscript(turns, firstTurn)}`,
        },
      ],
      temperature: 0.2,
    });
    ensureActive(llm);
    const text = (res.message.content ?? "").trim();
    if (!text) throw new LlmError("摘要模型沒有回傳內容");
    return text;
  };
}
