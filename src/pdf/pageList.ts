// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 插入 PDF 的方式與頁碼（SPEC §11.5）：人用的「📄 插入 PDF」和家教的 insert_pdf_pages 共用。
 * 這個檔不碰 pdf.js、畫布（家教的工具清單也會載入）。
 */

/** 放進白板的方式：頁面圖片、頁面＋轉成文字、只轉成文字、只放原檔連結 */
export type PdfMode = "page" | "page-text" | "text" | "link";

export const PDF_MODES: readonly PdfMode[] = ["page", "page-text", "text", "link"];

export const PDF_MODE_TITLE: Record<PdfMode, string> = {
  page: "頁面圖片",
  "page-text": "頁面＋轉成文字",
  text: "只轉成文字",
  link: "只放原檔連結",
};

/** 人一次選超過這麼多頁時提醒（白板很長、檔案變大）；家教的 insert_pdf_pages 一次最多放這麼多頁 */
export const MANY_PAGES = 20;

/**
 * 頁碼：「3-8, 12」「12，3–5」「３~５」、數字、陣列、「all」「全部」。重複的拿掉、由小到大排；寫錯、超過頁數時回傳說明
 */
export function parsePages(spec: unknown, total: number): { pages: number[] } | { error: string } {
  const parts: string[] = Array.isArray(spec) ? spec.map((x) => String(x)) : spec == null ? [] : [String(spec)];
  const raw = parts
    .join(",")
    .normalize("NFKC")
    .trim()
    .replace(/\s*([-–—~至到])\s*/g, "$1");
  if (!raw) return { error: "pages 不可為空：例如 \"3-8, 12\"；整份寫 \"all\"。" };
  if (/^(all|全部|整份)$/i.test(raw)) return { pages: Array.from({ length: total }, (_, i) => i + 1) };
  const set = new Set<number>();
  for (const piece of raw.split(/[,，、;；\s]+/).filter(Boolean)) {
    const m = /^(\d+)(?:[-–—~至到](\d+))?$/.exec(piece);
    if (!m) return { error: `看不懂頁碼「${piece}」：寫成 "3-8, 12" 這樣（1 起算）。` };
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (a < 1 || b < a) return { error: `頁碼「${piece}」不對：從 1 起算，範圍要由小到大。` };
    if (b > total) return { error: `這份 PDF 只有 ${total} 頁（「${piece}」超過了）。` };
    for (let n = a; n <= b; n++) set.add(n);
  }
  // 只有分隔符（，、;）：沒有頁碼（原本解析成 0 頁、工具回報成功插入 0 頁；另一個 AI 複查 P3）
  if (!set.size) return { error: "pages 沒有頁碼：例如 \"3-8, 12\"；整份寫 \"all\"。" };
  return { pages: [...set].sort((x, y) => x - y) };
}

/** 頁碼寫成範圍：[3, 4, 5, 8] → 「3–5、8」 */
export function formatPages(pages: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < pages.length; ) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    out.push(j > i ? `${pages[i]}–${pages[j]}` : String(pages[i]));
    i = j + 1;
  }
  return out.join("、");
}
