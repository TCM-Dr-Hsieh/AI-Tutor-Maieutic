/**
 * 匯出時的紅筆（SPEC §10.3）：
 * - Markdown：被標的原文包成紅色 HTML（<span style="color:#d22">），旁註寫成註腳 [^rp1]
 * - PDF：同一份標記，先放記號、算繪完再換成紅色的 HTML，旁註列在白板後面
 *
 * 原文在公式、程式碼、圖、區塊裡，或含 Markdown 符號時不包起來（會破壞格式），只在那一行（或區塊）後面加註腳編號。
 */
import { FIGURE_LINE_RE } from "../figure/svgFile";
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

/** 每一行屬於哪個區塊（``` 圍欄、多行 $$）：回傳區塊最後一行的索引；不在區塊裡是 -1 */
function blockEnds(lines: string[]): number[] {
  const ends = lines.map(() => -1);
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    const fence = /^(`{3,}|~{3,})/.exec(t);
    let j = -1;
    if (fence) {
      j = i + 1;
      while (j < lines.length && !lines[j].trim().startsWith(fence[1])) j++;
    } else if (t === "$$") {
      j = i + 1;
      while (j < lines.length && !lines[j].trim().endsWith("$$")) j++;
    } else continue;
    if (j >= lines.length) j = lines.length - 1;
    for (let k = i; k <= j; k++) ends[k] = j;
    i = j;
  }
  return ends;
}

/** 行內不能包起來的範圍：$...$、`...` */
function protectedSpans(line: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const re of [/(?<![\\$])\$(?!\$)[^$\n]+?(?<!\\)\$(?!\$)/g, /`[^`\n]+`/g]) {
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
  const src = kind === "print" ? markdown.replace(TOKEN_RE, "") : markdown;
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
  const ends = blockEnds(lines);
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
    if (ends[li] >= 0 || FIGURE_LINE_RE.test(line)) {
      // 區塊或圖：註腳放在區塊下一行
      if (ref || mark.type === "check") push(afterRefs, ends[li] >= 0 ? ends[li] : li, ref || "✓");
      continue;
    }
    const from = loc.from - starts[li];
    const to = loc.to - starts[li];
    const overlaps = (x: [number, number]) => from < x[1] && to > x[0];
    const taken = (wraps.get(li) ?? []).map((w) => [w.from, w.to] as [number, number]);
    if (!SPECIAL.test(mark.quote) && !protectedSpans(line).some(overlaps) && !taken.some(overlaps)) push(wraps, li, { from, to, mark, ref });
    else if (ref || mark.type === "check") push(lineRefs, li, ref || "✓");
  }

  const out: string[] = [];
  lines.forEach((line, i) => {
    let l = line;
    for (const w of (wraps.get(i) ?? []).sort((x, y) => y.from - x.from)) {
      const q = l.slice(w.from, w.to) + (w.mark.type === "check" ? " ✓" : "");
      const wrapped = kind === "md" ? `<span style="${MD_STYLE[w.mark.type]}">${q}</span>${w.ref}` : `${T.open}${w.mark.type}${T.openEnd}${q}${T.close}${w.ref}`;
      l = l.slice(0, w.from) + wrapped + l.slice(w.to);
    }
    const refs = lineRefs.get(i);
    if (refs?.length) {
      const tail = refs.join("");
      // 表格的一列：放在最後一個 | 之前（放在後面會被當成多出來的欄位丟掉）
      const tr = l.trimEnd();
      l = tr.startsWith("|") && tr.endsWith("|") && tr.length > 1 ? `${tr.slice(0, -1).trimEnd()} ${tail} |` : `${l}${kind === "md" ? " " : ""}${tail}`;
    }
    out.push(l);
    const after = afterRefs.get(i);
    if (after?.length) out.push(`🖍 ${after.join(" ")}`);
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
