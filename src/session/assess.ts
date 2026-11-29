// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 學習成效評分（SPEC §13）。
 *
 * - 能用程式算的不交給 LLM：「獨立程度」（經典題目）、「自主性」（教學筆記）由逐行來源與使用過的模式計算。
 * - LLM 只判斷品質，每一項都要引用白板行號；一律輸出 JSON，格式不對就重試一次，再失敗就不寫分數（fail-closed）。
 * - 總分 = 各項相加（0～10），最低 1 分。
 */
import { chatCompletion, ensureActive, type LlmConfig } from "../agent/openrouter";
import { NON_STUDENT_SOURCES, type Checkpoint, type EditSource, type LineBlame } from "../lib/history";
import type { AssessmentItem } from "./analytics";
import type { ChatMessage, SessionKind } from "./types";
import type { StructureCheck } from "../chem/answer";
import { coveredAmount, type CoverageItem, type CoverageLevel } from "./coverage";

export const RUBRIC = { notes: "notes-v1", problem: "problem-v1" } as const;

/** 不算學生自己寫的來源：AI、貼上、匯入 */
const isStudent = (s: EditSource) => !NON_STUDENT_SOURCES.includes(s);
const isPaste = (s: EditSource) => s === "paste" || s === "import";
/** 有效字數：去掉空白與 Markdown 標記符號 */
const effectiveChars = (line: string) => line.replace(/[\s#>*_`|$\\-]/g, "").length;

export interface SessionStats {
  /** 使用者送出的各模式次數 */
  modes: Record<string, number>;
  /** 學生自己寫的有效字數（排除空行與標題） */
  studentChars: number;
  agentChars: number;
  pasteChars: number;
  /** 非空行數，以及 AI 寫的、貼上的行數 */
  lines: number;
  agentLines: number;
  pasteLines: number;
  /** 依 diff 點時間估算的作答時間（相隔超過 5 分鐘不計） */
  activeMinutes: number;
  /** 學生在「換你講」段落自己寫的有效字數 */
  summaryChars: number;
}

/** AI 這一輪已經有輸出給學生看過：思考、工具呼叫（工具的參數在執行之前就顯示在步驟紀錄裡，例如整份詳解） */
const aiShowedOutput = (m: ChatMessage) => !!m.trace?.some((x) => x.kind === "tool" || x.kind === "thinking");

/**
 * 學生按的模式（user 訊息的 mode）真的用到了才算：後面接的是出錯、停止或「步驟用完了」（App 自己的說明）的訊息，而且 AI 還沒有任何輸出時不算
 * （2026-11-25 程式複查 P2：「看完整詳解」第一個請求就失敗，白板、對話都沒有詳解，獨立程度照樣從 3 分變 0 分）。
 * AI 已經顯示過思考或工具呼叫的照算（看到詳解的參數就按停止，不能不扣；App 自己的說明，例如摘要了較早的對話，不算輸出）；
 * 還沒有回覆的（例如中途關掉）也照舊算
 */
export function usedModeMessages(chat: ChatMessage[]): ChatMessage[] {
  return chat.filter((m, i) => {
    if (m.role !== "user" || !m.mode) return false;
    const next = chat[i + 1];
    return !(next?.role === "assistant" && (next.error || next.stopped || next.exhausted) && !aiShowedOutput(next));
  });
}

export function computeStats(blame: LineBlame[], chat: ChatMessage[], checkpoints: Checkpoint[]): SessionStats {
  const modes: Record<string, number> = {};
  for (const m of usedModeMessages(chat)) modes[m.mode!] = (modes[m.mode!] ?? 0) + 1;

  let studentChars = 0;
  let agentChars = 0;
  let pasteChars = 0;
  let lines = 0;
  let agentLines = 0;
  let pasteLines = 0;
  let summaryChars = 0;
  /** 目前是否在「換你講」段落裡（遇到同級或更高的標題就結束） */
  let summaryLevel = 0;
  for (const b of blame) {
    const text = b.text;
    if (!text.trim()) continue;
    lines++;
    if (b.source === "agent") agentLines++;
    else if (isPaste(b.source)) pasteLines++;
    const h = /^\s{0,3}(#{1,6})\s/.exec(text);
    if (h) {
      const level = h[1].length;
      if (summaryLevel && level <= summaryLevel) summaryLevel = 0;
      if (/換你講/.test(text)) summaryLevel = level;
      continue;
    }
    const n = effectiveChars(text);
    if (b.source === "agent") agentChars += n;
    else if (isPaste(b.source)) pasteChars += n;
    else if (isStudent(b.source)) {
      studentChars += n;
      if (summaryLevel) summaryChars += n;
    }
  }

  let ms = 0;
  for (let i = 1; i < checkpoints.length; i++) {
    const gap = Date.parse(checkpoints[i].time) - Date.parse(checkpoints[i - 1].time);
    if (gap > 0 && gap <= 5 * 60_000) ms += gap;
  }
  return { modes, studentChars, agentChars, pasteChars, lines, agentLines, pasteLines, activeMinutes: Math.round(ms / 60_000), summaryChars };
}

/** 經典題目的「獨立程度」（0～3，程式計算）。revealBeforeAnswer 由評分員判斷看詳解那一刻學生寫出答案了沒。 */
export function independenceScore(stats: SessionStats, revealBeforeAnswer: boolean): { score: number; note: string } {
  const used = (m: string) => (stats.modes[m] ?? 0) > 0;
  let score: number;
  let note: string;
  if (used("reveal") && revealBeforeAnswer) {
    score = 0;
    note = "寫出答案前就看了完整詳解";
  } else if (used("step")) {
    score = 1;
    note = `用過 ${stats.modes.step} 次「幫我寫一步」`;
  } else if (used("hint") || used("chat") || used("review")) {
    score = 2;
    note = [used("hint") && `用過 ${stats.modes.hint} 次提示`, used("chat") && `問過 ${stats.modes.chat} 次問題`, used("review") && `用過 ${stats.modes.review} 次紅筆批改`]
      .filter(Boolean)
      .join("、");
  } else {
    score = 3;
    note = used("reveal") ? "自己寫出答案後才看詳解" : "沒有使用任何協助";
  }
  const helped = stats.agentLines + stats.pasteLines;
  if (stats.lines > 0 && helped / stats.lines > 0.5 && score > 0) {
    score -= 1;
    note += `；白板有 ${helped}／${stats.lines} 行是 AI 寫的或貼上的，扣 1 分`;
  }
  return { score, note };
}

/** 教學筆記的「自主性」（0～2，程式計算）。 */
export function autonomyScore(stats: SessionStats): { score: number; note: string } {
  const total = stats.studentChars + stats.agentChars + stats.pasteChars;
  const ratio = total ? stats.studentChars / total : 0;
  let score = ratio >= 0.6 ? 2 : ratio >= 0.3 ? 1 : 0;
  let note = `自己寫的有效字數占 ${Math.round(ratio * 100)}%（${stats.studentChars}／${total} 字）`;
  if (score < 1 && stats.summaryChars >= 150) {
    score = 1;
    note += `；「換你講」總結自己寫了 ${stats.summaryChars} 字，至少給 1 分`;
  }
  return { score, note };
}

/** 涵蓋度（0～3）：full 計 1、partial 計 0.5。 */
export function coverageScore(levels: Array<"full" | "partial" | "none">): number {
  if (!levels.length) return 0;
  const sum = levels.reduce((s, l) => s + (l === "full" ? 1 : l === "partial" ? 0.5 : 0), 0);
  const r = sum / levels.length;
  return r >= 0.9 ? 3 : r >= 0.6 ? 2 : r >= 0.3 ? 1 : 0;
}

export function totalScore(items: AssessmentItem[]): number {
  return Math.max(1, Math.min(10, Math.round(items.reduce((s, i) => s + i.score, 0))));
}

// ---------- LLM 評分員 ----------

export interface AssessInput {
  kind: SessionKind;
  lectureTitle: string;
  objectives: string[];
  /** 教學筆記：講義全文 */
  lectureBody?: string;
  /** 經典題目 */
  problem?: { title: string; type: string; question: string; answer: string };
  blame: LineBlame[];
  chat: ChatMessage[];
  checkpoints: Checkpoint[];
  /** 有結構答案（answerSmiles）的題目：程式比對的結果 */
  structure?: StructureCheck;
  /** 評分前的紅筆批改結果（每行一個標記；沒有標記時是空字串） */
  redPen?: string;
  /** 教學筆記：涵蓋度檢查員的結果（有給時，評分員不再自己判斷涵蓋度） */
  coverage?: CoverageItem[];
  /** 教學筆記：這一刷最近一次口試 */
  quiz?: { text: string; correctObjectives: number[]; questions: number };
}

/** 結構比對的說明（給評分員與評分卡片）。 */
export function structureNote(s: StructureCheck): string {
  if (s.matched === null) return "白板上沒有找到學生畫的結構，不做結構比對";
  if (s.matched) return `結構比對（程式）：學生畫的結構與參考答案是同一分子 ✓`;
  return `結構比對（程式）：缺少或不同 ✗（參考答案 ${s.missing.join("、")}）`;
}

export interface AssessOutput {
  rubric: string;
  score: number;
  breakdown: AssessmentItem[];
  strengths: string[];
  weaknesses: string[];
  suggestions: string[];
  stats: SessionStats & { coverage?: Array<{ objective: string; level: string }>; redPen?: Record<string, number>; quizQuestions?: number };
}

/** 涵蓋度與口試（給評分員參考；涵蓋度已經由程式計分） */
function coverageQuizSection(input: AssessInput): string {
  const parts: string[] = [];
  if (input.coverage)
    parts.push(
      `【涵蓋度（涵蓋度檢查員的結果，程式已經計分，你不用再判斷）】\n${input.coverage.map((c, i) => `${i + 1}. ${c.level}${c.missing ? `（缺：${c.missing}）` : ""}`).join("\n")}`,
    );
  if (input.quiz) parts.push(`【這一刷最近一次口試（口試官的判定）】\n${input.quiz.text}\n口試答錯或不完整的概念，請反映在 correctness。`);
  return parts.length ? `\n${parts.join("\n\n")}\n` : "";
}

/** 評分前紅筆批改的結果（給評分員參考） */
function redPenSection(input: AssessInput): string {
  if (input.redPen === undefined) return "";
  return `\n【紅筆批改結果（評分前由紅筆批改員批改；✗ 錯誤、⌫ 刪除附嚴重程度）】\n${input.redPen.trim() || "（紅筆沒有標出問題）"}\n請參考紅筆判斷對錯：紅筆標出的重大錯誤要反映在分數上；你認為紅筆判斷有誤時，在 note 說明理由。\n`;
}

const SOURCE_TAG: Partial<Record<EditSource, string>> = { agent: "AI", paste: "貼上", import: "匯入" };

/** 附行號與作者的白板：「12 [學生] 文字」 */
export function boardForAssessor(blame: LineBlame[]): string {
  if (!blame.length) return "（白板是空的）";
  return blame.map((b, i) => `${i + 1} [${SOURCE_TAG[b.source] ?? "學生"}] ${b.text}`).join("\n");
}

/** 第一次按「看完整詳解」（真的用到的，usedModeMessages）那一刻的白板（之前最後一個 diff 點的快照）；沒看過詳解回傳 null。 */
export function boardAtReveal(chat: ChatMessage[], checkpoints: Checkpoint[]): string | null {
  const reveal = usedModeMessages(chat).find((m) => m.mode === "reveal");
  if (!reveal) return null;
  const t = Date.parse(reveal.time);
  let snap = "";
  for (const cp of checkpoints) if (Date.parse(cp.time) <= t) snap = cp.text;
  return snap;
}

const COMMON_RULES = `你是嚴謹、公正的學習成效評分員。只根據白板內容評分，不要因為學生態度好就加分。
每一項都要附上簡短理由（note，繁體中文，40 字以內），並引用白板的行號（lines，整數陣列；沒有證據時給空陣列）。
白板每一行前面標了作者：[學生]、[AI]、[貼上]、[匯入]。只有 [學生] 的行代表學生自己的理解；[AI] 寫的內容不算學生的表現。
strengths、weaknesses、suggestions 各 1～3 點，每點 40 字以內，具體指出內容（不要空泛的稱讚）。
只輸出一個 JSON 物件，不要有其他文字或 Markdown 區塊。`;

function problemPrompt(input: AssessInput, reveal: string | null): string {
  const p = input.problem!;
  return `${COMMON_RULES}

評分項目（經典題目）：
- answer（0～3）：對照參考答案。3 = 正確，而且有檢查、單位完整；2 = 正確；1 = 方向對但算錯或漏解；0 = 錯或沒寫。只看學生寫的答案；AI 寫的答案不算。
- reasoning（0～3）：3 = 每一步都有理由；2 = 有小跳步；1 = 只有片段；0 = 沒有過程。
- expression（0～1）：符號、單位、條理清楚給 1。
${reveal !== null ? "- answeredBeforeReveal（true/false）：看【看詳解那一刻的白板】，學生在看詳解之前是否已經自己寫出最終答案。\n" : ""}
輸出格式：
{"answer":{"score":0,"note":"","lines":[]},"reasoning":{"score":0,"note":"","lines":[]},"expression":{"score":0,"note":"","lines":[]},${reveal !== null ? '"answeredBeforeReveal":false,' : ""}"strengths":[],"weaknesses":[],"suggestions":[]}

【題目】${p.title}（題型：${p.type}）
${p.question.trim()}

【參考答案與詳解】
${p.answer.trim() || "（沒有提供）"}
${redPenSection(input)}${reveal !== null ? `\n【看詳解那一刻的白板】\n${reveal.trim() || "（空白）"}\n` : ""}${
    input.structure
      ? `\n【結構答案的程式比對】${structureNote(input.structure)}（這是 RDKit 的比對結果，請以此判斷結構是否正確，不要自己目測）\n`
      : ""
  }`;
}

function notesPrompt(input: AssessInput): string {
  const own = !input.coverage;
  return `${COMMON_RULES}

這是一份「教學筆記」：學生用費曼學習法，用自己的話把這一講教給別人。評分項目：
- correctness（0～3）：概念有沒有錯（主要看紅筆 ✗、刪除的數量與嚴重程度，以及口試答錯的概念）。3 = 沒有錯誤；2 = 只有小錯；1 = 有重要概念錯誤；0 = 大部分錯誤或幾乎沒寫。
${own ? `- coverage：逐條判斷每個學習目標在白板上（以學生寫的內容為主）是 "full"（完整講清楚）、"partial"（有提到但不完整）、"none"（沒有）。\n` : ""}- clarity（0～2）：費曼清晰度。用自己的話、有例子或比喻、初學者看得懂、沒有堆術語。2 = 都做到；1 = 部分；0 = 照抄或堆術語。

輸出格式：
{"correctness":{"score":0,"note":"","lines":[]},${own ? '"coverage":[{"objective":1,"level":"full","lines":[]}],' : ""}"clarity":{"score":0,"note":"","lines":[]},"strengths":[],"weaknesses":[],"suggestions":[]}

【這一講】${input.lectureTitle}
【學習目標】
${input.objectives.map((o, i) => `${i + 1}. ${o}`).join("\n") || "（沒有列出）"}

【講義（評分的依據）】
${input.lectureBody?.trim() || "（沒有講義內容）"}
${redPenSection(input)}${coverageQuizSection(input)}`;
}

interface Scored {
  score: number;
  note: string;
  lines: number[];
}

/** 從模型的回覆取出 JSON 物件（容許外面包了 ```json 或多了說明文字）。 */
export function extractJson(text: string, who = "評分員"): unknown {
  const s = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error(`${who}沒有輸出 JSON`);
  return JSON.parse(s.slice(a, b + 1));
}

/**
 * 評分員給的分數：只接受數字或數字字串。null、空字串、true 經過 Number() 會變成 0 或 1，
 * 會被當成正式分數，所以一律回傳 NaN（當成格式錯誤，會重試）。
 */
export function scoreNumber(raw: unknown): number {
  return typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
}

function scored(v: unknown, max: number, name: string): Scored {
  const o = (v ?? {}) as Record<string, unknown>;
  const n = scoreNumber(o.score);
  if (!Number.isFinite(n)) throw new Error(`評分員的「${name}」沒有分數`);
  return {
    score: Math.max(0, Math.min(max, Math.round(n))),
    note: typeof o.note === "string" ? o.note.slice(0, 200) : "",
    lines: Array.isArray(o.lines) ? o.lines.map(Number).filter((x) => Number.isInteger(x) && x > 0).slice(0, 20) : [],
  };
}

const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, 200)).slice(0, 5) : []);

