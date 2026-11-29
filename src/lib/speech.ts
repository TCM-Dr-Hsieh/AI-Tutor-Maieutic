// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 語音輸入（SPEC §12.6）：白板與對話框共用。兩層選項（設定）：
 *
 * 1. 瀏覽器內建（預設）：網頁語音辨識，免費、即時。
 * 2. AI 語音辨識：錄音 → 轉成 16 kHz 單聲道 WAV → 送 ASR 模型（OpenRouter 或自訂服務的 /audio/transcriptions）。一次最長 2 分鐘。
 *    可以附上前後文、再請 LLM 校稿（attach/browser.ts）。
 *
 * 辨識失敗時一定要讓使用者知道（onError），不能默默停止。
 */

export const ASR_MAX_SECONDS = 120;

/** AI 語音辨識的結果：文字，以及要提醒使用者的話（例如「校稿沒有完成，先用原本的辨識結果」） */
export interface VoiceText {
  text: string;
  notice?: string;
}

interface SpeechRec {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
}

export type SpeechErrorKind = "unsupported" | "denied" | "network" | "no-speech" | "failed";

export interface SpeechHandlers {
  /** 辨識出一段文字（瀏覽器內建：每一句；AI 語音辨識：整段錄音） */
  onText(text: string): void;
  /** 結束（使用者按停止、或辨識自己停了） */
  onEnd(): void;
  onError(kind: SpeechErrorKind, message: string): void;
  /** AI 語音辨識：錄音結束、正在辨識 */
  onTranscribing?(): void;
  /** AI 語音辨識：要提醒使用者的話（不是錯誤，文字照樣放進來） */
  onNotice?(text: string): void;
}

export interface SpeechSession {
  stop(): void;
  /** 放棄（不辨識、不回呼） */
  cancel(): void;
}

export function browserSpeechSupported(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
  return !!(w.SpeechRecognition ?? w.webkitSpeechRecognition);
}

const ERROR_TEXT: Record<SpeechErrorKind, string> = {
  unsupported: "這個環境不支援瀏覽器內建的語音辨識。可以到「設定」改用 AI 語音辨識，或用系統的聽寫（Windows：Win + H）。",
  denied: "麥克風權限被拒絕。請允許 App 使用麥克風，或用系統的聽寫（Windows：Win + H）。",
  network: "語音辨識連不上服務（瀏覽器內建的辨識需要網路）。請檢查網路，或到「設定」改用 AI 語音辨識。",
  "no-speech": "沒有聽到聲音，請靠近麥克風再試一次。",
  failed: "語音辨識失敗",
};

/** 瀏覽器內建的語音辨識（中文） */
export function startBrowserSpeech(h: SpeechHandlers): SpeechSession | null {
  const w = window as unknown as { SpeechRecognition?: new () => SpeechRec; webkitSpeechRecognition?: new () => SpeechRec };
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  if (!Ctor) {
    h.onError("unsupported", ERROR_TEXT.unsupported);
    return null;
  }
  const rec = new Ctor();
  rec.lang = "zh-TW";
  rec.continuous = true;
  rec.interimResults = false;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    h.onEnd();
  };
  rec.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal && r[0].transcript.trim()) h.onText(r[0].transcript.trim());
    }
  };
  rec.onend = finish;
  rec.onerror = (e) => {
    const kind: SpeechErrorKind = e.error === "not-allowed" || e.error === "service-not-allowed" ? "denied" : e.error === "network" ? "network" : e.error === "no-speech" ? "no-speech" : e.error === "aborted" ? "failed" : "failed";
    if (e.error !== "aborted") h.onError(kind, kind === "failed" ? `${ERROR_TEXT.failed}（${e.error}）` : ERROR_TEXT[kind]);
    finish();
  };
  try {
    rec.start();
  } catch (e) {
    h.onError("failed", `${ERROR_TEXT.failed}：${(e as Error).message}`);
    return null;
  }
  const detach = () => {
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
  };
  return {
    stop: () => {
      try {
        rec.stop();
      } catch {
        /* 已停止 */
      }
    },
    cancel: () => {
      detach();
      done = true;
      try {
        rec.stop();
      } catch {
        /* 已停止 */
      }
    },
  };
}

