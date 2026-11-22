/**
 * 行式更新（line-based edit）——沿用 TCM-Meridian 病歷登載子 agent 的規則：
 *
 * - 所有操作的 line 一律以「操作前」的原始行號（1-based）為準，系統一次整批套用；
 *   agent 不需要、也不應該自己計算前面操作造成的行號位移。
 * - insert：插在原始第 N 行「之前」；要在文末追加，line = 目前總行數 + 1。
 *   同一個 line 的多個 insert 依陣列順序出現。
 * - delete：刪除原始第 N 行。
 * - replace：把原始第 N 行換成新內容（等同先 delete 再 insert）。
 * - 同一行不可同時 delete 與 replace，也不可重複 delete 或 replace。
 * - insert / replace 的 content 可以含換行，代表一次放入多行。
 *
 * 套用後會檢查 Markdown 結構（``` 圍欄、$$ 區塊是否成對）。若原本結構正確、套用後壞掉，整批拒絕。
 */

import { diffArrays } from "diff";

export type LineOp =
  | { op: "insert"; line: number; content: string }
  | { op: "delete"; line: number }
  | { op: "replace"; line: number; content: string };

/**
 * 修改後的每一行是修改前的第幾行（從 0 起），新的行（插入、取代的）是 null。
 * 行式修改自己知道留下了哪幾行；只比對前後的文字猜不出來（一樣的兩行刪了哪一個）
 */
export type KeptLines = (number | null)[];

/** 照行號改的修改：base 是改之前的全文，kept 見 KeptLines（白板照這個換，不另外比對：board.replaceAll） */
export interface LineEditPlan {
  base: string;
  kept: KeptLines;
}

export type ApplyResult =
  | { ok: true; text: string; addedLines: number; removedLines: number; kept: KeptLines }
  | { ok: false; errors: string[] };

/** 文件的行陣列。空字串視為 0 行（空白板）。 */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  return text.replace(/\r\n?/g, "\n").split("\n");
}

export function joinLines(lines: string[]): string {
  return lines.join("\n");
}

/** 一個修改（CodeMirror 的 changes 格式；位置是修改前的文件裡的） */
export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/**
 * before → after 的最小修改：照行比對（jsdiff），只換真正不同的那幾行，沒動到的行不碰；每一段再去掉前後一樣的字
 * （游標比較不會亂跳）。回傳的修改照順序、不重疊，位置都是 before 裡的。
 * 第 38 輪審查：白板原本把「第一個不同的字到最後一個不同的字」整段換掉。AI 改了圖前後的兩行說明時，中間沒動的圖也算被換掉，
 * 白板上的播放器重建、從頭播放（復原、重做也是：復原的修改和原本的一樣大）
 */
export function lineChanges(before: string, after: string): TextChange[] {
  const a = before.split("\n");
  const hunks: Hunk[] = [];
  const parts = diffArrays(a, after.replace(/\r\n?/g, "\n").split("\n"));
  let i = 0;
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p];
    if (!part.added && !part.removed) {
      i += part.value.length;
      continue;
    }
    // 一段修改：拿掉的行（可以沒有）＋新的行（可以沒有）
    let removed = part.removed ? part.value.length : 0;
    let added = part.added ? part.value : [];
    const next = parts[p + 1];
    if (next && (part.removed ? next.added : next.removed)) {
      if (next.added) added = next.value;
      else removed = next.value.length;
      p++;
    }
    hunks.push({ i, removed, added });
    i += removed;
  }
  return toChanges(before, a, hunks);
}

/**
 * 照行式修改自己記的「留下了哪幾行」（LineEditPlan 的 kept）換：不用比對，一樣的兩行刪了哪一個照修改本身
 * （第 39 輪審查：AI 刪了一樣的兩張圖的第一張，比對猜成刪了第二張，留下的是第一張的播放器）。
 * kept 和這兩份文字對不上（行數、順序、內容）時 null（呼叫的地方改用 lineChanges）
 */
