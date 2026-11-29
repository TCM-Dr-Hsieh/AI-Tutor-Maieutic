// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板、圖案視窗的 AI 圖片功能（✨ AI 產圖、🪄 AI 美化、🪄 AI 微調、🏷 重新標註）接上 AI 服務（SPEC §11、§11.4）。
 * 原本寫在 SessionView 裡；搬出來才測得到「停用產圖之後什麼都不送出」。
 */
import { chatCompletion, ensureActive, generateImage, LlmError, modelCapabilities, type LlmConfig } from "../agent/openrouter";
import { compressImage } from "../figure/browser";
import type { FigureAi } from "../figure/FigureEditor";
import { directEditPrompt, refinePrompt, refinePromptFromImage } from "../figure/refine";
import { relabelImage } from "../figure/relabel";
import { NoVisionError, transcribePage } from "../pdf/transcribe";
import type { AiAccess } from "./ai";
import { imageReady, imageService, type ImageService, type Settings } from "../lib/settings";

/** 產圖途中改了產圖模型的設定（換成別的、停用又開回、改回原本的都算） */
export const IMAGE_MODEL_CHANGED_MESSAGE = "產圖模型的設定在等待時改過了，這次沒有產圖（原本的圖不變），請再試一次。";

/**
 * 當下設定裡的產圖模型，和它改過幾次（rev：換成別的、停用、改回原本的都加一）。
 * 產圖請求記下開始時的 rev：中間改過就不再送、不用（第 66 輪後第 5 次複查：A 換成 B 再改回 A、停用再開回 A，只比對當下的值看不出來）
 */
export interface ImageSetting {
  model: string;
  rev: number;
  /**
   * 產圖送到哪裡（設定「🖼 圖片與動畫」：上面的 AI 服務或另外的服務、格式；2026-11-26）。
   * 沒有給時：用這一輪的連線、OpenRouter 格式（舊的呼叫與測試）
   */
  service?: ImageService;
}

/** 當下設定的產圖服務（rev 由呼叫的人記：SessionView 在送資料的對象 imageTarget 改了時加一） */
export function imageSettingOf(s: Settings): Omit<ImageSetting, "rev"> {
  const service = imageService(s);
  return { model: service.model, service };
}

/**
 * 產圖請求的連線：另外的服務換成它的網址與金鑰（可以不用金鑰）；按了停止、撤回同意等原本的檢查照舊。
 * 寫 prompt、看圖改 prompt 不走這裡，照舊用上面的 AI 服務與家教模型（2026-11-26 使用者定案）
 */
function imageConnection(llm: LlmConfig, svc: ImageService | undefined): LlmConfig {
  return svc?.custom ? { baseUrl: svc.baseUrl, apiKey: svc.apiKey, keyless: true, bareHeaders: true, signal: llm.signal, guard: llm.guard } : llm;
}

/** 沒有產圖模型時（免費模式、在設定拿掉了）的說明 */
export const NO_IMAGE_MODEL_MESSAGE = "目前沒有產圖模型（免費模式不能用上面 AI 服務的產圖）；到「設定」的「🖼 圖片與動畫」填產圖模型就能用。";

/**
 * 家教 AI 的產圖（generate_image、edit_image 用的 host.generateImage）：送圖之前照當下的設定讀產圖模型
 * （第 66 輪後的審查：家教等回覆時在設定拿掉產圖模型，照樣用這一輪開始時記下的模型產圖、取代白板的圖）。
 * 已經停用就丟出錯誤：工具回報失敗，白板不變
 */
export function agentImageGenerator(llm: LlmConfig, currentImage: () => ImageSetting) {
  const message = "產圖模型已經在設定裡停用，這次沒有產圖，白板沒有改變。";
  return async (prompt: string, referencePng?: string) => {
    const start = currentImage();
    // 另外的產圖服務不是本機、沒有同意：什麼都不送
    if (start.service?.problem) throw new Error(start.service.problem);
    const model = start.model.trim();
    if (!model) throw new Error(message);
    // 每一次送出（包括服務暫時失敗後的自動重試）、收到結果要用之前都再看一次（第 66 輪後第 3 次複查）；
    // 產圖模型的設定改過（換了、改回、停用又開回；2026-11-26 起也包括產圖服務的網址、金鑰、格式、同意）也停
    const g = whileImagesAllowed(imageConnection(llm, start.service), currentImage, message, { model, rev: start.rev });
    const url = await generateImage(g, model, prompt, referencePng ? [referencePng] : [], start.service?.format);
    const png = await compressImage(url);
    ensureActive(g);
    return png;
  };
}

/**
 * 產圖這條路的連線：送出每一個請求前（postJson 的 guard：自動重試的每一次也會呼叫）、收到結果要用之前（ensureActive），
 * 除了原本的檢查（撤回同意、換了網址或金鑰），再看一次當下的設定還有沒有產圖模型；停用了就丟出錯誤，不送、不用
 * （第 66 輪後第 3 次複查：第一筆產圖請求送出後停用，服務回 503，自動重試照樣用舊的模型送圖、取代白板的圖）
 */
export function whileImagesAllowed(llm: LlmConfig, currentImage: () => ImageSetting, message = NO_IMAGE_MODEL_MESSAGE, request?: ImageSetting): LlmConfig {
  return {
    ...llm,
    guard: () => {
      llm.guard?.();
      const now = currentImage();
      if (now.service?.problem) throw new LlmError(now.service.problem);
      if (!now.model.trim()) throw new LlmError(message);
      // 產圖請求：開始之後產圖模型的設定改過（換了、改回原本的、停用又開回），舊的請求（含自動重試）不再送、結果不用，
      // 請使用者再試一次（第 66 輪後第 4、5 次複查）
      if (request && (now.rev !== request.rev || now.model.trim() !== request.model)) throw new LlmError(IMAGE_MODEL_CHANGED_MESSAGE);
    },
  };
}

