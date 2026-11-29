// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板上插入的 PDF（SPEC §11.5）：原檔存在這一刷（或總導師對話）資料夾的 documents/，和對話附件一樣轉好文字。
 *
 *   documents/index.json   插入過的 PDF（Attachment 的格式，kind 一律是 pdf）
 *   documents/<id>.pdf     原檔
 *   documents/<id>.json    每一頁的文字（DocText；掃描頁標成沒有文字）
 *
 * 對話附件裡的 PDF 直接引用 attachments/<id>.pdf，不另外複製。AI 在虛擬檔案系統的 /this/documents/ 讀得到（read、search、view）。
 */
import { attachmentFiles, type RenderPdfPage } from "../attach/agent";
import { extractDocument } from "../attach/extract";
import { readDocText } from "../attach/store";
import type { Attachment, DocText } from "../attach/types";
import type { MountLoader } from "../agent/vfs";
import { uid } from "../session/attempts";
import { joinPath, readText, writeText, type FileStore } from "../storage/fs";
import { enqueueSave } from "../storage/saveQueue";

export const DOCUMENTS_DIR = "documents";
const INDEX = `${DOCUMENTS_DIR}/index.json`;
/** 虛擬檔案系統裡的位置 */
export const THIS_DOCUMENTS = "/this/documents";
/** 一份 PDF 的大小上限（老師的講義常常很大；附件是 30 MB） */
export const MAX_PDF_BYTES = 100 * 1024 * 1024;

/** 可以插入白板的 PDF：插入過的（documents/）、對話附件裡的（attachments/） */
export interface PdfSource {
  /** 相對於這一刷資料夾 */
  path: string;
  /** 原本的檔名 */
  name: string;
  pages?: number;
  /** 插入過的、對話附件裡的，或快速學習本章的共用資源（path 是 shared:<id>，插入前先複製到 documents/；SPEC §8.4.4） */
  from: "document" | "attachment" | "shared";
  /** 這一份轉好的文字（掃描頁沒有） */
  textPath?: string;
  /** 沒有文字層的頁（可能是掃描頁），1 起算 */
  blankPages?: number[];
}