/** 把評分員的 JSON 轉成評分結果；格式不對就丟出錯誤。 */
export function parseAssessorReply(input: AssessInput, stats: SessionStats, raw: unknown, revealed: boolean): AssessOutput {
  const o = (raw ?? {}) as Record<string, unknown>;
  const common = { strengths: strList(o.strengths), weaknesses: strList(o.weaknesses), suggestions: strList(o.suggestions) };
  const item = (key: string, label: string, s: Scored, max: number): AssessmentItem => ({ key, label, score: s.score, max, by: "llm", note: s.note, lines: s.lines });

  if (input.kind === "problem") {
    const answer = scored(o.answer, 3, "答案");
    const reasoning = scored(o.reasoning, 3, "推理過程");
    const expression = scored(o.expression, 1, "表達");
    if (revealed && typeof o.answeredBeforeReveal !== "boolean") throw new Error("評分員沒有判斷看詳解前是否已寫出答案");
    const ind = independenceScore(stats, revealed && o.answeredBeforeReveal === false);
    // 結構答案：程式比對相同 → 至少 2；不同 → 最多 1（docs/chem.md §3）
    const st = input.structure;
    if (st && st.matched !== null) {
      answer.score = st.matched ? Math.max(2, answer.score) : Math.min(1, answer.score);
      answer.note = `${structureNote(st)}。${answer.note}`;
    }
    const breakdown: AssessmentItem[] = [
      item("answer", "答案", answer, 3),
      item("reasoning", "推理過程", reasoning, 3),
      item("expression", "表達", expression, 1),
      { key: "independence", label: "獨立程度", score: ind.score, max: 3, by: "program", note: ind.note },
    ];
    return { rubric: RUBRIC.problem, score: totalScore(breakdown), breakdown, stats, ...common };
  }

  const correctness = scored(o.correctness, 3, "正確性");
  const clarity = scored(o.clarity, 2, "費曼清晰度");
  let levels: CoverageLevel[];
  let coverageLines: number[];
  let coverageNote = "";
  if (input.coverage) {
    // 涵蓋度檢查員的結果；口試答對的目標至少算 partial（SPEC §13.3）
    const quizOk = new Set(input.quiz?.correctObjectives ?? []);
    const raised: number[] = [];
    levels = input.coverage.map((c, i) => {
      if (c.level === "none" && quizOk.has(i + 1)) {
        raised.push(i + 1);
        return "partial";
      }
      return c.level;
    });
    coverageLines = input.coverage.flatMap((c) => (c.level !== "none" ? c.lines : []));
    if (raised.length) coverageNote = `；口試答對，第 ${raised.join("、")} 個目標提高為「部分」`;
  } else {
    if (!Array.isArray(o.coverage)) throw new Error("評分員沒有逐條判斷學習目標的涵蓋度");
    levels = input.objectives.map((_, i) => {
      const hit = (o.coverage as Array<Record<string, unknown>>).find((c) => Number(c?.objective) === i + 1);
      const l = hit?.level;
      return l === "full" || l === "partial" ? l : "none";
    });
    coverageLines = (o.coverage as Array<Record<string, unknown>>).flatMap((c) => (Array.isArray(c?.lines) ? c.lines.map(Number) : [])).filter((x) => Number.isInteger(x) && x > 0);
  }
  const covered = coveredAmount(levels);
  const aut = autonomyScore(stats);
  const breakdown: AssessmentItem[] = [
    item("correctness", "正確性", correctness, 3),
    {
      key: "coverage",
      label: "涵蓋度",
      score: coverageScore(levels),
      max: 3,
      by: "llm",
      note: `學習目標涵蓋 ${covered}／${levels.length}${input.coverage ? "（涵蓋度檢查員）" : ""}${coverageNote}`,
      lines: [...new Set(coverageLines)].sort((a, b) => a - b).slice(0, 20),
    },
    item("clarity", "費曼清晰度", clarity, 2),
    { key: "autonomy", label: "自主性", score: aut.score, max: 2, by: "program", note: aut.note },
  ];
  return {
    rubric: RUBRIC.notes,
    score: totalScore(breakdown),
    breakdown,
    stats: {
      ...stats,
      coverage: input.objectives.map((objective, i) => ({ objective, level: levels[i] })),
      ...(input.quiz ? { quizQuestions: input.quiz.questions } : {}),
    },
    ...common,
  };
}

/** 請評分員評分。格式不對重試一次；仍失敗就丟出錯誤（不寫分數）。 */
export async function runAssessment(llm: LlmConfig, model: string, input: AssessInput): Promise<AssessOutput> {
  const stats = computeStats(input.blame, input.chat, input.checkpoints);
  const reveal = input.kind === "problem" ? boardAtReveal(input.chat, input.checkpoints) : null;
  const system = input.kind === "problem" ? problemPrompt(input, reveal) : notesPrompt(input);
  const user = `【學生的白板（附行號與作者）】\n${boardForAssessor(input.blame)}`;
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await chatCompletion(llm, {
      model,
      temperature: 0.1,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
        ...(lastError ? [{ role: "user", content: `上一次的輸出無法使用（${lastError.message}）。請只輸出符合格式的 JSON。` }] : []),
      ],
    });
    ensureActive(llm);
    try {
      return parseAssessorReply(input, stats, extractJson(res.message.content ?? ""), reveal !== null);
    } catch (e) {
      lastError = e as Error;
    }
  }
  throw new Error(`評分失敗：${lastError?.message ?? "未知錯誤"}。這一次沒有寫入分數，請稍後再試。`);
}
