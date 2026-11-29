// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 快速學習的筆記給 AI 的教材（SPEC §8.4.4）：課程簡介、共用學習資源、本章的其他筆記。
 *
 * 課程簡介和整份放進來的資源合計 30,000 字（和講義整份放進上下文的上限一樣）：簡介一律整份；資源照匯入的順序，
 * 放得下的整份放，放不下的只附目錄（AI 用 read、search 讀需要的部分）；圖片只列出來。
 * 紅筆批改員、涵蓋度檢查員、口試官、評分員、嚴格模式的審查員拿到的教材（body）是「課程簡介＋整份放進來的資源」。
 */
import { attachmentFileNames, docText, outline, OUTLINE_CHARS, OUTLINE_MIN_CHARS } from "../attach/agent";
import { readDocText } from "../attach/store";
import { attachmentLabel, type Attachment } from "../attach/types";
import type { PromptQuick } from "../agent/sessionPrompt";
import { LONG_LECTURE_CHARS } from "../session/lectureDoc";
import type { SessionMaterial } from "../session/material";
import type { AttemptMeta } from "../session/types";
import type { FileStore } from "../storage/fs";
import { chapterDir, listNotes, listResources, noteUpdatedAt, readChapterSettings, readIntro, type ChapterSettings, type QuickNoteMeta } from "./store";

/** 課程簡介＋整份放進來的資源的上限 */
export const QUICK_MATERIAL_CHARS = LONG_LECTURE_CHARS;
/** 放不下的共用資源只附目錄：所有目錄合計最多幾個字（每份另外最多 OUTLINE_CHARS、至少 OUTLINE_MIN_CHARS；SPEC §8.4.4） */
export const QUICK_OUTLINES_CHARS = 12000;

export const CHAPTER_ROOT = "/chapter";
export const RESOURCES_ROOT = `${CHAPTER_ROOT}/resources`;
export const NOTES_ROOT = `${CHAPTER_ROOT}/notes`;

/** 筆記在資料夾裡的名稱（照建立的順序）：斜線換掉，同名的依先後加「（2）」，不分大小寫 */
export function noteFolderNames(notes: AttemptMeta[]): Map<string, string> {
  const taken = new Set<string>();
  const out = new Map<string, string>();
  for (const n of notes) {
    const clean = n.name.replace(/[/\\]/g, "／").trim() || "未命名";
    let name = clean;
    for (let k = 2; taken.has(name.toLowerCase()); k++) name = `${clean}（${k}）`;
    taken.add(name.toLowerCase());
    out.set(n.id, name);
  }
  return out;
}

/** 一份資源：AI 看到的路徑、說明，以及轉好的全文（圖片、讀不到的是 null） */
export interface ResourceDoc {
  a: Attachment;
  path: string;
  label: string;
  /** docText（和 read 讀到的一樣，行號一致）；圖片、讀不到時 null */
  text: string | null;
  /**
   * 目錄（太長放不下時用）：照分配到的字數產生，放不下時註明還有幾頁、從哪一頁（start_line）接著讀。
   * 2026-11-25 第三次複查 P3：原本先產生 4,000 字的目錄再截短，截短的那份註明要用 start_line，卻沒有給下一頁的行號
   */
  outline: ((maxChars: number) => string) | null;
}

/** 讀共用資源轉好的文字（AI 看到的名稱一律是虛擬檔案系統的檔名：同名的「（2）」） */
export async function resourceDocs(store: FileStore, chapterId: string, resources: Attachment[]): Promise<ResourceDoc[]> {
  const names = attachmentFileNames(resources);
  const dir = chapterDir(chapterId);
  const out: ResourceDoc[] = [];
  for (const raw of resources) {
    const name = names.get(raw.id) ?? raw.name;
    const a = name === raw.name ? raw : { ...raw, name };
    const path = `${RESOURCES_ROOT}/${name}`;
    if (a.kind === "image" || a.kind === "video") {
      out.push({ a, path, label: attachmentLabel(a), text: null, outline: null });
      continue;
    }
    const doc = await readDocText(store, dir, a);
    out.push({ a, path, label: attachmentLabel(a), text: doc ? docText(doc) : null, outline: doc ? (max) => outline(a, doc, path, max) : null });
  }
  return out;
}

