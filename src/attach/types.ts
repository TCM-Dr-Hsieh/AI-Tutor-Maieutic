// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 對話框的附件（SPEC §12.6）：圖片、文件（PDF、Word、Excel、txt、md）、手寫圖、影片。 */
import { clock, MAX_VIDEO_BYTES } from "../figure/video";

export type AttachKind = "image" | "pdf" | "docx" | "sheet" | "text" | "video";

export interface Attachment {
  id: string;
  /** 原始檔名（顯示、匯出用） */
  name: string;
  kind: AttachKind;
  mime: string;
  /** 原檔大小（位元組） */
  size: number;
  /** 相對於這一刷（或總導師對話）資料夾：attachments/<id>.<副檔名> */
  path: string;
  /** 圖片：寬高（像素） */
  width?: number;
  height?: number;
  /** 文件：轉好的文字（attachments/<id>.json） */
  textPath?: string;
  /** 文件摘要：段數（PDF 是頁數、Excel 是工作表數）、字數、沒有文字的頁、內嵌圖片數 */
  parts?: number;
  chars?: number;
  blankPages?: number[];
  images?: number;
  /** 手寫視窗畫的 */
  sketch?: boolean;
  /** 影片：長度（秒） */
  duration?: number;
}

/** 文件轉好的文字：分成幾段（PDF 每頁一段、Excel 每個工作表一段、Word／文字檔依標題分段） */
export interface DocText {
  format: "pdf" | "docx" | "sheet" | "text";
  parts: Array<{ title: string; text: string }>;
  /** Word 內嵌的圖片：attachments/<id>-img-<n>.<副檔名> */
  images: Array<{ path: string; mime: string }>;
  /** PDF：沒有文字的頁（可能是掃描頁），1 起算 */
  blankPages?: number[];
}

/** 一則訊息最多幾個附件 */
export const MAX_ATTACHMENTS = 6;
/** 單檔大小上限（影片另計：MAX_VIDEO_BYTES） */
export const MAX_ATTACH_BYTES = 30 * 1024 * 1024;

/** 這一種附件的大小上限 */
export function maxBytesOf(kind: AttachKind): number {
  return kind === "video" ? MAX_VIDEO_BYTES : MAX_ATTACH_BYTES;
}
/** 這個字數以內的文件整份附上；更長的只附目錄，AI 用工具讀需要的部分 */
export const SHORT_DOC_CHARS = 6000;
/** 圖片長邊上限（像素） */
export const IMAGE_MAX_SIDE = 1600;

const EXT_KIND: Record<string, AttachKind> = {
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  bmp: "image",
  svg: "image",
  // iPhone 的照片：存檔前用 App 內建的 Python 轉成 JPEG（SPEC §11.5）
  heic: "image",
  heif: "image",
  pdf: "pdf",
  docx: "docx",
  xlsx: "sheet",
  xls: "sheet",
  xlsm: "sheet",
  ods: "sheet",
  csv: "sheet",
  txt: "text",
  md: "text",
  markdown: "text",
  mp4: "video",
  m4v: "video",
  webm: "video",
};

export function extOf(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name.trim());
  return m ? m[1].toLowerCase() : "";
}

/** 依副檔名（其次是 MIME）判斷附件的種類；不支援時回傳 null */
export function classifyFile(name: string, mime = ""): AttachKind | null {
  const byExt = EXT_KIND[extOf(name)];
  if (byExt) return byExt;
  if (mime.startsWith("image/")) return "image";
  if (mime === "application/pdf") return "pdf";
  if (mime === "video/mp4" || mime === "video/webm") return "video";
  if (mime.startsWith("text/")) return "text";
  return null;
}

/** iPhone 的 HEIC 照片（瀏覽器、桌面版都顯示不了，要先轉成 JPEG） */
export function isHeic(name: string, mime = ""): boolean {
  return /\.(heic|heif)$/i.test(name) || /^image\/hei[cf]/i.test(mime);
}

/** App 播不出來的影片格式（要轉成 MP4；白板拖放的提示也用，src/components/boardDrop.ts） */
export const UNPLAYABLE_VIDEO_EXTS = ["mov", "avi", "mkv", "wmv", "flv", "3gp"];

/** 不支援的檔案：給學生看的說明 */
export function unsupportedMessage(name: string): string {
  const ext = extOf(name);
  if (ext === "doc") return `「${name}」是舊版 Word 檔，請另存成 .docx 或 PDF 再附上。`;
  if (ext === "ppt" || ext === "pptx") return `「${name}」是 PowerPoint 檔，目前不支援，請另存成 PDF 再附上。`;
  if (UNPLAYABLE_VIDEO_EXTS.includes(ext)) return `「${name}」的影片格式 App 播不出來，請轉成 MP4（H.264）再附上。`;
  return `「${name}」的格式不支援。可以附上圖片、PDF、Word（.docx）、Excel（.xlsx、.xls、.csv）、txt、md、影片（.mp4、.webm、.m4v）。`;
}

export const KIND_LABEL: Record<AttachKind, string> = { image: "圖片", pdf: "PDF", docx: "Word", sheet: "試算表", text: "文字檔", video: "影片" };

/** 對話裡附件的簡短說明，例如「講義.pdf（PDF，12 頁）」 */
export function attachmentLabel(a: Attachment): string {
  if (a.kind === "image") return `${a.name}（${a.sketch ? "手寫圖" : "圖片"}${a.width ? `，${a.width}×${a.height}` : ""}）`;
  if (a.kind === "video") return `${a.name}（影片${a.duration ? `，${clock(a.duration)}` : ""}，${(a.size / 1024 / 1024).toFixed(1)} MB）`;
  const unit = a.kind === "pdf" ? "頁" : a.kind === "sheet" ? "個工作表" : "段";
  const bits = [KIND_LABEL[a.kind], a.parts ? `${a.parts} ${unit}` : "", a.chars !== undefined ? `約 ${a.chars} 字` : "", a.images ? `${a.images} 張內嵌圖片` : ""].filter(Boolean);
  return `${a.name}（${bits.join("，")}）`;
}

/** 頁碼最多寫幾個字（每一輪都列的附件清單、搜尋結果、畫面上的提示；SPEC §12.8） */
export const PAGE_RANGES_CHARS = 60;

/**
 * 頁碼寫成範圍：1、2、3、5、7、8 →「1–3、5、7–8」；太長時只寫前面幾段，加上共幾頁（「1、3、5 頁等共 750」，呼叫端後面接「頁」）。
 * 2026-11-25 第三次複查 P2：沒有文字的頁原本逐頁列出，6 份各 1,500 頁的掃描 PDF 列成「之前的附件」，每一輪多出約 16,000 token
 */
export function pageRanges(pages: number[], max = PAGE_RANGES_CHARS): string {
  const sorted = [...new Set(pages)].sort((x, y) => x - y);
  const ranges: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    ranges.push(j > i ? `${sorted[i]}–${sorted[j]}` : `${sorted[i]}`);
    i = j + 1;
  }
  const all = ranges.join("、");
  if (all.length <= max) return all;
  let shown = ranges[0] ?? "";
  for (const r of ranges.slice(1)) {
    if (shown.length + 1 + r.length > max) break;
    shown += `、${r}`;
  }
  return `${shown} 頁等共 ${sorted.length}`;
}
