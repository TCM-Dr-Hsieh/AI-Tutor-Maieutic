// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 附件的存取（SPEC §12.6）：存在這一刷（或總導師對話）資料夾的 attachments/。
 *
 *   attachments/<id>.<副檔名>        原檔（圖片已縮到長邊 1600）
 *   attachments/<id>.json            文件轉好的文字（DocText）
 *   attachments/<id>-img-<n>.<副檔名> Word 內嵌的圖片
 */
import { base64ToBytes, bytesToBase64 } from "../lib/base64";
import { joinPath, readText, writeBlob, writeText, type FileStore } from "../storage/fs";
import { enqueueSave } from "../storage/saveQueue";
import { uid } from "../session/attempts";
import { extractDocument } from "./extract";
import { classifyFile, extOf, maxBytesOf, unsupportedMessage, type Attachment, type DocText } from "./types";

export const ATTACH_DIR = "attachments";

export interface IncomingFile {
  name: string;
  type: string;
  bytes: Uint8Array;
}

/** 圖片的前處理（縮到長邊 1600、重新編碼）；由呼叫端提供（瀏覽器用 canvas），測試時可以省略 */
export type PrepareImage = (file: IncomingFile) => Promise<{ bytes: Uint8Array; mime: string; ext: string; width: number; height: number }>;

const MIME_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "image/bmp": "bmp", "image/x-emf": "emf", "image/x-wmf": "wmf" };

export { base64ToBytes, bytesToBase64 };

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}

/**
 * 檢查能不能附上：格式、大小。可以的話回傳 null，不行就回傳說明。
 * pdfMaxBytes：PDF 另外的大小上限（快速學習的共用資源和插入白板的 PDF 一樣是 100 MB；SPEC §8.4.2）
 */
export function checkFile(name: string, type: string, size: number, opts: { pdfMaxBytes?: number } = {}): string | null {
  const kind = classifyFile(name, type);
  if (!kind) return unsupportedMessage(name);
  const max = kind === "pdf" && opts.pdfMaxBytes ? opts.pdfMaxBytes : maxBytesOf(kind);
  if (size > max) return `「${name}」超過 ${Math.round(max / 1024 / 1024)} MB，請${kind === "video" ? "剪短或壓縮" : "縮小或只附需要的部分"}。`;
  return null;
}

/** 影片附件：一段一段寫進 attachments/（不整個讀進記憶體），不轉文字 */
export function saveVideoAttachment(store: FileStore, dir: string, file: { name: string; type: string; blob: Blob; duration?: number }): Promise<Attachment> {
  const problem = checkFile(file.name, file.type, file.blob.size);
  if (problem) return Promise.reject(new Error(problem));
  if (classifyFile(file.name, file.type) !== "video") return Promise.reject(new Error(`「${file.name}」不是影片。`));
  return enqueueSave(joinPath(dir, ATTACH_DIR), async () => {
    const id = uid();
    const ext = extOf(file.name) || (file.type === "video/webm" ? "webm" : "mp4");
    const path = joinPath(ATTACH_DIR, `${id}.${ext}`);
    try {
      await writeBlob(store, joinPath(dir, path), file.blob);
    } catch (e) {
      await removeAndRecord(store, dir, [id]);
      throw e;
    }
    return {
      id,
      name: file.name.slice(0, 120) || "影片",
      kind: "video",
      mime: file.type || (ext === "webm" ? "video/webm" : "video/mp4"),
      size: file.blob.size,
      path,
      ...(file.duration && Number.isFinite(file.duration) ? { duration: Math.round(file.duration * 10) / 10 } : {}),
    };
  });
}

/**
 * 存一個附件：圖片縮小後存檔；文件存原檔並轉成文字。失敗時丟出錯誤，已經寫下的檔案刪掉；
 * 刪不掉的記進待刪清單，下次打開時再刪（不會留下沒人用的檔案）。
 * 排進這個附件資料夾的寫入佇列（刪除專案時會等它，也會擋掉刪除後才到的寫入）。
 */
