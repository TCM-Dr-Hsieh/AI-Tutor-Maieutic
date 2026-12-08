// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 錄下影片的一段（瀏覽器；SPEC §9.2「直接看影片」，2026-12-09 使用者定案）：整支影片送給模型會爆 token，
 * 只送要看的那一段。不用新套件：瀏覽器內建的 MediaRecorder 邊播邊錄，所以要等和那一段一樣長的時間。
 *
 * - 隱藏的 <video>（桌面版的 asset 協定用 crossOrigin="anonymous"，和截圖一樣）從開始時間播到結束時間。
 * - 畫面畫到長邊 CLIP_MAX_SIDE 的 canvas，每秒 CLIP_FPS 格（自架的 Qwen 這類模型，token 跟解析度、格數一起變多）。
 * - 聲音用 Web Audio 接到錄音（不接喇叭，學生聽不到）；接不上時只錄畫面。
 * - 開始播放之後才錄；播不動（比那一段的長度多 CLIP_LATE_MS 還沒播完）時停下、丟出錯誤，呼叫端改用截圖：
 *   錄下的影片才和原片的時間對得上，也不會比那一段長（外部複查 P2：原本開播晚 8 秒就錄 68 秒，卡住時錄 75 秒還當成錄好）。
 * - 只錄 WebM（VP8／VP9 加 Opus）：不能錄 WebM 的環境丟出錯誤、改用截圖（不把別的格式標成 WebM；外部複查 P3）。
 * - 按了停止立刻停下、丟出 AbortError（包括等錄影封裝好的時候）。
 */

export const CLIP_MAX_SIDE = 640;
export const CLIP_FPS = 2;
/** 播放最多比那一段的長度慢多久（毫秒）：再慢就當成播不動 */
export const CLIP_LATE_MS = 2000;
const WEBM_TYPES = ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm"];

function once(v: HTMLVideoElement, ok: string, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("已停止", "AbortError"));
    const timer = setTimeout(() => done(new Error("影片讀取逾時")), timeoutMs);
    const onOk = () => done();
    const onErr = () => done(new Error("影片讀不出來（格式或編碼不支援）"));
    const onAbort = () => done(new DOMException("已停止", "AbortError"));
    function done(e?: Error) {
      clearTimeout(timer);
      v.removeEventListener(ok, onOk);
      v.removeEventListener("error", onErr);
      signal?.removeEventListener("abort", onAbort);
      if (e) reject(e);
      else resolve();
    }
    v.addEventListener(ok, onOk);
    v.addEventListener("error", onErr);
    signal?.addEventListener("abort", onAbort);
  });
}

/**
 * 播到結束時間（或影片結束）；比 seconds 多 lateMs 還沒播完：播不動，丟出錯誤（不把卡住的畫面當成錄好）。
 * 播到哪裡也看 timeupdate（媒體事件不受背景計時器節流），時間到的時候先看是不是其實已經播完
 * （視窗縮小很久時計時器一分鐘才醒一次，正常播完不能判成卡住；子 agent 第三輪複查 P3）
 */
function playUntil(v: HTMLVideoElement, end: number, seconds: number, lateMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("已停止", "AbortError"));
    const reached = () => v.ended || v.currentTime >= end;
    const limit = setTimeout(() => done(reached() ? undefined : new Error("影片播放卡住，沒有照時間播完")), seconds * 1000 + lateMs);
    const check = () => reached() && done();
    const poll = setInterval(check, 100);
    const onEnded = () => done();
    const onAbort = () => done(new DOMException("已停止", "AbortError"));
    function done(e?: Error) {
      clearTimeout(limit);
      clearInterval(poll);
      v.removeEventListener("ended", onEnded);
      v.removeEventListener("timeupdate", check);
      signal?.removeEventListener("abort", onAbort);
      if (e) reject(e);
      else resolve();
    }
    v.addEventListener("ended", onEnded);
    v.addEventListener("timeupdate", check);
    signal?.addEventListener("abort", onAbort);
  });
}

/** 等 p，但按了停止立刻停下、最多等 10 秒（AudioContext.resume、play 在沒有播放許可時可能一直不回來；子 agent 複查 P3） */
function guard<T>(p: Promise<T>, signal: AbortSignal | undefined, what: string, ms = 10_000): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("已停止", "AbortError"));
    const timer = setTimeout(() => done(() => reject(new Error(`${what}（逾時）`))), ms);
    const onAbort = () => done(() => reject(new DOMException("已停止", "AbortError")));
    function done(f: () => void) {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      f();
    }
    signal?.addEventListener("abort", onAbort);
    p.then(
      (x) => done(() => resolve(x)),
      (e: unknown) => done(() => reject(e)),
    );
  });
}

