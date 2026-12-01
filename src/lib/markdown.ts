// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * Markdown → HTML（題目顯示、白板預覽、對話框）。
 * - $...$、$$...$$：KaTeX（含 mhchem 的 \ce{}）
 * - ```mermaid：先輸出佔位，再由 hydrate() 非同步畫出
 * - ```smiles：先輸出佔位，再由 hydrate() 用 SmilesDrawer 畫出 2D 結構式
 * - 圖片路徑經由 resolveAsset 轉成可顯示的 URL（白板圖檔、題目圖片）
 */
import MarkdownIt from "markdown-it";
import cjkFriendly from "markdown-it-cjk-friendly";
import type { MarkdownIt as MarkdownItT, StateBlock, StateInline, Token } from "markdown-it";
import katex from "katex";
import "katex/contrib/mhchem";

import { rangeText, videoRefOf } from "../figure/video";
import { parseInteractiveRef } from "../interactive/paths";
import { mathBlockOpen } from "./mathBlock";
import { isMap, isScalar, parseDocument, type YAMLMap } from "yaml";

export type AssetResolver = (path: string) => string | undefined;

export function renderTex(tex: string, display: boolean): string {
  try {
    return katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: "ignore", output: "html" });
  } catch (e) {
    return `<span class="tex-error" title="${escapeHtml((e as Error).message)}">${escapeHtml(tex)}</span>`;
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// ---- markdown-it 數學外掛 ----
function mathPlugin(md: MarkdownItT): void {
  md.inline.ruler.after("escape", "math_inline", (state: StateInline, silent: boolean) => {
    const src = state.src;
    const start = state.pos;
    if (src[start] !== "$" || src[start + 1] === "$") return false;
    if (start > 0 && src[start - 1] === "\\") return false;
    let end = start + 1;
    while (end < state.posMax) {
      if (src[end] === "$" && src[end - 1] !== "\\") break;
      if (src[end] === "\n") return false;
      end++;
    }
    if (end >= state.posMax || end === start + 1) return false;
    if (!silent) {
      const token = state.push("math_inline", "math", 0);
      token.content = src.slice(start + 1, end);
    }
    state.pos = end + 1;
    return true;
  });
  // 行內出現的 $$...$$（同一行）
  md.inline.ruler.before("math_inline", "math_inline_display", (state: StateInline, silent: boolean) => {
    const src = state.src;
    const start = state.pos;
    if (src.slice(start, start + 2) !== "$$") return false;
    const end = src.indexOf("$$", start + 2);
    if (end < 0 || src.slice(start, end).includes("\n")) return false;
    if (!silent) {
      const token = state.push("math_display_inline", "math", 0);
      token.content = src.slice(start + 2, end);
    }
    state.pos = end + 2;
    return true;
  });
  // alt：$$ 區塊可以直接接在段落、清單後面（不用先空一行），和白板編輯器的預覽規則一致
  md.block.ruler.after("blockquote", "math_block", (state: StateBlock, startLine: number, endLine: number, silent: boolean) => {
    const pos = state.bMarks[startLine] + state.tShift[startLine];
    const max = state.eMarks[startLine];
    const first = state.src.slice(pos, max).trim();
    if (!first.startsWith("$$")) return false;
    // 單行 $$ ... $$
    if (first.length > 4 && first.endsWith("$$")) {
      if (silent) return true;
      const token = state.push("math_block", "math", 0);
      token.content = first.slice(2, -2);
      token.map = [startLine, startLine + 1];
      state.line = startLine + 1;
      return true;
    }
    // 開頭的規則和白板的即時預覽、結構檢查共用（lib/mathBlock.ts）：同一行後面還有 $$ 的（$$x$$ 是平方）不算，
    // 不然後面某一行剛好以 $$ 結尾時，中間的段落全部被吞進公式（2026-11-28 子 agent 第三次複查）
    const open = mathBlockOpen(first);
    if (open === null) return false;
    let next = startLine;
    const lines: string[] = [];
    if (open) lines.push(open);
    let found = false;
    while (++next < endLine) {
      const p = state.bMarks[next] + state.tShift[next];
      const line = state.src.slice(p, state.eMarks[next]);
      if (line.trim().endsWith("$$")) {
        const t = line.trim();
        if (t !== "$$") lines.push(t.slice(0, -2));
        found = true;
        break;
      }
      lines.push(line);
    }
    if (!found) return false;
    if (silent) return true;
    const token = state.push("math_block", "math", 0);
    token.content = lines.join("\n");
    token.map = [startLine, next + 1];
    state.line = next + 1;
    return true;
  }, { alt: ["paragraph", "reference", "blockquote", "list"] });
  md.renderer.rules.math_inline = (tokens: Token[], idx: number) => renderTex(tokens[idx].content, false);
  md.renderer.rules.math_display_inline = (tokens: Token[], idx: number) => renderTex(tokens[idx].content, true);
  md.renderer.rules.math_block = (tokens: Token[], idx: number) => `<div class="math-block">${renderTex(tokens[idx].content, true)}</div>\n`;
}

function createMarkdownIt(): MarkdownItT {
  const m = new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: false });
  m.use(mathPlugin);
  // 中文：讓 **粗體**緊接全形標點或中文字時也能正確結束（CommonMark 的 CJK 問題）
  m.use(cjkFriendly);
  // 連到電腦裡的檔案（file:///D:/…）也是連結（SPEC §9.4）：點了由白板先確認，全域的連結防護也擋下換頁。
  // javascript:、vbscript:、data:（圖片以外）照 markdown-it 原本的規則不當成連結
  const original = m.validateLink.bind(m);
  m.validateLink = (url: string) => /^file:/i.test(url.trim()) || original(url);
  return m;
}

const md = createMarkdownIt();
/**
 * 檢查器用的解析器：規則和顯示時完全一樣，只是不把跳脫字元合併回一般文字——
 * `\$\$` 顯示成字面上的 $$，檢查時才分得出它不是公式符號。
 */
const scanMd = createMarkdownIt();
scanMd.core.ruler.disable("text_join");
/** 只解析區塊結構：不處理段落裡的粗體、行內公式、連結（即時預覽每打一個字都要用，省一半的時間；子 agent 第七次複查 P3） */
const blockMd = createMarkdownIt();
blockMd.core.ruler.disable(["inline", "linkify", "replacements", "smartquotes", "text_join"], true);

