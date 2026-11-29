// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 口試（SPEC §12.4）：口試官是專用的 AI 呼叫，學生每回答一題呼叫一次，輸出 JSON。
 *
 * - 只出簡答題，一次一題；每一題記下對應哪個學習目標與判定（答對、部分對、答錯）
 * - 至少 3 題、最多 5 題（程式強制）；前 3 題都答得好就結束
 * - 提早結束：已回答的題目照樣算，請口試官寫摘要；一題都沒答就直接結束
 * - 紀錄存在這一刷的 quizzes.json；最近一次的摘要交給家教 agent 與評分員
 */
import { chatCompletion, ensureActive, type ChatMsg, type LlmConfig } from "../agent/openrouter";
import type { LineBlame } from "../lib/history";
import { boardForAssessor, extractJson } from "./assess";

export type QuizResult = "correct" | "partial" | "wrong";
export type QuizStatus = "active" | "finished" | "ended";

export interface QuizQuestion {
  n: number;
  /** 對應第幾個學習目標（1 起算，出題當時的清單）；沒有對應時是 null */
  objective: number | null;
  /**
   * 出題當時那個學習目標的文字（2026-11-24 快速學習第四輪複查：學習目標改了之後，舊的口試照序號算到新的目標上，
   * 答對「直線斜率」替「圓面積公式」加了分）。之前的紀錄沒有，照序號
   */
  objectiveText?: string;
  /**
   * 出題當時清單上同一段文字的第幾個（0 起算；0 時不記）：兩個目標文字完全一樣時各自算，換了順序也一樣
   * （快速學習第五、六輪複查）
   */
  objectiveNth?: number;
  question: string;
  answer?: string;
  result?: QuizResult;
  feedback?: string;
}

export interface QuizRecord {
  id: string;
  startedAt: string;
  endedAt?: string;
  /** active 進行中、finished 口試官結束、ended 學生提早結束 */
  status: QuizStatus;
  model: string;
  questions: QuizQuestion[];
  summary?: { text: string; weak: string[] };
}

export const MIN_QUESTIONS = 3;
export const MAX_QUESTIONS = 5;
export const RESULT_BADGE: Record<QuizResult, string> = { correct: "✓ 答對", partial: "◐ 部分對", wrong: "✗ 答錯" };

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const optional = (v: unknown, ok: (x: unknown) => boolean) => v === undefined || ok(v);
const isStr = (x: unknown) => typeof x === "string";

/** 口試的一題：家教、評分、口試官整理口試上下文時用到的欄位（quizForPrompt、correctObjectives、answered） */
function validQuestion(x: unknown): boolean {
  return (
    isRec(x) &&
    typeof x.n === "number" &&
    isStr(x.question) &&
    (x.objective === null || optional(x.objective, (v) => typeof v === "number")) &&
    optional(x.objectiveText, isStr) &&
    optional(x.objectiveNth, (v) => typeof v === "number") &&
    optional(x.answer, isStr) &&
    optional(x.result, (v) => v === "correct" || v === "partial" || v === "wrong") &&
    optional(x.feedback, isStr)
  );
}

/**
 * 口試紀錄的格式整理：狀態、每一題、摘要的格式都要對，不然那一筆口試不用（2026-11-25 程式複查：有一題是 null、
 * 摘要少了 weak、答案是數字時，筆記打得開，但每一輪家教、評分整理口試上下文都出錯，這一則筆記的 AI 都不能用）。
 * 拿掉的整筆由 readAttempt 照筆數判斷、先備份
 */
export function normalizeQuizzes(raw: unknown): QuizRecord[] {
  return Array.isArray(raw)
    ? raw.filter(
        (q): q is QuizRecord =>
          isRec(q) &&
          isStr(q.id) &&
          (q.status === "active" || q.status === "finished" || q.status === "ended") &&
          Array.isArray(q.questions) &&
          q.questions.every(validQuestion) &&
          optional(q.summary, (s) => isRec(s) && isStr(s.text) && Array.isArray(s.weak) && s.weak.every(isStr)),
      )
    : [];
}

