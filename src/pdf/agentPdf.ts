// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 家教的 insert_pdf_pages（SPEC §11.5）：打開 AI 讀得到的 PDF（虛擬檔案系統的路徑），用和「📄 插入 PDF」同一套做成白板的內容。
 *
 * - 這一刷的對話附件、插入過的 PDF（/this/attachments、/this/documents）直接用。
 * - 別處的 PDF（快速學習的共用資源、其他筆記、學習包）複製一份到這裡的 documents/（同一份只存一次）：
 *   白板上「📄 第 3 頁」的連結、✂ 重新裁切只認這個資料夾裡的 PDF。
 * - 做的時候 progress 回報「插入 PDF（5／20）第 12 頁：轉成文字…」，做完（成功、失敗、停止）回報 null。
 */
import type { PdfPagesAccess } from "../agent/tools";
import type { Vfs } from "../agent/vfs";
import type { WhiteboardPdf } from "./boardPdf";
import type { PdfSource } from "./documents";
import { buildPageBlocks, pdfLinkMarkdown, type Transcriber } from "./pageBlocks";
import { openPdfDoc } from "./pdfDoc";

function throwIfStopped(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason ?? new DOMException("已停止", "AbortError");
}

export function agentPdfPages(o: {
  pdf: WhiteboardPdf;
  vfs: Pick<Vfs, "file">;
  /** 這一輪的 AI 轉寫；沒有時用文字層 */
  transcribe?: Transcriber;
  /** 這一輪的停止 */
  signal: AbortSignal;
  progress?(label: string | null): void;
}): PdfPagesAccess {
  return {
    async open(source) {
      const f = await o.vfs.file(source);
      if (!f) throw new Error(`找不到 ${source}。用 list 看有哪些檔案。`);
      if (!/\.pdf$/i.test(f.path) || !f.bytes) throw new Error(`${f.path} 不是 PDF。`);
      let src: PdfSource | undefined;
      if (f.local) src = (await o.pdf.sources()).find((s) => s.path === f.local);
      if (!src) {
        const name = f.path.split("/").pop() || "講義.pdf";
        // 大的 PDF 複製、抽文字要一下子：對話裡顯示在做什麼（不能中途停下，複製完再看有沒有按停止）
        o.progress?.(`插入 PDF：複製「${name}」…`);
        try {
          const bytes = await f.bytes();
          // 讀檔的時候按了停止：不開始複製（另一個 AI 複查 P3）
          throwIfStopped(o.signal);
          src = await o.pdf.importFile(new File([bytes as BlobPart], name, { type: "application/pdf" }));
        } finally {
          o.progress?.(null);
        }
        throwIfStopped(o.signal);
      }
      const s = src;
      const doc = await openPdfDoc(await o.pdf.bytes(s.path));
      return {
        name: s.name,
        pages: doc.pages,
        link: pdfLinkMarkdown(s),
        async build(pages, mode, clean) {
          let at = { done: 0, label: "" };
          const show = (extra = "") => o.progress?.(`插入 PDF（${at.done + 1}／${pages.length}）${at.label}${extra}…`);
          // Python 的輔助：下載、啟動的進度也顯示出來
          const tasks = o.pdf.tasks?.((st) => st && show(`（${st}）`));
          try {
            return await buildPageBlocks({
              src: s,
              doc,
              pages,
              mode,
              clean,
              createdBy: "agent",
              pageText: (path, n) => o.pdf.pageText(path, n),
              bytes: (path) => o.pdf.bytes(path),
              tasks,
              transcriber: () => o.transcribe,
              signal: o.signal,
              progress: (done, label) => {
                at = { done, label };
                show();
              },
            });
          } finally {
            o.progress?.(null);
          }
        },
        close: () => doc.close(),
      };
    },
  };
}
