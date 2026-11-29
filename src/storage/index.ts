// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 依執行環境選擇 FileStore：Tauri → 實際檔案；瀏覽器 → OPFS。 */
import { withErrorObjects, type FileStore } from "./fs";
import { MemoryStore } from "./memory";
import { OpfsStore } from "./opfs";
import { TauriStore } from "./tauri";

export * from "./fs";

let current: FileStore | null = null;

export function getStore(): FileStore {
  if (!current) {
    // Tauri 的外掛丟出的錯誤是字串：一律轉成 Error
    if (TauriStore.isAvailable()) current = withErrorObjects(new TauriStore());
    else if (OpfsStore.isSupported()) current = new OpfsStore();
    else current = new MemoryStore(); // 不支援 OPFS 的瀏覽器：只存在記憶體（重新整理就消失）
  }
  return current;
}

/** 測試用：指定 FileStore。 */
export function setStore(store: FileStore): void {
  current = store;
}
