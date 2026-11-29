// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 動畫的旁白與對話：繪圖 DSL 的格式（SPEC §11.6，2026-11-25 定案）。
 *
 * - `narration`：最多 10 句，依時間排序。每句 `{at, text, speaker?}`；`text` 最多 80 字，可以標關鍵詞 `{最高點@2.5}`
 *   （這個詞要在動畫第 2.5 秒說出；字幕只顯示「最高點」）。一句可以有幾個關鍵詞，時間遞增、不早於 `at`、不超過一輪的秒數。
 * - `speaker`：角色名稱，最多 3 個角色；沒寫的是旁白。
 * - `cast`：角色用哪個聲音（只能用設定裡挑的聲音）；沒寫或不在名單裡的照出場順序用名單的第 1、2、3 個。
 * 只在有 `animation` 時有效；格式不對時回錯誤，請 AI 改（不畫、不算次數）。
 */
import type { CastVoice } from "../lib/settings";

export const NARRATION_LIMITS = { maxLines: 10, maxChars: 80, maxSpeakers: 3 } as const;

/** AI 寫的一句（DSL） */
export interface NarrationLineSpec {
  at: number;
  text: string;
  speaker?: string;
}

/** 關鍵詞：這個詞要在動畫的 time 秒說出 */
export interface Anchor {
  word: string;
  time: number;
  /** 在 display（唸的文字）裡的位置（UTF-16） */
  index: number;
}

/** 整理過的一句 */
export interface NarrationLine {
  at: number;
  /** 要唸、字幕顯示的文字（關鍵詞去掉大括號） */
  display: string;
  anchors: Anchor[];
  /** 角色（空字串＝旁白） */
  speaker: string;
}

const ANCHOR_RE = /\{([^{}@]+)@\s*(-?\d+(?:\.\d+)?)\s*\}/g;

/** 一句的文字 → 唸的文字與關鍵詞 */
export function parseAnchors(text: string): { display: string; anchors: Anchor[] } {
  const anchors: Anchor[] = [];
  let display = "";
  let last = 0;
  for (const m of text.matchAll(ANCHOR_RE)) {
    display += text.slice(last, m.index);
    const word = m[1].trim();
    anchors.push({ word, time: Number(m[2]), index: display.length });
    display += word;
    last = m.index! + m[0].length;
  }
  display += text.slice(last);
  return { display, anchors };
}

/**
 * 有沒有寫旁白：narration 有值就算（不是陣列也算，交給 parseNarration 回錯誤；第一次複查 P3：原本單一物件被靜默略過）；
 * 空陣列、沒寫不算
 */
export function hasNarration(spec: unknown): boolean {
  const n = (spec as { narration?: unknown } | null)?.narration;
  return n != null && !(Array.isArray(n) && n.length === 0);
}

/**
 * 旁白寫在 animation 裡面（實測 AI 會寫成 animation: {duration, narration: [...]}，2026-11-26）：
 * narration、cast 搬到 spec 的最上層（和 animation 並列）。最上層已經有的照用最上層的（animation 裡的不動）；沒有要搬的原樣回傳。
 * 最上層是空的（null、空陣列、空物件）算沒有：hasNarration 也把空陣列當成沒有旁白（subagent P3）
 */
export function liftNarration<T extends object>(spec: T): T {
  const a = (spec as { animation?: unknown }).animation;
  if (!a || typeof a !== "object" || Array.isArray(a)) return spec;
  const top = spec as Record<string, unknown>;
  const inner = { ...(a as Record<string, unknown>) };
  const lifted: Record<string, unknown> = {};
  for (const k of ["narration", "cast"]) {
    if (inner[k] == null || !isEmpty(top[k])) continue;
    lifted[k] = inner[k];
    delete inner[k];
  }
  return Object.keys(lifted).length ? ({ ...spec, ...lifted, animation: inner } as T) : spec;
}

/** 沒寫、空陣列、空物件 */
const isEmpty = (v: unknown) => v == null || (Array.isArray(v) ? v.length === 0 : typeof v === "object" && Object.keys(v).length === 0);

/**
 * 檢查並整理旁白（duration：一輪的秒數）。格式不對時 errors 不是空的（整段不用）。
 * 句子照 at 排序（同時間的照原本的順序）
 */
