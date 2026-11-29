// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 垃圾桶：刪除一刷、一個總導師對話、整個專案時，先把整個資料夾搬進 trash/（一次改名：整個搬過去，或完全沒動），
 * 搬過去就算刪除了，再清掉垃圾桶（第 62 輪審查）。
 *
 * 原本直接刪資料夾：Windows 逐檔刪除，遇到被其他程式占用的檔案才停，留下缺資料的那一刷、專案
 * （第 61 輪審查：放回清單只剩空白白板；第 62 輪審查：刪到一半的專案留在清單上，剩下的檔案沒有重試的入口）。
 * 改成搬進垃圾桶後：
 * - 裡面有檔案被占用時搬不走：什麼都沒動，刪除失敗（畫面告訴使用者），原本的項目完整、還在清單上，之後可以再刪一次；
 * - 搬走之後清垃圾桶時有檔案刪不掉：已經刪除了（不在清單上、不會被重新匯入的專案用到），
 *   剩下的檔案在之後每一次刪除、下次開啟 App 時自動再清。
 *
 * 一刷、總導師對話還有清單上的刪除標記：刪除前先寫下「未完成的刪除」（deleting/），再寫標記、搬資料夾，做完才刪掉紀錄。
 * 清單上的刪除標記是刪除算數的那一刻：紀錄只記得要搬哪個資料夾。標記記下是哪一次刪除寫的（deletedBy），
 * 接著辦時只認自己的標記：同一項刪過一次（失敗、放回清單，紀錄卻刪不掉）又再刪，舊紀錄不會動到新的標記
 * （第 65 輪審查：舊紀錄用自己的「上次打開的」放回清單，新紀錄就還原不了，總導師開到另一則對話）。
 * 中間被中斷（例如搬資料夾時關窗）：下次開啟 App 時接著辦（finishPendingDeletes；第 63 輪審查）——
 * - 清單上有標記：資料夾還在原處就再搬一次；搬不走就拿掉標記、放回清單；已經搬走就確定刪除。
 * - 清單上沒有標記（還沒寫上就被中斷，或刪除失敗時已經拿掉、紀錄卻刪不掉）：這一筆刪除沒有成立，只刪掉紀錄，資料夾不動
 *   （第 64 輪審查：原本照紀錄搬走，連之後存的新筆記一起刪掉；清單寫不進去時還留下一張空白白板）。
 */
import { CorruptJsonError, joinPath, readJsonIfExists, writeJson, type FileStore } from "./fs";
import { enqueueSave } from "./saveQueue";

export const TRASH_DIR = "trash";

/** 刪除的結果 */
export interface DeleteResult {
  /** 已經刪除，但垃圾桶裡還有幾個檔案暫時刪不掉（被其他程式占用；之後自動再清） */
  leftover: number;
  /**
   * 已經從清單拿掉，但資料夾搬不走、清單上的標記也拿不掉：刪除算數，下次開啟 App 時再搬（還是搬不走就放回清單）。
   * 畫面不能恢復存檔（之後存的會跟著刪掉：第 64 輪審查）
   */
  deferred?: boolean;
}

