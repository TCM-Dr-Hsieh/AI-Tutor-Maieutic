// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 教學影片（SPEC §5.5）：video.json 解析、旁白投影片的時間軸與字幕。 */
import { parseSlides, resolveInside, type Slide } from "../pack/markdown";
import { canStopAtEnd, onlineStartStyle } from "../pack/onlineVideo";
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
  /** 這一句在旁白原文裡的字元範圍 [開始, 結束)（含換行、縮排的原文位置；系統語音回報唸到的位置時對照用） */
  chars?: [number, number];
  /** 屬於旁白的第幾句（長句切成好幾段字幕時，這幾段是同一句） */
  sentence?: number;
}

/**
 * 英文縮寫後面的句點算不算句尾，看下一個字（和 _subtitles.py 的 _keeps_sentence 相同）：
 * - 稱謂與很少放在句尾的縮寫（Dr. Lee、vs. Microsoft、e.g. Paris、cf. Fig. 2）：一律不算句尾
 * - 接編號的（No. 5、Fig. 2、p. 10）：下一個字是數字才不算（No. Check the sign. 是兩句）
 * - etc.：下一個字是小寫、數字或左括號才不算（masks, etc. Then start. 是兩句）
 * St、Jr、Sr 與單一大寫字母不列入：放在句尾也很常見（Main St.、John Smith Jr.、vitamin C.）。
 */
const ALWAYS_ABBREVIATIONS = new Set(["Mr", "Mrs", "Ms", "Dr", "Prof", "vs", "e.g", "i.e", "cf", "approx"]);
const NUMBER_ABBREVIATIONS = new Set(["No", "Fig", "Vol", "Eq", "p", "pp"]);

function keepsSentence(word: string, next: string): boolean {
  if (ALWAYS_ABBREVIATIONS.has(word)) return true;
  if (NUMBER_ABBREVIATIONS.has(word)) return /^[0-9]/.test(next);
  if (word === "etc") return /^[a-z0-9(]/.test(next);
  return false;
}

/**
 * 依句子切開：中文的。！？；與 !?; 之後、英文句點加空白之後（縮寫除外）。和 _subtitles.py 的 split_sentences 相同。
 * 句尾標點後面緊接的右引號、右括號算在同一句（She said, “Stop.” Then … 是兩句；「先看題目。」不會把 」 切到下一句）。
 * 連續的句尾標點是一個句尾，後面緊接的句點、省略號也算（真的嗎？！」、Really!?、Wait!...、等一下！…… 不會切出只有標點的一段）。
 */
export function splitSentences(text: string): string[] {
  const s = text.trim();
  const out: string[] = [];
  let start = 0;
  for (const m of s.matchAll(/[。！？!?；;]+[.…]*[”’"'」』）)\]]*\s*|\.[”’"'」』）)\]]*\s+/g)) {
    const at = m.index ?? 0;
    if (m[0][0] === ".") {
      const word = (/(\S+)$/.exec(s.slice(start, at))?.[1] ?? "").replace(/^[("'“‘]+/, "");
      if (keepsSentence(word, s.charAt(at + m[0].length))) continue;
    }
    out.push(s.slice(start, at + m[0].length));
    start = at + m[0].length;
  }
  out.push(s.slice(start));
  return out.map((p) => p.trim()).filter(Boolean);
}

export function narrationCues(narration: string, duration: number, maxChars = 40): Cue[] {
  // 換行換成空白（長度不變）：切出來的每一句都是原文的一段，位置可以直接對照原文
  const flat = narration.replace(/\n/g, " ");
  // 長句切成好幾段字幕；每一段記下它屬於第幾句
  const pieces: Array<{ text: string; sentence: number }> = [];
  splitSentences(flat).forEach((whole, sentence) => {
    let s = whole;
    while (s.length > maxChars) {
      const cut = Math.max(s.lastIndexOf("，", maxChars - 1), s.lastIndexOf(",", maxChars - 1), s.lastIndexOf(" ", maxChars - 1));
      const at = cut > Math.floor(maxChars / 3) ? cut + 1 : maxChars;
      pieces.push({ text: s.slice(0, at).trim(), sentence });
      s = s.slice(at).trim();
    }
    if (s) pieces.push({ text: s, sentence });
  });
  const total = pieces.reduce((n, p) => n + p.text.length, 0) || 1;
  const cues: Cue[] = [];
  let t = 0;
  let cursor = 0;
  for (const { text: s, sentence } of pieces) {
    const d = (duration * s.length) / total;
    const found = flat.indexOf(s, cursor);
    const from = found >= 0 ? found : cursor;
    cursor = from + s.length;
    cues.push({ start: t, end: t + d, text: s, chars: [from, cursor], sentence });
    t += d;
  }
  return cues;
}

/** 這一段字幕所在的那一句的結尾（秒）：長句切成好幾段時，是最後一段的結尾 */
export function sentenceEnd(cues: Cue[], cue: Cue): number {
  let end = cue.end;
  for (const c of cues) if (c.sentence === cue.sentence && c.end > end) end = c.end;
  return end;
}

export function cueAt(cues: Cue[], time: number): Cue | undefined {
  return cues.find((c) => time >= c.start && time < c.end) ?? (time >= (cues[cues.length - 1]?.end ?? 0) ? cues[cues.length - 1] : cues[0]);
}

/** 唸到原文第 char 個字時的那一句（句間的空白、換行算前一句） */
export function cueAtChar(cues: Cue[], char: number): Cue | undefined {
  let hit = cues[0];
  for (const c of cues) if ((c.chars?.[0] ?? Infinity) <= char) hit = c;
  return hit;
}

/** 唸到原文第 char 個字時，這一頁的時鐘該在幾秒（落在那一句的時間範圍內，依句中位置比例） */
export function timeAtChar(cues: Cue[], char: number): number {
  const c = cueAtChar(cues, char);
  if (!c?.chars) return 0;
  const [a, b] = c.chars;
  // 句後的空白、換行算這一句的最後一個字：時間一定落在這一句裡（落在結尾上就算下一句了）
  const k = Math.min(Math.max(char - a, 0), Math.max(b - a - 1, 0));
  return b > a ? c.start + (k / (b - a)) * (c.end - c.start) : c.start;
}

/** 線上影片網址帶上起點與結束（能帶的才帶；規則見 pack/onlineVideo.ts） */
export { effectiveRange, followingVideos, unplayableEmbed, urlWithRange } from "../pack/onlineVideo";

/** 這個線上影片打開時會不會自動跳到起點、自動停在結束時間 */
export function onlineRange(url: string): { start: boolean; end: boolean } {
  const style = onlineStartStyle(url);
  return { start: style !== null, end: canStopAtEnd(style) };
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
