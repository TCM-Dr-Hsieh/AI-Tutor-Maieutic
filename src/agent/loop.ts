// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板 agent 的 ReAct 迴圈（參考 TCM-Meridian 主 agent）：
 * 學生每送出一則訊息 = 一個「主輪」；主輪裡 agent 可以執行多個「子步驟」（呼叫工具 → 看觀察結果），
 * 最後一定以 reply 結束。
 *
 * 兩種協定：
 * - native：OpenAI 相容的原生 tool calling（模型支援 tools 時）。
 * - json：TCM 風格，模型每一步輸出 {thinking, action, action_input, next_step}（給不支援 tools 的模型）。
 */
import { LlmError, chatCompletion, ensureActive, modelCapabilities, type ChatMsg, type CompletionResult, type ContentPart, type LlmConfig, type Media, type ModelCaps, type ToolCall } from "./openrouter";
import { charsWithinTokens, effectiveLimit, estimateMessages, estimateTokens, historyKeep, needsCacheMarkers, outputTokens, trimToolResults, withCacheMarkers, type StepRecord } from "./context";
import { jsonProtocolAddendum, problemContextText, systemPrompt, turnMessageText, type ProblemContext } from "./prompt";
import { executeTool, STALE_BOARD_SUMMARY, toolsForMode, type AgentMode, type ToolOptions, type ToolOutcome, type TurnState, type WhiteboardHost } from "./tools";
import { fillLimits, type RoundLimits } from "./roundLimits";
import { boardImageLabel, boardImagesNote, type BoardImage } from "./boardImages";
import { numberLines } from "../lib/lineOps";
import { scratchpadForPrompt } from "../session/scratchpad";
import type { AgentTraceItem } from "../session/types";
import type { ToolProtocol } from "../lib/settings";

export interface HistoryTurn {
  user: string;
  mode: AgentMode;
  reply: string;
  actions: string[]; // 這一輪做過的事（摘要）
  /** 這一輪 AI 回覆的訊息 id（摘要記下摘要到哪裡、對話中顯示「已摘要」的位置） */
  id?: string;
}

/** 較早的對話摘要（SPEC §12.8 第 2 階段） */
export interface HistorySummary {
  /** 摘要到哪一輪（那一輪 AI 回覆的 id） */
  upToId: string;
  /** 摘要了幾輪 */
  turns: number;
  text: string;
}

/** 長上下文壓縮：對話歷史依預算放，放不下的分批併進摘要 */
export interface MemoryOptions {
  summary: HistorySummary | null;
  /** 舊摘要＋這一批對話 → 新摘要（firstTurn：這一批是第幾輪起，1 起算） */
  summarize(previous: string, turns: HistoryTurn[], firstTurn: number): Promise<string>;
  /** 存新的摘要（寫入前再檢查是否已經停止） */
  save(summary: HistorySummary): Promise<void>;
}

/** 這一輪的 system prompt 與上下文（教學筆記、經典題目各自組合，見 sessionPrompt.ts）。 */
export interface TurnContext {
  system: string;
  /** 第一則上下文訊息（講義或題目） */
  text: string;
  /** agent 對上下文的確認回覆 */
  ack: string;
  /** 上下文附圖（data URL） */
  images: Array<{ label: string; dataUrl: string }>;
}

export interface RunOptions {
  llm: LlmConfig;
  model: string;
  protocol: ToolProtocol;
  maxSteps: number;
  /** 新的通用上下文；有給時優先使用（problem、problemImages 為參考專案的舊介面） */
  context?: TurnContext;
  /** 每一輪畫圖、AI 產圖、動畫的次數上限（設定「🖼 圖片與動畫」；沒給時用預設） */
  limits?: RoundLimits;
  /** 提供化學工具（draw_chem、chem_check、lookup_compound） */
  chem?: boolean;
  problem?: ProblemContext;
  /** 題目附圖（data URL），會放進第一則上下文訊息 */
  problemImages?: Array<{ label: string; dataUrl: string }>;
  history: HistoryTurn[];
  mode: AgentMode;
  userText: string;
  timeline: string;
  /** 有產圖模型（免費模式沒有） */
  imageGen?: boolean;
  /** 白板上目前有效的紅筆標記（附在每一輪的訊息裡） */
  redPen?: string;
  /** 剛剛的涵蓋度檢查結果（💡 提示前自動檢查） */
  coverage?: string;
  /** 這一刷最近一次口試的紀錄與摘要 */
  quiz?: string;
  /** 對話附件（SPEC §12.6）：這一則附上的文件內容或目錄、之前的附件清單 */
  attachments?: string;
  /** 學生這一則訊息附上的圖片（只在這一輪附上） */
  userImages?: Array<{ label: string; dataUrl: string }>;
  /** 學生上一輪之後放上白板的圖（SPEC §12.6）：有 dataUrl 的附在這一則訊息，全部列在【學生剛放上白板的圖】 */
  boardImages?: BoardImage[];
  /** 這一輪開始時的 AI 塗鴉牆（host.scratchpad 有提供時才附上，SPEC §12.8） */
  scratchpad?: string;
  /** 上下文壓縮門檻（token，設定）；有效門檻 = min(這個值, 模型上下文長度 × 80%)（SPEC §12.8） */
  contextLimit?: number;
  /** 每一輪會變的背景資料，放在這一輪的訊息裡（總導師：日期、學習者畫像、專案概況；固定的放 context） */
  turnContext?: string;
  /** 長上下文壓縮（第 2 階段）：沒有提供時，對話歷史照第 1 階段分批移除（8～15 輪） */
  memory?: MemoryOptions;
  host: WhiteboardHost;
  onTrace?: (item: AgentTraceItem) => void;
}

