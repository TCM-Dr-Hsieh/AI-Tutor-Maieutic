// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 快速學習的資料夾（SPEC §8.4.8）。只放路徑，給評分紀錄等底層模組用（不會帶進其他相依） */
import { joinPath } from "../storage/fs";

export const QUICK_DIR = "quick";
export const CHAPTERS_INDEX = joinPath(QUICK_DIR, "index.json");
export const chapterDir = (id: string): string => joinPath(QUICK_DIR, id);
export const notesIndexPath = (chapterId: string): string => joinPath(QUICK_DIR, chapterId, "notes", "index.json");
export const noteDir = (chapterId: string, noteId: string): string => joinPath(QUICK_DIR, chapterId, "notes", noteId);
export const resourcesPath = (id: string): string => joinPath(QUICK_DIR, id, "resources.json");