const defaultFence = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const lang = token.info.trim().split(/\s+/)[0].toLowerCase();
  if (lang === "mermaid") {
    return `<div class="mermaid-block" data-code="${escapeHtml(token.content)}"><div class="placeholder">流程圖載入中…</div></div>\n`;
  }
  if (lang === "smiles") {
    return `<div class="smiles-block" data-smiles="${escapeHtml(token.content.trim())}"><div class="placeholder">結構式載入中…</div></div>\n`;
  }
  if (lang === "reaction") {
    return `<div class="reaction-block" data-code="${escapeHtml(token.content)}"><div class="placeholder">反應式載入中…</div></div>\n`;
  }
  return defaultFence(tokens, idx, options, env, self);
};

const defaultImage = md.renderer.rules.image!;
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  // markdown-it 會把路徑編碼（空格 → %20），對照表裡存的是原本的路徑，所以兩種都查
  const src = String(token.attrGet("src") ?? "");
  const raw = safeDecodeUri(src);
  // 白板裡的影片（SPEC §9.2）：先放佔位，閱讀模式再換成播放器（hydrateVideos）；其他地方顯示文字說明
  const title = token.attrGet("title");
  const video = videoRefOf(raw, title == null ? null : String(title), token.content);
  if (video) {
    const range = rangeText(video.start, video.end);
    const label = `🎬 影片：${video.caption || (video.online ? video.src : video.src.split("/").pop())}${range ? `（${range}）` : ""}`;
    return `<span class="wb-video-slot" data-video="${escapeHtml(JSON.stringify(video))}">${escapeHtml(label)}</span>`;
  }
  // 白板裡的互動網頁（SPEC §9.3）：先放佔位，閱讀模式再換成隔離的區塊（hydrateInteractive）；其他地方顯示文字說明
  if (parseInteractiveRef(raw)) {
    const caption = token.content || "互動模擬";
    return `<span class="wb-interactive-slot" data-target="${escapeHtml(raw)}" data-caption="${escapeHtml(caption)}">${escapeHtml(`🧪 互動模擬：${caption}`)}</span>`;
  }
  const resolver = (env as { resolveAsset?: AssetResolver }).resolveAsset;
  const url = resolver?.(src) ?? (raw !== src ? resolver?.(raw) : undefined);
  if (url) token.attrSet("src", url);
  token.attrSet("data-path", raw);
  token.attrSet("loading", "lazy");
  return defaultImage(tokens, idx, options, env, self);
};

/**
 * 只解析、不輸出 HTML：學習包檢查器與圖片收集用，判斷「哪些行是程式碼、引用了哪些圖」和顯示時完全一致
 * （引文、巢狀、縮排、列表裡的程式碼、參照式圖片都照 markdown-it 的規則）。
 */
export function parseMarkdown(text: string, references?: MarkdownReferences): Token[] {
  return scanMd.parse(text, references ? { references: { ...references } } : {});
}

/**
 * 只解析區塊結構（程式碼區塊、$$ 公式區塊、表格、清單…的範圍和閱讀模式一樣），段落裡的內容不解析：
 * 白板的即時預覽（每打一個字一次）、AI 改白板時的結構檢查用
 */
export function parseBlocks(text: string): Token[] {
  return blockMd.parse(text, {});
}

