// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 複製文字到剪貼簿（白板一鍵複製、對話訊息的複製；SPEC §11、§12.6）。
 * 先用 Clipboard API；不能用時（舊的網頁元件、沒有權限）改用隱藏的文字框加 execCommand("copy")。
 */
export async function copyText(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    /* 改用下面的做法 */
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  const active = document.activeElement as HTMLElement | null;
  try {
    area.select();
    if (!document.execCommand("copy")) throw new Error("瀏覽器不允許複製到剪貼簿");
  } finally {
    area.remove();
    active?.focus?.();
  }
}
