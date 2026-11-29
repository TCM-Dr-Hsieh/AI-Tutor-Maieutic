// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板的 PDF 存取（SPEC §11.5）：家教（SessionView）與學習總導師（MentorView）共用。
 * 插入的 PDF 存在 documents/（同一份只存一次）；對話附件裡的 PDF 直接引用。
 */
import { allAttachments } from "../attach/store";
import type { Attachment } from "../attach/types";
import { joinPath, type FileStore } from "../storage/fs";
import { pythonTasks, type PythonTasks } from "../python/appTasks";
import type { PythonEngine, PythonStatus } from "../python/runtime";
import { listDocuments, pageText, pdfSources, safePdfPath, saveDocument, type PdfSource } from "./documents";

export interface WhiteboardPdf {
  /** 可以插入的 PDF：插入過的、對話附件裡的、快速學習本章的共用資源 */
  sources(): Promise<PdfSource[]>;
  /** 快速學習本章的共用 PDF：複製一份到這個筆記的 documents/（同一份只存一次），回傳複製好的（SPEC §8.4.4） */
  adopt?(src: PdfSource): Promise<PdfSource>;
  /** 電腦裡的 PDF：存進 documents/ */
  importFile(file: File): Promise<PdfSource>;
  /** 原檔（path：documents/x.pdf 或 attachments/x.pdf） */
  bytes(path: string): Promise<Uint8Array>;
  /** 某一頁的文字層（掃描頁、讀不到時 null） */
  pageText(path: string, page: number): Promise<string | null>;
  /**
   * Python 的輔助（SPEC §11.5）：pdfplumber 讀表格與圖片位置、整理掃描頁、HEIC 轉檔。用 App 自己的 Python
   * （AppPython，和 AI 的分開）；這個環境不能用 Python 時沒有
   */
  tasks?(onStatus?: PythonStatus): PythonTasks;
}

/** HEIC 照片 → JPEG 的位元組（用白板的 Python 輔助；不能用 Python 時沒有） */
export function heicConverter(pdf: WhiteboardPdf): ((heic: Uint8Array, signal?: AbortSignal) => Promise<Uint8Array>) | undefined {
  if (!pdf.tasks) return undefined;
  return async (heic, signal) => {
    const j = await pdf.tasks!().heicToJpeg(heic, signal);
    const b64 = j.dataUrl.slice(j.dataUrl.indexOf(",") + 1);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };
}

/**
 * python：App 自己的 Python（AppPython；不是 AI 的那個）。
 * shared：快速學習本章的共用資源（資料夾與清單）；插入時先複製到這個筆記的 documents/，之後刪掉共用資源也不會壞
 */
export function boardPdf(o: {
  store: FileStore;
  dir: string;
  chat(): ReadonlyArray<{ attachments?: Attachment[] }>;
  python?: () => Pick<PythonEngine, "run"> | null;
  shared?: () => Promise<{ dir: string; list: Attachment[] }>;
}): WhiteboardPdf {
  const { store, dir } = o;
  const records = async () => [...(await listDocuments(store, dir).catch(() => [] as Attachment[])), ...allAttachments(o.chat()).filter((a) => a.kind === "pdf")];
  const sharedKey = (a: Attachment) => `shared:${a.id}`;
  return {
    async sources() {
      const own = pdfSources(await listDocuments(store, dir).catch(() => []), allAttachments(o.chat()));
      const sh = o.shared ? await o.shared().catch(() => null) : null;
      if (!sh) return own;
      const shared = sh.list
        .filter((a) => a.kind === "pdf")
        .map((a): PdfSource => ({ path: sharedKey(a), name: a.name, from: "shared", ...(a.parts ? { pages: a.parts } : {}), ...(a.blankPages?.length ? { blankPages: a.blankPages } : {}) }));
      return [...own, ...shared];
    },
    ...(o.shared
      ? {
          async adopt(src: PdfSource) {
            const sh = await o.shared!();
            const a = sh.list.find((x) => sharedKey(x) === src.path);
            if (!a) throw new Error(`「${src.name}」已經不在共用學習資源裡了。`);
            const rec = await saveDocument(store, dir, { name: a.name, bytes: await store.readBytes(joinPath(sh.dir, a.path)) });
            return pdfSources([rec], [])[0];
          },
        }
      : {}),
    async importFile(file) {
      const rec = await saveDocument(store, dir, { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
      return pdfSources([rec], [])[0];
    },
    bytes(path) {
      const p = safePdfPath(path);
      if (!p) return Promise.reject(new Error(`不是這裡的 PDF：${path}`));
      return store.readBytes(joinPath(dir, p));
    },
    async pageText(path, page) {
      const rec = (await records()).find((a) => a.path === path);
      return rec ? pageText(store, dir, rec, page).catch(() => null) : null;
    },
    ...(o.python
      ? {
          tasks: (onStatus?: PythonStatus) =>
            pythonTasks(
              () => {
                const engine = o.python!();
                if (!engine) throw new Error("這個環境不能使用 Python");
                return engine;
              },
              { onStatus },
            ),
        }
      : {}),
  };
}