/** 有沒有程式碼區塊、$$ 公式的記號：沒有就不用解析（即時預覽、結構檢查的捷徑） */
export function hasBlockMarkers(text: string): boolean {
  return /```|~~~|\$\$/.test(text);
}

/**
 * 匯出與紅筆用的解析器：規則和顯示時一樣，另外記下圖片、連結在原文的確切位置（Q79、Q80）。
 * token.meta.span 是相對於所在 inline 的 content 的 [開始, 結束)；連結另記標籤結尾「]」的位置（labelEnd）。
 * 位置由 markdown-it 自己的規則決定：連結標題、行內程式碼、表格儲存格、參照式、說明裡的中括號都和顯示時一致。
 * 另外記下參照式定義涵蓋的行（Q82），與表格每一列在原文從哪裡開始（Q83）。
 */
interface SpanEnv {
  definitions?: Array<[number, number]>;
  tableRows?: Map<number, number>;
  tables?: Array<[number, number]>;
}
const spanMd = createMarkdownIt();
spanMd.core.ruler.disable("text_join");
type RuleList<F> = { __rules__: Array<{ name: string; fn: F; alt: string[] }> };
for (const name of ["image", "link", "autolink"] as const) {
  const rule = (spanMd.inline.ruler as unknown as RuleList<(state: StateInline, silent: boolean) => boolean>).__rules__.find((r) => r.name === name);
  if (!rule) continue;
  const fn = rule.fn;
  spanMd.inline.ruler.at(name, (state: StateInline, silent: boolean) => {
    const start = state.pos;
    const at = state.tokens.length;
    // 說明文字結尾的「]」：和 markdown-it 的 link、image 規則同一個呼叫（圖片的說明可以有巢狀連結，連結的不行）
    const src = state.src;
    const labelEnd = silent
      ? -1
      : name === "link" && src[start] === "["
        ? state.md.helpers.parseLinkLabel(state, start, true)
        : name === "image" && src[start] === "!" && src[start + 1] === "["
          ? state.md.helpers.parseLinkLabel(state, start + 1, false)
          : -1;
    const ok = fn(state, silent);
    if (ok && !silent) {
      // 前面累積的文字會先寫成一個 text token，所以從 at 之後找圖片（或 link_open）
      const tok = state.tokens.slice(at).find((t) => t.type === (name === "image" ? "image" : "link_open"));
      if (tok) tok.meta = { ...(tok.meta ?? {}), kind: name, span: [start, state.pos], labelEnd };
    }
    return ok;
  });
}

/**
 * 一段 inline 裡不是純文字的位置（相對於那一段的 content；linkSyntaxRanges 找自動轉成連結的網址用）：
 * 程式碼、公式、行內就認出的網址（linkify），配成格式的強調、刪除線記號（mark），跳脫字元和實體（special，閱讀模式是另外一個 token）。
 */
interface RawSpan {
  kind: "code" | "math" | "linkify" | "mark" | "special";
  from: number;
  to: number;
}
/**
 * 閱讀模式會把文字裡的網址、電子郵件自動轉成連結（linkify: true）：`https://` 這類有寫協定的在解析時就認（inline 的 linkify 規則），
 * 其餘的（電子郵件、`mailto:`、`//` 開頭的）解析完才從純文字 token 裡一段一段找：程式碼、公式、連結裡的不算，
 * 粗體記號、跳脫字元的前後是兩段文字（`**王老師**wang@example.com` 的信箱照樣轉成連結）。
 * markdown-it 預設不認沒寫協定的 `www.`、網域（fuzzyLink 關閉），閱讀模式顯示成一般文字。
 *
 * 解析時先以 children 陣列為鍵記下來；markdown-it 的 linkify 會換掉 children 陣列，所以在它之前（core 規則）搬到 inline token 的 meta。
 */
const rawSpans = new WeakMap<Token[], RawSpan[]>();
/** 強調、刪除線的記號：配對（inline 的後處理）完才知道是格式還是文字，在合併相鄰文字（會改 token 的內容）之前判斷 */
const delimiterSpans = new WeakMap<Token[], Array<{ token: Token; from: number; to: number }>>();
function addRawSpan(tokens: Token[], span: RawSpan): void {
  let list = rawSpans.get(tokens);
  if (!list) rawSpans.set(tokens, (list = []));
  list.push(span);
}
const RAW_RULES = ["backticks", "math_inline", "math_inline_display", "linkify", "escape", "entity", "emphasis", "strikethrough"] as const;
for (const name of RAW_RULES) {
  const rule = (spanMd.inline.ruler as unknown as RuleList<(state: StateInline, silent: boolean) => boolean>).__rules__.find((r) => r.name === name);
  if (!rule) continue;
  const fn = rule.fn;
  spanMd.inline.ruler.at(name, (state: StateInline, silent: boolean) => {
    let from = state.pos;
    if (name === "linkify") {
      // 和 markdown-it 一樣往前找協定的開頭（規則從「://」的「:」開始，https 已經在待輸出的文字裡）
      const min = from - Math.min(10, state.pending.length, from);
      while (from > min && /[A-Za-z0-9+.-]/.test(state.src[from - 1])) from--;
    }
    const at = state.tokens.length;
    const hadPending = state.pending.length > 0;
    const ok = fn(state, silent);
    if (!ok || silent) return ok;
    // 產生 token 時會先把之前累積的文字輸出成一個 text token
    const pushed = state.tokens.slice(hadPending && state.tokens.length > at ? at + 1 : at);
    if (name === "emphasis" || name === "strikethrough") {
      // 每個記號一個 token（刪除線兩個字一個），依序對回原文
      let p = from;
      for (const token of pushed) {
        let list = delimiterSpans.get(state.tokens);
        if (!list) delimiterSpans.set(state.tokens, (list = []));
        list.push({ token, from: p, to: p + token.content.length });
        p += token.content.length;
      }
    } else if (name === "escape" || name === "entity") {
      // 跳脫字元、實體是 text_special；反斜線加換行是換行
      addRawSpan(state.tokens, { kind: pushed.some((t) => t.type === "text_special") ? "special" : "mark", from, to: state.pos });
    } else if (pushed.length > 0) {
      // 反引號沒有配對時只是文字（沒有產生 token），不算程式碼
      addRawSpan(state.tokens, { kind: name === "backticks" ? "code" : name === "linkify" ? "linkify" : "math", from, to: state.pos });
    }
    return ok;
  });
}
spanMd.inline.ruler2.before("fragments_join", "raw_marks", (state: StateInline) => {
  // 配成格式的記號：type 改成 em_open、strong_close、s_open 等，或粗體多出來的那個記號內容清空
  for (const d of delimiterSpans.get(state.tokens) ?? []) {
    if (d.token.type !== "text" || d.token.content === "") addRawSpan(state.tokens, { kind: "mark", from: d.from, to: d.to });
  }
  delimiterSpans.delete(state.tokens);
});
spanMd.core.ruler.before("linkify", "raw_spans", (state) => {
  for (const t of state.tokens) {
    const list = t.type === "inline" && t.children ? rawSpans.get(t.children) : undefined;
    if (list) t.meta = { ...(t.meta ?? {}), rawSpans: list };
  }
});
for (const name of ["reference", "table"] as const) {
  const rule = (spanMd.block.ruler as unknown as RuleList<(state: StateBlock, startLine: number, endLine: number, silent: boolean) => boolean>).__rules__.find(
    (r) => r.name === name,
  );
  if (!rule) continue;
  const fn = rule.fn;
  spanMd.block.ruler.at(
    name,
    (state: StateBlock, startLine: number, endLine: number, silent: boolean) => {
      const ok = fn(state, startLine, endLine, silent);
      if (ok && !silent) {
        const env = state.env as SpanEnv;
        if (name === "reference") (env.definitions ??= []).push([startLine, state.line]);
        else {
          (env.tables ??= []).push([startLine, state.line]);
          for (let l = startLine; l < state.line; l++) (env.tableRows ??= new Map()).set(l, state.bMarks[l] + state.tShift[l]);
        }
      }
      return ok;
    },
    { alt: rule.alt },
  );
}

/** 白板上的一個圖片或連結在原文的位置 */
export interface MarkdownSpan {
  kind: "image" | "link" | "autolink";
  /** image 是圖片的 token；link、autolink 是 link_open */
  token: Token;
  /**
   * 原文的第幾行、從第幾個字到第幾個字（0 起算，結束不含；同一行）：圖片與 autolink 是整段，
   * 連結是網址那一段（標籤結尾的「]」到最後，例如 `](figures/a.svg)`、`][名稱]`）。對不回原文（例如跨行）時 line = -1。
   */
  line: number;
  from: number;
  to: number;
  /** 連結：開頭「[」在同一行的第幾個字（連結文字跨行時 -1） */
  linkStart: number;
  /** 在表格的儲存格裡（換上去的文字要把「|」寫成 \|，不然會把表格切開；Q83） */
  inTable: boolean;
  /** 圖片在連結的文字裡（[![說明](media/a.mp4)](下載網址)）：外層連結的 link_open（Q88）；不在連結裡是 null */
  parentLink: Token | null;
  /** 所在那一段的第一行（訊息用） */
  blockLine: number;
  /**
   * 整段在原文（換行統一成 LF 之後）的位置 [開始, 結束)：圖片、autolink 是整段，連結從「[」到最後。
   * 跨行的也有（每個字都對得回原文才算；中間各行開頭的引文符號、縮排包在裡面）。對不回時沒有（白板一鍵複製用；複查）
   */
  abs?: [number, number];
  /** 連結：標籤結尾的「]」在原文的位置（網址在下一行時也有；對不回時沒有。白板一鍵複製取連結文字用；第二輪複查） */
  labelAbs?: number;
}

/** 白板 Markdown 的版面：圖片與連結的位置、參照式定義涵蓋的行（[開始, 結束)） */
export interface MarkdownLayout {
  spans: MarkdownSpan[];
  definitions: Array<[number, number]>;
  /** 表格涵蓋的行（[開始, 結束)；開始是表頭、下一行是分隔列；Q89） */
  tables: Array<[number, number]>;
  /**
   * 表格的表頭與資料列：最後一個「會顯示的」儲存格內容結尾在原文的第幾個字（Q93：資料列多寫的欄 markdown-it 不顯示，
   * 表頭有幾欄就算到第幾欄；欄數比表頭少的，是最後一個有寫的格子）
   */
  tableInsert: Map<number, number>;
  /** 資料列多寫的欄（不顯示）從原文的第幾個字開始（那一格前面的「|」；Q97）；沒有多寫的列不在裡面 */
  tableHidden: Map<number, number>;
}

/** 換行統一成 LF（markdown-it 解析前也這樣做；不然 CRLF 的原文從第二行起位置都差一個字，Q87） */
export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** inline 的一行內容在原文那一行的哪裡開始（引文符號、清單符號、縮排在前面） */
function baseCol(raw: string, contentLine: string): number {
  if (raw.endsWith(contentLine)) return raw.length - contentLine.length;
  const trimmed = raw.trimEnd();
  if (trimmed.endsWith(contentLine)) return trimmed.length - contentLine.length;
  return raw.indexOf(contentLine);
}

/**
 * 表格的一列照 markdown-it 的方法切成儲存格（escapedSplit：\| 不切、反斜線拿掉；頭尾的空欄去掉），
 * 每一格的內容（trim 之後）與每個字在這一列原文的位置。
 */
function tableCells(row: string): Array<{ content: string; pos: number[]; seg: number }> {
  const cells: Array<{ text: string; pos: number[]; seg: number }> = [];
  let text = "";
  let pos: number[] = [];
  let seg = 0;
  let escaped = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (ch === "|" && !escaped) {
      cells.push({ text, pos, seg });
      text = "";
      pos = [];
      seg = i + 1;
      escaped = false;
      continue;
    }
    if (ch === "|") {
      // \| ：拿掉前面的反斜線，留下 |
      text = text.slice(0, -1);
      pos.pop();
    }
    text += ch;
    pos.push(i);
    escaped = ch === "\\";
  }
  cells.push({ text, pos, seg });
  if (cells.length && cells[0].text === "") cells.shift();
  if (cells.length && cells[cells.length - 1].text === "") cells.pop();
  return cells.map(({ text: t, pos: p, seg: g }) => {
    const lead = t.length - t.trimStart().length;
    const content = t.trim();
    return { content, pos: p.slice(lead, lead + content.length), seg: g };
  });
}

