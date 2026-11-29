// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 朗讀的播放（SPEC §12.6，2026-11-25）：Web Audio 的一條時間軸。
 *
 * - PCM 收到一塊排一塊（邊收邊播：服務會串流時，第一個聲音到了就開始唸）；累積到約 0.25 秒才排一塊，網路不穩時比較不會斷斷續續。
 * - 有格式的檔案（MP3、WAV…）整段解碼後排進去。
 * - 段落一段接一段排在同一條時間軸上，中間沒有空隙；聲音來得比播得慢時，從「現在稍後一點」接著播。
 * - segmentStart：這一段第一塊排在哪裡（「上一段開始播了才產生下一段」用）。
 */
import { concatBytes, type PcmFormat, type SpeechAudio } from "./tts";

/** 累積到幾秒才排一塊 */
const MIN_BLOCK = 0.25;
/** 從現在開始排時，留一點準備時間（秒） */
const LEAD = 0.05;
/** 等時間軸時，最久多久看一次（毫秒；停止是馬上的，不用等這個） */
const POLL_MS = 100;

export class SpeechPlayer {
  /** 排進去的聲音播到哪裡結束 */
  private end = 0;
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;
  private format: PcmFormat | null = null;
  private closed = false;
  private started = false;
  /** 這一段第一塊的開始時間（beginSegment 之後還沒排進任何聲音時是 null） */
  segmentStart: number | null = null;
  /** 第一塊聲音排進去時（開始有聲音了） */
  onStart?: () => void;

  constructor(private readonly ctx: AudioContext) {}

  /** 新的一段 */
  beginSegment(): void {
    this.flush();
    this.segmentStart = null;
  }

  /** 收到的 PCM（16 位元、完整的取樣） */
  pushPcm(bytes: Uint8Array, format: PcmFormat): void {
    if (this.format && (this.format.rate !== format.rate || this.format.channels !== format.channels)) this.flush();
    this.format = format;
    this.pending.push(bytes);
    this.pendingBytes += bytes.length;
    if (this.pendingBytes >= MIN_BLOCK * format.rate * 2 * format.channels) this.flush();
  }

  /** 還沒排進去的 PCM 全部排進去（一段收完時） */
  flush(): void {
    const f = this.format;
    if (!f || !this.pendingBytes) return;
    const data = concatBytes(this.pending);
    this.pending = [];
    this.pendingBytes = 0;
    if (this.closed) return;
    const frames = data.length / (2 * f.channels);
    const buf = this.ctx.createBuffer(f.channels, frames, f.rate);
    const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let c = 0; c < f.channels; c++) {
      const ch = buf.getChannelData(c);
      for (let i = 0; i < frames; i++) ch[i] = v.getInt16((i * f.channels + c) * 2, true) / 32768;
    }
    this.schedule(buf);
  }

  /** 有格式的檔案：解碼後排進去 */
  async pushEncoded(bytes: Uint8Array): Promise<void> {
    this.flush();
    const buf = await this.ctx.decodeAudioData(bytes.slice().buffer);
    if (!this.closed) this.schedule(buf);
  }

  /** 整段的聲音（唸過、記在記憶體裡的） */
  async push(a: SpeechAudio): Promise<void> {
    if (a.kind === "encoded") return this.pushEncoded(a.data);
    this.pushPcm(a.data, a);
    this.flush();
  }

  private schedule(buf: AudioBuffer): void {
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.ctx.destination);
    const at = Math.max(this.end, this.ctx.currentTime + LEAD);
    src.start(at);
    this.end = at + buf.duration;
    this.segmentStart ??= at;
    if (!this.started) {
      this.started = true;
      this.onStart?.();
    }
  }

  /** 等到時間軸到了 t（播到那裡）；停止、關掉時馬上結束 */
  async reach(t: number, signal?: AbortSignal): Promise<void> {
    while (!this.closed && !signal?.aborted && this.ctx.currentTime < t) {
      const ms = Math.min(POLL_MS, Math.max(10, (t - this.ctx.currentTime) * 1000));
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, ms);
        signal?.addEventListener("abort", done, { once: true });
        function done() {
          clearTimeout(timer);
          signal?.removeEventListener("abort", done);
          resolve();
        }
      });
    }
  }

  /** 排進去的全部播完 */
  async drain(signal?: AbortSignal): Promise<void> {
    this.flush();
    await this.reach(this.end, signal);
  }

  /** 停止（已經排進去的也不播了） */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    void this.ctx.close().catch(() => undefined);
  }
}
