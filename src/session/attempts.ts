// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 每一刷的存取（SPEC §15.1）：
 *
 *   projects/<id>/sessions/<sessionKey>/index.json          刷題紀錄清單（含刪除標記）
 *   projects/<id>/sessions/<sessionKey>/<attemptId>/note.md 白板
 *                                     /figures/*.svg         圖檔（不可變，每次修改都是新檔）
 *                                     /history.json          diff 點
 *                                     /chat.json             AI 對話
 *                                     /annotations.json      紅筆批改
 *                                     /coverage.json         最近一次涵蓋度檢查
 *                                     /quizzes.json          口試紀錄
 *                                     /meta.json             版本號、時間
 *                                     /saving.json           存檔的交易紀錄（存檔中才有）
 *
 * App 只開一個視窗（single-instance），所以不需要參考專案那套多分頁衝突保護；版本號留給之後的同步。
 *
 * 存檔是「全部或全不」（第 52 輪審查：中間斷掉時新舊的檔案混在一起，例如舊的白板配新的對話、復原紀錄對不上而消失）：
 * 1. 先把這一次要存的整份內容（白板、版本紀錄、對話、紅筆、涵蓋度、口試、復原紀錄）和下一個版本號寫進 saving.json；
 * 2. 再寫各個檔案，最後寫 meta.json（版本號），全部寫完才刪掉 saving.json。
 * 交易紀錄寫好就算存好了（這一次的版本號）：之後的檔案沒寫成功時，下一次存檔、重新打開都照它。
 * 每次存檔一開始就寫交易紀錄，所以完整的交易紀錄一定是最近一次存檔的整份內容：
 * - 重新打開時交易紀錄的版本號比 meta.json 新（或版本檔壞掉）：上一次存檔沒做完，照交易紀錄的整份內容；
 * - 存檔前的版本檢查也算交易紀錄的版本號（第 54 輪審查：只看 meta.json 時，舊畫面能蓋過已經寫好的交易紀錄）；
 * - 交易紀錄沒寫完（不是合法的 JSON）時，各個檔案都還沒動過，照原本的。
 * 各個檔案裡版本紀錄（history.json）在白板（note.md）之前寫：沒有 saving.json 時（舊的資料）中間斷掉，白板停在之前存好的
 * 那一份，也是某一個點的全文，重新打開時照那個點的逐行作者（第 51 輪審查）。
 */
import { CorruptJsonError, joinPath, readJsonIfExists, readText, writeJson, writeText, type FileStore } from "../storage/fs";
import { beginDelete, emptyTrash, moveToTrash, type DeleteResult, type ListItemRef, type PendingHandle } from "../storage/trash";
import { blockWritesUnder, enqueueSave, readInQueue, trackDeletion, unblockWritesUnder, waitForAllSaves, waitForSaves, waitForSavesUnder, writesBlocked, WritesBlockedError } from "../storage/saveQueue";
import { forgetUnsaved, forgetUnsavedUnder, giveBackUnsaved, leftUnsavedEntries, notifyLeftUnsaved, onLeftUnsaved, peekUnsaved, rememberUnsaved, stillUnsaved, type UnsavedEntry } from "./unsaved";
import { PROJECTS_DIR } from "../projects/projects";
import { sessionKey, type Attempt, type AttemptIndex, type AttemptMeta, type SessionRef, type UndoSnapshot } from "./types";
import { emptyAnnotations, normalizeAnnotations } from "./annotations";
import { normalizeCoverage } from "./coverage";
import { normalizeQuizzes } from "./quiz";
import { normalizeRecord } from "./recordFormat";

export const sessionDir = (projectId: string, s: SessionRef): string => joinPath(PROJECTS_DIR, projectId, "sessions", sessionKey(s));
export const attemptsIndexPath = (projectId: string, s: SessionRef) => joinPath(sessionDir(projectId, s), "index.json");
const indexPath = attemptsIndexPath;
export const attemptDir = (projectId: string, s: SessionRef, attemptId: string): string => joinPath(sessionDir(projectId, s), attemptId);