/**
 * 白板 Markdown 裡每個圖片、連結在原文的確切位置（程式碼裡的不算），與參照式定義涵蓋的行。
 * 表格的儲存格：照 markdown-it 切欄的方法算出每一格每個字在原文的位置（包括 \|；Q83）。
 */
export function markdownLayout(source: string): MarkdownLayout {
  const text = normalizeNewlines(source);
  const lines = text.split("\n");
  const lineStart: number[] = [];
  let at = 0;
  for (const l of lines) {
    lineStart.push(at);
    at += l.length + 1;
  }
  const env: SpanEnv = {};
  const tokens = spanMd.parse(text, env as Record<PropertyKey, unknown>);
  const out: MarkdownSpan[] = [];
  const none = { line: -1, from: -1, to: -1 };
  let row = -1;
  let cells: Array<{ content: string; pos: number[]; seg: number }> = [];
  let rowStart = 0;
  let cell = 0;
  let headCount = -1;
  const tableInsert = new Map<number, number>();
  const tableHidden = new Map<number, number>();
  for (const t of tokens) {
    if (t.type === "table_open") headCount = -1;
    if (t.type === "tr_open" && t.map) {
      row = t.map[0];
      const abs = env.tableRows?.get(row);
      const raw = lines[row] ?? "";
      const begin = abs === undefined ? -1 : abs - lineStart[row];
      // markdown-it 用的是 getLine(...).trim()：從這一列內容的開頭（引文符號、縮排之後）到結尾
      const body = begin >= 0 ? raw.slice(begin) : "";
      rowStart = begin + (body.length - body.trimStart().length);
      cells = begin >= 0 ? tableCells(body.trim()) : [];
      cell = 0;
      // 第一列是表頭：它的欄數就是表格的欄數（資料列多寫的欄不顯示）
      if (headCount < 0) headCount = cells.length;
      const last = cells[Math.min(headCount, cells.length) - 1];
      if (last && begin >= 0) tableInsert.set(row, rowStart + (last.pos.length ? last.pos[last.pos.length - 1] + 1 : last.seg));
      if (begin >= 0 && cells.length > headCount && headCount > 0) tableHidden.set(row, rowStart + cells[headCount].seg - 1);
    }
    if (t.type !== "inline" || !t.children) continue;
    const content = t.content;
    let first: number;
    /** content 的第 j 個字在原文的哪一行、第幾個字；對不回時 null */
    let where: (j: number) => { line: number; col: number } | null;
    let inTable = false;
    if (t.map) {
      first = t.map[0];
      const starts = [0];
      for (let i = 0; i < content.length; i++) if (content[i] === "\n") starts.push(i + 1);
      const bases = content.split("\n").map((cl, k) => baseCol(lines[first + k] ?? "", cl));
      where = (j) => {
        let k = 0;
        while (k + 1 < starts.length && starts[k + 1] <= j) k++;
        return bases[k] < 0 ? null : { line: first + k, col: bases[k] + j - starts[k] };
      };
    } else {
      // 表格的儲存格（markdown-it 不記行號）：照順序對到這一列切出來的那一格
      first = row;
      inTable = true;
      const c = cells[cell++];
      const ok = !!c && c.content === content && row >= 0;
      where = (j) => (ok && j < c.pos.length ? { line: row, col: rowStart + c.pos[j] } : ok && j === c.pos.length && j > 0 ? { line: row, col: rowStart + c.pos[j - 1] + 1 } : null);
    }
    const locate = (s: number, e: number): { line: number; from: number; to: number } => {
      const piece = content.slice(s, e);
      const a = where(s);
      const z = e > s ? where(e - 1) : a;
      if (!a || !z || a.line !== z.line || piece.includes("\n")) return none;
      const from = a.col;
      const to = e > s ? z.col + 1 : a.col;
      const rawPiece = lines[a.line]?.slice(from, to) ?? "";
      // 確認原文那裡真的是這一段（表格裡的 \| 照 markdown-it 的方法還原後比對；對不上就當作找不到，不會換錯地方）
      return (inTable ? rawPiece.replace(/\\\|/g, "|") : rawPiece) === piece ? { line: a.line, from, to } : none;
    };
    /** 內容 [s, e) 在原文的整段位置：每個字都要對得回原文（換行除外） */
    const absOf = (s: number, e: number): [number, number] | undefined => {
      if (e <= s) return undefined;
      for (let j = s; j < e; j++) {
        if (content[j] === "\n") continue;
        const w = where(j);
        if (!w || lines[w.line]?.[w.col] !== content[j]) return undefined;
      }
      const a = where(s);
      const z = where(e - 1);
      return a && z ? [lineStart[a.line] + a.col, lineStart[z.line] + z.col + 1] : undefined;
    };
    const openLinks: Token[] = [];
    for (const c of t.children) {
      if (c.type === "link_close") openLinks.pop();
      const meta = c.meta as { kind?: MarkdownSpan["kind"]; span?: [number, number]; labelEnd?: number } | null;
      const parentLink = openLinks[openLinks.length - 1] ?? null;
      if (c.type === "link_open") openLinks.push(c);
      if (!meta?.kind || !meta.span) continue;
      const [s, e] = meta.span;
      if (meta.kind === "link") {
        const le = meta.labelEnd ?? -1;
        const tail = le >= 0 ? locate(le, e) : none;
        const head = tail.line >= 0 ? where(s) : null;
        const lw = le >= 0 ? where(le) : null;
        const labelAbs = lw && lines[lw.line]?.[lw.col] === "]" && content[le] === "]" ? lineStart[lw.line] + lw.col : undefined;
        out.push({ kind: "link", token: c, ...tail, linkStart: head && head.line === tail.line ? head.col : -1, inTable, parentLink, blockLine: first, abs: absOf(s, e), labelAbs });
      } else out.push({ kind: meta.kind, token: c, ...locate(s, e), linkStart: -1, inTable, parentLink, blockLine: first, abs: absOf(s, e) });
    }
  }
  return { spans: out, definitions: env.definitions ?? [], tables: env.tables ?? [], tableInsert, tableHidden };
}

