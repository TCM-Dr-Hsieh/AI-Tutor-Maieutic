// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 畫面存檔失敗、還沒存下來的內容（以資料夾為單位，只放在記憶體）。
 * 離開時的最後一筆存檔失敗也不會不見：重新打開這一刷時，磁碟上的版本號還是同一個就恢復這份內容並重存；
 * 匯出前也會先重存。重存成功才清掉。
 *
 * 獨立成一個模組（只依賴型別）：刪除一刷、對話、整個專案時都要丟掉底下的待存稿，
 * 專案與總導師的模組可以直接用，不會互相引用。
 */
import type { Attempt } from "./types";

export interface UnsavedEntry {
  attempt: Attempt;
  /** 畫面已經離開（沒有畫面會再存它；匯出前要由程式重存） */
  closed: boolean;
  /** 接手它的那一次打開（peekUnsaved 的 owner）：只有那一次打開能還回去 */
  owner?: object;
}

const unsaved = new Map<string, UnsavedEntry>();
const leftUnsavedListeners = new Set<(message: string) => void>();

export function rememberUnsaved(dir: string, attempt: Attempt, closed: boolean): void {
  unsaved.set(dir, { attempt, closed });
}

export function forgetUnsaved(dir: string): void {
  unsaved.delete(dir);
}

/** 刪除一刷、一個對話或整個專案後：丟掉底下所有的待存稿（不會在匯出前或重新匯入後被寫回來） */
export function forgetUnsavedUnder(root: string): void {
  for (const dir of [...unsaved.keys()]) if (dir === root || dir.startsWith(`${root}/`)) unsaved.delete(dir);
}

/**
 * 畫面接手（peekUnsaved）之後沒有打開（已經離開）：還給背景（關窗、匯出前照常重存）。
 * 只還這一次打開接手的：同一份待存稿被後來的打開接手了就不動（第 56 輪審查：快速切走再回來，兩次打開拿到同一份，
 * 先開的那一次比較晚結束，把後來那一次正在用的還給背景，背景存完後畫面的新存檔被當成版本衝突）
 */
export function giveBackUnsaved(dir: string, owner: object): void {
  const u = unsaved.get(dir);
  if (u && u.owner === owner) {
    u.closed = true;
    u.owner = undefined;
  }
}

/** 這一份待存稿還在（沒有被刪除丟掉、也沒有被比較新的一份換掉） */
export function stillUnsaved(dir: string, entry: UnsavedEntry): boolean {
  return unsaved.get(dir) === entry;
}

/** 已經離開的畫面留下的待存稿（匯出前重存用） */
export function leftUnsavedEntries(): Array<[string, UnsavedEntry]> {
  return [...unsaved].filter(([, u]) => u.closed);
}

/** 已經離開的畫面存檔失敗時通知（App 顯示提醒） */
export function onLeftUnsaved(fn: (message: string) => void): () => void {
  leftUnsavedListeners.add(fn);
  return () => void leftUnsavedListeners.delete(fn);
}

export function notifyLeftUnsaved(message: string): void {
  for (const fn of leftUnsavedListeners) fn(message);
}

/**
 * 重新打開時，看這個資料夾有沒有沒存成功的內容。只是「看」：要等重存成功才清掉
 * （打開時讀取失敗、或重存又失敗，都不會丟掉）。磁碟上已經是比較新的版本時才丟棄。
 * 打開的畫面接手後，這份內容由畫面自己存（匯出前的重存會略過它）。
 */
export function peekUnsaved(dir: string, diskRev: number, revUnknown = false, owner?: object): Attempt | null {
  const u = unsaved.get(dir);
  if (!u) return null;
  // 版本檔內容壞掉、磁碟上的版本未知：待存稿就是最新的內容，直接恢復（版本改成磁碟上讀到的，重存時才不會衝突）
  if (revUnknown) {
    u.closed = false;
    u.owner = owner;
    return { ...u.attempt, rev: diskRev };
  }
  if (diskRev > u.attempt.rev) {
    unsaved.delete(dir);
    return null;
  }
  if (diskRev !== u.attempt.rev) return null;
  u.closed = false;
  u.owner = owner;
  return u.attempt;
}
