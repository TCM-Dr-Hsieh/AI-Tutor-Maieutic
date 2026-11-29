// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 學生正在做、不要打斷的事（休息提醒用，SPEC §7.4）：例如正在錄音。
 * 開始時 holdActivity()，結束時呼叫它回傳的函式；有任何一件還在進行，isActivityHeld() 就是 true。
 * AI 正在回答由 App 另外傳給休息提醒；正在打字由休息提醒自己看鍵盤輸入。
 */
import { stopSound } from "./soundGate";

let held = 0;

export function holdActivity(): () => void {
  held++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held = Math.max(0, held - 1);
  };
}

export function isActivityHeld(): boolean {
  return held > 0;
}

/** 休息時要暫停播放的事件：投影片播放器等自己管理播放狀態的元件聽這個事件暫停（休息完不會自動繼續） */
export const PAUSE_MEDIA_EVENT = "app:pause-media";

/** 暫停所有正在播放的影片、音訊與旁白；回傳有沒有暫停到正在播放的東西 */
export function pauseAllMedia(): boolean {
  const speaking = typeof window.speechSynthesis !== "undefined" && window.speechSynthesis.speaking;
  // 訊息朗讀、動畫旁白（Web Audio 或系統語音）停掉，回來後再按 🔊（2026-11-25 SPEC 審查：原本照樣播，
  // 用系統語音唸的時候畫面還說「已暫停」）
  const sound = stopSound();
  window.dispatchEvent(new Event(PAUSE_MEDIA_EVENT));
  let any = speaking || sound;
  for (const m of document.querySelectorAll<HTMLMediaElement>("video, audio")) {
    if (m.paused) continue;
    m.pause();
    any = true;
  }
  return any;
}