/** 白板 Markdown 裡每個圖片、連結在原文的確切位置（見 markdownLayout） */
export function markdownSpans(text: string): MarkdownSpan[] {
  return markdownLayout(text).spans;
}

/**
 * 閱讀模式裡每個連結、圖片的目的地（網址或路徑加上標題，依出現順序；自動轉成連結的網址、信箱也算）。
 * 白板取代完檢查用（SPEC §9）：取代不能讓任何目的地消失或改變。路徑本身不找、不取代，
 * 但改了旁邊的字也可能改到網址的範圍（`//example.com/a**粗體**` 的 `*` 換成 `_` 後，`__粗體__` 併進網址）。
 * inline：照單行內容解析（圖說，和 renderInlineMarkdown 一樣）。
 */
export function linkDestinations(source: string, inline = false): string[] {
  const text = normalizeNewlines(source);
  const tokens = inline ? md.parseInline(text, {}) : md.parse(text, {});
  const out: string[] = [];
  for (const t of tokens) {
    for (const c of t.children ?? []) {
      // 連結和圖片分開記：刪掉 `! [教材](…)` 中間的空格，連結就變成圖片，網址一樣也算變了
      if (c.type === "image") out.push(`圖片 ${c.attrGet("src") ?? ""} ${c.attrGet("title") ?? ""}`);
      else if (c.type === "link_open") out.push(`連結 ${c.attrGet("href") ?? ""} ${c.attrGet("title") ?? ""}`);
    }
  }
  return out;
}

/**
 * 閱讀模式裡圖片、連結的語法在原文的位置（整份原文的 [開始, 結束)，沒有排序；白板尋找、取代的路徑保護，SPEC §9）。
 * 和閱讀模式是同一個解析器、同一套規則，所以公式、程式碼、表格的儲存格、引文、清單、參照式的鍵都和顯示時一致：
 * 閱讀模式不當成連結的（公式裡的 f[x](…)、程式碼裡的 [a](b)）就不在裡面。
 * - 一般的圖片、連結：開頭的 `![`、`[`，和說明之後的 `](網址 "標題")`、`][鍵]` 整段（可以跨行）；說明文字不在裡面。
 * - 省略鍵的參照式（`![說明]`、`![說明][]`、`[說明][]`）：說明就是鍵，改了就找不到定義，整段都在裡面。
 * - 自動連結 `<網址>`、參照式定義（鍵、網址、標題，可以跨好幾行）：整段。
 * - 文字裡自動轉成連結的網址、電子郵件（`https://…`、`//…`、`name@example.com`）：整段（網址就是顯示的文字，改了連結也跟著變）。
 *   程式碼、公式裡的不轉，不在裡面；閱讀模式不轉的（沒寫協定的 `www.`、網域）也不在裡面。
 * 位置對不回原文時（例如清單裡的 Tab 縮排被換成空白），把那一段所在的幾行整行算進去：寧可多保護，不要漏掉。
 * inline：照單行內容解析（圖說，和 renderInlineMarkdown 一樣）。
 * （2026-11-23 複查：自己照閱讀模式的規則重寫一遍公式、程式碼的判斷，表格、引文、清單、行中的 `$$` 都和顯示時不同）
 */