export function activeQuiz(quizzes: QuizRecord[]): QuizRecord | undefined {
  const last = quizzes[quizzes.length - 1];
  return last?.status === "active" ? last : undefined;
}

export function answered(q: QuizRecord): QuizQuestion[] {
  return q.questions.filter((x) => x.result);
}

/** 最近一次結束、而且至少回答了一題的口試（評分與家教 agent 用） */
export function latestDoneQuiz(quizzes: QuizRecord[]): QuizRecord | undefined {
  for (let i = quizzes.length - 1; i >= 0; i--) {
    const q = quizzes[i];
    if (q.status !== "active" && answered(q).length) return q;
  }
  return undefined;
}

/**
 * 這一題現在對應第幾個學習目標（1 起算）：記著出題當時的文字，就在現在的學習目標裡找同一段文字的第幾個
 * （出題當時是同文字的第幾個就找第幾個：兩個目標文字完全一樣時各自算，換了順序也一樣；第五、六輪複查）；
 * 找不到（改掉了、同文字的少了）就是 null。之前的紀錄沒有文字、或沒給現在的學習目標時，照序號
 */
export function currentObjective(x: QuizQuestion, objectives?: string[]): number | null {
  if (!x.objective) return null;
  if (x.objectiveText === undefined || !objectives) return x.objective;
  const at = objectives.flatMap((o, i) => (o === x.objectiveText ? [i + 1] : []));
  return at[x.objectiveNth ?? 0] ?? null;
}

/** 答對的學習目標（現在的序號）：objectives 是現在的學習目標，對不上的（改掉了）不算 */
export function correctObjectives(q: QuizRecord | undefined, objectives?: string[]): number[] {
  if (!q) return [];
  const ids = answered(q)
    .filter((x) => x.result === "correct")
    .map((x) => currentObjective(x, objectives))
    .filter((n): n is number => n !== null);
  return [...new Set(ids)].sort((a, b) => a - b);
}

/** 出題當時記下那個學習目標的文字，以及它是清單上同一段文字的第幾個（第一個時不記） */
function objectiveTextOf(objective: number | null, objectives?: string[]): { objectiveText?: string; objectiveNth?: number } {
  const text = objective ? objectives?.[objective - 1] : undefined;
  if (text === undefined) return {};
  const nth = objectives!.slice(0, objective! - 1).filter((o) => o === text).length;
  return nth ? { objectiveText: text, objectiveNth: nth } : { objectiveText: text };
}

/** 這一題對應的學習目標（給 AI 看的說明）：照現在的學習目標標序號；已經改掉的註明當時的目標 */
function objectiveLabel(x: QuizQuestion, objectives?: string[]): string {
  if (!x.objective) return "";
  if (x.objectiveText !== undefined && !objectives) return `（學習目標：${x.objectiveText}）`;
  const now = currentObjective(x, objectives);
  return now ? `（學習目標 ${now}）` : `（當時的學習目標「${x.objectiveText}」，現在已經改了，不算現在的哪一個）`;
}

/** 口試紀錄的文字版（給家教 agent、評分員看）。objectives：現在的學習目標（照它標序號） */
export function quizForPrompt(q: QuizRecord, objectives?: string[]): string {
  const rows = answered(q).map(
    (x) => `第 ${x.n} 題${objectiveLabel(x, objectives)} ${RESULT_BADGE[x.result!]}\n  問：${x.question}\n  答：${(x.answer ?? "").slice(0, 400)}${x.feedback ? `\n  回饋：${x.feedback}` : ""}`,
  );
  const tail = q.summary ? `\n摘要：${q.summary.text}${q.summary.weak.length ? `\n不穩的概念：${q.summary.weak.join("、")}` : ""}` : "";
  return `${q.status === "ended" ? "（學生提早結束）\n" : ""}${rows.join("\n")}${tail}`;
}

