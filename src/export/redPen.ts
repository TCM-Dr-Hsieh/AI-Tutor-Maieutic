// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 匯出時的紅筆（SPEC §10.3）：
 * - Markdown：被標的原文包成紅色 HTML（<span style="color:#d22">），旁註寫成註腳 [^rp1]
 * - PDF：同一份標記，先放記號、算繪完再換成紅色的 HTML，旁註列在白板後面
 *
 * 原文在公式、程式碼、圖、區塊裡，或含 Markdown 符號時不包起來（會破壞格式），只在那一行（或區塊）後面加註腳編號。
 * 圖片語法、連結的網址、網址、參照式的定義裡也不包（Q77：同一個詞出現在影片檔名時，標記插進檔名會讓影片認不出來）。
 */
import { FIGURE_LINE_RE } from "../figure/svgFile";
import { markdownLayout, normalizeNewlines, parseMarkdown } from "../lib/markdown";
import { MARK_ICON, MARK_LABEL, SEVERITY_LABEL, locateActive, type Annotations, type MarkType, type RedPenMark } from "../session/annotations";

export interface RedPenNote {
  n: number;
  mark: RedPenMark;
  text: string;
}

const MD_STYLE: Record<MarkType, string> = {
  cross: "color:#d22;text-decoration:underline wavy #d22",
  underline: "color:#d22;text-decoration:underline #d22",
  strike: "color:#d22;text-decoration:line-through #d22",
  comment: "color:#d22;text-decoration:underline dotted #d22",
  suggest: "color:#d22;text-decoration:underline dotted #d22",
  check: "color:#d22",
};

/** PDF 用的記號（私用區字元，算繪後換成 HTML） */
const T = { open: "", openEnd: "", close: "", ref: "", refEnd: "" };
const TOKEN_RE = /[-]/g;

export function noteText(m: RedPenMark): string {
  const sev = m.severity ? `（${SEVERITY_LABEL[m.severity]}）` : "";
  const body = [m.comment, m.suggestion ? `可以補：${m.suggestion}` : ""].filter(Boolean).join("　");
  return `🖍 ${MARK_ICON[m.type]} ${MARK_LABEL[m.type]}${sev}${body ? `：${body}` : ""}`;
}

/**
 * 每一行屬於哪個區塊（程式碼、$$ 公式）：回傳區塊最後一行的索引；不在區塊裡是 -1。
 * 和白板顯示時同一個 markdown-it 判斷：引文、清單裡的程式碼區塊也算（只看行首的 ``` 會漏掉，紅色標記會插進程式碼裡）。
 */
function blockEnds(
  text: string,
  count: number,
): { ends: number[]; codePrefix: Map<number, string>; openFences: Map<number, { close: string; toEnd: boolean }> } {
  const ends = new Array<number>(count).fill(-1);
  const codePrefix = new Map<number, string>();
  /** 沒有結尾圍欄的程式碼區塊：區塊最後一行 → 要補的結尾圍欄，與區塊是不是延伸到文件結尾（後面只剩空行） */
  const openFences = new Map<number, { close: string; toEnd: boolean }>();
  const lines = text.split("\n");
  for (const t of parseMarkdown(text)) {
    if ((t.type !== "fence" && t.type !== "code_block" && t.type !== "math_block") || !t.map) continue;
    const end = Math.min(t.map[1], count) - 1;
    for (let k = t.map[0]; k <= end; k++) ends[k] = end;
    if (t.type === "fence") {
      // 沒有結尾圍欄的程式碼區塊（延伸到文件結尾，或在引文、清單結束的地方自己結束；Q95、Q98）：
      // 緊接在後面加東西（註腳行、文件結尾的註腳內容）之前，先在區塊最後一行後面補上結尾，不然都算進程式碼
      const contentLines = t.content === "" ? 0 : t.content.split("\n").length - (t.content.endsWith("\n") ? 1 : 0);
      const closed = t.map[1] - t.map[0] === contentLines + 2;
      if (!closed) openFences.set(end, { close: `${contPrefix(lines[t.map[0]] ?? "")}${t.markup}`, toEnd: lines.slice(end + 1).every((l) => !l.trim()) });
    }
    if (t.type === "code_block") {
      // 縮排程式碼：原文 = 外層的「> 」與縮排 + 程式碼自己的四格 + 內容。插入的行只能沿用外層的部分（Q91），不然會變成程式碼的一部分
      const raw = lines[t.map[0]] ?? "";
      const first = t.content.split("\n")[0];
      const quote = /^(?:[ \t]*>[ \t]?)*/.exec(raw)?.[0] ?? "";
      const cut = Math.max(quote.length, raw.length - first.length - 4);
      codePrefix.set(t.map[0], raw.slice(0, cut).replace(/[^>\s]/g, " "));
    }
  }
  return { ends, codePrefix, openFences };
}

/**
 * 這一行所在的引文、清單：另外插入的行要加上同樣的「> 」與縮排（清單符號換成空白），才會留在同一個區塊裡（Q86）。
 * 清單符號與引文符號可以任意順序、任意層數交錯（`- > `、`> - > `；Q100），每一層都照原本的位置保留。
 */