export interface RunResult {
  reply: string;
  trace: AgentTraceItem[];
  actions: string[];
  steps: number;
  protocol: "native" | "json";
  /** 這一輪最後一次請求，服務回報的上下文 token 數（沒有回報時 undefined；對話框顯示上下文用量用） */
  lastPromptTokens?: number;
  /** 這一輪用的有效上下文門檻（token） */
  contextLimit: number;
  /** 步驟用完了：回覆是 App 自己的「步驟用完了」，不是模型寫的（評分判斷學生有沒有真的用到這個模式；2026-11-25 程式複查） */
  exhausted?: boolean;
}

/** 一輪的回覆：exhausted 是步驟用完了（回覆是 App 自己的說明） */
type TurnReply = { text: string; steps: number; exhausted?: boolean };


/** 影片（view_video 直接看影片）：說明＋影片 */
function videoParts(videos: Array<{ label: string; dataUrl: string }>): ContentPart[] {
  return videos.flatMap((v): ContentPart[] => [
    { type: "text", text: `（影片：${v.label}）` },
    { type: "video_url", video_url: { url: v.dataUrl } },
  ]);
}

function imageParts(images: Array<{ label: string; dataUrl: string }>): ContentPart[] {
  const parts: ContentPart[] = [];
  for (const img of images) {
    parts.push({ type: "text", text: `（圖片：${img.label}）` });
    parts.push({ type: "image_url", image_url: { url: img.dataUrl } });
  }
  return parts;
}

/** 這一輪的系統提示：上限的佔位符換成設定的數字（2026-11-26） */
export function systemFor(opts: Pick<RunOptions, "context" | "limits">): string {
  return fillLimits(opts.context?.system ?? systemPrompt(), opts.limits);
}

function baseMessages(opts: RunOptions, system: string, supportsImages: boolean, startBoard: string, plan: HistoryPlan): ChatMsg[] {
  const text = opts.context ? opts.context.text : problemContextText(opts.problem!);
  const images = opts.context ? opts.context.images : (opts.problemImages ?? []);
  const ack = opts.context ? opts.context.ack : "我已經讀完題目與參考答案，會依照教學原則，一步一步引導學生。";
  const ctx: ContentPart[] = [{ type: "text", text }];
  if (supportsImages && images.length) ctx.push(...imageParts(images));
  else if (images.length) ctx.push({ type: "text", text: `（上面的內容有 ${images.length} 張附圖，但目前的模型無法讀圖，請依文字描述。）` });

  const msgs: ChatMsg[] = [
    { role: "system", content: system },
    { role: "user", content: ctx },
    { role: "assistant", content: ack },
  ];
  // 較早的對話摘要：放在固定部分之後、對話歷史之前，只在併進新的一批時改變（可以快取）
  if (plan.summary) {
    msgs.push({ role: "user", content: `【較早的對話摘要】（第 1～${plan.summary.turns} 輪；原文在 /this/chat.md）\n${plan.summary.text}` });
    msgs.push({ role: "assistant", content: "好的，我記得這些較早的對話重點。" });
  }
  for (const turn of plan.kept) {
    msgs.push({ role: "user", content: `【模式】${turn.mode}\n${turn.user}` });
    const did = turn.actions.length ? `\n\n（這一輪我做了：${turn.actions.join("；")}）` : "";
    msgs.push({ role: "assistant", content: `${turn.reply}${did}` });
  }
  const turnText = turnMessageText({
    mode: opts.mode,
    userText: opts.userText,
    numberedBoard: numberLines(startBoard),
    timeline: opts.timeline,
    redPen: opts.redPen,
    coverage: opts.coverage,
    quiz: opts.quiz,
    attachments: opts.attachments,
    boardImages: boardImagesNote(opts.boardImages ?? [], supportsImages) || undefined,
    turnContext: opts.turnContext,
    olderNote: olderNoteOf(opts, plan),
  });
  const userImages = opts.userImages ?? [];
  // 學生剛放上白板的圖：能讀圖時接在附件的圖片後面（說明在【學生剛放上白板的圖】；不能讀圖時只有說明）
  const board = supportsImages ? (opts.boardImages ?? []).flatMap((b) => (b.dataUrl ? [{ label: boardImageLabel(b), dataUrl: b.dataUrl }] : [])) : [];
  if (!userImages.length && !board.length) msgs.push({ role: "user", content: turnText });
  else if (supportsImages) msgs.push({ role: "user", content: [{ type: "text", text: turnText }, ...imageParts([...userImages, ...board])] });
  else msgs.push({ role: "user", content: `${turnText}\n\n（學生附上 ${userImages.length} 張圖片，但目前的模型無法讀圖。請在 reply 中告訴學生：要讓 AI 看圖，請到「設定」換成能讀圖的模型。）` });
  return msgs;
}

/** 這一輪要帶的對話歷史 */
interface HistoryPlan {
  summary: HistorySummary | null;
  kept: HistoryTurn[];
  /** 沒有帶、也沒有摘要的較早輪數 */
  omitted: number;
}

/** 更早的對話沒有原文附上時，告訴 AI 怎麼讀原文 */
function olderNoteOf(opts: RunOptions, plan: HistoryPlan): string | undefined {
  if (!opts.host.vfs) return undefined;
  const read = '需要原文時用 search（path: "/this/chat.md"）找，或用 read 讀 /this/chat.md';
  if (plan.summary && plan.omitted) return `（第 1～${plan.summary.turns} 輪的對話已摘要在前面；之後還有 ${plan.omitted} 輪沒有附上；${read}）`;
  if (plan.summary) return `（第 1～${plan.summary.turns} 輪的對話已摘要在前面；${read}）`;
  if (plan.omitted) return `（上面只附了最近 ${plan.kept.length} 輪對話，更早還有 ${plan.omitted} 輪；${read}）`;
  return undefined;
}

