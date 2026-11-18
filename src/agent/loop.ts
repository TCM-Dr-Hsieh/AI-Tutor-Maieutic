/**
 * 白板 agent 的 ReAct 迴圈（參考 TCM-Meridian 主 agent）：
 * 學生每送出一則訊息 = 一個「主輪」；主輪裡 agent 可以執行多個「子步驟」（呼叫工具 → 看觀察結果），
 * 最後一定以 reply 結束。
 *
 * 兩種協定：
 * - native：OpenAI 相容的原生 tool calling（模型支援 tools 時）。
 * - json：TCM 風格，模型每一步輸出 {thinking, action, action_input, next_step}（給不支援 tools 的模型）。
 */
import { LlmError, chatCompletion, ensureActive, modelCapabilities, type ChatMsg, type ContentPart, type LlmConfig, type ToolCall } from "./openrouter";
import { jsonProtocolAddendum, problemContextText, systemPrompt, turnMessageText, type ProblemContext } from "./prompt";
import { executeTool, toolsForMode, type AgentMode, type ToolOptions, type ToolOutcome, type TurnState, type WhiteboardHost } from "./tools";
import { numberLines } from "../lib/lineOps";
import type { AgentTraceItem } from "../session/types";
import type { ToolProtocol } from "../lib/settings";

export interface HistoryTurn {
  user: string;
  mode: AgentMode;
  reply: string;
  actions: string[]; // 這一輪做過的事（摘要）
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
  host: WhiteboardHost;
  onTrace?: (item: AgentTraceItem) => void;
}

export interface RunResult {
  reply: string;
  trace: AgentTraceItem[];
  actions: string[];
  steps: number;
  protocol: "native" | "json";
}

const MAX_HISTORY_TURNS = 8;

function imageParts(images: Array<{ label: string; dataUrl: string }>): ContentPart[] {
  const parts: ContentPart[] = [];
  for (const img of images) {
    parts.push({ type: "text", text: `（圖片：${img.label}）` });
    parts.push({ type: "image_url", image_url: { url: img.dataUrl } });
  }
  return parts;
}

function systemFor(opts: RunOptions): string {
  return opts.context?.system ?? systemPrompt();
}

function baseMessages(opts: RunOptions, system: string, supportsImages: boolean): ChatMsg[] {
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
  for (const turn of opts.history.slice(-MAX_HISTORY_TURNS)) {
    msgs.push({ role: "user", content: `【模式】${turn.mode}\n${turn.user}` });
    const did = turn.actions.length ? `\n\n（這一輪我做了：${turn.actions.join("；")}）` : "";
    msgs.push({ role: "assistant", content: `${turn.reply}${did}` });
  }
  const turnText = turnMessageText({
    mode: opts.mode,
    userText: opts.userText,
    numberedBoard: numberLines(opts.host.getMarkdown()),
    timeline: opts.timeline,
    redPen: opts.redPen,
    coverage: opts.coverage,
    quiz: opts.quiz,
    attachments: opts.attachments,
  });
  const userImages = opts.userImages ?? [];
  if (!userImages.length) msgs.push({ role: "user", content: turnText });
  else if (supportsImages) msgs.push({ role: "user", content: [{ type: "text", text: turnText }, ...imageParts(userImages)] });
  else msgs.push({ role: "user", content: `${turnText}\n\n（學生附上 ${userImages.length} 張圖片，但目前的模型無法讀圖。請在 reply 中告訴學生：要讓 AI 看圖，請到「設定」換成能讀圖的模型。）` });
  return msgs;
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

function brief(s: string, n = 400): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

export async function runAgentTurn(opts: RunOptions): Promise<RunResult> {
  const caps = await modelCapabilities(opts.llm, opts.model);
  const protocol: "native" | "json" = opts.protocol === "auto" ? (caps?.tools === false ? "json" : "native") : opts.protocol;
  const supportsImages = caps?.images ?? true;
  const trace: AgentTraceItem[] = [];
  const actions: string[] = [];
  const push = (item: AgentTraceItem) => {
    trace.push(item);
    opts.onTrace?.(item);
  };
  const turn: TurnState = { mode: opts.mode, boardEdits: 0, ...toolOptions(opts) };
  if (protocol === "json") {
    const reply = await runJson(opts, turn, supportsImages, push, actions);
    return { reply: reply.text, trace, actions, steps: reply.steps, protocol };
  }
  try {
    const reply = await runNative(opts, turn, supportsImages, push, actions);
    return { reply: reply.text, trace, actions, steps: reply.steps, protocol };
  } catch (e) {
    // 「自動」模式：服務拒絕原生工具呼叫（多半是 400 類錯誤），而且還沒有執行任何工具時，改用 JSON 協定重來一次。
    const status = e instanceof LlmError ? e.status ?? 0 : 0;
    const rejected = status >= 400 && status < 500 && ![401, 402, 403, 429].includes(status);
    const nothingDone = !trace.some((t) => t.kind === "tool");
    if (opts.protocol !== "auto" || !rejected || !nothingDone) throw e;
    push({ kind: "error", title: "這個服務不接受原生工具呼叫，改用 JSON 協定", detail: (e as Error).message });
    const reply = await runJson(opts, turn, supportsImages, push, actions);
    return { reply: reply.text, trace, actions, steps: reply.steps, protocol: "json" };
  }
}

type Push = (item: AgentTraceItem) => void;

async function runNative(opts: RunOptions, turn: TurnState, supportsImages: boolean, push: Push, actions: string[]): Promise<{ text: string; steps: number }> {
  const tools = toolsForMode(opts.mode, toolOptions(opts));
  const messages = baseMessages(opts, systemFor(opts), supportsImages);
  for (let step = 1; step <= opts.maxSteps; step++) {
    const last = step === opts.maxSteps;
    const res = await chatCompletion(opts.llm, {
      model: opts.model,
      messages,
      tools,
      tool_choice: last ? { type: "function", function: { name: "reply" } } : "auto",
      parallel_tool_calls: false,
      temperature: 0.4,
      max_tokens: 6000,
    });
    // 撤回同意、換了網址或金鑰、按了 ⏹：這次的回應不採用（SPEC §16.4）
    ensureActive(opts.llm);
    const msg = res.message;
    if (msg.reasoning) push({ kind: "thinking", title: `第 ${step} 步・思考`, detail: brief(msg.reasoning, 1500) });
    const calls: ToolCall[] = msg.tool_calls ?? [];
    if (calls.length === 0) {
      // 模型直接回文字：視為 reply
      const text = (msg.content ?? "").trim();
      if (text) return { text, steps: step };
      messages.push({ role: "user", content: "請用工具繼續；要回覆學生時呼叫 reply。" });
      continue;
    }
    if (msg.content && msg.content.trim()) push({ kind: "thinking", title: `第 ${step} 步・想法`, detail: brief(msg.content.trim(), 800) });
    messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: calls });
    const followUpImages: Array<{ label: string; dataUrl: string }> = [];
    let replyText: string | null = null;
    for (const call of calls) {
      const args = parseArgs(call.function.arguments);
      let outcome: ToolOutcome;
      if ("__parse_error" in args) {
        outcome = { ok: false, content: `錯誤：參數不是合法的 JSON：${String(args.__parse_error)}`, summary: `${call.function.name} 參數錯誤` };
      } else {
        push({ kind: "tool", title: `第 ${step} 步・${call.function.name}`, detail: brief(JSON.stringify(args, null, 1), 1200) });
        ensureActive(opts.llm); // 已停止：收到的工具呼叫不再執行
        outcome = await executeTool(call.function.name, args, opts.host, turn);
        ensureActive(opts.llm);
      }
      if (outcome.ok && call.function.name !== "reply") actions.push(outcome.summary);
      push({ kind: outcome.ok ? "observation" : "error", title: outcome.summary, detail: brief(outcome.content, 1500) });
      messages.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content: outcome.content });
      if (outcome.images && supportsImages) followUpImages.push(...outcome.images);
      if (outcome.reply) replyText = outcome.reply;
    }
    if (replyText) return { text: replyText, steps: step };
    if (followUpImages.length) {
      messages.push({ role: "user", content: [{ type: "text", text: "【工具產生的圖片】" }, ...imageParts(followUpImages)] });
    }
  }
  return { text: "（這一輪的步驟用完了，我先停在這裡。你可以再問我一次。）", steps: opts.maxSteps };
}

