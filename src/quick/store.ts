// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 快速學習的存取（SPEC §8.4.8）：
 *
 *   quick/index.json                     章節清單（名稱、建立時間、刪除標記）
 *   quick/<章節 id>/chapter.json         科目、程度
 *   quick/<章節 id>/intro.md             課程簡介（30,000 字以內）
 *   quick/<章節 id>/resources.json       共用學習資源（Attachment 的格式）
 *   quick/<章節 id>/attachments/         共用學習資源的原檔、轉好的文字（和對話附件同一個格式）
 *   quick/<章節 id>/notes/index.json     筆記清單（名稱、建立時間、學習目標、刪除標記）
 *   quick/<章節 id>/notes/<筆記 id>/     和一刷同一個格式（session/attempts.ts）
 *   quick/<章節 id>/analytics/           評分紀錄（session/analytics.ts）
 *
 * 清單的寫入都排進那個清單的寫入佇列（一次改一筆）；刪除章節、筆記用 deleteFolderSafely（§5.8）：
 * 封鎖寫入、等排隊中的存檔、清單寫上刪除標記、整個資料夾搬進垃圾桶、丟掉待存稿。
 */
import { removeAttachments } from "../attach/store";
import type { Attachment } from "../attach/types";
import { deleteFolderSafely, loadAttemptAt, uid } from "../session/attempts";
import type { Attempt, AttemptMeta } from "../session/types";
import { joinPath, readJsonIfExists, readText, writeJson, writeText, type FileStore } from "../storage/fs";
import { enqueueSave, readInQueue } from "../storage/saveQueue";
import type { DeleteResult } from "../storage/trash";

import { CHAPTERS_INDEX, chapterDir, noteDir, notesIndexPath, QUICK_DIR, resourcesPath } from "./paths";

export { CHAPTERS_INDEX, chapterDir, noteDir, notesIndexPath, QUICK_DIR, resourcesPath };
/** 課程簡介的字數上限（和講義整份放進上下文的上限一樣） */
export const INTRO_LIMIT = 30000;
/** 名稱、程度、學習目標的上限 */
export const NAME_LIMIT = 40;
export const AUDIENCE_LIMIT = 60;
export const MAX_OBJECTIVES = 10;
export const OBJECTIVE_LIMIT = 200;
/** 科目：和學習包的 subjectProfile 一樣 */
export const SUBJECTS = ["general", "math", "science", "language", "humanities", "programming"] as const;

export type ChapterMeta = AttemptMeta;

export interface QuickNoteMeta extends AttemptMeta {
  /** 學習目標（選填；SPEC §8.4.3） */
  objectives?: string[];
}

export interface ChapterSettings {
  subjectProfile: string;
  /** 程度（選填） */
  audience: string;
}

interface ChapterIndex {
  chapters: ChapterMeta[];
  lastId?: string;
}

interface NoteIndex {
  notes: QuickNoteMeta[];
  lastId?: string;
}

const settingsPath = (id: string) => joinPath(QUICK_DIR, id, "chapter.json");
export const introPath = (id: string): string => joinPath(QUICK_DIR, id, "intro.md");

/** 名稱：去掉前後空白、最多 40 字 */
export const cleanName = (name: string): string => [...name.trim()].slice(0, NAME_LIMIT).join("");

