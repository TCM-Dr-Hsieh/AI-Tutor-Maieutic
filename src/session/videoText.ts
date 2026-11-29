// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 影片字幕給 AI 搜尋（SPEC §12.8）：`file` 影片的 .vtt、旁白投影片的旁白、線上影片的標題。
 * 每一行開頭是時間（或頁碼），搜尋結果直接看得到位置。
 */
import { formatClock, loadSlidesDeck, loadVideoItems, splitSentences } from "../app/video";
import { resolveInside } from "../pack/markdown";
import type { LectureRef } from "../pack/types";
import { packPath } from "../projects/projects";
import { basename, readText, type FileStore } from "../storage/fs";

const TIME_RE = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/;

/** 「01:02:03.500」「02:03.5」→ 秒 */
export function vttSeconds(s: string): number | null {
  const m = TIME_RE.exec(s.trim());
  if (!m) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + (m[4] ? Number(`0.${m[4]}`) : 0);
}

/** WebVTT → 字幕（開始秒數與文字）；格式不對的段落略過 */
export function parseVtt(text: string): Array<{ start: number; text: string }> {
  const out: Array<{ start: number; text: string }> = [];
  const blocks = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n");
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) continue;
    const start = vttSeconds(lines[at].split("-->")[0]);
    if (start == null) continue;
    const body = lines
      .slice(at + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (body) out.push({ start, text: body });
  }
  return out;
}

/** 一支影片給 AI 讀的文字（第一行是標題，之後每一行開頭是時間或頁碼）；沒有字幕時 text 是空的 */
export interface VideoText {
  /** 第幾支影片（1 起算，照 video.json 的順序，也就是影片頁籤的順序） */
  index: number;
  label: string;
  text: string;
}

/** 這一講每支影片的字幕、旁白或標題（讀不到的那一支 text 是空的） */
export async function lectureVideoTexts(store: FileStore, projectId: string, lec: LectureRef): Promise<VideoText[]> {
  let items: Awaited<ReturnType<typeof loadVideoItems>>;
  try {
    items = await loadVideoItems(store, projectId, lec.dir);
  } catch {
    return [];
  }
  const where = `${lec.title}，lecture:${lec.nodePath}`;
  const out: VideoText[] = [];
  for (const [i, item] of items.entries()) {
    const index = i + 1;
    try {
      if (item.kind === "online") {
        const label = `第 ${index} 支影片：線上影片（${where}）`;
        out.push({ index, label, text: `${label}\n[線上影片] ${item.title ?? ""} ${item.url}`.replace(/ +/g, " ") });
      } else if (item.kind === "file") {
        const label = `第 ${index} 支影片：${basename(item.path)} 的字幕（${where}）`;
        const path = item.subtitles ? resolveInside(`${lec.dir}/video`, item.subtitles) : null;
        const cues = path ? parseVtt(await readText(store, packPath(projectId, path))) : [];
        out.push({ index, label, text: cues.length ? `${label}\n${cues.map((c) => `[${formatClock(c.start)}] ${c.text}`).join("\n")}` : "" });
      } else {
        const deck = await loadSlidesDeck(store, projectId, lec.dir, item);
        const label = `第 ${index} 支影片：投影片 ${basename(deck.slidesPath)} 的旁白（${where}）`;
        const rows: string[] = [];
        let t = 0;
        deck.slides.forEach((s, k) => {
          const at = deck.timing ? ` ${formatClock(t)}` : "";
          for (const sentence of splitSentences(s.narration)) {
            const one = sentence.replace(/\s+/g, " ").trim();
            if (one) rows.push(`[第 ${s.index} 頁${at}] ${one}`);
          }
          t += deck.timing?.[k]?.duration ?? 0;
        });
        out.push({ index, label, text: rows.length ? `${label}\n${rows.join("\n")}` : "" });
      }
    } catch {
      out.push({ index, label: `第 ${index} 支影片（${where}）`, text: "" });
    }
  }
  return out;
}

/** 各講有幾支影片（家教的各講清單用；讀不到的算 0） */
export async function videoCounts(store: FileStore, projectId: string, lectures: LectureRef[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const lec of lectures) {
    try {
      const n = (await loadVideoItems(store, projectId, lec.dir)).length;
      if (n) out.set(lec.nodePath, n);
    } catch {
      /* 略過 */
    }
  }
  return out;
}
