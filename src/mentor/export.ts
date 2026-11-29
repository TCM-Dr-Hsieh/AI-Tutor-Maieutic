// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 匯出學習總導師的對話（SPEC §14.1）：這個對話的白板；完整版加對話紀錄。 */
import { skipForExport, type CollectedAttempt } from "../export/run";
import { attemptMedia } from "../export/media";
import { joinPath, type FileStore } from "../storage/fs";
import { conversationDir, loadConversation, type ConversationMeta } from "./store";

export async function collectConversation(store: FileStore, meta: ConversationMeta): Promise<CollectedAttempt[]> {
  const attempt = await loadConversation(store, meta.id);
  if (skipForExport(attempt)) return [];
  const dir = conversationDir(meta.id);
  return [{ unit: { session: { kind: "notes", node: "tutor" }, dirs: [], crumbs: ["學習總導師"] }, meta, attempt, records: [], readFile: (rel) => store.readBytes(joinPath(dir, rel)), media: attemptMedia(store, dir) }];
}