/** 預設名稱「章節 N」「筆記 N」：N 取現有（含已刪除的）同樣格式中最大的 +1，避免重複編號 */
export function nextName(prefix: string, all: AttemptMeta[]): string {
  let max = 0;
  const re = new RegExp(`^${prefix}\\s*(\\d+)$`);
  for (const a of all) {
    const m = re.exec(a.name.trim());
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix} ${max + 1}`;
}

/** 學習目標：去掉空白行，最多 10 個、每個最多 200 字 */
export function cleanObjectives(list: string[]): string[] {
  return list
    .map((o) => o.replace(/^\s*(?:\d+[.、)）]|[-*•])\s*/, "").trim())
    .filter(Boolean)
    .slice(0, MAX_OBJECTIVES)
    .map((o) => [...o].slice(0, OBJECTIVE_LIMIT).join(""));
}

// ---------------------------------------------------------------------------
// 章節清單
// ---------------------------------------------------------------------------

/** 讀清單：不存在時是空的；存在但讀不出來就丟出錯誤（不能當成空清單，否則建立新章節會把清單蓋掉） */
async function readChapterIndex(store: FileStore): Promise<ChapterIndex> {
  try {
    return (await readJsonIfExists<ChapterIndex>(store, CHAPTERS_INDEX)) ?? { chapters: [] };
  } catch (e) {
    throw new Error(`讀不到快速學習的章節清單（${(e as Error).message}），請稍後再試。`);
  }
}

const updateChapters = <T>(job: () => Promise<T>): Promise<T> => enqueueSave(CHAPTERS_INDEX, job);

/** 畫面上顯示的章節：照建立的順序（不含已刪除的） */
export async function listChapters(store: FileStore): Promise<ChapterMeta[]> {
  return (await readChapterIndex(store)).chapters.filter((c) => !c.deleted);
}

export function createChapter(store: FileStore, name?: string, now = new Date()): Promise<ChapterMeta> {
  return updateChapters(async () => {
    const idx = await readChapterIndex(store);
    const meta: ChapterMeta = { id: uid(), name: cleanName(name ?? "") || nextName("章節", idx.chapters), createdAt: now.toISOString() };
    await writeJson(store, CHAPTERS_INDEX, { ...idx, chapters: [...idx.chapters, meta], lastId: meta.id } satisfies ChapterIndex);
    return meta;
  });
}

export function renameChapter(store: FileStore, id: string, name: string): Promise<void> {
  const clean = cleanName(name);
  if (!clean) return Promise.resolve();
  return updateChapters(async () => {
    const idx = await readChapterIndex(store);
    await writeJson(store, CHAPTERS_INDEX, { ...idx, chapters: idx.chapters.map((c) => (c.id === id ? { ...c, name: clean } : c)) });
  });
}

/** 刪除章節：課程簡介、共用資源、所有筆記、評分紀錄一起刪（整個資料夾搬進垃圾桶，SPEC §8.4.7） */
export function deleteChapter(store: FileStore, id: string): Promise<DeleteResult> {
  return updateChapters(() => deleteFolderSafely(store, chapterDir(id), { path: CHAPTERS_INDEX, key: "chapters", id }));
}

// ---------------------------------------------------------------------------
// 章節的設定與課程簡介
// ---------------------------------------------------------------------------

export function normalizeSettings(raw: unknown): ChapterSettings {
  const o = (raw ?? {}) as Partial<ChapterSettings>;
  const subject = typeof o.subjectProfile === "string" && (SUBJECTS as readonly string[]).includes(o.subjectProfile) ? o.subjectProfile : "general";
  const audience = typeof o.audience === "string" ? [...o.audience.trim()].slice(0, AUDIENCE_LIMIT).join("") : "";
  return { subjectProfile: subject, audience };
}

export async function readChapterSettings(store: FileStore, id: string): Promise<ChapterSettings> {
  return normalizeSettings(await readJsonIfExists(store, settingsPath(id)));
}

export function saveChapterSettings(store: FileStore, id: string, s: ChapterSettings): Promise<void> {
  return enqueueSave(settingsPath(id), () => writeJson(store, settingsPath(id), normalizeSettings(s)));
}

/** 課程簡介；沒有時是空字串。暫時讀不到就丟出錯誤（畫面不能當成空白，否則自動存檔會蓋掉原本的） */
export function readIntro(store: FileStore, id: string): Promise<string> {
  // 排進 intro.md 的佇列：前面還在寫的存檔寫完才讀（剛離開主頁、最後一筆還在寫時打開筆記，讀到的是新版；第一輪複查）
  return readInQueue(introPath(id), async () => {
    const p = introPath(id);
    return (await store.exists(p)) ? readText(store, p) : "";
  });
}

/** 存課程簡介（超過上限的截掉）。畫面用 introSave.ts 的 saveIntro（比已經寫進去的新才寫） */
export function writeIntro(store: FileStore, id: string, text: string): Promise<void> {
  return writeIntroIn(store, id, text, (write) => write());
}

/** 在 intro.md 的寫入佇列裡決定要不要寫：write() 寫入（超過上限的截掉） */
export function writeIntroIn<T>(store: FileStore, id: string, text: string, job: (write: () => Promise<void>) => Promise<T>): Promise<T> {
  const clean = text.length > INTRO_LIMIT ? text.slice(0, INTRO_LIMIT) : text;
  return enqueueSave(introPath(id), () => job(() => writeText(store, introPath(id), clean)));
}

// ---------------------------------------------------------------------------
// 共用學習資源（和對話附件同一個格式：原檔、轉好的文字在 attachments/）
// ---------------------------------------------------------------------------

function validResource(a: unknown): a is Attachment {
  const r = a as Attachment;
  return !!r && typeof r.id === "string" && typeof r.name === "string" && typeof r.path === "string" && typeof r.kind === "string" && r.kind !== "video";
}

/** 清單原本的每一筆。讀不到、不是 JSON、不是陣列時丟出錯誤（存新的時才不會蓋掉清單） */
async function readResourceIndex(store: FileStore, id: string): Promise<unknown[]> {
  let raw: unknown;
  try {
    raw = (await readJsonIfExists<unknown>(store, resourcesPath(id))) ?? [];
  } catch (e) {
    throw new Error(`讀不到共用學習資源的清單（${(e as Error).message}），請稍後再試。`);
  }
  if (!Array.isArray(raw)) throw new Error("共用學習資源的清單壞掉了（resources.json）。");
  return raw;
}

/** 共用學習資源（匯入的順序）；格式不對的略過 */
export async function listResources(store: FileStore, id: string): Promise<Attachment[]> {
  return (await readResourceIndex(store, id)).filter(validResource);
}

/**
 * 加進清單（檔案已經存進章節的 attachments/）。清單寫不進去時把剛存的檔案刪掉，丟出錯誤
 */
export function appendResources(store: FileStore, id: string, items: Attachment[]): Promise<void> {
  if (!items.length) return Promise.resolve();
  return enqueueSave(resourcesPath(id), async () => {
    try {
      const raw = await readResourceIndex(store, id);
      await writeJson(store, resourcesPath(id), [...raw, ...items]);
    } catch (e) {
      await removeAttachments(store, chapterDir(id), items).catch(() => undefined);
      throw e;
    }
  });
}

/** 刪除一個共用資源：先從清單拿掉，再刪檔（刪不掉的記進待刪清單，之後再刪） */
export function removeResource(store: FileStore, chapterId: string, resourceId: string): Promise<void> {
  return enqueueSave(resourcesPath(chapterId), async () => {
    const raw = await readResourceIndex(store, chapterId);
    const gone = raw.filter((a): a is Attachment => validResource(a) && a.id === resourceId);
    if (!gone.length) return;
    await writeJson(store, resourcesPath(chapterId), raw.filter((a) => !(validResource(a) && a.id === resourceId)));
    await removeAttachments(store, chapterDir(chapterId), gone).catch(() => undefined);
  });
}

// ---------------------------------------------------------------------------
// 筆記清單
// ---------------------------------------------------------------------------

async function readNoteIndex(store: FileStore, chapterId: string): Promise<NoteIndex> {
  try {
    return (await readJsonIfExists<NoteIndex>(store, notesIndexPath(chapterId))) ?? { notes: [] };
  } catch (e) {
    throw new Error(`讀不到筆記清單（${(e as Error).message}），請稍後再試。`);
  }
}

const updateNotes = <T>(chapterId: string, job: () => Promise<T>): Promise<T> => enqueueSave(notesIndexPath(chapterId), job);

/** 畫面上顯示的筆記：照建立的順序（不含已刪除的） */
export async function listNotes(store: FileStore, chapterId: string): Promise<QuickNoteMeta[]> {
  return (await readNoteIndex(store, chapterId)).notes.filter((n) => !n.deleted);
}

/** 所有筆記（含已刪除的；總導師分辨評分紀錄屬於已刪除的筆記用） */
export async function listAllNotes(store: FileStore, chapterId: string): Promise<QuickNoteMeta[]> {
  return (await readNoteIndex(store, chapterId)).notes;
}

export function createNote(store: FileStore, chapterId: string, name?: string, now = new Date()): Promise<QuickNoteMeta> {
  return updateNotes(chapterId, async () => {
    const idx = await readNoteIndex(store, chapterId);
    const meta: QuickNoteMeta = { id: uid(), name: cleanName(name ?? "") || nextName("筆記", idx.notes), createdAt: now.toISOString() };
    await writeJson(store, notesIndexPath(chapterId), { ...idx, notes: [...idx.notes, meta], lastId: meta.id } satisfies NoteIndex);
    return meta;
  });
}

function updateNote(store: FileStore, chapterId: string, noteId: string, fn: (n: QuickNoteMeta) => QuickNoteMeta): Promise<void> {
  return updateNotes(chapterId, async () => {
    const idx = await readNoteIndex(store, chapterId);
    if (!idx.notes.some((n) => n.id === noteId && !n.deleted)) throw new Error("這個筆記已經刪除了。");
    await writeJson(store, notesIndexPath(chapterId), { ...idx, notes: idx.notes.map((n) => (n.id === noteId ? fn(n) : n)) });
  });
}

export function renameNote(store: FileStore, chapterId: string, noteId: string, name: string): Promise<void> {
  const clean = cleanName(name);
  if (!clean) return Promise.resolve();
  return updateNote(store, chapterId, noteId, (n) => ({ ...n, name: clean }));
}

/** 存學習目標（清掉空白行、超過的截掉）；回傳存下來的 */
export async function setNoteObjectives(store: FileStore, chapterId: string, noteId: string, objectives: string[]): Promise<string[]> {
  const clean = cleanObjectives(objectives);
  await updateNote(store, chapterId, noteId, (n) => {
    const { objectives: _old, ...rest } = n;
    return clean.length ? { ...rest, objectives: clean } : rest;
  });
  return clean;
}

/** 刪除筆記：和刪除一刷一樣（評分紀錄保留，SPEC §8.4.3） */
export function deleteNote(store: FileStore, chapterId: string, noteId: string): Promise<DeleteResult> {
  return updateNotes(chapterId, () => deleteFolderSafely(store, noteDir(chapterId, noteId), { path: notesIndexPath(chapterId), key: "notes", id: noteId }));
}

/** 讀一個筆記的內容（總導師、匯出用；畫面用 openAttemptAt） */
export function loadNote(store: FileStore, chapterId: string, noteId: string): Promise<Attempt> {
  return loadAttemptAt(store, noteDir(chapterId, noteId), noteId);
}

/** 筆記至少存過一次（只打開沒寫不算） */
export function noteStarted(store: FileStore, chapterId: string, noteId: string): Promise<boolean> {
  return store.exists(joinPath(noteDir(chapterId, noteId), "meta.json"));
}

/** 筆記最後修改的時間（meta.json；沒有存過時 undefined） */
export async function noteUpdatedAt(store: FileStore, chapterId: string, noteId: string): Promise<string | undefined> {
  try {
    return (await readJsonIfExists<{ updatedAt?: string }>(store, joinPath(noteDir(chapterId, noteId), "meta.json")))?.updatedAt;
  } catch {
    return undefined;
  }
}
