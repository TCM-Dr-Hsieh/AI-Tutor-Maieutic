// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 全域的拖放防護（2026-11-28）：桌面版把檔案拖放交給網頁處理（src-tauri/tauri.conf.json 的 dragDropEnabled: false，
 * 白板、對話框、共用資源才收得到拖放）。拖放交給網頁之後，WebView2（Chromium 核心）對外面拖進來的東西有預設動作：
 * - 檔案放在沒有處理拖放的地方（左欄、標題列…）：打開那個檔案。
 * - 連結（從瀏覽器拖網址、YouTube 連結）放在不能輸入的地方：導向那個網址。
 * 兩種都會把整個 App 畫面換掉。
 *
 * 掛在 window、冒泡階段最後才跑：有區塊接手（自己 preventDefault）的照常，不改它設定的放下方式；
 * 沒人接手的檔案拖放取消預設動作、不准放下（游標顯示不能放）。連結放在能輸入的地方（輸入框、白板文字）照常插入網址，
 * 其他地方一樣擋下。拖的是純文字（白板裡拖文字）不管：Chromium 不會因此換頁。
 * 回傳移除的函式
 */
// 不含 number：網址放進數字欄（設定的「每輪最多步驟」）沒有意義，WebView2 放開後的行為也不確定，一律擋下
const TEXT_INPUTS = new Set(["", "text", "search", "url", "email", "tel", "password"]);

/** 放下的位置能不能輸入文字（連結放上去會插入網址，不會換頁） */
function editableTarget(e: Event): boolean {
  for (const n of e.composedPath()) {
    const el = n as HTMLElement;
    if (typeof el.getAttribute !== "function") continue;
    if (el.tagName === "TEXTAREA") return !(el as HTMLTextAreaElement).readOnly && !(el as HTMLTextAreaElement).disabled;
    if (el.tagName === "INPUT") {
      const input = el as HTMLInputElement;
      return TEXT_INPUTS.has(input.type.toLowerCase()) && !input.readOnly && !input.disabled;
    }
    // contenteditable 會往下繼承，最近一個有設定的決定（CodeMirror 的 .cm-content、裡面的 contenteditable=false 圖塊）
    const ce = el.getAttribute("contenteditable");
    if (ce != null && ce.toLowerCase() !== "inherit") return ce.toLowerCase() !== "false";
  }
  return false;
}

export function installDropGuard(win: Window): () => void {
  const types = (e: Event) => Array.from((e as DragEvent).dataTransfer?.types ?? []);
  /** 這次拖放要不要擋：檔案一律擋，連結放在不能輸入的地方擋 */
  const guarded = (e: Event) => {
    const t = types(e);
    if (t.includes("Files")) return true;
    return t.includes("text/uri-list") && !editableTarget(e);
  };
  const onDragOver = (e: Event) => {
    if (e.defaultPrevented || !guarded(e)) return;
    e.preventDefault();
    const dt = (e as DragEvent).dataTransfer;
    if (dt) dt.dropEffect = "none";
  };
  const onDrop = (e: Event) => {
    if (guarded(e)) e.preventDefault();
  };
  win.addEventListener("dragover", onDragOver);
  win.addEventListener("drop", onDrop);
  return () => {
    win.removeEventListener("dragover", onDragOver);
    win.removeEventListener("drop", onDrop);
  };
}
