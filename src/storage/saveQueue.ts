// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 依資料夾排隊的存檔（每一刷、總導師對話）：同一個資料夾一筆寫完才寫下一筆。
 * 讀取一刷也排進同一個佇列（readInQueue）：讀的時候不會有存檔插進來，讀到的一定是同一次存檔的內容（第 53 輪審查）；
 * 刪除整個專案前先等專案底下所有的存檔（不會在刪除後又被寫回來）。
 * App 只有一個視窗，在同一個程式裡排隊就夠了。
 */
const pending = new Map<string, Promise<unknown>>();

/** 這個資料夾正在刪除或已經刪除（例如刪除專案）：排到時不寫入 */
export class WritesBlockedError extends Error {
  constructor() {
    super("這個專案已經刪除，不再寫入。");
    this.name = "WritesBlockedError";
  }
}

const blocked = new Set<string>();
const isBlocked = (dir: string) => [...blocked].some((r) => dir === r || dir.startsWith(`${r}/`));

/** 這個資料夾的寫入是不是被封鎖（正在刪除或已經刪除） */
export function writesBlocked(dir: string): boolean {
  return isBlocked(dir);
}

/** 封鎖某個資料夾底下的寫入（刪除專案時；排隊中、之後才排進來的都不寫） */
export function blockWritesUnder(root: string): void {
  blocked.add(root);
}

/** 解除封鎖（重新匯入同一個學習包時） */
export function unblockWritesUnder(root: string): void {
  blocked.delete(root);
}

export function enqueueSave<T>(dir: string, job: () => Promise<T>): Promise<T> {
  return chain(dir, () => {
    if (isBlocked(dir)) throw new WritesBlockedError();
    return job();
  });
}

/**
 * 讀取排進這個資料夾的佇列：前面的存檔寫完才讀，讀完之前後面的存檔不會開始（不會讀到兩次存檔各一半）。
 * 封鎖寫入時照樣可以讀。job 裡不能再排這個資料夾的佇列（會互相等）
 */
export function readInQueue<T>(dir: string, job: () => Promise<T>): Promise<T> {
  return chain(dir, job);
}

function chain<T>(dir: string, job: () => Promise<T>): Promise<T> {
  const prev = pending.get(dir) ?? Promise.resolve();
  const p = prev.catch(() => undefined).then(job);
  pending.set(dir, p);
  void p
    .catch(() => undefined)
    .finally(() => {
      if (pending.get(dir) === p) pending.delete(dir);
    });
  return p;
}

/** 等這個資料夾還沒寫完的存檔 */
export async function waitForSaves(dir: string): Promise<void> {
  for (let p = pending.get(dir); p; p = pending.get(dir)) {
    await p.catch(() => undefined);
    if (pending.get(dir) === p) break;
  }
}

/** 正在刪除（一刷、一個對話或整個專案）：不在資料夾的佇列裡，關窗、匯出前也要等它做完 */
const deleting = new Set<Promise<unknown>>();

/**
 * 記下一個正在進行的刪除，waitForAllSaves 會等它做完（第 58 輪審查：刪除途中關窗，
 * 沒等刪除就關掉，專案只刪了一半）。從確認刪除就開始算，還在等鎖的時候也算（第 59 輪審查）。
 * job 裡不能等 waitForAllSaves（會等到自己）；job 等的鎖，拿著它的工作也不能等 waitForAllSaves
 */
export function trackDeletion<T>(job: () => Promise<T>): Promise<T> {
  const p = job();
  deleting.add(p);
  void p.catch(() => undefined).finally(() => deleting.delete(p));
  return p;
}

/** 有沒有正在進行的刪除（從確認刪除開始，含等鎖的時候） */
export function deletionInProgress(): boolean {
  return deleting.size > 0;
}

/** 等所有還沒寫完的存檔和正在進行的刪除（匯出前、關窗前） */
export async function waitForAllSaves(): Promise<void> {
  const waited = new Set<Promise<unknown>>();
  for (;;) {
    const left = [...pending.values(), ...deleting].filter((p) => !waited.has(p));
    if (!left.length) return;
    for (const p of left) waited.add(p);
    await Promise.all(left.map((p) => p.catch(() => undefined)));
  }
}

/** 等某個資料夾底下（含它自己）所有還沒寫完的存檔 */
export async function waitForSavesUnder(root: string): Promise<void> {
  const waited = new Set<Promise<unknown>>();
  for (;;) {
    const left = [...pending.entries()].filter(([d, p]) => (d === root || d.startsWith(`${root}/`)) && !waited.has(p)).map(([, p]) => p);
    if (!left.length) return;
    for (const p of left) waited.add(p);
    await Promise.all(left.map((p) => p.catch(() => undefined)));
  }
}