export function parseNarration(spec: { narration?: unknown; cast?: unknown; animation?: unknown }, duration: number): { lines: NarrationLine[]; cast: Record<string, string>; errors: string[] } {
  const errors: string[] = [];
  const raw = spec.narration;
  if (raw == null) return { lines: [], cast: {}, errors };
  if (!spec.animation) errors.push("narration 只能用在動畫（要有 animation）");
  if (!Array.isArray(raw)) return { lines: [], cast: {}, errors: [...errors, "narration 要是陣列：[{at, text, speaker?}]"] };
  if (raw.length > NARRATION_LIMITS.maxLines) errors.push(`narration 最多 ${NARRATION_LIMITS.maxLines} 句（現在 ${raw.length} 句）`);
  const lines: Array<NarrationLine & { order: number }> = [];
  raw.forEach((item, i) => {
    const r = (item ?? {}) as Record<string, unknown>;
    const where = `narration[${i}]`;
    const at = Number(r.at);
    if (typeof r.at !== "number" || !Number.isFinite(at)) return errors.push(`${where}.at 要是秒數`);
    if (at < 0 || at > duration) errors.push(`${where}.at（${at} 秒）要在一輪（0～${duration} 秒）之內`);
    if (typeof r.text !== "string" || !r.text.trim()) return errors.push(`${where}.text 要是要唸的文字`);
    if ((r.text.match(/\{/g) ?? []).length !== (r.text.match(ANCHOR_RE) ?? []).length) errors.push(`${where}.text 的大括號只能用來標關鍵詞：{詞@秒數}`);
    const { display, anchors } = parseAnchors(r.text);
    const chars = [...display.trim()].length;
    if (!chars) errors.push(`${where}.text 沒有要唸的字`);
    if (chars > NARRATION_LIMITS.maxChars) errors.push(`${where}.text 最多 ${NARRATION_LIMITS.maxChars} 字（現在 ${chars} 字），請分成兩句`);
    let prev = at;
    for (const a of anchors) {
      if (!a.word) errors.push(`${where} 的關鍵詞是空的`);
      if (a.time < prev) errors.push(`${where} 的關鍵詞「${a.word}」（${a.time} 秒）要${a.time < at ? `不早於這句的 at（${at} 秒）` : "比前一個關鍵詞晚"}`);
      if (a.time > duration) errors.push(`${where} 的關鍵詞「${a.word}」（${a.time} 秒）超過一輪（${duration} 秒）`);
      prev = Math.max(prev, a.time);
    }
    if (r.speaker != null && typeof r.speaker !== "string") errors.push(`${where}.speaker 要是角色名稱`);
    const speaker = typeof r.speaker === "string" ? r.speaker.trim().slice(0, 20) : "";
    lines.push({ at, display: display.trim() === display ? display : display.trim(), anchors: shiftAnchors(display, anchors), speaker, order: i });
  });
  const speakers = new Set(lines.map((l) => l.speaker));
  if (speakers.size > NARRATION_LIMITS.maxSpeakers) errors.push(`最多 ${NARRATION_LIMITS.maxSpeakers} 個角色（旁白也算一個；現在 ${speakers.size} 個）`);
  const cast: Record<string, string> = {};
  if (spec.cast != null) {
    if (typeof spec.cast !== "object" || Array.isArray(spec.cast)) errors.push('cast 要是 {"角色": "聲音"} 的物件');
    else for (const [k, v] of Object.entries(spec.cast as Record<string, unknown>)) if (typeof v === "string" && v.trim()) cast[k.trim()] = v.trim();
  }
  lines.sort((a, b) => a.at - b.at || a.order - b.order);
  return { lines: lines.map(({ order: _order, ...l }) => l), cast, errors };
}

/** 去掉頭尾空白後，關鍵詞的位置跟著往前移 */
function shiftAnchors(display: string, anchors: Anchor[]): Anchor[] {
  const lead = display.length - display.trimStart().length;
  return lead ? anchors.map((a) => ({ ...a, index: a.index - lead })) : anchors;
}

/**
 * 每個角色用哪個聲音：cast 指定、而且在可用的名單裡的照用；其他角色照出場順序用名單裡還沒被用的（用完了就照順序重複用）。
 * slot 是角色的出場順序（0、1、2）：兩個角色用到同一個聲音時（系統語音只有一個中文聲音），播放時用不同的音高區分
 */
export function assignVoices(lines: NarrationLine[], cast: Record<string, string>, available: CastVoice[]): Map<string, { voice: string; slot: number }> {
  const names = available.map((v) => v.voice);
  const order: string[] = [];
  for (const l of lines) if (!order.includes(l.speaker)) order.push(l.speaker);
  const chosen = new Map<string, number>();
  // 先給 cast 指定、而且在名單裡的（旁白也可以寫成「旁白」）
  for (const sp of order) {
    const want = cast[sp] ?? (sp === "" ? cast["旁白"] : undefined);
    const k = want ? names.indexOf(want) : -1;
    if (k >= 0) chosen.set(sp, k);
  }
  const used = new Set(chosen.values());
  for (const [n, sp] of order.entries()) {
    if (chosen.has(sp)) continue;
    const free = names.findIndex((_, k) => !used.has(k));
    const k = free >= 0 ? free : names.length ? n % names.length : -1;
    chosen.set(sp, k);
    if (k >= 0) used.add(k);
  }
  return new Map(order.map((sp, n) => [sp, { voice: names[chosen.get(sp)!] ?? "", slot: n }]));
}