export function linkSyntaxRanges(source: string, inline = false): Array<[number, number]> {
  const text = normalizeNewlines(source);
  const lines = text.split("\n");
  const lineStart: number[] = [];
  let at = 0;
  for (const l of lines) {
    lineStart.push(at);
    at += l.length + 1;
  }
  const lineEndAt = (l: number) => lineStart[l] + lines[l].length;
  const env: SpanEnv = {};
  const tokens = inline ? spanMd.parseInline(text, env as Record<PropertyKey, unknown>) : spanMd.parse(text, env as Record<PropertyKey, unknown>);
  const out: Array<[number, number]> = [];
  for (const [a, b] of env.definitions ?? []) out.push([lineStart[a], lineEndAt(Math.min(b, lines.length) - 1)]);
  let row = -1;
  let rowStart = 0;
  let cells: Array<{ content: string; pos: number[]; seg: number }> = [];
  let cell = 0;
  for (const t of tokens) {
    if (t.type === "tr_open" && t.map) {
      // 表格的一列：和 markdownLayout 一樣照 markdown-it 切欄的方法算每一格每個字的位置
      row = t.map[0];
      const abs = env.tableRows?.get(row);
      const begin = abs === undefined ? -1 : abs - lineStart[row];
      const body = begin >= 0 ? lines[row].slice(begin) : "";
      rowStart = begin + (body.length - body.trimStart().length);
      cells = begin >= 0 ? tableCells(body.trim()) : [];
      cell = 0;
    }
    if (t.type !== "inline" || !t.children) continue;
    const content = t.content;
    /** content 的第 j 個字在原文的位置；對不回時 -1 */
    let abs: (j: number) => number;
    /** 對不回時整行保護的範圍 */
    let whole: [number, number];
    if (t.map) {
      const first = t.map[0];
      const starts = [0];
      for (let i = 0; i < content.length; i++) if (content[i] === "\n") starts.push(i + 1);
      const bases = content.split("\n").map((cl, k) => baseCol(lines[first + k] ?? "", cl));
      abs = (j) => {
        // 二分搜尋 j 在第幾行（一段可以有幾千行）
        let lo = 0;
        let hi = starts.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (starts[mid] <= j) lo = mid;
          else hi = mid - 1;
        }
        return bases[lo] < 0 || first + lo >= lines.length ? -1 : lineStart[first + lo] + bases[lo] + j - starts[lo];
      };
      whole = [lineStart[first], lineEndAt(Math.min(t.map[1], lines.length) - 1)];
    } else {
      // 表格的儲存格（markdown-it 不記行號）：照順序對到這一列切出來的那一格
      const c = cells[cell++];
      const ok = !!c && c.content === content && row >= 0;
      abs = (j) => (ok && j < c.pos.length ? lineStart[row] + rowStart + c.pos[j] : -1);
      whole = row >= 0 ? [lineStart[row], lineEndAt(row)] : [0, text.length];
    }
    const protect = (s: number, e: number) => {
      if (e <= s) return;
      const a = abs(s);
      const z = abs(e - 1);
      // 頭尾兩個字和原文對得上才用；對不上就整行保護
      if (a >= 0 && z >= a && text[a] === content[s] && text[z] === content[e - 1]) out.push([a, z + 1]);
      else out.push(whole);
    };
    for (const c of t.children) {
      const meta = c.meta as { kind?: MarkdownSpan["kind"]; span?: [number, number]; labelEnd?: number } | null;
      if (!meta?.kind || !meta.span) continue;
      const [s, e] = meta.span;
      const labelEnd = meta.labelEnd ?? -1;
      const tail = labelEnd >= 0 ? content.slice(labelEnd, e) : "";
      if (meta.kind === "autolink" || labelEnd < 0 || tail === "]" || tail === "][]") {
        protect(s, e);
        continue;
      }
      protect(s, s + (meta.kind === "image" ? 2 : 1));
      protect(labelEnd, e);
    }
    // 自動轉成連結的網址：有寫協定的（解析時就認）整段
    const raws = (t.meta as { rawSpans?: RawSpan[] } | null)?.rawSpans ?? [];
    for (const r of raws) if (r.kind === "linkify") protect(r.from, r.to);
    // 解析完才從純文字裡找的（電子郵件、`mailto:`、`//` 開頭的）：照 markdown-it 一段一段文字找。
    // 不是純文字的（程式碼、公式、連結、圖片、配成格式的記號、跳脫字元）遮成空白，就是一段一段的文字；
    // 先用整段內容預先檢查，和 markdown-it 一樣（整段都沒有像網址的就不找）
    if (spanMd.linkify.test(content)) {
      const masked = content.split("");
      const blank = (a: number, b: number) => {
        for (let i = a; i < b; i++) masked[i] = " ";
      };
      for (const r of raws) blank(r.from, r.to);
      for (const c of t.children) {
        const span = (c.meta as { span?: [number, number] } | null)?.span;
        if (span) blank(span[0], span[1]);
      }
      // 緊接在跳脫字元、實體後面的（那一段文字的開頭）markdown-it 不轉：`\*//example.com` 是一般文字
      const afterSpecial = new Set(raws.filter((r) => r.kind === "special").map((r) => r.to));
      for (const m of spanMd.linkify.match(masked.join("")) ?? []) {
        if (afterSpecial.has(m.index)) continue;
        if (spanMd.validateLink(spanMd.normalizeLink(m.url))) protect(m.index, m.lastIndex);
      }
    }
  }
  return out;
}

/** 參照式連結的定義（[名稱]: 路徑），markdown-it 存放的格式 */
export type MarkdownReferences = Record<string, { href: string; title: string }>;

/**
 * 收集一份文件裡所有的參照式定義。投影片逐頁顯示時，定義對整份投影片有效（和 Marp 一樣）：
 * 先從整份投影片收集，每一頁顯示、載入圖片時都帶著這份定義。
 */
export function collectReferences(text: string): MarkdownReferences {
  const env: { references?: MarkdownReferences } = {};
  md.parse(text, env);
  return env.references ?? {};
}

/** 連結網址轉回原本的寫法（markdown-it 會把空白、中文編碼成 %XX） */
export function linkTextOf(url: string): string {
  return scanMd.normalizeLinkText(url);
}

export function renderMarkdown(text: string, resolveAsset?: AssetResolver, references?: MarkdownReferences): string {
  // markdown-it 解析時會把這一份文件的定義加進 references（同名的以先出現的為準），所以每次給一份複本
  return md.render(text, references ? { resolveAsset, references: { ...references } } : { resolveAsset });
}

/** 單行內容（圖說等）：支援 $數學$、粗體，不產生段落。 */
export function renderInlineMarkdown(text: string): string {
  return md.renderInline(text);
}

// ---- 非同步元件：mermaid、smiles ----
let mermaidReady: Promise<typeof import("mermaid").default> | null = null;
function loadMermaid() {
  if (!mermaidReady) {
    mermaidReady = import("mermaid").then((m) => {
      m.default.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: "neutral",
        fontFamily: "inherit",
        // neutral 主題的 xychart 線條是淺灰色，幾乎看不到：改用清楚的顏色（學習總導師的分數趨勢圖）
        themeVariables: { xyChart: { plotColorPalette: "#2f5bd3, #f59e0b, #047857, #c2410c, #8b5cf6, #0891b2" } },
      });
      // Mermaid 12 的預設排版是 ELK（最上層與狀態圖）；ELK 不打包（2026-11-29 使用者決定，src/lib/elkStub.ts），改用傳統的 dagre。
      // 改站台的預設值、不放進 initialize：initialize 的設定算「使用者指定」，心智圖看到使用者指定了排版，就不用它自己的
      // CoSE Bilkent（另一個 AI 第 6 次複查）。要在 initialize 之後（initialize 會把站台設定整個重建）
      m.default.mermaidAPI.updateSiteConfig({ layout: "dagre", state: { layout: "dagre" } });
      return m.default;
    });
  }
  return mermaidReady;
}

