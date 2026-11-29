// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板影片的存取（SPEC §9.2）：家教（SessionView）與學習總導師（MentorView）共用。
 *
 * - 白板上的本機影片路徑相對於這一刷（或總導師對話）的資料夾：media/<id>.mp4、attachments/<id>.mp4。
 * - 電腦裡的影片檔、學習包的影片檔複製進 media/（學習包的同一支只複製一次）；對話附件的影片直接引用。
 * - 寫入排進 media/ 自己的佇列（大檔不會擋住白板存檔；刪除專案、刪除這一刷時一樣會等它、擋掉晚到的寫入）。
 */
import type { PackVideoChoice, WhiteboardVideo } from "../components/VideoDialog";
import { allAttachments } from "../attach/store";
import type { Attachment } from "../attach/types";
import { chunkKey } from "../agent/semantic";
import { loadVideoItems } from "../app/video";
import { isVideoFile, isVideoPath, MAX_VIDEO_BYTES, MEDIA_DIR, videoMime } from "../figure/video";
import { resolveInside } from "../pack/markdown";
import { iterLectures, type PackJson } from "../pack/types";
import { packPath } from "../projects/projects";
import { copyFile, fileSize, joinPath, mediaUrl, writeBlob, type FileStore } from "../storage/fs";
import { enqueueSave } from "../storage/saveQueue";
import { uid } from "./attempts";

/** 白板上的本機影片路徑：只能是這個資料夾裡的相對路徑 */
export function safeMediaPath(path: string): string | null {
  const p = path.trim().replace(/^\.\//, "");
  if (!p || p.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(p) || p.split("/").some((s) => s === ".." || s === "")) return null;
  return isVideoPath(p) ? p : null;
}

const extOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? "mp4";

/** 存進 media/ 的檔名：<id>-<原本的檔名>（匯出後還認得出是哪一支；白板語法裡不能有空白與括號） */
export function mediaFileName(id: string, original: string): string {
  const base = original
    .replace(/\.[^.]+$/, "")
    .replace(/[\s#?%()[\]<>"'`\\/:*|!]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const short = [...base].slice(0, 40).join("");
  return `${id}${short ? `-${short}` : ""}.${extOf(original)}`;
}

/**
 * 別處的影片（學習包、別刷的附件）複製進 media/ 的檔名：同一個來源、同樣大小 → 同一個檔名（只複製一次）。
 * 大小也算進去：學習包更新後同一個路徑換成新版影片時另存一份（白板上原本那行仍是插入當時的版本；Q61）。
 */
export function copiedMediaPath(storePath: string, size: number): string {
  return joinPath(MEDIA_DIR, mediaFileName(`c${chunkKey(`${storePath}\n${size}`)}`, storePath.split("/").pop() ?? "video.mp4"));
}

/** 學習包裡的影片（目前這一講在最前面）；旁白投影片不是影片檔，不列 */
export async function packVideoChoices(store: FileStore, projectId: string, pack: PackJson, currentNode: string): Promise<PackVideoChoice[]> {
  const lectures = iterLectures(pack);
  const ordered = [...lectures.filter((l) => l.nodePath === currentNode), ...lectures.filter((l) => l.nodePath !== currentNode)];
  const out: PackVideoChoice[] = [];
  for (const lec of ordered) {
    let items: Awaited<ReturnType<typeof loadVideoItems>>;
    try {
      items = await loadVideoItems(store, projectId, lec.dir);
    } catch {
      continue;
    }
    items.forEach((it, i) => {
      const where = `${lec.title}｜第 ${i + 1} 支`;
      if (it.kind === "file") {
        const path = resolveInside(`${lec.dir}/video`, it.path);
        if (path && isVideoFile(path)) out.push({ label: `${where}：${path.split("/").pop()}`, path });
      } else if (it.kind === "online") out.push({ label: `${where}：${it.title ?? it.url}`, url: it.url, start: it.start, end: it.end });
    });
  }
  return out;
}

export interface BoardVideoOptions {
  store: FileStore;
  /** 這一刷（或總導師對話）的資料夾 */
  dir: string;
  /** 這一刷的對話（附件裡的影片） */
  chat(): ReadonlyArray<{ attachments?: Attachment[] }>;
  /** 學習包（家教才有） */
  pack?: { projectId: string; json: PackJson; node: string };
}

export interface BoardVideoAccess extends WhiteboardVideo {
  /** 白板上的本機影片路徑 → App 的檔案路徑（不合法時 null） */
  boardVideoPath(rel: string): string | null;
  /**
   * App 裡的一支影片 → 白板上的路徑（相對於這個資料夾）：已經在這個資料夾裡的直接引用（對話附件），
   * 別處的（學習包、別刷的附件）複製進 media/，同一個來源只複製一次。
   */
  localVideo(storePath: string): Promise<string>;
}

export function boardVideo(o: BoardVideoOptions): BoardVideoAccess {
  const { store, dir } = o;
  const queue = joinPath(dir, MEDIA_DIR);
  const localVideo = (storePath: string): Promise<string> => {
    if (!isVideoFile(storePath)) return Promise.reject(new Error("不是 App 能播放的影片（支援 MP4、WebM、M4V）"));
    const inside = storePath.startsWith(`${dir}/`) ? safeMediaPath(storePath.slice(dir.length + 1)) : null;
    if (inside) return Promise.resolve(inside);
    return enqueueSave(queue, async () => {
      const rel = copiedMediaPath(storePath, await fileSize(store, storePath));
      if (!(await store.exists(joinPath(dir, rel)))) await copyFile(store, storePath, joinPath(dir, rel));
      return rel;
    });
  };
  return {
    localVideo,
    boardVideoPath: (rel) => {
      const r = safeMediaPath(rel);
      return r ? joinPath(dir, r) : null;
    },
    async media(path) {
      const rel = safeMediaPath(path);
      if (!rel) return null;
      const full = joinPath(dir, rel);
      if (!(await store.exists(full))) return null;
      return mediaUrl(store, full, videoMime(rel));
    },
    importFile(file) {
      if (!isVideoFile(file.name)) return Promise.reject(new Error(`「${file.name}」不是 App 能播放的影片（支援 MP4、WebM、M4V）。`));
      if (file.size > MAX_VIDEO_BYTES) return Promise.reject(new Error(`「${file.name}」超過 ${MAX_VIDEO_BYTES / 1024 / 1024} MB。`));
      const rel = joinPath(MEDIA_DIR, mediaFileName(uid(), file.name));
      return enqueueSave(queue, async () => {
        await writeBlob(store, joinPath(dir, rel), file);
        return rel;
      });
    },
    ...(o.pack
      ? {
          packVideos: () => packVideoChoices(store, o.pack!.projectId, o.pack!.json, o.pack!.node),
          packMedia: async (path: string) => {
            const full = packPath(o.pack!.projectId, path);
            if (!(await store.exists(full))) return null;
            return mediaUrl(store, full, videoMime(path));
          },
          importPack: (path: string) => localVideo(packPath(o.pack!.projectId, path)),
        }
      : {}),
    attachmentVideos: () =>
      allAttachments(o.chat())
        .filter((a) => a.kind === "video")
        .map((a) => ({ path: a.path, name: a.name })),
  };
}
