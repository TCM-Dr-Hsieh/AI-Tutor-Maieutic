// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * Python 的檔案下載與快取（SPEC §12.9）：存在瀏覽器的 Cache Storage（桌面版、網頁版都一樣），之後離線也能用。
 * 每個檔案下載完先檢查 SHA-256，符合才放進快取；要用時主執行緒讀出來再檢查一次，傳進沙盒（沙盒本身不能連網、碰不到快取）。
 */
import { CACHE_NAME, CACHE_PREFIX, type PyFile } from "./manifest";
import type { SentFile } from "./worker";

/** 下載進度：已下載、總共（位元組；總共是預估值） */
export type DownloadProgress = (done: number, total: number) => void;

/** 存進快取時的內容類型：wasm 要 application/wasm 才能串流編譯，模組要是 JavaScript */
export function contentType(url: string): string {
  const path = url.split(/[?#]/)[0].toLowerCase();
  if (path.endsWith(".wasm")) return "application/wasm";
  if (path.endsWith(".mjs") || path.endsWith(".js")) return "text/javascript";
  if (path.endsWith(".json")) return "application/json";
  if (path.endsWith(".otf")) return "font/otf";
  return "application/octet-stream";
}

export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
  const digest = await crypto.subtle.digest("SHA-256", buf as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 這個環境能不能用 Cache Storage（不能時 Python 無法使用） */
export function cacheAvailable(): boolean {
  return typeof caches !== "undefined" && typeof crypto !== "undefined" && !!crypto.subtle;
}

export function openCache(): Promise<Cache> {
  return caches.open(CACHE_NAME);
}

/** 還沒下載的檔案 */
export async function missingFiles(files: PyFile[]): Promise<PyFile[]> {
  const cache = await openCache();
  const out: PyFile[] = [];
  for (const f of files) if (!(await cache.match(f.url))) out.push(f);
  return out;
}

/** 讀一個回應的全部內容，邊讀邊回報進度 */
async function readAll(res: Response, onChunk: (n: number) => void, signal?: AbortSignal): Promise<Uint8Array> {
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    onChunk(buf.length);
    return buf;
  }
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    if (signal?.aborted) {
      void reader.cancel();
      throw new DOMException("已取消下載", "AbortError");
    }
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
    onChunk(value.length);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * 下載還沒有的檔案：檢查 SHA-256，符合才放進快取。任何一個失敗就丟出錯誤（已經下載好的留著，下次不用重下）。
 * 回傳實際下載了多少位元組。
 */
export async function downloadFiles(files: PyFile[], onProgress?: DownloadProgress, signal?: AbortSignal): Promise<number> {
  const cache = await openCache();
  const todo = await missingFiles(files);
  const total = todo.reduce((n, f) => n + f.size, 0);
  let done = 0;
  onProgress?.(0, total);
  for (const f of todo) {
    let res: Response;
    try {
      res = await fetch(f.url, { signal });
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      throw new Error(`下載失敗（${shortName(f.url)}）：請確認網路連線`);
    }
    if (!res.ok) throw new Error(`下載失敗（${shortName(f.url)}）：伺服器回應 ${res.status}`);
    const before = done;
    const bytes = await readAll(res, (n) => onProgress?.((done += n), Math.max(total, done)), signal);
    // 實際大小和預估不同時，進度照實際的算
    done = before + bytes.length;
    const hash = await sha256Hex(bytes);
    if (hash !== f.sha256) throw new Error(`檔案檢查不符（${shortName(f.url)}），沒有使用。請稍後再試。`);
    await cache.put(f.url, new Response(bytes as BodyInit, { headers: { "content-type": contentType(f.url), "content-length": String(bytes.length) } }));
  }
  onProgress?.(done, Math.max(total, done));
  return done;
}

/** 快取裡的檔案不見或內容不符（不符的已刪除）：重新下載就好 */
export class CachedFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CachedFileError";
  }
}

/**
 * 從快取讀出要交給 Python 沙盒的檔案，再檢查一次 SHA-256（沙盒碰不到快取，只拿得到這裡給的）。
 * 每個檔案都檢查完：缺少或內容不符的（不符的刪掉）一次全部列出、丟出 CachedFileError，
 * 重新下載時一起補齊（遇到第一個就停的話，同時壞了好幾個要重試好幾次）。
 */
export async function readVerified(files: PyFile[], signal?: AbortSignal): Promise<SentFile[]> {
  const cache = await openCache();
  const out: SentFile[] = [];
  const missing: string[] = [];
  const corrupt: string[] = [];
  for (const f of files) {
    if (signal?.aborted) throw new DOMException("已停止", "AbortError");
    const res = await cache.match(f.url);
    if (!res) {
      missing.push(shortName(f.url));
      continue;
    }
    const bytes = await res.arrayBuffer();
    if ((await sha256Hex(bytes)) !== f.sha256) {
      await cache.delete(f.url);
      corrupt.push(shortName(f.url));
      continue;
    }
    out.push({ url: f.url, type: contentType(f.url), bytes });
  }
  if (missing.length || corrupt.length) {
    const parts = [corrupt.length ? `檢查不符（${corrupt.join("、")}），已刪除` : "", missing.length ? `缺少（${missing.join("、")}）` : ""].filter(Boolean);
    throw new CachedFileError(`已下載的 Python 檔案${parts.join("；")}。請重新執行一次（會重新下載）`);
  }
  return out;
}

/** 已下載的檔案數與大小（設定頁顯示） */
export async function cacheUsage(): Promise<{ files: number; bytes: number }> {
  if (!cacheAvailable()) return { files: 0, bytes: 0 };
  const cache = await openCache();
  const keys = await cache.keys();
  let bytes = 0;
  for (const k of keys) {
    const res = await cache.match(k);
    const len = Number(res?.headers.get("content-length") ?? NaN);
    bytes += Number.isFinite(len) ? len : ((await res?.blob())?.size ?? 0);
  }
  return { files: keys.length, bytes };
}

/** 刪掉所有下載的檔案（設定的「刪除下載的檔案」） */
export async function clearPythonCache(): Promise<void> {
  if (!cacheAvailable()) return;
  for (const name of await caches.keys()) if (name.startsWith(CACHE_PREFIX)) await caches.delete(name);
}

/** 刪掉別的版本留下的檔案（App 換 Pyodide 版本後） */
export async function removeOldVersions(): Promise<void> {
  if (!cacheAvailable()) return;
  for (const name of await caches.keys()) if (name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME) await caches.delete(name);
}

function shortName(url: string): string {
  return decodeURIComponent(url.split(/[?#]/)[0].split("/").pop() ?? url);
}
