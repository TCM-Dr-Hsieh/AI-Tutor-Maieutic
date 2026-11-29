// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 匯出時讀一刷資料夾裡的影片（白板影片、影片附件，SPEC §9.2）：存在嗎、播放網址（截圖用）、Blob、磁碟路徑。
 * 獨立成小模組：總導師的匯出（mentor/export.ts）靜態引用它，匯出流程（run.ts）才能維持動態載入。
 */
import { videoMime } from "../figure/video";
import { joinPath, mediaUrl, type FileStore } from "../storage/fs";
import type { ExportMedia } from "./markdown";

export interface AttemptMedia extends ExportMedia {
  /** 讀成 Blob（瀏覽器版是直接從磁碟讀的 File） */
  blob(rel: string): Promise<Blob>;
  /** 磁碟上的完整路徑（桌面版：匯出時直接複製檔案，不經過記憶體） */
  diskPath?(rel: string): Promise<string>;
}

/** 一刷資料夾裡的影片 */
export function attemptMedia(store: FileStore, dir: string): AttemptMedia {
  const full = (rel: string) => joinPath(dir, rel);
  return {
    exists: (rel) => store.exists(full(rel)),
    bytes: (rel) => store.readBytes(full(rel)),
    url: (rel) => mediaUrl(store, full(rel), videoMime(rel)),
    blob: (rel) => store.readBlob(full(rel), videoMime(rel)),
    ...(store.diskPath ? { diskPath: (rel: string) => store.diskPath!(full(rel)) } : {}),
  };
}
