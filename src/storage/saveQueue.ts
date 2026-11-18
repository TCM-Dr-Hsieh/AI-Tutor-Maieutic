/**
 * 依資料夾排隊的存檔（每一刷、總導師對話）：同一個資料夾一筆寫完才寫下一筆。
 * 讀取一刷前先等它還沒寫完的存檔；刪除整個專案前先等專案底下所有的存檔（不會在刪除後又被寫回來）。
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

/** 封鎖某個資料夾底下的寫入（刪除專案時；排隊中、之後才排進來的都不寫） */
export function blockWritesUnder(root: string): void {
  blocked.add(root);
}

/** 解除封鎖（重新匯入同一個學習包時） */
export function unblockWritesUnder(root: string): void {
  blocked.delete(root);
}

export function enqueueSave<T>(dir: string, job: () => Promise<T>): Promise<T> {
  const prev = pending.get(dir) ?? Promise.resolve();
  const p = prev.catch(() => undefined).then(() => {
    if (isBlocked(dir)) throw new WritesBlockedError();
    return job();
  });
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

/** 等所有還沒寫完的存檔（匯出前） */
export async function waitForAllSaves(): Promise<void> {
  const waited = new Set<Promise<unknown>>();
  for (;;) {
    const left = [...pending.values()].filter((p) => !waited.has(p));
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
