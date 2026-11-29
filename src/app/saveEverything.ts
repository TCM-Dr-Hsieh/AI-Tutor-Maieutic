// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 把還沒存的內容全部存好：關閉視窗前（closeGuard）、匯出前都用這一套（SPEC §12.7 的存檔；第 47～62 輪審查）。
 *
 * 1. 存目前開著的畫面（最後的打字也收進來）、等所有排隊中的存檔寫完；存目前的畫面失敗時，有已經確認的刪除
 *    正在進行就先等它做完再存一次（每一次失敗都一樣），沒有才回報（第 60、61 輪審查）；
 * 2. 已經離開的畫面最後一筆沒存成功的內容（只在記憶體）：重存；失敗時也一樣，有已經確認的刪除正在進行就先等它做完、
 *    下一輪再看（第 62 輪審查）；
 * 3. 再等一次排隊中的存檔寫完（重存的時候畫面的自動存檔可能開始了）；
 * 4. 等的時候（含重存的時候）又有新的修改（視窗還能編輯；畫面只標成「還沒存」，0.5 秒後才排存檔），
 *    或又多了沒存成功的內容（等的時候切到別的白板，離開的那一刷最後一筆存檔失敗），
 *    或畫面這時候才接手記憶體裡的內容（白板還沒讀完時開始存：第 57 輪審查，匯出少了待存的新行），
 *    再從 1 來一輪，直到畫面沒有還沒存的修改、也沒有沒存成功的內容。
 *    兩輪之間先停一下（ROUND_GAP_MS），讓計時、檔案讀寫、刪除可以繼續：每一步都馬上完成時（例如一直被擋下的重存），
 *    不會整個程式卡在這個迴圈、連逾時都不會到（第 58 輪審查）。
 * 存不成功、超過時間時回傳原因。回傳之後（包括超過時間）這一次的流程就停下來，不再存任何東西：
 * 卡住的一步晚一點恢復時，不會在使用者做別的事的時候又重存（第 58 輪審查）。
 */

import { deletionInProgress } from "../storage/saveQueue";

export interface SaveAllDeps {
  /** 存目前開著的畫面（沒有畫面、沒有新的修改時直接完成）；存不成功時丟出錯誤 */
  flush(): Promise<void>;
  /** 等所有排隊中的存檔（和正在進行的刪除）寫完 */
  waitAll(): Promise<void>;
  /** 目前開著的畫面還有沒存的修改 */
  pending(): boolean;
  /** 重存已經離開、還沒存成功的內容；回傳存不成功的原因。stopped() 變成 true 之後不再開始重存 */
  saveLeft(stopped: () => boolean): Promise<string[]>;
  /** 還有已經離開、可以重存的內容 */
  leftover(): boolean;
}

/** 等存檔的時間上限 */
export const SAVE_ALL_WAIT_MS = 10_000;

/** 兩輪之間（和存目前的畫面失敗、等完刪除再存之前）停的時間 */
export const ROUND_GAP_MS = 50;

/** 存好就回傳 null；存不成功時回傳原因 */
export async function saveEverything(deps: SaveAllDeps, timeoutMs = SAVE_ALL_WAIT_MS): Promise<string | null> {
  let stopped = false;
  const isStopped = () => stopped;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<string>((resolve) => {
    timer = setTimeout(() => {
      stopped = true;
      resolve(`存檔超過 ${Math.round(timeoutMs / 1000)} 秒還沒完成`);
    }, timeoutMs);
  });
  const pause = () => new Promise((r) => setTimeout(r, ROUND_GAP_MS));
  /**
   * 存目前的畫面。失敗時，有已經確認的刪除正在進行就先等它做完再存一次，沒有才回報（丟出錯誤）：
   * 刪除成功時畫面已經停止存檔，那一筆失敗不用管；刪除失敗時畫面恢復存檔、已經再存了一次
   * （第 60 輪審查：刪除還沒做完，就因為刪除前那一筆失敗問「不存直接關閉」；第 61 輪審查：再存一次也失敗時
   * 沒有再等，存檔失敗後才確認的刪除照樣提早問）
   */
  const flushCurrent = async (): Promise<void> => {
    for (;;) {
      try {
        return await deps.flush();
      } catch (e) {
        if (!deletionInProgress()) throw e;
        await deps.waitAll();
        // 再存之前也停一下：不會一直馬上重試、卡住計時（和兩輪之間一樣）
        await pause();
        if (stopped) return;
      }
    }
  };
  const run = async (): Promise<string | null> => {
    for (let round = 0; ; round++) {
      if (round) await pause();
      // 存東西之前看看是不是已經超過時間（卡住的那一步晚一點才完成）：停下來（等待不會存東西，不用看）
      if (stopped) return null;
      await flushCurrent();
      await deps.waitAll();
      if (stopped) return null;
      const failed = await deps.saveLeft(isStopped);
      // 重存離開的白板失敗：有已經確認的刪除正在進行就先等它做完，下一輪再看那一份還要不要存（刪除成功時一起丟掉；
      // 刪除失敗時解除封鎖，下一輪重存），沒有才回報（第 62 輪審查：補存失敗時刪除還沒做完就問「不存直接關閉」）
      if (failed.length && !deletionInProgress()) return `還有 ${failed.length} 份離開的白板沒存成功：${failed.join("；")}`;
      await deps.waitAll();
      if (!deps.pending() && !deps.leftover()) return null;
    }
  };
  try {
    return await Promise.race([run(), timeout]);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  } finally {
    clearTimeout(timer);
  }
}
