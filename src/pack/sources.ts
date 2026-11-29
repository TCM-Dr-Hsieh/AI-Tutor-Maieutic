// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 把匯入來源（zip、資料夾）讀成「學習包內的相對路徑 → 檔案內容」。
 *
 * - 自動去掉多包的一層資料夾（使用者常把整個資料夾連同外層一起壓縮）
 * - 略過系統產生的雜檔（__MACOSX、.DS_Store、Thumbs.db、隱藏檔）
 */
import JSZip from "jszip";
import type { PackFiles } from "./validate";

const JUNK = new Set(["Thumbs.db", "desktop.ini", ".DS_Store"]);

function isJunk(path: string): boolean {
  const parts = path.split("/");
  return parts.some((p) => p === "__MACOSX" || p.startsWith(".") || JUNK.has(p));
}

/** 所有檔案都在同一個資料夾底下、而且根目錄沒有 pack.json 時，去掉那一層。 */
export function stripCommonRoot(files: PackFiles): PackFiles {
  if (files.has("pack.json") || files.size === 0) return files;
  const tops = new Set([...files.keys()].map((p) => (p.includes("/") ? p.split("/")[0] : "")));
  if (tops.size !== 1 || tops.has("")) return files;
  const [top] = tops;
  const out: PackFiles = new Map();
  for (const [p, d] of files) out.set(p.slice(top.length + 1), d);
  return stripCommonRoot(out);
}

function clean(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/, "");
}

export async function filesFromZip(data: ArrayBuffer | Uint8Array | Blob): Promise<PackFiles> {
  const zip = await JSZip.loadAsync(data);
  const out: PackFiles = new Map();
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  for (const f of entries) {
    const p = clean(f.name);
    if (!p || isJunk(p)) continue;
    out.set(p, await f.async("uint8array"));
  }
  return stripCommonRoot(out);
}

/** <input type="file" webkitdirectory> 選到的檔案（每個 File 帶 webkitRelativePath）。 */
export async function filesFromFileList(list: ArrayLike<File>): Promise<PackFiles> {
  const out: PackFiles = new Map();
  for (const f of Array.from(list)) {
    const p = clean((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name);
    if (!p || isJunk(p)) continue;
    out.set(p, new Uint8Array(await f.arrayBuffer()));
  }
  return stripCommonRoot(out);
}
