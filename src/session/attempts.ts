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
 *
 * App 只開一個視窗（single-instance），所以不需要參考專案那套多分頁衝突保護；版本號留給之後的同步。
 */
import { CorruptJsonError, joinPath, readJsonIfExists, readText, writeJson, writeText, type FileStore } from "../storage/fs";
import { blockWritesUnder, enqueueSave, unblockWritesUnder, waitForAllSaves, waitForSaves, waitForSavesUnder, WritesBlockedError } from "../storage/saveQueue";
import { forgetUnsaved, forgetUnsavedUnder, leftUnsavedEntries, notifyLeftUnsaved, onLeftUnsaved, peekUnsaved, rememberUnsaved } from "./unsaved";
import { PROJECTS_DIR } from "../projects/projects";
import { sessionKey, type Attempt, type AttemptIndex, type AttemptMeta, type SessionRef, type UndoSnapshot } from "./types";
import { emptyAnnotations, normalizeAnnotations } from "./annotations";
import { normalizeCoverage } from "./coverage";
import { normalizeQuizzes } from "./quiz";

export const sessionDir = (projectId: string, s: SessionRef): string => joinPath(PROJECTS_DIR, projectId, "sessions", sessionKey(s));
const indexPath = (projectId: string, s: SessionRef) => joinPath(sessionDir(projectId, s), "index.json");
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