/** 對話歷史至少保留幾輪原文 */
export const MIN_KEPT_TURNS = 4;
/** 對話歷史的預算至少這麼多（固定部分很大時也留一點） */
const MIN_HISTORY_BUDGET = 4000;
/**
 * 一次摘要請求最多併進多少對話（token）。平常一次只會擠出幾輪；第 2 階段之前就有上百輪的舊刷，
 * 第一次摘要時分成幾批依序滾動（每批成功就存檔），不會一次塞進一個很大的請求。
 */
export const SUMMARY_BATCH_TOKENS = 32000;

const turnTokens = (t: HistoryTurn) => estimateTokens(`${t.mode}\n${t.user}\n${t.reply}\n${t.actions.join("；")}`) + 8;

/** 文字縮到大約 tokens 這麼多：留開頭與結尾，中間註明省略（原文在 /this/chat.md） */
function clipMiddle(text: string, tokens: number): string {
  if (estimateTokens(text) <= tokens) return text;
  // 依估算的 token 逐字取開頭與結尾（不是依字元比例：開頭結尾是中文、中間是英文時，比例會留太多；Q65）；省略說明約 30 token
  const room = Math.max(0, tokens - 40);
  const head = charsWithinTokens(text, room * 0.6);
  const tail = charsWithinTokens(text.slice(head), room - estimateTokens(text.slice(0, head)), true);
  return `${text.slice(0, head)}\n（中間省略約 ${text.length - head - tail} 字；原文在 /this/chat.md）\n${tail ? text.slice(-tail) : ""}`;
}

/**
 * 單一輪就超過一次摘要的上限（例如學生貼了一整本講義）：送去摘要時，學生的訊息與回覆只留開頭和結尾（SPEC §12.8，Q58）。
 * 摘要本來就只留約 1500 字；原文都還在 /this/chat.md。
 */
export function fitTurnForSummary(t: HistoryTurn, max = SUMMARY_BATCH_TOKENS): HistoryTurn {
  if (turnTokens(t) <= max) return t;
  // 工具動作的清單也可能很長（很多步）：最多佔一成
  const actionText = t.actions.join("；");
  const actions = estimateTokens(actionText) > max * 0.1 ? [clipMiddle(actionText, Math.floor(max * 0.1))] : t.actions;
  const room = Math.floor(max * 0.9) - estimateTokens(`${t.mode}\n${actions.join("；")}`) - 100;
  const u = estimateTokens(t.user);
  const r = estimateTokens(t.reply);
  const forUser = Math.max(0, Math.floor((room * u) / Math.max(1, u + r)));
  return { ...t, actions, user: clipMiddle(t.user, forUser), reply: clipMiddle(t.reply, Math.max(0, room - forUser)) };
}
const sizeOf = (turns: HistoryTurn[]) => turns.reduce((n, t) => n + turnTokens(t), 0);

/**
 * 規劃這一輪的對話歷史（SPEC §12.8）：
 * - 沒有 memory：照第 1 階段分批移除（16 輪以內全帶，之後保留 8～15 輪）。
 * - 有 memory：依預算放；超過時一次把最舊的幾輪併進摘要，降到預算的 60% 以下（最近 4 輪一定保留原文）。
 *   預算 = 有效門檻的一半 − 固定部分 − 預留的輸出。摘要失敗時只帶放得下的最近幾輪，步驟紀錄註明。
 */
async function planHistory(opts: RunOptions, limit: number, fixed: number, push: Push, caps?: ModelCaps): Promise<HistoryPlan> {
  const all = opts.history;
  if (!opts.memory) {
    const keep = historyKeep(all.length);
    return { summary: null, kept: all.slice(all.length - keep), omitted: all.length - keep };
  }
  const { start, summary: current } = summaryStart(all, opts.memory.summary);
  let summary = current;
  const kept = all.slice(start);
  // 預留給回答的：和每一步實際送出的上限一樣（設定的「每次回應最多幾個 token」；2026-11-27，原本固定 6000）
  const reserve = outputTokens(opts.llm.maxTokens, opts.llm.contextLimit, caps?.contextLength, caps?.maxOutput);
  const budget = Math.max(MIN_HISTORY_BUDGET, Math.floor(limit / 2) - fixed - reserve);
  if (sizeOf(kept) <= budget) return { summary, kept, omitted: 0 };
  let fold = 0;
  while (kept.length - fold > MIN_KEPT_TURNS && sizeOf(kept.slice(fold)) > budget * 0.6) fold++;
  const r = await foldTurns(kept, fold, start, summary, opts.memory, opts.llm);
  summary = r.summary;
  const done = r.done;
  if (r.error) push({ kind: "error", title: `較早的對話摘要失敗${done ? `（已併進 ${done} 輪）` : ""}，這一輪只帶放得下的最近幾輪`, detail: r.error.message });
  if (done) push({ kind: "observation", title: `較早的 ${done} 輪對話已併進摘要（${r.batches > 1 ? `分 ${r.batches} 批，` : ""}共摘要了 ${summary!.turns} 輪）` });
  const rest = kept.slice(done);
  if (done === fold) return { summary, kept: rest, omitted: 0 };
  // 摘要不了（或只做了一部分）：只帶放得下的最近幾輪
  let drop = 0;
  while (rest.length - drop > MIN_KEPT_TURNS && sizeOf(rest.slice(drop)) > budget) drop++;
  return { summary, kept: rest.slice(drop), omitted: drop };
}

/** 摘要到哪裡：摘要之後的第一輪（0 起算）；摘要到的那一輪已經不在了（例如對話被清掉）就不用這份摘要 */
function summaryStart(all: HistoryTurn[], summary: HistorySummary | null): { start: number; summary: HistorySummary | null } {
  if (!summary) return { start: 0, summary: null };
  const at = all.findIndex((t) => t.id === summary.upToId);
  return at >= 0 ? { start: at + 1, summary } : { start: 0, summary: null };
}

