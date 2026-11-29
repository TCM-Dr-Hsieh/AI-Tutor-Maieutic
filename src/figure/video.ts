// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板裡的影片（SPEC §9.2）：沿用圖片語法。
 *
 * - 本機影片：![說明](media/x.mp4#t=30,45)。#t=開始,結束 是秒數（媒體片段的標準寫法），可以只寫開始。
 *   路徑也可以是這一刷的對話附件（attachments/<id>.mp4）。
 * - 線上影片：![說明](網址 "t=90,120")。起訖記在圖片標題；打開時照 §5.5 的規則帶入（onlineVideo.ts）。
 *   網址本身不帶時間：存檔時拿掉（explicitRange），讀到帶時間的網址時併進起訖（Q63）。
 */
import { effectiveRange, explicitRange, isMediaFileUrl, urlWithRange } from "../pack/onlineVideo";

export interface VideoRef {
  caption: string;
  /** 本機：相對於這一刷資料夾的路徑（不含 #t=）；線上：網址 */
  src: string;
  start?: number;
  end?: number;
  online: boolean;
}

/** 一行影片（整行只有一個圖片語法；線上影片可以有標題）。圖說可以包含最多兩層方括號（取代後也要認得） */
export const VIDEO_LINE_RE = /^\s*!\[((?:[^\[\]]|\[(?:[^\[\]]|\[[^\]]*\])*\])*)\]\((\S+?)(?:\s+"([^"]*)")?\)\s*$/;

/** App 內可以播放的影片檔 */
export const LOCAL_VIDEO_EXTS = [".mp4", ".webm", ".m4v"];

/** 白板影片、影片附件的大小上限（SPEC §9.2） */
export const MAX_VIDEO_BYTES = 500 * 1024 * 1024;

/** 白板影片存放的資料夾（這一刷或總導師對話資料夾裡） */
export const MEDIA_DIR = "media";

/** 影片檔的 MIME（播放、匯出用） */
export function videoMime(path: string): string {
  const p = path.toLowerCase();
  return p.endsWith(".webm") ? "video/webm" : "video/mp4";
}

/** 白板語法裡的影片路徑（可能帶 ?、#：# 後面是時間）。本機檔名、App 裡的檔案路徑用 isVideoFile */
export function isVideoPath(p: string): boolean {
  const path = p.split(/[?#]/)[0].toLowerCase();
  return LOCAL_VIDEO_EXTS.some((e) => path.endsWith(e));
}

/** 本機的影片檔（拖放、手動選檔的檔名，學習包、附件的檔案路徑）：看完整檔名，# ? 是檔名的一部分 */
export function isVideoFile(name: string): boolean {
  const n = name.toLowerCase();
  return LOCAL_VIDEO_EXTS.some((e) => n.endsWith(e));
}

const VIDEO_HOSTS = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com|vimeo\.com|bilibili\.com|b23\.tv)$/i;

/** 線上影片的網址：YouTube、Vimeo、Bilibili，或直接的影音檔 */
export function isOnlineVideoUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return false;
    // 影音檔網址用副檔名判斷（「能不能再帶入起點」是另一件事：已經有 #t= 的網址也是影音檔）
    return VIDEO_HOSTS.test(u.hostname) || isMediaFileUrl(url);
  } catch {
    return false;
  }
}

/** 「t=30,45」「t=30」「t=,45」→ 秒；不合格的部分略過 */
const TIME_RANGE_RE = /^t=(\d+(?:\.\d+)?)?(?:,(\d+(?:\.\d+)?))?$/;

/**
 * 「t=30,45」有沒有寫了時間：整段寫法有效、至少有開始或結束（0 也算；t=0 是指定從頭播）。
 * 和 parseTimeRange 同一個規則：只要一端無效（t=10,invalid），整段都不算（Q103）。
 */
export function hasTimeRange(s: string | undefined): boolean {
  const m = TIME_RANGE_RE.exec((s ?? "").trim());
  return !!m && (m[1] !== undefined || m[2] !== undefined);
}

export function parseTimeRange(s: string | undefined): { start?: number; end?: number } {
  const m = TIME_RANGE_RE.exec((s ?? "").trim());
  if (!m) return {};
  const start = m[1] != null ? Number(m[1]) : undefined;
  const end = m[2] != null ? Number(m[2]) : undefined;
  return { ...(start ? { start } : {}), ...(end && (!start || end > start) ? { end } : {}) };
}

