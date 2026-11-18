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
    max_tokens: 1500,
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: `科目：${subject}\n原始 prompt：${original || "（沒有記錄）"}\n圖說：${caption}\n要修改：${request}` },
    ],
  });
  ensureActive(llm);
  const text = (res.message.content ?? "").trim();
  return text || `${original}. Change: ${request}. No text, no labels.`;
}
