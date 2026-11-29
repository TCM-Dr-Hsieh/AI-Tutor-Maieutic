// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 關閉視窗前先把畫面上的內容存好（SPEC §12.7 的存檔；第 47～57 輪審查）。
 *
 * 白板的修改要停 0.5 秒才排程存檔，存檔本身也要一點時間；直接關窗時程式馬上結束，
 * 還沒排到、正在寫的都沒存到（剛寫的那一行、復原紀錄少了的那一步）。
 * 收到關窗要求時照 saveEverything（和匯出前同一套）全部存好才關。
 * 存不成功、超過時間時，每一次都問使用者：等一下（先不關），或不存直接關閉。不記上一次的回答。
 */
import { SAVE_ALL_WAIT_MS, saveEverything, type SaveAllDeps } from "./saveEverything";

export interface CloseDeps extends SaveAllDeps {
  /** 存不好時問使用者：true 是不存直接關閉，false 是等一下 */
  confirmClose(problem: string): Promise<boolean>;
}

/** 只用到的那一部分（Tauri 的 Window） */
export interface ClosableWindow {
  onCloseRequested(handler: (event: { preventDefault(): void }) => Promise<void>): Promise<() => void>;
}

/** 關窗時等存檔的時間上限 */
export const CLOSE_WAIT_MS = SAVE_ALL_WAIT_MS;

/** 攔下關窗要求，存好才關（回傳取消攔截的函式） */
export function guardClose(win: ClosableWindow, deps: CloseDeps): Promise<() => void> {
  let busy = false;
  return win.onCloseRequested(async (event) => {
    // 已經在存或在問（連按關閉）：等第一次的結果
    if (busy) {
      event.preventDefault();
      return;
    }
    busy = true;
    try {
      const problem = await saveEverything(deps, CLOSE_WAIT_MS);
      if (problem && !(await deps.confirmClose(problem))) event.preventDefault();
    } finally {
      busy = false;
    }
  });
}