export function createAttempt(store: FileStore, projectId: string, s: SessionRef, name?: string): Promise<AttemptMeta> {
  return updateIndex(projectId, s, async () => {
    const idx = await readIndex(store, projectId, s);
    const meta: AttemptMeta = { id: uid(), name: name?.trim() || nextAttemptName(idx.attempts), createdAt: new Date().toISOString() };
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
 * 刪除一刷：清單留下刪除標記、刪掉內容。評分紀錄不刪（SPEC §13.5）。
 * 比照刪除專案：先封鎖這一刷的寫入、等它排隊中的存檔結束（例如剛切走的那一刷最後一筆），再刪除，
 * 最後丟掉它的待存稿——晚到的存檔、匯出前的重存都不會把它寫回來。刪除失敗就解除封鎖。
 */
export function deleteAttempt(store: FileStore, projectId: string, s: SessionRef, id: string): Promise<void> {
  const dir = attemptDir(projectId, s, id);
  return updateIndex(projectId, s, async () => {
    const idx = await readIndex(store, projectId, s);
    const now = new Date().toISOString();
    await deleteFolderSafely(store, dir, async () => {
      await writeJson(store, indexPath(projectId, s), {
        ...idx,
        attempts: idx.attempts.map((a) => (a.id === id ? { ...a, deleted: true, deletedAt: now } : a)),
        lastId: idx.lastId === id ? undefined : idx.lastId,
      });
    });
  });
}

/**
 * 刪除一刷或一個對話的資料夾：封鎖寫入 → 等排隊中的存檔 → beforeRemove（改清單）→ 刪除 → 丟掉待存稿。
 * 任何一步失敗就解除封鎖（還在的資料照常可以存檔）。
 */
export async function deleteFolderSafely(store: FileStore, dir: string, beforeRemove: () => Promise<void>): Promise<void> {
  blockWritesUnder(dir);
  try {
    await waitForSavesUnder(dir);
    await beforeRemove();
    await store.remove(dir);
  } catch (e) {
    unblockWritesUnder(dir);
    throw e;
  }
  forgetUnsavedUnder(dir);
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
 * 讀取一個資料夾裡的白板與對話（各刷、學習總導師的對話共用同一個格式）。
 * 先等這一刷還沒寫完的存檔（storage/saveQueue）：離開又馬上回到同一刷時，新畫面一定讀到舊畫面最後存下的內容與版本號。
 */
/**
 * 讀取一刷：檔案不存在才用預設值。檔案存在但讀不出來（暫時的讀取錯誤）就丟出錯誤，不打開這一刷——
 * 以空白或版本 0 繼續的話，下一次存檔會蓋掉原檔、版本檢查也會失效。
 * 內容真的壞掉（不是合法的 JSON）：先備份成「檔名.corrupt-時間」再用預設值，並在 loadNotices 提醒，
 * 免得這一刷永遠打不開。
 */
export async function loadAttemptAt(store: FileStore, dir: string, id: string): Promise<Attempt> {
  await waitForSaves(dir);
  try {
    if (!(await store.exists(dir))) return emptyAttempt(id);
    const notices: string[] = [];
    let revUnknown = false;
    const part = async <T>(name: string): Promise<T | undefined> => {
      const path = joinPath(dir, name);
      try {
        return await readJsonIfExists<T>(store, path);
      } catch (e) {
        if (!(e instanceof CorruptJsonError)) throw e;
        if (name === "meta.json") revUnknown = true;
        // 只複製一份備份、不刪原檔（原檔等下一次正常存檔時覆蓋）。備份檔名用內容雜湊，重複打開不會一直多出備份。
        // 備份也排進這一刷的寫入佇列：刪除時會等它、刪除後才到的會被擋掉；排到時原檔已經被換成正常內容就不備份
        const backup = await enqueueSave(dir, async () => {
          if (!(await store.exists(path))) return null;
          const bytes = await store.readBytes(path);
          try {
            JSON.parse(new TextDecoder().decode(bytes));
            return null;
          } catch {
            /* 還是壞的：備份 */
          }
          const target = `${path}.corrupt-${contentHash(bytes)}`;
          if (!(await store.exists(target))) await store.writeBytes(target, bytes);
          return target;
        });
        if (backup) notices.push(`這一刷的 ${name} 內容壞掉了，已經備份成 ${backup.split("/").pop()}，這部分先從空白開始。`);
        return undefined;
      }
    };
    const markdown = (await store.exists(joinPath(dir, "note.md"))) ? await readText(store, joinPath(dir, "note.md")) : "";
    const figures: Record<string, string> = {};
    for (const e of await store.list(joinPath(dir, "figures"))) {
      if (e.kind === "file") figures[`figures/${e.name}`] = await readText(store, joinPath(dir, "figures", e.name));
    }
    const meta = (await part<{ rev?: number; updatedAt?: string }>("meta.json")) ?? {};
    const a: Attempt = {
      id,
      markdown,
      figures,
      checkpoints: (await part<Attempt["checkpoints"]>("history.json")) ?? [],
      chat: (await part<Attempt["chat"]>("chat.json")) ?? [],
      annotations: normalizeAnnotations(await part("annotations.json")),
      coverage: normalizeCoverage(await part("coverage.json")),
      quizzes: normalizeQuizzes(await part("quizzes.json")),
      // 復原紀錄要是同一次存檔寫的（版本號和 meta.json 一樣）；版本檔壞掉、版本不明時不套用
      undo: revUnknown ? undefined : await readUndo(store, dir, meta.rev ?? 0),
      updatedAt: meta.updatedAt ?? new Date().toISOString(),
      rev: meta.rev ?? 0,
    };
    if (notices.length) a.loadNotices = notices;
    if (revUnknown) a.revUnknown = true;
    return a;
  } catch (e) {
    throw new Error(`讀不到這一刷的內容（${(e as Error).message}）。為了不覆蓋原有內容，先不開啟，請稍後再試。`);
  }
}

/**
 * 白板的復原紀錄（undo.json）。不是必要的資料：讀不到、內容壞掉、格式不對都當作沒有（不備份、不提醒、不擋住打開），
 * 從空的復原紀錄開始，和以前一樣。
 */
async function readUndo(store: FileStore, dir: string, rev: number): Promise<UndoSnapshot | undefined> {
  try {
    const u = await readJsonIfExists<UndoSnapshot>(store, joinPath(dir, "undo.json"));
    // 版本號要和 meta.json 一樣：只有 undo.json 沒寫成功時，留下的是比較舊的紀錄（白板文字剛好一樣也不能用；審查第 2 輪）
    return u && u.version === 1 && u.rev === rev && typeof u.docLength === "number" && typeof u.docHash === "string" && u.history != null ? u : undefined;
  } catch {
    return undefined;
  }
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
}

// 待存稿（畫面存檔失敗、還沒存下來的內容）放在 session/unsaved.ts
export { onLeftUnsaved, peekUnsaved };

/**
 * 匯出前：先等所有排隊中的存檔寫完（剛離開的那一刷可能還在寫，寫完才知道成功與否），
 * 再把已經離開、還沒存成功的內容重存（畫面還開著的由畫面自己存）。
 * 有任何一筆存不成功就丟出錯誤，不匯出磁碟上的舊內容。已經刪除（寫入被封鎖）的略過。
 */
export async function saveLeftUnsaved(store: FileStore): Promise<void> {
  await waitForAllSaves();
  const failed: string[] = [];
  for (const [dir, u] of leftUnsavedEntries()) {
    try {
      await saveAttemptAt(store, dir, u.attempt, new Set(), { rev: { current: u.attempt.rev }, closed: () => true });
    } catch (e) {
      if (!(e instanceof SaveConflictError) && !(e instanceof WritesBlockedError)) failed.push((e as Error).message);
    }
  }
  if (failed.length) throw new Error(`剛才離開的白板還有內容沒存成功（${failed.join("；")}），所以先不匯出（避免匯出舊的內容）。請稍後再試，或回到那一刷讓它自動恢復並重存。`);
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
    const snapshot = { ...a, rev: view.rev.current };
    try {
      const rev = await writeAttempt(store, dir, snapshot, written);
      view.rev.current = rev;
      forgetUnsaved(dir);
      return rev;
    } catch (e) {
      const closed = !!view.closed?.();
      if (e instanceof SaveConflictError) {
        // 別處已經存了比較新的：這份內容已經過時，不用留
        forgetUnsaved(dir);
      } else {
        // 其他錯誤：留下內容，重新打開或匯出前重存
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
    if (e instanceof WritesBlockedError && !view.skip?.()) rememberUnsaved(dir, { ...a, rev: view.rev.current }, !!view.closed?.());
    throw e;
  });
}

async function writeAttempt(store: FileStore, dir: string, a: Attempt, written: Set<string>): Promise<number> {
  // a.rev 是這個畫面上次讀到或存下的版本號；磁碟上比它新就不能覆蓋
  // 版本檔讀不出來就不存（不能當成 0，否則會蓋掉比較新的內容）；內容壞掉的（打開時已經備份）才當成 0
  let onDisk = 0;
  try {
    onDisk = (await readJsonIfExists<{ rev?: number }>(store, joinPath(dir, "meta.json")))?.rev ?? 0;
  } catch (e) {
    if (!(e instanceof CorruptJsonError)) throw e;
  }
  if (onDisk > a.rev) throw new SaveConflictError();
  for (const [path, svg] of Object.entries(a.figures)) {
    if (written.has(path) || !/^figures\/[^/]+$/.test(path)) continue;
    await writeText(store, joinPath(dir, path), svg);
    written.add(path);
  }
  await writeText(store, joinPath(dir, "note.md"), a.markdown);
  await writeJson(store, joinPath(dir, "history.json"), a.checkpoints);
  await writeJson(store, joinPath(dir, "chat.json"), a.chat);
  if (a.annotations.marks.length || a.annotations.runs.length) await writeJson(store, joinPath(dir, "annotations.json"), a.annotations);
  if (a.coverage) await writeJson(store, joinPath(dir, "coverage.json"), a.coverage);
  if (a.quizzes.length) await writeJson(store, joinPath(dir, "quizzes.json"), a.quizzes);
  // 白板的復原紀錄：重新打開後還能復原、重做。不是必要的資料：只有它寫不進去時不算存檔失敗
  // （白板、對話照常存好，也不會擋住匯出；審查第 1 輪）。舊的 undo.json 和新的白板內容雜湊對不上，打開時不會套用
  if (a.undo) {
    try {
      // 記下這次存檔的版本號：打開時和 meta.json 一樣才套用（沒寫成功時留下的舊檔不會被誤用）
      await writeJson(store, joinPath(dir, "undo.json"), { ...a.undo, rev: a.rev + 1 });
    } catch {
      /* 這次的復原紀錄沒存到：下次打開時從空的紀錄開始 */
    }
  }
  const rev = a.rev + 1;
  await writeJson(store, joinPath(dir, "meta.json"), { rev, updatedAt: new Date().toISOString() });
  return rev;
}
