// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 影片截圖（瀏覽器）：匯出時的影片截圖（SPEC §14.2）、AI 看影片的畫面（view_video）。
 *
 * 桌面版的影片網址是 asset 協定（和 App 不同來源），要用 crossOrigin="anonymous" 載入，畫到 canvas 才不會被鎖住；
 * 瀏覽器版是 Blob 網址（同一個來源）。截不到（格式不支援、canvas 被鎖住、逾時）時回傳 null，呼叫端改用文字。
 */

export interface FrameOptions {
  /** 長邊上限（像素） */
  maxSide?: number;
  type?: "image/png" | "image/jpeg";
  quality?: number;
  /** 每一步（載入、每一次跳轉）最多等幾毫秒 */
  timeoutMs?: number;
  /** 停止（AI 這一輪按了 ⏹）：不再等影片，立刻釋放 */
  signal?: AbortSignal;
}

export interface CapturedFrames {
  /** 影片長度（秒）；讀不到是 0 */
  duration: number;
  width: number;
  height: number;
  frames: Array<{ time: number; dataUrl: string }>;
}

function once(target: HTMLVideoElement, ok: string, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("已停止", "AbortError"));
    const timer = setTimeout(() => done(new Error("影片讀取逾時")), timeoutMs);
    const onOk = () => done();
    const onErr = () => done(new Error("影片讀不出來（格式或編碼不支援）"));
    const onAbort = () => done(new DOMException("已停止", "AbortError"));
    function done(e?: Error) {
      clearTimeout(timer);
      target.removeEventListener(ok, onOk);
      target.removeEventListener("error", onErr);
      signal?.removeEventListener("abort", onAbort);
      if (e) reject(e);
      else resolve();
    }
    target.addEventListener(ok, onOk);
    target.addEventListener("error", onErr);
    signal?.addEventListener("abort", onAbort);
  });
}

/**
 * 在這些時間點截圖（秒；超過影片長度的改成最後一格）。times 可以是函式：讀到影片長度後再決定。
 * 整個失敗時丟出錯誤。
 */
export async function captureFrames(url: string, times: number[] | ((duration: number) => number[]), o: FrameOptions = {}): Promise<CapturedFrames> {
  const timeoutMs = o.timeoutMs ?? 15_000;
  const v = document.createElement("video");
  if (!/^(blob|data):/i.test(url)) v.crossOrigin = "anonymous";
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  try {
    const meta = once(v, "loadeddata", timeoutMs, o.signal);
    v.src = url;
    await meta;
    const duration = Number.isFinite(v.duration) ? v.duration : 0;
    const w0 = v.videoWidth;
    const h0 = v.videoHeight;
    if (!w0 || !h0) throw new Error("這支影片沒有畫面（可能只有聲音）");
    const scale = Math.min(1, (o.maxSide ?? 960) / Math.max(w0, h0));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w0 * scale));
    canvas.height = Math.max(1, Math.round(h0 * scale));
    const ctx = canvas.getContext("2d")!;
    const frames: CapturedFrames["frames"] = [];
    for (const t of typeof times === "function" ? times(duration) : times) {
      const at = Math.max(0, duration ? Math.min(t, duration - 0.05) : t);
      if (Math.abs(v.currentTime - at) > 0.01) {
        const seeked = once(v, "seeked", timeoutMs, o.signal);
        v.currentTime = at;
        await seeked;
      }
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      // canvas 被鎖住（跨來源）時這裡丟出 SecurityError
      frames.push({ time: at, dataUrl: canvas.toDataURL(o.type ?? "image/jpeg", o.quality ?? 0.85) });
    }
    return { duration, width: canvas.width, height: canvas.height, frames };
  } finally {
    v.removeAttribute("src");
    v.load();
  }
}

/** 一張截圖（匯出用）：開始時間有寫就截開始時間，沒寫就截第 1 秒（影片很短時截開頭） */
export async function posterFrame(url: string, start?: number): Promise<string | null> {
  try {
    const r = await captureFrames(url, [start && start > 0 ? start : 1], { type: "image/png", maxSide: 960 });
    return r.frames[0]?.dataUrl ?? null;
  } catch {
    return null;
  }
}
