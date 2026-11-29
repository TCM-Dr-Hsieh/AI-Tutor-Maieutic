// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 虛擬檔案系統的 lecture.md、question.md（SPEC §12.8）：家教與總導師讀到、搜到的都是這一份文字，
 * 所以搜尋結果的行號可以直接交給 read 的 start_line。
 */
import { parseNavKey } from "../app/nav";
import { codeFenceMask, splitFrontMatter } from "../pack/markdown";
import type { LectureRef } from "../pack/types";
import { packPath } from "../projects/projects";
import { readText, type FileStore } from "../storage/fs";
import { textLines } from "../agent/paging";

/** 講義（不含學習目標）超過這個字數時，家教的上下文改成目錄＋分段讀 */
export const LONG_LECTURE_CHARS = 30000;
/** 目錄的一段最多多長（沒有標題的長文字在段落之間切開） */
const OUTLINE_BLOCK_CHARS = 3000;
const OUTLINE_MAX_ENTRIES = 200;

/** lecture.md 的內容：標題、學習目標、講義 */
export function lectureDocText(lec: { title: string; nodePath: string }, objectives: string[], body: string): string {
  return [
    `${lec.title.replace(/\s+/g, " ").trim()}（lecture:${lec.nodePath}）`,
    "",
    "【學習目標】",
    ...(objectives.length ? objectives.map((o, i) => `${i + 1}. ${o.replace(/\s+/g, " ").trim()}`) : ["（沒有列出）"]),
    "",
    "【講義】",
    body.trim() || "（沒有講義內容）",
  ].join("\n");
}

export function objectivesOf(front: Record<string, unknown> | null | undefined): string[] {
  const o = front?.objectives;
  return Array.isArray(o) ? o.filter((x): x is string => typeof x === "string") : [];
}

export async function loadLectureDoc(store: FileStore, projectId: string, lec: LectureRef): Promise<string> {
  const doc = splitFrontMatter(await readText(store, packPath(projectId, `${lec.dir}/lecture.md`)));
  return lectureDocText(lec, objectivesOf(doc.front), doc.body);
}

/** 節點代碼 → 講義：lecture:ch01/s01、notes:ch01/s01、ch01/s01、overview 都可以 */
export function findLecture(lectures: LectureRef[], code: string): LectureRef | undefined {
  const c = code.trim();
  const target = parseNavKey(c) ?? parseNavKey(`lecture:${c}`);
  const node = target && "node" in target ? target.node : c;
  return lectures.find((l) => l.nodePath === node);
}

/**
 * 很長的講義的目錄：每個標題（或沒有標題的長文字每 3000 字左右）一段，
 * 附上 read 用的 start_line、字數與開頭。
 */
export function lectureOutline(docText: string): string {
  const lines = textLines(docText);
  const bodyStart = lines.indexOf("【講義】") + 1;
  if (bodyStart <= 0) return "";
  const { mask } = codeFenceMask(lines);
  type Block = { start: number; title: string; chars: number; head: string };
  const blocks: Block[] = [];
  let cur: Block | null = null;
  for (let i = bodyStart; i < lines.length; i++) {
    const line = lines[i];
    const h = !mask[i] && /^#{1,6}\s+(.+)$/.exec(line);
    const split = cur && !h && line.trim() === "" && cur.chars > OUTLINE_BLOCK_CHARS;
    if (h || !cur || split) {
      if (split) {
        cur = null;
        continue;
      }
      if (!h && !line.trim()) continue;
      cur = { start: i + 1, title: h ? h[1].trim() : "", chars: 0, head: "" };
      blocks.push(cur);
      if (h) continue;
    }
    cur.chars += line.length;
    if (!cur.head && line.trim()) cur.head = line.trim();
  }
  const rows = blocks.slice(0, OUTLINE_MAX_ENTRIES).map((b) => {
    const title = b.title || `${[...b.head].slice(0, 30).join("")}…`;
    const head = b.title && b.head ? `：${[...b.head].slice(0, 50).join("")}${[...b.head].length > 50 ? "…" : ""}` : "";
    return `- start_line=${b.start}｜${title}（${b.chars} 字）${head}`;
  });
  if (blocks.length > OUTLINE_MAX_ENTRIES) rows.push(`…（還有 ${blocks.length - OUTLINE_MAX_ENTRIES} 段，用 read 接著讀或用 search 找）`);
  return rows.join("\n");
}

// ---------------------------------------------------------------------------
// 經典題目的題目（家教的 read_problem 與搜尋；參考答案與詳解一律不給，SPEC §12.8）
// ---------------------------------------------------------------------------

export function problemDocText(lec: { title: string; nodePath: string }, pid: string, title: string, question: string): string {
  return [`${title.replace(/\s+/g, " ").trim() || pid}（problem:${lec.nodePath}/${pid}，屬於 ${lec.title.replace(/\s+/g, " ").trim()}）`, "", "【題目】", question.trim() || "（沒有題目內容）"].join("\n");
}

/** 只讀 question.md（answer.md 不讀） */
export async function loadProblemDoc(store: FileStore, projectId: string, lec: LectureRef, pid: string): Promise<string> {
  const q = splitFrontMatter(await readText(store, packPath(projectId, `${lec.dir}/problems/${pid}/question.md`)));
  const title = typeof q.front?.title === "string" ? q.front.title : pid;
  return problemDocText(lec, pid, title, q.body);
}