/** 這一輪提供哪些工具（依學習包、設定與白板介面） */
function toolOptions(opts: RunOptions): ToolOptions {
  return {
    chem: !!opts.chem,
    redPen: !!opts.host.redPenReview,
    quiz: !!opts.host.startQuiz,
    lectureImages: !!opts.host.lectureImage,
    imageGen: opts.imageGen !== false,
    extra: opts.host.extraTools?.defs,
    attachments: !!opts.host.attachments,
  };
}

function toolDocsForJson(mode: AgentMode, o: ToolOptions): string {
  return toolsForMode(mode, o)
    .map((t) => `- ${t.function.name}：${t.function.description}\n  參數 schema：${JSON.stringify(t.function.parameters)}`)
    .join("\n");
}

async function runJson(opts: RunOptions, turn: TurnState, supportsImages: boolean, push: Push, actions: string[]): Promise<{ text: string; steps: number }> {
  const messages = baseMessages(opts, systemFor(opts) + jsonProtocolAddendum(toolDocsForJson(opts.mode, toolOptions(opts))), supportsImages);
  for (let step = 1; step <= opts.maxSteps; step++) {
    if (step === opts.maxSteps) messages.push({ role: "user", content: "這是最後一步，請輸出 action = reply。" });
    const res = await chatCompletion(opts.llm, {
      model: opts.model,
      messages,
      response_format: { type: "json_object" },
      temperature: 0.4,
      max_tokens: 6000,
    });
    ensureActive(opts.llm);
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
    push({ kind: "tool", title: `第 ${step} 步・${action}`, detail: brief(JSON.stringify(input ?? {}, null, 1), 1200) });
    ensureActive(opts.llm); // 已停止：收到的工具呼叫不再執行
    const outcome = await executeTool(action, (input ?? {}) as Record<string, unknown>, opts.host, turn);
    ensureActive(opts.llm);
    if (outcome.ok && action !== "reply") actions.push(outcome.summary);
    push({ kind: outcome.ok ? "observation" : "error", title: outcome.summary, detail: brief(outcome.content, 1500) });
    if (outcome.reply) return { text: outcome.reply, steps: step };
    const parts: ContentPart[] = [{ type: "text", text: `【第 ${step} 步的觀察結果】\n${outcome.content}` }];
    if (outcome.images && supportsImages) parts.push(...imageParts(outcome.images));
    messages.push({ role: "user", content: parts });
  }
  return { text: "（這一輪的步驟用完了，我先停在這裡。你可以再問我一次。）", steps: opts.maxSteps };
}
