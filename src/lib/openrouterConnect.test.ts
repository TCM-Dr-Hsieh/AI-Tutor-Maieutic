import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { authUrl, challengeOf, exchangeCode } from "./openrouterConnect";

describe("一鍵連結 OpenRouter（PKCE）", () => {
  it("code_challenge = base64url(SHA-256(verifier))", async () => {
    const v = "abc123-verifier_xyz";
    const expected = createHash("sha256").update(v).digest("base64url");
    expect(await challengeOf(v)).toBe(expected);
  });
  it("授權網址：回呼、S256、state、預填名稱與 5 美元上限", () => {
    const u = new URL(authUrl("http://localhost:51234/callback", "CH", "ST"));
    expect(u.origin + u.pathname).toBe("https://openrouter.ai/auth");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      callback_url: "http://localhost:51234/callback",
      code_challenge: "CH",
      code_challenge_method: "S256",
      state: "ST",
      key_label: "AI-Tutor-Maieutic",
      limit: "5",
    });
  });
  it("換金鑰：成功與過期", async () => {
    const ok = (async (_url: string, init: RequestInit) => {
      expect(JSON.parse(String(init.body))).toEqual({ code: "C", code_verifier: "V", code_challenge_method: "S256" });
      return new Response(JSON.stringify({ key: "sk-or-test" }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await exchangeCode("C", "V", ok)).toBe("sk-or-test");
    const expired = (async () => new Response("{}", { status: 403 })) as unknown as typeof fetch;
    await expect(exchangeCode("C", "V", expired)).rejects.toThrow("過期");
  });
});
