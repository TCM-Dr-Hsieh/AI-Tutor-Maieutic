// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 內容審查員（嚴格模式，SPEC §12.4）：家教要寫上白板的內容（文字與圖），先對照講義或詳解檢查。
 *
 * - 一次專用的 AI 呼叫，輸出 JSON；只有「擋下」的問題（概念錯、計算錯、和依據矛盾、寫一步時提早寫出答案、
 *   把假說寫成定論）才不通過。不同但正確的解法要接受。
 * - 格式錯重試一次，再失敗就丟出錯誤，呼叫端不寫入（fail-closed）。
 */
import { chatCompletion, ensureActive, type ContentPart, type LlmConfig } from "../agent/openrouter";
import { extractJson } from "./assess";
import type { SessionKind } from "./types";

export interface ReviewFigure {
  path: string;
  caption: string;
  /** 圖的種類與描述（繪圖 spec、化學圖 JSON、產圖 prompt 與標籤） */
  kind: string;
  description: string;
  png?: string | null;
}

export interface ReviewRequest {
  mode: string;
  kind: SessionKind;
  language: string;
  lectureTitle: string;
  objectives: string[];
  lectureBody?: string;
  problem?: { title: string; question: string; answer: string };
  /** 新版白板的每一行 */
  board: string[];
  /** 這次新增或改寫的行（1 起算） */
  changed: number[];
  figures: ReviewFigure[];
  /** 審查員模型能不能讀圖 */
  canSeeImages: boolean;
}

export interface ReviewIssue {
  line?: number;
  figure?: string;
  problem: string;
  fix?: string;
  block: boolean;
}

export interface ReviewVerdict {
  pass: boolean;
  issues: ReviewIssue[];
  /** 圖有沒有實際看過（模型不能讀圖時只審描述） */
  imagesChecked: boolean;
}

const MODE_NAME: Record<string, string> = { teach: "教我下一段", step: "寫一步", reveal: "看完整詳解", chat: "自由對話（學生請家教寫上白板）" };

/** 新版白板中，和舊版不一樣的行（新增或改寫；比對時考慮重複的行） */
export function changedLines(before: string, after: string): number[] {
  const left = new Map<string, number>();
  for (const l of before.split("\n")) left.set(l, (left.get(l) ?? 0) + 1);
  const out: number[] = [];
  after.split("\n").forEach((l, i) => {
    const n = left.get(l) ?? 0;
    if (n > 0) left.set(l, n - 1);
    else if (l.trim()) out.push(i + 1);
  });
  return out;
}

function systemPrompt(r: ReviewRequest): string {
  const basis =
    r.kind === "notes"
      ? `【這一講】${r.lectureTitle}\n【學習目標】\n${r.objectives.map((o, i) => `${i + 1}. ${o}`).join("\n") || "（沒有列出）"}\n\n【講義（依據）】\n${r.lectureBody?.trim() || "（沒有講義內容）"}`
      : `【題目】${r.problem?.title ?? ""}\n${r.problem?.question.trim() ?? ""}\n\n【參考答案與詳解（依據；只是其中一種解法）】\n${r.problem?.answer.trim() || "（沒有提供。請自己謹慎判斷，不確定的不要擋。）"}`;
  return `你是嚴謹的「內容審查員」。AI 家教準備把內容寫上學生的白板（筆記）。請對照【依據】檢查這次新增或改寫的內容（標記 [新] 的行）與附上的圖是否正確；沒有標記的行只是上下文，不用審。

不通過（block: true）的情況只有這幾種：
1. 概念錯誤或計算錯誤。
2. 和【依據】的概念矛盾。
3. ${r.mode === "step" ? "（這一輪是「寫一步」）提早寫出最終答案：題目要求的最後數值、選項或結論。" : "（這一輪不是「寫一步」，不必檢查是否寫出答案。）"}
4. 把依據中標示為「作者經驗」「待驗證的假說」「有爭議」的內容寫成定論。

一定要接受（不要擋）：
- 和詳解不同、但正確的解法、步驟順序、寫法與符號。詳解只是其中一種解法。
- 依據沒有提到、但屬於該領域公認基礎知識的正確補充。
- 內容正確、只是和這一講的主題關係不大（例如學生要求的延伸內容）：最多列為建議，不要擋。
- 用詞、排版、表達方式的小問題：可以列在 issues，但 block: false。

圖：檢查圖的內容和描述、圖說是否一致，標籤是否指對位置，數值、比例、化學結構是否正確。${r.canSeeImages ? "" : "（你看不到圖，只能依描述判斷。）"}

problem 與 fix 用學習包的語言（${r.language}），各 60 字以內。只輸出一個 JSON 物件：
{"pass":true,"issues":[{"line":12,"figure":null,"problem":"問題","fix":"怎麼改","block":false}]}
pass 必須是「沒有任何 block: true 的問題」。

${basis}`;
}

