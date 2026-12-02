/**
 * 請求的標頭（SPEC §16.1，v1.0.1）：X-Title 只送給 OpenRouter。自架服務的 CORS 常只准 Authorization、Content-Type，
 * 多帶一個標頭瀏覽器的預檢就不通過，畫面只看到「Failed to fetch」（2026-12-02 使用者用自架的 qwen3.8-27b 實測）。
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatCompletion, REDIRECT_HINT, SELF_HOSTED_HINT } from "./openrouter";

afterEach(() => vi.unstubAllGlobals());

/** 送一次對話，回傳對話請求（不含查模型清單）的標頭 */
async function headersFor(baseUrl: string, cfg: { apiKey?: string; keyless?: boolean; bareHeaders?: boolean } = {}): Promise<Record<string, string>> {
  const sent: Array<Record<string, string>> = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/models")) return Response.json({ data: [] });
    sent.push(init.headers as Record<string, string>);
    return new Response(JSON.stringify({ choices: [{ message: { content: "好" } }] }));
  });
  await chatCompletion({ apiKey: cfg.apiKey ?? "k", baseUrl, keyless: cfg.keyless, bareHeaders: cfg.bareHeaders }, { model: "m", messages: [{ role: "user", content: "hi" }] });
  expect(sent).toHaveLength(1);
  return sent[0];
}

describe("請求的標頭（v1.0.1）", () => {
  it("OpenRouter：帶 X-Title，名稱是 AI-Tutor-Maieutic", async () => {
    for (const base of ["https://openrouter.ai/api/v1", "https://OpenRouter.ai/api/v1/", "https://eu.openrouter.ai/api/v1"]) {
      const h = await headersFor(base);
      expect(h, base).toEqual({ Authorization: "Bearer k", "Content-Type": "application/json", "X-Title": "AI-Tutor-Maieutic" });
    }
  });

  it("其他服務（自架、相容服務）：只帶 Authorization 與 Content-Type", async () => {
    for (const base of ["http://100.64.0.10:8080/v1", "http://127.0.0.1:1234/v1", "https://api.example.com/v1", "https://openrouter.ai.evil.example/v1", "https://notopenrouter.ai/api/v1", "https://example.com/openrouter.ai/v1"]) {
      const h = await headersFor(base);
      expect(h, base).toEqual({ Authorization: "Bearer k", "Content-Type": "application/json" });
    }
  });

  it("沒有金鑰的服務只帶 Content-Type；bareHeaders 連 OpenRouter 也不帶 X-Title", async () => {
    expect(await headersFor("http://127.0.0.1:7860/v1", { apiKey: "", keyless: true })).toEqual({ "Content-Type": "application/json" });
    expect(await headersFor("https://openrouter.ai/api/v1", { bareHeaders: true })).toEqual({ Authorization: "Bearer k", "Content-Type": "application/json" });
  });

  it("網址寫壞了（不是網址）：不帶 X-Title，照常送出、由 fetch 回報", async () => {
    expect(await headersFor("openrouter.ai/api/v1")).toEqual({ Authorization: "Bearer k", "Content-Type": "application/json" });
  });

  it("連不上（Failed to fetch）：自架的服務說明轉址，也說沒開、連不到、CORS（寫出 App 的來源）；OpenRouter 只說轉址", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/models")) return Response.json({ data: [] });
      throw new TypeError("Failed to fetch");
    });
    const fail = (baseUrl: string) =>
      chatCompletion({ apiKey: "k", baseUrl }, { model: "m", messages: [{ role: "user", content: "hi" }] }).then(
        () => "",
        (e: Error) => e.message,
      );
    const self = await fail("http://100.64.0.10:8080/v1");
    expect(self).toContain("Failed to fetch");
    expect(self).toContain(REDIRECT_HINT);
    expect(self).toContain(SELF_HOSTED_HINT);
    const or = await fail("https://openrouter.ai/api/v1");
    expect(or).toContain(REDIRECT_HINT);
    expect(or).not.toContain(SELF_HOSTED_HINT);
    expect(REDIRECT_HINT).toContain("最終 API 網址，並重新同意");
    for (const s of ["沒有開", "連不到", "CORS", "http://tauri.localhost", "Authorization、Content-Type"]) expect(SELF_HOSTED_HINT).toContain(s);
  });
});

describe("版本號（SPEC §16.1：5 個地方一起改）", () => {
  it("package.json、package-lock.json（兩處）、Cargo.toml、Cargo.lock、tauri.conf.json 的版本都一樣", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")).version;
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
    const cargo = readFileSync("src-tauri/Cargo.toml", "utf8").match(/^version = "([^"]+)"/m)?.[1];
    const cargoLock = readFileSync("src-tauri/Cargo.lock", "utf8").match(/name = "ai-tutor-maieutic"\r?\nversion = "([^"]+)"/)?.[1];
    const tauri = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).version;
    expect(pkg).toMatch(/^\d+\.\d+\.\d+$/);
    expect([lock.version, lock.packages[""].version, cargo, cargoLock, tauri]).toEqual(Array(5).fill(pkg));
  });
});
