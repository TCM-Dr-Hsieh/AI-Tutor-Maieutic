// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 評分紀錄的格式整理（SPEC §13.5）：評分紀錄（analytics/*.jsonl）與對話裡的評分卡（chat.json 的 assessment）共用。
 * 獨立成一個模組：attempts.ts 讀對話時要用，analytics.ts 又用到 attempts.ts（避免互相匯入）
 */
import type { AssessmentItem, AssessmentRecord } from "./analytics";

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * 一筆評分紀錄（analytics 的一行、對話裡評分卡的 assessment）：格式對不上（null、陣列、少了時間或分數…）的回傳 null、略過；其他欄位補上預設值
 * （2026-11-25 程式複查：原本只檢查 JSON 能不能解析，一行 null 讓排序出錯，整個專案的匯出跟著失敗，畫面顯示分數時也出錯）。
 * onLoss：拿掉了有值的內容時呼叫（格式不對的欄位、細項、清單裡的項目）；沒有的欄位補上預設值不算。對話裡的評分卡用它決定要不要先備份
 * （2026-11-25 程式複查：評語存成 note: { text } 時被拿掉，沒有提示也沒有備份，下一次存檔就不見了）
 */
export function normalizeRecord(raw: unknown, onLoss: () => void = () => undefined): AssessmentRecord | null {
  if (!isObj(raw)) return null;
  const r = raw;
  if (typeof r.time !== "string" || !num(r.score) || typeof r.attemptId !== "string" || typeof r.nodePath !== "string") return null;
  if (r.sessionKind !== "notes" && r.sessionKind !== "problem") return null;
  if (!Array.isArray(r.breakdown)) return null;
  /** 文字欄位：有值卻不是文字時拿掉（算丟掉） */
  const str = (v: unknown, fallback = ""): string => {
    if (typeof v === "string") return v;
    if (v !== undefined && v !== null) onLoss();
    return fallback;
  };
  /** 文字清單：不是陣列、有不是文字的項目時拿掉那些（算丟掉） */
  const strs = (v: unknown): string[] => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) {
      onLoss();
      return [];
    }
    const out = v.filter((x): x is string => typeof x === "string");
    if (out.length !== v.length) onLoss();
    return out;
  };
  const breakdown: AssessmentItem[] = [];
  for (const b of r.breakdown) {
    if (!isObj(b) || !num(b.score) || !num(b.max)) {
      onLoss();
      continue;
    }
    // 說明、證據的行號格式不對時拿掉（2026-11-25 程式複查：note: 5、lines: "1" 讓完整版匯出寫 analysis.md 時出錯）
    let lines: number[] = [];
    if (b.lines !== undefined && b.lines !== null) {
      if (!Array.isArray(b.lines)) onLoss();
      else {
        lines = b.lines.filter((n): n is number => Number.isInteger(n) && (n as number) > 0);
        if (lines.length !== b.lines.length) onLoss();
      }
    }
    if (b.by !== undefined && b.by !== "llm" && b.by !== "program") onLoss();
    const key = str(b.key);
    let note: string | undefined;
    if (typeof b.note === "string") note = b.note;
    else if (b.note !== undefined && b.note !== null) onLoss();
    breakdown.push({
      key,
      label: str(b.label, key),
      score: b.score,
      max: b.max,
      by: b.by === "program" ? "program" : "llm",
      ...(note !== undefined ? { note } : {}),
      ...(lines.length ? { lines } : {}),
    });
  }
  if (r.stats !== undefined && r.stats !== null && !isObj(r.stats)) onLoss();
  if (r.checkpointSeq !== undefined && r.checkpointSeq !== null && !num(r.checkpointSeq)) onLoss();
  if (r.problemId !== undefined && r.problemId !== null && typeof r.problemId !== "string") onLoss();
  return {
    ...(r as unknown as AssessmentRecord),
    id: str(r.id),
    deviceId: str(r.deviceId),
    projectId: str(r.projectId),
    packVersion: str(r.packVersion),
    attemptName: str(r.attemptName),
    rubric: str(r.rubric),
    model: str(r.model),
    ...(typeof r.problemId === "string" ? {} : { problemId: undefined }),
    breakdown,
    strengths: strs(r.strengths),
    weaknesses: strs(r.weaknesses),
    suggestions: strs(r.suggestions),
    stats: isObj(r.stats) ? r.stats : {},
    checkpointSeq: num(r.checkpointSeq) ? r.checkpointSeq : 0,
  };
}
