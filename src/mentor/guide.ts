// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 使用教學（docs/user-guide.md）：依「## 」分章，system prompt 只放目錄，總導師用 read_guide 讀需要的章節。 */

export interface GuideSection {
  title: string;
  body: string;
}

export function parseGuide(text: string): GuideSection[] {
  const out: GuideSection[] = [];
  let cur: GuideSection | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m) {
      cur = { title: m[1], body: "" };
      out.push(cur);
    } else if (cur) cur.body += `${line}\n`;
  }
  return out.map((s) => ({ ...s, body: s.body.trim() }));
}

export function guideToc(sections: GuideSection[]): string {
  return sections.map((s, i) => `${i + 1}. ${s.title}`).join("\n");
}

/** 依章號（1 起算）或章名（部分相符）找章節 */
export function guideSection(sections: GuideSection[], query: string): string {
  const q = query.trim();
  const n = /^\d+$/.test(q) ? Number(q) : NaN;
  const hits = Number.isFinite(n) ? sections.filter((_, i) => i + 1 === n) : sections.filter((s) => s.title.includes(q) || (q.length >= 2 && q.includes(s.title)));
  if (!q || !hits.length) return `${q ? `找不到「${q}」這一章。` : ""}使用教學的目錄（用章號或章名讀取）：\n${guideToc(sections)}`;
  return hits.map((s) => `## ${s.title}\n${s.body}`).join("\n\n");
}
