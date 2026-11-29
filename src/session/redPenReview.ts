// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 紅筆批改員（SPEC §10、§12.4）：一次專用的 AI 呼叫，不是另一個有自己迴圈的 agent。
 *
 *   白板（附行號與作者）＋依據（講義或題目詳解）＋教學方針＋學生略過的標記 → JSON 標記陣列
 *
 * 程式逐一檢查後才套用（annotations.ts）：找不到原文、跨行、批改到 AI 寫的行的標記，交回批改員重新擷取一次；
 * 輸出格式不對重試一次，再失敗就丟出錯誤，什麼都不寫（fail-closed）。
 */
import { chatCompletion, ensureActive, type ChatMsg, type LlmConfig } from "../agent/openrouter";
import type { LineBlame } from "../lib/history";
import { boardForAssessor, extractJson } from "./assess";
import { checkProposals, markLine, parseProposals, type CheckedProposal, type MarkProposal, type RedPenMark } from "./annotations";
import type { SessionKind } from "./types";

export interface RedPenInput {
  kind: SessionKind;
  language: string;
  lectureTitle: string;
  objectives: string[];
  /** 教學筆記：講義全文 */
  lectureBody?: string;
  /** 經典題目 */
  problem?: { title: string; question: string; answer: string };
  /** 教學方針（學習包＋使用者補充） */
  guidance?: string;
  blame: LineBlame[];
  /** 學生略過的標記：不要再標同樣的問題 */
  dismissed: RedPenMark[];
  /** 家教 agent 呼叫時，學生在意的地方（仍批改整份白板） */
  focus?: string;
}

export interface RedPenOutput {
  marks: RedPenMark[];
  /** 每一個提議的最終結果（重試後） */
  results: CheckedProposal[];
}

function systemPrompt(input: RedPenInput): string {
  const notes = input.kind === "notes";
  const basis = notes
    ? `【這一講】${input.lectureTitle}
【學習目標】
${input.objectives.map((o, i) => `${i + 1}. ${o}`).join("\n") || "（沒有列出）"}

【講義（判斷對錯的依據）】
${input.lectureBody?.trim() || "（沒有講義內容）"}`
    : `【題目】${input.problem?.title ?? ""}
${input.problem?.question.trim() ?? ""}

【參考答案與詳解（判斷對錯的依據；學生看不到，不可洩漏）】
${input.problem?.answer.trim() || "（沒有提供。請自己謹慎判斷，不確定的不要標錯誤。）"}`;
  return `你是一位細心、公正的紅筆批改老師，批改學生白板上的${notes ? "「教學筆記」（學生用費曼學習法，用自己的話講解這一講）" : "解題過程"}。你只負責標出問題與做得好的地方，不改寫學生的內容。

白板每一行前面標了行號與作者：[學生]、[貼上]、[匯入]、[AI]。只批改 [學生]、[貼上]、[匯入] 的行；[AI] 的行是 AI 家教寫的，不要批改。

標記類型（type）：
- cross：錯誤（概念錯、算錯、結論錯）。必須有 severity。
- strike：多餘或錯誤、應該刪掉的內容。必須有 severity。
- underline：需要注意（不夠精確、容易誤解、跳步、沒解釋的術語）。
- comment：旁註（補充提醒，或追問一個「為什麼」）。
- suggest：這裡少了東西。suggestion 寫要補的方向（一句話，直接寫內容，不要以「可以補」開頭），不要寫出完整內容讓學生照抄。
- check：真正做得好的地方（具體），最多 3 個。
severity：major = 概念錯誤，或會導致答案錯；minor = 小錯（筆誤、單位、用詞不精確）。

規則：
1. quote 必須從那一行「逐字複製」一段連續文字（同一行之內，建議 4～30 字），不可改寫、不可加上行號或作者標籤、不可跨行。line 是那一行的行號。
2. 最多 8 個標記，依重要性排序（錯誤優先）。沒有問題時可以只給 check，或輸出 {"marks":[]}。
3. comment 40 字以內，像老師寫在旁邊的紅筆字：指出問題、給思考方向。使用學習包的語言（${input.language}）；繁體中文時用台灣用語。
4. 以【依據】為準判斷對錯；依據沒有提到的內容，只在確定是錯的時候才標錯誤。
5. ${
    notes
      ? "內容和講義不一致時，comment 可以說「和講義說的不一樣」並指出講義的哪一部分，但不要直接寫出正確的說法，讓學生自己回去查、自己改。"
      : "答案保護：不可以在 comment 或 suggestion 裡說出參考答案的最終答案、選項或關鍵數值；只能指出哪裡有問題、該往哪個方向想。"
  }
6. 【學生略過的標記】列出的問題，不要再標一次。
7. 只輸出一個 JSON 物件，不要有其他文字或 Markdown 區塊：
{"marks":[{"type":"cross","severity":"major","line":12,"quote":"從白板逐字複製的片段","comment":"給學生的紅筆字","suggestion":null}]}
${input.guidance?.trim() ? `\n【教學方針（批改的語氣與重點請配合）】\n${input.guidance.trim()}\n` : ""}
${basis}`;
}

