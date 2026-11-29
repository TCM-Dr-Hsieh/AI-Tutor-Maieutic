// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 檔案儲存介面（SPEC §15.1）。
 *
 * App 的所有資料都以「相對路徑 → 檔案」存放，目錄結構在三種實作中完全相同：
 * - Tauri（桌面、Android）：app data 目錄下的實際檔案
 * - OPFS（瀏覽器開發模式）：Origin Private File System
 * - 記憶體（單元測試）
 *
 * 路徑一律用「/」分隔、不以「/」開頭，不允許「..」。
 */

/** 錯誤一律轉成 Error（Tauri 的外掛丟出的是字串：畫面取 .message 會是 undefined，看不到錯誤；第 62 輪審查） */
export function toError(e: unknown): Error {
  return e instanceof Error ? e : new Error(typeof e === "string" ? e : String(e));
}

/** 包一層：每個方法丟出的一律是 Error（用在 Tauri 的 FileStore） */
export function withErrorObjects<T extends object>(target: T): T {
  return new Proxy(target, {
    get(obj, prop) {
      const value = Reflect.get(obj, prop) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        try {
          const result = (value as (...a: unknown[]) => unknown).apply(obj, args);
          return result instanceof Promise
            ? result.catch((e: unknown) => {
                throw toError(e);
              })
            : result;
        } catch (e) {
          throw toError(e);
        }
      };
    },
  });
}

export interface DirEntry {
  name: string;
  kind: "file" | "dir";
}