/**
 * 把 kept 的前 fold 輪併進摘要（自動與手動壓縮共用；SPEC §12.8）：分批（每批最多 SUMMARY_BATCH_TOKENS、至少一輪）依序滾動，
 * 每批成功就存檔。中途失敗時回傳 error，已經成功的批次保留；按了停止照樣丟出 AbortError
 */
async function foldTurns(
  kept: HistoryTurn[],
  fold: number,
  start: number,
  summary: HistorySummary | null,
  memory: MemoryOptions,
  llm: LlmConfig,
): Promise<{ done: number; summary: HistorySummary | null; batches: number; error?: Error }> {
  const batches: HistoryTurn[][] = [];
  for (const whole of kept.slice(0, fold)) {
    const t = fitTurnForSummary(whole);
    const cur = batches[batches.length - 1];
    if (cur && sizeOf(cur) + turnTokens(t) <= SUMMARY_BATCH_TOKENS) cur.push(t);
    else batches.push([t]);
  }
  let done = 0;
  try {
    for (const batch of batches) {
      const last = batch[batch.length - 1];
      if (!last.id) break;
      const text = await memory.summarize(summary?.text ?? "", batch, start + done + 1);
      ensureActive(llm);
      const next: HistorySummary = { upToId: last.id, turns: start + done + batch.length, text };
      await memory.save(next);
      summary = next;
      done += batch.length;
    }
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    return { done, summary, batches: batches.length, error: e as Error };
  }
  return { done, summary, batches: batches.length };
}

/** 手動壓縮的結果：併進了幾輪、最新的摘要、還留著原文的輪數 */
export interface CompactResult {
  folded: number;
  summary: HistorySummary | null;
  remaining: number;
}

/**
 * 手動壓縮上下文（SPEC §12.8，2026-11-25 定案）：最近 4 輪（MIN_KEPT_TURNS）以外的對話全部併進摘要（約 1500 字），
 * 原文仍在 /this/chat.md。沒東西可壓時 folded = 0。摘要失敗時丟出錯誤（已經併進的批次保留）
 */
export async function compactHistory(history: HistoryTurn[], memory: MemoryOptions, llm: LlmConfig): Promise<CompactResult> {
  const { start, summary } = summaryStart(history, memory.summary);
  const kept = history.slice(start);
  const fold = compactableTurns(history, memory.summary);
  if (!fold) return { folded: 0, summary, remaining: kept.length };
  const r = await foldTurns(kept, fold, start, summary, memory, llm);
  if (r.error) throw new Error(`壓縮失敗${r.done ? `（已併進 ${r.done} 輪）` : ""}：${r.error.message}`);
  return { folded: r.done, summary: r.summary, remaining: kept.length - r.done };
}

/** 手動壓縮會併進幾輪：摘要之後、最近 4 輪以外的輪數（還沒有 id 的舊輪次不能摘要） */
export function compactableTurns(history: HistoryTurn[], summary: HistorySummary | null): number {
  const { start } = summaryStart(history, summary);
  const kept = history.slice(start);
  const n = Math.max(0, kept.length - MIN_KEPT_TURNS);
  // 摘要記的是那一輪的 id：沒有 id 的輪次摘要不了，從那裡停
  const firstMissing = kept.slice(0, n).findIndex((t) => !t.id);
  return firstMissing < 0 ? n : firstMissing;
}

/** 下一輪一開始就會送出的對話部分（摘要＋還留著原文的輪次），給對話框顯示上下文用量 */
export function historyUsage(history: HistoryTurn[], summary: HistorySummary | null): { summary: number; history: number; keptTurns: number } {
  const { start, summary: s } = summaryStart(history, summary);
  const kept = history.slice(start);
  return { summary: s ? estimateTokens(s.text) + 40 : 0, history: sizeOf(kept), keptTurns: kept.length };
}

function parseArgs(raw: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    // 有些模型會在 JSON 外面包 ```json
    const m = /\{[\s\S]*\}/.exec(raw);
    if (m) {
      try {
        return JSON.parse(m[0]) as Record<string, unknown>;
      } catch {
        /* fallthrough */
      }
    }
    return { __parse_error: raw.slice(0, 200) };
  }
}

/** 這一輪有改白板的呼叫因為行號過時沒執行、之後也沒補做：回覆後面加一句（SPEC §16.1） */
function withStaleNote(text: string, unfixed: boolean): string {
  return unfixed ? `${text}\n\n（有一處白板的修改沒有完成，可以再請我改一次。）` : text;
}

function brief(s: string, n = 400): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/** 步驟紀錄裡的工具參數（學生展開看得到）：塗鴉牆只給 AI 看，不記內容（SPEC §12.8） */
function argsDetail(name: string, args: unknown): string {
  if (name === "update_scratchpad") {
    const mode = args && typeof args === "object" ? String((args as Record<string, unknown>).mode ?? "") : "";
    return `（${mode || "更新"}；塗鴉牆的內容只給 AI 看）`;
  }
  return brief(JSON.stringify(args ?? {}, null, 1), 1200);
}

/**
 * 每一步附在所有訊息最後的內容（SPEC §12.8）：塗鴉牆的最新內容，以及目前的白板。
 * 這一輪還沒改過白板時只註明「和這一輪開始時的白板相同」（不重複）；改過之後附上整份最新的白板。
 * 改白板的工具只回傳修改過程，前面的訊息不用改，快取不會中斷。
 */
function trailerText(opts: RunOptions, pad: string, startBoard: string): string {
  const now = opts.host.getMarkdown();
  const board =
    now === startBoard
      ? "【目前的白板】和上面【這一輪開始時的白板（附行號）】相同（這一輪還沒改過）；edit_whiteboard 的 line 以那裡的行號為準。"
      : `【目前的白板（附行號）：這一輪改過，這是最新內容；edit_whiteboard 的 line 一律以這裡的行號為準】\n${numberLines(now)}`;
  return opts.host.scratchpad ? `${scratchpadForPrompt(pad)}\n\n${board}` : board;
}

