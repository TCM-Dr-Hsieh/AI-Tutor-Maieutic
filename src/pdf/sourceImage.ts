// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 記下來源的圖（SPEC §11.5）：✂ 裁切時重新讀出來源的整張——PDF 的某一頁（pdf.js 畫）、影片的某個時間點（截圖）。
 * 整理過的 PDF 頁用同一個角度再整理一次（記下的範圍是相對於整理過的頁）。
 * 讀不到（檔案不見了、格式不支援、整理過的頁現在不能用 Python）回傳 null：呼叫端改在圖檔裡現有的圖上裁。只能在瀏覽器裡用。
 */
import type { SourceImage } from "../components/ImageFlows";
import { dataUrlBytes } from "../lib/imageSize";
import { cleanAngle, type FigureFrom } from "../figure/svgFile";
import { captureFrames } from "../figure/videoFrames";
import { openPdfDoc, PAGE_MAX_SIDE } from "./pdfDoc";

/** 影片截圖的長邊（插入白板、裁切用） */
export const FRAME_MAX_SIDE = 1920;

export interface SourceDeps {
  /** PDF 原檔（documents/、attachments/） */
  pdfBytes?(path: string): Promise<Uint8Array>;
  /** 白板上本機影片的播放網址；用完 release */
  media?(path: string): Promise<{ url: string; release(): void } | null>;
  /** 整理掃描頁（App 的 Python），照給的角度拉直；不能用 Python 時沒有 */
  cleanScan?(image: Uint8Array, angle: number, signal?: AbortSignal): Promise<SourceImage>;
}

export async function loadSourceImage(from: FigureFrom, deps: SourceDeps, signal?: AbortSignal): Promise<SourceImage | null> {
  if (from.kind === "pdf" && from.page && deps.pdfBytes) {
    // 整理過的頁：角度不能用、現在不能用 Python 時讀不到（不能拿沒整理的原頁代替，範圍會對不上）
    const angle = from.clean ? cleanAngle(from) : null;
    if (from.clean && (angle === null || !deps.cleanScan)) return null;
    const doc = await openPdfDoc(await deps.pdfBytes(from.path));
    let page: SourceImage;
    try {
      page = await doc.render(from.page, PAGE_MAX_SIDE);
    } finally {
      await doc.close();
    }
    if (angle === null) return page;
    const r = await deps.cleanScan!(dataUrlBytes(page.dataUrl), angle, signal);
    return { dataUrl: r.dataUrl, width: r.width, height: r.height };
  }
  if (from.kind === "video" && from.time !== undefined && deps.media) {
    const m = await deps.media(from.path);
    if (!m) return null;
    try {
      return await videoFrame(m.url, from.time);
    } finally {
      m.release();
    }
  }
  return null;
}

/** 影片某個時間點的一張截圖（JPEG，長邊 1920） */
export async function videoFrame(url: string, time: number): Promise<SourceImage | null> {
  const r = await captureFrames(url, [Math.max(0, time)], { maxSide: FRAME_MAX_SIDE, type: "image/jpeg", quality: 0.9 });
  const f = r.frames[0];
  return f ? { dataUrl: f.dataUrl, width: r.width, height: r.height } : null;
}