/**
 * 沒有金鑰時是 null（按鈕照舊顯示，按了說明要先設定金鑰）。
 * currentImageModel：當下設定裡的產圖模型（SessionView 給的是跟著設定更新的那一份；送出每個請求前都看它）
 */
export function makeFigureAi(ai: AiAccess, purpose: string, currentImage: () => ImageSetting = () => ({ ...imageSettingOf(ai.settings), rev: 0 })): FigureAi | null {
  if (!ai.hasKey) return null;
  const conn = (signal?: AbortSignal) => ai.connect(signal ?? new AbortController().signal, purpose);
  /**
   * 產圖這條路（改寫 prompt、看圖、產圖）：照當下的設定再看一次有沒有產圖模型，沒有就什麼都不送出
   * （第 66 輪後的審查：白板開著時在設定拿掉產圖模型，按鈕還在，按下去照樣送出看圖和模型名稱空白的產圖請求）
   */
  const genConn = async (signal?: AbortSignal, imageRequest = false) => {
    const rev = currentImage().rev;
    const c = await conn(signal);
    const svc = imageService(c.settings);
    if (svc.problem) throw new Error(svc.problem);
    const model = svc.model;
    if (!model) throw new Error(NO_IMAGE_MODEL_MESSAGE);
    // 之後每一個請求（包括自動重試）送出前、結果要用之前都再看一次；產圖請求還要是開始時的那一份設定（中間沒改過）。
    // llm：寫 prompt、看圖（上面的 AI 服務）；imageLlm：產圖本身（另外的服務時換成它的網址與金鑰）
    const request = imageRequest ? { model, rev } : undefined;
    return {
      settings: c.settings,
      model,
      format: svc.format,
      llm: whileImagesAllowed(c.llm, currentImage, NO_IMAGE_MODEL_MESSAGE, request),
      imageLlm: whileImagesAllowed(imageConnection(c.llm, svc), currentImage, NO_IMAGE_MODEL_MESSAGE, request),
    };
  };
  const ready = imageReady(ai.settings);
  return {
    canGenerate: ready,
    // 不能產圖的原因（產圖服務還沒同意、沒有產圖模型）：圖案視窗、白板微調照這個說明（複查 P3）
    cannotGenerate: ready ? undefined : (imageService(ai.settings).problem ?? NO_IMAGE_MODEL_MESSAGE),
    async expandPrompt(description, subject, signal) {
      const { settings, llm } = await genConn(signal);
      const res = await chatCompletion(llm, {
        model: settings.agentModel,
        temperature: 0.6,
        messages: [
          {
            role: "system",
            content:
              "You write prompts for an image-generation model used in a study app. Turn the learner's short request (usually Chinese) into ONE complete English prompt: subject, key structures that must be visible, viewpoint, composition, style (clean educational textbook illustration, accurate, soft colors, white background). Always end with: no text, no letters, no numbers, no labels, no watermark. Output only the prompt.",
          },
          { role: "user", content: `科目：${subject}\n需求：${description}` },
        ],
      });
      ensureActive(llm);
      const text = (res.message.content ?? "").trim();
      return text || `${description}. Clean educational textbook illustration, white background, no text, no labels.`;
    },
    async generate(prompt, referencePng, signal) {
      const { model, imageLlm, format } = await genConn(signal, true);
      const url = await generateImage(imageLlm, model, prompt, referencePng ? [referencePng] : [], format);
      const png = await compressImage(url);
      ensureActive(imageLlm);
      return png;
    },
    async refinePrompt(original, caption, request, subject, signal) {
      const { settings, llm } = await genConn(signal);
      return refinePrompt(llm, settings.agentModel, original, caption, request, subject);
    },
    async refineFromImage(imagePng, caption, request, subject, keepText, signal) {
      const first = await genConn(signal);
      const caps = await modelCapabilities(first.llm, first.settings.agentModel);
      // 查模型能力要等網路：等完再照當下的設定看一次，停用了就不送出看圖請求（第 66 輪後的審查）
      const { settings, llm } = await genConn(signal);
      // 家教模型看不到圖：直接把要改的地方連同原圖交給產圖模型
      if (caps?.images === false) return directEditPrompt(request, keepText);
      try {
        return await refinePromptFromImage(llm, settings.agentModel, imagePng, caption, request, subject, keepText);
      } catch (e) {
        // 取消了、或等的時候停用了產圖（重試被擋下）：就停在這裡
        if (signal?.aborted || !currentImage().model.trim()) throw e;
        // 看圖寫 prompt 失敗（例如模型其實不收圖）：一樣退回直接交給產圖模型
        return directEditPrompt(request, keepText);
      }
    },
    async relabel(imageDataUrl, labels, signal) {
      const { settings, llm } = await conn(signal);
      return relabelImage(llm, settings.agentModel, imageDataUrl, labels);
    },
    async transcribe(pageImage, ctx, signal) {
      const first = await conn(signal);
      const caps = await modelCapabilities(first.llm, first.settings.agentModel);
      if (caps?.images === false) throw new NoVisionError();
      // 查模型能力要等網路：等完再連一次（中間撤回同意、換了設定就不送出）
      const { settings, llm } = await conn(signal);
      return transcribePage(llm, settings.agentModel, pageImage, ctx);
    },
  };
}