export function saveAttachment(store: FileStore, dir: string, file: IncomingFile, opts: { prepareImage?: PrepareImage; sketch?: boolean; pdfMaxBytes?: number } = {}): Promise<Attachment> {
  const problem = checkFile(file.name, file.type, file.bytes.length, opts);
  if (problem) return Promise.reject(new Error(problem));
  if (classifyFile(file.name, file.type) === "video") return Promise.reject(new Error("影片要用 saveVideoAttachment 存。"));
  return enqueueSave(joinPath(dir, ATTACH_DIR), async () => {
    const id = uid();
    try {
      return await writeAttachment(store, dir, file, opts, id);
    } catch (e) {
      await removeAndRecord(store, dir, [id]);
      throw e;
    }
  });
}

async function writeAttachment(store: FileStore, dir: string, file: IncomingFile, opts: { prepareImage?: PrepareImage; sketch?: boolean }, id: string): Promise<Attachment> {
  const kind = classifyFile(file.name, file.type)!;
  const base: Pick<Attachment, "id" | "name" | "kind" | "size"> = { id, name: file.name.slice(0, 120) || "附件", kind, size: file.bytes.length };
  if (kind === "image") {
    const img = opts.prepareImage ? await opts.prepareImage(file) : { bytes: file.bytes, mime: file.type || "image/png", ext: extOf(file.name) || "png", width: 0, height: 0 };
    const path = joinPath(ATTACH_DIR, `${id}.${img.ext}`);
    await store.writeBytes(joinPath(dir, path), img.bytes);
    return { ...base, mime: img.mime, path, ...(img.width ? { width: img.width, height: img.height } : {}), ...(opts.sketch ? { sketch: true } : {}) };
  }
  if (kind === "video") throw new Error("影片要用 saveVideoAttachment 存。");
  const path = joinPath(ATTACH_DIR, `${id}.${extOf(file.name) || "bin"}`);
  await store.writeBytes(joinPath(dir, path), file.bytes);
  let extracted;
  try {
    extracted = await extractDocument(kind, file.bytes);
  } catch (e) {
    const msg = (e as Error).message || String(e);
    throw new Error(/password/i.test(msg) ? `「${file.name}」有密碼保護，請先解除密碼再附上。` : `讀不出「${file.name}」的內容：${msg}`);
  }
  const images: DocText["images"] = [];
  for (const [i, im] of extracted.docxImages.entries()) {
    const p = joinPath(ATTACH_DIR, `${id}-img-${i + 1}.${MIME_EXT[im.mime] ?? "png"}`);
    await store.writeBytes(joinPath(dir, p), base64ToBytes(im.base64));
    images.push({ path: p, mime: im.mime });
  }
  const doc: DocText = { ...extracted.doc, images };
  const textPath = joinPath(ATTACH_DIR, `${id}.json`);
  await writeText(store, joinPath(dir, textPath), JSON.stringify(doc));
  const chars = doc.parts.reduce((n, p) => n + p.text.length, 0);
  return {
    ...base,
    mime: file.type || "application/octet-stream",
    path,
    textPath,
    parts: doc.parts.length,
    chars,
    ...(doc.blankPages?.length ? { blankPages: doc.blankPages } : {}),
    ...(images.length ? { images: images.length } : {}),
  };
}

export async function readDocText(store: FileStore, dir: string, a: Attachment): Promise<DocText | null> {
  if (!a.textPath) return null;
  try {
    return JSON.parse(await readText(store, joinPath(dir, a.textPath))) as DocText;
  } catch {
    return null;
  }
}

export function readAttachmentBytes(store: FileStore, dir: string, path: string): Promise<Uint8Array> {
  return store.readBytes(joinPath(dir, path));
}

/** 這個檔名是不是屬於這些附件（原檔 <id>.<副檔名>、轉好的文字 <id>.json、Word 內嵌圖片 <id>-img-<n>） */
const belongsTo = (name: string, ids: string[]) => ids.some((id) => name === id || name.startsWith(`${id}.`) || name.startsWith(`${id}-img-`));

/**
 * 刪掉指定 id 的附件檔；回傳還沒刪掉的 id（刪檔或列出資料夾失敗）。
 */
