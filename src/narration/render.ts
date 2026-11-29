// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 旁白的聲音組起來（SPEC §11.6）：每句整理 → 對時間（fit.ts）→ 每一段照倍速變速（音高不變）→ 排在實際時間上。
 * 播放器一段一段排進 Web Audio 的時間軸；匯出時合成一個音檔，另外寫字幕檔（.vtt）。
 */
import { type Pcm } from "./audio";
import { anchorOffset, cleanLine, type CleanLine } from "./clean";
import { planNarration, type Plan } from "./fit";
import type { NarrationLine } from "./spec";
import { timeStretch } from "./stretch";
import type { CharTime } from "./words";

/** 一段排好的聲音：實際時間 start 開始播 */
export interface RenderedClip {
  line: number;
  start: number;
  pcm: Pcm;
}

export interface BuiltNarration {
  plan: Plan;
  clips: RenderedClip[];
  cleaned: CleanLine[];
}

/** 每句整理、對時間（不變速；給 AI 的回報只要時間） */
export function cleanAndPlan(lines: NarrationLine[], audio: Array<{ pcm: Pcm; chars: CharTime[] }>): { plan: Plan; cleaned: CleanLine[] } {
  const cleaned = audio.map((a) => cleanLine(a.pcm, a.chars));
  const plan = planNarration(
    lines.map((l, i) => ({
      at: l.at,
      anchors: l.anchors.map((a) => ({ time: a.time, offset: anchorOffset(cleaned[i], l.display, a.index) })),
      length: cleaned[i].length,
      gaps: cleaned[i].gaps,
    })),
  );
  return { plan, cleaned };
}

/** 每句的原始聲音與逐字時間 → 對好時間、變好速的聲音 */
export function buildNarration(lines: NarrationLine[], audio: Array<{ pcm: Pcm; chars: CharTime[] }>): BuiltNarration {
  const { plan, cleaned } = cleanAndPlan(lines, audio);
  const fade = (data: Float32Array, n: number) => {
    for (let j = 0; j < Math.min(n, data.length); j++) {
      data[j] *= j / n;
      data[data.length - 1 - j] *= j / n;
    }
    return data;
  };
  const clips = plan.clips.map((c) => {
    const src = cleaned[c.line].pcm;
    const part = src.data.slice(Math.round(c.from * src.rate), Math.round(c.to * src.rate));
    const data = timeStretch(part, c.rate, src.rate);
    return { line: c.line, start: c.start, pcm: { rate: src.rate, data: fade(data, Math.round(0.003 * src.rate)) } };
  });
  return { plan, clips, cleaned };
}

/** 換取樣率（線性內插） */
export function resample(p: Pcm, rate: number): Float32Array {
  if (p.rate === rate) return p.data;
  const n = Math.round((p.data.length * rate) / p.rate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * p.rate) / rate;
    const k = Math.floor(x);
    const f = x - k;
    out[i] = (p.data[k] ?? 0) * (1 - f) + (p.data[k + 1] ?? p.data[k] ?? 0) * f;
  }
  return out;
}

/**
 * 排好的聲音合成一個音軌（匯出用）。取樣率用最高的那個，其他的換過去（第一次複查 P2：原本照第一段的取樣率直接接，
 * 16 kHz 的句子在 24 kHz 的音軌裡變短、音高變高）
 */
export function mixTrack(clips: RenderedClip[]): Pcm {
  const rate = clips.reduce((m, c) => Math.max(m, c.pcm.rate), 0) || 24000;
  const end = clips.reduce((m, c) => Math.max(m, c.start + c.pcm.data.length / c.pcm.rate), 0);
  const data = new Float32Array(Math.ceil(end * rate) + 1);
  for (const c of clips) {
    const at = Math.round(c.start * rate);
    const src = resample(c.pcm, rate);
    for (let i = 0; i < src.length && at + i < data.length; i++) data[at + i] += src[i];
  }
  return { rate, data };
}

const vttTime = (s: number) => {
  const ms = Math.max(0, Math.round(s * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const sec = Math.floor((ms % 60000) / 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
};

/** 字幕的一行：對話時前面加角色名 */
export const captionText = (l: NarrationLine): string => (l.speaker ? `${l.speaker}：${l.display}` : l.display);

/** 字幕檔（WebVTT）：每句一段，時間照播放時的實際時間 */
export function narrationVtt(lines: NarrationLine[], timing: Array<{ start: number; end: number }>): string {
  const cues = lines.map((l, i) => `${i + 1}\n${vttTime(timing[i].start)} --> ${vttTime(Math.max(timing[i].end, timing[i].start + 0.5))}\n${captionText(l).replace(/-->/g, "→")}`);
  return `WEBVTT\n\n${cues.join("\n\n")}\n`;
}
