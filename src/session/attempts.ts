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
import { joinPath, readText, tryReadJson, writeJson, writeText, type FileStore } from "../storage/fs";
import { PROJECTS_DIR } from "../projects/projects";
import { sessionKey, type Attempt, type AttemptIndex, type AttemptMeta, type SessionRef } from "./types";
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

export async function readIndex(store: FileStore, projectId: string, s: SessionRef): Promise<AttemptIndex> {
  return (await tryReadJson<AttemptIndex>(store, indexPath(projectId, s))) ?? { attempts: [] };
}

/** 畫面上顯示的刷題紀錄（不含已刪除的）。 */
export async function listAttempts(store: FileStore, projectId: string, s: SessionRef): Promise<{ attempts: AttemptMeta[]; lastId?: string }> {
  const idx = await readIndex(store, projectId, s);
  const attempts = idx.attempts.filter((a) => !a.deleted);
  return { attempts, lastId: attempts.some((a) => a.id === idx.lastId) ? idx.lastId : attempts[attempts.length - 1]?.id };
}

export async function createAttempt(store: FileStore, projectId: string, s: SessionRef, name?: string): Promise<AttemptMeta> {
  const idx = await readIndex(store, projectId, s);
  const meta: AttemptMeta = { id: uid(), name: name?.trim() || nextAttemptName(idx.attempts), createdAt: new Date().toISOString() };
  await writeJson(store, indexPath(projectId, s), { attempts: [...idx.attempts, meta], lastId: meta.id } satisfies AttemptIndex);
  return meta;
}

export async function renameAttempt(store: FileStore, projectId: string, s: SessionRef, id: string, name: string): Promise<void> {
  const clean = name.trim().slice(0, 40);
  if (!clean) return;
  const idx = await readIndex(store, projectId, s);
  await writeJson(store, indexPath(projectId, s), { ...idx, attempts: idx.attempts.map((a) => (a.id === id ? { ...a, name: clean } : a)) });
}

/** 刪除一刷：清單留下刪除標記、刪掉內容。評分紀錄不刪（SPEC §13.5）。 */
export async function deleteAttempt(store: FileStore, projectId: string, s: SessionRef, id: string): Promise<void> {
  const idx = await readIndex(store, projectId, s);
  const now = new Date().toISOString();
  await writeJson(store, indexPath(projectId, s), {
    ...idx,
    attempts: idx.attempts.map((a) => (a.id === id ? { ...a, deleted: true, deletedAt: now } : a)),
    lastId: idx.lastId === id ? undefined : idx.lastId,
  });
  await store.remove(attemptDir(projectId, s, id));
}

export async function setLastAttempt(store: FileStore, projectId: string, s: SessionRef, id: string): Promise<void> {
  const idx = await readIndex(store, projectId, s);
  if (idx.lastId === id) return;
  await writeJson(store, indexPath(projectId, s), { ...idx, lastId: id });
}

export function emptyAttempt(id: string): Attempt {
  return { id, markdown: "", figures: {}, checkpoints: [], chat: [], annotations: emptyAnnotations(), coverage: null, quizzes: [], updatedAt: new Date().toISOString(), rev: 0 };
}

export function loadAttempt(store: FileStore, projectId: string, s: SessionRef, id: string): Promise<Attempt> {
  return loadAttemptAt(store, attemptDir(projectId, s, id), id);
}

/** 讀取一個資料夾裡的白板與對話（各刷、學習總導師的對話共用同一個格式） */
export async function loadAttemptAt(store: FileStore, dir: string, id: string): Promise<Attempt> {
  if (!(await store.exists(dir))) return emptyAttempt(id);
  const markdown = (await store.exists(joinPath(dir, "note.md"))) ? await readText(store, joinPath(dir, "note.md")) : "";
  const figures: Record<string, string> = {};
  for (const e of await store.list(joinPath(dir, "figures"))) {
    if (e.kind === "file") figures[`figures/${e.name}`] = await readText(store, joinPath(dir, "figures", e.name));
  }
  const meta = (await tryReadJson<{ rev?: number; updatedAt?: string }>(store, joinPath(dir, "meta.json"))) ?? {};
  return {
    id,
    markdown,
    figures,
    checkpoints: (await tryReadJson(store, joinPath(dir, "history.json"))) ?? [],
    chat: (await tryReadJson(store, joinPath(dir, "chat.json"))) ?? [],
    annotations: normalizeAnnotations(await tryReadJson(store, joinPath(dir, "annotations.json"))),
    coverage: normalizeCoverage(await tryReadJson(store, joinPath(dir, "coverage.json"))),
    quizzes: normalizeQuizzes(await tryReadJson(store, joinPath(dir, "quizzes.json"))),
    updatedAt: meta.updatedAt ?? new Date().toISOString(),
    rev: meta.rev ?? 0,
  };
}

/**
 * 儲存一刷。圖檔不可變：已經寫過的路徑不再寫（written 由呼叫端保存）。
 * 回傳新的版本號。
 */
export function saveAttempt(store: FileStore, projectId: string, s: SessionRef, a: Attempt, written: Set<string>): Promise<number> {
  return saveAttemptAt(store, attemptDir(projectId, s, a.id), a, written);
}

export async function saveAttemptAt(store: FileStore, dir: string, a: Attempt, written: Set<string>): Promise<number> {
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
  const rev = a.rev + 1;
  await writeJson(store, joinPath(dir, "meta.json"), { rev, updatedAt: new Date().toISOString() });
  return rev;
}
