// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 學習包 Markdown 的解析工具（front matter、程式碼區塊、圖片引用、字數、旁白投影片）。
 * 與 skills/ai-tutor-skill/scripts/_common.py 的同名函式行為一致。
 */
import { parse as parseYaml } from "yaml";
import type { Token } from "markdown-it";
import { linkTextOf, parseMarkdown, type MarkdownReferences } from "../lib/markdown";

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

/** 程式碼區塊（``` 與縮排程式碼）：markdown-it 的 token 與它涵蓋的行（0 起算，結束不含） */
interface CodeRegion {
  token: Token;
  start: number;
  end: number;
}

function codeRegions(lines: string[]): CodeRegion[] {
  const out: CodeRegion[] = [];
  for (const t of parseMarkdown(lines.join("\n"))) {
    if ((t.type === "fence" || t.type === "code_block") && t.map) out.push({ token: t, start: t.map[0], end: Math.min(t.map[1], lines.length) });
  }
  return out;
}

/**
 * ``` 區塊有沒有結束符號：直接看解析結果佔了幾行。有結束符號時是「開頭 + 內容 + 結尾」，
 * 沒有時少一行。不自己去掉縮排猜（例如縮排四格的 ``` 是內容，不是結尾）。
 */
function fenceClosed(t: Token): boolean {
  const [start, end] = t.map!;
  const contentLines = t.content === "" ? 0 : t.content.split("\n").length - (t.content.endsWith("\n") ? 1 : 0);
  return end - start === contentLines + 2;
}

/** 沒有結束符號、一路延伸到檔案結尾的 ``` 區塊（引文或列表結束時自然結束的不算） */
const runsToEnd = (r: CodeRegion, lines: string[]) => r.token.type === "fence" && r.end >= lines.length && !fenceClosed(r.token);

/**
 * 每一行是否在程式碼區塊內，以及是否有沒關閉的區塊。
 * 用 App 顯示時同一個 markdown-it 判斷（引文、巢狀、縮排、列表裡的程式碼都和顯示一致）。
 */
export function codeFenceMask(lines: string[]): { mask: boolean[]; unclosed: boolean } {
  const mask = new Array<boolean>(lines.length).fill(false);
  let unclosed = false;
  for (const r of codeRegions(lines)) {
    for (let i = r.start; i < r.end; i++) mask[i] = true;
    if (runsToEnd(r, lines)) unclosed = true;
  }
  return { mask, unclosed };
}

/**
 * 每個程式碼區塊涵蓋的行（0 起算，結束不含）：匯出時這些行原樣保留（Q62）。
 * lang 是 ``` 後面的第一個字（和白板顯示時判斷 mermaid、smiles、reaction 的方式相同；縮排程式碼是 ""），
 * content 是去掉引文、縮排之後的內容；runsToEnd：沒有結束符號、一路延伸到檔案結尾。
 */
export function codeBlocks(lines: string[]): Array<{ start: number; end: number; lang: string; content: string; runsToEnd: boolean }> {
  return codeRegions(lines).map((r) => ({
    start: r.start,
    end: r.end,
    lang: r.token.type === "fence" ? r.token.info.trim().split(/\s+/)[0].toLowerCase() : "",
    content: r.token.content.replace(/\n$/, ""),
    runsToEnd: runsToEnd(r, lines),
  }));
}

/** ``` 程式碼區塊：語言、內容第一行的行號（1 起算）、內容。沒有結束符號、一路延伸到檔案結尾的不列。 */
export function fencedBlocks(lines: string[]): Array<{ lang: string; firstLine: number; content: string[] }> {
  const out: Array<{ lang: string; firstLine: number; content: string[] }> = [];
  for (const r of codeRegions(lines)) {
    if (r.token.type !== "fence" || runsToEnd(r, lines)) continue;
    const content = r.token.content.split("\n");
    if (content.length && content[content.length - 1] === "") content.pop();
    out.push({ lang: r.token.info.trim().split(/\s+/)[0].toLowerCase(), firstLine: r.start + 2, content });
  }
  return out;
}

export function splitLines(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * 沒配成對的 `$$` 個數（應為 0）：用 App 顯示時同一個 markdown-it 與數學外掛解析，
 * 配成公式的 $$ 會變成公式，程式碼（包括跨行的行內程式碼）裡的不算，剩在一般文字裡的才是沒配成對的。
 */
export function unpairedDisplayMath(text: string): number {
  let n = 0;
  const walk = (children: Token[] | null) => {
    for (const c of children ?? []) {
      if (c.type === "text") n += c.content.split("$$").length - 1;
      if (c.children) walk(c.children);
    }
  };
  for (const t of parseMarkdown(text)) if (t.type === "inline") walk(t.children);
  return n;
}

/**
 * Markdown 圖片引用：[alt, 路徑]，依出現順序。用 App 顯示時同一個 markdown-it 解析：
 * 程式碼裡的不算；參照式寫法（![圖][名稱] 與 [名稱]: 路徑，路徑可以在下一行、可以在引文裡）都照顯示時的規則。
 */
export function findImages(text: string, references?: MarkdownReferences): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (children: Token[] | null) => {
    for (const c of children ?? []) {
      if (c.type === "image") out.push([c.content, linkTextOf(String(c.attrGet("src") ?? ""))]);
      if (c.children) walk(c.children);
    }
  };
  for (const t of parseMarkdown(text, references)) if (t.type === "inline") walk(t.children);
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
