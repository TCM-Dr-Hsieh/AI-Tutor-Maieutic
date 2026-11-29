// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 涵蓋度檢查（SPEC §8.1、§12.4、§13.3）：一次專用的 AI 呼叫，逐條判斷每個學習目標。
 *
 * - level 只看學生自己寫的行（full／partial／none），用來算分數
 * - aiTaught：AI 寫的或貼上的內容有沒有講過（畫面上標成「🤖 AI 教過，還沒自己講」）
 * - 結果存在這一刷的 coverage.json；白板改過之後標示「結果可能過時」
 * - 輸出格式不對重試一次，再失敗就丟出錯誤，什麼都不寫（fail-closed）
 */
import { chatCompletion, ensureActive, type LlmConfig } from "../agent/openrouter";
import type { LineBlame } from "../lib/history";
import { boardHash } from "./annotations";
import { boardForAssessor, extractJson } from "./assess";

export type CoverageLevel = "full" | "partial" | "none";
export type CoverageTrigger = "button" | "hint" | "assess";

export interface CoverageItem {
  objective: string;
  level: CoverageLevel;
  aiTaught: boolean;
  lines: number[];
  /** 還缺什麼（給學生看） */
  missing: string;
}

export interface CoverageResult {
  version: 1;
  time: string;
  trigger: CoverageTrigger;
  model: string;
  /** 檢查當時白板的指紋：白板改過就標示「結果可能過時」，評分前也用它判斷要不要重新檢查 */
  boardHash: string;
  /**
   * 檢查當時教材（學習目標＋講義；快速學習是課程簡介與整份放進來的資源）的指紋：教材改了也算過時
   * （2026-11-24 快速學習第二輪複查：原本只看白板，改了課程簡介之後提示、評分照樣用舊的結果）。之前存的結果沒有，只看白板
   */
  materialHash?: string;
  items: CoverageItem[];
}

/** 畫面上的四種狀態 */
export type CoverageState = "full" | "partial" | "ai" | "none";
export const COVERAGE_ICON: Record<CoverageState, string> = { full: "✓", partial: "◐", ai: "🤖", none: "○" };
export const COVERAGE_LABEL: Record<CoverageState, string> = {
  full: "你講清楚了",
  partial: "講了一部分",
  ai: "AI 教過（或貼上的），還沒自己講",
  none: "還沒有",
};

export function coverageState(item: Pick<CoverageItem, "level" | "aiTaught">): CoverageState {
  if (item.level !== "none") return item.level;
  return item.aiTaught ? "ai" : "none";
}

/** full 計 1、partial 計 0.5 */
export function coveredAmount(levels: CoverageLevel[]): number {
  return levels.reduce((s, l) => s + (l === "full" ? 1 : l === "partial" ? 0.5 : 0), 0);
}

/** 教材的指紋（materialHash） */
export function materialHash(objectives: string[], body: string | undefined): string {
  return boardHash(JSON.stringify([objectives, body ?? ""]));
}

/** 結果過時了：白板改過，或教材改過（給了現在教材的指紋、結果也有記的時候） */
export function isStale(c: CoverageResult, text: string, material?: string): boolean {
  return c.boardHash !== boardHash(text) || (!!material && !!c.materialHash && c.materialHash !== material);
}

/** 讀檔後整理；學習目標改過（學習包更新）時結果作廢 */
/** 涵蓋度的一項：學習目標的文字、等級、證據的行號（2026-11-25 程式複查：items: [null] 時比對學習目標讀 null.objective 出錯，筆記打不開） */
function validCoverageItem(it: unknown): it is CoverageItem {
  const x = it as Partial<CoverageItem> | null;
  return !!x && typeof x === "object" && typeof x.objective === "string" && (x.level === "full" || x.level === "partial" || x.level === "none") && Array.isArray(x.lines);
}

export function normalizeCoverage(raw: unknown, objectives?: string[]): CoverageResult | null {
  const o = raw as Partial<CoverageResult> | null;
  if (!o || typeof o !== "object" || !Array.isArray(o.items) || !o.items.every(validCoverageItem) || typeof o.boardHash !== "string") return null;
  if (objectives && (o.items.length !== objectives.length || o.items.some((it, i) => it.objective !== objectives[i]))) return null;
  return o as CoverageResult;
}

