/** 教學影片（SPEC §5.5）：video.json 解析、旁白投影片的時間軸與字幕。 */
import { parseSlides, resolveInside, type Slide } from "../pack/markdown";
import { packPath } from "../projects/projects";
import { readText, type FileStore } from "../storage/fs";

export type VideoItem =
  | { kind: "online"; url: string; title?: string; start?: number; end?: number }
  | { kind: "file"; path: string; subtitles?: string }
  | { kind: "slides"; slides: string; timing: string };

export function parseVideoJson(text: string): VideoItem[] {
  const data = JSON.parse(text) as { items?: unknown[] };
  const out: VideoItem[] = [];
  for (const raw of data.items ?? []) {
    if (!raw || typeof raw !== "object") continue;
    const it = raw as Record<string, unknown>;
    if (it.kind === "online" && typeof it.url === "string") {
      out.push({
        kind: "online",
        url: it.url,
        title: typeof it.title === "string" ? it.title : undefined,
        start: typeof it.start === "number" ? it.start : undefined,
        end: typeof it.end === "number" ? it.end : undefined,
      });
    } else if (it.kind === "file" && typeof it.path === "string") {
      out.push({ kind: "file", path: it.path, subtitles: typeof it.subtitles === "string" ? it.subtitles : undefined });
    } else if (it.kind === "slides") {
      out.push({ kind: "slides", slides: typeof it.slides === "string" ? it.slides : "slides.md", timing: typeof it.timing === "string" ? it.timing : "timing.json" });
    }
  }
  return out;
}

export async function loadVideoItems(store: FileStore, projectId: string, lectureDir: string): Promise<VideoItem[]> {
  const path = packPath(projectId, `${lectureDir}/video/video.json`);
  if (!(await store.exists(path))) return [];
  return parseVideoJson(await readText(store, path));
}

export interface SlideTiming {
  /** 相對於學習包根目錄的音檔路徑；null = 這一頁沒有語音 */
  audio: string | null;
  duration: number;
}

export interface SlidesDeck {
  /** slides.md 相對於學習包根目錄的路徑 */
  slidesPath: string;
  front: Record<string, unknown>;
  slides: Slide[];
  /** 沒有 timing.json，或頁數對不上時為 null（改用系統語音朗讀） */
  timing: SlideTiming[] | null;
}

export async function loadSlidesDeck(store: FileStore, projectId: string, lectureDir: string, item: Extract<VideoItem, { kind: "slides" }>): Promise<SlidesDeck> {
  const vdir = `${lectureDir}/video`;
  const slidesPath = resolveInside(vdir, item.slides);
  if (!slidesPath) throw new Error("slides 路徑不合法");
  const { front, slides } = parseSlides(await readText(store, packPath(projectId, slidesPath)));
  let timing: SlideTiming[] | null = null;
  const timingPath = resolveInside(vdir, item.timing);
  if (timingPath && (await store.exists(packPath(projectId, timingPath)))) {
    try {
      const data = JSON.parse(await readText(store, packPath(projectId, timingPath))) as { slides?: Array<{ audio?: string | null; duration?: number }> };
      const tdir = timingPath.includes("/") ? timingPath.slice(0, timingPath.lastIndexOf("/")) : "";
      const list = (data.slides ?? []).map((s) => ({
        audio: typeof s.audio === "string" ? resolveInside(tdir, s.audio) : null,
        duration: typeof s.duration === "number" && s.duration > 0 ? s.duration : 4,
      }));
      if (list.length === slides.length) timing = list;
    } catch {
      timing = null;
    }
  }
  return { slidesPath, front, slides, timing };
}

// ---------------------------------------------------------------------------
// 字幕：依句子切開旁白，時間依字數比例分配（與 render_video.py 的 narration_cues 相同）
// ---------------------------------------------------------------------------

export interface Cue {
  start: number;
  end: number;
  text: string;
}

export function splitSentences(text: string): string[] {
  return text
    .trim()
    .split(/(?<=[。！？!?；;])\s*|(?<=[.])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function narrationCues(narration: string, duration: number, maxChars = 40): Cue[] {
  const sentences: string[] = [];
  for (let s of splitSentences(narration.replace(/\n/g, " "))) {
    while (s.length > maxChars) {
      const cut = Math.max(s.lastIndexOf("，", maxChars - 1), s.lastIndexOf(",", maxChars - 1), s.lastIndexOf(" ", maxChars - 1));
      const at = cut > Math.floor(maxChars / 3) ? cut + 1 : maxChars;
      sentences.push(s.slice(0, at).trim());
      s = s.slice(at).trim();
    }
    if (s) sentences.push(s);
  }
  const total = sentences.reduce((n, s) => n + s.length, 0) || 1;
  const cues: Cue[] = [];
  let t = 0;
  for (const s of sentences) {
    const d = (duration * s.length) / total;
    cues.push({ start: t, end: t + d, text: s });
    t += d;
  }
  return cues;
}

export function cueAt(cues: Cue[], time: number): Cue | undefined {
  return cues.find((c) => time >= c.start && time < c.end) ?? (time >= (cues[cues.length - 1]?.end ?? 0) ? cues[cues.length - 1] : cues[0]);
}

/** YouTube 網址加上起始秒數；其他網站原樣回傳。 */
export function urlWithStart(url: string, start?: number): string {
  if (!start || start <= 0) return url;
  try {
    const u = new URL(url);
    if (/(^|\.)youtube\.com$/.test(u.hostname) || u.hostname === "youtu.be") {
      u.searchParams.set("t", `${Math.floor(start)}s`);
      return u.toString();
    }
  } catch {
    /* 不是合法網址就原樣回傳 */
  }
  return url;
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
