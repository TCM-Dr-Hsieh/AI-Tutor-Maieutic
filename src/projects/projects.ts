/**
 * 專案：每個匯入的學習包就是一個專案（SPEC §15.1）。
 *
 *   projects/<packId>/project.json   匯入時間、版本、最後開啟時間
 *   projects/<packId>/pack/...       學習包原檔（唯讀）
 *
 * 專案 id 就是學習包的 id（學習包更新時不變，同步時用來對應）。
 */
import { joinPath, readJson, tryReadJson, writeJson, type FileStore } from "../storage/fs";
import type { PackJson } from "../pack/types";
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

export async function loadProject(store: FileStore, id: string): Promise<ProjectInfo> {
  const meta = (await tryReadJson<ProjectMeta>(store, metaPath(id))) ?? null;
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
  const now = new Date().toISOString();
  const old = await tryReadJson<ProjectMeta>(store, metaPath(id));
  const meta: ProjectMeta = { id, packVersion: plan.pack.version, importedAt: old?.importedAt ?? now, updatedAt: now, lastOpenedAt: old?.lastOpenedAt, lastNav: old?.lastNav, importing: true };
  await writeJson(store, metaPath(id), meta);
  await store.remove(packPath(id));
  const entries = [...files];
  let done = 0;
  for (const [rel, data] of entries) {
    await store.writeBytes(packPath(id, rel), data);
    onProgress?.(++done, entries.length);
  }
  delete meta.importing;
  await writeJson(store, metaPath(id), meta);
  return loadProject(store, id);
}

export async function deleteProject(store: FileStore, id: string): Promise<void> {
  await store.remove(projectDir(id));
}

export async function touchProject(store: FileStore, id: string): Promise<void> {
  const meta = await tryReadJson<ProjectMeta>(store, metaPath(id));
  if (!meta || meta.importing) return;
  await writeJson(store, metaPath(id), { ...meta, lastOpenedAt: new Date().toISOString() });
}

/** 記住上次看到的位置（「開始學習」從這裡接著看）。 */
export async function setLastNav(store: FileStore, id: string, navKey: string): Promise<void> {
  const meta = await tryReadJson<ProjectMeta>(store, metaPath(id));
  if (!meta || meta.importing || meta.lastNav === navKey) return;
  await writeJson(store, metaPath(id), { ...meta, lastNav: navKey });
}

export async function readPackJson(store: FileStore, id: string): Promise<PackJson> {
  return readJson<PackJson>(store, packPath(id, "pack.json"));
}