/** 給家教 agent、評分員、口試官看的涵蓋度 */
export function coverageForPrompt(c: CoverageResult): string {
  return c.items
    .map((it, i) => {
      const st = coverageState(it);
      const ev = it.lines.length ? `（第 ${it.lines.join("、")} 行）` : "";
      return `${i + 1}. ${COVERAGE_ICON[st]} ${COVERAGE_LABEL[st]}：${it.objective}${ev}${it.missing ? `；缺：${it.missing}` : ""}`;
    })
    .join("\n");
}

/** 把檢查員的 JSON 轉成逐條結果；每個學習目標都要有，格式不對就丟出錯誤。 */
export function parseCoverage(raw: unknown, objectives: string[], lineCount: number): CoverageItem[] {
  const list = (raw as { objectives?: unknown })?.objectives;
  if (!Array.isArray(list)) throw new Error("涵蓋度檢查員沒有輸出 objectives 陣列");
  return objectives.map((objective, i) => {
    const hit = (list as Array<Record<string, unknown>>).find((x) => Number(x?.objective) === i + 1);
    if (!hit) throw new Error(`涵蓋度檢查員漏了第 ${i + 1} 個學習目標`);
    const level = String(hit.level ?? "").toLowerCase();
    if (level !== "full" && level !== "partial" && level !== "none") throw new Error(`第 ${i + 1} 個學習目標的 level 不正確`);
    const lines = Array.isArray(hit.lines) ? [...new Set(hit.lines.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= lineCount))].sort((a, b) => a - b).slice(0, 12) : [];
    return {
      objective,
      level,
      aiTaught: hit.aiTaught === true,
      lines,
      missing: level === "full" ? "" : typeof hit.missing === "string" ? hit.missing.trim().slice(0, 120) : "",
    };
  });
}

export interface CoverageInput {
  language: string;
  lectureTitle: string;
  objectives: string[];
  lectureBody?: string;
  blame: LineBlame[];
}

function systemPrompt(input: CoverageInput): string {
  return `你是嚴謹的「涵蓋度檢查員」。學生用費曼學習法，在白板上用自己的話講解這一講。請逐條判斷每個學習目標在白板上的涵蓋程度。

白板每一行前面標了行號與作者：[學生]、[貼上]、[匯入]、[AI]。
- level 只看 [學生] 的行：full = 用自己的話完整講清楚（含必要的因果、條件或例子）；partial = 有提到但不完整、只有名詞沒有解釋、或內容有錯；none = 沒有。
- aiTaught：[AI]、[貼上]、[匯入] 的行有沒有講過這個目標（true／false）。
- lines：證據行號（學生的行優先；level 是 none 時可以列 AI 或貼上的行）。
- missing：還缺什麼（30 字以內，給學生看的，具體指出缺的概念或環節）。level 是 full 時給空字串。
- 以【講義】為準判斷「講清楚」的標準；講錯的內容不算完整涵蓋。
- missing 使用學習包的語言（${input.language}）；繁體中文時用台灣用語。

只輸出一個 JSON 物件，不要其他文字，每個學習目標都要有一筆：
{"objectives":[{"objective":1,"level":"partial","aiTaught":false,"lines":[3],"missing":"還缺什麼"}]}

【這一講】${input.lectureTitle}
【學習目標】
${input.objectives.map((o, i) => `${i + 1}. ${o}`).join("\n")}

【講義】
${input.lectureBody?.trim() || "（沒有講義內容）"}`;
}

export async function runCoverageCheck(llm: LlmConfig, model: string, input: CoverageInput): Promise<CoverageItem[]> {
  const user = `【學生的白板（附行號與作者）】\n${boardForAssessor(input.blame)}`;
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await chatCompletion(llm, {
      model,
      temperature: 0.1,
      messages: [
        { role: "system", content: systemPrompt(input) },
        { role: "user", content: user },
        ...(lastError ? [{ role: "user", content: `上一次的輸出無法使用（${lastError.message}）。請只輸出符合格式的 JSON，每個學習目標都要有一筆。` }] : []),
      ],
    });
    ensureActive(llm);
    try {
      return parseCoverage(extractJson(res.message.content ?? "", "涵蓋度檢查員"), input.objectives, input.blame.length);
    } catch (e) {
      lastError = e as Error;
    }
  }
  throw new Error(`涵蓋度檢查失敗：${lastError?.message ?? "未知錯誤"}。這一次沒有寫入結果，請稍後再試。`);
}
