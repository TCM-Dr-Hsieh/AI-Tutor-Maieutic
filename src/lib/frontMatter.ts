// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 簡單的 front matter 解析（--- key: value ---），題目檔用。 */
export interface Parsed {
  meta: Record<string, string>;
  body: string;
}

export function parseFrontMatter(text: string): Parsed {
  const src = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  if (!src.startsWith("---\n")) return { meta: {}, body: src };
  const end = src.indexOf("\n---", 4);
  if (end < 0) return { meta: {}, body: src };
  const head = src.slice(4, end);
  const meta: Record<string, string> = {};
  for (const line of head.split("\n")) {
    const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (m) meta[m[1]] = m[2].replace(/^["']|["']$/g, "").trim();
  }
  const after = src.indexOf("\n", end + 4);
  return { meta, body: after < 0 ? "" : src.slice(after + 1).replace(/^\n+/, "") };
}