/**
 * 同一輪的上下文（SPEC §12.8）：送出前依大小修剪較早的工具結果、需要時加快取標記，
 * 最後附上塗鴉牆與最新的白板（不存進訊息）；送出後記下服務回報的 token 數。
 * 這一輪的訊息只往後加，前面的不改（修剪除外），快取不會中斷。
 */
class TurnWindow {
  readonly records: StepRecord[] = [];
  private lastPrompt?: number;
  private sentAt = 0;
  private readonly historyEnd: number;

  constructor(
    private readonly msgs: ChatMsg[],
    private readonly limit: number,
    private readonly cache: boolean,
  ) {
    this.historyEnd = msgs.length - 2;
  }

  /**
   * 送出前：回傳要送的訊息，以及這次換掉了幾個較早的工具結果。
   * trailer：塗鴉牆與最新的白板，附在所有訊息的最後（不存進訊息，下一步重新附上最新的；SPEC §12.8）。
   */
  prepare(trailer?: string): { messages: ChatMsg[]; trimmed: number } {
    const tail: ChatMsg[] = trailer ? [{ role: "user", content: trailer }] : [];
    const est = (this.lastPrompt != null ? this.lastPrompt + estimateMessages(this.msgs, this.sentAt) : estimateMessages(this.msgs)) + estimateMessages(tail);
    const { trimmed } = trimToolResults(this.msgs, this.records, est, this.limit);
    // 這次就送出了：附了指引全文的之後照一般的規則修剪（SPEC §12.10）
    for (const r of this.records) r.holdUntilSent = false;
    this.sentAt = this.msgs.length;
    // 快取標記：最後一個標記在塗鴉牆與白板前面（它們每一步都可能變）
    const body = this.cache ? withCacheMarkers(this.msgs, [0, 1, this.historyEnd, this.msgs.length - 1]) : this.msgs;
    return { messages: [...body, ...tail], trimmed };
  }

  /**
   * 收到回應後：記下實際的 token 數，回傳給步驟紀錄看的說明。
   * 這一步沒有回報：清掉，下一步照全部的訊息估算（不然只用更早那一步的數字加上這一步之後的訊息，會少算；第二輪複查）
   */
  received(usage: CompletionResult["usage"]): string {
    this.lastPrompt = usage?.prompt_tokens || undefined;
    if (!usage?.prompt_tokens) return "";
    const cached = usage.prompt_tokens_details?.cached_tokens;
    return `（上下文 ${usage.prompt_tokens.toLocaleString()} tokens${cached ? `，快取命中 ${cached.toLocaleString()}` : ""}）`;
  }

  /** hold：附了指引全文，下一次送出前不修剪 */
  record(label: string, step?: number, media = false, hold = false): void {
    this.records.push({ index: this.msgs.length - 1, label, step, media, ...(hold ? { holdUntilSent: true } : {}) });
  }
}

/** 服務拒絕這個請求的內容（4xx；金鑰、額度、權限、次數上限除外） */
function rejectedRequest(e: unknown): boolean {
  const status = e instanceof LlmError ? e.status ?? 0 : 0;
  return status >= 400 && status < 500 && ![401, 402, 403, 429].includes(status);
}

/** 這個模型不能看圖、不能直接看影片（送了被拒、錯誤訊息明確說不支援，chatCompletion 拿掉了）：步驟紀錄寫的（SPEC §12.6） */
export const IMAGES_DROPPED_TRACE = "這個模型不能看圖，圖沒有附上";
export const VIDEO_DROPPED_TRACE = "這個模型不能直接看影片，影片沒有附上";
/** 服務沒有收、但不是確定不能看（太大、張數太多、沒說原因，或模型清單寫了能看；外部複查 P2） */
export const IMAGES_REFUSED_TRACE = "服務沒有收這張圖（可能太大或張數太多），圖沒有附上";
export const VIDEO_REFUSED_TRACE = "服務沒有收這段影片（可能太大），影片沒有附上";

export async function runAgentTurn(opts: RunOptions): Promise<RunResult> {
  const caps = await modelCapabilities(opts.llm, opts.model);
  const protocol: "native" | "json" = opts.protocol === "auto" ? (caps?.tools === false ? "json" : "native") : opts.protocol;
  // 模型清單沒寫能不能看圖、直接看影片時當成能（2026-12-09 使用者定案）：送了被拒時 chatCompletion 拿掉重送、記住（SPEC §12.6）
  const supportsImages = caps?.images !== false;
  const trace: AgentTraceItem[] = [];
  const actions: string[] = [];
  const push = (item: AgentTraceItem) => {
    trace.push(item);
    opts.onTrace?.(item);
  };
  const turn: TurnState = { mode: opts.mode, boardEdits: 0, ...toolOptions(opts), modelVideo: caps?.video !== false, modelImages: supportsImages };
  const limit = effectiveLimit(opts.contextLimit, caps?.contextLength);
  const startBoard = opts.host.getMarkdown();
  const plan = await planHistory(opts, limit, fixedTokens(opts, startBoard), push, caps);
  const ctx: Ctx = { supportsImages, dropMedia: new Set(), imagesNote: "這個模型不能看圖", push, actions, limit, cache: needsCacheMarkers(opts.model), startBoard, plan };
  if (protocol === "json") {
    const reply = await runJson(opts, turn, ctx);
    return { reply: reply.text, trace, actions, steps: reply.steps, protocol, lastPromptTokens: ctx.lastPrompt, contextLimit: limit, ...(reply.exhausted ? { exhausted: true } : {}) };
  }
  try {
    const reply = await runNative(opts, turn, ctx);
    return { reply: reply.text, trace, actions, steps: reply.steps, protocol, lastPromptTokens: ctx.lastPrompt, contextLimit: limit, ...(reply.exhausted ? { exhausted: true } : {}) };
  } catch (e) {
    // 「自動」模式：服務拒絕原生工具呼叫（多半是 400 類錯誤），而且還沒有執行任何工具時，改用 JSON 協定重來一次。
    if (opts.protocol !== "auto" || !rejectedRequest(e) || trace.some((t) => t.kind === "tool")) throw e;
    push({ kind: "error", title: "這個服務不接受原生工具呼叫，改用 JSON 協定", detail: (e as Error).message });
    const reply = await runJson(opts, turn, ctx);
    return { reply: reply.text, trace, actions, steps: reply.steps, protocol: "json", lastPromptTokens: ctx.lastPrompt, contextLimit: limit, ...(reply.exhausted ? { exhausted: true } : {}) };
  }
}

