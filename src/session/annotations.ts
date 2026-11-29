// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 紅筆批改的資料（SPEC §10）：標記存在這一刷的 annotations.json，不寫進白板。
 *
 * - 用「原文片段」（quote）定位：白板每次變動後重新找，有多處時選最接近原本行號的那一處；
 *   找不到就是「已修改」（學生多半改過了），找回來（例如復原）就恢復顯示。
 * - 每次批改是一個 run；新的批改取代上一次還有效的標記（改成 replaced，保留給總導師看）。
 * - 批改員提出的標記逐一檢查，結果分四種回報：added、duplicate、not_found、invalid。
 */
import type { EditSource } from "../lib/history";

export type MarkType = "check" | "cross" | "underline" | "strike" | "comment" | "suggest";
export type MarkSeverity = "major" | "minor";
export type MarkStatus = "active" | "changed" | "dismissed" | "replaced";
/** 誰要求批改：🖍 按鈕、學生在對話中要求（家教 agent 呼叫）、評分前自動批改 */
export type ReviewTrigger = "button" | "agent" | "assess";

export interface RedPenMark {
  id: string;
  type: MarkType;
  /** cross、strike 才有：major 重大（概念錯、會導致答案錯）、minor 小錯 */
  severity?: MarkSeverity;
  quote: string;
  /** 最近一次定位到的行號（1 起算）；重新定位時優先找最接近這一行的 */
  line: number;
  comment: string;
  /** suggest：可以補什麼（方向，不是完整內容） */
  suggestion: string | null;
  by: "agent";
  runId: string;
  createdAt: string;
  status: MarkStatus;
}

export interface ReviewRun {
  id: string;
  time: string;
  trigger: ReviewTrigger;
  model: string;
  /** 批改當時白板的指紋：評分前用來判斷白板有沒有變過 */
  boardHash: string;
  /**
   * 批改當時教材（學習目標＋講義；快速學習是課程簡介與整份放進來的資源）的指紋：教材改了，評分前也重新批改
   * （2026-11-24 快速學習第三輪複查：原本只看白板，改了課程簡介之後評分照樣算舊的紅筆）。之前存的沒有，只看白板
   */
  materialHash?: string;
  added: number;
}

export interface Annotations {
  version: 1;
  marks: RedPenMark[];
  runs: ReviewRun[];
}

export const MARK_TYPES: readonly MarkType[] = ["check", "cross", "underline", "strike", "comment", "suggest"];
export const MAX_MARKS = 8;
export const MAX_CHECKS = 3;
const MAX_QUOTE = 120;
const MAX_TEXT = 160;

export const MARK_ICON: Record<MarkType, string> = { check: "✓", cross: "✗", underline: "⚠", strike: "⌫", comment: "✎", suggest: "‸" };
export const MARK_LABEL: Record<MarkType, string> = { check: "做得好", cross: "錯誤", underline: "注意", strike: "刪除", comment: "旁註", suggest: "補充" };
export const SEVERITY_LABEL: Record<MarkSeverity, string> = { major: "重大", minor: "小錯" };

export function emptyAnnotations(): Annotations {
  return { version: 1, marks: [], runs: [] };
}

/** 讀檔後整理（舊檔、壞掉的欄位） */
export function normalizeAnnotations(raw: unknown): Annotations {
  const o = (raw ?? {}) as Partial<Annotations>;
  // 說明要是文字、建議是文字或沒有：白板點開那一筆的說明時直接顯示（2026-11-25 程式複查：是物件時整個畫面出錯）
  const marks = Array.isArray(o.marks)
    ? o.marks.filter((m) => m && typeof m.quote === "string" && MARK_TYPES.includes(m.type) && typeof m.comment === "string" && (m.suggestion == null || typeof m.suggestion === "string"))
    : [];
  return { version: 1, marks, runs: Array.isArray(o.runs) ? o.runs : [] };
}

