// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * App 的確認刪除（一刷、一個總導師對話、整個專案）：
 * 1. 從確認開始就算正在刪除（trackDeletion）：關窗、匯出前等它做完，包括還在等專案的鎖的時候
 *    （第 59 輪審查：切換白板正在更新 project.json 時確認刪除，關窗沒有等它）；
 * 2. 先停止開著的那個畫面的存檔（saveFirst：刪除整個專案時先把最新的內容存好）；
 * 3. 刪除失敗時恢復那個畫面的存檔，畫面上的內容再存一次（第 59 輪審查：原本總導師的對話一直停用存檔，
 *    一刷、專案則重新載入畫面，還沒存好的內容跟著丟掉）。恢復也算在刪除裡面：等著關窗的會接著存它。
 */
import { trackDeletion } from "../storage/saveQueue";
import type { SessionHandle } from "./SessionView";

export function deleteWithView<T>(view: Pick<SessionHandle, "flush" | "discard" | "resume"> | null, remove: () => Promise<T>, saveFirst = false): Promise<T> {
  return trackDeletion(async () => {
    if (view) {
      if (saveFirst) await view.flush().catch(() => undefined);
      await view.discard();
    }
    try {
      return await remove();
    } catch (e) {
      view?.resume();
      throw e;
    }
  });
}
