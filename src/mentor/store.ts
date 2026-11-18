/**
 * 學習總導師的存取（SPEC §12.5、§15.1）：
 *
 *   tutor/profile.md                       學習者畫像
 *   tutor/conversations/index.json         對話清單（含刪除標記）
 *   tutor/conversations/<id>/note.md …     白板、圖檔、diff 點、對話（和每一刷同一個格式）
 */
import { joinPath, readJsonIfExists, readText, writeJson, writeText, type FileStore } from "../storage/fs";
import { enqueueSave } from "../storage/saveQueue";
import { deleteFolderSafely, loadAttemptAt, saveAttemptAt, uid, type ViewSave } from "../session/attempts";
import type { Attempt, AttemptMeta } from "../session/types";

export const TUTOR_DIR = "tutor";
const CONV_DIR = joinPath(TUTOR_DIR, "conversations");
const INDEX = joinPath(CONV_DIR, "index.json");
export const PROFILE_PATH = joinPath(TUTOR_DIR, "profile.md");
/** 學習者畫像超過這個字數時，要求總導師整理成精簡版 */
export const PROFILE_LIMIT = 3000;

export type ConversationMeta = AttemptMeta;

interface ConversationIndex {
  conversations: ConversationMeta[];
  lastId?: string;
}

export const conversationDir = (id: string): string => joinPath(CONV_DIR, id);

/** 對話清單。不存在時是空的；存在但讀不出來就丟出錯誤（不能當成空清單，否則建立新對話會把清單蓋掉） */
async function readIndex(store: FileStore): Promise<ConversationIndex> {
  try {
    return (await readJsonIfExists<ConversationIndex>(store, INDEX)) ?? { conversations: [] };
  } catch (e) {
    throw new Error(`讀不到總導師的對話清單（${(e as Error).message}），請稍後再試。`);
  }
}

/** 改對話清單：排進寫入佇列，一次改一筆 */
const updateIndex = <T>(job: () => Promise<T>): Promise<T> => enqueueSave(INDEX, job);

/** 畫面上顯示的對話：最新的在最上面（不含已刪除的） */
export async function listConversations(store: FileStore): Promise<{ list: ConversationMeta[]; lastId?: string }> {
  const idx = await readIndex(store);
  const list = idx.conversations.filter((c) => !c.deleted).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { list, lastId: list.some((c) => c.id === idx.lastId) ? idx.lastId : list[0]?.id };
}

const pad = (n: number) => String(n).padStart(2, "0");
/** 「11/18 14:02」 */
export function shortTime(d: Date): string {
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** 「11/18」 */
export function shortDate(d: Date): string {
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** 預設名稱「對話 N 11/18 14:02」：N 取現有「對話 N」中最大的 +1（含已刪除的，避免重複編號） */
export function nextConversationName(all: ConversationMeta[], now: Date): string {
  let max = 0;
  for (const c of all) {
    const m = /^對話\s*(\d+)/.exec(c.name.trim());
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `對話 ${Math.max(max, 0) + 1} ${shortTime(now)}`;
}

export function createConversation(store: FileStore, name?: string, now = new Date()): Promise<ConversationMeta> {
  return updateIndex(async () => {
    const idx = await readIndex(store);
    const meta: ConversationMeta = { id: uid(), name: name?.trim().slice(0, 40) || nextConversationName(idx.conversations, now), createdAt: now.toISOString() };
    await writeJson(store, INDEX, { conversations: [...idx.conversations, meta], lastId: meta.id } satisfies ConversationIndex);
    return meta;
  });
}

export function renameConversation(store: FileStore, id: string, name: string): Promise<void> {
  const clean = name.trim().slice(0, 40);
  if (!clean) return Promise.resolve();
  return updateIndex(async () => {
    const idx = await readIndex(store);
    await writeJson(store, INDEX, { ...idx, conversations: idx.conversations.map((c) => (c.id === id ? { ...c, name: clean } : c)) });
  });
}

export function deleteConversation(store: FileStore, id: string): Promise<void> {
  return updateIndex(async () => {
    const idx = await readIndex(store);
    const now = new Date().toISOString();
    // 封鎖寫入、等排隊中的存檔、刪除、丟掉待存稿（晚到的存檔、匯出前的重存都不會把它寫回來）
    await deleteFolderSafely(store, conversationDir(id), async () => {
      await writeJson(store, INDEX, {
        conversations: idx.conversations.map((c) => (c.id === id ? { ...c, deleted: true, deletedAt: now } : c)),
        lastId: idx.lastId === id ? undefined : idx.lastId,
      });
    });
  });
}

export function setLastConversation(store: FileStore, id: string): Promise<void> {
  return updateIndex(async () => {
    const idx = await readIndex(store);
    if (idx.lastId !== id) await writeJson(store, INDEX, { ...idx, lastId: id });
  });
}

export function loadConversation(store: FileStore, id: string): Promise<Attempt> {
  return loadAttemptAt(store, conversationDir(id), id);
}

export function saveConversation(store: FileStore, a: Attempt, written: Set<string>, view?: ViewSave): Promise<number> {
  return saveAttemptAt(store, conversationDir(a.id), a, written, view);
}

// ---- 學習者畫像 ----

export async function readProfile(store: FileStore): Promise<string> {
  return (await store.exists(PROFILE_PATH)) ? readText(store, PROFILE_PATH) : "";
}

export async function writeProfile(store: FileStore, text: string): Promise<void> {
  await writeText(store, PROFILE_PATH, text.trim() ? `${text.trim()}\n` : "");
}
