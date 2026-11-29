// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 動畫旁白的聲音處理（SPEC §11.6）：服務回傳的聲音 → 單聲道的浮點數取樣；WAV 讀寫；照音量找出說話的範圍。
 * 存檔一律是 16 位元單聲道 WAV（App 自己讀得回來，匯出後別的播放器也能播）。
 */
import { pcmToWav, type SpeechAudio } from "../lib/tts";

/** 單聲道的取樣（-1～1） */
export interface Pcm {
  rate: number;
  data: Float32Array;
}

export const pcmSeconds = (p: Pcm): number => p.data.length / p.rate;

/** 16 位元 PCM（小端序，可以多聲道）→ 單聲道浮點數（各聲道平均） */
export function pcm16ToFloat(bytes: Uint8Array, channels = 1): Float32Array {
  const ch = Math.max(1, Math.floor(channels));
  const frames = Math.floor(bytes.length / (2 * ch));
  const v = new DataView(bytes.buffer, bytes.byteOffset, frames * 2 * ch);
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < ch; c++) sum += v.getInt16((i * ch + c) * 2, true);
    out[i] = sum / ch / 32768;
  }
  return out;
}

/** 浮點數 → 16 位元 PCM（超出範圍的截掉） */
export function floatToPcm16(data: Float32Array): Uint8Array {
  const out = new Uint8Array(data.length * 2);
  const v = new DataView(out.buffer);
  for (let i = 0; i < data.length; i++) {
    const x = Math.max(-1, Math.min(1, data[i]));
    v.setInt16(i * 2, Math.round(x < 0 ? x * 32768 : x * 32767), true);
  }
  return out;
}

/** 單聲道 → 16 位元 WAV */
export function pcmToWavFile(p: Pcm): Uint8Array {
  return pcmToWav(floatToPcm16(p.data), p.rate, 1);
}

/** 讀 WAV（16 位元 PCM；照 chunk 找 fmt 與 data）。不是這種 WAV 時回傳 null */
export function wavToPcm(bytes: Uint8Array): Pcm | null {
  if (bytes.length < 12) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const tag = (at: number) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let rate = 0;
  let channels = 0;
  let bits = 0;
  let format = 0;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = tag(at);
    const size = v.getUint32(at + 4, true);
    const body = at + 8;
    if (id === "fmt " && body + 16 <= bytes.length) {
      format = v.getUint16(body, true);
      channels = v.getUint16(body + 2, true);
      rate = v.getUint32(body + 4, true);
      bits = v.getUint16(body + 14, true);
    } else if (id === "data") {
      if (format !== 1 || bits !== 16 || !rate || !channels) return null;
      const end = Math.min(bytes.length, body + size);
      return { rate, data: pcm16ToFloat(bytes.subarray(body, end), channels) };
    }
    at = body + size + (size % 2);
  }
  return null;
}

/** 有格式的檔案 → 取樣（瀏覽器解碼；換成 24000 Hz 單聲道，和朗讀服務一樣） */
async function browserDecode(bytes: Uint8Array): Promise<Pcm> {
  const ctx = new OfflineAudioContext(1, 1, 24000);
  const buf = await ctx.decodeAudioData(bytes.slice().buffer);
  const data = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const ch = buf.getChannelData(c);
    for (let i = 0; i < data.length; i++) data[i] += ch[i] / buf.numberOfChannels;
  }
  return { rate: buf.sampleRate, data };
}

/** 服務回傳的聲音 → 取樣。16 位元 WAV 自己讀；其他有格式的檔案交給 decode（預設用瀏覽器解碼，測試可以換掉） */
export async function speechToPcm(a: SpeechAudio, decode: (bytes: Uint8Array, type: string) => Promise<Pcm> = browserDecode): Promise<Pcm> {
  if (a.kind === "pcm") return { rate: a.rate, data: pcm16ToFloat(a.data, a.channels) };
  return wavToPcm(a.data) ?? decode(a.data, a.type);
}

/** 一格 20 毫秒 */
const FRAME = 0.02;
/** 比這個音量（RMS）大的格子算有聲音（約 -40 dBFS；2026-11-25 用地端 Qwen3-TTS 的聲音實測） */
export const VOICE_THRESHOLD = 0.01;

/**
 * 照音量找說話的片段（秒）：20 毫秒一格，比門檻大聲的算有聲音；中間安靜不到 minGap 秒的算同一段。
 * 沒有逐字時間時，用來切頭尾的靜音、縮短長停頓
 */
export function voicedSpans(p: Pcm, minGap = 0.15, threshold = VOICE_THRESHOLD): Array<[number, number]> {
  const win = Math.max(1, Math.round(p.rate * FRAME));
  const spans: Array<[number, number]> = [];
  for (let i = 0; i < p.data.length; i += win) {
    const end = Math.min(p.data.length, i + win);
    let e = 0;
    for (let j = i; j < end; j++) e += p.data[j] * p.data[j];
    if (Math.sqrt(e / (end - i)) <= threshold) continue;
    const s = i / p.rate;
    const t = end / p.rate;
    const last = spans[spans.length - 1];
    if (last && s - last[1] < minGap) last[1] = t;
    else spans.push([s, t]);
  }
  return spans;
}

/** 取一段（秒；超出範圍的截掉） */
export function slicePcm(p: Pcm, from: number, to: number): Pcm {
  const a = Math.max(0, Math.min(p.data.length, Math.round(from * p.rate)));
  const b = Math.max(a, Math.min(p.data.length, Math.round(to * p.rate)));
  return { rate: p.rate, data: p.data.slice(a, b) };
}

/** 幾段接起來（取樣率要一樣；空的不算） */
export function concatPcm(parts: Pcm[], rate: number): Pcm {
  const n = parts.reduce((k, x) => k + x.data.length, 0);
  const data = new Float32Array(n);
  let at = 0;
  for (const x of parts) {
    data.set(x.data, at);
    at += x.data.length;
  }
  return { rate, data };
}

/** 靜音（秒） */
export const silence = (seconds: number, rate: number): Pcm => ({ rate, data: new Float32Array(Math.max(0, Math.round(seconds * rate))) });