export function plannedChanges(before: string, after: string, kept: KeptLines): TextChange[] | null {
  const a = before.split("\n");
  // 空的結果可能是「一行空的」（kept 有一個）或「一行都沒有」（全刪了）
  const b = after === "" && kept.length === 0 ? [] : after.replace(/\r\n?/g, "\n").split("\n");
  if (kept.length !== b.length) return null;
  const hunks: Hunk[] = [];
  let prev = -1;
  let pending: string[] = [];
  for (let j = 0; j <= b.length; j++) {
    const k = j < b.length ? kept[j] : a.length;
    if (k === null) {
      pending.push(b[j]);
      continue;
    }
    if (!Number.isInteger(k) || k <= prev || k > a.length || (j < b.length && a[k] !== b[j])) return null;
    if (k - prev - 1 || pending.length) hunks.push({ i: prev + 1, removed: k - prev - 1, added: pending });
    prev = k;
    pending = [];
  }
  return toChanges(before, a, hunks);
}

/** 一段修改：從第 i 行起拿掉 removed 行、換成 added 那幾行 */
interface Hunk {
  i: number;
  removed: number;
  added: string[];
}

/**
 * 一段一段的修改 → CodeMirror 的 changes（每一段去掉前後一樣的字，沒有變的不算）。
 * 接在一起的合成一個（例如空的最後一行前後都有插入：兩個修改在同一個位置，順序容易弄錯）
 */
function toChanges(before: string, a: string[], hunks: Hunk[]): TextChange[] {
  const starts: number[] = [];
  let pos = 0;
  for (const line of a) {
    starts.push(pos);
    pos += line.length + 1;
  }
  const out: TextChange[] = [];
  for (const h of hunks) {
    const c = trimChange(before, hunk(before, a, starts, h.i, h.removed, h.added));
    if (c.from === c.to && c.insert === "") continue;
    const last = out[out.length - 1];
    if (last && last.to === c.from) out[out.length - 1] = { from: last.from, to: c.to, insert: last.insert + c.insert };
    else out.push(c);
  }
  return out;
}

/** 從第 i 行起拿掉 removed 行、換成 added 那幾行的修改（換行符號照原本的接好） */
function hunk(before: string, a: string[], starts: number[], i: number, removed: number, added: string[]): TextChange {
  const text = added.join("\n");
  if (removed && added.length) return { from: starts[i], to: starts[i + removed - 1] + a[i + removed - 1].length, insert: text };
  if (removed) {
    // 只拿掉：連同後面的換行（最後幾行時是前面的換行）
    if (i + removed < a.length) return { from: starts[i], to: starts[i + removed], insert: "" };
    return { from: i > 0 ? starts[i] - 1 : 0, to: before.length, insert: "" };
  }
  // 只加上：插在第 i 行前面（加在最後時接在文末）
  if (i < a.length) return { from: starts[i], to: starts[i], insert: `${text}\n` };
  return { from: before.length, to: before.length, insert: `\n${text}` };
}

/** 修改的前後和原本一樣的字去掉（只縮小、不會碰到這一段以外的地方） */
function trimChange(before: string, c: TextChange): TextChange {
  const old = before.slice(c.from, c.to);
  let start = 0;
  const max = Math.min(old.length, c.insert.length);
  while (start < max && old[start] === c.insert[start]) start++;
  let end = 0;
  while (end < max - start && old[old.length - 1 - end] === c.insert[c.insert.length - 1 - end]) end++;
  return { from: c.from + start, to: c.to - end, insert: c.insert.slice(start, c.insert.length - end) };
}

/** 給 agent 看的附行號版本：`  12| 內容` */
export function numberLines(text: string): string {
  const lines = splitLines(text);
  if (lines.length === 0) return "（白板目前是空的。要新增內容請用 insert，line = 1。）";
  const width = String(lines.length).length;
  return lines.map((l, i) => `${String(i + 1).padStart(width, " ")}| ${l}`).join("\n");
}

/**
 * 行號：整數，或只含數字的字串（"12"）。"1.5"、"2abc" 這類一律不接受，
 * 免得檢查時當成無效、套用時卻被當成第 1、2 行。
 */
export function parseLineNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) ? v : null;
  if (typeof v === "string" && /^\s*\d+\s*$/.test(v)) return Number(v.trim());
  return null;
}