const newName = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** listPath → 短雜湊，用在紀錄檔名辨識所屬清單（即使紀錄被鎖住讀不到，也能從檔名判斷） */
export function listHash(path: string): string {
  let h = 5381;
  for (let i = 0; i < path.length; i++) h = ((h << 5) + h + path.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** 帶清單雜湊前綴的紀錄名稱 */
const newMark = (listPath: string) => `L${listHash(listPath)}-${newName()}`;

/** 把資料夾搬進垃圾桶（資料夾不存在時什麼都不做）。搬不走時丟出錯誤，原本的資料夾完全沒動 */
export async function moveToTrash(store: FileStore, dir: string): Promise<void> {
  if (!(await store.exists(dir))) return;
  await store.moveDir(dir, joinPath(TRASH_DIR, newName()));
}

/** 未完成的刪除的紀錄放在這裡（不在垃圾桶裡：清垃圾桶時不會清掉） */
export const PENDING_DIR = "deleting";

/** 清單檔裡的一個項目：刷清單（key = "attempts"）、總導師的對話清單（key = "conversations"），lastId 是上次打開的那一個 */
export interface ListItemRef {
  path: string;
  key: string;
  id: string;
}

interface PendingDelete {
  dir: string;
  item: ListItemRef;
  /** 這一次刪除寫在清單上的標記（deletedBy） */
  mark: string;
  /** 刪除前它是上次打開的那一個（放回清單時一起還原） */
  wasLast: boolean;
}

type ListEntry = { id: string; deleted?: boolean; deletedAt?: string; deletedBy?: string };

/** 在清單上寫上這一次刪除的標記（mark），或拿掉標記（null）。呼叫的人要在這個清單的佇列裡 */
async function setDeleted(store: FileStore, item: ListItemRef, mark: string | null, wasLast: boolean): Promise<void> {
  const list = (await readJsonIfExists<Record<string, unknown>>(store, item.path)) ?? {};
  const entries = (list[item.key] as ListEntry[] | undefined) ?? [];
  const next = entries.map((x) => {
    if (x.id !== item.id) return x;
    if (mark) return { ...x, deleted: true, deletedAt: x.deletedAt ?? new Date().toISOString(), deletedBy: mark };
    const { deleted: _d, deletedAt: _a, deletedBy: _b, ...rest } = x;
    return rest;
  });
  const lastId = mark ? (list.lastId === item.id ? undefined : list.lastId) : wasLast && !list.lastId ? item.id : list.lastId;
  await writeJson(store, item.path, { ...list, [item.key]: next, lastId });
}

/** 清單上這一項的刪除標記是不是這一次刪除寫的（清單讀不到時丟出錯誤） */
async function markedBy(store: FileStore, item: ListItemRef, mark: string | undefined): Promise<boolean> {
  if (!mark) return false;
  const list = (await readJsonIfExists<Record<string, unknown>>(store, item.path)) ?? {};
  return ((list[item.key] as ListEntry[] | undefined) ?? []).some((x) => x.id === item.id && x.deleted && x.deletedBy === mark);
}

/** 清掉沒有 deletedBy 的舊格式刪除標記（相容處理：舊版留下的 deleted: true） */
async function clearBareDeleted(store: FileStore, item: ListItemRef, wasLast: boolean): Promise<void> {
  const list = (await readJsonIfExists<Record<string, unknown>>(store, item.path)) ?? {};
  const entries = (list[item.key] as ListEntry[] | undefined) ?? [];
  const entry = entries.find((x) => x.id === item.id);
  if (!entry?.deleted || entry.deletedBy) return;
  await setDeleted(store, item, null, wasLast);
}

/** 開始刪除的那一筆：放回清單（刪除失敗）或做完 */
export interface PendingHandle {
  /**
   * 刪除失敗：拿掉清單上的標記（上次打開的也還原），再刪掉紀錄（刪不掉也沒關係：清單上沒有標記，下次開啟時只會刪掉紀錄）。
   * 回傳有沒有拿掉標記；拿不掉時刪除照樣算數，紀錄留著，下次開啟 App 時再搬
   */
  revert(): Promise<boolean>;
  /** 刪除做完：刪掉紀錄 */
  done(): Promise<void>;
}

/**
 * 開始刪除清單上的一個項目：先寫下「未完成的刪除」，再在清單上寫上刪除標記。呼叫的人要在這個清單的佇列裡。
 * 寫紀錄失敗：什麼都沒動；寫標記失敗：刪掉紀錄（都丟出錯誤）
 */
export async function beginDelete(store: FileStore, dir: string, item: ListItemRef): Promise<PendingHandle> {
  const list = (await readJsonIfExists<{ lastId?: string }>(store, item.path)) ?? {};
  const wasLast = list.lastId === item.id;
  const mark = newMark(item.path);
  const record = joinPath(PENDING_DIR, `${mark}.json`);
  const pending: PendingDelete = { dir, item, mark, wasLast };
  await writeJson(store, record, pending);
  try {
    await setDeleted(store, item, mark, wasLast);
  } catch (e) {
    await store.remove(record).catch(() => undefined);
    throw e;
  }
  return {
    revert: async () => {
      try {
        await setDeleted(store, item, null, wasLast);
      } catch {
        return false;
      }
      await store.remove(record).catch(() => undefined);
      return true;
    },
    done: () => store.remove(record).catch(() => undefined),
  };
}

const finishing = new WeakMap<FileStore, Promise<void>>();
const pendingPaths = new WeakMap<FileStore, Set<string> | true>();

/**
 * finishPendingDeletes 後，這個清單路徑是否還有項目可能等著復原（用來暫緩自動建立空白項目）。
 * 只追蹤實際辦不成的紀錄（舊格式跳過、處理失敗），不包含已完成刪除但紀錄檔暫時刪不掉的情況。
 * listPath 未指定時回傳是否有任何清單等著復原
 */
export function hasPendingRestore(store: FileStore, listPath?: string): boolean {
  const pp = pendingPaths.get(store);
  if (!pp) return false;
  if (pp === true) return true;
  if (!listPath) return pp.size > 0;
  return pp.has(listPath);
}

/**
 * 這個清單上是否真的有可以復原的項目（deleted: true 且原始資料夾還在磁碟上）。
 * 讀不到清單或 exists 失敗時保守回傳 true
 */
export async function hasRecoverableDeleted(store: FileStore, listPath: string, key: string, dirForId: (id: string) => string): Promise<boolean> {
  let list: Record<string, unknown>;
  try {
    list = (await readJsonIfExists<Record<string, unknown>>(store, listPath)) ?? {};
  } catch {
    return true;
  }
  const entries = (list[key] as ListEntry[] | undefined) ?? [];
  const deleted = entries.filter((x) => x.deleted);
  if (!deleted.length) return false;
  for (const x of deleted) {
    try {
      if (await store.exists(dirForId(x.id))) return true;
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * 是否應該暫緩這個清單的自動建立（即時查詢，不靠啟動快照）。
 * 先讀清單找出 deleted 項目，再掃描 deleting/ 裡的紀錄：
 * - 讀得到的紀錄：精確比對 item.path、mark/deletedBy、資料夾是否還在
 * - 讀不到的紀錄（被鎖住）：從檔名判斷——
 *   - 新格式（L<hash>-…）：雜湊對得上這個清單，且清單上有 deletedBy === 該檔名 且資料夾還在
 *   - 舊格式（不帶 L 前綴）：先用完整檔名比對 deletedBy（先前版本有 mark），再看裸 deleted（無 deletedBy），資料夾還在
 */
export async function shouldDeferAutoCreate(store: FileStore, listPath: string, key: string, dirForId: (id: string) => string): Promise<boolean> {
  // 讀清單，找出 deleted 項目
  let listData: Record<string, unknown>;
  try {
    listData = (await readJsonIfExists<Record<string, unknown>>(store, listPath)) ?? {};
  } catch {
    return true;
  }
  const allEntries = (listData[key] as ListEntry[] | undefined) ?? [];
  const deleted = allEntries.filter((x) => x.deleted);
  if (!deleted.length) return false;

  // 掃描 deleting/
  let files;
  try {
    files = await store.list(PENDING_DIR);
  } catch {
    // 連目錄都讀不到：保守檢查清單上有沒有資料夾還在的 deleted 項目
    for (const d of deleted) {
      try { if (await store.exists(dirForId(d.id))) return true; } catch { return true; }
    }
    return false;
  }

  const hash = listHash(listPath);

  for (const f of files) {
    const name = f.name.replace(/\.json$/, "");
    const recordPath = joinPath(PENDING_DIR, f.name);

    // 嘗試讀取紀錄
    let pending: PendingDelete | undefined;
    let readable = true;
    try {
      pending = await readJsonIfExists<PendingDelete>(store, recordPath);
    } catch {
      readable = false;
    }

    if (readable) {
      // 讀得到：精確比對
      if (!pending?.item?.path || pending.item.path !== listPath) continue;
      const entry = deleted.find((x) =>
        x.id === pending.item.id && (pending.mark ? x.deletedBy === pending.mark : !x.deletedBy),
      );
      if (!entry) continue;
      try { if (await store.exists(pending.dir)) return true; } catch { return true; }
    } else {
      // 讀不到：從檔名判斷
      if (name.startsWith("L")) {
        // 新格式 L<hash>-…：雜湊必須對得上
        const dash = name.indexOf("-", 1);
        const fileHash = dash > 0 ? name.slice(1, dash) : name.slice(1);
        if (fileHash !== hash) continue;
        // 清單上有 deletedBy === name（完整 mark）且資料夾還在
        const entry = deleted.find((x) => x.deletedBy === name);
        if (!entry) continue;
        try { if (await store.exists(dirForId(entry.id))) return true; } catch { return true; }
      } else {
        // 舊格式（無 L 前綴）：先用完整檔名比對 deletedBy（先前版本產生的紀錄有 mark 但沒有雜湊前綴）
        const byName = deleted.find((x) => x.deletedBy === name);
        if (byName) {
          try { if (await store.exists(dirForId(byName.id))) return true; } catch { return true; }
          continue; // 配對成功但資料夾已搬走：這筆紀錄已對應，不再看其他 deleted 項目
        }
        // 沒有 deletedBy 配對：看裸 deleted（無 deletedBy）且資料夾還在
        for (const d of deleted) {
          if (d.deletedBy) continue;
          try { if (await store.exists(dirForId(d.id))) return true; } catch { return true; }
        }
      }
    }
  }

  return false;
}

/**
 * 開啟 App 時接著辦上次沒做完的刪除（同一個 store 只做一次）。每一筆排進那個清單的佇列：
 * - 清單上沒有這一次的標記：這一筆刪除沒有成立（還沒寫上就被中斷，或刪除失敗時已經拿掉；或標記是之後另一次刪除寫的），
 *   資料夾不動，只刪掉紀錄；舊格式紀錄（沒有 mark）且原始資料夾還在時，順便清掉沒有 deletedBy 的裸標記，放回清單
 *   （同一項目的多筆舊紀錄先合併 wasLast，只清一次；有讀不到的紀錄時不處理，等完整合併再還原：第 66 輪審查）；
 * - 有這一次的標記：資料夾還在原處就再搬進垃圾桶；搬不走就拿掉標記、放回清單；已經搬走就確定刪除。
 * 一筆辦不成（例如清單讀不到、寫不進去）就留著紀錄，下次再辦
 */
export function finishPendingDeletes(store: FileStore): Promise<void> {
  let p = finishing.get(store);
  if (!p) {
    p = (async () => {
      const pp = new Set<string>();
      let entries;
      try {
        entries = await store.list(PENDING_DIR);
      } catch {
        // 讀不到 deleting/：可能有紀錄但暫時讀不到，標記為待復原（不知道是哪個清單）
        pendingPaths.set(store, true);
        return;
      }
      if (!entries.length) {
        pendingPaths.set(store, pp);
        return;
      }
      // 先讀取所有紀錄，把同一項目的舊格式紀錄（沒有 mark）合併 wasLast
      const parsed: { record: string; pending?: PendingDelete }[] = [];
      let hasUnreadable = false;
      for (const e of entries) {
        const record = joinPath(PENDING_DIR, e.name);
        try {
          let pending: PendingDelete | undefined;
          try {
            pending = await readJsonIfExists<PendingDelete>(store, record);
          } catch (e) {
            if (!(e instanceof CorruptJsonError)) throw e;
          }
          parsed.push({ record, pending });
        } catch {
          hasUnreadable = true;
        }
      }
      // 舊格式紀錄：同一項目只清一次，wasLast 取 OR；有讀不到的紀錄時不處理（合併可能不完整）
      const legacyDone = new Set<string>();
      const legacyWasLast = new Map<string, boolean>();
      if (!hasUnreadable) {
        for (const { pending } of parsed) {
          if (!pending?.dir || !pending.item?.path || pending.mark) continue;
          const key = `${pending.item.path}\0${pending.item.id}`;
          legacyWasLast.set(key, (legacyWasLast.get(key) ?? false) || pending.wasLast);
        }
      }
      for (const { record, pending } of parsed) {
        if (pending?.dir && pending.item?.path) {
          // 有讀不到的紀錄時，舊格式的不處理也不刪紀錄（下次再辦）
          if (!pending.mark && hasUnreadable) {
            pp.add(pending.item.path);
            continue;
          }
          try {
            await enqueueSave(pending.item.path, async () => {
              if (!(await markedBy(store, pending.item, pending.mark))) {
                if (!pending.mark && (await store.exists(pending.dir))) {
                  const key = `${pending.item.path}\0${pending.item.id}`;
                  if (!legacyDone.has(key)) {
                    await clearBareDeleted(store, pending.item, legacyWasLast.get(key)!);
                    legacyDone.add(key);
                  }
                }
                return;
              }
              try {
                await moveToTrash(store, pending.dir);
              } catch {
                await setDeleted(store, pending.item, null, pending.wasLast);
              }
            });
          } catch {
            // 處理失敗（清單讀不到、寫不進去）：這個清單還有項目等著復原
            pp.add(pending.item.path);
            continue;
          }
        }
        // 處理做完（或紀錄沒有有效的 pending），清掉紀錄檔（刪不掉也沒關係：下次再清）
        await store.remove(record).catch(() => undefined);
      }
      // 有讀不到的紀錄時，不知道是哪個清單的，保守地標記為全部待復原
      pendingPaths.set(store, hasUnreadable ? true : pp);
    })();
    finishing.set(store, p);
  }
  return p;
}

/** 清掉垃圾桶裡的東西；回傳還刪不掉的檔案數（讀不到垃圾桶時當成 0：下次再清） */
export async function emptyTrash(store: FileStore): Promise<number> {
  let entries;
  try {
    entries = await store.list(TRASH_DIR);
  } catch {
    return 0;
  }
  let left = 0;
  for (const e of entries) {
    const path = joinPath(TRASH_DIR, e.name);
    try {
      await store.remove(path);
    } catch {
      left += await countFiles(store, path, e.kind);
    }
  }
  return left;
}

async function countFiles(store: FileStore, path: string, kind: "file" | "dir"): Promise<number> {
  if (kind === "file") return 1;
  try {
    let n = 0;
    for (const e of await store.list(path)) n += await countFiles(store, joinPath(path, e.name), e.kind);
    return n;
  } catch {
    return 1;
  }
}
