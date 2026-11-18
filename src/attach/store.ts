/**
 * 附件的存取（SPEC §12.6）：存在這一刷（或總導師對話）資料夾的 attachments/。
 *
 *   attachments/<id>.<副檔名>        原檔（圖片已縮到長邊 1600）
 *   attachments/<id>.json            文件轉好的文字（DocText）
 *   attachments/<id>-img-<n>.<副檔名> Word 內嵌的圖片
 */
import { joinPath, readText, writeText, type FileStore } from "../storage/fs";
import { uid } from "../session/attempts";
import { extractDocument } from "./extract";
import { classifyFile, extOf, MAX_ATTACH_BYTES, unsupportedMessage, type Attachment, type DocText } from "./types";

export const ATTACH_DIR = "attachments";

export interface IncomingFile {
  name: string;
  type: string;
  bytes: Uint8Array;
}

/** 圖片的前處理（縮到長邊 1600、重新編碼）；由呼叫端提供（瀏覽器用 canvas），測試時可以省略 */
export type PrepareImage = (file: IncomingFile) => Promise<{ bytes: Uint8Array; mime: string; ext: string; width: number; height: number }>;

const MIME_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "image/bmp": "bmp", "image/x-emf": "emf", "image/x-wmf": "wmf" };

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}

/** 檢查能不能附上：格式、大小。可以的話回傳 null，不行就回傳說明 */
export function checkFile(name: string, type: string, size: number): string | null {
  if (!classifyFile(name, type)) return unsupportedMessage(name);
  if (size > MAX_ATTACH_BYTES) return `「${name}」超過 ${Math.round(MAX_ATTACH_BYTES / 1024 / 1024)} MB，請縮小或只附需要的部分。`;
  return null;
}

/** 存一個附件：圖片縮小後存檔；文件存原檔並轉成文字。失敗時丟出錯誤（什麼都不留）。 */
export async function saveAttachment(store: FileStore, dir: string, file: IncomingFile, opts: { prepareImage?: PrepareImage; sketch?: boolean } = {}): Promise<Attachment> {
  const problem = checkFile(file.name, file.type, file.bytes.length);
  if (problem) throw new Error(problem);
  const kind = classifyFile(file.name, file.type)!;
  const id = uid();
  const base: Pick<Attachment, "id" | "name" | "kind" | "size"> = { id, name: file.name.slice(0, 120) || "附件", kind, size: file.bytes.length };
  if (kind === "image") {
    const img = opts.prepareImage ? await opts.prepareImage(file) : { bytes: file.bytes, mime: file.type || "image/png", ext: extOf(file.name) || "png", width: 0, height: 0 };
    const path = joinPath(ATTACH_DIR, `${id}.${img.ext}`);
    await store.writeBytes(joinPath(dir, path), img.bytes);
    return { ...base, mime: img.mime, path, ...(img.width ? { width: img.width, height: img.height } : {}), ...(opts.sketch ? { sketch: true } : {}) };
  }
  const path = joinPath(ATTACH_DIR, `${id}.${extOf(file.name) || "bin"}`);
  const written: string[] = [];
  try {
    await store.writeBytes(joinPath(dir, path), file.bytes);
    written.push(path);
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
      written.push(p);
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
  } catch (e) {
    for (const p of written) await store.remove(joinPath(dir, p)).catch(() => undefined);
    throw e;
  }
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

/** 對話紀錄裡所有的附件（舊的在前） */
export function allAttachments(chat: ReadonlyArray<{ attachments?: Attachment[] }>): Attachment[] {
  return chat.flatMap((m) => m.attachments ?? []);
}
