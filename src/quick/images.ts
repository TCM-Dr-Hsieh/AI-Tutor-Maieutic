// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 快速學習的筆記插入共用學習資源的圖（SPEC §8.4.4）：學生用「📘 插入共用資源的圖」，AI 用 insert_lecture_image
 * （path 用 /chapter/resources/<檔名>）。放上白板的是複製的一份，之後刪掉共用資源也不會壞。
 */
import { attachmentFileNames, findAttachment } from "../attach/agent";
import { bytesToDataUrl, readAttachmentBytes } from "../attach/store";
import type { Attachment } from "../attach/types";
import type { LectureImageSource } from "../components/ImageFlows";
import type { FileStore } from "../storage/fs";
import { RESOURCES_ROOT } from "./material";
import { chapterDir, listResources } from "./store";

const caption = (name: string) => name.replace(/\.[^.]+$/, "").slice(0, 30);

/** 「📘 插入共用資源的圖」：本章的共用資源裡的圖片 */
export function quickLectureImages(store: FileStore, chapterId: string): LectureImageSource {
  let cache: Promise<Attachment[]> | null = null;
  const images = () => (cache ??= listResources(store, chapterId).then((all) => all.filter((a) => a.kind === "image")));
  return {
    label: "📘 插入共用資源的圖",
    tip: "從這一章的共用學習資源挑一張圖插入",
    list: async () => [{ nodePath: "resources", title: "共用學習資源", current: true, images: (await images()).map((a) => ({ path: a.path, caption: caption(a.name) })) }],
    load: async (path) => {
      const a = (await images()).find((x) => x.path === path);
      if (!a) throw new Error("找不到這張圖（可能已經從共用資源刪掉了）");
      return bytesToDataUrl(await readAttachmentBytes(store, chapterDir(chapterId), a.path), a.mime);
    },
  };
}

/** AI 的 insert_lecture_image：依共用資源的檔名（或 /chapter/resources/<檔名>）找圖 */
export async function quickResourceImage(store: FileStore, chapterId: string, ref: string): Promise<{ path: string; caption: string; dataUrl: string } | null> {
  const all = await listResources(store, chapterId);
  const name = ref.trim().replace(new RegExp(`^${RESOURCES_ROOT}/`), "");
  const a = findAttachment(all, name);
  if (!a || a.kind !== "image") return null;
  const file = attachmentFileNames(all).get(a.id) ?? a.name;
  return { path: `${RESOURCES_ROOT}/${file}`, caption: caption(a.name), dataUrl: bytesToDataUrl(await readAttachmentBytes(store, chapterDir(chapterId), a.path), a.mime) };
}
