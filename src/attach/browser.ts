/**
 * 對話附件在畫面上的接線（SPEC §12.6）：送出時存檔、顯示縮圖與轉好的文字、語音辨識、PDF 頁面轉圖。
 * 家教（SessionView）與學習總導師（MentorView）共用。
 */
import type { PendingFile, AttachmentAccessUi } from "../app/ChatAttachments";
import type { AiAccess } from "../app/ai";
import type { VoiceAccess } from "../components/useVoice";
import { ensureActive, transcribeAudio } from "../agent/openrouter";
import { imageNaturalSize, prepareRaster, readFileAsDataUrl } from "../figure/browser";
import { DEFAULT_SETTINGS } from "../lib/settings";
import { joinPath, mediaUrl, type FileStore } from "../storage/fs";
import { renderPdfPage } from "./extract";
import { base64ToBytes, bytesToBase64, bytesToDataUrl, readAttachmentBytes, readDocText, removeAttachments, saveAttachment, saveVideoAttachment, type PrepareImage } from "./store";
import { classifyFile, IMAGE_MAX_SIDE, type Attachment, isHeic } from "./types";
import { toTaiwanTraditional } from "../lib/zhConvert";

/** AI 語音辨識：第一次等 20 秒，沒回應就重送一次再等 40 秒 */
const ASR_TIMEOUTS_MS = [20_000, 40_000];

/** 圖片：縮到長邊 1600、重新編碼（有透明存 PNG，否則 JPEG）；手寫草稿保留 PNG（線條不要有 JPEG 的雜訊） */
function prepareImage(keepPng: boolean): PrepareImage {
  return async (file) => {
    const dataUrl = bytesToDataUrl(file.bytes, file.type || "image/png");
    if (keepPng && file.type === "image/png") {
      const size = await imageNaturalSize(dataUrl);
      return { bytes: file.bytes, mime: "image/png", ext: "png", ...size };
    }
    const r = await prepareRaster(dataUrl, undefined, IMAGE_MAX_SIDE);
    const b64 = r.dataUrl.slice(r.dataUrl.indexOf(",") + 1);
    return { bytes: base64ToBytes(b64), mime: r.format === "png" ? "image/png" : "image/jpeg", ext: r.format === "png" ? "png" : "jpg", width: r.width, height: r.height };
  };
}

/** 影片的長度（秒）：讀影片的開頭資訊；讀不出來（格式不支援）回傳 undefined */
export function videoDuration(blob: Blob, timeoutMs = 8000): Promise<number | undefined> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const v = document.createElement("video");
    let done = false;
    const finish = (d: number | undefined) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      v.removeAttribute("src");
      v.load();
      URL.revokeObjectURL(url);
      resolve(d && Number.isFinite(d) ? d : undefined);
    };
    const timer = setTimeout(() => finish(undefined), timeoutMs);
    v.preload = "metadata";
    v.onloadedmetadata = () => finish(v.duration);
    v.onerror = () => finish(undefined);
    v.src = url;
  });
}

/** 送出時把等待中的附件存進這一刷（或總導師對話）的資料夾；任何一個失敗就丟出錯誤 */
/** HEIC 照片 → JPEG 的位元組（App 自己的 Python；SPEC §11.5）；signal 停止時停下來 */
export type HeicToJpeg = (heic: Uint8Array, signal?: AbortSignal) => Promise<Uint8Array>;

/** signal：按了 ⏹ 時停止 HEIC 轉檔（2026-11-24 第二輪複查：原本等轉檔做完才停） */
export async function savePending(store: FileStore, dir: string, files: PendingFile[], opts: { heicToJpeg?: HeicToJpeg; signal?: AbortSignal; pdfMaxBytes?: number } = {}): Promise<Attachment[]> {
  const out: Attachment[] = [];
  try {
    for (const f of files) {
      if (classifyFile(f.name, f.type) === "video") {
        out.push(await saveVideoAttachment(store, dir, { name: f.name, type: f.type, blob: f.blob, duration: await videoDuration(f.blob) }));
        continue;
      }
      let bytes = new Uint8Array(await f.blob.arrayBuffer());
      let { name, type } = f;
      // iPhone 的 HEIC 照片：先轉成 JPEG（模型、瀏覽器都看不懂 HEIC）
      if (isHeic(name, type)) {
        if (!opts.heicToJpeg) throw new Error(`「${name}」是 iPhone 的 HEIC 照片：這裡不能轉檔，請先在手機或電腦上轉成 JPG 再附上。`);
        bytes = new Uint8Array(await opts.heicToJpeg(bytes, opts.signal));
        name = name.replace(/\.(heic|heif)$/i, "") + ".jpg";
        type = "image/jpeg";
      }
      out.push(await saveAttachment(store, dir, { name, type, bytes }, { prepareImage: prepareImage(!!f.sketch), sketch: f.sketch, pdfMaxBytes: opts.pdfMaxBytes }));
    }
  } catch (e) {
    // 中途有一個失敗：這次已經存好的也刪掉（不留下沒有對話紀錄的檔案），草稿與附件留在輸入框
    await removeAttachments(store, dir, out).catch(() => undefined);
    throw e;
  }
  return out;
}