/**
 * 分配上下文：課程簡介一律整份；資源照匯入的順序，放得下的整份放，放不下的只附目錄（後面比較短、還放得下的照樣整份放）。
 * 回傳給 prompt 的資源部分，以及給批改員等人的教材（簡介＋整份放進來的資源）
 */
export function planResources(intro: string, docs: ResourceDoc[], limit = QUICK_MATERIAL_CHARS): { prompt: Omit<PromptQuick, "intro" | "notes">; body: string } {
  let left = limit - intro.length;
  let outlineLeft = QUICK_OUTLINES_CHARS;
  const included: PromptQuick["included"] = [];
  const outlines: PromptQuick["outlines"] = [];
  const images: PromptQuick["images"] = [];
  for (const d of docs) {
    if (d.text === null) {
      if (d.a.kind === "image") images.push({ path: d.path, label: d.label });
      else outlines.push({ path: d.path, label: d.label, outline: "（讀不到轉好的文字）" });
      continue;
    }
    if (d.text.length <= left) {
      left -= d.text.length;
      included.push({ path: d.path, label: d.label, text: d.text });
    } else {
      // 目錄每一輪都固定帶：所有資源的目錄合計最多 QUICK_OUTLINES_CHARS，每份至少 OUTLINE_MIN_CHARS（2026-11-25 複查：
      // 原本份數沒有上限，一章匯入好幾本很長的教材，固定的內容就多出好幾萬字）
      const o = d.outline?.(Math.max(OUTLINE_MIN_CHARS, Math.min(OUTLINE_CHARS, outlineLeft))) ?? "（讀不到目錄）";
      outlineLeft = Math.max(0, outlineLeft - o.length);
      outlines.push({ path: d.path, label: d.label, outline: o });
    }
  }
  const body = [intro.trim() ? `【課程簡介】\n${intro.trim()}` : "", ...included.map((r) => `【共用學習資源：${r.path}】\n${r.text}`)].filter(Boolean).join("\n\n");
  return { prompt: { included, outlines, images }, body };
}

export interface QuickMaterial {
  settings: ChapterSettings;
  intro: string;
  resources: Attachment[];
  /** 這個筆記（清單上的；已經刪除時 undefined） */
  note: QuickNoteMeta | undefined;
  /** 本章所有筆記（照建立的順序） */
  notes: QuickNoteMeta[];
  prompt: PromptQuick;
  /** 給紅筆批改員、涵蓋度檢查員、口試官、評分員、審查員的教材 */
  body: string;
}

/** 白板頁用的教材格式（和教學筆記一樣）：講義的位置放「課程簡介＋整份放進來的資源」，學習目標是這個筆記的 */
export function quickSessionMaterial(q: QuickMaterial, note: QuickNoteMeta): SessionMaterial {
  return { lecture: { title: note.name, objectives: note.objectives ?? [], body: q.body }, guidance: "" };
}

/** 讀這個筆記這一輪要用的教材（每一輪重讀：改了簡介、資源、學習目標，下一輪就用新的） */
export async function loadQuickMaterial(store: FileStore, chapterId: string, noteId: string): Promise<QuickMaterial> {
  const [settings, intro, resources, notes] = await Promise.all([readChapterSettings(store, chapterId), readIntro(store, chapterId), listResources(store, chapterId), listNotes(store, chapterId)]);
  const plan = planResources(intro, await resourceDocs(store, chapterId, resources));
  const folders = noteFolderNames(notes);
  const others = await Promise.all(
    notes
      .filter((n) => n.id !== noteId)
      .map(async (n) => ({ path: `${NOTES_ROOT}/${folders.get(n.id)}`, name: n.name, objectives: n.objectives ?? [], updatedAt: await noteUpdatedAt(store, chapterId, n.id) })),
  );
  return { settings, intro, resources, note: notes.find((n) => n.id === noteId), notes, prompt: { intro, ...plan.prompt, notes: others }, body: plan.body };
}