// ---------------------------------------------------------------------------
// AI 語音辨識：錄音 → WAV → ASR
// ---------------------------------------------------------------------------

/** 單聲道 PCM（-1～1）→ 16-bit WAV */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // 單聲道
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

/** 錄好的音檔（webm／ogg…）→ 16 kHz 單聲道 WAV */
export async function toWav16k(blob: Blob): Promise<Uint8Array> {
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    const rate = 16000;
    const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start();
    const out = await offline.startRendering();
    return encodeWav(out.getChannelData(0), rate);
  } finally {
    void ctx.close();
  }
}

/**
 * 開始錄音；stop 後把 WAV 交給 transcribe，辨識出的文字回呼 onText。
 * cancel()（例如離開頁面）在任何階段都有效：錄音中、轉檔中、辨識中都會停下，不送出、不回呼。
 * convert 只給測試替換（預設用 Web Audio 轉成 16 kHz WAV）。
 * stillWanted：麥克風權限回來時確認這一次還要不要；不要了就關掉麥克風、不開始錄音，回傳 null（不回呼）
 */
export async function startAsrSpeech(
  h: SpeechHandlers,
  transcribe: (wav: Uint8Array, signal: AbortSignal) => Promise<string | VoiceText>,
  convert: (blob: Blob) => Promise<Uint8Array> = toWav16k,
  stillWanted?: () => boolean,
): Promise<SpeechSession | null> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    const name = (e as DOMException).name;
    if (stillWanted && !stillWanted()) return null;
    h.onError(name === "NotAllowedError" || name === "SecurityError" ? "denied" : "failed", name === "NotAllowedError" ? ERROR_TEXT.denied : `${ERROR_TEXT.failed}：找不到麥克風（${(e as Error).message}）`);
    return null;
  }
  if (stillWanted && !stillWanted()) {
    stream.getTracks().forEach((t) => t.stop());
    return null;
  }
  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream);
  let cancelled = false;
  /** 取消時中止辨識請求 */
  const abort = new AbortController();
  const release = () => stream.getTracks().forEach((t) => t.stop());
  const timer = setTimeout(() => recorder.state === "recording" && recorder.stop(), ASR_MAX_SECONDS * 1000);
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = async () => {
    clearTimeout(timer);
    release();
    if (cancelled) return;
    try {
      const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
      if (!blob.size) {
        h.onError("no-speech", ERROR_TEXT["no-speech"]);
        return;
      }
      h.onTranscribing?.();
      const wav = await convert(blob);
      if (cancelled) return; // 轉檔時已經取消（例如離開頁面）：不送出
      const result = await transcribe(wav, abort.signal);
      if (cancelled) return; // 辨識時已經取消：結果不要寫進來
      const { text, notice } = typeof result === "string" ? { text: result, notice: undefined } : result;
      if (text) {
        h.onText(text);
        if (notice) h.onNotice?.(notice);
      } else h.onError("no-speech", ERROR_TEXT["no-speech"]);
    } catch (e) {
      if (!cancelled && (e as Error).name !== "AbortError") h.onError("failed", `${ERROR_TEXT.failed}：${(e as Error).message}`);
    } finally {
      if (!cancelled) h.onEnd();
    }
  };
  recorder.start();
  return {
    stop: () => recorder.state === "recording" && recorder.stop(),
    cancel: () => {
      cancelled = true;
      abort.abort();
      clearTimeout(timer);
      if (recorder.state === "recording") recorder.stop();
      else release();
    },
  };
}

export { ERROR_TEXT as SPEECH_ERROR_TEXT };