/** 心智圖節點的形狀語法：((圓))、(圓角)、[方]、{{六角}}、))爆炸((、)雲(，前面可以有 id */
const MINDMAP_SHAPE = /^[^\s()[\]{}"]*(\(\(.*\)\)|\(.*\)|\[.*\]|\{\{.*\}\}|\)\).*\(\(|\).*\()$/;

/**
 * 算繪前的修正（SPEC §11.1）：Mermaid 心智圖把半形括號當成節點形狀，「(n-2)×180°」這種文字會整張畫不出來。
 * 心智圖裡含括號、但不是形狀語法的節點，自動加上引號：["(n-2)×180°"]。行數不變，錯誤訊息的行號照樣對得上。
 */
export function fixMermaid(code: string): string {
  const fixed = noElkLayout(code);
  const lines = fixed.split("\n");
  const head = diagramHead(fixed);
  if (head < 0 || !/^mindmap\b/.test(lines[head].trim())) return fixed;
  return lines
    .map((line, i) => {
      if (i <= head) return line;
      const m = /^(\s*)(.*?)\s*$/.exec(line)!;
      const text = m[2];
      if (!text || text.startsWith("::") || text.startsWith("%%") || !/[()[\]{}]/.test(text) || MINDMAP_SHAPE.test(text)) return line;
      return `${m[1]}["${text.replace(/"/g, "＂")}"]`;
    })
    .join("\n");
}

/** %%{ … }%% 指令（可以跨行） */
const DIRECTIVE = /%%\{[\s\S]*?\}%%/g;

/**
 * frontmatter，照 Mermaid 的 matchFrontMatter（另一個 AI 第 7 次複查：原本去掉縮排再比對，多行標題裡有縮排的 --- 被當成結尾）：
 * 第一行是 ---（前面可以有縮排、後面只能有空白）；結尾是同樣縮排的 ---、後面只能有空白，而且要換行（不能是最後一行）。
 * 結尾從開頭後面第二行起找；開頭後面有空白行時，照 Mermaid 選開頭的位置（只影響很少見的寫法）。回傳縮排與結尾那一行；沒有就是 null
 */
function frontmatter(lines: string[]): { indent: string; end: number } | null {
  // 縮排：換行以外的任何空白（Mermaid 用 /\s/，全形空格也算；另一個 AI 第 8 次複查）
  const m = /^([^\S\r\n]*)---\s*$/.exec(lines[0] ?? "");
  if (!m) return null;
  const indent = m[1];
  const fence = (i: number) => i < lines.length - 1 && lines[i].startsWith(`${indent}---`) && /^\s*$/.test(lines[i].slice(indent.length + 3));
  let blank = 0;
  while (blank + 1 < lines.length && !lines[blank + 1].trim()) blank++;
  let last = -1;
  for (let i = 2; i < lines.length; i++) if (fence(i)) last = i;
  if (last < 0) return null;
  for (let i = Math.min(blank, last - 2) + 2; i <= last; i++) if (fence(i)) return { indent, end: i };
  return null;
}

/** frontmatter 結尾那一行；沒有就是 -1 */
function frontmatterEnd(lines: string[]): number {
  return frontmatter(lines)?.end ?? -1;
}

/**
 * frontmatter 的 config 裡 layout、defaultRenderer 的值是 elk（含 elk.stress 等）時改成 dagre：用 YAML 解析器找到那個值的位置，
 * 只改那幾個字（另一個 AI 第 7 次複查：原本用正規表示式比對整段，標題裡的「layout: elk」被改、值寫在下一行的漏改）。
 * 看 config 本身與各圖表的設定（config.state.layout、config.flowchart.defaultRenderer）；原本的引號、註解、縮排、行數都不變；
 * YAML 寫錯就不動（交給 Mermaid 報錯）
 */
function fixFrontmatterLayout(lines: string[], fm: { indent: string; end: number }): void {
  const { indent, end } = fm;
  const strip = (l: string) => (indent && l.startsWith(indent) ? l.slice(indent.length) : l);
  const body = lines.slice(1, end).map(strip).join("\n");
  const doc = parseDocument(body);
  if (doc.errors.length || !isMap(doc.contents)) return;
  const config = doc.contents.get("config", true);
  if (!isMap(config)) return;
  const ranges: [number, number, boolean][] = [];
  const visit = (map: YAMLMap, depth: number) => {
    for (const pair of map.items) {
      const key = isScalar(pair.key) ? pair.key.value : undefined;
      const v = pair.value;
      if ((key === "layout" || key === "defaultRenderer") && isScalar(v) && typeof v.value === "string" && /^elk(\.[\w-]+)?$/.test(v.value) && v.range)
        ranges.push([v.range[0], v.range[1], v.type === "BLOCK_LITERAL" || v.type === "BLOCK_FOLDED"]);
      else if (depth === 0 && isMap(v)) visit(v, 1);
    }
  };
  visit(config, 0);
  if (!ranges.length) return;
  let out = body;
  for (const [a, b, block] of ranges.sort((x, y) => y[0] - x[0])) {
    // 多行的值（| 或 >）：範圍從 | 開始，同一行可能有註解（# formerly elk）；值在下一行起（另一個 AI 第 8 次複查）
    const token = out.slice(a, b);
    const from = block ? token.indexOf("\n") + 1 : 0;
    out = out.slice(0, a) + token.slice(0, from) + token.slice(from).replace(/elk(?:\.[\w-]+)?/, "dagre") + out.slice(b);
  }
  out.split("\n").forEach((line, k) => {
    const orig = lines[k + 1];
    lines[k + 1] = indent && orig.startsWith(indent) ? indent + line : line;
  });
}

/** 圖表的第一行（跳過 frontmatter、%%{ }%% 指令（可以跨行，只看 frontmatter 後面）、%% 註解與空行）；沒有就是 -1 */
function diagramHead(code: string): number {
  const lines = code.split("\n");
  const start = frontmatterEnd(lines) + 1;
  const masked = lines.slice(start).join("\n").replace(DIRECTIVE, (d) => d.replace(/[^\n]/g, " ")).split("\n");
  const k = masked.findIndex((l) => l.trim() && !l.trim().startsWith("%%"));
  return k < 0 ? -1 : k + start;
}

/** 指令的 JSON：值一定有引號，照原本的引號換 */
const ELK_IN_DIRECTIVE = /(["']?(?:layout|defaultRenderer)["']?\s*:\s*)(["'])elk(?:\.[\w-]+)?\2/g;

/**
 * ELK 排版不打包（2026-11-29 使用者決定，src/lib/elkStub.ts）：圖表指定 ELK 排版時改用 dagre，圖照樣畫得出來。
 * 只改設定區（另一個 AI 第 6、7 次複查：原本一行一行比對，跨行的指令、行尾的註解漏改，心智圖裡叫 layout: elk 的節點、
 * 標題裡的文字反而被改）：frontmatter 的 config（fixFrontmatterLayout）、%%{ }%% 指令裡的 layout／defaultRenderer；
 * 圖表第一行的 flowchart-elk → flowchart。行數不變
 */
function noElkLayout(code: string): string {
  const lines = code.split("\n");
  const fm = frontmatter(lines);
  if (fm) fixFrontmatterLayout(lines, fm);
  // 指令只看 frontmatter 後面（和 Mermaid 一樣：先拿掉 frontmatter 再找指令；YAML 標題裡的指令範例不動，另一個 AI 第 8 次複查）
  const start = fm ? fm.end + 1 : 0;
  const rest = lines.slice(start).join("\n").replace(DIRECTIVE, (d) => d.replace(ELK_IN_DIRECTIVE, "$1$2dagre$2"));
  const text = start ? `${lines.slice(0, start).join("\n")}\n${rest}` : rest;
  const out = text.split("\n");
  const head = diagramHead(text);
  if (head >= 0) out[head] = out[head].replace(/^(\s*)flowchart-elk\b/, "$1flowchart");
  return out.join("\n");
}

/**
 * 在圖表前面加一行 %%{ }%% 指令（匯出用）。有 frontmatter 時加在它後面：frontmatter 一定要在第一行，
 * 加在前面整張圖會解析失敗（另一個 AI 第 6 次複查，既有的問題：匯出時只剩原始碼）
 */
export function mermaidWithDirective(code: string, directive: string): string {
  const lines = code.split("\n");
  const fmEnd = frontmatterEnd(lines);
  if (fmEnd < 0) return `${directive}\n${code}`;
  return [...lines.slice(0, fmEnd + 1), directive, ...lines.slice(fmEnd + 1)].join("\n");
}

let mermaidSeq = 0;
export async function renderMermaid(code: string): Promise<string> {
  const mermaid = await loadMermaid();
  const id = `mmd-${Date.now().toString(36)}-${mermaidSeq++}`;
  try {
    const { svg } = await mermaid.render(id, fixMermaid(code));
    return svg;
  } catch (e) {
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
    throw e;
  }
}

export async function renderSmiles(smiles: string, width = 280, height = 200): Promise<SVGSVGElement> {
  const mod = await import("smiles-drawer");
  const SmilesDrawer = (mod as unknown as { default: typeof import("smiles-drawer").default }).default ?? mod;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  const drawer = new SmilesDrawer.SvgDrawer({ width, height, compactDrawing: false, terminalCarbons: true, explicitHydrogens: false });
  await new Promise<void>((resolve, reject) => {
    SmilesDrawer.parse(
      smiles,
      (tree) => {
        try {
          drawer.draw(tree, svg, "light");
          resolve();
        } catch (e) {
          reject(e);
        }
      },
      (err) => reject(err),
    );
  });
  return svg;
}

/** 把容器內的 mermaid / smiles 佔位畫出來。 */
export async function hydrate(root: HTMLElement): Promise<void> {
  const jobs: Promise<void>[] = [];
  root.querySelectorAll<HTMLElement>(".mermaid-block:not([data-done])").forEach((el) => {
    el.dataset.done = "1";
    const code = el.dataset.code ?? "";
    jobs.push(
      renderMermaid(code)
        .then((svg) => {
          el.innerHTML = svg;
        })
        .catch((e) => {
          // 語法有誤：說明第幾行，並顯示原始碼（不要整塊空白）
          const line = /line (\d+)/i.exec(String((e as Error).message ?? e))?.[1];
          el.innerHTML = `<div class="render-error"><b>工具圖語法有誤${line ? `：第 ${line} 行` : ""}</b><pre>${escapeHtml(code)}</pre></div>`;
        }),
    );
  });
  root.querySelectorAll<HTMLElement>(".smiles-block:not([data-done])").forEach((el) => {
    el.dataset.done = "1";
    const smiles = el.dataset.smiles ?? "";
    jobs.push(
      renderSmiles(smiles)
        .then((svg) => {
          el.innerHTML = "";
          el.appendChild(svg);
          const cap = document.createElement("div");
          cap.className = "smiles-caption";
          cap.textContent = smiles;
          el.appendChild(cap);
        })
        .catch(() => {
          el.innerHTML = `<pre class="render-error">無法解析的 SMILES：${escapeHtml(smiles)}</pre>`;
        }),
    );
  });
  root.querySelectorAll<HTMLElement>(".reaction-block:not([data-done])").forEach((el) => {
    el.dataset.done = "1";
    jobs.push(
      renderReactionBlock(el.dataset.code ?? "")
        .then((html) => {
          el.innerHTML = html;
        })
        .catch((e: unknown) => {
          el.innerHTML = `<pre class="render-error">反應式畫不出來：${escapeHtml(String((e as Error).message ?? e)).slice(0, 300)}</pre>`;
        }),
    );
  });
  await Promise.all(jobs);
}

/** ```reaction 區塊 → 反應式 SVG；語法錯誤與畫不出來的 SMILES 列在下方。化學模組只在第一次用到時載入。 */
export async function renderReactionBlock(code: string): Promise<string> {
  const [{ parseReaction, reactionToSpec }, { renderChem }] = await Promise.all([import("../chem/reaction"), import("../chem/render")]);
  const parsed = parseReaction(code);
  const problems = parsed.errors.map((e) => `第 ${e.line} 行：${e.message}`);
  let svg = "";
  if (parsed.rows.length) {
    const r = await renderChem(reactionToSpec(parsed));
    svg = r.svg;
    problems.push(...r.warnings);
  }
  const list = problems.length ? `<ul class="render-error reaction-errors">${problems.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>` : "";
  return `<div class="reaction-svg">${svg}</div>${list}`;
}

function safeDecodeUri(s: string): string {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
}