/** 錄下的一段 */
export interface RecordedClip {
  /** WebM */
  blob: Blob;
  /** 有沒有錄聲音（Web Audio 接不上、聲音沒辦法開始時只錄畫面；第二次外部複查 P3：原本照樣說「原片有聲音就有錄」） */
  audio: boolean;
}

/** o.waitMs：等開始播放、聲音開始、錄影封裝好最多等多久；o.lateMs：見 CLIP_LATE_MS（測試用） */
export async function recordClip(url: string, start: number, end: number, signal?: AbortSignal, o: { waitMs?: number; lateMs?: number } = {}): Promise<RecordedClip> {
  if (typeof MediaRecorder === "undefined") throw new Error("這個環境不能錄影");
  const mimeType = WEBM_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
  if (!mimeType) throw new Error("這個環境不能錄 WebM 影片");
  const v = document.createElement("video");
  if (!/^(blob|data):/i.test(url)) v.crossOrigin = "anonymous";
  v.playsInline = true;
  v.preload = "auto";
  const cleanup: Array<() => void> = [];
  let rec: MediaRecorder | null = null;
  try {
    const loaded = once(v, "loadeddata", 15_000, signal);
    v.src = url;
    await loaded;
    if (!v.videoWidth || !v.videoHeight) throw new Error("這支影片沒有畫面（可能只有聲音）");
    if (Math.abs(v.currentTime - start) > 0.01) {
      const seeked = once(v, "seeked", 15_000, signal);
      v.currentTime = start;
      await seeked;
    }
    const k = Math.min(1, CLIP_MAX_SIDE / Math.max(v.videoWidth, v.videoHeight));
    // VP8 要偶數的長寬
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(2, Math.round((v.videoWidth * k) / 2) * 2);
    canvas.height = Math.max(2, Math.round((v.videoHeight * k) / 2) * 2);
    const g = canvas.getContext("2d")!;
    const draw = () => g.drawImage(v, 0, 0, canvas.width, canvas.height);
    draw();
    const picture = canvas.captureStream(CLIP_FPS);
    cleanup.push(() => picture.getTracks().forEach((t) => t.stop()));
    const tracks: MediaStreamTrack[] = [...picture.getVideoTracks()];
    let audio = false;
    // 聲音：接到錄音、不接喇叭；接不上（沒有 Web Audio）時只錄畫面，影片靜音（不然會從喇叭播出來；子 agent 複查 P3）
    // （聲音沒辦法開始（逾時）時也一樣：聲軌不放進錄音、影片靜音；子 agent 第二輪複查 P3）
    try {
      const ac = new AudioContext();
      cleanup.push(() => void ac.close());
      const dest = ac.createMediaStreamDestination();
      ac.createMediaElementSource(v).connect(dest);
      await guard(ac.resume(), signal, "聲音沒辦法開始", o.waitMs);
      tracks.push(...dest.stream.getAudioTracks());
      audio = true;
    } catch (e) {
      if ((e as Error).name === "AbortError" && signal?.aborted) throw e;
      v.muted = true;
    }
    rec = new MediaRecorder(new MediaStream(tracks), { mimeType, videoBitsPerSecond: 250_000, audioBitsPerSecond: 32_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    const stopped = new Promise<void>((resolve) => {
      rec!.onstop = () => resolve();
    });
    const timer = setInterval(draw, 1000 / CLIP_FPS);
    cleanup.push(() => clearInterval(timer));
    // 開始播放之後才錄（play 晚回來時，不錄到還沒開始的畫面；外部複查 P2）
    await guard(v.play(), signal, "影片沒辦法開始播放", o.waitMs);
    draw();
    rec.start(1000);
    await playUntil(v, end, end - start, o.lateMs ?? CLIP_LATE_MS, signal);
    v.pause();
    draw();
    rec.stop();
    // 等錄影封裝好：一樣接收停止、最多等 10 秒（外部複查 P3：原本 onstop 不來時按停止也一直等，畫面軌、AudioContext 沒有釋放）
    await guard(stopped, signal, "錄影沒辦法結束", o.waitMs);
    if (!chunks.length) throw new Error("沒有錄到內容");
    return { blob: new Blob(chunks, { type: "video/webm" }), audio };
  } finally {
    if (rec && rec.state !== "inactive") rec.stop();
    for (const f of cleanup) f();
    v.pause();
    v.removeAttribute("src");
    v.load();
  }
}
