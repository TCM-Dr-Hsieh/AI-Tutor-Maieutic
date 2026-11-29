// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 較早的對話摘要（SPEC §12.8 第 2 階段）：存在這一刷（或總導師對話）資料夾的 summary.json。
 * 寫入排進那個資料夾的存檔佇列（刪除時會擋掉晚到的寫入）；停止後不寫入。
 */
import { CorruptJsonError, joinPath, readJsonIfExists, writeJson, type FileStore } from "../storage/fs";
import { enqueueSave, waitForSaves } from "../storage/saveQueue";
import { writeBackup } from "./attempts";

export interface ConversationSummary {
  /** 摘要到哪一則訊息（那一輪 AI 回覆的 id） */
  upToId: string;
  /** 摘要了幾輪 */
  turns: number;
  text: string;
  updatedAt: string;
  model: string;
}

const path = (dir: string) => joinPath(dir, "summary.json");

/**
 * 讀出摘要；沒有時是 null。
 * - 暫時讀不出來：丟出錯誤，呼叫端這一輪就不摘要（免得從頭重新摘要、蓋掉原本的摘要）。
 * - 內容壞掉（不是合法的 JSON）：備份成「summary.json.corrupt-<內容雜湊>」，當成還沒有摘要（比照一刷的做法；
 *   不然這一刷之後每一輪都不壓縮）。備份排進存檔佇列；排到時已經被換成正常內容就不備份。
 */
export async function readSummary(store: FileStore, dir: string): Promise<ConversationSummary | null> {
  await waitForSaves(dir);
  // 備份排進存檔佇列；排到時已經被換成正常內容就不備份。已經有同名的備份時確認內容一樣（writeBackup）
  const backupIfStillBad = () =>
    enqueueSave(dir, async () => {
      if (!(await store.exists(path(dir)))) return;
      const bytes = await store.readBytes(path(dir));
      try {
        if (validSummary(JSON.parse(new TextDecoder().decode(bytes)))) return;
      } catch {
        /* 還是壞的：備份 */
      }
      await writeBackup(store, path(dir), bytes);
    });
  let s: unknown;
  try {
    s = await readJsonIfExists<unknown>(store, path(dir));
  } catch (e) {
    if (!(e instanceof CorruptJsonError)) throw e;
    await backupIfStillBad();
    return null;
  }
  if (s === undefined) return null;
  // 格式不對（例如 turns 是物件）也和內容壞掉一樣：備份、當成還沒有摘要（2026-11-25 程式複查：對話框顯示摘要時出錯，
  // 連原本的訊息都看不到）
  if (!validSummary(s)) {
    await backupIfStillBad();
    return null;
  }
  return s;
}

/** 摘要的格式：摘要到哪一則（文字）、幾輪（數字）、內容（文字） */
function validSummary(s: unknown): s is ConversationSummary {
  const o = s as Partial<ConversationSummary> | null;
  return !!o && typeof o === "object" && typeof o.upToId === "string" && typeof o.text === "string" && typeof o.turns === "number" && Number.isFinite(o.turns);
}

/** 寫入摘要；guard 在真正寫入前再檢查一次（已經按了 ⏹、這一刷已關閉就丟出錯誤，不寫入） */
export function writeSummary(store: FileStore, dir: string, summary: ConversationSummary, guard?: () => void): Promise<void> {
  return enqueueSave(dir, async () => {
    guard?.();
    await writeJson(store, path(dir), summary);
  });
}