export interface FileStore {
  readonly kind: "tauri" | "opfs" | "memory";
  readBytes(path: string): Promise<Uint8Array>;
  /** 讀成 Blob（影片、音檔等大檔案用；OPFS 直接回傳磁碟上的 File，不複製進記憶體）。 */
  readBlob(path: string, type?: string): Promise<Blob>;
  /** 寫入檔案（自動建立上層資料夾）。實作應盡量做到原子寫入（寫完才取代舊檔）。 */
  writeBytes(path: string, data: Uint8Array): Promise<void>;
  /** 寫入大檔（影片）：一段一段寫，不整個讀進記憶體。沒有時用 writeBytes。 */
  writeBlob?(path: string, data: Blob): Promise<void>;
  /** 在 App 的資料夾裡複製檔案（影片）：不經過記憶體。沒有時用 readBlob + writeBlob。 */
  copy?(from: string, to: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** 列出資料夾內容；資料夾不存在時回傳空陣列。 */
  list(dir: string): Promise<DirEntry[]>;
  /** 刪除檔案或整個資料夾；不存在時不報錯。 */
  remove(path: string): Promise<void>;
  /**
   * 把整個資料夾搬到另一個位置（同一個 App 資料夾裡；目的地不能已經存在）。
   * 桌面版是一次改名：整個搬過去，或完全沒動（裡面有檔案被其他程式占用時改名失敗）。刪除時先搬進垃圾桶（storage/trash.ts）
   */
  moveDir(from: string, to: string): Promise<void>;
  /** 可以直接播放的網址（桌面版：asset 協定，從磁碟串流、不讀進記憶體）。沒有時用 readBlob。 */
  fileUrl?(path: string): Promise<string>;
  /** 磁碟上的完整路徑（桌面版；匯出影片時直接複製檔案） */
  diskPath?(path: string): Promise<string>;
  /** 檔案大小（位元組），不讀內容。沒有時用 readBlob */
  size?(path: string): Promise<number>;
}

/** 寫入大檔：支援串流寫入的用串流，不然整個讀進來再寫 */
export async function writeBlob(store: FileStore, path: string, data: Blob): Promise<void> {
  if (store.writeBlob) return store.writeBlob(path, data);
  await store.writeBytes(path, new Uint8Array(await data.arrayBuffer()));
}

/** 檔案大小：能直接查的直接查（不把大檔讀進記憶體） */
export async function fileSize(store: FileStore, path: string): Promise<number> {
  return store.size ? store.size(path) : (await store.readBlob(path)).size;
}

/** 複製檔案（App 的資料夾裡）：支援的用原生複製，不然讀成 Blob 再寫 */
export async function copyFile(store: FileStore, from: string, to: string): Promise<void> {
  if (store.copy) return store.copy(from, to);
  await writeBlob(store, to, await store.readBlob(from));
}

/** 影片、音檔、圖片的播放網址；用完呼叫 release（Blob 網址才需要釋放）。 */
export async function mediaUrl(store: FileStore, path: string, type = ""): Promise<{ url: string; release(): void }> {
  if (store.fileUrl) return { url: await store.fileUrl(path), release: () => undefined };
  const url = URL.createObjectURL(await store.readBlob(path, type));
  return { url, release: () => URL.revokeObjectURL(url) };
}

/**
 * 一個畫面用到的一組媒體網址：畫面關掉（切走）時一起釋放。關掉之後才讀完的檔案立刻釋放、不再讀下一個，
 * 不會留下沒人用的 Blob 網址（瀏覽器版的網址佔記憶體，反覆切換大型教材時會累積）。
 */
export function mediaUrls(store: FileStore) {
  let closed = false;
  const releases: Array<() => void> = [];
  const keep = (m: { url: string; release(): void }): string | null => {
    if (closed) {
      m.release();
      return null;
    }
    releases.push(m.release);
    return m.url;
  };
  return {
    get closed() {
      return closed;
    },
    /** 讀成網址（桌面版從磁碟串流）；已經關掉就回傳 null */
    async media(path: string, type = ""): Promise<string | null> {
      if (closed) return null;
      return keep(await mediaUrl(store, path, type));
    },
    /** 一律讀成 Blob 網址（小檔，例如字幕）；已經關掉就回傳 null */
    async blob(path: string, type = ""): Promise<string | null> {
      if (closed) return null;
      const url = URL.createObjectURL(await store.readBlob(path, type));
      return keep({ url, release: () => URL.revokeObjectURL(url) });
    },
    close(): void {
      closed = true;
      releases.splice(0).forEach((release) => release());
    },
  };
}

export class NotFoundError extends Error {
  constructor(path: string) {
    super(`找不到檔案：${path}`);
    this.name = "NotFoundError";
  }
}

/** 正規化相對路徑；不合法（含 ..、空白段落）時丟出錯誤。 */
export function normalizePath(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter((p) => p !== "" && p !== ".");
  for (const p of parts) {
    if (p === "..") throw new Error(`路徑不可以包含 ..：${path}`);
  }
  return parts.join("/");
}

export function joinPath(...parts: string[]): string {
  return normalizePath(parts.filter(Boolean).join("/"));
}

export function dirname(path: string): string {
  const p = normalizePath(path);
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
}

export function basename(path: string): string {
  const p = normalizePath(path);
  return p.slice(p.lastIndexOf("/") + 1);
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

export async function readText(store: FileStore, path: string): Promise<string> {
  return decoder.decode(await store.readBytes(path)).replace(/^﻿/, "");
}

export async function writeText(store: FileStore, path: string, text: string): Promise<void> {
  await store.writeBytes(path, encoder.encode(text));
}

export async function readJson<T>(store: FileStore, path: string): Promise<T> {
  return JSON.parse(await readText(store, path)) as T;
}

export async function writeJson(store: FileStore, path: string, data: unknown): Promise<void> {
  await writeText(store, path, `${JSON.stringify(data, null, 2)}\n`);
}

/** JSON 內容壞掉（不是暫時讀不到）：呼叫端可以先備份再用預設值 */
export class CorruptJsonError extends Error {
  constructor(
    public path: string,
    cause: unknown,
  ) {
    super(`${path} 的內容壞掉了（${(cause as Error)?.message ?? cause}）`);
    this.name = "CorruptJsonError";
  }
}

/**
 * 讀 JSON：檔案不存在回傳 undefined；存在但讀不出來（暫時的讀取錯誤）照樣丟出錯誤，
 * 內容不是合法的 JSON 時丟出 CorruptJsonError。不會把「讀不到」當成「沒有」——
 * 否則下一次存檔會用空白內容蓋掉原檔。
 */
export async function readJsonIfExists<T>(store: FileStore, path: string): Promise<T | undefined> {
  if (!(await store.exists(path))) return undefined;
  const text = await readText(store, path);
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw new CorruptJsonError(path, e);
  }
}

/** 讀 JSON；檔案不存在或壞掉時回傳 undefined。只用在讀不到也不會造成覆寫的地方。 */
export async function tryReadJson<T>(store: FileStore, path: string): Promise<T | undefined> {
  try {
    return await readJson<T>(store, path);
  } catch {
    return undefined;
  }
}

/** 遞迴列出資料夾底下所有檔案（相對於 dir 的路徑）。 */
export async function walk(store: FileStore, dir: string): Promise<string[]> {
  const out: string[] = [];
  const base = normalizePath(dir);
  async function visit(rel: string): Promise<void> {
    for (const e of await store.list(joinPath(base, rel))) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.kind === "dir") await visit(child);
      else out.push(child);
    }
  }
  await visit("");
  return out.sort();
}
