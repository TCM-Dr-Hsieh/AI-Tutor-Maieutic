// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 網頁的位元組 → 文字（SPEC §9.3）：照 BOM、網頁自己寫的 <meta charset>（Big5、GBK、Shift_JIS…）解碼。
 * 拖進來的網頁、連結開的附件網頁、make_interactive 用 source 讀的網頁都用這個（子 agent 複查 P3：原本一律當成 UTF-8，
 * 舊編碼的網頁變成亂碼；組網頁時又在最前面加了 utf-8，網頁自己寫的沒有作用）
 */
export function decodeHtml(bytes: Uint8Array): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8").decode(bytes.subarray(3));
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  const head = new TextDecoder("windows-1252").decode(bytes.subarray(0, 4096));
  const cs = /<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9_.:-]+)/i.exec(head)?.[1].toLowerCase();
  if (cs && cs !== "utf-8" && cs !== "utf8") {
    try {
      return new TextDecoder(cs).decode(bytes);
    } catch {
      /* 不認得的編碼：照 UTF-8 */
    }
  }
  return new TextDecoder("utf-8").decode(bytes);
}
