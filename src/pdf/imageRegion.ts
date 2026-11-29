// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * AI 裁切圖片用到的畫圖（SPEC §11.5；agent/tools.ts 的 ImageRegionAccess）：量圖的大小、裁出一塊、畫格線、
 * PDF 的一頁畫成圖片、影片截圖。只能在瀏覽器裡用。
 */
import type { ImageRegionAccess } from "../agent/tools";
import { videoMime } from "../figure/video";
import { mediaUrl, type FileStore } from "../storage/fs";
import { cropDataUrl, openPdfDoc, PAGE_MAX_SIDE } from "./pdfDoc";
import { videoFrame } from "./sourceImage";

async function loadImage(src: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
}

/** 在圖上畫 0.1 一格的格線，0.5 的線粗一點；上邊、左邊標上刻度 */
export async function gridImage(dataUrl: string): Promise<string> {
  const img = await loadImage(dataUrl);
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, 0, 0);
  const side = Math.max(w, h);
  const line = Math.max(1, Math.round(side / 700));
  const font = Math.max(11, Math.round(side / 55));
  ctx.font = `bold ${font}px sans-serif`;
  ctx.textBaseline = "top";
  for (let i = 1; i < 10; i++) {
    const x = Math.round((w * i) / 10) + 0.5;
    const y = Math.round((h * i) / 10) + 0.5;
    ctx.strokeStyle = i === 5 ? "rgba(220, 38, 38, 0.75)" : "rgba(220, 38, 38, 0.45)";
    ctx.lineWidth = i === 5 ? line * 2 : line;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
    const label = (i / 10).toFixed(1);
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
    ctx.fillRect(x + 2, 2, tw + 4, font + 2);
    ctx.fillRect(2, y + 2, tw + 4, font + 2);
    ctx.fillStyle = "#b91c1c";
    ctx.fillText(label, x + 4, 3);
    ctx.fillText(label, 4, y + 3);
  }
  const out = canvas.toDataURL("image/jpeg", 0.85);
  canvas.width = canvas.height = 0;
  return out;
}

export function imageRegionAccess(store: FileStore): ImageRegionAccess {
  return {
    async size(dataUrl) {
      const img = await loadImage(dataUrl);
      return { width: img.naturalWidth, height: img.naturalHeight };
    },
    crop: (dataUrl, size, box) => cropDataUrl(dataUrl, size, box, 1600),
    grid: gridImage,
    async pdfPage(bytes, page) {
      const doc = await openPdfDoc(bytes);
      try {
        return await doc.render(page, PAGE_MAX_SIDE);
      } finally {
        await doc.close();
      }
    },
    async frame(storePath, time) {
      const m = await mediaUrl(store, storePath, videoMime(storePath));
      try {
        return await videoFrame(m.url, time);
      } finally {
        m.release();
      }
    },
  };
}
