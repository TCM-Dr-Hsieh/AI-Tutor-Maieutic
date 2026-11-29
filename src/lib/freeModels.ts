// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 免費模式（SPEC §16.3）：「🆓 使用免費模型」一次套用整組免費模型。
 *
 * - 推薦組合是用真的 API 測過各角色（家教工具呼叫、紅筆、涵蓋度、口試、評分、內容審查）選出來的（scripts/free-eval.ts）
 * - 按按鈕時檢查那些模型還在不在、會不會被使用者的 OpenRouter 隱私設定擋下；都不能用就改用 openrouter/free
 *   （OpenRouter 自動挑一個免費模型，每次可能不同）
 * - 沒有免費的產圖模型：產圖模型留空，產圖相關功能停用
 */
import type { ModelRole } from "./settings";

/**
 * 依偏好排序的推薦模型（每一項是「家教 agent 用的模型」與各角色的覆寫）。
 *
 * 2026-11-18 評估（free:eval）：ling-3.2-flash 在最嚴格的隱私設定下也能用，六項通過五項
 * （涵蓋度偏嚴：講清楚的目標判成部分），能讀圖、支援工具呼叫，但比較慢（每項約 40～100 秒）。
 * Gemma 4 與 Nemotron 需要使用者在 OpenRouter 允許供應商保留或訓練，開發帳號沒有開，所以沒有實測，只當備用。
 */
export const FREE_RECOMMENDED: Array<{ agentModel: string; roles?: Partial<Record<ModelRole, string>> }> = [
  { agentModel: "inclusionai/ling-3.2-flash:free" },
  { agentModel: "google/gemma-4-31b-it:free" },
  { agentModel: "nvidia/nemotron-3.5-super-vl:free" },
];

export const FREE_FALLBACK = "openrouter/free";

export function isFreeModel(id: string): boolean {
  const m = id.trim();
  return /:free$/.test(m) || m === FREE_FALLBACK;
}

export interface FreePreset {
  agentModel: string;
  roles: Partial<Record<ModelRole, string>>;
  /** 推薦的模型都不在了（或被隱私設定擋下），改用 openrouter/free */
  fallback: boolean;
  /** 被 OpenRouter 隱私設定擋下的推薦模型 */
  policyBlocked?: string[];
  /** 連 openrouter/free 試送兩次都被隱私設定擋下：免費模型大概都不能用 */
  allBlocked?: boolean;
}

/** 試送一個很短的請求：ok 可以用、policy 被隱私設定擋下、error 其他錯誤 */
export type Probe = (model: string) => Promise<"ok" | "policy" | "error">;

/** 依目前 OpenRouter 上有的模型，選出要用的免費組合 */
export function choosePreset(available: Set<string>): FreePreset {
  for (const p of FREE_RECOMMENDED) {
    const ids = [p.agentModel, ...Object.values(p.roles ?? {})];
    if (ids.every((id) => available.has(id))) return { agentModel: p.agentModel, roles: { ...(p.roles ?? {}) }, fallback: false };
  }
  return { agentModel: FREE_FALLBACK, roles: {}, fallback: true };
}

/**
 * 查 OpenRouter 目前有的模型；給了 probe（使用者的金鑰）時，再實際試送一個很短的請求，
 * 跳過被使用者 OpenRouter 隱私設定擋下的模型（有些免費模型的供應商會保留或用輸入內容訓練）。
 */
export async function pickFreePreset(baseUrl: string, probe?: Probe, signal?: AbortSignal): Promise<FreePreset> {
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/models`, { signal });
  if (!res.ok) throw new Error(`查不到模型清單（HTTP ${res.status}）`);
  const json = (await res.json()) as { data?: Array<{ id: string }> };
  const available = new Set((json.data ?? []).map((m) => m.id));
  if (!probe) return choosePreset(available);
  const policyBlocked: string[] = [];
  for (const p of FREE_RECOMMENDED) {
    const ids = [p.agentModel, ...Object.values(p.roles ?? {})];
    if (!ids.every((id) => available.has(id))) continue;
    const results = await Promise.all([...new Set(ids)].map((id) => probe(id)));
    if (results.every((r) => r === "ok")) return { agentModel: p.agentModel, roles: { ...(p.roles ?? {}) }, fallback: false, policyBlocked };
    if (results.includes("policy")) policyBlocked.push(p.agentModel);
  }
  // openrouter/free 每次從一批免費模型裡挑，被擋的情況時有時無，所以兩次都被擋才算擋下
  const blocked = (await probe(FREE_FALLBACK)) === "policy" && (await probe(FREE_FALLBACK)) === "policy";
  return { agentModel: FREE_FALLBACK, roles: {}, fallback: true, policyBlocked, allBlocked: blocked };
}

export const FREE_LIMIT_TEXT = "每分鐘 20 次、每天 50 次（OpenRouter 帳號累計儲值滿 10 美元後為每天 1000 次）";

/** 次數用完（429）時給學生看的說明 */
export const FREE_QUOTA_MESSAGE = `免費模型的次數用完了（${FREE_LIMIT_TEXT}）。請稍後再試，或在「設定」換成付費模型。`;

/** OpenRouter 的隱私設定擋下這個模型（404 data policy）時的說明 */
export const DATA_POLICY_MESSAGE =
  "這個模型的供應商可能會保留或用你的內容訓練模型，你的 OpenRouter 隱私設定目前不允許，所以請求被擋下了。可以在「設定」換一個模型；或確認能接受之後，到 OpenRouter 網站的 Settings → Privacy 開啟對應的選項。";
