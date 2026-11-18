import { afterEach, describe, expect, it, vi } from "vitest";
import { choosePreset, FREE_FALLBACK, FREE_RECOMMENDED, isFreeModel, pickFreePreset } from "./freeModels";
import { chatCompletion } from "../agent/openrouter";

describe("免費模式", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("免費模型的判斷", () => {
    expect(isFreeModel("google/gemma-4-31b-it:free")).toBe(true);
    expect(isFreeModel("openrouter/free")).toBe(true);
    expect(isFreeModel("deepseek/deepseek-v4.1-flash-1017")).toBe(false);
  });
  it("推薦的模型還在就用它；都不在了改用 openrouter/free", () => {
    const first = FREE_RECOMMENDED[0];
    expect(choosePreset(new Set([first.agentModel, ...Object.values(first.roles ?? {})]))).toMatchObject({ agentModel: first.agentModel, fallback: false });
    if (FREE_RECOMMENDED[1]) expect(choosePreset(new Set([FREE_RECOMMENDED[1].agentModel, ...Object.values(FREE_RECOMMENDED[1].roles ?? {})])).agentModel).toBe(FREE_RECOMMENDED[1].agentModel);
    expect(choosePreset(new Set(["some/other-model"]))).toEqual({ agentModel: FREE_FALLBACK, roles: {}, fallback: true });
  });
  it("實際試送：跳過被隱私設定擋下的模型；全部被擋就說明", async () => {
    const all = FREE_RECOMMENDED.flatMap((p) => [p.agentModel, ...Object.values(p.roles ?? {})]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [...all, FREE_FALLBACK].map((id) => ({ id })) }))));
    if (FREE_RECOMMENDED.length > 1) {
      const second = await pickFreePreset("https://example.test/v1", async (m) => (m === FREE_RECOMMENDED[0].agentModel ? "policy" : "ok"));
      expect(second).toMatchObject({ agentModel: FREE_RECOMMENDED[1].agentModel, fallback: false, policyBlocked: [FREE_RECOMMENDED[0].agentModel] });
    }
    const blocked = await pickFreePreset("https://example.test/v1", async () => "policy");
    expect(blocked).toMatchObject({ agentModel: FREE_FALLBACK, fallback: true, allBlocked: true });
    // openrouter/free 有時被擋、有時不會：試第二次成功就不算全部擋下
    let fallbackTries = 0;
    const flaky = await pickFreePreset("https://example.test/v1", async (m) => (m === FREE_FALLBACK && ++fallbackTries > 1 ? "ok" : "policy"));
    expect(flaky).toMatchObject({ agentModel: FREE_FALLBACK, fallback: true, allBlocked: false });
    expect(flaky.policyBlocked).toHaveLength(FREE_RECOMMENDED.length);
  });
  it("免費模型次數用完（429）時給好懂的說明", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "Rate limit exceeded: free-models-per-day" } }), { status: 429 })));
    const p = chatCompletion({ apiKey: "k", baseUrl: "https://example.test/v1" }, { model: "google/gemma-4-31b-it:free", messages: [] });
    const done = expect(p).rejects.toThrow("免費模型的次數用完了");
    await vi.runAllTimersAsync();
    await done;
    vi.useRealTimers();
  });
});