function normalizeOp(raw: unknown, index: number, errors: string[]): LineOp | null {
  if (!raw || typeof raw !== "object") {
    errors.push(`第 ${index + 1} 個操作不是物件`);
    return null;
  }
  const o = raw as Record<string, unknown>;
  const op = String(o.op ?? "").toLowerCase();
  const line = parseLineNumber(o.line);
  if (line === null) {
    errors.push(`第 ${index + 1} 個操作的 line 必須是整數`);
    return null;
  }
  if (op === "delete") return { op: "delete", line: line as number };
  if (op === "insert" || op === "replace") {
    if (typeof o.content !== "string") {
      errors.push(`第 ${index + 1} 個操作（${op}）缺少字串 content`);
      return null;
    }
    return { op, line: line as number, content: o.content } as LineOp;
  }
  errors.push(`第 ${index + 1} 個操作的 op「${op}」不認得（只能是 insert / delete / replace）`);
  return null;
}

/** 檢查 Markdown 結構，回傳問題清單（空陣列代表沒問題）。 */
export function checkMarkdownStructure(text: string): string[] {
  const problems: string[] = [];
  const lines = splitLines(text);
  let fenceOpen: { line: number; marker: string } | null = null;
  let mathOpen: number | null = null;
  lines.forEach((raw, i) => {
    const line = raw.trim();
    const fence = /^(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (!fenceOpen) fenceOpen = { line: i + 1, marker: fence[1][0] };
      else if (fence[1][0] === fenceOpen.marker && /^(`{3,}|~{3,})\s*$/.test(line)) fenceOpen = null;
      return;
    }
    if (fenceOpen) return;
    if (line === "$$") {
      mathOpen = mathOpen === null ? i + 1 : null;
    }
  });
  if (fenceOpen) problems.push(`第 ${(fenceOpen as { line: number }).line} 行開始的 \`\`\` 程式碼區塊沒有結束`);
  if (mathOpen !== null) problems.push(`第 ${mathOpen} 行開始的 $$ 數學區塊沒有結束`);
  return problems;
}

export function applyLineOps(text: string, rawOps: unknown[]): ApplyResult {
  const errors: string[] = [];
  if (!Array.isArray(rawOps) || rawOps.length === 0) {
    return { ok: false, errors: ["operations 必須是非空陣列"] };
  }
  const ops = rawOps.map((o, i) => normalizeOp(o, i, errors)).filter((o): o is LineOp => o !== null);
  if (errors.length) return { ok: false, errors };

  const lines = splitLines(text);
  const n = lines.length;
  const inserts = new Map<number, string[]>();
  const deleted = new Set<number>();
  const replaced = new Map<number, string>();

  ops.forEach((op, i) => {
    const label = `第 ${i + 1} 個操作（${op.op} line=${op.line}）`;
    if (op.op === "insert") {
      if (op.line < 1 || op.line > n + 1) {
        errors.push(`${label}：insert 的 line 必須介於 1 到 ${n + 1}（目前共 ${n} 行，${n + 1} 代表文末追加）`);
        return;
      }
      const list = inserts.get(op.line) ?? [];
      list.push(op.content);
      inserts.set(op.line, list);
      return;
    }
    if (op.line < 1 || op.line > n) {
      errors.push(`${label}：line 必須介於 1 到 ${n}`);
      return;
    }
    if (deleted.has(op.line) || replaced.has(op.line)) {
      errors.push(`${label}：同一行不可重複 delete / replace，也不可同時 delete 與 replace`);
      return;
    }
    if (op.op === "delete") deleted.add(op.line);
    else replaced.set(op.line, op.content);
  });
  if (errors.length) return { ok: false, errors };

  const out: string[] = [];
  const kept: KeptLines = [];
  let added = 0;
  const pushContent = (content: string) => {
    const parts = content.replace(/\r\n?/g, "\n").split("\n");
    out.push(...parts);
    kept.push(...parts.map(() => null));
    added += parts.length;
  };
  for (let i = 1; i <= n + 1; i++) {
    for (const c of inserts.get(i) ?? []) pushContent(c);
    if (i > n) break;
    if (deleted.has(i)) continue;
    if (replaced.has(i)) {
      pushContent(replaced.get(i)!);
      continue;
    }
    out.push(lines[i - 1]);
    kept.push(i - 1);
  }
  const removed = deleted.size + replaced.size;
  const result = joinLines(out);

  const before = checkMarkdownStructure(text);
  const after = checkMarkdownStructure(result);
  if (before.length === 0 && after.length > 0) {
    return { ok: false, errors: after.map((p) => `套用後 Markdown 結構會壞掉：${p}。請一併插入結尾的 \`\`\` 或 $$。`) };
  }
  return { ok: true, text: result, addedLines: added, removedLines: removed, kept };
}
