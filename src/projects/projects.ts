// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 專案：每個匯入的學習包就是一個專案（SPEC §15.1）。
 *
 *   projects/<packId>/project.json   匯入時間、版本、最後開啟時間
 *   projects/<packId>/pack/...       學習包原檔（唯讀）
 *
 * 專案 id 就是學習包的 id（學習包更新時不變，同步時用來對應）。
 */
import { CorruptJsonError, joinPath, readJson, readJsonIfExists, tryReadJson, walk, writeJson, type FileStore } from "../storage/fs";
import type { PackJson } from "../pack/types";
import { blockWritesUnder, trackDeletion, unblockWritesUnder, waitForSavesUnder } from "../storage/saveQueue";
import { emptyTrash, moveToTrash, type DeleteResult } from "../storage/trash";
import { forgetUnsavedUnder } from "../session/unsaved";
import type { PackFiles, Report } from "../pack/validate";
import { validatePack } from "../pack/validate";

export const PROJECTS_DIR = "projects";

export interface ProjectMeta {
  id: string;
  packVersion: string;
  importedAt: string;
  updatedAt: string;
  lastOpenedAt?: string;
  /** 上次看到的位置（導覽鍵，例如 lecture:ch01/s01） */
  lastNav?: string;
  /** 匯入進行中；匯入中途中斷時保留為 true，畫面提示重新匯入 */
  importing?: boolean;
}

export interface ProjectInfo {
  id: string;
  meta: ProjectMeta | null;
  pack: PackJson | null;
  /** 無法讀取的原因（匯入未完成、pack.json 壞掉…） */
  problem?: string;
}

export const projectDir = (id: string): string => joinPath(PROJECTS_DIR, id);
export const packPath = (id: string, rel = ""): string => joinPath(PROJECTS_DIR, id, "pack", rel);
const metaPath = (id: string): string => joinPath(PROJECTS_DIR, id, "project.json");

export async function listProjects(store: FileStore): Promise<ProjectInfo[]> {
  const out: ProjectInfo[] = [];
  for (const e of await store.list(PROJECTS_DIR)) {
    if (e.kind !== "dir") continue;
    out.push(await loadProject(store, e.name));
  }
  return out.sort((a, b) => (b.meta?.lastOpenedAt ?? "").localeCompare(a.meta?.lastOpenedAt ?? "") || (a.pack?.title ?? a.id).localeCompare(b.pack?.title ?? b.id));
}

/** 讀取專案。整段在專案鎖裡：更新學習包途中開啟，會等更新完成再讀（不會讀到換到一半的教材） */
export function loadProject(store: FileStore, id: string): Promise<ProjectInfo> {
  return withPackLock(id, () => loadUnlocked(store, id));
}

async function loadUnlocked(store: FileStore, id: string): Promise<ProjectInfo> {
  let meta = (await tryReadJson<ProjectMeta>(store, metaPath(id))) ?? null;
  // 上次更新學習包中途失敗、但暫存裡有完整的新版：自動從暫存復原，之後重讀一次
  if (meta?.importing) {
    await recoverUnlocked(store, id);
    meta = (await tryReadJson<ProjectMeta>(store, metaPath(id))) ?? null;
  }
  if (meta?.importing) return { id, meta, pack: null, problem: "匯入未完成，請重新匯入這個學習包" };
  const pack = (await tryReadJson<PackJson>(store, packPath(id, "pack.json"))) ?? null;
  if (!pack) return { id, meta, pack: null, problem: "學習包的 pack.json 不見或損壞，請重新匯入" };
  return { id, meta, pack };
}

/** 比較語意化版本號：a > b 回傳正數。 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10));
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10));
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

export interface ImportPlan {
  report: Report;
  pack: PackJson | null;
  /** 已經有同一個學習包（同 id）時的現況 */
  existing: ProjectInfo | null;
  /** 新版本與現有版本的比較：正數 = 較新 */
  versionDelta: number | null;
}

