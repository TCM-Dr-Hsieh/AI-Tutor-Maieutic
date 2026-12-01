// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板連結到這個對話裡的檔案（SPEC §9.4）：家教（SessionView）與學習總導師（MentorView）共用。
 *
 * - 圖、影片：App 內看（播放網址）。
 * - 其他檔案（.xlsx、.docx、.csv…）：複製一份到 App 資料夾的 open-copies/，用系統預設的軟體開（改了不會存回筆記；
 *   直接開原檔的話，Excel 存檔會改到 App 的資料）。暫存的複本下次打開 App 時清掉。網頁版（開發用）改成下載。
 */
import { isTauri } from "../lib/secrets";
import { saveFileAs } from "../python/download";
import { copyFile, joinPath, mediaUrl, type FileStore } from "../storage/fs";
import { openLocalPath } from "../platform/openLocal";
import { uid } from "./attempts";

/** 暫存複本的資料夾（相對於資料根目錄） */
export const OPEN_COPIES_DIR = "open-copies";

export interface WhiteboardLinks {
  /** 這個對話裡有沒有這個檔案（相對路徑） */
  exists(rel: string): Promise<boolean>;
  /** 圖、影片的播放網址；找不到時 null */
  media(rel: string, type: string): Promise<{ url: string; release(): void } | null>;
  /** 用系統預設的軟體開一份複本（桌面版）；網頁版下載。回傳做了什麼 */
  openCopy(rel: string): Promise<"opened" | "downloaded" | "cancelled">;
}

export function boardLinks(o: { store: FileStore; dir: string }): WhiteboardLinks {
  const { store, dir } = o;
  return {
    exists: (rel) => store.exists(joinPath(dir, rel)),
    async media(rel, type) {
      const full = joinPath(dir, rel);
      if (!(await store.exists(full))) return null;
      return mediaUrl(store, full, type);
    },
    async openCopy(rel) {
      const full = joinPath(dir, rel);
      const name = rel.split("/").pop() || rel;
      if (!isTauri() || !store.diskPath) return (await saveFileAs(name, await store.readBytes(full))) ? "downloaded" : "cancelled";
      const copy = joinPath(OPEN_COPIES_DIR, uid(), name);
      await copyFile(store, full, copy);
      // 標成來自網際網路：Office 用受保護的檢視打開（巨集、遠端範本不會直接跑）
      await openLocalPath(await store.diskPath(copy), { untrusted: true });
      return "opened";
    },
  };
}

/** 開啟 App 時清掉上次的暫存複本（被其他程式開著、清不掉的下次再清） */
export async function clearOpenCopies(store: FileStore): Promise<void> {
  try {
    await store.remove(OPEN_COPIES_DIR);
  } catch {
    /* 下次再清 */
  }
}
