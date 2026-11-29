// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板頁（SessionView）屬於哪裡：學習包的某一刷（教學筆記、經典題目），或快速學習的一個筆記（SPEC §8.4）。
 * 兩種的白板、對話、存檔格式一樣；不一樣的是教材從哪裡來、AI 讀得到什麼、評分紀錄存在哪裡。
 */
import type { PackJson } from "../pack/types";
import type { QuickNoteMeta } from "../quick/store";
import { noteDir } from "../quick/paths";
import { attemptDir } from "./attempts";
import { sessionKey, type AttemptMeta, type SessionRef } from "./types";

export type SessionPlace =
  | { kind: "pack"; projectId: string; pack: PackJson; session: SessionRef; attempt: AttemptMeta }
  | { kind: "quick"; chapter: { id: string; name: string }; note: QuickNoteMeta };

/**
 * 這個存檔 handle 屬於哪個畫面。刪除時依它判斷要停止哪一個畫面的存檔——不看導覽位置：
 * 學習總導師開著時，導覽位置還是上次的白板，但目前的 handle 是總導師的（第三輪審查）。
 */
export type HandleOwner =
  | { kind: "attempt"; projectId: string; session: SessionRef; attemptId: string }
  | { kind: "conversation"; id: string }
  | { kind: "quickNote"; chapterId: string; noteId: string }
  /** 快速學習的章節主頁（課程簡介的自動存檔） */
  | { kind: "quickChapter"; chapterId: string };

/** 白板與對話存在哪個資料夾 */
export function placeDir(p: SessionPlace): string {
  return p.kind === "pack" ? attemptDir(p.projectId, p.session, p.attempt.id) : noteDir(p.chapter.id, p.note.id);
}

/** 這一刷（筆記）的 id 與名稱 */
export function placeAttempt(p: SessionPlace): { id: string; name: string } {
  return p.kind === "pack" ? p.attempt : p.note;
}

/** session 的類型與節點（快速學習的筆記一律是教學筆記，節點是筆記 id） */
export function placeSession(p: SessionPlace): SessionRef {
  return p.kind === "pack" ? p.session : { kind: "notes", node: p.note.id };
}

/** 換一刷（筆記）就重新掛載畫面的 key；白板的工作區也用它 */
export function placeKey(p: SessionPlace): string {
  return p.kind === "pack" ? `${sessionKey(p.session)}@${p.attempt.id}` : `quick/${p.chapter.id}@${p.note.id}`;
}

export function placeOwner(p: SessionPlace): HandleOwner {
  return p.kind === "pack" ? { kind: "attempt", projectId: p.projectId, session: p.session, attemptId: p.attempt.id } : { kind: "quickNote", chapterId: p.chapter.id, noteId: p.note.id };
}
