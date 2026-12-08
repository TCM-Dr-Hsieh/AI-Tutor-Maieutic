// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 對話附件在畫面上的接線（SPEC §12.6）：送出時存檔、顯示縮圖與轉好的文字、語音辨識、PDF 頁面轉圖。
 * 家教（SessionView）與學習總導師（MentorView）共用。
 */
import type { PendingFile, AttachmentAccessUi } from "../app/ChatAttachments";
import type { AiAccess } from "../app/ai";
import type { VoiceAccess } from "../components/useVoice";
import type { VoiceText } from "../lib/speech";
import { ensureActive, transcribeAudio } from "../agent/openrouter";
import { httpProofread, httpTranscribe, PROOF_TIMEOUT_MS, VOICE_REVOKED, VoiceServiceError } from "../agent/voiceServices";
import { imageNaturalSize, prepareRaster, readFileAsDataUrl } from "../figure/browser";
import { asrCustomConfig, asrModel, asrUsesAiService, proofConfig, voiceServiceConsented } from "../lib/settings";
import { asrTarget, currentVoiceSettings, proofTarget, voiceGuard } from "./voiceGuard";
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

/**
 * 語音辨識能不能用：另外的服務（語音辨識網址有填）不需要 AI 服務的金鑰，也不受免費模式限制（例如自己架的 Qwen3-ASR）；
 * 用上面的 AI 服務時要有金鑰、不是免費模式
 */
function asrUsable(ai: AiAccess): boolean {
  return !asrUsesAiService(ai.settings) || (ai.hasKey && !ai.settings.freeMode);
}

/** 語音輸入用哪一層：設定選 AI 語音辨識、語音辨識能用時用 ASR，否則用瀏覽器內建 */
export function voiceAccess(ai: AiAccess): VoiceAccess {
  const asr = ai.settings.speechMode === "asr" && asrUsable(ai);
  return { mode: asr ? "asr" : "browser", transcribe: asr ? voiceTranscriber(ai) : undefined };
}

/**
 * AI 看影片時把沒有字幕的那一段轉成文字（SPEC §9.2）：設定開著、語音辨識能用時才有。
 * 和語音輸入用同一個語音辨識服務；不附前後文、不校稿。每一次實際送出前照當下的設定再確認一次
 * （直接看影片要錄一段，最多一分鐘：錄的時候關掉了，就不送；第三次外部複查 P2）
 */
export function videoAsr(ai: AiAccess): ((wav: Uint8Array, cancelled: AbortSignal) => Promise<string>) | undefined {
  return ai.settings.videoAsr !== false && asrUsable(ai) ? (wav, cancelled) => transcribeWav(ai, wav, cancelled, "", { videoAsr: true }) : undefined;
}

/**
 * 看影片的語音辨識在等待中（例如錄影時）被關掉、或改成免費模式（用上面的 AI 服務時）：不再送出、不再重送。
 * 說法不寫「沒有送出」：重送前才擋下時，第一次已經送出了（第四次外部複查 P3）
 */
export const VIDEO_ASR_OFF = "影片的語音辨識已經關掉（或改成免費模式）：因為設定變更，已停止這一段的語音辨識。";

/** 錄音中改成瀏覽器內建（第一輪複查）：這段錄音不送出 */
export const VOICE_MODE_CHANGED = "語音輸入已經改成瀏覽器內建，這段錄音沒有送出。";

/**
 * 語音輸入（SPEC §12.6）：送語音辨識（設定開著時附上前後文），開了 LLM 校稿、有前後文時再校稿。
 * context：白板插入位置前後的字，或最近兩輪對話（沒有時 undefined）
 */
function voiceTranscriber(ai: AiAccess): NonNullable<VoiceAccess["transcribe"]> {
  return async (wav, cancelled, context) => {
    const text = await transcribeWav(ai, wav, cancelled, "，或到「設定」改用瀏覽器內建", { context, voiceInput: true });
    if (!text || !context) return { text };
    return proofread(ai, text, context, cancelled);
  };
}

