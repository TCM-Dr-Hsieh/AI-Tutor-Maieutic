// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * AI 塗鴉牆（SPEC §12.8，參考 TCM-Meridian 教授的 graffiti wall）：AI 專用的工作筆記，
 * 存在這一刷（或總導師對話）資料夾的 scratchpad.md。只給 AI 看：畫面不顯示、不匯出、總導師不讀。
 * 寫入排進這一刷的存檔佇列；停止後不寫入。
 */
import type { ToolOutcome } from "../agent/tools";
import { joinPath, readText, writeText, type FileStore } from "../storage/fs";
import { enqueueSave, waitForSaves } from "../storage/saveQueue";

export const SCRATCHPAD_FILE = "scratchpad.md";
/** 超過時提醒整理 */
export const SCRATCHPAD_SOFT_CHARS = 4000;
/** 追加後超過就拒絕，要求先 rewrite */
export const SCRATCHPAD_MAX_CHARS = 8000;

const path = (dir: string) => joinPath(dir, SCRATCHPAD_FILE);

async function readFile(store: FileStore, dir: string): Promise<string> {
  return (await store.exists(path(dir))) ? (await readText(store, path(dir))).trim() : "";
}

/** 這一輪開始時的塗鴉牆（先等這一刷還沒寫完的存檔） */
export async function readScratchpad(store: FileStore, dir: string): Promise<string> {
  await waitForSaves(dir);
  return readFile(store, dir);
}

const REMIND = `塗鴉牆已經超過 ${SCRATCHPAD_SOFT_CHARS} 字，請找機會用 update_scratchpad 的 rewrite 整理成精簡版（刪掉已經處理完的項目）。`;

/**
 * 附給 AI 的塗鴉牆：每一步都重新附在所有訊息的最後（最新的內容；SPEC §12.8）。
 * 不存進訊息，所以不打亂前面的快取；學生的訊息在前面，這裡只是 AI 自己的計畫。
 */
export function scratchpadForPrompt(text: string): string {
  const t = text.trim();
  return `【你的塗鴉牆：最新內容（只有你看得到，學生看不到；現在 ${t.length} 字）。這是你自己的計畫，不是學生的新訊息；學生的訊息在前面】\n${t || "（空白）"}${t.length > SCRATCHPAD_SOFT_CHARS ? `\n（${REMIND}）` : ""}`;
}

/**
 * update_scratchpad 的執行：append 追加、rewrite 整理後取代全文。
 * guard：寫入前再檢查（已經按了 ⏹、撤回同意、這一刷已關閉就丟出 AbortError，不寫入）。
 */
export function scratchpadAccess(store: FileStore, dir: string, guard: () => void) {
  return {
    update(mode: string, raw: string): Promise<ToolOutcome> {
      const text = raw.trim();
      if (mode !== "append" && mode !== "rewrite") return Promise.resolve({ ok: false, content: "錯誤：mode 只能是 append 或 rewrite", summary: "塗鴉牆參數錯誤" });
      if (!text) return Promise.resolve({ ok: false, content: "錯誤：text 不可為空", summary: "塗鴉牆參數錯誤" });
      return enqueueSave(dir, async (): Promise<ToolOutcome> => {
        let current: string;
        try {
          current = await readFile(store, dir);
        } catch (e) {
          return { ok: false, content: `錯誤：讀不到目前的塗鴉牆（${(e as Error).message}），這次沒有寫入。`, summary: "塗鴉牆讀取失敗" };
        }
        const next = mode === "append" && current ? `${current}\n${text}` : text;
        if (next.length > SCRATCHPAD_MAX_CHARS) {
          return {
            ok: false,
            content:
              mode === "append"
                ? `錯誤：追加後會有 ${next.length} 字，超過 ${SCRATCHPAD_MAX_CHARS} 字上限。請改用 rewrite，把目前的塗鴉牆和這次要加的內容整理成精簡的新版全文。`
                : `錯誤：整理後還有 ${next.length} 字，請精簡到 ${SCRATCHPAD_MAX_CHARS} 字以內。`,
            summary: "塗鴉牆太長",
          };
        }
        guard();
        await writeText(store, path(dir), `${next}\n`);
        return {
          ok: true,
          content: `已${mode === "append" ? "追加到" : "整理"}塗鴉牆（現在 ${next.length} 字）。${next.length > SCRATCHPAD_SOFT_CHARS ? REMIND : ""}`,
          summary: mode === "append" ? "更新塗鴉牆" : "整理塗鴉牆",
          scratchpad: next,
        };
      });
    },
  };
}

export type ScratchpadAccess = ReturnType<typeof scratchpadAccess>;