/** 白板指紋（FNV-1a）：評分前判斷白板在上次批改後有沒有變過 */
export function boardHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${text.length}:${(h >>> 0).toString(16)}`;
}

/** 白板在最近一次批改之後是否變過（從沒批改過也算） */
/** 評分前要不要重新批改：沒批改過、白板改過，或教材改過（給了現在教材的指紋、上一次也有記的時候） */
export function needsReview(a: Annotations, text: string, material?: string): boolean {
  const last = a.runs[a.runs.length - 1];
  return !last || last.boardHash !== boardHash(text) || (!!material && !!last.materialHash && last.materialHash !== material);
}

// ---------------------------------------------------------------------------
// 定位
// ---------------------------------------------------------------------------

export interface Located {
  /** 在全文中的位置 */
  from: number;
  to: number;
  /** 行號（1 起算） */
  line: number;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function lineOf(starts: number[], pos: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/**
 * 在全文中找 quote（只找同一行之內的）：先找完全相同的；找不到時忽略空白再找一次（模型常多打或少打空格）。
 * 有多處時選最接近 nearLine 的那一處。
 */
export function locateQuote(text: string, quote: string, nearLine: number): Located | null {
  const q = quote.trim();
  if (!q || q.includes("\n")) return null;
  const starts = lineStarts(text);
  const hits: Array<{ from: number; to: number }> = [];
  for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + 1)) hits.push({ from: i, to: i + q.length });
  if (!hits.length) {
    // 忽略空白：建立「去掉空白的全文」與原文位置的對照
    const qc = q.replace(/\s+/g, "");
    if (!qc) return null;
    const map: number[] = [];
    let compact = "";
    for (let i = 0; i < text.length; i++) {
      if (/\s/.test(text[i])) continue;
      compact += text[i];
      map.push(i);
    }
    for (let k = compact.indexOf(qc); k >= 0; k = compact.indexOf(qc, k + 1)) {
      const from = map[k];
      const to = map[k + qc.length - 1] + 1;
      if (!text.slice(from, to).includes("\n")) hits.push({ from, to });
    }
  }
  if (!hits.length) return null;
  let best = hits[0];
  let bestLine = lineOf(starts, best.from);
  for (const h of hits.slice(1)) {
    const l = lineOf(starts, h.from);
    if (Math.abs(l - nearLine) < Math.abs(bestLine - nearLine)) {
      best = h;
      bestLine = l;
    }
  }
  return { from: best.from, to: best.to, line: bestLine };
}

/** 白板變動後重新定位：有效的標記找不到就改成 changed，已修改的找回來就恢復 active。沒有變化時回傳原物件。 */
export function relocate(a: Annotations, text: string): Annotations {
  let changed = false;
  const marks = a.marks.map((m) => {
    if (m.status !== "active" && m.status !== "changed") return m;
    const loc = locateQuote(text, m.quote, m.line);
    const status: MarkStatus = loc ? "active" : "changed";
    const line = loc ? loc.line : m.line;
    if (status === m.status && line === m.line) return m;
    changed = true;
    return { ...m, status, line };
  });
  return changed ? { ...a, marks } : a;
}

/** 目前顯示在白板上的標記與位置（依位置排序） */
export function locateActive(a: Annotations, text: string): Array<{ mark: RedPenMark; loc: Located }> {
  const out: Array<{ mark: RedPenMark; loc: Located }> = [];
  for (const m of a.marks) {
    if (m.status !== "active") continue;
    const loc = locateQuote(text, m.quote, m.line);
    if (loc) out.push({ mark: m, loc });
  }
  return out.sort((x, y) => x.loc.from - y.loc.from || x.loc.to - y.loc.to);
}

// ---------------------------------------------------------------------------
// 批改員的提議 → 標記
// ---------------------------------------------------------------------------

export interface MarkProposal {
  type: string;
  severity?: string;
  quote: string;
  line: number;
  comment: string;
  suggestion?: string | null;
}

export type ProposalResult = "added" | "duplicate" | "not_found" | "invalid";

export interface CheckedProposal {
  proposal: MarkProposal;
  result: ProposalResult;
  reason?: string;
  mark?: RedPenMark;
}

/** 把批改員的 JSON 轉成提議清單；格式不對丟出錯誤（讓呼叫端重試或放棄）。 */
export function parseProposals(raw: unknown): MarkProposal[] {
  const o = (raw ?? {}) as { marks?: unknown };
  if (!Array.isArray(o.marks)) throw new Error("批改員沒有輸出 marks 陣列");
  return o.marks
    .filter((m): m is Record<string, unknown> => !!m && typeof m === "object")
    .map((m) => ({
      type: String(m.type ?? "").trim().toLowerCase(),
      severity: typeof m.severity === "string" ? m.severity.trim().toLowerCase() : undefined,
      quote: typeof m.quote === "string" ? m.quote : "",
      line: Number(m.line) || 0,
      comment: typeof m.comment === "string" ? m.comment.trim() : "",
      suggestion: typeof m.suggestion === "string" && m.suggestion.trim() ? m.suggestion.trim() : null,
    }));
}

const NEEDS_COMMENT: readonly MarkType[] = ["cross", "underline", "strike", "comment"];

/**
 * 逐一檢查提議（SPEC §10.2）：定位、只批改學生的行、不重複、數量上限。
 * sources 是白板每一行的作者（與 text 的行對應）；accepted 是這一次批改已經接受的標記（重試時傳入）。
 */
export function checkProposals(
  proposals: MarkProposal[],
  text: string,
  sources: readonly (EditSource | string)[],
  opts: { runId: string; now: string; dismissed: RedPenMark[]; accepted?: RedPenMark[]; newId(): string },
): CheckedProposal[] {
  const accepted = [...(opts.accepted ?? [])];
  const out: CheckedProposal[] = [];
  for (const p of proposals) {
    const type = p.type as MarkType;
    const fail = (result: ProposalResult, reason: string) => out.push({ proposal: p, result, reason });
    if (!MARK_TYPES.includes(type)) {
      fail("invalid", `type 必須是 ${MARK_TYPES.join("、")} 之一`);
      continue;
    }
    const quote = p.quote.trim();
    if (!quote) {
      fail("invalid", "quote 是空的");
      continue;
    }
    if (quote.includes("\n")) {
      fail("invalid", "quote 必須在同一行之內，不可跨行");
      continue;
    }
    if (quote.length > MAX_QUOTE) {
      fail("invalid", `quote 太長（${quote.length} 字），請只擷取有問題的那一小段`);
      continue;
    }
    if (NEEDS_COMMENT.includes(type) && !p.comment) {
      fail("invalid", "缺少 comment");
      continue;
    }
    if (type === "suggest" && !p.suggestion && !p.comment) {
      fail("invalid", "suggest 需要 suggestion 或 comment");
      continue;
    }
    const loc = locateQuote(text, quote, p.line);
    if (!loc) {
      fail("not_found", "白板上找不到這段文字（必須逐字複製，不可改寫）");
      continue;
    }
    if (sources[loc.line - 1] === "agent") {
      fail("invalid", `第 ${loc.line} 行是 AI 寫的，不批改`);
      continue;
    }
    const sameSpot = accepted.some((m) => {
      if (m.type !== type) return false;
      const l = locateQuote(text, m.quote, m.line);
      return !!l && l.from === loc.from && l.to === loc.to;
    });
    const dismissedBefore = opts.dismissed.some((m) => m.type === type && m.quote.trim() === quote);
    if (sameSpot || dismissedBefore) {
      out.push({ proposal: p, result: "duplicate", reason: dismissedBefore ? "學生已經略過同樣的標記" : "同一處已有相同的標記" });
      continue;
    }
    if (accepted.length >= MAX_MARKS) {
      fail("invalid", `超過 ${MAX_MARKS} 個標記的上限`);
      continue;
    }
    if (type === "check" && accepted.filter((m) => m.type === "check").length >= MAX_CHECKS) {
      fail("invalid", `✓ 最多 ${MAX_CHECKS} 個`);
      continue;
    }
    const severity: MarkSeverity | undefined =
      type === "cross" || type === "strike" ? (p.severity === "major" || p.severity === "minor" ? p.severity : type === "cross" ? "major" : "minor") : undefined;
    const mark: RedPenMark = {
      id: opts.newId(),
      type,
      ...(severity ? { severity } : {}),
      quote: text.slice(loc.from, loc.to),
      line: loc.line,
      comment: p.comment.slice(0, MAX_TEXT),
      // 畫面上會自己加「可以補：」，去掉模型重複寫的開頭
      suggestion: type === "suggest" && p.suggestion ? p.suggestion.replace(/^(可以)?(補上|補充|補)\s*[：:，,]?\s*/, "").slice(0, MAX_TEXT) || null : null,
      by: "agent",
      runId: opts.runId,
      createdAt: opts.now,
      status: "active",
    };
    accepted.push(mark);
    out.push({ proposal: p, result: "added", mark });
  }
  return out;
}

/** 這一次批改完成：上一次還有效（或已修改）的標記改成 replaced，加上新的標記與這一次的紀錄。 */
export function commitReview(a: Annotations, marks: RedPenMark[], run: ReviewRun): Annotations {
  return {
    version: 1,
    marks: [...a.marks.map((m) => (m.status === "active" || m.status === "changed" ? { ...m, status: "replaced" as const } : m)), ...marks],
    runs: [...a.runs, run],
  };
}

export function setMarkStatus(a: Annotations, id: string, status: "dismissed" | "active"): Annotations {
  return { ...a, marks: a.marks.map((m) => (m.id === id ? { ...m, status } : m)) };
}

/** 白板上有沒有學生寫的內容可以批改（AI 寫的行不批改） */
export function hasReviewableLines(lines: ReadonlyArray<{ text: string; source: EditSource | string }>): boolean {
  return lines.some((l) => l.text.trim() && l.source !== "agent");
}

// ---------------------------------------------------------------------------
// 摘要
// ---------------------------------------------------------------------------

export interface MarkCounts {
  total: number;
  cross: number;
  strike: number;
  underline: number;
  comment: number;
  suggest: number;
  check: number;
  major: number;
  minor: number;
}

export function countMarks(marks: ReadonlyArray<Pick<RedPenMark, "type" | "severity">>): MarkCounts {
  const c: MarkCounts = { total: marks.length, cross: 0, strike: 0, underline: 0, comment: 0, suggest: 0, check: 0, major: 0, minor: 0 };
  for (const m of marks) {
    c[m.type]++;
    if (m.severity) c[m.severity]++;
  }
  return c;
}

/** 「批改了 6 處：✗ 2（重大 1）、刪除 1、注意 1、旁註 1、✓ 2」 */
export function summaryText(marks: ReadonlyArray<Pick<RedPenMark, "type" | "severity">>): string {
  if (!marks.length) return "紅筆沒有發現問題，也沒有特別標出的地方。";
  const c = countMarks(marks);
  const sev = (type: "cross" | "strike") => {
    const major = marks.filter((m) => m.type === type && m.severity === "major").length;
    return major ? `（重大 ${major}）` : "";
  };
  const parts = [
    c.cross && `✗ ${c.cross}${sev("cross")}`,
    c.strike && `刪除 ${c.strike}${sev("strike")}`,
    c.underline && `注意 ${c.underline}`,
    c.comment && `旁註 ${c.comment}`,
    c.suggest && `補充 ${c.suggest}`,
    c.check && `✓ ${c.check}`,
  ].filter(Boolean);
  return `批改了 ${marks.length} 處：${parts.join("、")}`;
}

/** 一個標記的一行說明：「第 12 行 ✗ 錯誤（重大）「負數乘負數等於負數」：負 × 負 = 正…」 */
export function markLine(m: RedPenMark): string {
  const sev = m.severity ? `（${SEVERITY_LABEL[m.severity]}）` : "";
  const body = [m.comment, m.suggestion ? `可以補：${m.suggestion}` : ""].filter(Boolean).join("；");
  return `第 ${m.line} 行 ${MARK_ICON[m.type]} ${MARK_LABEL[m.type]}${sev}「${m.quote}」${body ? `：${body}` : ""}`;
}

/** 給家教 agent、評分員看的紅筆狀態（只列目前有效的） */
export function marksForPrompt(a: Annotations, text: string): string {
  const shown = locateActive(a, text);
  return shown.map(({ mark, loc }) => `- ${markLine({ ...mark, line: loc.line })}`).join("\n");
}
