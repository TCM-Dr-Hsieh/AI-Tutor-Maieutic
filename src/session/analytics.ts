// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 評分紀錄（SPEC §13.5）：projects/<id>/analytics/<deviceId>.jsonl；快速學習的在 quick/<章節 id>/analytics/（SPEC §8.4.8）
 * 只新增、不修改；每台裝置寫自己的檔案，同步時直接合併，不會衝突。刪除一刷（筆記）時紀錄保留。
 */
import { joinPath, readText, tryReadJson, writeJson, writeText, type FileStore } from "../storage/fs";
import { enqueueSave } from "../storage/saveQueue";
import { PROJECTS_DIR } from "../projects/projects";
import { QUICK_DIR } from "../quick/paths";
import { uid } from "./attempts";
import { normalizeRecord } from "./recordFormat";
import { sessionKey } from "./types";

export interface AssessmentItem {
  /** 項目代碼：answer、reasoning、expression、independence、correctness、coverage、clarity、autonomy */
  key: string;
  label: string;
  score: number;
  max: number;
  /** 判斷者：llm 或 program */
  by: "llm" | "program";
  note?: string;
  /** 證據：白板行號 */
  lines?: number[];
}

export interface AssessmentRecord {
  id: string;
  deviceId: string;
  /** 專案 id；快速學習是章節 id（source = quick） */
  projectId: string;
  /** 快速學習的筆記（SPEC §8.4）：nodePath、attemptId 都是筆記 id */
  source?: "quick";
  packVersion: string;
  nodePath: string;
  sessionKind: "notes" | "problem";
  problemId?: string;
  attemptId: string;
  attemptName: string;
  time: string;
  rubric: string;
  score: number;
  breakdown: AssessmentItem[];
  strengths: string[];
  weaknesses: string[];
  suggestions: string[];
  stats: Record<string, unknown>;
  model: string;
  checkpointSeq: number;
}

const analyticsDir = (projectId: string, quick = false) => joinPath(quick ? QUICK_DIR : PROJECTS_DIR, projectId, "analytics");

let deviceIdPromise: Promise<string> | null = null;

/**
 * 這台裝置的 id（第一次使用時產生，存在 device.json）。讀寫失敗時不快取，下次重試
 * （2026-11-25 程式複查：原本快取了失敗的結果，儲存恢復之後評分照樣存不下來，要重新啟動）
 */
export function getDeviceId(store: FileStore): Promise<string> {
  const p = (deviceIdPromise ??= (async () => {
    const saved = await tryReadJson<{ id?: string }>(store, "device.json");
    if (saved?.id) return saved.id;
    const id = `dev-${uid()}`;
    await writeJson(store, "device.json", { id, createdAt: new Date().toISOString() });
    return id;
  })());
  p.catch(() => {
    if (deviceIdPromise === p) deviceIdPromise = null;
  });
  return p;
}

/** 測試用：清掉快取的裝置 id。 */
export function resetDeviceIdCache(): void {
  deviceIdPromise = null;
}

/** 加一筆評分紀錄。beforeWrite：讀完舊檔、真正寫入前的檢查（已經按了 ⏹ 就丟出錯誤，不寫入） */
export function appendRecord(store: FileStore, record: AssessmentRecord, beforeWrite?: () => void): Promise<void> {
  const path = joinPath(analyticsDir(record.projectId, record.source === "quick"), `${record.deviceId}.jsonl`);
  // 排進寫入佇列：同一個檔一次寫一筆；刪除專案時會等它，也會擋掉刪除後才到的寫入
  return enqueueSave(path, async () => {
    const old = (await store.exists(path)) ? await readText(store, path) : "";
    beforeWrite?.();
    await writeText(store, path, `${old}${JSON.stringify(record)}\n`);
  });
}

/** 讀出專案的所有評分紀錄（合併所有裝置），依時間排序。壞掉的行略過。 */
export function loadRecords(store: FileStore, projectId: string): Promise<AssessmentRecord[]> {
  return loadRecordsIn(store, analyticsDir(projectId));
}

/** 快速學習的章節的評分紀錄 */
export function loadQuickRecords(store: FileStore, chapterId: string): Promise<AssessmentRecord[]> {
  return loadRecordsIn(store, analyticsDir(chapterId, true));
}

async function loadRecordsIn(store: FileStore, dir: string): Promise<AssessmentRecord[]> {
  const out: AssessmentRecord[] = [];
  for (const e of await store.list(dir)) {
    if (e.kind !== "file" || !e.name.endsWith(".jsonl")) continue;
    for (const line of (await readText(store, joinPath(dir, e.name))).split("\n")) {
      if (!line.trim()) continue;
      try {
        const r = normalizeRecord(JSON.parse(line));
        if (r) out.push(r);
      } catch {
        /* 壞掉的行略過 */
      }
    }
  }
  return out.sort((a, b) => a.time.localeCompare(b.time));
}

/** 每一刷最近一次的分數：「sessionKey@attemptId」→ 分數；以及每個 session 最近一次的分數。 */
export function latestScores(records: AssessmentRecord[]): { byAttempt: Map<string, number>; bySession: Map<string, number> } {
  const byAttempt = new Map<string, number>();
  const bySession = new Map<string, number>();
  for (const r of records) {
    const key = sessionKey({ kind: r.sessionKind, node: r.nodePath, pid: r.problemId });
    byAttempt.set(`${key}@${r.attemptId}`, r.score);
    bySession.set(key, r.score);
  }
  return { byAttempt, bySession };
}
