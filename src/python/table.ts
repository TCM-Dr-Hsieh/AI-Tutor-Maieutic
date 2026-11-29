// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * Python 結果的表格 → Markdown 表格（SPEC §12.9）：由 App 依表頭與儲存格的文字產生，不用 Python 給的 Markdown。
 * 儲存格的內容一律當成純文字：會被白板當成語法的符號都加上反斜線，所以不會變成圖片（自動載入外部網址）、
 * 影片、HTML、公式、強調、行內程式碼，也不會切開表格。網址照一般文字的規則變成可以點的連結（不會自動連線）。
 */

/** 一張表最多幾列（和 wb.table 的上限一樣；沙盒送回來更多的整張不收） */
export const MAX_TABLE_ROWS = 200;

/** 白板的 Markdown（markdown-it、公式外掛）在行內會當成語法的符號 */
const SPECIAL = /[\\`*_~[\]!<>&$|]/g;

/**
 * 一格的文字 → 表格裡的純文字（換行變空格）。
 * 「://」的冒號也跳脫：markdown-it 遇到 http:// 會直接從原文讀出整個網址當連結，網址裡的反斜線會留在畫面上
 * （my_page 變成 my\_page）；跳脫後每個字照原樣顯示，看起來像網域的部分照一般文字的規則變成連結
 */
export function escapeCell(text: string): string {
  return text
    .replace(/\r\n?|\n/g, " ")
    .replace(SPECIAL, (c) => `\\${c}`)
    .replace(/:(?=\/\/)/g, "\\:");
}

/** 表頭與各列 → Markdown 表格（每一列補齊或截到表頭的欄數；沒有欄時是一個空欄） */
export function markdownTable(header: string[], cells: string[][]): string {
  const head = header.length ? header : [""];
  const row = (vals: string[]) => `| ${head.map((_, i) => escapeCell(vals[i] ?? "")).join(" | ")} |`;
  return [row(head), `|${head.map(() => " --- ").join("|")}|`, ...cells.map(row)].join("\n");
}