function contPrefix(line: string): string {
  const m = /^(?:[ \t]*(?:>[ \t]?|(?:[-+*]|\d{1,9}[.)])[ \t]+))*[ \t]*/.exec(line)?.[0] ?? "";
  return m.replace(/[^>\s]/g, " ");
}

/** 參照式的定義（[名稱]: 網址）：整行都不包 */
const DEFINITION_RE = /^ {0,3}(?:>\s*)*\[[^\]]+\]:/;

/**
 * 行內不能包起來的範圍：$...$、`...`，以及圖片語法、連結的網址、網址（markdown-it 對不回位置時的保險；
 * 對得回的由 markdownSpans 給確切位置）
 */
function protectedSpans(line: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const re of [
    /(?<![\\$])\$(?!\$)[^$\n]+?(?<!\\)\$(?!\$)/g,
    /`[^`\n]+`/g,
    /!\[[^\]\n]*\](?:\([^)\n]*\)|\[[^\]\n]*\])?/g,
    /\]\([^)\n]*\)|\]\[[^\]\n]*\]/g,
    /<[a-z][a-z0-9+.-]*:[^>\s]*>|\b[a-z][a-z0-9+.-]*:\/\/[^\s<>]+|\bwww\.[^\s<>]+/gi,
  ]) {
    for (const m of line.matchAll(re)) out.push([m.index!, m.index! + m[0].length]);
  }
  return out;
}

const SPECIAL = /[*_`$\\[\]<>|~#]/;

/**
 * 把紅筆套進白板的 Markdown。kind = "md" 產生 HTML 與註腳；"print" 產生記號（交給 printHtml 換成 HTML）。
 * 只套用目前白板上找得到的有效標記。
 */
export function applyRedPen(markdown: string, a: Annotations | undefined, kind: "md" | "print"): { markdown: string; notes: RedPenNote[] } {
  // 換行統一成 LF（和 markdown-it 一樣，位置才對得上；Q87）
  const src = normalizeNewlines(kind === "print" ? markdown.replace(TOKEN_RE, "") : markdown);
  if (!a) return { markdown: src, notes: [] };
  const shown = locateActive(a, src);
  if (!shown.length) return { markdown: src, notes: [] };
  const lines = src.split("\n");
  const starts: number[] = [];
  let pos = 0;
  for (const l of lines) {
    starts.push(pos);
    pos += l.length + 1;
  }
  const { ends, codePrefix, openFences } = blockEnds(src, lines.length);
  // 圖片（整段）、連結的網址那一段、<網址>：markdown-it 記下的確切位置，不包起來（Q77）
  const layout = markdownLayout(src);
  const exact = new Map<number, Array<[number, number]>>();
  for (const sp of layout.spans) if (sp.line >= 0) exact.set(sp.line, [...(exact.get(sp.line) ?? []), [sp.from, sp.to]]);
  /** 參照式定義的最後一行（定義可以跨行：[clip]: 下一行才寫網址；Q82）；不在定義裡是 -1 */
  const defEnd = lines.map(() => -1);
  for (const [s, e] of layout.definitions) for (let k = s; k < Math.min(e, lines.length); k++) defEnd[k] = e - 1;
  /** 表格的列（引文裡的、沒有外框 | 的都算；Q89），與分隔列（|---|---|）→ 表頭那一列 */
  const tableLine = new Set<number>();
  const headOf = new Map<number, number>();
  for (const [s, e] of layout.tables) {
    for (let k = s; k < e; k++) tableLine.add(k);
    headOf.set(s + 1, s);
  }
  /** 註腳另起一行的那幾行之後，是不是非段落的區塊（程式碼、公式、參照式定義）：後面要空一行，不然插入的那一行會吃掉後面的內容 */
  const afterBlock = new Set<number>();
  /** 插入的那一行要加的「> 」與縮排：看區塊的第一行（定義的第二行、程式碼內容本身的縮排不算） */
  const afterPrefix = new Map<number, string>();
  const wraps = new Map<number, Array<{ from: number; to: number; mark: RedPenMark; ref: string }>>();
  const lineRefs = new Map<number, string[]>();
  const afterRefs = new Map<number, string[]>();
  const notes: RedPenNote[] = [];
  const push = <T,>(m: Map<number, T[]>, k: number, v: T) => m.set(k, [...(m.get(k) ?? []), v]);

  for (const { mark, loc } of shown) {
    const hasNote = !!(mark.comment || mark.suggestion);
    let ref = "";
    if (hasNote) {
      const n = notes.length + 1;
      notes.push({ n, mark, text: noteText(mark) });
      ref = kind === "md" ? `[^rp${n}]` : `${T.ref}${n}${T.refEnd}`;
    }
    const li = loc.line - 1;
    const line = lines[li];
    if (ends[li] >= 0 || defEnd[li] >= 0 || FIGURE_LINE_RE.test(line) || DEFINITION_RE.test(line)) {
      // 區塊、圖或參照式的定義：註腳放在區塊（整個定義）的下一行，不會插進定義中間
      const at = ends[li] >= 0 ? ends[li] : defEnd[li] >= 0 ? defEnd[li] : li;
      if (ref || mark.type === "check") push(afterRefs, at, ref || "✓");
      if (ends[li] >= 0 || defEnd[li] >= 0 || DEFINITION_RE.test(line)) afterBlock.add(at);
      let first = li;
      if (ends[li] >= 0) while (first > 0 && ends[first - 1] === ends[li]) first--;
      else if (defEnd[li] >= 0) while (first > 0 && defEnd[first - 1] === defEnd[li]) first--;
      if (!afterPrefix.has(at)) afterPrefix.set(at, codePrefix.get(first) ?? contPrefix(lines[first]));
      continue;
    }
    if (headOf.has(li)) {
      // 表格的分隔列（|---|---|）：包起來會讓整張表格失效，編號放到表頭那一列（Q89）
      if (ref || mark.type === "check") push(lineRefs, headOf.get(li)!, ref || "✓");
      continue;
    }
    const from = loc.from - starts[li];
    const to = loc.to - starts[li];
    const hiddenFrom = tableLine.has(li) ? layout.tableHidden.get(li) : undefined;
    if (hiddenFrom !== undefined && to > hiddenFrom) {
      // 表格資料列多寫的欄（不顯示）：不包起來，編號放進最後一個會顯示的格子（Q97）
      if (ref || mark.type === "check") push(lineRefs, li, ref || "✓");
      continue;
    }
    const overlaps = (x: [number, number]) => from < x[1] && to > x[0];
    const taken = (wraps.get(li) ?? []).map((w) => [w.from, w.to] as [number, number]);
    const guarded = [...protectedSpans(line), ...(exact.get(li) ?? [])];
    if (!SPECIAL.test(mark.quote) && !guarded.some(overlaps) && !taken.some(overlaps)) push(wraps, li, { from, to, mark, ref });
    else if (ref || mark.type === "check") push(lineRefs, li, ref || "✓");
  }

  const out: string[] = [];
  lines.forEach((line, i) => {
    let l = line;
    const refs = lineRefs.get(i);
    // 表格的一列（markdown-it 判斷：引文裡的、沒有外框 | 的也算；Q89）：行尾的編號放進最後一個會顯示的格子（Q93：
    // 資料列多寫的欄不顯示，放在那裡編號會不見）。和紅色標記一起從右往左套，位置才不會跑掉
    const tableAt = refs?.length && tableLine.has(i) ? layout.tableInsert.get(i) : undefined;
    const edits: Array<{ from: number; to: number; text: () => string }> = (wraps.get(i) ?? []).map((w) => ({
      from: w.from,
      to: w.to,
      text: () => {
        const q = l.slice(w.from, w.to) + (w.mark.type === "check" ? " ✓" : "");
        return kind === "md" ? `<span style="${MD_STYLE[w.mark.type]}">${q}</span>${w.ref}` : `${T.open}${w.mark.type}${T.openEnd}${q}${T.close}${w.ref}`;
      },
    }));
    if (tableAt !== undefined) edits.push({ from: tableAt, to: tableAt, text: () => ` ${refs!.join("")}` });
    for (const e of edits.sort((x, y) => y.from - x.from || y.to - x.to)) l = l.slice(0, e.from) + e.text() + l.slice(e.to);
    if (refs?.length && tableAt === undefined) {
      const tail = refs.join("");
      const tr = l.trimEnd();
      const closed = tr.endsWith("|") && !tr.endsWith("\\|");
      l = tableLine.has(i) && closed ? `${tr.slice(0, -1).trimEnd()} ${tail} |` : `${l}${kind === "md" ? " " : ""}${tail}`;
    }
    out.push(l);
    const after = afterRefs.get(i);
    // 沒有結尾圍欄的程式碼區塊、緊接著要加東西：先在區塊最後一行後面補上結尾圍欄（只改匯出的檔案；Q95、Q98）
    const open = openFences.get(i);
    if (open && (after?.length || (open.toEnd && kind === "md" && notes.length))) out.push(open.close);
    if (after?.length) {
      // 和區塊在同一個引文、清單裡；程式碼、公式、參照式定義之後再空一行，後面的內容（下一個定義、分隔線 ---、縮排程式碼）照原樣另起一段（Q86）
      const prefix = afterPrefix.get(i) ?? "";
      out.push(`${prefix}🖍 ${after.join(" ")}`);
      const next = lines[i + 1];
      if (afterBlock.has(i) && next !== undefined && next.replace(/^[\s>]*/, "") !== "") out.push(prefix.trimEnd());
    }
  });
  let result = out.join("\n");
  if (kind === "md" && notes.length) result += `\n\n${notes.map((x) => `[^rp${x.n}]: ${x.text}`).join("\n")}\n`;
  return { markdown: result, notes };
}

/** PDF：把算繪後 HTML 裡的記號換成紅筆的 HTML */
export function printHtml(html: string): string {
  return html
    .replace(/(\w+)/g, (_a, type: string) => `<span class="pr-rp pr-rp-${type}">`)
    .replace(//g, "</span>")
    .replace(/(\d+)/g, (_a, n: string) => `<sup class="pr-rp-ref">${n}</sup>`);
}
