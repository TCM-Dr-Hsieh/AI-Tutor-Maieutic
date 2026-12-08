// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * PDF 的頁做成白板的內容（SPEC §11.5）：每一頁畫成圖片、轉成文字、把頁面裡的圖裁下來，做成白板的 Markdown 與圖檔。
 * 人用的「📄 插入 PDF」（PdfFlows）和家教的 insert_pdf_pages 共用同一套；放上白板（一個復原步驟）由呼叫的人做。
 *
 * 轉成文字：有 AI 時 AI 轉寫（文字層可以用就一起給 AI 參考），頁面裡的圖裁下來；
 * 沒有 AI、模型看不到圖、AI 失敗時用文字層；掃描頁又沒有 AI 時說明。
 * 停止（signal）時丟出 AbortError，做到一半的什麼都不回傳。
 */
import { photoFigure } from "../figure/imageFigure";
import { figureMarkdown, newFigurePath, type FigureFrom } from "../figure/svgFile";
import { dataUrlBytes } from "../lib/imageSize";
import { closeOpenBlocks } from "../lib/lineOps";
import type { PdfPageInfo, PythonTasks } from "../python/appTasks";
import { markdownTable } from "../python/table";
import { pdfHref, type PdfSource } from "./documents";
import type { PdfMode } from "./pageList";
import { pageCaption, pageFigure } from "./pageFigure";
import { cropDataUrl, PAGE_MAX_SIDE, type PageImage, type PdfDoc } from "./pdfDoc";
import { NoVisionError, parseTranscript, snapToImage, usableTextLayer, type TranscribeContext } from "./transcribe";

/** 沒有 AI 可以轉寫時的說明（人用的白板；家教的工具用這一輪的 AI，不會走到這裡） */
export const NO_TRANSCRIBER = "沒有 AI 可以轉寫（請先設定 AI 的金鑰並同意使用）";

export type Transcriber = (pageImage: string, ctx: TranscribeContext, signal?: AbortSignal) => Promise<string>;

export interface PageBlocksOptions {
  src: PdfSource;
  doc: PdfDoc;
  /** 要放的頁（1 起算，照這個順序） */
  pages: number[];
  mode: Exclude<PdfMode, "link">;
  /** 整理掃描頁（拉直、背景變白；只處理沒有文字層的頁，要 Python） */
  clean: boolean;
  createdBy: "student" | "agent";
  /** 某一頁的文字層（掃描頁、讀不到時 null） */
  pageText(path: string, page: number): Promise<string | null>;
  /** 原檔（pdfplumber 讀表格用） */
  bytes(path: string): Promise<Uint8Array>;
  /** Python 的輔助（pdfplumber、整理掃描頁）；這個環境不能用 Python 時沒有 */
  tasks?: Pick<PythonTasks, "pdfPage" | "cleanScan"> | null;
  /** 這一頁的 AI 轉寫（每一頁照當下的判斷：中途撤回同意、接上 AI 都照新的）；沒有時用文字層 */
  transcriber?(): Transcriber | undefined;
  signal: AbortSignal;
  /** 做到哪裡：第幾頁（0 起算，照 pages 的順序）、在做什麼（例如「第 3 頁：轉成文字」） */
  progress?(done: number, label: string): void;
}

export interface PageBlocks {
  /** 新的圖檔（頁面、裁下來的圖） */
  figures: Array<{ path: string; svg: string }>;
  /** 每一頁一段白板的 Markdown（照 pages 的順序；放上白板時用空行接起來） */
  blocks: string[];
  /** 要告訴使用者的事（某一頁沒有整理、改用文字層、沒有轉成文字…） */
  notes: string[];
}

