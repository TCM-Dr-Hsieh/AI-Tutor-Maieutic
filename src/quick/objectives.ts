// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 「🪄 請 AI 擬」學習目標（SPEC §8.4.3）：AI 讀課程簡介、共用資源、筆記名稱與白板，擬 3～7 個學習目標。
 * 結果放進編輯框讓學生修改，按「儲存」才存（這裡不寫檔）。
 */
import { chatCompletion, ensureActive, type LlmConfig } from "../agent/openrouter";
import type { PromptQuick } from "../agent/sessionPrompt";
import { extractJson } from "../session/assess";
import { cleanObjectives } from "./store";

/** 送給 AI 的教材最多幾個字（簡介＋整份放進來的資源本來就在 30,000 字以內，這裡再加目錄與白板） */
const DRAFT_INPUT_CHARS = 36000;

export interface DraftInput {
  chapter: string;
  note: string;
  audience: string;
  quick: PromptQuick;
  /** 白板目前的內容（可能是空的） */
  board: string;
}

export function draftPrompt(input: DraftInput): { system: string; user: string } {
  const q = input.quick;
  const res = [
    ...q.included.map((r) => `=== ${r.path}（${r.label}）===\n${r.text}`),
    ...q.outlines.map((r) => `=== ${r.path}（${r.label}），只有目錄 ===\n${r.outline}`),
    ...(q.images.length ? [`=== 圖片 ===\n${q.images.map((i) => `- ${i.path}`).join("\n")}`] : []),
  ].join("\n\n");
  const others = q.notes.filter((n) => n.objectives.length).map((n) => `- ${n.name}：${n.objectives.join("；")}`);
  const user = `【章節】${input.chapter}
【這個筆記】${input.note}
【程度】${input.audience.trim() || "（沒有指定）"}

【課程簡介】
${q.intro.trim() || "（沒有寫）"}

【共用學習資源】
${res || "（沒有）"}

【本章其他筆記的學習目標】（不要重複）
${others.join("\n") || "（沒有）"}

【這個筆記的白板】
${input.board.trim() || "（空白）"}`;
  return {
    system: `你替一位自學的學生擬「學習目標」。學生沒有學習包，自己建了一個章節（課程簡介、共用學習資源），這個筆記是章節裡的一個主題。
- 依筆記名稱找出這個主題，從課程簡介與共用學習資源裡挑出這個主題該學會的重點，擬 3～7 個學習目標。
- 每個目標一句話，寫成學生學完能做到的事（例如「說明細胞膜的流體鑲嵌模型」「比較主動運輸與被動運輸」），用繁體中文、台灣用語，30 字以內。
- 照學的順序排，由基礎到應用。不要和本章其他筆記的學習目標重複。
- 教材沒有提到的不要自己加；教材不夠時，只用這個主題公認的基礎概念。
- 只輸出 JSON：{"objectives": ["目標一", "目標二", ...]}`,
    user: user.length > DRAFT_INPUT_CHARS ? `${user.slice(0, DRAFT_INPUT_CHARS)}\n…（後面省略）` : user,
  };
}

/** 解析 AI 擬的學習目標：至少 1 個，最多 10 個 */
export function parseDraft(raw: unknown): string[] {
  const list = (raw as { objectives?: unknown })?.objectives;
  if (!Array.isArray(list)) throw new Error("沒有 objectives 陣列");
  const out = cleanObjectives(list.filter((x): x is string => typeof x === "string"));
  if (!out.length) throw new Error("沒有擬出學習目標");
  return out;
}

export async function draftObjectives(llm: LlmConfig, model: string, input: DraftInput): Promise<string[]> {
  const { system, user } = draftPrompt(input);
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await chatCompletion(llm, {
      model,
      temperature: 0.3,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
        ...(lastError ? [{ role: "user", content: `上一次的輸出無法使用（${lastError.message}）。請只輸出 {"objectives": [...]} 格式的 JSON。` }] : []),
      ],
    });
    ensureActive(llm);
    try {
      return parseDraft(extractJson(res.message.content ?? "", "擬學習目標的 AI"));
    } catch (e) {
      lastError = e as Error;
    }
  }
  throw new Error(`擬學習目標失敗：${lastError?.message ?? "未知錯誤"}。請稍後再試，或自己寫。`);
}