/**
 * 送語音辨識：WAV → 繁體中文。hint 接在「一直沒有回應」的說明後面。
 * - context：語音輸入的前後文。每一次實際送出（逾時重送、主 API 的 429／5xx 重試都算）都照當下的「附上前後文」
 *   決定附不附（第一、二輪複查）。
 * - voiceInput：語音輸入；每一次實際送出前確認還是 AI 語音辨識，錄音中改成瀏覽器內建就不送（第一輪複查）。
 * - videoAsr：看影片；每一次實際送出前確認「沒有字幕時用語音辨識」還開著（用上面的 AI 服務時也不是免費模式），關掉了就不送。
 * - 記下送資料的對象（哪個服務、哪個模型；上面的 AI 服務連網址、金鑰與同意）：換了服務、模型或主 API、撤回同意時，
 *   送到一半的請求立刻中止，不再重送，拿到的結果也不採用（兩種服務都是；第一、二、三輪複查）。
 *   另外的服務一開始就記；上面的 AI 服務在第一次連上（取得同意）之後才記：第一次使用時按了同意視窗，不能被當成
 *   「設定改了」。上面的 AI 服務也記住第一次連線的同意版本（撤回又同意後不重送；第二輪複查）。
 */
async function transcribeWav(ai: AiAccess, wav: Uint8Array, cancelled: AbortSignal, hint: string, opts: { context?: string; voiceInput?: boolean; videoAsr?: boolean } = {}): Promise<string> {
  const start = currentVoiceSettings() ?? ai.settings;
  const audio = bytesToBase64(wav);
  // 語音辨識網址有填（而且不是上面的 AI 服務）：送到那個服務，用那裡填的金鑰
  const custom = asrCustomConfig(start);
  if (custom && !voiceServiceConsented(custom.baseUrl, start.asrConsentUrl)) throw new Error("語音辨識服務不是本機的服務：請先到「設定」→「🎤 語音與影片」同意把錄音送到這個網址。");
  let guard = custom ? voiceGuard("asr", asrTarget(start)!) : undefined;
  let model = asrModel(start);
  /** 第一次連上 AI 服務時的同意版本（之後每次送出前都確認沒變） */
  let firstConnection: (() => void) | undefined;
  /** 每一次實際送出前：還是 AI 語音辨識、對象沒變、同意沒變；回傳當下的設定 */
  const check = () => {
    const now = currentVoiceSettings() ?? ai.settings;
    if (opts.voiceInput && now.speechMode !== "asr") throw new VoiceServiceError(VOICE_MODE_CHANGED);
    if (opts.videoAsr && (now.videoAsr === false || (asrUsesAiService(now) && now.freeMode))) throw new VoiceServiceError(VIDEO_ASR_OFF);
    if (guard && !guard.allowed()) throw new VoiceServiceError(VOICE_REVOKED);
    firstConnection?.();
    return now;
  };
  /** 這一次送出要附的前後文（照當下的「附上前後文」） */
  const promptNow = () => (opts.context && check().asrContext !== false ? opts.context : undefined);
  // 供應商的回應時間很不穩（實測 1 秒～3 分鐘）：20 秒沒回應就重送一次，再等 40 秒
  for (const [i, ms] of ASR_TIMEOUTS_MS.entries()) {
    if (cancelled.aborted) throw new DOMException("已取消", "AbortError");
    check();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    // 使用者取消（離開頁面、再按一下 🎤）：中止這次請求
    const onCancel = () => controller.abort();
    cancelled.addEventListener("abort", onCancel);
    const signal = guard ? AbortSignal.any([controller.signal, guard.signal]) : controller.signal;
    try {
      let out: string;
      if (custom) {
        out = await toTaiwanTraditional(await httpTranscribe(custom, audio, { prompt: promptNow(), signal, allowed: guard!.allowed }));
      } else {
        const { llm } = await ai.connect(signal, "語音辨識");
        if (!guard) {
          // 連上了（已經同意）：記下現在的對象。等同意的時候改成了別的服務，這一次不送
          const now = currentVoiceSettings() ?? ai.settings;
          if (!asrUsesAiService(now)) throw new VoiceServiceError(VOICE_REVOKED);
          guard = voiceGuard("asr", asrTarget(now)!);
          model = asrModel(now);
        }
        firstConnection ??= llm.guard;
        // 撤回同意、換了主 API：送到一半的請求立刻中止（第三輪複查）。
        // 主 API 自己的 429／5xx 重試也是一次實際送出：送出前同樣檢查、重新決定附不附前後文（第二輪複查）
        const checked = { ...llm, signal: AbortSignal.any([signal, guard.signal]), guard: () => (llm.guard?.(), void check()) };
        const text = await transcribeAudio(checked, model, audio, "wav", "zh", promptNow);
        // 辨識模型常輸出簡體字：轉成繁體（台灣字形；第一次要載入字典，會花一點時間）
        out = await toTaiwanTraditional(text);
        // 辨識或轉換時撤回了同意、換了網址或金鑰：結果不採用（ensureActive 會丟出「AI 設定已變更…」）
        ensureActive(llm);
      }
      // 辨識或轉換時換了服務、模型或撤回同意：結果不採用
      if (!guard!.allowed()) throw new VoiceServiceError(VOICE_REVOKED);
      return out;
    } catch (e) {
      if (cancelled.aborted) throw new DOMException("已取消", "AbortError");
      if (guard && (guard.signal.aborted || !guard.allowed())) throw new VoiceServiceError(VOICE_REVOKED);
      if (!controller.signal.aborted) throw e;
      if (i === ASR_TIMEOUTS_MS.length - 1) throw new Error(`語音辨識服務一直沒有回應，請再試一次${hint}。`);
    } finally {
      clearTimeout(timer);
      cancelled.removeEventListener("abort", onCancel);
    }
  }
  return "";
}

