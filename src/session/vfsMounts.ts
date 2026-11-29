// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 虛擬檔案系統掛載的資料（SPEC §12.8）。權限就是掛了哪些資料夾：
 *
 * - 家教：/course（這個學習包：講義、經典題目的題目、影片字幕、圖）、/this（這一刷的對話與附件）。
 * - 總導師：/projects/<專案>/course、/projects/<專案>/attempts（各刷）、/this（這個總導師對話）。
 * - 一律不掛：參考答案與詳解（answer.md）、塗鴉牆、學習者畫像。
 */
import type { Mount, MountLoader, VDir, VFile } from "../agent/vfs";
import { attachmentFiles, type RenderPdfPage } from "../attach/agent";
import { allAttachments } from "../attach/store";
import type { Attachment } from "../attach/types";
import { findImages, isExternal, resolveInside, splitFrontMatter } from "../pack/markdown";
import { IMAGE_EXTS, iterLectures, type LectureRef, type PackJson } from "../pack/types";
import { loadProjectIndex } from "../projects/projectIndex";
import { packPath, PROJECTS_DIR } from "../projects/projects";
import { readText, type FileStore } from "../storage/fs";
import { loadLectureDoc, loadProblemDoc } from "./lectureDoc";
import { lectureImageRefs } from "./lectureImages";
import { lectureVideoTexts } from "./videoText";
import { loadVideoItems } from "../app/video";
import type { VFileVideo } from "../agent/vfs";
import { chatTranscript } from "./chatText";
import type { ChatMessage } from "./types";
import { attemptDir, loadAttempt } from "./attempts";
import { attemptText, sessionName, type ProjectData } from "../mentor/data";

/** 學習包的圖 → data URL（呼叫端提供：瀏覽器會把點陣圖縮小） */
export type PackImageLoader = (packRelativePath: string) => Promise<string>;
/** 白板上的圖（SVG）→ PNG data URL */
export type SvgToPng = (svg: string) => Promise<string | null>;

const isImage = (p: string) => IMAGE_EXTS.some((e) => p.toLowerCase().endsWith(e));

/** 專案的資料夾（學習包的語意搜尋索引放在這裡的 index/） */
export const projectDir = (projectId: string) => `${PROJECTS_DIR}/${projectId}`;

/**
 * 學習包（root 例如 /course）：講義、經典題目的題目（不含答案）、影片字幕與旁白、講義與題目引用的圖。
 * 圖的路徑和學習包裡一樣，所以講義、題目裡的相對路徑可以直接用。
 */
export function courseMount(store: FileStore, projectId: string, pack: PackJson, root: string, loadImage?: PackImageLoader): MountLoader {
  return async (): Promise<Mount> => {
    const files: VFile[] = [];
    const dirs: VDir[] = [{ path: root, title: `學習包：${pack.title}` }];
    const index = { dir: projectDir(projectId), pack: true };
    const at = (p: string) => `${root}/${p}`;
    for (const ch of pack.chapters ?? []) dirs.push({ path: at(ch.id), title: ch.title });
    const titles = await loadProjectIndex(store, projectId, pack).catch(() => null);
    const images = new Set<string>();
    const addImage = (rel: string, caption: string) => {
      if (images.has(rel)) return;
      images.add(rel);
      files.push({
        path: at(rel),
        title: caption ? `圖：${caption}` : "圖",
        view: loadImage ? async () => ({ label: `${at(rel)}${caption ? `（${caption}）` : ""}`, dataUrl: await loadImage(rel) }) : undefined,
      });
    };
    for (const lec of iterLectures(pack)) {
      const base = at(lec.nodePath);
      dirs.push({ path: base, title: lec.title });
      files.push({ path: `${base}/lecture.md`, title: `學習目標與講義：${lec.title}`, text: () => loadLectureDoc(store, projectId, lec), index });
      try {
        for (const img of lectureImageRefs(lec.dir, await readText(store, packPath(projectId, `${lec.dir}/lecture.md`)))) addImage(img.path, img.caption);
      } catch {
        /* 讀不到的講義略過 */
      }
      if (lec.problems.length) dirs.push({ path: `${base}/problems`, title: "經典題目（只有題目，沒有答案）" });
      for (const pid of lec.problems) {
        const title = titles?.problemTitles.get(`${lec.nodePath}/${pid}`) ?? pid;
        dirs.push({ path: `${base}/problems/${pid}`, title });
        files.push({ path: `${base}/problems/${pid}/question.md`, title: `題目：${title}`, text: () => loadProblemDoc(store, projectId, lec, pid), index });
        try {
          const q = splitFrontMatter(await readText(store, packPath(projectId, `${lec.dir}/problems/${pid}/question.md`)));
          for (const [caption, target] of findImages(q.body)) {
            if (isExternal(target)) continue;
            const rel = resolveInside(`${lec.dir}/problems/${pid}`, target);
            if (rel && isImage(rel)) addImage(rel, caption.trim());
          }
        } catch {
          /* 讀不到的題目略過 */
        }
      }
      await addVideos(store, projectId, lec, base, files, dirs, index);
    }
    return { files, dirs };
  };
}