export function uid(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** 預設名稱「第 N 刷」：N 取現有「第 N 刷」中最大的 +1（含已刪除的，避免重複編號）。 */
export function nextAttemptName(all: AttemptMeta[]): string {
  let max = 0;
  for (const a of all) {
    const m = /^第\s*(\d+)\s*刷$/.exec(a.name.trim());
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `第 ${Math.max(max, all.length) + 1} 刷`;
}

/** 刷題清單。不存在時是空的；存在但讀不出來就丟出錯誤（不能當成空清單，否則建立新的一刷會把清單蓋掉） */
export async function readIndex(store: FileStore, projectId: string, s: SessionRef): Promise<AttemptIndex> {
  try {
    return (await readJsonIfExists<AttemptIndex>(store, indexPath(projectId, s))) ?? { attempts: [] };
  } catch (e) {
    throw new Error(`讀不到刷題清單（${(e as Error).message}），請稍後再試。`);
  }
}

/** 改刷題清單：排進這個 session 的寫入佇列（刪除專案時會等它，也會擋掉刪除後才到的寫入） */
function updateIndex<T>(projectId: string, s: SessionRef, job: () => Promise<T>): Promise<T> {
  return enqueueSave(indexPath(projectId, s), job);
}

/** 畫面上顯示的刷題紀錄（不含已刪除的）。 */
export async function listAttempts(store: FileStore, projectId: string, s: SessionRef): Promise<{ attempts: AttemptMeta[]; lastId?: string }> {
  const idx = await readIndex(store, projectId, s);
  const attempts = idx.attempts.filter((a) => !a.deleted);
  return { attempts, lastId: attempts.some((a) => a.id === idx.lastId) ? idx.lastId : attempts[attempts.length - 1]?.id };
}

/**
 * 建立一刷。keepLast：預設打開的還是建立前那一刷（＋ 新的一刷：真的切過去時才記下；建立後白板存不成功、沒切過去時，
 * 下次點教學筆記才不會開到這張沒打開過的空白刷：第 66 輪審查）。
 * 沒記下「上次打開的」時，預設打開的是最後一刷：把它記下來，新的一刷才不會變成預設（刪掉上次打開的那一刷之後就是這樣）
 */
export function createAttempt(store: FileStore, projectId: string, s: SessionRef, name?: string, opts?: { keepLast?: boolean }): Promise<AttemptMeta> {
  return updateIndex(projectId, s, async () => {
    const idx = await readIndex(store, projectId, s);
    const meta: AttemptMeta = { id: uid(), name: name?.trim() || nextAttemptName(idx.attempts), createdAt: new Date().toISOString() };
    const shown = idx.attempts.filter((a) => !a.deleted);
    const current = shown.some((a) => a.id === idx.lastId) ? idx.lastId : shown[shown.length - 1]?.id;
    await writeJson(store, indexPath(projectId, s), { attempts: [...idx.attempts, meta], lastId: opts?.keepLast ? (current ?? meta.id) : meta.id } satisfies AttemptIndex);
    return meta;
  });
}

/** 清單為空時才建第一刷（在寫入佇列內檢查＋建立，不會跟其他建立競爭）。已有一刷或已取消時回傳 undefined */
export function createAttemptIfEmpty(store: FileStore, projectId: string, s: SessionRef, cancelled?: () => boolean): Promise<AttemptMeta | undefined> {
  return updateIndex(projectId, s, async () => {
    if (cancelled?.()) return undefined;
    const idx = await readIndex(store, projectId, s);
    if (idx.attempts.some((a) => !a.deleted)) return undefined;
    if (cancelled?.()) return undefined;
    const meta: AttemptMeta = { id: uid(), name: nextAttemptName(idx.attempts), createdAt: new Date().toISOString() };
    await writeJson(store, indexPath(projectId, s), { attempts: [...idx.attempts, meta], lastId: meta.id } satisfies AttemptIndex);
    return meta;
  });
}

export function renameAttempt(store: FileStore, projectId: string, s: SessionRef, id: string, name: string): Promise<void> {
  const clean = name.trim().slice(0, 40);
  if (!clean) return Promise.resolve();
  return updateIndex(projectId, s, async () => {
    const idx = await readIndex(store, projectId, s);
    await writeJson(store, indexPath(projectId, s), { ...idx, attempts: idx.attempts.map((a) => (a.id === id ? { ...a, name: clean } : a)) });
  });
}

/**
 * 刪除一刷：清單留下刪除標記、內容搬進垃圾桶再清掉。評分紀錄不刪（SPEC §13.5）。
 * 比照刪除專案：先封鎖這一刷的寫入、等它排隊中的存檔結束（例如剛切走的那一刷最後一筆），再刪除，
 * 最後丟掉它的待存稿——晚到的存檔、匯出前的重存都不會把它寫回來。刪除失敗就解除封鎖。
 */
export function deleteAttempt(store: FileStore, projectId: string, s: SessionRef, id: string): Promise<DeleteResult> {
  const dir = attemptDir(projectId, s, id);
  return updateIndex(projectId, s, () => deleteFolderSafely(store, dir, { path: indexPath(projectId, s), key: "attempts", id }));
}

/**
 * 刪除一刷或一個對話的資料夾（呼叫的人要在那個清單的佇列裡）：封鎖寫入 → 等排隊中的存檔 → 寫下「未完成的刪除」、
 * 清單寫上刪除標記 → 整個資料夾搬進垃圾桶（刪除算數）→ 丟掉待存稿、刪掉紀錄 → 清垃圾桶（storage/trash.ts）。
 * - 寫上標記之前失敗：什麼都沒動，解除封鎖（還在的資料照常可以存檔）。
 * - 搬不走（裡面有檔案被其他程式占用）：資料夾完全沒動，刪除不算數：解除封鎖、拿掉清單上的標記，照常可以打開
 *   （第 60 輪審查）。不會再有刪到一半、缺資料的那一刷（第 61、62 輪審查）。
 *   標記也拿不掉時：刪除照樣算數，下次開啟 App 時再搬（deferred；第 64 輪審查）。
 * - 中間被中斷（例如搬資料夾時關窗）：下次開啟 App 時接著辦（第 63 輪審查）。
 * - 搬走之後垃圾桶有檔案刪不掉：已經刪除了，回傳剩下幾個檔案（之後自動再清）。
 */
export function deleteFolderSafely(store: FileStore, dir: string, item: ListItemRef): Promise<DeleteResult> {
  // 關窗、匯出前會等刪除做完（trackDeletion）
  return trackDeletion(async () => {
    blockWritesUnder(dir);
    let pending: PendingHandle;
    try {
      await waitForSavesUnder(dir);
      pending = await beginDelete(store, dir, item);
    } catch (e) {
      unblockWritesUnder(dir);
      throw e;
    }
    try {
      await moveToTrash(store, dir);
    } catch (e) {
      if (await pending.revert()) {
        unblockWritesUnder(dir);
        throw e;
      }
      // 搬不走、清單上的標記也拿不掉：刪除照樣算數（不在清單上），下次開啟 App 時再搬，還是搬不走才放回清單。
      // 寫入繼續封鎖、畫面不恢復存檔（第 64 輪審查：恢復存檔後存的新筆記，下次開啟時會跟著刪掉）
      forgetUnsavedUnder(dir);
      return { leftover: 0, deferred: true };
    }
    forgetUnsavedUnder(dir);
    await pending.done();
    return { leftover: await emptyTrash(store) };
  });
}

export function setLastAttempt(store: FileStore, projectId: string, s: SessionRef, id: string): Promise<void> {
  return updateIndex(projectId, s, async () => {
    const idx = await readIndex(store, projectId, s);
    if (idx.lastId === id) return;
    await writeJson(store, indexPath(projectId, s), { ...idx, lastId: id });
  });
}

export function emptyAttempt(id: string): Attempt {
  return { id, markdown: "", figures: {}, checkpoints: [], chat: [], annotations: emptyAnnotations(), coverage: null, quizzes: [], updatedAt: new Date().toISOString(), rev: 0 };
}

export function loadAttempt(store: FileStore, projectId: string, s: SessionRef, id: string): Promise<Attempt> {
  return loadAttemptAt(store, attemptDir(projectId, s, id), id);
}

export { waitForSaves };

/** 內容雜湊（FNV-1a，8 個十六進位字）：同樣的壞檔備份成同一個檔名 */
export function contentHash(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (const b of bytes) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}

/**
 * 把壞掉的檔案複製一份備份（「<原檔>.corrupt-<內容雜湊>」：重複打開不會一直多出備份），回傳備份的路徑。
 * 已經有同名的備份時確認內容一樣：上次寫到一半留下的空檔、讀不到的舊備份，照樣重新寫（2026-11-25 程式複查：
 * 原本只看檔名，空的備份也當成備份好了；只有連重新寫也失敗才丟出錯誤）
 */
export async function writeBackup(store: FileStore, path: string, bytes: Uint8Array): Promise<string> {
  const hash = contentHash(bytes);
  const target = `${path}.corrupt-${hash}`;
  let existing: Uint8Array | null = null;
  try {
    if (await store.exists(target)) existing = await store.readBytes(target);
  } catch {
    existing = null;
  }
  if (!existing || contentHash(existing) !== hash) await store.writeBytes(target, bytes);
  return target;
}

/**
 * 讀取一個資料夾裡的白板與對話（各刷、學習總導師的對話共用同一個格式）：
 * - 排進這一刷的存檔佇列（storage/saveQueue 的 readInQueue）：前面的存檔寫完才讀，讀完之前後面的存檔不會開始。
 *   離開又馬上回到同一刷時，新畫面一定讀到舊畫面最後存下的內容與版本號；讀到的一定是同一次存檔的內容
 *   （第 53 輪審查：原本先等存檔、再一個一個讀，讀的時候另一筆存檔寫完了，拿到舊的白板、新的對話和新的版本號，
 *   復原紀錄對不上而消失，下一次存檔把白板退回舊的）。
 * - 先讀版本號和交易紀錄：上一次存檔沒做完（交易紀錄是下一個版本號）時照交易紀錄的整份內容，那幾個檔案不讀
 *   （第 53 輪審查：舊的對話檔暫時讀不到時，完整的交易紀錄也打不開）。
 * - 檔案不存在才用預設值。檔案存在但讀不出來（暫時的讀取錯誤）就丟出錯誤，不打開這一刷——以空白或版本 0 繼續的話，
 *   下一次存檔會蓋掉原檔、版本檢查也會失效。內容真的壞掉（不是合法的 JSON）：先備份成「檔名.corrupt-雜湊」再用預設值，
 *   並在 loadNotices 提醒，免得這一刷永遠打不開。
 */
export function loadAttemptAt(store: FileStore, dir: string, id: string): Promise<Attempt> {
  return readInQueue(dir, () => readAttempt(store, dir, id));
}

/** 畫面打開一刷的結果：磁碟上的、接手的待存稿（沒有時 null）、還給背景（這一次接手的才還） */
export interface OpenedAttempt {
  disk: Attempt;
  restored: Attempt | null;
  release(): void;
}

/**
 * 畫面打開一刷：讀磁碟，同時接手記憶體裡沒存成功的內容（peekUnsaved）。兩件事在同一步（這一刷的佇列裡）：
 * 讀和接手之間背景的重存插不進來（第 55 輪審查：講義載入比較慢時，讀到版本 2 之後、接手之前，背景把同一份
 * 待存稿重存成版本 3，畫面用了版本 2 的內容，接著的存檔被當成版本衝突）。
 * 接手之後畫面沒有打開（已經離開）：release() 還給背景；只還這一次接手的（第 56 輪審查）
 */
export function openAttemptAt(store: FileStore, dir: string, id: string): Promise<OpenedAttempt> {
  const owner = {};
  return readInQueue(dir, async () => {
    const disk = await readAttempt(store, dir, id);
    return { disk, restored: peekUnsaved(dir, disk.rev, disk.revUnknown, owner), release: () => giveBackUnsaved(dir, owner) };
  });
}

export function openAttempt(store: FileStore, projectId: string, s: SessionRef, id: string): Promise<OpenedAttempt> {
  return openAttemptAt(store, attemptDir(projectId, s, id), id);
}

async function readAttempt(store: FileStore, dir: string, id: string): Promise<Attempt> {
  try {
    if (!(await store.exists(dir))) return emptyAttempt(id);
    const notices: string[] = [];
    let revUnknown = false;
    // 只複製一份備份、不刪原檔（原檔等下一次正常存檔時覆蓋）。備份檔名用內容雜湊，重複打開不會一直多出備份。
    // 已經排在這一刷的佇列裡（刪除時會等它）；正在刪除、已經刪除時不寫。回傳備份的檔名
    const backup = async (name: string): Promise<string> => {
      const path = joinPath(dir, name);
      if (writesBlocked(dir)) throw new WritesBlockedError();
      return (await writeBackup(store, path, await store.readBytes(path))).split("/").pop()!;
    };
    const part = async <T>(name: string): Promise<T | undefined> => {
      try {
        return await readJsonIfExists<T>(store, joinPath(dir, name));
      } catch (e) {
        if (!(e instanceof CorruptJsonError)) throw e;
        if (name === "meta.json") revUnknown = true;
        notices.push(`這一刷的 ${name} 內容壞掉了，已經備份成 ${await backup(name)}，這部分先從空白開始。`);
        return undefined;
      }
    };
    /**
     * 整理時拿掉了內容：先備份再提示（和內容壞掉一樣；下一次存檔會用整理過的覆蓋，不默默丟掉資料）。source 是讀的那個檔；
     * 從交易紀錄讀的（source 是 saving.json）另外備份下一次存檔會覆蓋的那個檔（overwritten：比較舊，但可能是完好的）
     */
    const cleaned = async (source: string, what: string, overwritten?: string): Promise<void> => {
      const names = [await backup(source)];
      if (overwritten && (await store.exists(joinPath(dir, overwritten)))) names.push(await backup(overwritten));
      notices.push(`這一刷的 ${source} 裡，${what}有些內容的格式不對，已經備份成 ${names.join("、")}；格式不對的部分先拿掉。`);
    };
    const chatOf = async (raw: unknown, file: string): Promise<Attempt["chat"]> => {
      const r = normalizeChat(raw);
      if (r.changed) await cleaned(file, "對話");
      return r.chat;
    };
    /**
     * 交易紀錄裡的對話。App 寫的一定是陣列（比 chat.json 新）：只有部分項目壞掉時照樣用它、整理掉壞的（chat.json 也先備份）；
     * 沒有、不是陣列，或整理之後一則都不剩（整份對話都不能用，檔案被改壞）時先備份、提示，對話改用 chat.json 的
     * （2026-11-25 程式複查：原本當成空的，下一次存檔就用空的對話覆蓋原本完好的 chat.json，備份裡只有壞掉的交易紀錄）
     */
    const journalChat = async (raw: unknown): Promise<Attempt["chat"]> => {
      if (Array.isArray(raw)) {
        const r = normalizeChat(raw);
        if (!raw.length || r.chat.length) {
          if (r.changed) await cleaned(JOURNAL, "對話", "chat.json");
          return r.chat;
        }
      }
      const why = raw === undefined || raw === null ? "沒有對話" : "對話的格式不對";
      notices.push(`這一刷上一次沒存完的內容（${JOURNAL}）裡${why}，已經備份成 ${await backup(JOURNAL)}；對話先用 chat.json 的。`);
      return chatOf(await part("chat.json"), "chat.json");
    };
    /**
     * 白板的修改紀錄（history.json）：不是陣列、有不是物件或沒有文字的項目時拿掉那些（先備份、提示）。
     * 2026-11-25 程式複查：合法的 JSON 但不是陣列（例如 {}）時，白板一開始就出錯，筆記打不開
     */
    const checkpointsOf = async (raw: unknown, file: string, overwritten?: string): Promise<Attempt["checkpoints"]> => {
      if (raw === undefined || raw === null) return [];
      const out = Array.isArray(raw) ? raw.filter(validCheckpoint) : [];
      if (!Array.isArray(raw) || out.length !== raw.length) await cleaned(file, "白板的修改紀錄", overwritten);
      return out as Attempt["checkpoints"];
    };
    /** 交易紀錄裡的修改紀錄：和對話一樣，整份不能用（沒有、不是陣列、一筆都不剩）時先備份、提示，改用 history.json 的 */
    const journalCheckpoints = async (raw: unknown): Promise<Attempt["checkpoints"]> => {
      if (Array.isArray(raw) && (!raw.length || raw.some(validCheckpoint))) return checkpointsOf(raw, JOURNAL, "history.json");
      const why = raw === undefined || raw === null ? "沒有白板的修改紀錄" : "白板的修改紀錄的格式不對";
      notices.push(`這一刷上一次沒存完的內容（${JOURNAL}）裡${why}，已經備份成 ${await backup(JOURNAL)}；修改紀錄先用 history.json 的。`);
      return checkpointsOf(await part("history.json"), "history.json");
    };
    // 紅筆、涵蓋度、口試：整理函式只在最外層拿掉整筆，照筆數判斷有沒有丟掉（2026-11-25 程式複查：原本默默整理，下一次存檔就覆蓋）
    const annotationsOf = async (raw: unknown, file: string, overwritten?: string) => {
      const out = normalizeAnnotations(raw);
      if (annotationsLost(raw, out)) await cleaned(file, "紅筆", overwritten);
      return out;
    };
    const coverageOf = async (raw: unknown, file: string, overwritten?: string) => {
      const out = normalizeCoverage(raw);
      if (raw !== undefined && raw !== null && out === null) await cleaned(file, "涵蓋度", overwritten);
      return out;
    };
    const quizzesOf = async (raw: unknown, file: string, overwritten?: string) => {
      const out = normalizeQuizzes(raw);
      if (raw !== undefined && raw !== null && (!Array.isArray(raw) || raw.length !== out.length)) await cleaned(file, "口試紀錄", overwritten);
      return out;
    };
    const meta = (await part<{ rev?: unknown; updatedAt?: unknown }>("meta.json")) ?? {};
    // 版本號不是整數（例如字串 "5"）：和內容壞掉一樣，先備份、當成不知道版本（2026-11-25 程式複查：原本存檔時版本號接成字串 "51"）
    if (meta.rev !== undefined && !Number.isInteger(meta.rev)) {
      revUnknown = true;
      notices.push(`這一刷的 meta.json 裡版本號的格式不對，已經備份成 ${await backup("meta.json")}，先當成不知道版本。`);
    }
    const rev = revUnknown ? 0 : ((meta.rev as number | undefined) ?? 0);
    const updatedAt = typeof meta.updatedAt === "string" ? meta.updatedAt : new Date().toISOString();
    // 圖檔不可變（每次修改都是新檔、交易紀錄之前就寫好），照磁碟上的
    const figures: Record<string, string> = {};
    for (const e of await store.list(joinPath(dir, "figures"))) {
      if (e.kind === "file") figures[`figures/${e.name}`] = await readText(store, joinPath(dir, "figures", e.name));
    }
    // 上一次存檔沒做完（交易紀錄比版本檔新，或版本檔壞掉）：照那一次要存的整份內容、版本號，不讀寫了一半的檔案
    // （第 54 輪審查：版本檔原本就壞掉時不用交易紀錄，拿到舊的白板和新的對話）
    const raw = await readJournalRaw(store, dir);
    // 交易紀錄壞掉（不是合法的 JSON、少了版本號或白板文字）：用不了，但可能是新版白板唯一的一份，先備份、提示
    // （2026-11-25 程式複查：原本當成沒有，再存檔時交易紀錄被覆蓋，新版白板就找不到了）
    if (raw === "broken")
      notices.push(`這一刷上一次沒存完的內容（${JOURNAL}）壞掉了（不是合法的 JSON，或少了版本號、白板文字），已經備份成 ${await backup(JOURNAL)}；先用上一次存好的內容。`);
    const journal = usableJournal(raw === "broken" ? null : raw, rev, revUnknown);
    let a: Attempt;
    if (journal) {
      const j = journal.attempt;
      a = {
        id,
        markdown: j.markdown,
        figures,
        checkpoints: await journalCheckpoints(j.checkpoints),
        chat: await journalChat(j.chat),
        annotations: await annotationsOf(j.annotations, JOURNAL, "annotations.json"),
        coverage: await coverageOf(j.coverage, JOURNAL, "coverage.json"),
        quizzes: await quizzesOf(j.quizzes, JOURNAL, "quizzes.json"),
        undo: validUndo(j.undo) ? j.undo : undefined,
        updatedAt,
        rev: journal.rev,
      };
    } else {
      a = {
        id,
        markdown: (await store.exists(joinPath(dir, "note.md"))) ? await readText(store, joinPath(dir, "note.md")) : "",
        figures,
        checkpoints: await checkpointsOf(await part("history.json"), "history.json"),
        chat: await chatOf(await part("chat.json"), "chat.json"),
        annotations: await annotationsOf(await part("annotations.json"), "annotations.json"),
        coverage: await coverageOf(await part("coverage.json"), "coverage.json"),
        quizzes: await quizzesOf(await part("quizzes.json"), "quizzes.json"),
        // 復原紀錄要是同一次存檔寫的（版本號和 meta.json 一樣）；版本檔壞掉、版本不明時不套用
        undo: revUnknown ? undefined : await readUndo(store, dir, rev),
        updatedAt,
        rev,
      };
    }
    if (notices.length) a.loadNotices = notices;
    if (revUnknown) a.revUnknown = true;
    return a;
  } catch (e) {
    throw new Error(`讀不到這一刷的內容（${(e as Error).message}）。為了不覆蓋原有內容，先不開啟，請稍後再試。`);
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 白板的修改紀錄的一筆：物件、有文字 */
const validCheckpoint = (c: unknown): boolean => isObj(c) && typeof c.text === "string";

/** 整理紅筆時有沒有丟掉內容：有值卻不是物件、marks 或 runs 不是陣列、拿掉了標記 */
function annotationsLost(raw: unknown, out: ReturnType<typeof normalizeAnnotations>): boolean {
  if (raw === undefined || raw === null) return false;
  if (!isObj(raw)) return true;
  if ((raw.marks != null && !Array.isArray(raw.marks)) || (raw.runs != null && !Array.isArray(raw.runs))) return true;
  return (Array.isArray(raw.marks) ? raw.marks.length : 0) !== out.marks.length;
}

/**
 * 對話紀錄（chat.json、交易紀錄裡的）的格式整理，免得一個欄位壞掉整個筆記打不開（2026-11-25 程式複查：chat.json 裡評分卡的
 * lines: "1"，重開筆記時評分卡出錯）：
 * - 不是陣列當成空的；不是物件、role 不對的項目略過
 * - id、text、time 不是文字時補上（text 轉成文字）；mode 不是文字拿掉
 * - trace、profile 只留物件，attachments 只留有 id 與名稱的，actions、outputs 只留文字，不是陣列的拿掉；review、quiz 不是物件、
 *   redPen 沒有 items 陣列的拿掉
 * - 評分卡（assessment）照評分紀錄的格式整理（normalizeRecord），整筆對不上的拿掉、訊息留著
 * changed：有沒有丟掉內容（略過整則、拿掉欄位、濾掉陣列裡的項目、拿掉評分卡或卡裡有值的內容、text 是物件或陣列、time 有值卻不是文字；
 * 呼叫端先備份原檔、提示）。補上沒有的 id、time，把數字、布林的 text 轉成文字不算（沒有丟掉東西）。
 * 更裡面的欄位（紅筆的每一項、步驟紀錄的標題…）不在這裡整理：顯示時每一則訊息各自有錯誤邊界（ChatPanel 的 MessageBoundary）
 */
export function normalizeChat(raw: unknown): { chat: Attempt["chat"]; changed: boolean } {
  if (raw === undefined || raw === null) return { chat: [], changed: false };
  if (!Array.isArray(raw)) return { chat: [], changed: true };
  let changed = false;
  const chat: Attempt["chat"] = [];
  for (const m of raw) {
    if (!isObj(m) || (m.role !== "user" && m.role !== "assistant" && m.role !== "system")) {
      changed = true;
      continue;
    }
    const out: Record<string, unknown> = { ...m };
    /** 格式不對：換成 value，沒有 value 就拿掉；lost：丟掉了內容 */
    const fix = (key: string, ok: boolean, value?: unknown, lost = true) => {
      if (ok) return;
      if (lost) changed = true;
      if (value === undefined) delete out[key];
      else out[key] = value;
    };
    fix("id", typeof m.id === "string", typeof m.id === "number" ? String(m.id) : uid(), false);
    fix("text", typeof m.text === "string", m.text == null ? "" : String(m.text), typeof m.text === "object" && m.text !== null);
    fix("time", typeof m.time === "string", "", m.time != null);
    if ("mode" in m) fix("mode", typeof m.mode === "string");
    for (const [key, ok] of [
      ["trace", isObj],
      // 附件要有 id 與名稱：畫面每次顯示都會算附件的檔名（attachmentFileNames），在每一則訊息的錯誤邊界外面（2026-11-25 程式複查）
      ["attachments", (x: unknown) => isObj(x) && typeof x.id === "string" && typeof x.name === "string"],
      ["profile", isObj],
    ] as const)
      if (key in m) {
        const v = m[key];
        fix(key, Array.isArray(v) && v.every(ok), Array.isArray(v) ? v.filter(ok) : undefined);
      }
    for (const key of ["actions", "outputs"])
      if (key in m) {
        const v = m[key];
        fix(key, Array.isArray(v) && v.every((x) => typeof x === "string"), Array.isArray(v) ? v.filter((x) => typeof x === "string") : undefined);
      }
    for (const key of ["review", "quiz"]) if (key in m) fix(key, isObj(m[key]));
    if ("redPen" in m) fix("redPen", isObj(m.redPen) && Array.isArray(m.redPen.items));
    if ("assessment" in m) {
      const rec = normalizeRecord(m.assessment, () => {
        changed = true;
      });
      if (rec) out.assessment = rec;
      else fix("assessment", false);
    }
    chat.push(out as unknown as Attempt["chat"][number]);
  }
  return { chat, changed };
}

/**
 * 白板的復原紀錄（undo.json）。不是必要的資料：讀不到、內容壞掉、格式不對都當作沒有（不備份、不提醒、不擋住打開），
 * 從空的復原紀錄開始，和以前一樣。
 */
async function readUndo(store: FileStore, dir: string, rev: number): Promise<UndoSnapshot | undefined> {
  try {
    const u = await readJsonIfExists<UndoSnapshot>(store, joinPath(dir, "undo.json"));
    // 版本號要和 meta.json 一樣：只有 undo.json 沒寫成功時，留下的是比較舊的紀錄（白板文字剛好一樣也不能用；審查第 2 輪）
    return validUndo(u) && u.rev === rev ? u : undefined;
  } catch {
    return undefined;
  }
}

function validUndo(u: unknown): u is UndoSnapshot {
  const x = u as UndoSnapshot | null | undefined;
  return !!x && x.version === 1 && typeof x.docLength === "number" && typeof x.docHash === "string" && x.history != null;
}

/** 存檔的交易紀錄（見檔頭） */
const JOURNAL = "saving.json";

interface Journal {
  rev: number;
  attempt: Pick<Attempt, "markdown" | "checkpoints" | "chat" | "annotations" | "coverage" | "quizzes" | "undo">;
}

/**
 * 用得到的交易紀錄：比版本檔新（存好後刪不掉而留下的、一樣或比較舊的不用），或版本檔壞掉（完整的交易紀錄一定是最近一次存檔的）
 */
function usableJournal(j: Journal | null, metaRev: number, revUnknown: boolean): Journal | null {
  return j && (revUnknown || j.rev > metaRev) ? j : null;
}

/** 讀交易紀錄：沒有、沒寫完（不是合法的 JSON）、格式不對時 null；暫時讀不到時丟出錯誤（不打開，免得用了寫了一半的檔案） */
async function readJournal(store: FileStore, dir: string): Promise<Journal | null> {
  const j = await readJournalRaw(store, dir);
  return j === "broken" ? null : j;
}

/** 讀交易紀錄：沒有時 null；不是合法的 JSON、少了版本號或白板文字時 "broken"（打開時先備份）；暫時讀不到時丟出錯誤 */
async function readJournalRaw(store: FileStore, dir: string): Promise<Journal | null | "broken"> {
  let j: Journal | undefined;
  try {
    j = await readJsonIfExists<Journal>(store, joinPath(dir, JOURNAL));
  } catch (e) {
    if (e instanceof CorruptJsonError) return "broken";
    throw e;
  }
  if (j === undefined) return null;
  const x = j?.attempt;
  // 對話、修改紀錄格式不對不算整份不能用：照樣用它的白板，對話、修改紀錄在 readAttempt 整理（先備份 saving.json、提示；
  // 整份不能用時改用 chat.json、history.json 的）。2026-11-25 程式複查：原本整份略過，重開讀到舊的白板、沒有提示，
  // 再存檔時交易紀錄被清掉，新版的白板就不見了
  if (!j || !Number.isInteger(j.rev) || !x || typeof x.markdown !== "string") return "broken";
  return j;
}

/**
 * 儲存一刷。圖檔不可變：已經寫過的路徑不再寫（written 由呼叫端保存）。
 * 回傳新的版本號。
 */
export function saveAttempt(store: FileStore, projectId: string, s: SessionRef, a: Attempt, written: Set<string>, view?: ViewSave): Promise<number> {
  return saveAttemptAt(store, attemptDir(projectId, s, a.id), a, written, view);
}

/**
 * 畫面的存檔：呼叫的當下就排進這一刷的佇列（畫面自己不再另外排隊），
 * 版本號在真正寫入時才從 rev 讀、寫完立刻更新。這樣離開前的最後一筆一定排在新畫面讀取之前。
 */
export interface ViewSave {
  /** 畫面目前的版本號（React 的 ref） */
  rev: { current: number };
  /** 排到時已經不要存了（例如這一刷被刪除）：略過 */
  skip?: () => boolean;
  /** 畫面已經離開：這一筆失敗時另外提醒（錯誤訊息不能只留在已經關掉的畫面） */
  closed?: () => boolean;
  /**
   * （重存待存稿用）存的這一份還是記憶體裡的那一份。不是時（刪除時丟掉了、換成比較新的一份）：存不成功不加回、
   * 存好了也不清掉記憶體裡的（第 53 輪審查：刪掉的那一刷被擋下後又加回待存稿，關窗時每一輪都在重試）
   */
  current?: () => boolean;
  /**
   * （重存待存稿用）整個重存已經停下來（匯出、關窗前的存檔超過時間）：排到時不開始寫，待存稿留在記憶體
   * （第 58 輪審查：逾時後，卡住的讀取恢復時舊流程照樣重存）。已經開始寫的照常寫完
   */
  stopped?: () => boolean;
}

// 待存稿（畫面存檔失敗、還沒存下來的內容）放在 session/unsaved.ts
export { onLeftUnsaved, peekUnsaved };

/**
 * 匯出前：先等所有排隊中的存檔寫完（剛離開的那一刷可能還在寫，寫完才知道成功與否），
 * 再把已經離開、還沒存成功的內容重存（畫面還開著的由畫面自己存）。
 * 有任何一筆存不成功就丟出錯誤，不匯出磁碟上的舊內容。已經刪除（寫入被封鎖）的略過。
 */
export async function saveLeftUnsaved(store: FileStore): Promise<void> {
  const failed = await resaveLeftUnsaved(store);
  if (failed.length) throw new Error(`剛才離開的白板還有內容沒存成功（${failed.join("；")}），所以先不匯出（避免匯出舊的內容）。請稍後再試，或回到那一刷讓它自動恢復並重存。`);
}

/**
 * 已經離開、還沒存成功、可以重存的內容。正在刪除或已經刪除（寫入被封鎖）的不算：
 * 刪除成功時一起丟掉，刪除失敗時解除封鎖，之後再存（第 58 輪審查：刪除途中關窗，一直重試被擋下的那一份，
 * 刪除和關窗都卡住）
 */
function leftToResave(): Array<[string, UnsavedEntry]> {
  return leftUnsavedEntries().filter(([dir]) => !writesBlocked(dir));
}

/** 還有已經離開、可以重存的內容（匯出前、關窗前存到沒有為止） */
export function hasLeftToResave(): boolean {
  return leftToResave().length > 0;
}

/**
 * 等所有排隊中的存檔（和正在進行的刪除）寫完，再重存已經離開、還沒存成功的內容（匯出前、關閉視窗前）；
 * 回傳還在等著存、存不成功的原因。正在刪除或已經刪除的、磁碟上已經是比較新的版本的略過。
 * stopped() 變成 true 之後（存檔超過時間）不再開始重存（排到時就略過，正在寫的照常寫完）
 */
export async function resaveLeftUnsaved(store: FileStore, stopped: () => boolean = () => false): Promise<string[]> {
  await waitForAllSaves();
  const failed: Array<{ dir: string; message: string }> = [];
  for (const [dir, u] of leftToResave()) {
    // 前一份重存的時候，這一份可能被刪除丟掉、換成比較新的一份（下一輪再存），或重新打開、畫面接手了（畫面自己存；
    // 第 54 輪審查：照樣重存舊的，畫面的新存檔被當成版本衝突）：不存。這時候才開始刪除的，排到時被擋下（刪除時一起丟掉）
    const mine = () => stillUnsaved(dir, u) && u.closed;
    if (!mine()) continue;
    try {
      await saveAttemptAt(store, dir, u.attempt, new Set(), { rev: { current: u.attempt.rev }, closed: () => true, current: mine, stopped });
    } catch (e) {
      if (!(e instanceof SaveConflictError) && !(e instanceof WritesBlockedError)) failed.push({ dir, message: (e as Error).message });
    }
  }
  // 只回報還在等著存的：重存失敗之後那一份被刪除丟掉（例如這時候專案刪除完成）就不算
  // （第 63 輪審查：待存稿已經沒有了，關窗還說有一份白板沒存成功）
  const left = new Set(leftToResave().map(([dir]) => dir));
  return failed.filter((f) => left.has(f.dir)).map((f) => f.message);
}

/** 磁碟上已經有比較新的版本（例如舊畫面的存檔重試晚到，而這一刷在別處已經存了新內容）：不寫入 */
export class SaveConflictError extends Error {
  constructor() {
    super("這一刷已經存了比較新的內容，這個舊畫面不再存檔。");
    this.name = "SaveConflictError";
  }
}

export function saveAttemptAt(store: FileStore, dir: string, a: Attempt, written: Set<string>, view?: ViewSave): Promise<number> {
  const job = enqueueSave(dir, async () => {
    if (!view) return writeAttempt(store, dir, a, written);
    if (view.skip?.()) {
      forgetUnsaved(dir);
      return view.rev.current;
    }
    // （重存待存稿）排到時已經不是記憶體裡的那一份、或畫面接手了（第 55 輪審查）、或整個重存已經停下來（第 58 輪審查）：不存
    if (view.stopped?.() || (view.current && !view.current())) return view.rev.current;
    const snapshot = { ...a, rev: view.rev.current };
    try {
      const rev = await writeAttempt(store, dir, snapshot, written);
      view.rev.current = rev;
      if (view.current?.() ?? true) forgetUnsaved(dir);
      return rev;
    } catch (e) {
      const closed = !!view.closed?.();
      const mine = view.current?.() ?? true;
      if (e instanceof SaveConflictError) {
        // 別處已經存了比較新的：這份內容已經過時，不用留
        if (mine) forgetUnsaved(dir);
      } else if (mine) {
        // 其他錯誤（交易紀錄沒寫成）：留下內容，重新打開或匯出前重存
        rememberUnsaved(dir, snapshot, closed);
        if (closed) notifyLeftUnsaved((e as Error).message);
      }
      throw e;
    }
  });
  if (!view) return job;
  return job.catch((e: unknown) => {
    // 正在刪除（這一刷、對話或整個專案）：排到時在佇列入口就被擋下，也要留下內容——
    // 刪除成功時會一起丟掉；刪除失敗時還能在重新打開或匯出前重存。不提醒。
    if (e instanceof WritesBlockedError && !view.skip?.() && (view.current?.() ?? true)) rememberUnsaved(dir, { ...a, rev: view.rev.current }, !!view.closed?.());
    throw e;
  });
}

async function writeAttempt(store: FileStore, dir: string, a: Attempt, written: Set<string>): Promise<number> {
  // a.rev 是這個畫面上次讀到或存下的版本號；磁碟上比它新就不能覆蓋
  // 版本檔讀不出來就不存（不能當成 0，否則會蓋掉比較新的內容）；內容壞掉的（打開時已經備份）才當成 0
  let metaRev = 0;
  let revUnknown = false;
  try {
    const r = (await readJsonIfExists<{ rev?: unknown }>(store, joinPath(dir, "meta.json")))?.rev;
    // 版本號不是整數：和內容壞掉一樣當成不知道（打開時已經備份）
    if (r !== undefined && !Number.isInteger(r)) revUnknown = true;
    else metaRev = (r as number | undefined) ?? 0;
  } catch (e) {
    if (!(e instanceof CorruptJsonError)) throw e;
    revUnknown = true;
  }
  // 交易紀錄也算（已經寫好的那一次存檔，版本號在交易紀錄裡）
  const onDisk = usableJournal(await readJournal(store, dir), metaRev, revUnknown)?.rev ?? metaRev;
  if (onDisk > a.rev) throw new SaveConflictError();
  // 圖檔不可變（每次修改都是新檔），先寫
  for (const [path, svg] of Object.entries(a.figures)) {
    if (written.has(path) || !/^figures\/[^/]+$/.test(path)) continue;
    await writeText(store, joinPath(dir, path), svg);
    written.add(path);
  }
  const rev = a.rev + 1;
  // 1. 交易紀錄：這一次要存的整份內容（見檔頭）
  const journal: Journal = {
    rev,
    attempt: { markdown: a.markdown, checkpoints: a.checkpoints, chat: a.chat, annotations: a.annotations, coverage: a.coverage, quizzes: a.quizzes, undo: a.undo },
  };
  await writeJson(store, joinPath(dir, JOURNAL), journal);
  // 交易紀錄寫好就算存好了：之後的檔案寫不進去時不算存檔失敗——打開、下一次存檔都照交易紀錄，下一次存檔再把檔案寫齊
  // （第 55 輪審查：原本照樣回報失敗，留下待存稿、擋住匯出，關窗時也問）
  try {
    await writeFiles(store, dir, a, rev);
  } catch {
    return rev;
  }
  // 3. 全部寫完：交易紀錄不要了（刪不掉也沒關係：版本號已經不新了，打開時不會用）
  try {
    await store.remove(joinPath(dir, JOURNAL));
  } catch {
    /* 留著也不會被用 */
  }
  return rev;
}

/** 2. 各個檔案（版本紀錄在白板之前），最後寫版本號 */
async function writeFiles(store: FileStore, dir: string, a: Attempt, rev: number): Promise<void> {
  await writeJson(store, joinPath(dir, "history.json"), a.checkpoints);
  await writeJson(store, joinPath(dir, "chat.json"), a.chat);
  if (a.annotations.marks.length || a.annotations.runs.length) await writeJson(store, joinPath(dir, "annotations.json"), a.annotations);
  if (a.coverage) await writeJson(store, joinPath(dir, "coverage.json"), a.coverage);
  else await store.remove(joinPath(dir, "coverage.json"));
  if (a.quizzes.length) await writeJson(store, joinPath(dir, "quizzes.json"), a.quizzes);
  // 白板的復原紀錄：重新打開後還能復原、重做。和其他檔案一樣：寫不進去就停在這裡，交易紀錄（含復原紀錄）留著、
  // 版本號不更新，重新打開照交易紀錄（第 61 輪審查：原本略過它照樣寫完、刪掉交易紀錄，重新打開時舊的 undo.json
  // 版本號對不上，復原步數變成 0）。存檔照樣算存好（交易紀錄已經寫好），不會擋住匯出（審查第 1 輪）
  if (a.undo) {
    // 記下這次存檔的版本號：打開時和 meta.json 一樣才套用（沒寫成功時留下的舊檔不會被誤用）
    await writeJson(store, joinPath(dir, "undo.json"), { ...a.undo, rev });
  }
  // 白板最後寫（版本紀錄寫好了才寫：見檔頭）
  await writeText(store, joinPath(dir, "note.md"), a.markdown);
  await writeJson(store, joinPath(dir, "meta.json"), { rev, updatedAt: new Date().toISOString() });
}