/** 一行文字是不是影片；是的話回傳內容 */
export function parseVideoLine(line: string): VideoRef | null {
  const m = VIDEO_LINE_RE.exec(line);
  return m ? videoRefOf(m[2], m[3], m[1]) : null;
}

/** 圖片語法的目標（與標題）是不是影片：本機影片檔（可以帶 #t=），或線上影片網址（起訖寫在標題） */
export function videoRefOf(target: string, title: string | null | undefined, caption: string): VideoRef | null {
  if (/^https?:\/\//i.test(target)) {
    if (!isOnlineVideoUrl(target)) return null;
    // 網址自己帶的時間（例如直接打字貼上的 Vimeo #t=…&end=…）併進起訖，網址拿掉：顯示的範圍就是打開時的範圍（Q63）
    const t = parseTimeRange(title ?? "");
    const r = explicitRange(target, t.start, t.end);
    return { caption, src: r.url, online: true, ...(r.start ? { start: r.start } : {}), ...(r.end ? { end: r.end } : {}) };
  }
  if (title) return null;
  const at = target.indexOf("#");
  // ./media/a.mp4 和 media/a.mp4 是同一支（Q85：不然匯出時會當成兩支、複製兩份）
  const path = (at < 0 ? target : target.slice(0, at)).replace(/^(?:\.\/)+/, "").replace(/\/(?:\.\/)+/g, "/");
  if (!isVideoPath(path) || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/") || path.split("/").includes("..")) return null;
  return { caption, src: path, online: false, ...parseTimeRange(at < 0 ? "" : target.slice(at + 1)) };
}

const secs = (n: number) => String(Math.round(n * 10) / 10);

/**
 * 寫進 Markdown 連結（圖片語法）的網址：會讓網址提早結束或斷掉的字元編碼回去（括號、空白、< >）。
 * 白板寫入（Q94）與匯出（Q90）共用；讀回來時 markdown-it 會解碼成原本的網址。
 */
export function linkSafeUrl(url: string): string {
  return url.replace(/[()<>\s]/g, (c) => (c === "(" ? "%28" : c === ")" ? "%29" : encodeURIComponent(c)));
}

/** 寫回白板的一行（線上影片的網址先編碼：網址裡有「)」或空白時，這一行仍是一支完整的影片；Q94） */
export function videoLine(ref: VideoRef): string {
  const range = ref.start || ref.end ? `t=${ref.start ? secs(ref.start) : ""}${ref.end ? `,${secs(ref.end)}` : ""}` : "";
  const caption = ref.caption.replace(/[[\]\n]/g, " ").trim();
  return ref.online ? `![${caption}](${linkSafeUrl(ref.src)}${range ? ` "${range}"` : ""})` : `![${caption}](${ref.src}${range ? `#${range}` : ""})`;
}

/** 秒 → 1:05、1:02:03 */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** 「1:30」「1:30.5」「90」「90.5」「1:02:03」→ 秒；空白 → undefined；不合格 → null */
export function parseClock(text: string): number | undefined | null {
  const t = text.trim();
  if (!t) return undefined;
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(t);
  if (!m) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** 片段的時間（顯示與編輯）：整秒寫 1:30，有小數時寫到 0.1 秒 1:30.5；parseClock 讀得回來 */
export function timeText(seconds: number): string {
  const t = Math.max(0, Math.round(seconds * 10) / 10);
  const whole = Math.floor(t);
  const tenth = Math.round((t - whole) * 10);
  return tenth ? `${clock(whole)}.${tenth}` : clock(whole);
}

/** 範圍的文字：0:30–0:45、從 0:30 開始、看到 0:45.5 為止 */
export function rangeText(start?: number, end?: number): string {
  if (start && end) return `${timeText(start)}–${timeText(end)}`;
  if (start) return `從 ${timeText(start)} 開始`;
  if (end) return `看到 ${timeText(end)} 為止`;
  return "";
}

/** 線上影片打開的網址與實際範圍（和影片頁的線上影片同一套規則） */
export function onlineOpen(ref: VideoRef): { url: string; start: number; end: number } {
  // 白板的起訖是唯一的範圍：網址自己的時間先拿掉（白板上讀出來的已經拿掉了，這裡再保險一次）
  const r = explicitRange(ref.src, ref.start, ref.end);
  const { start, end } = effectiveRange(r.url, r.start, r.end);
  return { url: urlWithRange(r.url, r.start, r.end), start, end };
}
