// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 課程簡介的存檔（SPEC §8.4.2；2026-11-24 第一輪複查）：
 *
 * - 每一次修改拿一個號碼（越晚改的越大）。寫進磁碟時排進 intro.md 的佇列，排到時這一份比這次執行期間已經寫進去的
 *   舊，就不寫：已經離開的頁面晚到的存檔、重試不會蓋掉新頁面存好的內容。
 * - 沒存成功的那一份留在記憶體（待存稿）：還開著的頁面自己 5 秒後再試；已經離開的頁面不再自己重試，
 *   等新打開的同一章主頁接手（用它當內容、拿新的號碼再存），或關窗、匯出前重存（resaveLeftIntros）。
 * - 讀課程簡介也排進同一個佇列（store.ts 的 readIntro）：剛離開主頁、最後一筆還在寫時打開筆記，讀到的是寫完的新版。
 */
import type { FileStore } from "../storage/fs";
import { writesBlocked, WritesBlockedError } from "../storage/saveQueue";
import { introPath, writeIntroIn } from "./store";

let counter = 0;
/** 章節 id → 這次執行期間寫進磁碟的最新號碼 */
const written = new Map<string, number>();

interface IntroDraft {
  text: string;
  seq: number;
  /** 寫它的頁面已經離開（不會自己重試） */
  closed: boolean;
}

/** 章節 id → 沒存成功的課程簡介 */
const drafts = new Map<string, IntroDraft>();

/** 新的修改的號碼 */
export function nextIntroSeq(): number {
  return ++counter;
}

/**
 * 存一份課程簡介（號碼 seq）。排到時已經寫過更新的就不寫，回傳 false。
 * 寫好了：記憶體裡比它舊（或同一份）的待存稿丟掉。失敗時丟出錯誤（待存稿由呼叫的人記：rememberIntro）
 */
export function saveIntro(store: FileStore, chapterId: string, text: string, seq: number): Promise<boolean> {
  return writeIntroIn(store, chapterId, text, async (write) => {
    if ((written.get(chapterId) ?? 0) >= seq) return false;
    await write();
    written.set(chapterId, seq);
    const d = drafts.get(chapterId);
    if (d && d.seq <= seq) drafts.delete(chapterId);
    return true;
  });
}

/** 記下沒存成功的課程簡介（同一章只留最新的一份） */
export function rememberIntro(chapterId: string, text: string, seq: number, closed: boolean): void {
  const d = drafts.get(chapterId);
  if (d && d.seq > seq) return;
  if ((written.get(chapterId) ?? 0) >= seq) return;
  drafts.set(chapterId, { text, seq, closed });
}

/** 新打開的主頁接手已經離開的頁面沒存成功的課程簡介（拿走之後由新頁面存） */
export function takeIntroDraft(chapterId: string): string | null {
  const d = drafts.get(chapterId);
  if (!d || !d.closed) return null;
  drafts.delete(chapterId);
  return d.text;
}

/** 刪除章節之後：丟掉它的待存稿 */
export function forgetIntroDraft(chapterId: string): void {
  drafts.delete(chapterId);
}

/** 已經離開、還沒存成功、可以重存的課程簡介（正在刪除、已經刪除的章節不算） */
function leftIntros(): Array<[string, IntroDraft]> {
  return [...drafts.entries()].filter(([id, d]) => d.closed && !writesBlocked(introPath(id)));
}

export function hasLeftIntros(): boolean {
  return leftIntros().length > 0;
}

/** 關窗、匯出前：重存已經離開的頁面沒存成功的課程簡介；回傳存不成功的原因 */
export async function resaveLeftIntros(store: FileStore, stopped: () => boolean = () => false): Promise<string[]> {
  const failed: string[] = [];
  for (const [id, d] of leftIntros()) {
    if (stopped()) break;
    try {
      await saveIntro(store, id, d.text, d.seq);
    } catch (e) {
      if (!(e instanceof WritesBlockedError)) failed.push(`課程簡介：${(e as Error).message}`);
    }
  }
  return failed;
}

/** 測試用：清掉記憶體裡的狀態 */
export function resetIntroSaves(): void {
  written.clear();
  drafts.clear();
}