// ---------------------------------------------------------------------------
// 口試官
// ---------------------------------------------------------------------------

export interface ExaminerInput {
  language: string;
  audience: string;
  lectureTitle: string;
  objectives: string[];
  lectureBody?: string;
  blame: LineBlame[];
  /** 最近的涵蓋度檢查（文字版） */
  coverage?: string;
  /** 白板上的紅筆標記（文字版） */
  redPen?: string;
  /** 最近幾輪對話 */
  recentChat?: string;
}

export interface NextQuestion {
  question: string;
  objective: number | null;
}

export type ExaminerTask = { kind: "start" } | { kind: "answer"; answer: string } | { kind: "summarize" };

export interface AnswerStep {
  result: QuizResult;
  feedback: string;
  next?: NextQuestion;
  summary?: { text: string; weak: string[] };
}

function systemPrompt(input: ExaminerInput): string {
  return `你是「口試官」。學生剛學完這一講，現在由你口試，檢查他是否真的懂。你不是家教：不教、不給提示、不公布完整答案。

出題：
- 只出簡答題，一次一題：請學生用自己的話說明、舉例、比較，或「如果……會怎樣」。不要出是非題、選擇題，也不要一題問好幾件事。
- 優先問：涵蓋度不足的學習目標、紅筆標出的問題、白板上講得不穩的地方；也可以問剛剛教過的內容。不要重複問已經問過的。
- 每一題標明對應第幾個學習目標（objective，從 1 開始；都不對應時用 null）。
- 題目 60 字以內，符合學習者的程度（${input.audience}）。

判定學生的回答（以講義為準）：
- correct：重點都對，而且用自己的話講清楚；partial：方向對但不完整或不精確；wrong：錯誤、答非所問，或說不知道。
- feedback：1～2 句，先說判定的理由，再給一句思考方向；不要直接說出完整答案。答對時具體肯定。

題數：至少 ${MIN_QUESTIONS} 題、最多 ${MAX_QUESTIONS} 題。前 ${MIN_QUESTIONS} 題都答對就結束；有 partial 或 wrong 時，針對不穩的地方追問，最多到第 ${MAX_QUESTIONS} 題。
結束時寫 summary：text（2～3 句：問了什麼、答得如何、建議接下來補什麼）、weak（不穩的概念，最多 3 個短語；都答對時給空陣列）。

使用學習包的語言（${input.language}）；繁體中文時用台灣用語。只輸出一個 JSON 物件，不要其他文字。

【這一講】${input.lectureTitle}
【學習目標】
${input.objectives.map((o, i) => `${i + 1}. ${o}`).join("\n") || "（沒有列出）"}

【講義（判定的依據）】
${input.lectureBody?.trim() || "（沒有講義內容）"}`;
}

function progressText(q: QuizRecord): string {
  if (!q.questions.length) return "（還沒有出題）";
  return q.questions
    .map((x) => `第 ${x.n} 題（學習目標 ${x.objective ?? "無"}）：${x.question}${x.result ? `\n學生回答：${x.answer ?? ""}\n判定：${x.result}` : "\n（等待學生回答）"}`)
    .join("\n\n");
}

function taskText(q: QuizRecord, task: ExaminerTask): string {
  if (task.kind === "start") return `出第 1 題。輸出：{"question":"題目","objective":1}`;
  if (task.kind === "summarize")
    return `學生提早結束口試。請根據已回答的題目寫 summary。輸出：{"summary":{"text":"…","weak":["…"]}}`;
  const k = q.questions.length;
  const rule =
    k < MIN_QUESTIONS
      ? `目前回答了 ${k} 題，還不能結束：一定要給 next（第 ${k + 1} 題）。`
      : k >= MAX_QUESTIONS
        ? `這是最後一題（第 ${MAX_QUESTIONS} 題）：一定要結束並寫 summary。`
        : `目前回答了 ${k} 題：依表現決定追問（給 next）或結束（finish 與 summary）。`;
  return `學生回答了第 ${k} 題：「${task.answer.slice(0, 2000)}」
請判定並決定下一步。${rule}
繼續：{"result":"partial","feedback":"…","next":{"question":"…","objective":2}}
結束：{"result":"correct","feedback":"…","finish":true,"summary":{"text":"…","weak":["…"]}}`;
}

