// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板一鍵複製（SPEC §11，2026-11-25 定案）：複製整份白板，給人貼到別的地方（AI 不需要，它本來就讀得到白板）。
 *
 * - Markdown：原文照舊（含 **、## 這類符號），只把圖片、影片、PDF 換成一行說明（「〔圖：說明〕」），
 *   貼到別處還看得出那裡原本有東西。
 * - 純文字：標題、粗體只留文字；連結寫成「文字（網址）」；清單保留項目符號或編號；數學式留 LaTeX 原文（去掉 $）；表格轉成 Tab 分隔
 *   （貼到 Excel、Word 會變成表格）；程式碼留原文；圖片、影片、PDF 一樣換成說明。紅筆標記不複製（本來就不在白板原文裡）。
 * 規則照 markdown-it（和閱讀模式一樣），不用正規式猜。
 */
import type { Token } from "markdown-it";
import { markdownSpans, normalizeNewlines, parseMarkdown } from "./markdown";
import { videoRefOf } from "../figure/video";
import { parseInteractiveRef } from "../interactive/paths";
import { parsePdfHref } from "../pdf/documents";

const safeDecode = (s: string) => {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
};
const fileName = (p: string) => p.split(/[?#]/)[0].split("/").pop() || p;

/** 圖片 token（含影片）→ 一行說明 */
function imageNote(t: Token): string {
  const raw = safeDecode(String(t.attrGet("src") ?? ""));
  const title = t.attrGet("title");
  // 跨行的說明併成一行（換上去的是一行說明）
  const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ").trim();
  const video = videoRefOf(raw, title == null ? null : String(title), t.content);
  if (video) return `〔影片：${oneLine(video.caption ?? "") || (video.online ? video.src : fileName(video.src))}〕`;
  // 白板裡的互動網頁（SPEC §9.3）
  if (parseInteractiveRef(raw)) return `〔互動模擬：${oneLine(t.content ?? "") || fileName(raw)}〕`;
  return `〔圖：${oneLine(t.content ?? "") || fileName(raw)}〕`;
}

/** 連到 PDF 的連結 → 一行說明（連結文字或檔名）；其他連結 null */
function pdfNote(href: string, text: string): string | null {
  const pdf = parsePdfHref(safeDecode(href));
  if (!pdf) return null;
  return `〔PDF：${text.trim() || fileName(pdf.path)}〕`;
}

/** 連結文字（inline 的 children 從 link_open 到對應的 link_close） */
function linkText(children: Token[], open: number): { text: string; close: number } {
  let depth = 0;
  let text = "";
  for (let i = open; i < children.length; i++) {
    const c = children[i];
    if (c.type === "link_open") depth++;
    else if (c.type === "link_close" && --depth === 0) return { text, close: i };
    else if (c.type === "image") text += c.content;
    else if (c.type !== "link_open") text += c.content ?? "";
  }
  return { text, close: children.length - 1 };
}

/** 連結文字的原文（例如 `![封面圖](figures/cover.svg)`）→ 純文字：圖片用它的說明（複查：原本把原文整段放進說明） */
function labelPlain(raw: string): string {
  let out = "";
  for (const t of parseMarkdown(raw)) {
    for (const c of t.children ?? []) {
      if (c.type === "softbreak" || c.type === "hardbreak") out += " ";
      else if (c.type === "text" || c.type === "text_special" || c.type === "code_inline" || c.type === "math_inline" || c.type === "image") out += c.content;
    }
  }
  return out;
}

/**
 * 複製 Markdown：原文照舊，圖片、影片、PDF 換成說明。用整段在原文的位置（`abs`）換，跨行的圖片、連結也換得到（複查）；
 * 換的時候中間各行開頭的引文符號、縮排一起換掉（換成一行說明）
 */
export function boardMarkdownForCopy(source: string): string {
  const text = normalizeNewlines(source);
  const edits: Array<{ from: number; to: number; insert: string }> = [];
  for (const s of markdownSpans(text)) {
    if (!s.abs) continue;
    const [from, to] = s.abs;
    let insert: string | null = null;
    if (s.kind === "image") insert = imageNote(s.token);
    else if (s.kind === "link") {
      // 連結文字：「[」之後到標籤結尾的「]」之前（網址在下一行時也取得到；第二輪複查：原本變成檔名）
      const labelEnd = s.labelAbs ?? -1;
      insert = pdfNote(String(s.token.attrGet("href") ?? ""), labelEnd > from ? labelPlain(text.slice(from + 1, labelEnd)) : "");
    }
    if (insert === null) continue;
    edits.push({ from, to, insert: s.inTable ? insert.replace(/\|/g, "\\|") : insert });
  }
  // 圖片在連結裡（[![圖](a.svg)](b.pdf)）：外面那個蓋過裡面的，只換外面；從後面換回來，前面的位置才不會跑掉
  const outer = edits.filter((e) => !edits.some((o) => o !== e && o.from <= e.from && e.to <= o.to && (o.from < e.from || e.to < o.to)));
  let out = text;
  for (const e of outer.sort((a, b) => b.from - a.from)) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  return out;
}

/** inline 的 children → 純文字 */
function inlinePlain(children: Token[]): string {
  let out = "";
  for (let i = 0; i < children.length; i++) {
    const c = children[i];
    switch (c.type) {
      case "text":
      case "text_special":
      case "code_inline":
      case "math_inline":
      case "math_display_inline":
        out += c.content;
        break;
      case "softbreak":
      case "hardbreak":
        out += "\n";
        break;
      case "image":
        out += imageNote(c);
        break;
      case "link_open": {
        const { text, close } = linkText(children, i);
        const href = String(c.attrGet("href") ?? "");
        const note = pdfNote(href, text);
        if (note) {
          out += note;
          i = close;
        } else {
          // 一般連結：文字後面附上網址（貼到別處還點得到）；自動轉成連結的網址本身就是文字
          const bare = (s: string) => s.trim().replace(/^mailto:/i, "");
          const url = bare(safeDecode(href));
          out += inlinePlain(children.slice(i + 1, close)) + (url && url !== bare(text) ? `（${url}）` : "");
          i = close;
        }
        break;
      }
      default:
        // 粗體、斜體、刪除線、連結結尾等記號：只留文字
        break;
    }
  }
  return out;
}

/** 複製純文字：Markdown 的效果拿掉，只留文字 */
export function boardPlainText(source: string): string {
  const tokens = parseMarkdown(normalizeNewlines(source));
  /** 每一塊文字；清單裡相鄰的項目用一個換行接起來，其他的空一行 */
  const blocks: Array<{ text: string; list: boolean }> = [];
  /** 清單的巢狀：每一層是項目符號（null）或下一個編號 */
  const lists: Array<number | null> = [];
  let prefix = "";
  let table: string[][] | null = null;
  let row: string[] | null = null;
  const push = (text: string) => blocks.push({ text, list: lists.length > 0 });
  for (const t of tokens) {
    switch (t.type) {
      case "bullet_list_open":
        lists.push(null);
        break;
      case "ordered_list_open":
        lists.push(Number(t.attrGet("start") ?? 1) || 1);
        break;
      case "bullet_list_close":
      case "ordered_list_close":
        lists.pop();
        break;
      case "list_item_open": {
        const depth = lists.length - 1;
        const n = lists[depth];
        prefix = `${"  ".repeat(Math.max(0, depth))}${n === null ? "•" : `${n}.`} `;
        if (n !== null) lists[depth] = n + 1;
        break;
      }
      case "table_open":
        table = [];
        break;
      case "tr_open":
        row = [];
        break;
      case "tr_close":
        if (table && row) table.push(row);
        row = null;
        break;
      case "table_close":
        if (table) push(table.map((r) => r.join("\t")).join("\n"));
        table = null;
        break;
      case "inline": {
        const text = inlinePlain(t.children ?? []);
        if (row) row.push(text.replace(/\n/g, " "));
        else {
          // 清單項目的第一段接在符號後面；之後的段落縮排對齊
          const indent = " ".repeat(prefix.length);
          push(prefix + text.replace(/\n/g, `\n${indent}`));
          prefix = "";
        }
        break;
      }
      case "fence":
      case "code_block":
        push(t.content.replace(/\n$/, ""));
        break;
      case "math_block":
        push(t.content.trim());
        break;
      case "hr":
        push("———");
        break;
      default:
        break;
    }
  }
  return blocks
    .map((b, i) => (i === 0 ? "" : b.list && blocks[i - 1].list ? "\n" : "\n\n") + b.text)
    .join("")
    .trim();
}