async function addVideos(store: FileStore, projectId: string, lec: LectureRef, base: string, files: VFile[], dirs: VDir[], index: VFile["index"]): Promise<void> {
  let texts: Promise<Awaited<ReturnType<typeof lectureVideoTexts>>> | null = null;
  const all = () => (texts ??= lectureVideoTexts(store, projectId, lec));
  const list = await all();
  if (!list.length) return;
  // 影片本身（insert_video、view_video 用）：影片檔、線上影片、旁白投影片
  const items = await loadVideoItems(store, projectId, lec.dir).catch(() => []);
  const videoOf = (n: number): VFileVideo | undefined => {
    const it = items[n - 1];
    if (!it) return undefined;
    if (it.kind === "online") return { kind: "online", url: it.url, start: it.start, end: it.end };
    if (it.kind === "slides") return { kind: "slides" };
    const rel = resolveInside(`${lec.dir}/video`, it.path);
    return rel ? { kind: "file", store: packPath(projectId, rel) } : undefined;
  };
  dirs.push({ path: `${base}/videos`, title: "影片的字幕與旁白（第 n 支，照影片頁籤的順序）" });
  for (const v of list) {
    files.push({
      path: `${base}/videos/${v.index}.txt`,
      title: v.label.replace(/^第 \d+ 支影片：/, ""),
      text: async () => (await all()).find((x) => x.index === v.index)?.text || `${v.label}\n（這支影片沒有字幕或旁白）`,
      index,
      video: videoOf(v.index),
    });
  }
}

/** 這一刷（或總導師對話）：/this/chat.md、/this/attachments/<檔名> */
export function thisMount(opts: {
  store: FileStore;
  dir: string;
  chat: () => ReadonlyArray<ChatMessage>;
  assistant: string;
  attachments: () => Attachment[];
  renderPdfPage?: RenderPdfPage;
}): MountLoader {
  return async () => {
    const index = { dir: opts.dir };
    const empty = "（這個對話還沒有訊息）";
    const files: VFile[] = [{ path: "/this/chat.md", title: "這個對話的全部訊息", text: async () => chatTranscript(opts.chat(), opts.assistant) || empty, emptyNote: empty, index }];
    const all = opts.attachments();
    if (all.length) files.push(...attachmentFiles(opts.store, opts.dir, all, "/this/attachments", { renderPdfPage: opts.renderPdfPage, local: true }).map((f) => ({ ...f, index })));
    return { files, dirs: [{ path: "/this", title: "這個對話" }, ...(all.length ? [{ path: "/this/attachments", title: "這個對話的附件" }] : [])] };
  };
}

const NO_CHAT = "（這一刷沒有 AI 對話）";