/** 匯入前的檢查：格式檢查，以及是否已有同一個學習包。 */
export async function planImport(store: FileStore, files: PackFiles): Promise<ImportPlan> {
  const report = validatePack(files);
  const pack = report.ok ? (report.pack as unknown as PackJson) : null;
  let existing: ProjectInfo | null = null;
  let versionDelta: number | null = null;
  if (pack && (await store.exists(projectDir(pack.id)))) {
    existing = await loadProject(store, pack.id);
    if (existing.pack) versionDelta = compareVersions(pack.version, existing.pack.version);
  }
  return { report, pack, existing, versionDelta };
}

/**
 * 寫入學習包（新匯入或取代舊版本）。呼叫前必須先 planImport 且沒有錯誤。
 * 先標記 importing，全部寫完才清除；中途中斷時 loadProject 會回報「匯入未完成」。
 */
export async function importPack(store: FileStore, files: PackFiles, plan: ImportPlan, onProgress?: (done: number, total: number) => void): Promise<ProjectInfo> {
  if (!plan.pack) throw new Error("學習包有錯誤，不能匯入");
  const id = plan.pack.id;
  // 整個匯入期間鎖住這個專案：同時開啟專案時的自動復原會等匯入結束再判斷，不會刪掉剛寫好的教材
  const pack = plan.pack;
  // 同一個學習包刪除後再匯入：解除刪除時的寫入封鎖
  unblockWritesUnder(projectDir(id));
  await withPackLock(id, () => writePack(store, id, files, pack, onProgress));
  return loadProject(store, id);
}

/** project.json：不存在回傳 undefined；存在但讀不出來就丟出錯誤（匯入時不能當成「沒有」） */
async function readMetaStrict(store: FileStore, id: string): Promise<ProjectMeta | undefined> {
  try {
    return await readJsonIfExists<ProjectMeta>(store, metaPath(id));
  } catch (e) {
    throw new Error(`讀不到這個專案的 project.json（${(e as Error).message}）。為了不刪掉可能需要的教材備份，先不匯入，請稍後再試。`);
  }
}

async function writePack(store: FileStore, id: string, files: PackFiles, pack: PackJson, onProgress?: (done: number, total: number) => void): Promise<void> {
  const now = new Date().toISOString();
  let old = await readMetaStrict(store, id);
  const entries = [...files];
  const staging = stagingPath(id);
  // 0. 上次更新失敗、連復原也失敗時，完整的新版只剩暫存這一份（有完成標記）：先復原；復原不了就不匯入、不刪暫存
  if (old?.importing && (await stagingFiles(store, id, true))) {
    if (!(await recoverUnlocked(store, id))) {
      throw new Error("上次更新的教材還沒復原成功（完整的新版保留在暫存 pack.next）。請確認磁碟正常、重新開啟這個專案後再匯入。");
    }
    old = await readMetaStrict(store, id);
  }
  // 1. 先把新版完整寫到暫存資料夾，最後寫完成標記（列出所有檔案）：中途失敗時刪掉暫存，原本的教材完全不動
  await store.remove(staging);
  let done = 0;
  try {
    for (const [rel, data] of entries) {
      await store.writeBytes(joinPath(staging, rel), data);
      onProgress?.(++done, entries.length * 2);
    }
    await writeJson(store, joinPath(staging, STAGING_MARK), { files: entries.map(([rel]) => rel) });
  } catch (e) {
    await store.remove(staging).catch(() => undefined);
    throw e;
  }
  // 2. 暫存寫完了才換掉舊版。刪除舊版或寫入新版任何一步失敗，都從暫存（完整的新版）復原；
  //    連復原也失敗時保留暫存與「匯入中」標記，下次開啟專案時自動復原（loadProject）
  const meta: ProjectMeta = { id, packVersion: pack.version, importedAt: old?.importedAt ?? now, updatedAt: now, lastOpenedAt: old?.lastOpenedAt, lastNav: old?.lastNav, importing: true };
  await writeJson(store, metaPath(id), meta);
  try {
    await store.remove(packPath(id));
    for (const [rel, data] of entries) {
      await store.writeBytes(packPath(id, rel), data);
      onProgress?.(++done, entries.length * 2);
    }
  } catch (e) {
    if (!(await recoverUnlocked(store, id))) throw e;
    return;
  }
  delete meta.importing;
  await writeJson(store, metaPath(id), meta);
  await store.remove(staging);
}

