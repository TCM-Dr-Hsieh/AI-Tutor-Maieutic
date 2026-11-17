/**
 * 學習包 Markdown 的解析工具（front matter、程式碼區塊、圖片引用、字數、旁白投影片）。
 * 與 skills/ai-tutor-skill/scripts/_common.py 的同名函式行為一致。
 */
import { parse as parseYaml } from "yaml";

export interface FrontMatterResult {
  front: Record<string, unknown> | null;
  body: string;
  error: string | null;
}

const FRONT_RE = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

export function splitFrontMatter(text: string): FrontMatterResult {
  const m = FRONT_RE.exec(text);
  if (!m) return { front: null, body: text.replace(/^﻿/, ""), error: null };
  const body = text.slice(m[0].length);
  let data: unknown;
  try {
    data = parseYaml(m[1]);
  } catch (e) {
    return { front: null, body, error: `front matter 不是合法的 YAML：${(e as Error).message.split("\n")[0]}` };
  }
  if (data === null || data === undefined) data = {};
  if (typeof data !== "object" || Array.isArray(data)) return { front: null, body, error: "front matter 必須是 key: value 形式" };
  return { front: data as Record<string, unknown>, body, error: null };
}

const FENCE_RE = /^(\s*)(`{3,}|~{3,})(.*)$/;

/** 每一行是否在程式碼區塊內，以及是否有沒關閉的區塊。 */
export function codeFenceMask(lines: string[]): { mask: boolean[]; unclosed: boolean } {
  const mask: boolean[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const m = FENCE_RE.exec(line);
    if (fence === null) {
      if (m) {
        fence = m[2];
        mask.push(true);
      } else mask.push(false);
    } else {
      mask.push(true);
      if (m && m[2][0] === fence[0] && m[2].length >= fence.length && !m[3].trim()) fence = null;
    }
  }
  return { mask, unclosed: fence !== null };
}

/** 程式碼區塊：語言、內容第一行的行號（1 起算）、內容。沒有關閉的區塊不列。 */
export function fencedBlocks(lines: string[]): Array<{ lang: string; firstLine: number; content: string[] }> {
  const out: Array<{ lang: string; firstLine: number; content: string[] }> = [];
  let open: { fence: string; lang: string; firstLine: number; content: string[] } | null = null;
  lines.forEach((line, i) => {
    const m = FENCE_RE.exec(line);
    if (!open) {
      if (m) open = { fence: m[2], lang: m[3].trim().split(/\s+/)[0].toLowerCase(), firstLine: i + 2, content: [] };
      return;
    }
    if (m && m[2][0] === open.fence[0] && m[2].length >= open.fence.length && !m[3].trim()) {
      out.push({ lang: open.lang, firstLine: open.firstLine, content: open.content });
      open = null;
    } else open.content.push(line);
  });
  return out;
}

const INLINE_CODE_RE = /`+[^`]*`+/g;

export function splitLines(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** 程式碼區塊與行內程式碼以外的 `$$` 個數（應為偶數）。 */
export function countDisplayMath(text: string): number {
  const lines = splitLines(text);
  const { mask } = codeFenceMask(lines);
  let n = 0;
  lines.forEach((line, i) => {
    if (mask[i]) return;
    n += line.replace(INLINE_CODE_RE, "").split("$$").length - 1;
  });
  return n;
}

const IMAGE_RE = /!\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;

/** Markdown 圖片引用（略過程式碼區塊）：[alt, 路徑]。 */
export function findImages(text: string): Array<[string, string]> {
  const lines = splitLines(text);
  const { mask } = codeFenceMask(lines);
  const out: Array<[string, string]> = [];
  lines.forEach((line, i) => {
    if (mask[i]) return;
    for (const m of line.replace(INLINE_CODE_RE, "").matchAll(IMAGE_RE)) {
      let target = m[2];
      if (target.startsWith("<") && target.endsWith(">")) target = target.slice(1, -1);
      out.push([m[1], target]);
    }
  });
  return out;
}

export function isExternal(target: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target) || target.startsWith("//");
}

/** 把 baseDir（相對於學習包根目錄）下的相對路徑解析成學習包內的路徑；跑出學習包時回傳 null。 */
export function resolveInside(baseDir: string, target: string): string | null {
  let t = target.split("#")[0].split("?")[0];
  try {
    t = decodeURIComponent(t);
  } catch {
    /* 保留原字串 */
  }
  const parts = (baseDir ? baseDir.split("/") : []).concat(t.replace(/\\/g, "/").split("/"));
  const out: string[] = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") {
      if (!out.length) return null;
      out.pop();
    } else out.push(p);
  }
  return out.join("/");
}

const CJK_RE = /[㐀-鿿豈-﫿぀-ヿ가-힯]/g;

/** 估算字數：中日韓語言算字元，其他語言算單字。 */
export function textLength(markdown: string, language: string): number {
  let text = markdown.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/[#>*_`|~-]+/g, " ");
  const lang = language.toLowerCase();
  if (/^(zh|ja|ko)/.test(lang)) {
    const cjk = (text.match(CJK_RE) ?? []).length;
    const latin = (text.replace(CJK_RE, " ").match(/[A-Za-z0-9]+/g) ?? []).length;
    return cjk + latin;
  }
  return (text.match(/[\p{L}\p{N}_'-]+/gu) ?? []).length;
}

// ---------------------------------------------------------------------------
// 旁白投影片（Marp 相容）
// ---------------------------------------------------------------------------

export interface Slide {
  index: number;
  markdown: string;
  narration: string;
}

const COMMENT_RE = /<!--([\s\S]*?)-->/g;
const DIRECTIVE_RE = /^\s*_?[A-Za-z][\w-]*\s*:\s*[^\n]*$/;

export function parseSlides(text: string): { front: Record<string, unknown>; slides: Slide[] } {
  const { front, body } = splitFrontMatter(text);
  const lines = splitLines(body);
  const { mask } = codeFenceMask(lines);
  const pages: string[][] = [[]];
  lines.forEach((line, i) => {
    if (!mask[i] && /^---\s*$/.test(line)) pages.push([]);
    else pages[pages.length - 1].push(line);
  });
  const slides: Slide[] = [];
  for (const chunk of pages) {
    const raw = chunk.join("\n");
    if (!raw.trim()) continue;
    const notes: string[] = [];
    for (const m of raw.matchAll(COMMENT_RE)) {
      const inner = m[1].trim();
      const ls = inner.split("\n").filter((l) => l.trim());
      if (inner && !ls.every((l) => DIRECTIVE_RE.test(l))) notes.push(inner);
    }
    slides.push({ index: slides.length + 1, markdown: raw.replace(COMMENT_RE, "").trim(), narration: notes.join("\n").trim() });
  }
  return { front: front ?? {}, slides };
}
