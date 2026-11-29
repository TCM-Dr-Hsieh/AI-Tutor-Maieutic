// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 錯誤畫面「重新載入」前把還沒存的內容存好（2026-11-25 程式複查）：和關窗前同一套 saveEverything。
 * 出錯時整個畫面已經卸載（卸載時還沒存的內容已經排進存檔佇列；存不成功的留在記憶體當待存稿），沒有「目前的畫面」：
 * 等存檔佇列寫完、重存離開的白板與課程簡介。存好回傳 null，存不好、超過時間時回傳原因
 */
import { hasLeftIntros, resaveLeftIntros } from "../quick/introSave";
import { hasLeftToResave, resaveLeftUnsaved } from "../session/attempts";
import { getStore } from "../storage";
import type { FileStore } from "../storage/fs";
import { waitForAllSaves } from "../storage/saveQueue";
import { saveEverything } from "./saveEverything";

export function saveAfterCrash(store: FileStore = getStore(), timeoutMs?: number): Promise<string | null> {
  return saveEverything(
    {
      flush: async () => undefined,
      waitAll: waitForAllSaves,
      pending: () => false,
      saveLeft: async (stopped) => [...(await resaveLeftUnsaved(store, stopped)), ...(await resaveLeftIntros(store, stopped))],
      leftover: () => hasLeftToResave() || hasLeftIntros(),
    },
    timeoutMs,
  );
}
