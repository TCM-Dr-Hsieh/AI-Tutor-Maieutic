// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 快速學習在虛擬檔案系統裡的資料（SPEC §8.4.4、§8.4.5）。一律唯讀：
 *
 * - 筆記的家教：/chapter/intro.md、/chapter/resources/<檔名>、/chapter/notes/<筆記名>/（本章的其他筆記）
 * - 學習總導師：/quick/<章節名>/ 底下同樣的結構（所有筆記）
 *
 * 每個筆記：note.md（學習目標、白板、紅筆、涵蓋度、口試、評分、附件清單）、chat.md、attachments/、documents/、figures/。
 */
import { attachmentFiles, type RenderPdfPage } from "../attach/agent";
import { allAttachments } from "../attach/store";
import type { Mount, MountLoader, VDir, VFile } from "../agent/vfs";
import { attemptDetails } from "../mentor/data";
import { listDocuments } from "../pdf/documents";
import type { AssessmentRecord } from "../session/analytics";
import { chatTranscript } from "../session/chatText";
import type { SvgToPng } from "../session/vfsMounts";
import type { Attempt } from "../session/types";
import type { FileStore } from "../storage/fs";
import { noteFolderNames } from "./material";
import { chapterDir, listNotes, listResources, loadNote, noteDir, noteStarted, readIntro, type QuickNoteMeta } from "./store";

/** 沒有內容時讀到的說明（語意搜尋不搜它們：VFile.emptyNote） */
const NO_CHAT = "（這個筆記沒有 AI 對話）";
const NO_INTRO = "（沒有寫課程簡介）";

export interface ChapterRef {
  id: string;
  name: string;
}

interface ChapterMountOptions {
  store: FileStore;
  chapter: ChapterRef;
  /** 掛在哪裡：/chapter（家教）、/quick/<章節名>（總導師） */
  root: string;
  /** 不列出的筆記（家教自己的筆記在 /this） */
  skipNote?: string;
  /** 這一章的評分紀錄（note.md 的評分） */
  records: () => Promise<AssessmentRecord[]>;
  renderPdfPage?: RenderPdfPage;
  svgToPng?: SvgToPng;
}

/** 一個筆記給 AI 讀的 note.md：名稱、學習目標，以及白板、紅筆、涵蓋度、口試、評分、附件、插入的 PDF */
export async function quickNoteText(store: FileStore, chapter: ChapterRef, note: QuickNoteMeta, a: Attempt, records: AssessmentRecord[], base: string): Promise<string> {
  const out = [`快速學習「${chapter.name}」的筆記「${note.name}」（建立於 ${new Date(note.createdAt).toLocaleDateString()}）`];
  out.push("", "【學習目標】", note.objectives?.length ? note.objectives.map((o, i) => `${i + 1}. ${o}`).join("\n") : "（沒有列出）");
  const recs = records.filter((r) => r.source === "quick" && r.attemptId === note.id);
  out.push(...attemptDetails(a, recs, { full: true, withChat: false, base }));
  const docs = await listDocuments(store, noteDir(chapter.id, note.id)).catch(() => []);
  if (docs.length) out.push("", "【插入白板的 PDF】（read 讀文字、view 加 page 看某一頁）", ...docs.map((d) => `- ${base}/documents/${d.name}`));
  return out.join("\n");
}

async function noteFiles(o: ChapterMountOptions, note: QuickNoteMeta, base: string, files: VFile[], dirs: VDir[]): Promise<void> {
  const { store, chapter } = o;
  const dir = noteDir(chapter.id, note.id);
  const index = { dir };
  let loaded: Promise<Attempt> | null = null;
  const attempt = () => (loaded ??= loadNote(store, chapter.id, note.id));
  dirs.push({ path: base, title: `筆記：${note.name}` });
  files.push(
    { path: `${base}/note.md`, title: "學習目標、白板、紅筆、涵蓋度、口試、評分、附件清單", text: async () => quickNoteText(store, chapter, note, await attempt(), await o.records(), base), index },
    { path: `${base}/chat.md`, title: "這個筆記的 AI 對話", text: async () => chatTranscript((await attempt()).chat, "家教") || NO_CHAT, emptyNote: NO_CHAT, index },
  );
  let full: Attempt;
  try {
    full = await attempt();
  } catch {
    return;
  }
  const att = allAttachments(full.chat);
  if (att.length) {
    dirs.push({ path: `${base}/attachments`, title: `「${note.name}」的對話附件` });
    files.push(...attachmentFiles(store, dir, att, `${base}/attachments`, { renderPdfPage: o.renderPdfPage }).map((f) => ({ ...f, index })));
  }
  const docs = await listDocuments(store, dir).catch(() => []);
  if (docs.length) {
    dirs.push({ path: `${base}/documents`, title: `「${note.name}」白板上插入的 PDF` });
    files.push(...attachmentFiles(store, dir, docs, `${base}/documents`, { renderPdfPage: o.renderPdfPage }).map((f) => ({ ...f, index })));
  }
  for (const [path, svg] of Object.entries(full.figures)) {
    files.push({
      path: `${base}/${path}`,
      title: "白板上的圖",
      view: async () => {
        const png = o.svgToPng ? await o.svgToPng(svg) : null;
        return png ? { label: `${base}/${path}`, dataUrl: png } : "錯誤：目前不能把圖轉成圖片。";
      },
    });
  }
}

