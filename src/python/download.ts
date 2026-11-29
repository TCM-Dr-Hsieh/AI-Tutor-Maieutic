// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 下載 Python 產生的檔案（SPEC §12.9）：桌面版用系統的「另存新檔」，網頁版用瀏覽器下載。
 */
import { isTauri } from "../lib/secrets";
import { joinPath, type FileStore } from "../storage/fs";
import { OUTPUTS_DIR } from "./access";

/** 存到使用者選的位置；回傳存到哪裡（取消時 null） */
export async function saveFileAs(name: string, bytes: Uint8Array): Promise<string | null> {
  const base = name.split("/").pop() || name;
  if (isTauri()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const ext = base.includes(".") ? base.split(".").pop()! : "";
    const path = await save({ defaultPath: base, ...(ext ? { filters: [{ name: ext.toUpperCase(), extensions: [ext] }] } : {}) });
    if (!path) return null;
    const { writeFile } = await import("@tauri-apps/plugin-fs");
    await writeFile(path, bytes);
    return path;
  }
  const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
  const a = document.createElement("a");
  a.href = url;
  a.download = base;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return base;
}

/** 下載這個對話的 outputs/ 裡的一個檔案（rel：相對於 outputs/） */
export async function downloadOutput(store: FileStore, dir: string, rel: string): Promise<string | null> {
  return saveFileAs(rel, await store.readBytes(joinPath(dir, OUTPUTS_DIR, rel)));
}