/**
 * LLM 校稿（SPEC §12.6）：參考前後文修正聽錯的字。沒有開啟時原樣回傳；
 * 校稿失敗（連不上、10 秒沒回應、沒有回文字、設定改了）時用原本的辨識結果，並說明「校稿沒有完成」
 */
async function proofread(ai: AiAccess, text: string, context: string, cancelled: AbortSignal): Promise<VoiceText> {
  const s = currentVoiceSettings() ?? ai.settings;
  if (!s.proofEnabled) return { text };
  const fail = (why: string): VoiceText => ({ text, notice: `校稿沒有完成（${why}），先用原本的辨識結果。` });
  const cfg = proofConfig(s);
  if (!cfg) return fail("還沒有填校稿服務的網址或模型");
  if (!voiceServiceConsented(cfg.baseUrl, s.proofConsentUrl)) return fail("校稿服務不是本機的服務，還沒有同意送到這個網址");
  const guard = voiceGuard("proof", proofTarget(s)!);
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), PROOF_TIMEOUT_MS);
  try {
    const out = await toTaiwanTraditional(await httpProofread(cfg, context, text, { signal: AbortSignal.any([cancelled, timeout.signal, guard.signal]), allowed: guard.allowed }));
    if (cancelled.aborted) throw new DOMException("已取消", "AbortError");
    // 校稿時撤回了同意、換了服務：校稿結果不採用
    if (!guard.allowed()) return fail("設定已經變更");
    return { text: out };
  } catch (e) {
    if (cancelled.aborted) throw new DOMException("已取消", "AbortError");
    if (timeout.signal.aborted) return fail(`${PROOF_TIMEOUT_MS / 1000} 秒沒有回應`);
    if (guard.signal.aborted) return fail("設定已經變更");
    return fail((e as Error).message);
  } finally {
    clearTimeout(timer);
  }
}

export { readFileAsDataUrl };
