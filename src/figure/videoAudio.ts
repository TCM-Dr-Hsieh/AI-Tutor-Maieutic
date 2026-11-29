// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 影片某一段的聲音 → 16 kHz 單聲道 WAV（AI 看影片時，沒有字幕就送語音辨識，SPEC §9.2）。
 * 瀏覽器要先把整支影片的聲音解碼，所以只處理不太大的檔案（MAX_AUDIO_SOURCE_BYTES）。
 */
import { encodeWav } from "../lib/speech";

/** 超過這個大小的影片不轉聲音（解碼要把整支影片讀進記憶體） */
export const MAX_AUDIO_SOURCE_BYTES = 150 * 1024 * 1024;
/** 一次最多轉幾秒 */
export const MAX_ASR_SECONDS = 300;

/** 聲音幾乎是靜音（最大振幅低於這個值）就不送辨識 */
const SILENCE = 0.003;

/** 這一段的 WAV；沒有聲軌、整段靜音時回傳 null */
export async function segmentWav(blob: Blob, start: number, end: number): Promise<Uint8Array | null> {
  const ctx = new AudioContext();
  let audio: AudioBuffer;
  try {
    audio = await ctx.decodeAudioData(await blob.arrayBuffer());
  } catch {
    return null; // 沒有聲軌或格式不支援
  } finally {
    void ctx.close();
  }
  const from = Math.max(0, Math.floor(start * audio.sampleRate));
  const to = Math.min(audio.length, Math.ceil(end * audio.sampleRate));
  if (to - from < audio.sampleRate / 4) return null;
  const rate = 16000;
  const seg = new AudioBuffer({ numberOfChannels: audio.numberOfChannels, length: to - from, sampleRate: audio.sampleRate });
  for (let c = 0; c < audio.numberOfChannels; c++) seg.copyToChannel(audio.getChannelData(c).subarray(from, to), c);
  // 單聲道的 OfflineAudioContext 會自動把多聲道混成一聲道，同時轉成 16 kHz
  const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(((to - from) / audio.sampleRate) * rate)), rate);
  const src = offline.createBufferSource();
  src.buffer = seg;
  src.connect(offline.destination);
  src.start();
  const out = (await offline.startRendering()).getChannelData(0);
  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  return peak < SILENCE ? null : encodeWav(out, rate);
}