async function removeIds(store: FileStore, folder: string, ids: string[]): Promise<string[]> {
  const left = new Set<string>();
  let entries;
  try {
    entries = await store.list(folder);
  } catch {
    return ids;
  }
  for (const e of entries) {
    if (e.kind !== "file" || !belongsTo(e.name, ids)) continue;
    const path = joinPath(folder, e.name);
    try {
      await store.remove(path);
    } catch {
      // 檔案已經不在（例如同時有另一次在刪）就算刪好了；確定還在才記下來
      const still = await store.exists(path).catch(() => true);
      const id = still ? ids.find((x) => belongsTo(e.name, [x])) : undefined;
      if (id) left.add(id);
    }
  }
  return [...left];
}

/** 待刪清單（確定要刪、但還沒刪成功的附件 id）：存在附件資料夾裡，寫不進去時至少留在記憶體 */
const PENDING_REMOVAL = "_pending-delete.json";
const pendingRemoval = new Map<string, Set<string>>();

async function readPendingRemoval(store: FileStore, dir: string): Promise<Set<string>> {
  const ids = new Set(pendingRemoval.get(dir) ?? []);
  try {
    const path = joinPath(dir, ATTACH_DIR, PENDING_REMOVAL);
    if (await store.exists(path)) for (const id of JSON.parse(await readText(store, path)) as unknown[]) if (typeof id === "string") ids.add(id);
  } catch {
    /* 讀不到就只用記憶體裡的 */
  }
  return ids;
}

async function writePendingRemoval(store: FileStore, dir: string, ids: Set<string>): Promise<void> {
  const path = joinPath(dir, ATTACH_DIR, PENDING_REMOVAL);
  if (ids.size) pendingRemoval.set(dir, ids);
  else pendingRemoval.delete(dir);
  try {
    if (ids.size) await writeText(store, path, JSON.stringify([...ids]));
    else if (await store.exists(path)) await store.remove(path);
  } catch {
    /* 寫不進去：記憶體裡還有，這次執行期間打開時會再試 */
  }
}

/**
 * 刪掉剛存的附件（原檔、轉好的文字、Word 內嵌圖片）：存好之後才發現已經按了 ⏹、或同一次送出的其他附件存不進去時用。
 * 這些附件沒有進到對話紀錄。刪不掉的記進待刪清單，下次打開這一刷時再刪（不會影響其他附件）。
 */
export function removeAttachments(store: FileStore, dir: string, items: Attachment[]): Promise<void> {
  if (!items.length) return Promise.resolve();
  // 同一個附件資料夾的寫入、刪除與待刪清單依序進行（開發版會同時打開兩次；清單不會被晚到的那次寫回舊內容）
  return enqueueSave(joinPath(dir, ATTACH_DIR), () => removeAndRecord(store, dir, items.map((a) => a.id)));
}

/** 刪掉這些 id 的附件檔，刪不掉的記進待刪清單（呼叫端必須已經在這個附件資料夾的佇列裡） */
async function removeAndRecord(store: FileStore, dir: string, idsToRemove: string[]): Promise<void> {
  const left = await removeIds(store, joinPath(dir, ATTACH_DIR), idsToRemove);
  if (!left.length) return;
  const ids = await readPendingRemoval(store, dir);
  for (const id of left) ids.add(id);
  await writePendingRemoval(store, dir, ids);
}

/**
 * 打開一刷或總導師對話時，重刪待刪清單上的附件。只動清單上的 id（確定沒進到對話紀錄的），
 * 不依對話紀錄推斷「沒用到」：對話紀錄暫時讀不到、或舊畫面的動作晚到，都不會誤刪已經送出的附件。
 */
export function retryPendingRemovals(store: FileStore, dir: string): Promise<void> {
  return enqueueSave(joinPath(dir, ATTACH_DIR), async () => {
    const ids = await readPendingRemoval(store, dir);
    if (!ids.size) return;
    const left = await removeIds(store, joinPath(dir, ATTACH_DIR), [...ids]);
    await writePendingRemoval(store, dir, new Set(left));
  });
}

/** 對話紀錄裡所有的附件（舊的在前） */
export function allAttachments(chat: ReadonlyArray<{ attachments?: Attachment[] }>): Attachment[] {
  return chat.flatMap((m) => m.attachments ?? []);
}