/**
 * 從暫存（完整的新版）復原 pack/；成功就清掉「匯入中」標記與暫存。
 * 和匯入共用同一把鎖：同時讀兩次專案清單（開發版）、或匯入途中開啟專案時，都會排隊，
 * 輪到時再確認一次，不會刪掉匯入或前一次復原剛寫好的教材。
 */
/** 呼叫端必須已經拿到這個專案的鎖 */
async function recoverUnlocked(store: FileStore, id: string): Promise<boolean> {
  const meta = await tryReadJson<ProjectMeta>(store, metaPath(id));
  if (!meta?.importing) return true; // 已經復原了，或匯入已經完成
  const staging = stagingPath(id);
  // 暫存要有完成標記，而且標記列出的每個檔案都在，才是完整的新版（只有 pack.json 的暫存不算）
  const files = await stagingFiles(store, id);
  if (!files) return false;
  try {
    for (const rel of files) if (!(await store.exists(joinPath(staging, rel)))) return false;
    await store.remove(packPath(id));
    await copyDir(store, staging, packPath(id));
    await store.remove(packPath(id, STAGING_MARK));
    for (const rel of files) if (!(await store.exists(packPath(id, rel)))) return false;
    const done: ProjectMeta = { ...meta };
    delete done.importing;
    await writeJson(store, metaPath(id), done);
    await store.remove(staging);
    return true;
  } catch {
    return false;
  }
}

/**
 * 每個專案一把鎖：匯入、從暫存復原、刪除專案、改 project.json 依序進行（App 只有一個視窗，在程式裡排隊就夠了）。
 * 復原在鎖裡面重新確認「還在匯入中、暫存還完整」才動 pack/。
 */
const packLocks = new Map<string, Promise<unknown>>();

function withPackLock<T>(id: string, job: () => Promise<T>): Promise<T> {
  const prev = packLocks.get(id) ?? Promise.resolve();
  const p = prev.catch(() => undefined).then(job);
  packLocks.set(id, p);
  void p
    .catch(() => undefined)
    .finally(() => {
      if (packLocks.get(id) === p) packLocks.delete(id);
    });
  return p;
}

/** 更新學習包時的暫存資料夾 */
const stagingPath = (id: string): string => joinPath(PROJECTS_DIR, id, "pack.next");
/** 暫存寫完的標記（列出所有檔案）。學習包打包時略過點開頭的檔案，所以不會和教材撞名 */
const STAGING_MARK = ".staging-complete.json";

/**
 * 暫存是否完整：有完成標記才回傳檔案清單；標記不存在或內容壞掉回傳 null。
 * 標記存在但暫時讀不到：strict 時丟出錯誤（匯入前不能因此把可能是唯一完整的副本當成不完整刪掉），
 * 不是 strict 時回傳 null（復原先不動，保留「匯入中」標記，下次再試）。
 */