/** 白板連結的文字：檔名裡的 Markdown 符號跳脫 */
export function linkText(name: string): string {
  return name.replace(/[\\`*_~[\]!<>&$|]/g, (c) => `\\${c}`);
}

/** 只放原檔連結 */
export function pdfLinkMarkdown(src: Pick<PdfSource, "path" | "name">): string {
  return `[📄 ${linkText(src.name)}](${pdfHref(src.path)})`;
}

function throwIfStopped(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason ?? new DOMException("已停止", "AbortError");
}

/** 選好的頁做成白板的內容（圖檔、每頁一段 Markdown、說明） */
export async function buildPageBlocks(o: PageBlocksOptions): Promise<PageBlocks> {
  const { src, doc, mode, signal } = o;
  const figures: PageBlocks["figures"] = [];
  const blocks: string[] = [];
  const notes: string[] = [];
  const blank = (n: number) => !!src.blankPages?.includes(n);
  let pdfBytes: Uint8Array | null = null;
  for (const [i, n] of o.pages.entries()) {
    throwIfStopped(signal);
    o.progress?.(i, `第 ${n} 頁：畫成圖片`);
    let img: PageImage = await doc.render(n, PAGE_MAX_SIDE);
    /** 整理過：記下拉直的角度（裁下的圖的範圍是相對於整理過的頁，重新裁切時要重做同一個版本） */
    let clean: { angle: number } | undefined;
    if (o.clean && blank(n) && o.tasks) {
      o.progress?.(i, `第 ${n} 頁：整理掃描頁`);
      try {
        const r = await o.tasks.cleanScan(dataUrlBytes(img.dataUrl), signal);
        img = r;
        clean = { angle: r.angle };
      } catch (e) {
        throwIfStopped(signal);
        notes.push(`第 ${n} 頁沒有整理（${(e as Error).message}），用原本的頁面。`);
      }
    }
    const from: FigureFrom = { kind: "pdf", path: src.path, page: n, name: src.name, ...(clean ? { clean } : {}) };
    const caption = pageCaption(src.name, n);
    const out: string[] = [];
    if (mode === "page" || mode === "page-text") {
      const path = newFigurePath("img");
      figures.push({ path, svg: pageFigure({ href: img.dataUrl, width: img.width, height: img.height }, { caption, from, createdBy: o.createdBy }) });
      out.push(figureMarkdown(path, caption));
    }
    if (mode === "text" || mode === "page-text") {
      // 數位頁：pdfplumber 讀表格與圖片的確切位置（給 AI 參考、裁圖用）
      let info: PdfPageInfo | null = null;
      if (o.tasks && !blank(n)) {
        o.progress?.(i, `第 ${n} 頁：讀 PDF 的表格`);
        try {
          pdfBytes ??= await o.bytes(src.path);
          info = await o.tasks.pdfPage(pdfBytes, n, signal);
        } catch (e) {
          throwIfStopped(signal);
          notes.push(`第 ${n} 頁：沒有讀到 PDF 裡的表格（${(e as Error).message}），轉寫照常。`);
        }
      }
      o.progress?.(i, `第 ${n} 頁：轉成文字`);
      const text = await pageMarkdown(o, from, img, figures, notes, info);
      throwIfStopped(signal);
      out.push(`[📄 ${linkText(src.name)} 第 ${n} 頁](${pdfHref(src.path, n)})\n\n${text}`);
    }
    // 每一頁自己收尾：一頁的 $$、``` 沒收尾，不會影響後面的頁，也不會讓整批放不上白板
    blocks.push(closeOpenBlocks(out.join("\n\n")));
  }
  throwIfStopped(signal);
  return { figures, blocks, notes };
}

/**
 * 一頁轉成 Markdown：有 AI 時 AI 轉寫（文字層可以用就一起給 AI 參考），頁面裡的圖裁下來；
 * 沒有 AI、模型看不到圖、AI 失敗時用文字層；掃描頁又沒有 AI 時說明
 */
async function pageMarkdown(o: PageBlocksOptions, page: FigureFrom, img: PageImage, figures: PageBlocks["figures"], notes: string[], info: PdfPageInfo | null): Promise<string> {
  const { src, signal } = o;
  const n = page.page ?? 1;
  const layer = await o.pageText(src.path, n).catch(() => null);
  const tables = (info?.tables ?? []).map((t) => markdownTable(t.rows[0], t.rows.slice(1)));
  let failure = "";
  const transcribe = o.transcriber?.();
  if (transcribe) {
    try {
      const md = await transcribe(img.dataUrl, { name: src.name, page: n, textLayer: layer, tables, images: info?.images }, signal);
      const parts: string[] = [];
      // 這一頁裁下來的圖：整頁都做好才算數（裁到一半失敗、改用文字層時，已經裁好的也不留；另一個 AI 複查 P3）
      const cuts: PageBlocks["figures"] = [];
      for (const part of parseTranscript(md)) {
        if (part.type === "text") {
          parts.push(part.text);
          continue;
        }
        // PDF 記錄的圖片位置比 AI 估的準：重疊時用確切的範圍
        const box = snapToImage(part.box, info?.images);
        const cut = await cropDataUrl(img.dataUrl, img, box, 1600);
        const path = newFigurePath("img");
        const from: FigureFrom = { ...page, box };
        cuts.push({ path, svg: photoFigure(cut.dataUrl, { width: cut.width, height: cut.height }, { origin: "import", caption: part.caption, from, createdBy: o.createdBy, pdfPages: true }) });
        parts.push(figureMarkdown(path, part.caption));
      }
      figures.push(...cuts);
      return parts.join("\n\n");
    } catch (e) {
      throwIfStopped(signal);
      failure = e instanceof NoVisionError ? e.message : `AI 轉寫失敗（${(e as Error).message}）`;
    }
  }
  const text = usableTextLayer(layer) ?? layer?.trim();
  if (text) {
    if (failure) notes.push(`第 ${n} 頁：${failure}，改用 PDF 的文字層（公式、表格可能要自己整理）。`);
    // pdfplumber 讀出的表格接在後面（文字層的表格順序常常亂掉）
    return tables.length ? `${text}\n\n${tables.map((t, k) => `**表 ${k + 1}**\n\n${t}`).join("\n\n")}` : text;
  }
  const why = failure || NO_TRANSCRIBER;
  notes.push(`第 ${n} 頁沒有文字層（可能是掃描頁），${why}，沒有轉成文字。`);
  return `（第 ${n} 頁沒有轉成文字：${why}）`;
}
