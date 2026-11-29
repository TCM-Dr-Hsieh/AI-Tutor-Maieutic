// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 「📘 從講義插入」（SPEC §11）：列出本專案所有 lecture 的圖片（含圖說），本節的放最前面，其餘依學習包順序。
 * 家教 agent 的 insert_lecture_image 也用這裡解析路徑（講義裡寫的 images/x.svg，或學習包內的 ch01/s01/images/x.svg）。
 */
import { findImages, isExternal, resolveInside, splitFrontMatter } from "../pack/markdown";
import { IMAGE_EXTS, iterLectures, type PackJson } from "../pack/types";
import { packPath } from "../projects/projects";
import { readText, type FileStore } from "../storage/fs";
import { mimeOf } from "../app/usePackMarkdown";

export interface LectureImage {
  /** 學習包內的路徑 */
  path: string;
  caption: string;
}

export interface LectureImageGroup {
  nodePath: string;
  title: string;
  current: boolean;
  images: LectureImage[];
}

const isImage = (p: string) => IMAGE_EXTS.some((e) => p.toLowerCase().endsWith(e));

/** 一份 lecture.md 裡引用的圖片（學習包內的路徑，不重複） */
export function lectureImageRefs(dir: string, markdown: string): LectureImage[] {
  const { body } = splitFrontMatter(markdown);
  const out: LectureImage[] = [];
  for (const [caption, target] of findImages(body)) {
    if (isExternal(target)) continue;
    const path = resolveInside(dir, target);
    if (!path || !isImage(path) || out.some((x) => x.path === path)) continue;
    out.push({ path, caption: caption.trim() });
  }
  return out;
}

export async function listLectureImages(store: FileStore, projectId: string, pack: PackJson, currentNode: string): Promise<LectureImageGroup[]> {
  const groups: LectureImageGroup[] = [];
  for (const lec of iterLectures(pack)) {
    let text = "";
    try {
      text = await readText(store, packPath(projectId, `${lec.dir}/lecture.md`));
    } catch {
      continue;
    }
    const images = lectureImageRefs(lec.dir, text);
    if (images.length) groups.push({ nodePath: lec.nodePath, title: lec.title, current: lec.nodePath === currentNode, images });
  }
  return [...groups.filter((g) => g.current), ...groups.filter((g) => !g.current)];
}

/**
 * 家教 agent 指定的講義圖片 → 學習包內的路徑。可以寫講義裡的相對路徑（相對於目前這一講），
 * 或學習包內的完整路徑；不是講義引用的圖片時回傳 null。
 */
export function resolveLectureImage(groups: LectureImageGroup[], currentDir: string, ref: string): LectureImage | null {
  const all = groups.flatMap((g) => g.images);
  const clean = ref.trim().replace(/^\.\//, "");
  const rel = resolveInside(currentDir, clean);
  return all.find((x) => x.path === rel) ?? all.find((x) => x.path === clean) ?? null;
}

/** 學習包內的圖片 → data URL */
export async function packImageDataUrl(store: FileStore, projectId: string, path: string): Promise<string> {
  const bytes = await store.readBytes(packPath(projectId, path));
  const blob = new Blob([bytes as BlobPart], { type: mimeOf(path) });
  return new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}
