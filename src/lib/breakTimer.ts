// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 休息提醒的計時（SPEC §7.4）。不碰畫面，方便測試：呼叫端每隔幾秒呼叫 tick，依回傳的 show 決定要不要跳出休息畫面。
 *
 * - 只算 App 是看得到、而且正在使用的視窗的時間（visible：畫面看得到且有焦點）；縮小視窗、切到別的程式
 *   （包括並排、App 仍看得到的時候）都不算（Q105）。
 * - 兩次檢查之間隔太久（MAX_GAP_MS 以上：電腦睡著、畫面卡住）那段時間不算（Q105）。
 * - 離開（看不到、或電腦睡著）超過一次休息的長度，就當作已經休息過，重新計時。
 * - 改了提醒的間隔：已經累計的時間還不到新的間隔，就取消已經到期、正在等的提醒（Q106）。
 * - 時間到了，但 AI 正在回答、學生正在打字或錄音（busy）時先等；最多等 MAX_WAIT_MS 就照樣跳出。
 * - 休息畫面開著的時候呼叫端不呼叫 tick（休息的時間不算）。
 */

/** 時間到了以後，最多等多久（毫秒）：等 AI 回答完、等學生打完字或錄完音 */
export const MAX_WAIT_MS = 2 * 60 * 1000;

/** 兩次檢查之間隔超過這麼久（毫秒），那段時間不算（電腦睡著、畫面卡住）；呼叫端大約每 5 秒檢查一次 */
export const MAX_GAP_MS = 30 * 1000;

/** 「再 5 分鐘」延後多久（毫秒） */
export const SNOOZE_MS = 5 * 60 * 1000;

export interface BreakTimerState {
  /** 這次休息之後，畫面看得到的時間累計（毫秒） */
  active: number;
  /** 上一次 tick 的時間 */
  lastTick: number;
  /** 畫面從什麼時候開始看不到；看得到時是 null */
  hiddenAt: number | null;
  /** 什麼時候累計到提醒的時間（等 busy 結束用）；還沒到是 null */
  dueAt: number | null;
  /** 「再 5 分鐘」：延後到累計多少時間（毫秒）才再提醒；沒有延後是 null。累計時間本身不改（Q110） */
  snoozeUntil: number | null;
}

export interface BreakTickInput {
  now: number;
  /** App 畫面看得到、而且是正在使用的視窗（有焦點） */
  visible: boolean;
  /** AI 正在回答、學生正在打字或錄音 */
  busy: boolean;
  /** 每隔多久提醒（毫秒） */
  intervalMs: number;
  /** 休息多久（毫秒）：離開超過這麼久就當作休息過 */
  restMs: number;
}

export function newBreakTimer(now: number): BreakTimerState {
  return { active: 0, lastTick: now, hiddenAt: null, dueAt: null, snoozeUntil: null };
}

/** 累計到多少時間（毫秒）提醒：提醒的間隔，延後過就再加上延後的時間 */
export function breakThreshold(s: BreakTimerState, intervalMs: number): number {
  return Math.max(intervalMs, s.snoozeUntil ?? 0);
}

/** 往前走一次：回傳新的狀態，與這次要不要跳出休息畫面 */
export function tickBreak(s: BreakTimerState, i: BreakTickInput): { state: BreakTimerState; show: boolean } {
  if (!i.visible) {
    // 離開的時間從「上一次還在使用時的檢查」算起：醒來後第一次檢查時還沒切回 App，睡著的那段也算離開（Q109）
    return { state: { ...s, hiddenAt: s.hiddenAt ?? s.lastTick, lastTick: i.now }, show: false };
  }
  let { active, dueAt, snoozeUntil } = s;
  // 離開（看不到、或電腦睡著沒有 tick）超過一次休息的長度就重新計時。
  // 看不到的時候每次 tick 都更新 lastTick，所以離開的時間不會算進來；隔太久沒有 tick（睡著、卡住）的那段也不算
  const gap = Math.max(0, i.now - s.lastTick);
  const away = s.hiddenAt !== null ? i.now - s.hiddenAt : gap;
  if (away >= i.restMs) {
    active = 0;
    dueAt = null;
    snoozeUntil = null;
  } else if (gap <= MAX_GAP_MS) active += gap;
  // 到期：累計到間隔（延後過的話也要過了延後的時間）就記下時間；改了間隔、還沒到新的間隔，就取消（Q106）
  if (active < breakThreshold({ ...s, snoozeUntil }, i.intervalMs)) dueAt = null;
  else if (dueAt === null) dueAt = i.now;
  const show = dueAt !== null && (!i.busy || i.now - dueAt >= MAX_WAIT_MS);
  return { state: { active, lastTick: i.now, hiddenAt: null, dueAt, snoozeUntil }, show };
}

/** 休息完（或「這次先跳過」）：重新計時 */
export function restartBreak(now: number): BreakTimerState {
  return newBreakTimer(now);
}

/**
 * 「再 5 分鐘」：再看 5 分鐘就再提醒一次。累計時間不變（橫條上的分鐘數照實），另外記下延後到累計多少；
 * 延後期間改了間隔，到期要同時過了新的間隔與延後的時間（Q110）
 */
export function snoozeBreak(s: BreakTimerState, now: number, restMs: number): BreakTimerState {
  // 先結算離開了多久（和每次檢查同一個標準）：切回來、還沒檢查就按了，離開已經達到休息長度時當作休息過，從零開始（Q111）
  const away = s.hiddenAt !== null ? now - s.hiddenAt : now - s.lastTick;
  if (away >= restMs) return newBreakTimer(now);
  return { ...s, lastTick: now, hiddenAt: null, dueAt: null, snoozeUntil: s.active + SNOOZE_MS };
}
