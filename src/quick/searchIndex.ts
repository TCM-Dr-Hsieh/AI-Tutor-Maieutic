// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 快速學習的語意搜尋索引（SPEC §8.4.2 的「語意搜尋索引」、§12.8）：章節主頁的「重建索引」整章一次建好。
 *
 * - 範圍是整章：課程簡介、共用資源，以及每個寫過的筆記的 note.md、對話、附件、插入白板的 PDF。
 * - 家教（/chapter/notes/…）和學習總導師（/quick/<章節名>/notes/…）讀到的 note.md 裡的路徑不同：兩種都算，
 *   清掉不再用到的段落時也不會清掉另一種。筆記自己的家教在 /this 看到的對話、附件、PDF，文字和 /chapter 的一樣。
 * - 向量存在章節資料夾（課程簡介、共用資源）與各筆記資料夾的 index/；建立時間記在章節資料夾。
 */
import type { EmbedFn, SemanticConfig } from "../agent/semantic";
import { Vfs, type MountLoader } from "../agent/vfs";
import { loadQuickRecords, type AssessmentRecord } from "../session/analytics";
import { buildIndex, chunksOf, indexStatusOf, type BuildIndexOptions, type IndexedChunk, type IndexStatus } from "../session/semanticIndex";
import type { FileStore } from "../storage/fs";
import { chapterDir, listChapters, listNotes, noteDir } from "./store";
import { chapterFolderNames, chapterMountAt, type ChapterRef } from "./vfs";

/** 整章的段落：家教看到的（/chapter）與學習總導師看到的（/quick/<章節名>） */
async function quickChunks(store: FileStore, chapter: ChapterRef, cfg: SemanticConfig): Promise<IndexedChunk[]> {
  let loaded: Promise<AssessmentRecord[]> | null = null;
  const records = () => (loaded ??= loadQuickRecords(store, chapter.id).catch(() => []));
  const mounts: MountLoader[] = [chapterMountAt({ store, chapter, records }, "/chapter")];
  // 總導師那邊的資料夾名稱照所有章節排（同名的加「（2）」），章節名稱也用清單上的
  const all = await listChapters(store).catch(() => []);
  const listed = all.find((c) => c.id === chapter.id);
  const folder = listed && chapterFolderNames(all).get(chapter.id);
  if (listed && folder) mounts.push(chapterMountAt({ store, chapter: { id: listed.id, name: listed.name }, records }, `/quick/${folder}`));
  return chunksOf(new Vfs(mounts, Number.MAX_SAFE_INTEGER), "/", cfg);
}

/** 這一章的索引狀態（SPEC §8.4.2） */
export async function quickIndexStatus(store: FileStore, chapter: ChapterRef, cfg: SemanticConfig): Promise<IndexStatus> {
  return indexStatusOf(store, await quickChunks(store, chapter, cfg), chapterDir(chapter.id), cfg);
}

/** 重建這一章的索引：補算缺的、清掉不再用到的；force 時先清掉再全部算；可以取消（signal） */
export async function buildQuickIndex(store: FileStore, chapter: ChapterRef, cfg: SemanticConfig, embed: EmbedFn, opts: BuildIndexOptions = {}): Promise<{ total: number; embedded: number }> {
  // 讀內容之前就知道的筆記資料夾：先記下它們快取裡已經有的段落（建立中新開的筆記沒有要清的）
  const notes = await listNotes(store, chapter.id).catch(() => []);
  return buildIndex(store, () => quickChunks(store, chapter, cfg), chapterDir(chapter.id), cfg, embed, opts, notes.map((n) => noteDir(chapter.id, n.id)));
}
