/**
 * 家教的 insert_pdf_pages 轉寫（SPEC §11.5）：用這一輪的連線與模型；模型確定看不到圖時改用文字層（NoVisionError），
 * 讀不到模型資料時照樣送；已經停止就不送。
 */
import { describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ caps: undefined as unknown, capsError: false, sent: [] as Array<{ model: string }> }));
vi.mock("../agent/openrouter", async (orig) => ({
  ...(await orig<typeof import("../agent/openrouter")>()),
  modelCapabilities: vi.fn(async () => {
    if (api.capsError) throw new Error("讀不到");
    return api.caps;
  }),
  chatCompletion: vi.fn(async (_llm: unknown, body: { model: string }) => {
    api.sent.push(body);
    return { message: { content: "```markdown\n# 標題\n```" } };
  }),
}));

import { NoVisionError, pageTranscriber } from "./transcribe";
import type { LlmConfig } from "../agent/openrouter";

const llm = (signal?: AbortSignal): LlmConfig => ({ baseUrl: "https://openrouter.ai/api/v1", apiKey: "k", signal });
const ctx = { name: "講義.pdf", page: 2 };

describe("pageTranscriber", () => {
  it("用這一輪的模型轉寫", async () => {
    api.caps = { images: true };
    api.sent = [];
    const out = await pageTranscriber(llm(), "tutor/model")("data:image/jpeg;base64,AA", ctx);
    expect(out).toBe("# 標題");
    expect(api.sent.map((b) => b.model)).toEqual(["tutor/model"]);
  });

  it("模型看不到圖：NoVisionError，不送", async () => {
    api.caps = { images: false };
    api.sent = [];
    await expect(pageTranscriber(llm(), "text/only")("data:image/jpeg;base64,AA", ctx)).rejects.toBeInstanceOf(NoVisionError);
    expect(api.sent).toEqual([]);
  });

  it("讀不到模型資料：照樣送", async () => {
    api.capsError = true;
    api.sent = [];
    await pageTranscriber(llm(), "m")("data:image/jpeg;base64,AA", ctx);
    expect(api.sent).toHaveLength(1);
    api.capsError = false;
  });

  it("已經按了停止：不送", async () => {
    api.caps = { images: true };
    api.sent = [];
    await expect(pageTranscriber(llm(AbortSignal.abort()), "m")("data:image/jpeg;base64,AA", ctx)).rejects.toThrow();
    expect(api.sent).toEqual([]);
  });
});