/** 一個章節的檔案（root 底下） */
async function chapterContent(o: ChapterMountOptions): Promise<Mount> {
  const { store, chapter, root } = o;
  const index = { dir: chapterDir(chapter.id) };
  const files: VFile[] = [{ path: `${root}/intro.md`, title: `課程簡介：${chapter.name}`, text: async () => (await readIntro(store, chapter.id)).trim() || NO_INTRO, emptyNote: NO_INTRO, index }];
  const dirs: VDir[] = [{ path: root, title: `快速學習的章節：${chapter.name}` }];
  const resources = await listResources(store, chapter.id).catch(() => []);
  if (resources.length) {
    dirs.push({ path: `${root}/resources`, title: "共用學習資源（學生匯入的教材）" });
    files.push(...attachmentFiles(store, chapterDir(chapter.id), resources, `${root}/resources`, { renderPdfPage: o.renderPdfPage }).map((f) => ({ ...f, index })));
  }
  const notes = await listNotes(store, chapter.id).catch(() => [] as QuickNoteMeta[]);
  const folders = noteFolderNames(notes);
  const shown = notes.filter((n) => n.id !== o.skipNote);
  if (shown.length) dirs.push({ path: `${root}/notes`, title: o.skipNote ? "本章的其他筆記（唯讀）" : "學習筆記" });
  for (const n of shown) {
    // 只打開沒寫過的筆記沒有內容：只列在 note.md 的清單上就好
    if (!(await noteStarted(store, chapter.id, n.id).catch(() => false))) {
      dirs.push({ path: `${root}/notes/${folders.get(n.id)}`, title: `筆記：${n.name}（還沒有寫）` });
      continue;
    }
    await noteFiles(o, n, `${root}/notes/${folders.get(n.id)}`, files, dirs);
  }
  return { files, dirs };
}

/** 筆記的家教：/chapter（課程簡介、共用資源、本章的其他筆記） */
export function chapterMount(o: Omit<ChapterMountOptions, "root">): MountLoader {
  return chapterMountAt(o, "/chapter");
}

/** 一個章節掛在 root 底下（家教的 /chapter；語意搜尋索引也用總導師的 /quick/<章節名>，quick/searchIndex.ts） */
export function chapterMountAt(o: Omit<ChapterMountOptions, "root">, root: string): MountLoader {
  return () => chapterContent({ ...o, root });
}

/** 章節在 /quick 底下的資料夾名稱：斜線換掉，同名的依先後加「（2）」 */
export function chapterFolderNames(chapters: ChapterRef[]): Map<string, string> {
  return noteFolderNames(chapters.map((c) => ({ id: c.id, name: c.name, createdAt: "" })));
}

/** 學習總導師：/quick/<章節名>/（所有章節、所有筆記） */
export function quickMount(o: { store: FileStore; chapters: () => Promise<Array<ChapterRef & { records: AssessmentRecord[] }>>; renderPdfPage?: RenderPdfPage; svgToPng?: SvgToPng }): MountLoader {
  return async () => {
    const chapters = await o.chapters();
    if (!chapters.length) return { files: [], dirs: [] };
    const folders = chapterFolderNames(chapters);
    const files: VFile[] = [];
    const dirs: VDir[] = [{ path: "/quick", title: "快速學習（學生自己建立的章節）" }];
    for (const c of chapters) {
      const m = await chapterContent({ store: o.store, chapter: c, root: `/quick/${folders.get(c.id)}`, records: async () => c.records, renderPdfPage: o.renderPdfPage, svgToPng: o.svgToPng });
      files.push(...m.files);
      dirs.push(...m.dirs);
    }
    return { files, dirs };
  };
}