/** 工具有圖、但這個模型不能看圖（沒有附上）：工具結果後面說明，模型才不會照「請看附上的圖」去猜（子 agent 複查 P3） */
function noImagesNote(outcome: ToolOutcome, ctx: Ctx): string {
  return outcome.images?.length && !ctx.supportsImages ? `\n（${ctx.imagesNote}：上面說的 ${outcome.images.length} 張圖沒有附上，不要猜圖的內容）` : "";
}

/**
 * 這個請求有圖、影片沒送出（這個模型不能看，或服務沒有收；chatCompletion 拿掉了）：圖沒送出時這一輪接下來不再附工具的圖；
 * 影片沒送出、或這個模型不能看圖時，不再直接送影片（view_video 改用截圖；圖只是服務沒有收時影片照舊）。步驟紀錄寫一次（SPEC §12.6）
 */
function noteDropped(res: CompletionResult, ctx: Ctx, turn: TurnState): void {
  const dropped = res.mediaDropped ?? [];
  const refused = res.mediaRefused ?? [];
  for (const m of dropped) ctx.dropMedia.add(m);
  if (dropped.includes("image") && ctx.supportsImages) {
    ctx.supportsImages = false;
    turn.modelImages = false;
    if (refused.includes("image")) {
      // 服務沒有收、但不是確定不能看（多半是太大）：這一輪之後的圖不再附，影片照舊；下一輪照送（不記）
      ctx.imagesNote = "服務沒有收圖";
      ctx.push({ kind: "error", title: IMAGES_REFUSED_TRACE });
    } else {
      // 不能看圖的也當成不能看影片（不然直接看影片要先錄一段才被拒，學生白等；子 agent 複查 P3）
      turn.modelVideo = false;
      ctx.push({ kind: "error", title: IMAGES_DROPPED_TRACE });
    }
  }
  if (dropped.includes("video") && turn.modelVideo) {
    turn.modelVideo = false;
    ctx.push({ kind: "error", title: refused.includes("video") ? VIDEO_REFUSED_TRACE : VIDEO_DROPPED_TRACE });
  }
}

type Push = (item: AgentTraceItem) => void;

interface Ctx {
  supportsImages: boolean;
  /** 這一輪已經拿掉的媒體：之後的請求先拿掉（不再每一步送一次被拒；子 agent 第二輪複查 P3） */
  dropMedia: Set<Media>;
  /** 工具的圖沒有附上時的說明（這個模型不能看圖，或服務沒有收） */
  imagesNote: string;
  push: Push;
  actions: string[];
  /** 有效的上下文門檻（token） */
  limit: number;
  /** 加快取標記（Claude 等） */
  cache: boolean;
  /** 這一輪開始時的白板 */
  startBoard: string;
  /** 這一輪的對話歷史 */
  plan: HistoryPlan;
  /** 最後一次請求，服務回報的上下文 token 數 */
  lastPrompt?: number;
}

/** 固定部分的大小（估算）：系統提示、講義或題目、這一輪的訊息、最後面的白板與塗鴉牆、附圖 */
export function fixedTokens(opts: RunOptions, startBoard: string): number {
  const ctxText = opts.context ? opts.context.text : problemContextText(opts.problem!);
  const images = (opts.context?.images.length ?? opts.problemImages?.length ?? 0) + (opts.userImages?.length ?? 0) + (opts.boardImages?.filter((b) => b.dataUrl).length ?? 0);
  const turn = [opts.userText, opts.timeline, opts.redPen, opts.coverage, opts.quiz, opts.attachments, boardImagesNote(opts.boardImages ?? [], true), opts.turnContext].filter(Boolean).join("\n");
  return estimateTokens(`${systemFor(opts)}\n${ctxText}\n${turn}\n${startBoard}\n${opts.scratchpad ?? ""}`) + images * 1000;
}

/** 訊息裡有沒有這段文字（文字內容；圖片不算） */
export function messagesContain(msgs: ChatMsg[], text: string): boolean {
  return msgs.some((m) => (typeof m.content === "string" ? m.content.includes(text) : Array.isArray(m.content) && m.content.some((p) => p.type === "text" && p.text.includes(text))));
}

/** 修剪時在步驟紀錄註明 */
function noteTrim(push: Push, step: number, trimmed: number): void {
  if (trimmed) push({ kind: "observation", title: `第 ${step} 步前・上下文接近上限，省略了 ${trimmed} 個較早的工具結果` });
}

