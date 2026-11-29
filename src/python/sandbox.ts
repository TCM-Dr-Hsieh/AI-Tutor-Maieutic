// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * Python 的沙盒（SPEC §12.9）：由瀏覽器平台強制隔離，不靠程式拿掉全域物件（那種黑名單可以從原型繞過）。
 *
 * - 隱藏的 iframe，sandbox="allow-scripts"（沒有 allow-same-origin）：opaque origin，
 *   碰不到 App 的資料、Cache Storage、IndexedDB、OPFS，也不能開視窗、導覽 App。
 * - iframe 的 CSP 禁止一切連網（connect-src 'none'，也不能從網路載入程式）；blob 網址建立的背景執行緒
 *   沿用同一份 CSP 與 origin，所以 Python 裡的 fetch、XMLHttpRequest、WebSocket、importScripts 都會失敗。
 * - 主執行緒與背景執行緒用 MessageChannel 說話；iframe 只負責啟動，之後不轉送任何東西。
 *   背景執行緒（含 Python）送回來的一切都當成不可信的資料（檔名、大小由 access.ts 檢查）。
 * - 結束時移除 iframe：裡面的背景執行緒一起結束。
 *
 * iframe 的 srcdoc 會沿用 App 頁面的 CSP；App 之後若加上 CSP，要允許這裡用到的 inline script、blob worker。
 */
import { pythonWorkerMain } from "./worker";

/** 沙盒裡的規則：不能連網；只能執行自己帶進來的程式（inline、blob）；Pyodide 需要 eval 與 WebAssembly */
export const SANDBOX_CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:; worker-src blob:; connect-src 'none'";

/** 背景執行緒的程式（自成一體的文字，見 worker.ts 開頭） */
export function workerSource(): string {
  return `"use strict";\n(${pythonWorkerMain.toString()})();\n`;
}

/**
 * iframe 裡的程式：等主執行緒給背景執行緒的程式和 port，建立 classic 背景執行緒（opaque origin 不能建立 module worker），
 * 把 port 交給它；背景執行緒沒接住的錯誤回報給主執行緒
 */
const BOOTSTRAP = `
addEventListener("message", function start(e) {
  if (e.source !== parent || !e.data || typeof e.data.src !== "string" || !e.ports[0]) return;
  removeEventListener("message", start);
  var w = new Worker(URL.createObjectURL(new Blob([e.data.src], { type: "text/javascript" })));
  w.onerror = function (ev) { parent.postMessage({ sandboxError: String((ev && ev.message) || "") }, "*"); };
  w.postMessage({ port: e.ports[0] }, [e.ports[0]]);
});
parent.postMessage({ sandboxReady: true }, "*");
`;

export function sandboxDocument(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}"><script>${BOOTSTRAP}</script></head><body></body></html>`;
}

export interface Sandbox {
  /** 跟背景執行緒說話 */
  port: MessagePort;
  /** 移除 iframe（背景執行緒一起結束） */
  dispose(): void;
}

/**
 * 建立沙盒 iframe 與裡面的背景執行緒。
 * onFatal：背景執行緒有沒接住的錯誤（例如啟動失敗）時呼叫
 */
export function createSandbox(onFatal: (message: string) => void, timeoutMs = 20_000): Promise<Sandbox> {
  return new Promise((resolve, reject) => {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.setAttribute("aria-hidden", "true");
    iframe.tabIndex = -1;
    iframe.style.display = "none";
    let channel: MessageChannel | null = null;
    const dispose = () => {
      removeEventListener("message", onMessage);
      clearTimeout(timer);
      channel?.port1.close();
      iframe.remove();
    };
    const onMessage = (e: MessageEvent) => {
      // 只理這個 iframe 送來的（其他視窗、其他沙盒的不理）
      if (e.source !== iframe.contentWindow || !e.data || typeof e.data !== "object") return;
      if (e.data.sandboxReady === true && !channel) {
        clearTimeout(timer);
        channel = new MessageChannel();
        // opaque origin 只能用 "*"；送出去的是 App 自己的程式，沒有秘密
        iframe.contentWindow!.postMessage({ src: workerSource() }, "*", [channel.port2]);
        resolve({ port: channel.port1, dispose });
      } else if (typeof e.data.sandboxError === "string") {
        onFatal(e.data.sandboxError || "Python 的背景執行緒出錯");
      }
    };
    const timer = setTimeout(() => {
      dispose();
      reject(new Error("Python 的沙盒沒有啟動"));
    }, timeoutMs);
    addEventListener("message", onMessage);
    iframe.srcdoc = sandboxDocument();
    document.body.appendChild(iframe);
  });
}
