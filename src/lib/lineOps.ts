// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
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
import { hasBlockMarkers, parseBlocks } from "./markdown";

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
  const { fence, math } = openBlocks(text);
  if (fence) problems.push(`第 ${fence.line} 行開始的 \`\`\` 程式碼區塊沒有結束`);
  if (math) problems.push(`第 ${math.line} 行開始的 $$ 數學區塊沒有結束`);
  return problems;
}

/** 接在最後面的探測文字：被吞進程式碼或公式，就表示前面有沒收尾、會吞掉後面內容的區塊 */
const PROBE = "WB-PROBE-7F3Q";

/**
 * 到最後還開著、會吞掉後面內容的區塊（第幾行、開頭那一行的縮排與記號）。照閱讀模式的解析器判斷
 * （lib/markdown.ts：markdown-it，和白板顯示、匯出同一套；公式開頭的規則和即時預覽共用 lib/mathBlock.ts）：
 * - 程式碼區塊：後面接一段文字，被吞進程式碼就是沒收尾。
 * - $$ 公式：後面接一行以 $$ 結尾的文字，被吞進公式就是沒收尾（找不到結尾的 $$ 在閱讀模式只是一般文字，
 *   但後面只要有一行以 $$ 結尾就會被配成一對，例如下一頁的公式）。
 * 引文、清單裡沒收尾的程式碼區塊在容器結束時就結束，不會吞掉後面，不算；清單裡的 $$ 會一路往後找結尾（閱讀模式的
 * 公式規則不看縮排），會吞掉後面，算。
 * 2026-11-28 另一個 AI 複查 P2：原本照行掃描，不懂清單、縮排四格這些規則：清單項目同一行開頭的 ``` 認不出來，
 * 把它的結尾當成新的開頭；縮排四格的 ``` 被當成結尾（CommonMark 不算）
 */
function openBlocks(raw: string): { fence: { line: number; indent: string; open: string } | null; math: { line: number; indent: string } | null } {
  // 沒有 ```、~~~、$$ 就不會有沒收尾的區塊：不用解析
  if (!hasBlockMarkers(raw)) return { fence: null, math: null };
  // 先統一換行（\r\n、單獨的 \r 都換成 \n，和 markdown-it 一樣），行號和解析用同一份文字
  // （另一個 AI 第 3 次複查 P3：原文以單獨的 \r 結尾時，接上探測文字的 \n 合成 \r\n，算出來的探測行號多一行，漏掉沒收尾的區塊）
  const text = raw.replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const at = (i: number) => ({ line: i + 1, indent: /^[ \t]*/.exec(lines[i] ?? "")![0] });
  // 探測文字在第幾行（0 起算）：區塊的範圍（token.map）涵蓋這一行才算吞掉。不看內容有沒有探測字串：
  // 正文剛好有這串字時會誤判（另一個 AI 第 2 次複查 P3）
  const probeLine = lines.length + 1;
  const covers = (t: { map: [number, number] | null }) => !!t.map && t.map[0] <= probeLine && t.map[1] > probeLine;
  // 先看公式（公式裡的 ``` 不算程式碼；公式開頭的那一行在程式碼區塊裡時，程式碼區塊會先吞掉探測文字，這裡就不算）
  const math = parseBlocks(`${text}\n\n${PROBE} $$`).find((t) => t.type === "math_block" && covers(t));
  if (math?.map) return { fence: null, math: at(math.map[0]) };
  const fence = parseBlocks(`${text}\n\n${PROBE}`).find((t) => t.type === "fence" && covers(t));
  if (fence?.map) return { fence: { ...at(fence.map[0]), open: fence.markup }, math: null };
  return { fence: null, math: null };
}

/**
 * 沒收尾的 ``` 與 $$ 在最後補上結尾（PDF 轉成文字的每一頁，SPEC §11.5）：一頁轉寫出問題，
 * 不會讓後面的內容全部變成程式碼或公式，也不會讓整批放不上白板（2026-11-28 子 agent 複查 P2）。
 * 結尾照開頭那一行的縮排與記號（```` 包住 ``` 的照 ````）。補一個就夠：先看公式，公式沒收尾時後面全部都在公式裡
 * （裡面的 ``` 不算）；程式碼區塊沒收尾時，裡面的 $$ 也不算
 */
export function closeOpenBlocks(text: string): string {
  const { fence, math } = openBlocks(text);
  if (math) return `${text}\n${math.indent}$$`;
  if (fence) return `${text}\n${fence.indent}${fence.open}`;
  return text;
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
