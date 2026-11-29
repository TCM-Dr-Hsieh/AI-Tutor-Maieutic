// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 分段閱讀（SPEC §12.8）：讀取工具的結果超過字數上限時，截在整行，並告訴 AI 接著從哪一行讀。
 * 行號從 1 起算；搜尋工具用同樣的行號，兩個工具接得起來。
 */

export interface PageResult {
  ok: boolean;
  text: string;
}

/** 文字切成行（\r\n 與 \r 都算換行） */
export function textLines(text: string): string[] {
  return text.replace(/\r\n?/g, "\n").split("\n");
}

/**
 * 從第 startLine 行開始，在 limit 字以內取整行。
 * - 從第 1 行開始、整份放得下：原樣回傳（不加說明）。
 * - 其他情況：開頭註明「第 a–b 行，共 N 行」，後面還有就註明接著讀的 start_line。
 * - 第一行就超過上限：這一行截斷並註明，接著從下一行讀。
 */
export function pageLines(text: string, startLine: number | undefined, limit: number): PageResult {
  const lines = textLines(text);
  const total = lines.length;
  const start = startLine == null || !Number.isFinite(startLine) ? 1 : Math.floor(startLine);
  if (start < 1 || start > total) return { ok: false, text: `錯誤：start_line=${startLine} 不在 1～${total} 之間（共 ${total} 行）。` };
  // 整份放得下：原樣回傳（換行統一成 \n；學習包的檔案可能是 Windows 的換行）
  if (start === 1 && text.length <= limit) return { ok: true, text: lines.join("\n") };
  const out: string[] = [];
  let used = 0;
  let end = start - 1; // 最後放進來的行（1 起算）
  let cut = false;
  for (let i = start - 1; i < total; i++) {
    const len = lines[i].length + (out.length ? 1 : 0);
    if (used + len > limit) {
      if (!out.length) {
        out.push(`${lines[i].slice(0, limit)}…`);
        end = i + 1;
        cut = true;
      }
      break;
    }
    out.push(lines[i]);
    used += len;
    end = i + 1;
  }
  const head = `（第 ${start}–${end} 行，共 ${total} 行）`;
  const notes: string[] = [];
  if (cut) notes.push(`（第 ${end} 行太長，只顯示前 ${limit} 字）`);
  if (end < total) notes.push(`…（還有 ${total - end} 行；接著讀用 start_line=${end + 1}）`);
  return { ok: true, text: [head, ...out, ...notes].join("\n") };
}

/** 工具參數裡的 start_line（沒給、不是數字 = undefined） */
export function startLineArg(v: unknown): number | undefined {
  if (v == null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}