/** 對話裡附件的縮圖網址與轉好的文字（網址快取起來，換一刷時釋放） */
export function attachmentUi(store: FileStore, dir: string): AttachmentAccessUi & { dispose(): void } {
  const urls = new Map<string, Promise<{ url: string; release(): void }>>();
  return {
    url(a) {
      let u = urls.get(a.path);
      if (!u) {
        // 影片：桌面版直接從磁碟串流（不讀進記憶體）
        u =
          a.kind === "video"
            ? mediaUrl(store, joinPath(dir, a.path), a.mime)
            : readAttachmentBytes(store, dir, a.path).then((b) => {
                const url = URL.createObjectURL(new Blob([b.slice().buffer], { type: a.mime }));
                return { url, release: () => URL.revokeObjectURL(url) };
              });
        urls.set(a.path, u);
        // 讀不到的不留在快取（下次打開再試）
        u.catch(() => urls.get(a.path) === u && urls.delete(a.path));
      }
      return u.then((m) => m.url);
    },
    async text(a) {
      const doc = await readDocText(store, dir, a);
      if (!doc) return "（讀不到轉好的文字）";
      const blank = new Set(doc.blankPages ?? []);
      return doc.parts.map((p, i) => `【${p.title}】\n${p.text || (doc.format === "pdf" && blank.has(i + 1) ? "（這一頁沒有文字，可能是掃描頁）" : "（空白）")}`).join("\n\n");
    },
    dispose() {
      for (const u of urls.values()) void u.then((x) => x.release()).catch(() => undefined);
      urls.clear();
    },
  };
}

/** PDF 某一頁 → 圖片（給 AI 看） */
export const renderPdfPageForAi = (bytes: Uint8Array, page: number) => renderPdfPage(bytes, page, IMAGE_MAX_SIDE);

/** 語音輸入用哪一層：設定選 AI 語音辨識、有金鑰、不是免費模式時用 ASR，否則用瀏覽器內建 */
export function voiceAccess(ai: AiAccess): VoiceAccess {
  const asr = ai.settings.speechMode === "asr" && ai.hasKey && !ai.settings.freeMode;
  return { mode: asr ? "asr" : "browser", transcribe: asr ? asrTranscriber(ai, "，或到「設定」改用瀏覽器內建") : undefined };
}

/**
 * AI 看影片時把沒有字幕的那一段轉成文字（SPEC §9.2）：設定開著、有金鑰、不是免費模式時才有。
 * 和語音輸入用同一個語音辨識模型。
 */
export function videoAsr(ai: AiAccess): ((wav: Uint8Array, cancelled: AbortSignal) => Promise<string>) | undefined {
  return ai.settings.videoAsr !== false && ai.hasKey && !ai.settings.freeMode ? asrTranscriber(ai, "") : undefined;
}

/** 送語音辨識：WAV → 繁體中文。hint 接在「一直沒有回應」的說明後面 */
function asrTranscriber(ai: AiAccess, hint: string): (wav: Uint8Array, cancelled: AbortSignal) => Promise<string> {
  return async (wav, cancelled) => {
    // 供應商的回應時間很不穩（實測 1 秒～3 分鐘）：20 秒沒回應就重送一次，再等 40 秒
    const audio = bytesToBase64(wav);
    for (const [i, ms] of ASR_TIMEOUTS_MS.entries()) {
      if (cancelled.aborted) throw new DOMException("已取消", "AbortError");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), ms);
      // 使用者取消（離開頁面、再按一下 🎤）：中止這次請求
      const onCancel = () => controller.abort();
      cancelled.addEventListener("abort", onCancel);
      try {
        const { settings, llm } = await ai.connect(controller.signal, "語音辨識");
        const text = await transcribeAudio(llm, settings.asrModel.trim() || DEFAULT_SETTINGS.asrModel, audio, "wav", "zh");
        // 辨識模型常輸出簡體字：轉成繁體（台灣用語；第一次要載入字典，會花一點時間）
        const out = await toTaiwanTraditional(text);
        // 辨識或轉換時撤回了同意、換了網址或金鑰：結果不採用（ensureActive 會丟出「AI 設定已變更…」）
        ensureActive(llm);
        return out;
      } catch (e) {
        if (cancelled.aborted) throw new DOMException("已取消", "AbortError");
        if (!controller.signal.aborted) throw e;
        if (i === ASR_TIMEOUTS_MS.length - 1) throw new Error(`語音辨識服務一直沒有回應，請再試一次${hint}。`);
      } finally {
        clearTimeout(timer);
        cancelled.removeEventListener("abort", onCancel);
      }
    }
    return "";
  };
}

export { readFileAsDataUrl };