function userPrompt(input: RedPenInput): string {
  const parts = [`【學生的白板（附行號與作者）】\n${boardForAssessor(input.blame)}`];
  if (input.dismissed.length) parts.push(`【學生略過的標記】\n${input.dismissed.map((m) => `- ${markLine(m)}`).join("\n")}`);
  if (input.focus?.trim()) parts.push(`【學生特別想知道的地方（仍要批改整份白板）】\n${input.focus.trim().slice(0, 300)}`);
  return parts.join("\n\n");
}

/** 呼叫一次，拿回提議；輸出格式不對時帶著錯誤訊息重試一次。 */
async function ask(llm: LlmConfig, model: string, messages: ChatMsg[]): Promise<{ proposals: MarkProposal[]; raw: string }> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await chatCompletion(llm, {
      model,
      temperature: 0.2,
      messages: [...messages, ...(lastError ? [{ role: "user" as const, content: `上一次的輸出無法使用（${lastError.message}）。請只輸出符合格式的 JSON。` }] : [])],
    });
    ensureActive(llm);
    const raw = res.message.content ?? "";
    try {
      return { proposals: parseProposals(extractJson(raw, "批改員")), raw };
    } catch (e) {
      lastError = e as Error;
    }
  }
  throw new Error(`紅筆批改失敗：${lastError?.message ?? "未知錯誤"}。這一次沒有寫入任何標記，請稍後再試。`);
}

export async function runRedPenReview(
  llm: LlmConfig,
  model: string,
  input: RedPenInput,
  opts: { runId: string; now: string; newId(): string },
): Promise<RedPenOutput> {
  const text = input.blame.map((b) => b.text).join("\n");
  const sources = input.blame.map((b) => b.source);
  const messages: ChatMsg[] = [
    { role: "system", content: systemPrompt(input) },
    { role: "user", content: userPrompt(input) },
  ];
  const first = await ask(llm, model, messages);
  const check = (proposals: MarkProposal[], accepted: RedPenMark[]) =>
    checkProposals(proposals, text, sources, { runId: opts.runId, now: opts.now, dismissed: input.dismissed, accepted, newId: opts.newId });
  let results = check(first.proposals, []);
  const accepted = () => results.filter((r) => r.mark).map((r) => r.mark!);
  // 找不到原文、跨行、批改到 AI 的行：交回批改員重新擷取一次（數量上限造成的不重試）
  const retry = results.filter((r) => r.result === "not_found" || (r.result === "invalid" && !/上限|最多/.test(r.reason ?? "")));
  if (retry.length) {
    const list = retry.map((r, i) => `${i + 1}. 第 ${r.proposal.line} 行「${r.proposal.quote}」（${r.proposal.type}）：${r.reason}`).join("\n");
    const second = await ask(llm, model, [
      ...messages,
      { role: "assistant", content: first.raw },
      {
        role: "user",
        content: `下面這些標記無法套用：\n${list}\n\n請只針對這些標記修正（quote 要從白板那一行逐字複製；[AI] 的行不要批改），用同樣的 JSON 格式輸出；無法修正的就省略。其他已經套用的標記不要重複輸出。`,
      },
    ]);
    const kept = results.filter((r) => !retry.includes(r));
    const again = check(second.proposals, accepted());
    results = [...kept, ...again];
  }
  return { marks: accepted(), results };
}
