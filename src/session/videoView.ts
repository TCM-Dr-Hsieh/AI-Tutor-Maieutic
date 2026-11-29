// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * AI 看影片的某一段（SPEC §9.2，view_video）：家教與學習總導師共用的瀏覽器實作。
 *
 * - 預設：在本機用播放器截圖（一段最多 12 張），字幕由工具從虛擬檔案系統附上；沒有字幕時把這一段的聲音送語音辨識。
 * - 直接看影片：設定選了、模型支援影片輸入、檔案不大（NATIVE_VIDEO_MAX_BYTES）時，送整支影片（標明要看哪一段）。
 */
import { captureFrames } from "../figure/videoFrames";
import { MAX_ASR_SECONDS, MAX_AUDIO_SOURCE_BYTES, segmentWav } from "../figure/videoAudio";
import { videoMime } from "../figure/video";
import { bytesToBase64 } from "../attach/store";
import { fileSize, mediaUrl, type FileStore } from "../storage/fs";

/** 直接看影片時，檔案的大小上限 */
export const NATIVE_VIDEO_MAX_BYTES = 20 * 1024 * 1024;
/** 一次最多幾張畫面 */
export const MAX_VIDEO_FRAMES = 12;
/** 沒給結束時間時看多長（秒） */
export const DEFAULT_SEGMENT_SECONDS = 60;

export interface VideoViewRequest {
  /** App 的檔案路徑 */
  store: string;
  start: number;
  end?: number;
  frames: number;
  /** 這一段（實際的範圍）有沒有字幕：有就不用語音辨識；沒給 = 沒有字幕 */
  hasText?: (start: number, end: number) => boolean;
  /** 這一輪的模型支援影片輸入 */
  modelVideo: boolean;
}

export interface VideoViewResult {
  /** 全長（秒；讀不到是 0） */
  duration: number;
  start: number;
  end: number;
  frames: Array<{ time: number; dataUrl: string }>;
  /** 直接看影片：整支影片的 data URL */
  video?: string;
  /** 語音辨識的結果 */
  transcript?: string;
  /** 補充說明（例如為什麼沒有語音辨識） */
  notes: string[];
}

/** 這一段要截圖的時間點：平均分布，每張至少相隔 1 秒 */
export function frameTimes(start: number, end: number, count: number): number[] {
  const len = Math.max(0, end - start);
  const n = Math.max(1, Math.min(MAX_VIDEO_FRAMES, Math.round(count) || 1, Math.max(1, Math.floor(len))));
  return Array.from({ length: n }, (_, i) => Math.round((start + ((i + 0.5) * len) / n) * 10) / 10);
}

/** 實際要看的範圍：沒給結束看 60 秒；不超過影片長度 */
export function segmentOf(start: number, end: number | undefined, duration: number): { start: number; end: number } {
  const s = duration ? Math.min(Math.max(0, start), Math.max(0, duration - 0.1)) : Math.max(0, start);
  let e = end ?? s + DEFAULT_SEGMENT_SECONDS;
  if (duration) e = Math.min(e, duration);
  return { start: s, end: Math.max(e, s + 0.1) };
}

export interface VideoViewerOptions {
  store: FileStore;
  /** 設定選了「直接看影片」 */
  native: boolean;
  /** 語音辨識（設定關閉、免費模式時沒有） */
  transcribe?: (wav: Uint8Array, signal: AbortSignal) => Promise<string>;
  signal?: AbortSignal;
}

export function videoViewer(o: VideoViewerOptions) {
  return async (req: VideoViewRequest): Promise<VideoViewResult> => {
    const notes: string[] = [];
    const m = await mediaUrl(o.store, req.store, videoMime(req.store));
    let seg = { start: req.start, end: req.end ?? req.start + DEFAULT_SEGMENT_SECONDS };
    let duration = 0;
    try {
      // 直接看影片：檔案不大才送（不轉檔就沒辦法只送一段）
      if (o.native && req.modelVideo) {
        if ((await fileSize(o.store, req.store)) <= NATIVE_VIDEO_MAX_BYTES) {
          // 讀影片長度、讀檔、編碼前後都接收停止（按了 ⏹ 不用等載入逾時）
          const meta = await captureFrames(m.url, [], { signal: o.signal }).catch((e: unknown) => {
            if ((e as Error).name === "AbortError") throw e;
            return null;
          });
          duration = meta?.duration ?? 0;
          seg = segmentOf(req.start, req.end, duration);
          o.signal?.throwIfAborted();
          const bytes = await o.store.readBytes(req.store);
          o.signal?.throwIfAborted();
          return { duration, ...seg, frames: [], video: `data:${videoMime(req.store)};base64,${bytesToBase64(bytes)}`, notes };
        }
        notes.push(`影片檔超過 ${NATIVE_VIDEO_MAX_BYTES / 1024 / 1024} MB，改用截圖`);
      } else if (o.native) notes.push("這個模型不能直接看影片，改用截圖");
      const shot = await captureFrames(
        m.url,
        (d) => {
          duration = d;
          seg = segmentOf(req.start, req.end, d);
          return frameTimes(seg.start, seg.end, req.frames);
        },
        { type: "image/jpeg", quality: 0.8, maxSide: 768, signal: o.signal },
      );
      o.signal?.throwIfAborted();
      let transcript: string | undefined;
      // 看的是「這一段」有沒有字幕：影片只有開頭有字幕時，中間那一段照樣轉語音
      if (!req.hasText?.(seg.start, seg.end)) transcript = await transcribeSegment(o, req.store, seg, notes);
      return { duration: shot.duration, ...seg, frames: shot.frames, transcript, notes };
    } finally {
      m.release();
    }
  };
}

/** 沒有字幕：把這一段的聲音送語音辨識；做不到時在 notes 說明原因 */
async function transcribeSegment(o: VideoViewerOptions, path: string, seg: { start: number; end: number }, notes: string[]): Promise<string | undefined> {
  if (!o.transcribe) {
    notes.push("沒有字幕；語音辨識沒有開啟（設定，或免費模式）");
    return undefined;
  }
  if ((await fileSize(o.store, path)) > MAX_AUDIO_SOURCE_BYTES) {
    notes.push(`沒有字幕；影片檔超過 ${MAX_AUDIO_SOURCE_BYTES / 1024 / 1024} MB，沒辦法轉語音`);
    return undefined;
  }
  const blob = await o.store.readBlob(path, videoMime(path));
  const end = Math.min(seg.end, seg.start + MAX_ASR_SECONDS);
  if (end < seg.end) notes.push(`語音辨識只轉了前 ${MAX_ASR_SECONDS / 60} 分鐘`);
  o.signal?.throwIfAborted();
  const wav = await segmentWav(blob, seg.start, end);
  o.signal?.throwIfAborted();
  if (!wav) {
    notes.push("這一段沒有聲音（或沒有聲軌）");
    return undefined;
  }
  try {
    const text = await o.transcribe(wav, o.signal ?? new AbortController().signal);
    if (!text.trim()) notes.push("語音辨識沒有聽出文字");
    return text.trim() || undefined;
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    notes.push(`語音辨識失敗：${(e as Error).message}`);
    return undefined;
  }
}