function userContent(r: ReviewRequest): ContentPart[] {
  const changed = new Set(r.changed);
  const board = r.board.map((l, i) => `${i + 1}${changed.has(i + 1) ? " [新]" : ""} ${l}`).join("\n");
  const parts: ContentPart[] = [{ type: "text", text: `【模式】${MODE_NAME[r.mode] ?? r.mode}\n\n【白板（附行號）】\n${board}` }];
  for (const f of r.figures) {
    parts.push({ type: "text", text: `\n【圖 ${f.path}】（${f.kind}）圖說：${f.caption || "（沒有）"}\n描述：${f.description.slice(0, 4000) || "（沒有）"}` });
    if (r.canSeeImages && f.png) parts.push({ type: "image_url", image_url: { url: f.png } });
  }
  return parts;
}

/** 把審查員的 JSON 轉成結果；pass 以「有沒有擋下的問題」為準 */
export function parseVerdict(raw: unknown, imagesChecked: boolean): ReviewVerdict {
  const o = (raw ?? {}) as { pass?: unknown; issues?: unknown };
  if (typeof o.pass !== "boolean") throw new Error("審查員沒有輸出 pass");
  const issues: ReviewIssue[] = (Array.isArray(o.issues) ? o.issues : [])
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && typeof x.problem === "string" && !!(x.problem as string).trim())
    .map((x) => ({
      ...(Number.isInteger(Number(x.line)) && Number(x.line) > 0 ? { line: Number(x.line) } : {}),
      ...(typeof x.figure === "string" && x.figure ? { figure: x.figure } : {}),
      problem: String(x.problem).trim().slice(0, 200),
      ...(typeof x.fix === "string" && x.fix.trim() ? { fix: x.fix.trim().slice(0, 200) } : {}),
      block: x.block === true,
    }));
  // 說不通過卻沒有列出要擋的問題：當成擋下（寧可重寫）
  if (o.pass === false && !issues.some((i) => i.block)) issues.push({ problem: "審查員判定不通過（沒有說明原因）", block: true });
  return { pass: !issues.some((i) => i.block), issues, imagesChecked };
}

/** 給家教 agent 看的審查意見 */
export function verdictText(v: ReviewVerdict): string {
  const lines = v.issues.map((i) => `- ${i.block ? "【要改】" : "【建議】"}${i.line ? `第 ${i.line} 行：` : i.figure ? `${i.figure}：` : ""}${i.problem}${i.fix ? `（建議：${i.fix}）` : ""}`);
  return lines.join("\n") || "（沒有問題）";
}

export async function reviewContent(llm: LlmConfig, model: string, req: ReviewRequest): Promise<ReviewVerdict> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await chatCompletion(llm, {
      model,
      temperature: 0.1,
      messages: [
        { role: "system", content: systemPrompt(req) },
        { role: "user", content: userContent(req) },
        ...(lastError ? [{ role: "user", content: `上一次的輸出無法使用（${lastError.message}）。請只輸出符合格式的 JSON。` }] : []),
      ],
    });
    ensureActive(llm);
    try {
      // 圖送了被拒、拿掉了（這個模型不能看圖；SPEC §12.6）：照實寫只審了描述
      return parseVerdict(extractJson(res.message.content ?? "", "審查員"), req.canSeeImages && req.figures.some((f) => f.png) && !res.mediaDropped?.includes("image"));
    } catch (e) {
      lastError = e as Error;
    }
  }
  throw new Error(`內容審查失敗：${lastError?.message ?? "未知錯誤"}`);
}