async function runNative(opts: RunOptions, turn: TurnState, ctx: Ctx): Promise<TurnReply> {
  const { supportsImages, push, actions } = ctx;
  const tools = toolsForMode(opts.mode, toolOptions(opts));
  const { startBoard } = ctx;
  const messages = baseMessages(opts, systemFor(opts), supportsImages, startBoard, ctx.plan);
  const win = new TurnWindow(messages, ctx.limit, ctx.cache);
  // 工具指引載入了沒有：照這一步實際送出的訊息找（被修剪掉的工具結果找不到；SPEC §12.10）。
  // 不看之後接上的工具結果：同一個回應裡先讀指引、再呼叫要指引的工具時，模型寫那個呼叫時還沒看到指引
  // （v1.0.2 另一個 AI 第一次審查 P2），這一步才拿到的指引從下一步起才算
  let sent: ChatMsg[] = messages;
  turn.hasInContext = (text) => messagesContain(sent, text);
  let pad = opts.scratchpad ?? "";
  // 有改白板的呼叫因為行號過時沒執行、之後還沒有一步改白板成功（記到這一輪結束；另一個 AI 第一次審查 P3）
  let staleUnfixed = false;
  for (let step = 1; step <= opts.maxSteps; step++) {
    const last = step === opts.maxSteps;
    // 這一步還沒改過白板（同一步後面改白板的呼叫要看這個，SPEC §16.1）；這一步還沒附過指引（SPEC §12.10）
    turn.boardChangedInStep = false;
    turn.guidesInStep = new Set();
    const prepared = win.prepare(trailerText(opts, pad, startBoard));
    sent = [...prepared.messages];
    noteTrim(push, step, prepared.trimmed);
    const res = await chatCompletion(opts.llm, {
      model: opts.model,
      messages: prepared.messages,
      tools,
      tool_choice: last ? { type: "function", function: { name: "reply" } } : "auto",
      parallel_tool_calls: false,
      temperature: 0.4,
    }, { drop: ctx.dropMedia });
    // 撤回同意、換了網址或金鑰、按了 ⏹：這次的回應不採用（SPEC §16.4）
    ensureActive(opts.llm);
    noteDropped(res, ctx, turn);
    const usage = win.received(res.usage);
    // 這一步沒有回報就不顯示（不留前一步的數字；第二輪複查）
    ctx.lastPrompt = res.usage?.prompt_tokens || undefined;
    const msg = res.message;
    if (msg.reasoning) push({ kind: "thinking", title: `第 ${step} 步・思考`, detail: brief(msg.reasoning, 1500) });
    const calls: ToolCall[] = msg.tool_calls ?? [];
    if (calls.length === 0) {
      // 模型直接回文字：視為 reply（之前有修改沒補做的，一樣加那一句；另一個 AI 第二次審查 P3）
      const text = (msg.content ?? "").trim();
      if (text) return { text: withStaleNote(text, staleUnfixed), steps: step };
      messages.push({ role: "user", content: "請用工具繼續；要回覆學生時呼叫 reply。" });
      continue;
    }
    if (msg.content && msg.content.trim()) push({ kind: "thinking", title: `第 ${step} 步・想法`, detail: brief(msg.content.trim(), 800) });
    messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: calls });
    const followUpImages: Array<{ label: string; dataUrl: string }> = [];
    const followUpVideos: Array<{ label: string; dataUrl: string }> = [];
    let replyText: string | null = null;
    // 這一步有改白板的呼叫因為行號過時沒執行；這一步有改白板成功（SPEC §16.1）
    let staleBlocked = false;
    let changedInStep = false;
    for (const call of calls) {
      const args = parseArgs(call.function.arguments);
      let outcome: ToolOutcome;
      if ("__parse_error" in args) {
        // 塗鴉牆的參數不放進步驟紀錄（只給 AI 看）
        const raw = call.function.name === "update_scratchpad" ? "" : `：${String(args.__parse_error)}`;
        outcome = { ok: false, content: `錯誤：參數不是合法的 JSON${raw}`, summary: `${call.function.name} 參數錯誤` };
      } else {
        push({ kind: "tool", title: `第 ${step} 步・${call.function.name}${call === calls[0] ? usage : ""}`, detail: argsDetail(call.function.name, args) });
        ensureActive(opts.llm); // 已停止：收到的工具呼叫不再執行
        outcome = await executeTool(call.function.name, args, opts.host, turn);
        ensureActive(opts.llm);
        if (outcome.modified) turn.boardChangedInStep = changedInStep = true;
        if (outcome.summary === STALE_BOARD_SUMMARY) staleBlocked = true;
      }
      if (outcome.ok && call.function.name !== "reply") actions.push(outcome.summary);
      push({ kind: outcome.ok ? "observation" : "error", title: outcome.summary, detail: brief(outcome.content, 1500) });
      messages.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content: outcome.content + noImagesNote(outcome, ctx) });
      if (call.function.name !== "reply") win.record(`第 ${step} 步 ${outcome.summary}`, step, false, !!outcome.guideAttached);
      if (outcome.scratchpad != null) pad = outcome.scratchpad;
      if (outcome.images && ctx.supportsImages) followUpImages.push(...outcome.images);
      if (outcome.videos) followUpVideos.push(...outcome.videos);
      if (outcome.reply) replyText = outcome.reply;
    }
    // 整步跑完才更新「有修改沒補做」：這一步有新擋下的優先記著；沒有擋下、又有改白板成功，當成補做了
    // （另一個 AI 第二次審查 P3：原本逐個呼叫更新，「補做 C、擋下 D、重裁成功」時重裁把 D 清掉了）
    if (staleBlocked) staleUnfixed = true;
    else if (changedInStep) staleUnfixed = false;
    if (replyText && staleBlocked && !last) {
      // 回覆和被擋下的呼叫是同時寫的，可能說「都改好了」：先不給學生，請 AI 照最新的白板改完再回覆（子 agent 第二輪 P3）
      messages.push({ role: "user", content: "剛才的回覆還沒有送給學生：這一步有一個改白板的呼叫沒有執行（行號變了）。請照最新的白板把它改完，再呼叫 reply 回覆學生。" });
      // 步驟紀錄裡上面那個 reply 寫的是「回覆學生」：補一行，看紀錄的人才知道它沒有送出（子 agent 第三輪）
      push({ kind: "observation", title: "這次的回覆沒有送出：有一個改白板的呼叫沒執行，請 AI 改完再回覆" });
    } else if (replyText) {
      return { text: withStaleNote(replyText, staleUnfixed), steps: step };
    }
    if (followUpImages.length || followUpVideos.length) {
      messages.push({ role: "user", content: [{ type: "text", text: "【工具產生的圖片與影片】" }, ...imageParts(followUpImages), ...videoParts(followUpVideos)] });
      win.record(`第 ${step} 步產生的圖片`, step, true);
    }
  }
  return { text: "（這一輪的步驟用完了，我先停在這裡。你可以再問我一次。）", steps: opts.maxSteps, exhausted: true };
}

