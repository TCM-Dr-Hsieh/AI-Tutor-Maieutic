// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 用系統預設的軟體開電腦裡的檔案、在檔案總管顯示（SPEC §9.4）。
 * 開檔案走 Rust 的 open_local_file（只開白名單上的文件類型、資料夾用檔案總管開；src-tauri/src/localfiles.rs）：
 * 前端沒有「開任意路徑」的權限。在檔案總管顯示用 opener 外掛（opener:default）。瀏覽器版不能開電腦裡的檔案。
 */
const desktop = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** untrusted：這一刷裡的檔案的複本（AI 寫的、學習包帶的、附件）：標成來自網際網路，Office 用受保護的檢視打開 */
export async function openLocalPath(path: string, opt: { untrusted?: boolean } = {}): Promise<void> {
  if (!desktop()) throw new Error("瀏覽器版不能開電腦裡的檔案");
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("open_local_file", { path, untrusted: !!opt.untrusted });
}

export async function revealLocalPath(path: string): Promise<void> {
  if (!desktop()) throw new Error("瀏覽器版不能開電腦裡的資料夾");
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path);
}
