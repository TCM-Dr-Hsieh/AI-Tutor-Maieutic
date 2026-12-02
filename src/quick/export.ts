// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 匯出快速學習（SPEC §8.4.6）：整章（課程簡介＋所有筆記），或一個筆記。
 *
 *   <章節名>/00 課程簡介.md、00 課程簡介.assets/   課程簡介（完整版的 assets 加共用資源的原檔）
 *   <章節名>/01 細胞膜.md、01 細胞膜.assets/ …       每個筆記，照建立的順序編號；內容和一刷一樣（§14.2）
 */
import { attemptMedia } from "../export/media";
import { safeName } from "../export/paths";
import { skipForExport, type CollectedAttempt } from "../export/run";
import { loadQuickRecords } from "../session/analytics";
import { emptyAttempt } from "../session/attempts";
import { joinPath, type FileStore } from "../storage/fs";
import { chapterDir, listNotes, listResources, loadNote, noteDir, readIntro, type ChapterMeta } from "./store";

const two = (n: number) => String(n).padStart(2, "0");

export async function collectQuick(store: FileStore, chapter: ChapterMeta, onlyNote?: string): Promise<CollectedAttempt[]> {
  const out: CollectedAttempt[] = [];
  const records = await loadQuickRecords(store, chapter.id);
  if (!onlyNote) {
    const intro = (await readIntro(store, chapter.id)).trim();
    const resources = await listResources(store, chapter.id);
    if (intro || resources.length) {
      const dir = chapterDir(chapter.id);
      out.push({
        unit: { session: { kind: "notes", node: "_intro" }, dirs: [], crumbs: [chapter.name] },
        meta: { id: "_intro", name: "00 課程簡介", createdAt: chapter.createdAt },
        attempt: { ...emptyAttempt("_intro"), markdown: intro ? `# 課程簡介\n\n${intro}\n` : "" },
        records: [],
        boardOnly: true,
        files: resources.map((a) => ({ to: `${safeName(a.name.replace(/\.[^.]+$/, ""))}${/\.[a-z0-9]+$/i.exec(a.path)?.[0] ?? ""}`, read: () => store.readBytes(joinPath(dir, a.path)) })),
      });
    }
  }
  const notes = await listNotes(store, chapter.id);
  for (const [i, n] of notes.entries()) {
    if (onlyNote && n.id !== onlyNote) continue;
    const attempt = await loadNote(store, chapter.id, n.id);
    if (skipForExport(attempt)) continue;
    const dir = noteDir(chapter.id, n.id);
    out.push({
      unit: { session: { kind: "notes", node: n.id }, dirs: [], crumbs: [chapter.name] },
      // 檔名照建立的順序編號（「01 細胞膜.md」）；PDF 的標題也是
      meta: { ...n, name: `${two(i + 1)} ${n.name}` },
      attempt,
      records: records.filter((r) => r.source === "quick" && r.attemptId === n.id),
      readFile: (rel) => store.readBytes(joinPath(dir, rel)),
      media: attemptMedia(store, dir),
    });
  }
  return out;
}