function userPrompt(input: ExaminerInput, q: QuizRecord, task: ExaminerTask): string {
  const parts = [`【學生的白板（附行號與作者）】\n${boardForAssessor(input.blame)}`];
  if (input.coverage) parts.push(`【最近的涵蓋度檢查（可能已經過時）】\n${input.coverage}`);
  if (input.redPen) parts.push(`【白板上的紅筆標記】\n${input.redPen}`);
  if (input.recentChat) parts.push(`【最近的對話】\n${input.recentChat}`);
  parts.push(`【口試進度】\n${progressText(q)}`, `【這一次的任務】\n${taskText(q, task)}`);
  return parts.join("\n\n");
}

const RESULTS: readonly QuizResult[] = ["correct", "partial", "wrong"];

function parseNext(v: unknown, objectives: number): NextQuestion | undefined {
  const o = v as Record<string, unknown> | null;
  const question = typeof o?.question === "string" ? o.question.trim() : "";
  if (!question) return undefined;
  const n = Number(o?.objective);
  return { question: question.slice(0, 300), objective: Number.isInteger(n) && n >= 1 && n <= objectives ? n : null };
}

function parseSummary(v: unknown): { text: string; weak: string[] } | undefined {
  const o = v as Record<string, unknown> | null;
  const text = typeof o?.text === "string" ? o.text.trim() : "";
  if (!text) return undefined;
  const weak = Array.isArray(o?.weak) ? o.weak.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, 60)).slice(0, 3) : [];
  return { text: text.slice(0, 600), weak };
}

/**
 * 檢查口試官這一次的輸出（依任務與題數上下限）；不合格丟出錯誤，讓呼叫端重試。
 * k 是包含這一題在內，已經回答的題數。
 */
export function parseExaminerReply(raw: unknown, task: ExaminerTask, k: number, objectives: number): NextQuestion | AnswerStep | { text: string; weak: string[] } {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (task.kind === "start") {
    const next = parseNext(o, objectives);
    if (!next) throw new Error("沒有題目");
    return next;
  }
  if (task.kind === "summarize") {
    const summary = parseSummary(o.summary);
    if (!summary) throw new Error("沒有 summary");
    return summary;
  }
  const result = String(o.result ?? "").toLowerCase() as QuizResult;
  if (!RESULTS.includes(result)) throw new Error("result 必須是 correct、partial 或 wrong");
  const feedback = typeof o.feedback === "string" ? o.feedback.trim().slice(0, 300) : "";
  if (!feedback) throw new Error("沒有 feedback");
  const next = parseNext(o.next, objectives);
  const summary = parseSummary(o.summary);
  if (k >= MAX_QUESTIONS) {
    if (!summary) throw new Error(`已經第 ${MAX_QUESTIONS} 題，必須結束並寫 summary`);
    return { result, feedback, summary };
  }
  if (k < MIN_QUESTIONS || !o.finish) {
    if (!next) throw new Error(k < MIN_QUESTIONS ? `還不到 ${MIN_QUESTIONS} 題，必須給 next` : "沒有 next，也沒有結束");
    return { result, feedback, next };
  }
  if (!summary) throw new Error("結束時必須寫 summary");
  return { result, feedback, summary };
}

