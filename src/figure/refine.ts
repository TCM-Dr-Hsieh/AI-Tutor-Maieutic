// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * AI 微調的 prompt 改寫（SPEC §11）：原始 prompt＋圖說＋要改的地方 → 一段完整的英文產圖 prompt。
 * 產圖模型同時會收到原圖（不含中文標籤的底圖）當參考圖。
 */
import { chatCompletion, ensureActive, type LlmConfig } from "../agent/openrouter";

const SYSTEM =
  "You revise prompts for an image-generation model used in a study app. You get the ORIGINAL prompt of an illustration, its caption, and the learner's change request (usually Chinese). The image model will also receive the original image as a reference. Write ONE complete English prompt for the new version: keep everything from the original that the request does not change (subject, composition, viewpoint, style), and describe the requested changes clearly. Clean educational textbook illustration, accurate, white background. Always end with: no text, no letters, no numbers, no labels, no watermark. Output only the prompt.";

export async function refinePrompt(llm: LlmConfig, model: string, original: string, caption: string, request: string, subject: string): Promise<string> {
  const res = await chatCompletion(llm, {
    model,
    temperature: 0.5,
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: `科目：${subject}\n原始 prompt：${original || "（沒有記錄）"}\n圖說：${caption}\n要修改：${request}` },
    ],
  });
  ensureActive(llm);
  const text = (res.message.content ?? "").trim();
  return text || `${original}. Change: ${request}. No text, no labels.`;
}

/**
 * 微調插入的圖片、講義的圖（SPEC §11.4）：圖上原本的文字預設保留（產圖模型寫中文越來越好），
 * 勾「去掉圖上的文字」才照 AI 產圖的規則拿掉（之後可以自己用文字工具加上）。
 */
export function textRule(keepText: boolean): string {
  return keepText
    ? "Keep all existing text, labels and numbers in the image exactly as they are (same wording, same language, same position) unless the request asks to change them. No watermark."
    : "Remove all text from the image: no text, no letters, no numbers, no labels, no watermark.";
}

const IMAGE_SYSTEM =
  "You revise prompts for an image-generation model used in a study app. You get an IMAGE the learner inserted (a photo, a screenshot or a textbook figure), its caption, and the learner's change request (usually Chinese). The image model will also receive this image as a reference. Look at the image carefully first. Write ONE complete English prompt for the new version: describe what the image shows (subject, every important part, composition, viewpoint, colors, style) so that everything the request does not change stays the same, then describe the requested changes clearly. Output only the prompt.";

/** 模型的回覆後面一定接上文字規則（模型漏寫時補上） */
function withTextRule(prompt: string, keepText: boolean): string {
  const rule = textRule(keepText);
  return prompt.includes(rule) ? prompt : `${prompt.trim()} ${rule}`;
}

/** 看不到圖的模型：直接把要改的地方連同原圖交給產圖模型 */
export function directEditPrompt(request: string, keepText: boolean): string {
  return `Edit the reference image: ${request.trim()}. Keep everything else in the image unchanged (subject, composition, viewpoint, colors, style). ${textRule(keepText)}`;
}

/** 插入的圖片、講義的圖沒有原始 prompt：讓看得懂圖的模型先看原圖，描述內容再寫要改的地方 */
export async function refinePromptFromImage(llm: LlmConfig, model: string, imageDataUrl: string, caption: string, request: string, subject: string, keepText: boolean): Promise<string> {
  const res = await chatCompletion(llm, {
    model,
    temperature: 0.4,
    messages: [
      { role: "system", content: IMAGE_SYSTEM },
      {
        role: "user",
        content: [
          { type: "text", text: `科目：${subject}\n圖說：${caption}\n要修改：${request}\n圖上的文字：${keepText ? "保留原本的文字（除非要求修改）" : "全部去掉"}` },
          { type: "image_url", image_url: { url: imageDataUrl } },
        ],
      },
    ],
  }, { media: "required" });
  ensureActive(llm);
  const text = (res.message.content ?? "").trim();
  return text ? withTextRule(text, keepText) : directEditPrompt(request, keepText);
}