/** 這一輪提供哪些工具（依學習包、設定與白板介面） */
function toolOptions(opts: RunOptions): ToolOptions {
  return {
    limits: opts.limits,
    chem: !!opts.chem,
    redPen: !!opts.host.redPenReview,
    quiz: !!opts.host.startQuiz,
    lectureImages: !!opts.host.lectureImage,
    imageGen: opts.imageGen !== false,
    extra: opts.host.extraTools?.defs,
    attachments: !!opts.host.attachments,
    python: !!opts.host.python,
    // 裁切放上白板：要讀得到檔案（虛擬檔案系統）才有東西可以裁
    imageRegion: !!opts.host.imageRegion && !!opts.host.vfs,
    // 一次放好幾頁 PDF（SPEC §11.5）：PDF 從虛擬檔案系統找
    pdfPages: !!opts.host.pdfPages && !!opts.host.vfs,
    video: !!opts.host.videoFile,
    interactive: !!opts.host.interactive,
    viewVideo: !!opts.host.viewVideo,
    vfs: !!opts.host.vfs,
    semantic: !!opts.host.semanticSearch,
    scratchpad: !!opts.host.scratchpad,
  };
}

function toolDocsForJson(mode: AgentMode, o: ToolOptions): string {
  return toolsForMode(mode, o)
    .map((t) => `- ${t.function.name}：${t.function.description}\n  參數 schema：${JSON.stringify(t.function.parameters)}`)
    .join("\n");
}

async function runJson(opts: RunOptions, turn: TurnState, ctx: Ctx): Promise<TurnReply> {
  const { supportsImages, push, actions } = ctx;
  const { startBoard } = ctx;
  const messages = baseMessages(opts, systemFor(opts) + jsonProtocolAddendum(toolDocsForJson(opts.mode, toolOptions(opts))), supportsImages, startBoard, ctx.plan);
  const win = new TurnWindow(messages, ctx.limit, ctx.cache);
  // 工具指引載入了沒有：照這一輪實際要送的訊息找（被修剪掉的工具結果找不到；SPEC §12.10）
  turn.hasInContext = (text) => messagesContain(messages, text);
  let pad = opts.scratchpad ?? "";
  for (let step = 1; step <= opts.maxSteps; step++) {
    // 這一步還沒附過指引（不清的話，指引被修剪掉之後會被當成「這一步已經附上」而不再附全文；SPEC §12.10）
    turn.guidesInStep = new Set();
    if (step === opts.maxSteps) messages.push({ role: "user", content: "這是最後一步，請輸出 action = reply。" });
    const prepared = win.prepare(trailerText(opts, pad, startBoard));
    noteTrim(push, step, prepared.trimmed);
    const res = await chatCompletion(opts.llm, {
      model: opts.model,
      messages: prepared.messages,
      response_format: { type: "json_object" },
      temperature: 0.4,
    }, { drop: ctx.dropMedia });
    ensureActive(opts.llm);
    noteDropped(res, ctx, turn);
    const usage = win.received(res.usage);
    // 這一步沒有回報就不顯示（不留前一步的數字；第二輪複查）
    ctx.lastPrompt = res.usage?.prompt_tokens || undefined;
    const raw = (res.message.content ?? "").trim();
    messages.push({ role: "assistant", content: raw });
    const obj = parseArgs(raw);
    const action = String(obj.action ?? "");
    let input = obj.action_input as Record<string, unknown> | string | undefined;
    if (typeof input === "string") input = action === "reply" ? { message: input } : parseArgs(input);
    if (obj.thinking) push({ kind: "thinking", title: `第 ${step} 步・思考`, detail: brief(String(obj.thinking), 800) });
    if (!action) {
      messages.push({ role: "user", content: "【觀察結果】錯誤：輸出必須是含 action 的 JSON 物件。" });
      continue;
    }
    push({ kind: "tool", title: `第 ${step} 步・${action}${usage}`, detail: argsDetail(action, input) });
    ensureActive(opts.llm); // 已停止：收到的工具呼叫不再執行
    const outcome = await executeTool(action, (input ?? {}) as Record<string, unknown>, opts.host, turn);
    ensureActive(opts.llm);
    if (outcome.ok && action !== "reply") actions.push(outcome.summary);
    push({ kind: outcome.ok ? "observation" : "error", title: outcome.summary, detail: brief(outcome.content, 1500) });
    if (outcome.reply) return { text: outcome.reply, steps: step };
    const parts: ContentPart[] = [{ type: "text", text: `【第 ${step} 步的觀察結果】\n${outcome.content}${noImagesNote(outcome, ctx)}` }];
    if (outcome.images && ctx.supportsImages) parts.push(...imageParts(outcome.images));
    if (outcome.videos) parts.push(...videoParts(outcome.videos));
    messages.push({ role: "user", content: parts });
    win.record(`第 ${step} 步 ${outcome.summary}`, step, false, !!outcome.guideAttached);
    if (outcome.scratchpad != null) pad = outcome.scratchpad;
  }
  return { text: "（這一輪的步驟用完了，我先停在這裡。你可以再問我一次。）", steps: opts.maxSteps, exhausted: true };
}
