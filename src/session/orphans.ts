// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 已移除的節點（SPEC §5.8）：學習包更新後，某一節、某一題不在新版裡了，它的刷題紀錄不刪除，
 * 列在專案的「已移除的節點」底下，可以閱讀（唯讀）與匯出。
 *
 * 存放位置：projects/<id>/sessions/<節點>/notes、projects/<id>/sessions/<節點>/problems/<題目>（每個 session 一個 index.json）
 */
import { sessionTarget, targetExists } from "../app/nav";
import type { PackJson } from "../pack/types";
import { PROJECTS_DIR } from "../projects/projects";
import { joinPath, type FileStore } from "../storage/fs";
import { listAttempts } from "./attempts";
import type { AttemptMeta, SessionRef } from "./types";

export interface OrphanSession {
  ref: SessionRef;
  /** 顯示用：ch02/s03・教學筆記、ch02/s03・題目 p04 */
  label: string;
  attempts: AttemptMeta[];
}

/**
 * sessions/ 底下的相對路徑 → session（看不懂的路徑回傳 null）。
 * 節點路徑最多兩層（overview、ch01/intro、ch01/s01），題目只在節底下，所以依層數判斷：
 * 題目一定是「章/節/problems/題目」四層（題目 id 剛好叫 notes 也不會誤判）；教學筆記是「節點/notes」兩或三層。
 */
export function sessionFromPath(rel: string): SessionRef | null {
  const parts = rel.split("/").filter(Boolean);
  if (parts.length === 4 && parts[2] === "problems") return { kind: "problem", node: parts.slice(0, 2).join("/"), pid: parts[3] };
  if ((parts.length === 2 || parts.length === 3) && parts[parts.length - 1] === "notes") return { kind: "notes", node: parts.slice(0, -1).join("/") };
  return null;
}

export function orphanLabel(ref: SessionRef): string {
  return ref.kind === "notes" ? `${ref.node}・教學筆記` : `${ref.node}・題目 ${ref.pid}`;
}

/** 找出新版學習包裡已經沒有的 session（還有刷題紀錄的才列出） */
export async function findOrphanSessions(store: FileStore, projectId: string, pack: PackJson): Promise<OrphanSession[]> {
  const root = joinPath(PROJECTS_DIR, projectId, "sessions");
  const found: SessionRef[] = [];
  const walk = async (rel: string, depth: number) => {
    if (depth > 6) return;
    const entries = await store.list(joinPath(root, rel));
    if (entries.some((e) => e.kind === "file" && e.name === "index.json")) {
      const ref = sessionFromPath(rel);
      if (ref) found.push(ref);
      return;
    }
    for (const e of entries) if (e.kind === "dir") await walk(rel ? `${rel}/${e.name}` : e.name, depth + 1);
  };
  await walk("", 0);
  const out: OrphanSession[] = [];
  for (const ref of found) {
    if (targetExists(pack, sessionTarget(ref))) continue;
    const { attempts } = await listAttempts(store, projectId, ref);
    if (attempts.length) out.push({ ref, label: orphanLabel(ref), attempts });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}
