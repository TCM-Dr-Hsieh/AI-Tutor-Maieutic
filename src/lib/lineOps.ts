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

export type LineOp =
  | { op: "insert"; line: number; content: string }
  | { op: "delete"; line: number }
  | { op: "replace"; line: number; content: string };

export type ApplyResult =
  | { ok: true; text: string; addedLines: number; removedLines: number }
  | { ok: false; errors: string[] };

/** 文件的行陣列。空字串視為 0 行（空白板）。 */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  return text.replace(/\r\n?/g, "\n").split("\n");
}

export function joinLines(lines: string[]): string {
  return lines.join("\n");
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
  let added = 0;
  const pushContent = (content: string) => {
    const parts = content.replace(/\r\n?/g, "\n").split("\n");
    out.push(...parts);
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
  }
  const removed = deleted.size + replaced.size;
  const result = joinLines(out);

  const before = checkMarkdownStructure(text);
  const after = checkMarkdownStructure(result);
  if (before.length === 0 && after.length > 0) {
    return { ok: false, errors: after.map((p) => `套用後 Markdown 結構會壞掉：${p}。請一併插入結尾的 \`\`\` 或 $$。`) };
  }
  return { ok: true, text: result, addedLines: added, removedLines: removed };
}
