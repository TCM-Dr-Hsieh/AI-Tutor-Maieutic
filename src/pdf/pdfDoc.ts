// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 在瀏覽器裡把 PDF 的頁面畫成圖片（SPEC §11.5）：打開一次、畫很多頁（縮圖、插入白板的整頁、裁切用的整頁）。
 * 只能在瀏覽器裡用（canvas）。
 */
import { openPdf } from "../attach/extract";

/** 插入白板的頁面：長邊 2000 px（手寫時放大才看得清楚），JPEG */
export const PAGE_MAX_SIDE = 2000;
export const PAGE_QUALITY = 0.85;
/** 選頁用的縮圖 */
export const THUMB_MAX_SIDE = 220;

export interface PageImage {
  dataUrl: string;
  width: number;
  height: number;
}

export interface PdfDoc {
  pages: number;
  /** 畫一頁（1 起算）：長邊最多 maxSide 像素 */
  render(page: number, maxSide?: number, opts?: { type?: "image/jpeg" | "image/png"; quality?: number }): Promise<PageImage>;
  close(): Promise<void>;
}

export async function openPdfDoc(bytes: Uint8Array): Promise<PdfDoc> {
  const doc = await openPdf(bytes);
  let closed = false;
  return {
    pages: doc.numPages,
    async render(pageNo, maxSide = PAGE_MAX_SIDE, opts = {}) {
      if (closed) throw new Error("PDF 已經關閉");
      if (pageNo < 1 || pageNo > doc.numPages) throw new Error(`這份 PDF 只有 ${doc.numPages} 頁`);
      const page = await doc.getPage(pageNo);
      try {
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(4, maxSide / Math.max(base.width, base.height));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: ctx, viewport } as Parameters<typeof page.render>[0]).promise;
        const type = opts.type ?? "image/jpeg";
        const dataUrl = canvas.toDataURL(type, opts.quality ?? PAGE_QUALITY);
        canvas.width = canvas.height = 0;
        return { dataUrl, width: Math.round(viewport.width), height: Math.round(viewport.height) };
      } finally {
        page.cleanup();
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      await doc.close();
    },
  };
}

/** 一張圖（data URL）裁出一塊（box：0～1，相對於整張）→ JPEG／PNG；長邊最多 maxSide */
export async function cropDataUrl(src: string, size: { width: number; height: number }, box: [number, number, number, number], maxSide = 1600, type: "image/jpeg" | "image/png" = "image/jpeg"): Promise<PageImage> {
  const img = new Image();
  img.src = src;
  await img.decode();
  const sx = Math.round(box[0] * size.width);
  const sy = Math.round(box[1] * size.height);
  const sw = Math.max(1, Math.round(box[2] * size.width));
  const sh = Math.max(1, Math.round(box[3] * size.height));
  const k = Math.min(1, maxSide / Math.max(sw, sh));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(sw * k));
  canvas.height = Math.max(1, Math.round(sh * k));
  const ctx = canvas.getContext("2d")!;
  if (type === "image/jpeg") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  // 原圖的寬高（naturalWidth）和記下的 size 可能不同（SVG、縮過的圖）：照比例換算
  const fx = (img.naturalWidth || size.width) / size.width;
  const fy = (img.naturalHeight || size.height) / size.height;
  ctx.drawImage(img, sx * fx, sy * fy, sw * fx, sh * fy, 0, 0, canvas.width, canvas.height);
  const out = { dataUrl: canvas.toDataURL(type, 0.9), width: canvas.width, height: canvas.height };
  canvas.width = canvas.height = 0;
  return out;
}