/** 白板上指到 PDF 的路徑：只能是這個資料夾裡 documents/、attachments/ 底下的 .pdf */
export function safePdfPath(path: string): string | null {
  const p = path.trim().replace(/^\.\//, "").split("#")[0];
  if (!p || p.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(p)) return null;
  const parts = p.split("/");
  if (parts.length !== 2 || (parts[0] !== DOCUMENTS_DIR && parts[0] !== "attachments") || !/^[^\\/:*?"<>|]+\.pdf$/i.test(parts[1])) return null;
  return p;
}

/** 連到 PDF 某一頁的寫法：documents/x.pdf#page=3（沒有頁碼就是整份） */
export function pdfHref(path: string, page?: number): string {
  return page ? `${path}#page=${page}` : path;
}

/** 連結的網址 → PDF 的路徑與頁碼（不是這個資料夾裡的 PDF 回傳 null） */
export function parsePdfHref(href: string): { path: string; page?: number } | null {
  let raw = href.trim();
  try {
    raw = decodeURI(raw);
  } catch {
    /* 照原樣 */
  }
  const path = safePdfPath(raw);
  if (!path) return null;
  const page = Number(/#page=(\d+)/.exec(raw)?.[1]);
  return { path, ...(page > 0 ? { page } : {}) };
}

/** 這一行裡、pos（行內第幾個字）落在哪一個 Markdown 連結上：回傳連結的網址 */
export function linkAt(lineText: string, col: number): string | null {
  const re = /\[(?:[^\]\\]|\\.)*\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g;
  for (let m = re.exec(lineText); m; m = re.exec(lineText)) if (col >= m.index && col <= m.index + m[0].length) return m[1];
  return null;
}

function validRecord(a: unknown): a is Attachment {
  const r = a as Attachment;
  return !!r && typeof r.id === "string" && typeof r.name === "string" && r.kind === "pdf" && typeof r.path === "string" && !!safePdfPath(r.path);
}

const brokenIndex = () => new Error("插入過的 PDF 清單壞掉了（documents/index.json）");

/**
 * 清單原本的每一筆（格式不對的也在）。讀不到（暫時的錯誤）、不是 JSON、不是陣列時丟出錯誤：存新的時才不會蓋掉清單
 * （2026-11-24 複查：原本不是陣列時當成空的，下次插入就蓋掉了）
 */
async function readIndex(store: FileStore, dir: string): Promise<unknown[]> {
  const p = joinPath(dir, INDEX);
  if (!(await store.exists(p))) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(await readText(store, p));
  } catch (e) {
    if (e instanceof SyntaxError) throw brokenIndex();
    throw e;
  }
  if (!Array.isArray(raw)) throw brokenIndex();
  return raw;
}

/** 插入過的 PDF；沒有時是空的。格式不對的那幾筆略過（存新的時照原樣留著）；清單壞掉、讀不到時丟出錯誤 */
export async function listDocuments(store: FileStore, dir: string): Promise<Attachment[]> {
  return (await readIndex(store, dir)).filter(validRecord);
}

/** 是不是 PDF：檔頭是 %PDF- */
export function looksLikePdf(bytes: Uint8Array): boolean {
  return bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * 存一份 PDF 到 documents/：存原檔、轉好每一頁的文字、加進清單。同一份（內容一樣）插入過就沿用，不另存。
 * 排進 documents/ 的寫入佇列；失敗時已經寫下的檔案刪掉
 */
export function saveDocument(store: FileStore, dir: string, file: { name: string; bytes: Uint8Array }): Promise<Attachment> {
  if (!looksLikePdf(file.bytes)) return Promise.reject(new Error(`「${file.name}」不是 PDF 檔。`));
  if (file.bytes.length > MAX_PDF_BYTES) return Promise.reject(new Error(`「${file.name}」超過 ${MAX_PDF_BYTES / 1024 / 1024} MB。`));
  return enqueueSave(joinPath(dir, DOCUMENTS_DIR), async () => {
    const raw = await readIndex(store, dir);
    const list = raw.filter(validRecord);
    const hash = await sha256(file.bytes);
    const same = list.find((a) => (a as Attachment & { sha256?: string }).sha256 === hash);
    if (same) return same;
    const id = uid();
    const path = joinPath(DOCUMENTS_DIR, `${id}.pdf`);
    const textPath = joinPath(DOCUMENTS_DIR, `${id}.json`);
    try {
      await store.writeBytes(joinPath(dir, path), file.bytes);
      let extracted;
      try {
        extracted = await extractDocument("pdf", file.bytes);
      } catch (e) {
        const msg = (e as Error).message || String(e);
        throw new Error(/password/i.test(msg) ? `「${file.name}」有密碼保護，請先解除密碼再插入。` : `讀不出「${file.name}」的內容：${msg}`);
      }
      const doc: DocText = { ...extracted.doc, images: [] };
      await writeText(store, joinPath(dir, textPath), JSON.stringify(doc));
      const rec: Attachment & { sha256: string } = {
        id,
        name: file.name.slice(0, 120) || "講義.pdf",
        kind: "pdf",
        mime: "application/pdf",
        size: file.bytes.length,
        path,
        textPath,
        parts: doc.parts.length,
        chars: doc.parts.reduce((n, p) => n + p.text.length, 0),
        ...(doc.blankPages?.length ? { blankPages: doc.blankPages } : {}),
        sha256: hash,
      };
      // 格式不對的那幾筆也照原樣寫回去（只是顯示時略過）
      await writeText(store, joinPath(dir, INDEX), JSON.stringify([...raw, rec]));
      return rec;
    } catch (e) {
      await store.remove(joinPath(dir, path)).catch(() => undefined);
      await store.remove(joinPath(dir, textPath)).catch(() => undefined);
      throw e;
    }
  });
}

/** 可以插入白板的 PDF：插入過的在前，再來是對話附件裡的 */
export function pdfSources(documents: Attachment[], attachments: Attachment[]): PdfSource[] {
  const one = (a: Attachment, from: PdfSource["from"]): PdfSource => ({
    path: a.path,
    name: a.name,
    from,
    ...(a.parts ? { pages: a.parts } : {}),
    ...(a.textPath ? { textPath: a.textPath } : {}),
    ...(a.blankPages?.length ? { blankPages: a.blankPages } : {}),
  });
  return [...documents.map((a) => one(a, "document")), ...attachments.filter((a) => a.kind === "pdf" && safePdfPath(a.path)).map((a) => one(a, "attachment"))];
}

/** 某一頁轉好的文字（掃描頁、讀不到時 null） */
export async function pageText(store: FileStore, dir: string, src: Pick<Attachment, "textPath" | "blankPages">, page: number): Promise<string | null> {
  if (src.blankPages?.includes(page)) return null;
  const doc = await readDocText(store, dir, src as Attachment);
  const text = doc?.parts[page - 1]?.text.trim();
  return text || null;
}

/** 虛擬檔案系統的 /this/documents：白板上插入過的 PDF（read 讀每一頁的文字、view 看某一頁） */
export function documentsMount(store: FileStore, dir: string, opts: { renderPdfPage?: RenderPdfPage } = {}): MountLoader {
  return async () => {
    const docs = await listDocuments(store, dir).catch(() => [] as Attachment[]);
    if (!docs.length) return { files: [], dirs: [] };
    return {
      files: attachmentFiles(store, dir, docs, THIS_DOCUMENTS, { ...opts, local: true }).map((f) => ({ ...f, index: { dir } })),
      dirs: [{ path: THIS_DOCUMENTS, title: "白板上插入過的 PDF（老師的講義等）" }],
    };
  };
}