async function ask(llm: LlmConfig, model: string, input: ExaminerInput, q: QuizRecord, task: ExaminerTask): Promise<unknown> {
  const k = task.kind === "answer" ? q.questions.length : answered(q).length;
  const messages: ChatMsg[] = [
    { role: "system", content: systemPrompt(input) },
    { role: "user", content: userPrompt(input, q, task) },
  ];
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await chatCompletion(llm, {
      model,
      temperature: 0.4,
      messages: [...messages, ...(lastError ? [{ role: "user" as const, content: `上一次的輸出無法使用（${lastError.message}）。請只輸出符合格式的 JSON。` }] : [])],
    });
    ensureActive(llm);
    try {
      return parseExaminerReply(extractJson(res.message.content ?? "", "口試官"), task, k, input.objectives.length);
    } catch (e) {
      lastError = e as Error;
    }
  }
  throw new Error(`口試官沒有正確回應：${lastError?.message ?? "未知錯誤"}。這一題的紀錄沒有改變，請再送出一次。`);
}

export async function examinerStart(llm: LlmConfig, model: string, input: ExaminerInput, q: QuizRecord): Promise<NextQuestion> {
  return (await ask(llm, model, input, q, { kind: "start" })) as NextQuestion;
}

/** 學生回答目前這一題。q 的最後一題要是還沒回答的那一題。 */
export async function examinerAnswer(llm: LlmConfig, model: string, input: ExaminerInput, q: QuizRecord, answer: string): Promise<AnswerStep> {
  return (await ask(llm, model, input, q, { kind: "answer", answer })) as AnswerStep;
}

export async function examinerSummarize(llm: LlmConfig, model: string, input: ExaminerInput, q: QuizRecord): Promise<{ text: string; weak: string[] }> {
  return (await ask(llm, model, input, q, { kind: "summarize" })) as { text: string; weak: string[] };
}

// ---------------------------------------------------------------------------
// 套用結果（純函式）
// ---------------------------------------------------------------------------

/** objectives：出題時給口試官的學習目標（記下這一題對應的目標的文字） */
export function newQuiz(id: string, model: string, now: string, first: NextQuestion, objectives?: string[]): QuizRecord {
  return { id, startedAt: now, status: "active", model, questions: [{ n: 1, objective: first.objective, ...objectiveTextOf(first.objective, objectives), question: first.question }] };
}

/** 回答目前這一題：記下判定；有下一題就加上，結束就寫摘要。objectives：這一次給口試官的學習目標 */
export function applyAnswer(q: QuizRecord, answer: string, step: AnswerStep, now: string, objectives?: string[]): QuizRecord {
  const questions = q.questions.map((x, i) => (i === q.questions.length - 1 ? { ...x, answer, result: step.result, feedback: step.feedback } : x));
  if (step.next)
    return { ...q, questions: [...questions, { n: questions.length + 1, objective: step.next.objective, ...objectiveTextOf(step.next.objective, objectives), question: step.next.question }] };
  return { ...q, questions, status: "finished", endedAt: now, summary: step.summary };
}

/** 學生提早結束：拿掉還沒回答的那一題 */
export function endQuiz(q: QuizRecord, now: string, summary?: { text: string; weak: string[] }): QuizRecord {
  return { ...q, questions: answered(q), status: "ended", endedAt: now, ...(summary ? { summary } : {}) };
}

/** 口試官訊息的文字（對話與匯出都用這一份） */
export function examinerText(step: { result?: QuizResult; feedback?: string; next?: NextQuestion; n?: number; summary?: { text: string; weak: string[] } }): string {
  const parts: string[] = [];
  if (step.result) parts.push(`**${RESULT_BADGE[step.result]}**　${step.feedback ?? ""}`);
  if (step.next && step.n) parts.push(`**第 ${step.n} 題**：${step.next.question}`);
  if (step.summary) parts.push(`**口試結束**\n\n${step.summary.text}${step.summary.weak.length ? `\n\n不穩的概念：${step.summary.weak.join("、")}` : ""}`);
  return parts.join("\n\n");
}
