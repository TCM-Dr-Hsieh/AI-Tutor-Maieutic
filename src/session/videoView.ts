// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * AI 看影片的某一段（SPEC §9.2，view_video）：家教與學習總導師共用的瀏覽器實作。
 *
 * - 預設：在本機用播放器截圖（一段最多 12 張），字幕由工具從虛擬檔案系統附上；沒有字幕時把這一段的聲音送語音辨識。
 * - 直接看影片（2026-12-09 使用者定案）：設定選了、這個模型沒有被記成不能看影片時送影片，一次最多 NATIVE_CLIP_SECONDS 秒：
 *   整支影片在這個長度、NATIVE_VIDEO_MAX_BYTES 以內時送原檔；更長的錄下要看的那一段（figure/videoClip.ts，要等和那一段一樣長的時間）。
 */
import { captureFrames } from "../figure/videoFrames";
import { recordClip, type RecordedClip } from "../figure/videoClip";
import { MAX_ASR_SECONDS, MAX_AUDIO_SOURCE_BYTES, segmentWav } from "../figure/videoAudio";
import { videoMime } from "../figure/video";
import { bytesToBase64 } from "../attach/store";
import { fileSize, mediaUrl, type FileStore } from "../storage/fs";

/** 直接看影片時，檔案的大小上限（原檔、錄下的一段都是） */
export const NATIVE_VIDEO_MAX_BYTES = 20 * 1024 * 1024;
/** 直接看影片一次最多送幾秒（整支送會爆 token；SPEC §9.2） */
export const NATIVE_CLIP_SECONDS = 60;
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
  /** 直接看影片：影片的 data URL */
  video?: string;
  /** 送的是整支影片（whole），還是錄下來的這一段（clip） */
  videoKind?: "whole" | "clip";
  /** 錄下的這一段有沒有錄聲音（false：只錄到畫面） */
  clipAudio?: boolean;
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
  /** 錄影時的進度（步驟紀錄；null 是清掉） */
  progress?: (label: string | null) => void;
  /** 錄下一段（測試換成假的；預設 figure/videoClip.ts 的 recordClip） */
  record?: (url: string, start: number, end: number, signal?: AbortSignal) => Promise<RecordedClip>;
}

/** m:ss */
function clock(s: number): string {
  const t = Math.max(0, Math.floor(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

export function videoViewer(o: VideoViewerOptions) {
  return async (req: VideoViewRequest): Promise<VideoViewResult> => {
    const notes: string[] = [];
    const m = await mediaUrl(o.store, req.store, videoMime(req.store));
    let seg = { start: req.start, end: req.end ?? req.start + DEFAULT_SEGMENT_SECONDS };
    let duration = 0;
    try {
      // 直接看影片：一次最多 NATIVE_CLIP_SECONDS 秒（整支送會爆 token）
      if (o.native && req.modelVideo) {
        // 讀影片長度、讀檔、錄影、編碼前後都接收停止（按了 ⏹ 不用等載入逾時）
        const meta = await captureFrames(m.url, [], { signal: o.signal }).catch((e: unknown) => {
          if (o.signal?.aborted) throw e;
          return null;
        });
        duration = meta?.duration ?? 0;
        const want = segmentOf(req.start, req.end, duration);
        const clip = { start: want.start, end: Math.min(want.end, want.start + NATIVE_CLIP_SECONDS) };
        o.signal?.throwIfAborted();
        // 整支影片本身就短、檔案不大：送原檔（不用等錄影）
        if (duration && duration <= NATIVE_CLIP_SECONDS && (await fileSize(o.store, req.store)) <= NATIVE_VIDEO_MAX_BYTES) {
          const bytes = await o.store.readBytes(req.store);
          o.signal?.throwIfAborted();
          return { duration, ...want, frames: [], video: `data:${videoMime(req.store)};base64,${bytesToBase64(bytes)}`, videoKind: "whole", notes };
        }
        // 錄下這一段（要等和這一段一樣長的時間）
        const record = o.record ?? recordClip;
        o.progress?.(`正在錄下影片 ${clock(clip.start)}–${clock(clip.end)}（約 ${Math.round(clip.end - clip.start)} 秒）`);
        let blob: Blob | null = null;
        let audio = true;
        try {
          ({ blob, audio } = await record(m.url, clip.start, clip.end, o.signal));
        } catch (e) {
          // 按了停止才停下；媒體 API 自己丟出的 AbortError（例如播放被中斷）照錄不下來處理（子 agent 複查 P3）
          if (o.signal?.aborted) throw e;
          notes.push(`錄不下這一段（${(e as Error).message}），改用截圖`);
        } finally {
          o.progress?.(null);
        }
        o.signal?.throwIfAborted();
        if (blob && blob.size > NATIVE_VIDEO_MAX_BYTES) {
          notes.push(`錄下的這一段超過 ${NATIVE_VIDEO_MAX_BYTES / 1024 / 1024} MB，改用截圖`);
          blob = null;
        }
        if (blob) {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          o.signal?.throwIfAborted();
          if (clip.end < want.end) notes.push(`一次最多 ${NATIVE_CLIP_SECONDS} 秒：只送了 ${clock(clip.start)}–${clock(clip.end)}，要看後面請再看一次`);
          // 只錄到畫面：照實說；這一段沒有字幕時改把聲音送語音辨識（第二次外部複查 P3）
          let transcript: string | undefined;
          if (!audio) {
            notes.push("這一段只錄到畫面，沒有錄到聲音");
            if (!req.hasText?.(clip.start, clip.end)) transcript = await transcribeSegment(o, req.store, clip, notes);
          }
          return { duration, ...clip, frames: [], video: `data:video/webm;base64,${bytesToBase64(bytes)}`, videoKind: "clip", clipAudio: audio, transcript, notes };
        }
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
  let wav: Uint8Array | null;
  try {
    if ((await fileSize(o.store, path)) > MAX_AUDIO_SOURCE_BYTES) {
      notes.push(`沒有字幕；影片檔超過 ${MAX_AUDIO_SOURCE_BYTES / 1024 / 1024} MB，沒辦法轉語音`);
      return undefined;
    }
    const end = Math.min(seg.end, seg.start + MAX_ASR_SECONDS);
    if (end < seg.end) notes.push(`語音辨識只轉了前 ${MAX_ASR_SECONDS / 60} 分鐘`);
    o.signal?.throwIfAborted();
    wav = await segmentWav(await o.store.readBlob(path, videoMime(path)), seg.start, end);
  } catch (e) {
    // 取不出聲音（查不到檔案大小、讀不到檔、沒有 Web Audio）：已經拿到的畫面、錄下的影片照樣給 AI，說明原因；
    // 按了停止才停下（第三次外部複查 P3；查檔案大小：第四次外部複查 P3）
    if (o.signal?.aborted) throw e;
    notes.push(`沒有字幕；取不出這一段的聲音，沒辦法轉語音（${(e as Error).message}）`);
    return undefined;
  }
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
