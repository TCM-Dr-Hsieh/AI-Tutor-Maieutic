// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 旁白一句的整理（SPEC §11.6）：切掉頭尾的靜音（留 0.05 秒），句中超過 0.35 秒的停頓縮成 0.35 秒（照逐字時間；
 * 沒有逐字時間時照音量），並把每個字的時間換算到整理後的聲音上（關鍵詞要在哪一刻說出、補空白要補在哪個停頓）。
 */
import { type Pcm, voicedSpans } from "./audio";
import type { CharTime } from "./words";

export const EDGE_PAD = 0.05;
export const PAUSE_CAP = 0.35;
/** 剪接處淡入淡出（避免爆音） */
const FADE = 0.005;

export interface CleanLine {
  pcm: Pcm;
  /** 整理後的長度（秒） */
  length: number;
  /** 原稿裡的位置 → 那個字在整理後的聲音裡開始的時間（沒有逐字時間時是空的） */
  charStart: Map<number, number>;
  /** 句中的停頓（整理後的開始時間與長度），補空白時補在最長的那個 */
  gaps: Array<{ at: number; length: number }>;
  /** 有沒有逐字時間（沒有時關鍵詞的位置照字數比例估） */
  timed: boolean;
}

/**
 * 逐字時間對得上這個聲音嗎：每個字都要和聲音重疊（開始在結尾之前、結束在開頭之後）、結束不早於開始，
 * 而且照原稿的順序（後一個字不比前一個字早開始；前後字的時間重疊沒關係）。
 * 對不上時不用，改照音量（第九次複查 P3：時間整段在聲音後面，整理後切成 0 秒、少唸一句；
 * 第十次複查 P3：順序倒退，整理時只留下一部分、切掉有聲音的內容）
 */
export function charsFit(chars: CharTime[], seconds: number): boolean {
  return chars.every((c, i) => c.start < seconds && c.end > 0 && c.end >= c.start && (i === 0 || c.start >= chars[i - 1].start));
}

/** 整理一句；chars 是原稿每個字在原始聲音裡的時間（沒有、對不上這個聲音、照它切不出聲音時照音量） */
export function cleanLine(raw: Pcm, chars: CharTime[]): CleanLine {
  const total = raw.data.length / raw.rate;
  if (chars.length && charsFit(chars, total)) {
    // 超出聲音的部分截掉
    const timed = cleanWith(
      raw,
      chars.map((c) => ({ ...c, start: Math.max(0, c.start), end: Math.min(total, c.end) })),
    );
    if (timed.length > 0) return timed;
  }
  return cleanWith(raw, []);
}

function cleanWith(raw: Pcm, chars: CharTime[]): CleanLine {
  const total = raw.data.length / raw.rate;
  const timed = chars.length > 0;
  let spans: Array<[number, number]> = timed ? chars.map((c) => [c.start, c.end] as [number, number]) : voicedSpans(raw);
  // 相連的字併成一段
  spans = spans.reduce<Array<[number, number]>>((acc, [s, e]) => {
    const last = acc[acc.length - 1];
    if (last && s - last[1] < 0.02) last[1] = Math.max(last[1], e);
    else acc.push([s, e]);
    return acc;
  }, []);
  if (!spans.length) return { pcm: raw, length: total, charStart: new Map(), gaps: [], timed };
  // 留下的範圍（原始聲音的秒數）
  const keep: Array<[number, number]> = [];
  let from = Math.max(0, spans[0][0] - EDGE_PAD);
  for (let i = 1; i < spans.length; i++) {
    const gap = spans[i][0] - spans[i - 1][1];
    if (gap > PAUSE_CAP) {
      keep.push([from, spans[i - 1][1] + PAUSE_CAP / 2]);
      from = spans[i][0] - PAUSE_CAP / 2;
    }
  }
  keep.push([from, Math.min(total, spans[spans.length - 1][1] + EDGE_PAD)]);
  // 原始秒數 → 整理後的秒數
  const offsets: number[] = [];
  let acc = 0;
  for (const [a, b] of keep) {
    offsets.push(acc);
    acc += b - a;
  }
  const toClean = (t: number): number => {
    for (let k = 0; k < keep.length; k++) {
      const [a, b] = keep[k];
      if (t < a) return offsets[k];
      if (t <= b) return offsets[k] + (t - a);
    }
    return acc;
  };
  // 接起來（剪接處淡入淡出）
  const fade = Math.round(FADE * raw.rate);
  const parts = keep.map(([a, b]) => raw.data.slice(Math.round(a * raw.rate), Math.round(b * raw.rate)));
  const data = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  parts.forEach((p, k) => {
    if (k > 0) for (let j = 0; j < Math.min(fade, p.length); j++) p[j] *= j / fade;
    if (k < parts.length - 1) for (let j = 0; j < Math.min(fade, p.length); j++) p[p.length - 1 - j] *= j / fade;
    data.set(p, at);
    at += p.length;
  });
  const charStart = new Map<number, number>();
  for (const c of chars) charStart.set(c.index, toClean(c.start));
  const gaps: Array<{ at: number; length: number }> = [];
  for (let i = 1; i < spans.length; i++) {
    const s = toClean(spans[i - 1][1]);
    const e = toClean(spans[i][0]);
    if (e - s >= 0.08) gaps.push({ at: s, length: e - s });
  }
  return { pcm: { rate: raw.rate, data }, length: data.length / raw.rate, charStart, gaps, timed };
}

/**
 * 關鍵詞在整理後的聲音裡開始的時間：有逐字時間照那個字；沒有時照字數比例估（index 之前的字數 ÷ 全部字數 × 長度）
 */
export function anchorOffset(line: CleanLine, display: string, index: number): number {
  if (line.timed) {
    for (let i = index; i < display.length; i++) {
      const t = line.charStart.get(i);
      if (t !== undefined) return t;
    }
    return line.length;
  }
  const spoken = (s: string) => [...s].filter((c) => /[\p{L}\p{N}]/u.test(c)).length;
  const all = spoken(display);
  return all ? (spoken(display.slice(0, index)) / all) * line.length : 0;
}