/** 刷名在資料夾裡的名稱：同名的加「（2）」 */
function attemptNames(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((n) => {
    const clean = n.replace(/[/\\]/g, "／").trim() || "未命名";
    const k = (seen.get(clean) ?? 0) + 1;
    seen.set(clean, k);
    return k > 1 ? `${clean}（${k}）` : clean;
  });
}

/** 某一刷在虛擬檔案系統裡的資料夾 */
export function attemptVPath(projectId: string, ref: { kind: "notes" | "problem"; node: string; pid?: string }, name: string): string {
  return `/projects/${projectId}/attempts/${ref.node}/${ref.kind === "notes" ? "notes" : `problems/${ref.pid}`}/${name}`;
}

/**
 * 總導師：/projects/<專案>/course（學習包）、/projects/<專案>/attempts/<節點>/notes/<刷名>/、…/problems/<題目>/<刷名>/。
 * 每一刷：attempt.md（題目、白板、紅筆、涵蓋度、所有口試與評分、附件清單）、chat.md、attachments/、figures/。
 */
export function projectsMount(opts: {
  store: FileStore;
  projects: () => Promise<ProjectData[]>;
  loadImage?: (projectId: string) => PackImageLoader;
  svgToPng?: SvgToPng;
  renderPdfPage?: RenderPdfPage;
}): MountLoader {
  return async () => {
    const files: VFile[] = [];
    const dirs: VDir[] = [{ path: "/projects", title: "所有專案" }];
    for (const d of await opts.projects()) {
      const root = `/projects/${d.id}`;
      dirs.push({ path: root, title: `專案：${d.pack.title}` }, { path: `${root}/attempts`, title: "各刷（白板、對話、紅筆、口試、評分、附件）" });
      const course = await courseMount(opts.store, d.id, d.pack, `${root}/course`, opts.loadImage?.(d.id))();
      files.push(...course.files);
      dirs.push(...course.dirs);
      for (const s of d.sessions) {
        const started = s.attempts.filter((a) => a.started);
        if (!started.length) continue;
        const names = attemptNames(s.attempts.map((a) => a.name));
        dirs.push({ path: attemptVPath(d.id, s.ref, "").replace(/\/$/, ""), title: sessionName(s) });
        for (const a of started) {
          const name = names[s.attempts.indexOf(a)];
          const base = attemptVPath(d.id, s.ref, name);
          dirs.push({ path: base, title: `${sessionName(s)}｜${a.name}` });
          const index = { dir: attemptDir(d.id, s.ref, a.id) };
          let loaded: ReturnType<typeof loadAttempt> | null = null;
          const attempt = () => (loaded ??= loadAttempt(opts.store, d.id, s.ref, a.id));
          files.push(
            { path: `${base}/attempt.md`, title: "題目、白板、紅筆、涵蓋度、口試、評分、附件清單", text: () => attemptText(opts.store, d, s.code, a.id, true, false, base), index },
            { path: `${base}/chat.md`, title: "這一刷的 AI 對話", text: async () => chatTranscript((await attempt()).chat, "家教") || NO_CHAT, emptyNote: NO_CHAT, index },
          );
          let full: Awaited<ReturnType<typeof loadAttempt>>;
          try {
            full = await attempt();
          } catch {
            continue;
          }
          const att = allAttachments(full.chat);
          if (att.length) files.push(...attachmentFiles(opts.store, attemptDir(d.id, s.ref, a.id), att, `${base}/attachments`, { renderPdfPage: opts.renderPdfPage }).map((f) => ({ ...f, index })));
          for (const [path, svg] of Object.entries(full.figures)) {
            files.push({
              path: `${base}/${path}`,
              title: "白板上的圖",
              view: async () => {
                const png = opts.svgToPng ? await opts.svgToPng(svg) : null;
                return png ? { label: `${base}/${path}`, dataUrl: png } : "錯誤：目前不能把圖轉成圖片。";
              },
            });
          }
        }
      }
    }
    return { files, dirs };
  };
}