async function stagingFiles(store: FileStore, id: string, strict = false): Promise<string[] | null> {
  let mark: { files?: unknown } | undefined;
  try {
    mark = await readJsonIfExists<{ files?: unknown }>(store, joinPath(stagingPath(id), STAGING_MARK));
  } catch (e) {
    // 標記內容壞掉：改用學習包檢查器直接檢查暫存本身（通過就是完整的新版，可以復原；
    // 沒通過代表暫存本身就缺檔，不是可以救回的副本）
    if (e instanceof CorruptJsonError) return stagingFilesByCheck(store, id).catch(() => null);
    if (!strict) return null;
    throw new Error(`讀不到教材暫存的完成標記（${(e as Error).message}）。為了不刪掉可能是唯一完整的教材副本，先不匯入，請稍後再試。`);
  }
  return Array.isArray(mark?.files) && mark.files.every((f) => typeof f === "string") ? (mark.files as string[]) : null;
}

/** 完成標記壞掉時：把暫存讀進來，用匯入時同一個學習包檢查器檢查；沒有錯誤才回傳檔案清單 */
async function stagingFilesByCheck(store: FileStore, id: string): Promise<string[] | null> {
  const staging = stagingPath(id);
  const rels = (await walk(store, staging)).filter((rel) => rel !== STAGING_MARK);
  const files: PackFiles = new Map();
  for (const rel of rels) files.set(rel, await store.readBytes(joinPath(staging, rel)));
  return validatePack(files).issues.some((i) => i.level === "error") ? null : rels;
}

/** 複製整個資料夾（更新學習包失敗時從暫存復原） */
async function copyDir(store: FileStore, from: string, to: string): Promise<void> {
  for (const e of await store.list(from)) {
    if (e.kind === "dir") await copyDir(store, joinPath(from, e.name), joinPath(to, e.name));
    else await store.writeBytes(joinPath(to, e.name), await store.readBytes(joinPath(from, e.name)));
  }
}

export function deleteProject(store: FileStore, id: string): Promise<DeleteResult> {
  // 一呼叫就記成「正在刪除」，還在等這個專案的鎖的時候也算（關窗、匯出前會等它做完：第 59 輪審查）
  return trackDeletion(() =>
    withPackLock(id, async () => {
      // 先封鎖這個專案底下的新寫入（白板、刷題清單、評分紀錄、自訂指引…），再等已經在寫的寫完：刪除後不會又被寫回來
      blockWritesUnder(projectDir(id));
      try {
        await waitForSavesUnder(projectDir(id));
        // 整個專案搬進垃圾桶：搬過去就算刪除了（不在專案清單上）；裡面有檔案被占用時搬不走，專案完全沒動
        // （第 62 輪審查：原本直接刪，刪到一半失敗時，缺資料的專案留在清單上）
        await moveToTrash(store, projectDir(id));
      } catch (e) {
        // 刪除失敗：專案還在，解除封鎖（否則之後一直不能存檔）
        unblockWritesUnder(projectDir(id));
        throw e;
      }
      // 刪除成功：這個專案的待存稿一起丟掉（不會擋住匯出，重新匯入後也不會被寫回來）
      forgetUnsavedUnder(projectDir(id));
      return { leftover: await emptyTrash(store) };
    }),
  );
}

export function touchProject(store: FileStore, id: string): Promise<void> {
  // 和匯入排隊：不會讀到匯入前的 project.json、寫回時把「匯入中」標記蓋掉
  return withPackLock(id, async () => {
    const meta = await tryReadJson<ProjectMeta>(store, metaPath(id));
    if (!meta || meta.importing) return;
    await writeJson(store, metaPath(id), { ...meta, lastOpenedAt: new Date().toISOString() });
  });
}

/** 記住上次看到的位置（「開始學習」從這裡接著看）。 */
export function setLastNav(store: FileStore, id: string, navKey: string): Promise<void> {
  return withPackLock(id, async () => {
    const meta = await tryReadJson<ProjectMeta>(store, metaPath(id));
    if (!meta || meta.importing || meta.lastNav === navKey) return;
    await writeJson(store, metaPath(id), { ...meta, lastNav: navKey });
  });
}

export async function readPackJson(store: FileStore, id: string): Promise<PackJson> {
  return readJson<PackJson>(store, packPath(id, "pack.json"));
}
