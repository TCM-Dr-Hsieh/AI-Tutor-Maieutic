// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 把附上的文件轉成文字（SPEC §12.6）。markitdown 是 Python，放不進 App，所以用可以在 App 裡執行的開源套件，
 * 做法相同：都轉成 Markdown。
 *
 * - PDF：pdf.js（逐頁的文字；沒有文字的頁標示出來，AI 可以把那一頁轉成圖片直接看）
 * - Word（.docx）：mammoth 轉成 HTML，再轉成 Markdown（保留標題、清單、表格）；內嵌的圖片另存
 * - Excel（.xlsx、.xls、.csv、.ods）：SheetJS，每個工作表轉成表格
 * - txt、md：直接讀（不是 UTF-8 時改用 Big5）
 */
import type { DocText } from "./types";

/** Word／文字檔超過這個字數時分段（依標題；沒有標題就依段落） */
const SECTION_CHARS = 3000;

// ---------------------------------------------------------------------------
// 文字檔
// ---------------------------------------------------------------------------

export function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
  } catch {
    try {
      return new TextDecoder("big5").decode(bytes);
    } catch {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }
}

/** 依 Markdown 標題分段；沒有標題時依段落切成約 3000 字一段 */
export function splitSections(text: string): Array<{ title: string; text: string }> {
  const clean = text.replace(/\r\n?/g, "\n").trim();
  if (!clean) return [{ title: "全文", text: "" }];
  if (clean.length <= SECTION_CHARS) return [{ title: firstHeading(clean) ?? "全文", text: clean }];
  const out: Array<{ title: string; text: string }> = [];
  let cur: string[] = [];
  let title = "";
  const push = () => {
    const body = cur.join("\n").trim();
    if (body) out.push({ title: title || firstLine(body), text: body });
    cur = [];
  };
  let inFence = false;
  for (const line of clean.split("\n")) {
    if (/^(`{3,}|~{3,})/.test(line.trim())) inFence = !inFence;
    const h = !inFence && /^#{1,3}\s+(.+)/.exec(line);
    if (h && cur.join("\n").trim()) {
      push();
      title = h[1].trim();
    } else if (h) title = h[1].trim();
    cur.push(line);
    // 很長又沒有標題：在段落之間切開
    if (!h && line.trim() === "" && cur.join("\n").length > SECTION_CHARS) {
      push();
      title = "";
    }
  }
  push();
  return out.length ? out : [{ title: "全文", text: clean }];
}

function firstHeading(text: string): string | undefined {
  return /^#{1,6}\s+(.+)$/m.exec(text)?.[1]?.trim();
}
function firstLine(text: string): string {
  return text.split("\n").find((l) => l.trim())?.trim().slice(0, 40) ?? "";
}

// ---------------------------------------------------------------------------
// Word：mammoth 的 HTML → Markdown
// ---------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };
const unescape = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ENTITIES[e]).replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)));

/** mammoth 產生的 HTML 很單純（h1～h6、p、ul/ol/li、table、strong、em、a、img、br），轉成 Markdown */
export function htmlToMarkdown(html: string): string {
  const inline = (s: string) =>
    unescape(
      s
        .replace(/<br\s*\/?>/g, "  \n")
        .replace(/<(strong|b)>([\s\S]*?)<\/\1>/g, "**$2**")
        .replace(/<(em|i)>([\s\S]*?)<\/\1>/g, "*$2*")
        .replace(/<img\b([^>]*)>/g, (_, attrs: string) => `![${/\balt="([^"]*)"/.exec(attrs)?.[1] ?? ""}](${/\bsrc="([^"]*)"/.exec(attrs)?.[1] ?? ""})`)
        .replace(/<a\b[^>]*?href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (_, href: string, text: string) => (href.startsWith("#") ? text : `[${text}](${href})`))
        .replace(/<\/?[a-z][^>]*>/g, ""),
    ).trim();
  const out: string[] = [];
  const list: Array<"ul" | "ol"> = [];
  const counters: number[] = [];
  const re = /<(\/?)(h[1-6]|p|ul|ol|li|table)\b[^>]*>/g;
  let pos = 0;
  let m: RegExpExecArray | null;
  let pending = "";
  while ((m = re.exec(html))) {
    const [tag, close, name] = m;
    pending += html.slice(pos, m.index);
    pos = m.index + tag.length;
    if (name === "table" && !close) {
      const end = html.indexOf("</table>", pos);
      const body = end < 0 ? html.slice(pos) : html.slice(pos, end);
      out.push(tableToMarkdown(body, inline));
      pos = end < 0 ? html.length : end + "</table>".length;
      re.lastIndex = pos;
      pending = "";
      continue;
    }
    if (name === "ul" || name === "ol") {
      if (!close) {
        list.push(name);
        counters.push(0);
      } else {
        list.pop();
        counters.pop();
        if (!list.length) out.push("");
      }
      pending = "";
      continue;
    }
    if (!close) {
      pending = "";
      continue;
    }
    const text = inline(pending);
    pending = "";
    if (!text) continue;
    if (name.startsWith("h")) out.push("", `${"#".repeat(Number(name[1]))} ${text}`, "");
    else if (name === "li") {
      const depth = list.length - 1;
      const kind = list[depth] ?? "ul";
      counters[depth] = (counters[depth] ?? 0) + 1;
      out.push(`${"  ".repeat(Math.max(0, depth))}${kind === "ol" ? `${counters[depth]}.` : "-"} ${text}`);
    } else if (list.length) out.push(`${"  ".repeat(list.length)}${text}`);
    else out.push(text, "");
  }
  const rest = inline(pending + html.slice(pos));
  if (rest) out.push(rest);
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function tableToMarkdown(body: string, inline: (s: string) => string): string {
  const rows = [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((r) => [...r[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => inline(c[1].replace(/<\/p>\s*<p\b[^>]*>/g, "<br />")).replace(/\|/g, "\\|").replace(/\n+/g, " ")));
  return markdownTable(rows);
}

/** 二維陣列 → Markdown 表格（第一列當表頭） */
export function markdownTable(rows: string[][]): string {
  const cols = Math.max(0, ...rows.map((r) => r.length));
  if (!rows.length || !cols) return "";
  const pad = (r: string[]) => Array.from({ length: cols }, (_, i) => r[i] ?? "");
  const [head, ...rest] = rows.map(pad);
  return ["", `| ${head.join(" | ")} |`, `|${" --- |".repeat(cols)}`, ...rest.map((r) => `| ${r.join(" | ")} |`), ""].join("\n");
}

export interface DocxImage {
  base64: string;
  mime: string;
}

/** Word → 文字與內嵌圖片（圖片在文字裡標成「[圖 n]」） */
export async function extractDocx(bytes: Uint8Array): Promise<{ text: string; images: DocxImage[] }> {
  const mammoth = (await import("mammoth")).default;
  const images: DocxImage[] = [];
  const result = await mammoth.convertToHtml(
    // 瀏覽器版讀 arrayBuffer、Node 版讀 buffer
    { arrayBuffer: bytes.slice().buffer, buffer: bytes } as unknown as { arrayBuffer: ArrayBuffer },
    {
      convertImage: mammoth.images.imgElement(async (image) => {
        images.push({ base64: await image.read("base64"), mime: image.contentType || "image/png" });
        return { src: `#img-${images.length}`, alt: `圖 ${images.length}` };
      }),
    },
  );
  const text = htmlToMarkdown(result.value).replace(/!\[圖 (\d+)\]\(#img-\d+\)/g, "[圖 $1]");
  return { text, images };
}

// ---------------------------------------------------------------------------
// 試算表
// ---------------------------------------------------------------------------

export async function extractSheet(bytes: Uint8Array): Promise<Array<{ title: string; text: string }>> {
  const XLSX = await import("xlsx");
  const book = XLSX.read(bytes, { type: "array", cellDates: true });
  return book.SheetNames.map((name) => {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name], { header: 1, raw: false, defval: "", blankrows: false }) as unknown[][];
    // 去掉右邊整欄空白
    let cols = 0;
    for (const r of rows) for (let i = r.length - 1; i >= 0; i--) if (String(r[i] ?? "").trim()) {
      cols = Math.max(cols, i + 1);
      break;
    }
    const cells = rows.map((r) => Array.from({ length: cols }, (_, i) => String(r[i] ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim()));
    return { title: name, text: cells.length ? markdownTable(cells).trim() : "（空白工作表）" };
  });
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

/** pdf.js 需要的字型對照檔與 wasm（vite.config.ts 的 pdfjsAssets 外掛提供）；Node 測試時從 node_modules 讀 */
type PdfJs = typeof import("pdfjs-dist");
let pdfjsReady: Promise<PdfJs> | null = null;
function loadPdfjs(): Promise<PdfJs> {
  pdfjsReady ??= (async () => {
    if (typeof window === "undefined") return (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfJs;
    const pdfjs = await import("pdfjs-dist");
    const worker = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
    pdfjs.GlobalWorkerOptions.workerSrc = worker;
    return pdfjs;
  })();
  return pdfjsReady;
}

function pdfAssetOptions(): Record<string, unknown> {
  // Node（單元測試）：只測英文的 PDF，不需要字型對照檔
  if (typeof window === "undefined") return { isEvalSupported: false };
  const base = new URL("pdfjs/", window.location.href).href;
  return { cMapUrl: `${base}cmaps/`, cMapPacked: true, standardFontDataUrl: `${base}standard_fonts/`, wasmUrl: `${base}wasm/`, isEvalSupported: false };
}

export async function openPdf(bytes: Uint8Array) {
  const pdfjs = await loadPdfjs();
  // pdf.js 會把資料轉交給 worker（原本的陣列會被清空），所以給一份複本
  const task = pdfjs.getDocument({ data: bytes.slice(), ...pdfAssetOptions() } as Parameters<PdfJs["getDocument"]>[0]);
  const doc = await task.promise;
  return Object.assign(doc, { close: () => task.destroy() });
}

/**
 * 有些中文字型（例如微軟正黑體）在 PDF 裡把字對應到長得一樣的「康熙部首」或相容字（⽣、⾎ 而不是 生、血），
 * 搜尋與比對都會失敗。只把這幾個範圍轉成一般的字，不動全形標點。
 */
export function fixCjkLookalikes(text: string): string {
  return text.replace(/[⺀-⿟豈-﫿]/g, (c) => c.normalize("NFKC"));
}

export async function extractPdf(bytes: Uint8Array): Promise<{ parts: Array<{ title: string; text: string }>; blankPages: number[] }> {
  const doc = await openPdf(bytes);
  try {
    const parts: Array<{ title: string; text: string }> = [];
    const blankPages: number[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      let text = "";
      for (const it of tc.items as Array<{ str?: string; hasEOL?: boolean }>) {
        if (typeof it.str !== "string") continue;
        text += it.str + (it.hasEOL ? "\n" : "");
      }
      text = fixCjkLookalikes(text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim());
      if (text.replace(/\s/g, "").length < 5) blankPages.push(i);
      parts.push({ title: `第 ${i} 頁`, text });
      page.cleanup();
    }
    return { parts, blankPages };
  } finally {
    await doc.close();
  }
}

/** PDF 的某一頁 → PNG（長邊最多 maxSide 像素）；只能在瀏覽器裡用 */
export async function renderPdfPage(bytes: Uint8Array, pageNo: number, maxSide = 1600): Promise<{ dataUrl: string; pages: number }> {
  const doc = await openPdf(bytes);
  try {
    if (pageNo < 1 || pageNo > doc.numPages) throw new Error(`這份 PDF 只有 ${doc.numPages} 頁`);
    const page = await doc.getPage(pageNo);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(3, maxSide / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: ctx, viewport } as Parameters<typeof page.render>[0]).promise;
    return { dataUrl: canvas.toDataURL("image/png"), pages: doc.numPages };
  } finally {
    await doc.close();
  }
}

// ---------------------------------------------------------------------------
// 依種類轉換
// ---------------------------------------------------------------------------

export async function extractDocument(kind: "pdf" | "docx" | "sheet" | "text", bytes: Uint8Array): Promise<{ doc: Omit<DocText, "images">; docxImages: DocxImage[] }> {
  if (kind === "pdf") {
    const { parts, blankPages } = await extractPdf(bytes);
    return { doc: { format: "pdf", parts, blankPages }, docxImages: [] };
  }
  if (kind === "docx") {
    const { text, images } = await extractDocx(bytes);
    return { doc: { format: "docx", parts: splitSections(text) }, docxImages: images };
  }
  if (kind === "sheet") return { doc: { format: "sheet", parts: await extractSheet(bytes) }, docxImages: [] };
  return { doc: { format: "text", parts: splitSections(decodeText(bytes)) }, docxImages: [] };
}
