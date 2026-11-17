/** 依執行環境選擇 FileStore：Tauri → 實際檔案；瀏覽器 → OPFS。 */
import type { FileStore } from "./fs";
import { MemoryStore } from "./memory";
import { OpfsStore } from "./opfs";
import { TauriStore } from "./tauri";

export * from "./fs";

let current: FileStore | null = null;

export function getStore(): FileStore {
  if (!current) {
    if (TauriStore.isAvailable()) current = new TauriStore();
    else if (OpfsStore.isSupported()) current = new OpfsStore();
    else current = new MemoryStore(); // 不支援 OPFS 的瀏覽器：只存在記憶體（重新整理就消失）
  }
  return current;
}

/** 測試用：指定 FileStore。 */
export function setStore(store: FileStore): void {
  current = store;
}
