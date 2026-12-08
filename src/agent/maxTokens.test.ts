// @vitest-environment jsdom
/**
 * 每次回應最多幾個 token（2026-11-27 使用者定案）：
 * 1. 一個數值套用到所有語言模型的呼叫（家教、總導師、各角色、摘要、PDF 轉錄、重新標註、圖片微調、產圖提示）；「測試連線」維持 1。
 * 2. 預設 25000。3. 範圍 1000～100000，打錯或空白用預設，離開欄位時修正。4. 放在「AI 行為」，和上下文壓縮門檻並排。
 * 5. 家教安排對話歷史時，預留給回答的空間跟著設定。
 * 6. 模型的上下文長度查得到時，實際送出的上限不超過「模型上下文 − 壓縮門檻」。
 * 7. 回應到達上限被截斷時講清楚（可以在設定調高）；OpenRouter 餘額付不起這麼大的上限（402）時提示調低。
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, MAX_TOKENS_RANGE, maxTokens, type Settings } from "../lib/settings";
import { outputTokens } from "./context";
import { chatCompletion, LlmError, modelCapabilities } from "./openrouter";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  vi.unstubAllGlobals();
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  localStorage.clear();
});

/** 攔下送出的請求；回應可以指定 finish_reason */
function stubChat(finish: string | null = "stop", models?: Array<{ id: string; context_length: number }>) {
  const bodies: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/models")) return new Response(JSON.stringify({ data: models ?? [] }));
    bodies.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
    return new Response(JSON.stringify({ choices: [{ message: { content: "好" }, finish_reason: finish }] }));
  });
  return bodies;
}

describe("設定值", () => {
  it("預設 25000；範圍 1000～100000；打錯、空白、0 用預設；小數四捨五入", () => {
    expect(DEFAULT_SETTINGS.maxTokens).toBe(25000);
    expect(MAX_TOKENS_RANGE).toEqual({ min: 1000, max: 100000 });
    const m = (v: unknown) => maxTokens({ ...DEFAULT_SETTINGS, maxTokens: v as number });
    expect([m(500), m(200000), m(12345.6), m(NaN), m(""), m(0), m(undefined), m(-5)]).toEqual([1000, 100000, 12346, 25000, 25000, 25000, 25000, 25000]);
  });

  it("實際送出的上限：模型上下文查不到時照設定；查得到時不超過「模型上下文 − 壓縮門檻」", () => {
    expect(outputTokens(30000, 128000)).toBe(30000);
    // 128k 的模型、門檻 128k：有效門檻 102400，剩 25600
    expect(outputTokens(25000, 128000, 128000)).toBe(25000);
    expect(outputTokens(40000, 128000, 128000)).toBe(25600);
    // 門檻調低，輸出的空間就多
    expect(outputTokens(40000, 32000, 128000)).toBe(40000);
    // 64k 的模型：51200 給輸入，12800 給輸出
    expect(outputTokens(25000, 128000, 64000)).toBe(12800);
    // 設定打錯：用預設
    expect(outputTokens(Number.NaN, undefined)).toBe(25000);
  });
});

describe("送出請求（chatCompletion）", () => {
  it("沒有指定 max_tokens 的請求照設定送；連線設定沒有帶就用預設 25000；指定的（測試連線的 1）照指定", async () => {
    const bodies = stubChat();
    await chatCompletion({ apiKey: "k", baseUrl: "https://a.example/v1", maxTokens: 30000, contextLimit: 128000 }, { model: "m", messages: [] });
    await chatCompletion({ apiKey: "k", baseUrl: "https://a.example/v1" }, { model: "m", messages: [] });
    await chatCompletion({ apiKey: "k", baseUrl: "https://a.example/v1", maxTokens: 30000 }, { model: "m", messages: [], max_tokens: 1 });
    expect(bodies.map((b) => b.max_tokens)).toEqual([30000, 25000, 1]);
  });

  it("模型能力查過、上下文長度是 64k：送出的上限收小到 12800（輸入加輸出不超過模型的上下文）", async () => {
    const bodies = stubChat("stop", [{ id: "small", context_length: 64000 }]);
    const cfg = { apiKey: "k", baseUrl: "https://b.example/v1", maxTokens: 25000, contextLimit: 128000 };
    await modelCapabilities(cfg, "small");
    await chatCompletion(cfg, { model: "small", messages: [] });
    expect(bodies[0].max_tokens).toBe(12800);
  });

  it("回應到達上限被截斷（finish_reason: length）：丟出說明，告訴使用者到設定調高", async () => {
    stubChat("length");
    const err = await chatCompletion({ apiKey: "k", baseUrl: "https://c.example/v1", maxTokens: 20000 }, { model: "m", messages: [] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect((err as Error).message).toContain("20,000");
    expect((err as Error).message).toContain("被截斷");
    expect((err as Error).message).toContain("「設定 → AI 行為」調高「每次回應最多幾個 token」");
  });

  it("上限是因為模型的上下文收小的：說明改成調低壓縮門檻（調高上限沒有用）", async () => {
    stubChat("length", [{ id: "small", context_length: 64000 }]);
    const cfg = { apiKey: "k", baseUrl: "https://d.example/v1", maxTokens: 25000, contextLimit: 128000 };
    await modelCapabilities(cfg, "small");
    const err = (await chatCompletion(cfg, { model: "small", messages: [] }).catch((e: unknown) => e)) as Error;
    expect(err.message).toContain("12,800");
    expect(err.message).toContain("調低「上下文壓縮門檻」");
  });

  it("指定了 max_tokens 的請求（測試連線的 1）被截斷是預期的：不丟錯誤", async () => {
    stubChat("length");
    const r = await chatCompletion({ apiKey: "k", baseUrl: "https://e.example/v1" }, { model: "m", messages: [], max_tokens: 1 });
    expect(r.finishReason).toBe("length");
  });

  it("subagent P2：模型每次最多只能輸出 8192（OpenRouter 的 top_provider.max_completion_tokens）：送 8192；模型清單只查一次", async () => {
    let gets = 0;
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) {
        gets++;
        return Response.json({ data: [{ id: "short", context_length: 163840, top_provider: { max_completion_tokens: 8192 } }] });
      }
      bodies.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
      return Response.json({ choices: [{ message: { content: "好" }, finish_reason: "stop" }] });
    });
    const cfg = { apiKey: "k", baseUrl: "https://g.example/v1", maxTokens: 25000, contextLimit: 128000 };
    await chatCompletion(cfg, { model: "short", messages: [] });
    await chatCompletion(cfg, { model: "short", messages: [] });
    expect(bodies.map((b) => b.max_tokens)).toEqual([8192, 8192]);
    expect(gets).toBe(1);
    expect((await modelCapabilities(cfg, "short"))?.maxOutput).toBe(8192);
  });

  it("模型清單裡沒有這個模型（例如自己架的服務）：照設定送；之後不再每次重查", async () => {
    let gets = 0;
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) {
        gets++;
        return Response.json({ data: [{ id: "other" }] });
      }
      bodies.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
      return Response.json({ choices: [{ message: { content: "好" }, finish_reason: "stop" }] });
    });
    const cfg = { apiKey: "k", baseUrl: "https://h.example/v1", maxTokens: 25000 };
    for (let i = 0; i < 3; i++) await chatCompletion(cfg, { model: "local", messages: [] });
    expect(bodies.map((b) => b.max_tokens)).toEqual([25000, 25000, 25000]);
    expect(gets).toBe(1);
  });

  it("subagent P2：同一個沒查過的模型同時送兩個請求（評分時紅筆與涵蓋度一起跑）：等同一次查詢，兩個都收小", async () => {
    let gets = 0;
    let release!: () => void;
    const listed = new Promise<void>((r) => (release = r));
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) {
        gets++;
        await listed;
        return Response.json({ data: [{ id: "short", top_provider: { max_completion_tokens: 8192 } }] });
      }
      bodies.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
      return Response.json({ choices: [{ message: { content: "好" }, finish_reason: "stop" }] });
    });
    const cfg = { apiKey: "k", baseUrl: "https://m.example/v1", maxTokens: 25000 };
    const both = Promise.all([chatCompletion(cfg, { model: "short", messages: [] }), chatCompletion(cfg, { model: "short", messages: [] })]);
    await Promise.resolve();
    release();
    await both;
    expect(bodies.map((b) => b.max_tokens)).toEqual([8192, 8192]);
    expect(gets).toBe(1);
  });

  it("subagent P2：第一次查模型清單連不上（或被中止）：這次照設定送；下一次再查，查到就收小", async () => {
    let gets = 0;
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) {
        if (++gets === 1) throw new TypeError("Failed to fetch");
        return Response.json({ data: [{ id: "short", top_provider: { max_completion_tokens: 8192 } }] });
      }
      bodies.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
      return Response.json({ choices: [{ message: { content: "好" }, finish_reason: "stop" }] });
    });
    const cfg = { apiKey: "k", baseUrl: "https://n.example/v1", maxTokens: 25000 };
    await chatCompletion(cfg, { model: "short", messages: [] });
    await chatCompletion(cfg, { model: "short", messages: [] });
    expect(bodies.map((b) => b.max_tokens)).toEqual([25000, 8192]);
    expect(gets).toBe(2);
  });

  it("模型清單回錯誤（500，不是清單）：不記成查過，下一次再查", async () => {
    let gets = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/models")) {
        gets++;
        return Response.json({ error: { message: "暫時不能用" } }, { status: 500 });
      }
      return Response.json({ choices: [{ message: { content: "好" }, finish_reason: "stop" }] });
    });
    const cfg = { apiKey: "k", baseUrl: "https://o.example/v1", maxTokens: 25000 };
    await chatCompletion(cfg, { model: "x", messages: [] });
    await chatCompletion(cfg, { model: "x", messages: [] });
    expect(gets).toBe(2);
  });

  it("subagent P3：清單裡沒有的模型，家教每一輪查模型能力（modelCapabilities）也不再重抓整份清單", async () => {
    let gets = 0;
    vi.stubGlobal("fetch", async () => {
      gets++;
      return Response.json({ data: [{ id: "other" }] });
    });
    const cfg = { apiKey: "k", baseUrl: "https://p.example/v1" };
    expect(await modelCapabilities(cfg, "local")).toBeUndefined();
    expect(await modelCapabilities(cfg, "local")).toBeUndefined();
    expect(gets).toBe(1);
  });

  it("複查 P2：白板很長（改過之後同一步附改前、改後兩份，輸入約 10.8 萬 token）：送出的上限照請求剩下的空間收小，輸入加輸出不超過 128k", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) return Response.json({ data: [{ id: "big", context_length: 128000 }] });
      bodies.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
      return Response.json({ choices: [{ message: { content: "好" }, finish_reason: "stop" }] });
    });
    const board = "白".repeat(54000);
    const cfg = { apiKey: "k", baseUrl: "https://q.example/v1", maxTokens: 25000, contextLimit: 128000 };
    await chatCompletion(cfg, { model: "big", messages: [{ role: "user", content: board }, { role: "user", content: board }] });
    const sent = Number(bodies[0].max_tokens);
    expect(sent).toBeGreaterThan(0);
    expect(108000 + sent).toBeLessThanOrEqual(128000 - 128000 * 0.05);
    // 工具定義也算進去
    await chatCompletion(cfg, { model: "big", messages: [{ role: "user", content: board }, { role: "user", content: board }], tools: [{ description: "x".repeat(8000) }] });
    expect(Number(bodies[1].max_tokens)).toBeLessThanOrEqual(sent - 2000);
    // 短的請求照設定
    await chatCompletion(cfg, { model: "big", messages: [{ role: "user", content: "短" }] });
    expect(bodies[2].max_tokens).toBe(25000);
    // 內容本身就超過上下文：不送 0 或負數（交給服務回錯誤）
    await chatCompletion(cfg, { model: "big", messages: [{ role: "user", content: "白".repeat(130000) }] });
    expect(bodies[3].max_tokens).toBe(1);
  });

  it("複查 P2：被這次請求的大小收小後被截斷：說明是送出的內容加上回答超過上下文（不是叫你調高上限）", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      url.endsWith("/models") ? Response.json({ data: [{ id: "big", context_length: 128000 }] }) : Response.json({ choices: [{ message: { content: "寫到一半" }, finish_reason: "length" }] }),
    );
    const err = (await chatCompletion({ apiKey: "k", baseUrl: "https://r.example/v1", maxTokens: 25000, contextLimit: 128000 }, { model: "big", messages: [{ role: "user", content: "白".repeat(110000) }] }).catch((e: unknown) => e)) as Error;
    expect(err.message).toContain("這次送出的內容加上回答");
    expect(err.message).toContain("調低「上下文壓縮門檻」");
    expect(err.message).not.toContain("調高「每次回應最多幾個 token」");
  });

  it("複查 P2：查模型清單時有金鑰就帶上（開了金鑰驗證的服務）；沒有金鑰不帶", async () => {
    const auth: Array<string | undefined> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) {
        auth.push((init?.headers as Record<string, string> | undefined)?.Authorization);
        return Response.json({ data: [{ id: "short", top_provider: { max_completion_tokens: 8192 } }] });
      }
      return Response.json({ choices: [{ message: { content: "好" }, finish_reason: "stop" }] });
    });
    expect((await modelCapabilities({ apiKey: "secret", baseUrl: "https://s.example/v1" }, "short"))?.maxOutput).toBe(8192);
    await modelCapabilities({ apiKey: "", baseUrl: "https://t.example/v1", keyless: true }, "short");
    expect(auth).toEqual(["Bearer secret", undefined]);
  });

  it("自己架的 vLLM：模型清單寫 max_model_len（不是 context_length）也當成上下文長度，算得出剩下的空間", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) return Response.json({ data: [{ id: "qwen", max_model_len: 32768 }] });
      bodies.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
      return Response.json({ choices: [{ message: { content: "好" }, finish_reason: "stop" }] });
    });
    const cfg = { apiKey: "k", baseUrl: "http://w.example/v1", maxTokens: 25000, contextLimit: 128000 };
    expect((await modelCapabilities(cfg, "qwen"))?.contextLength).toBe(32768);
    await chatCompletion(cfg, { model: "qwen", messages: [{ role: "user", content: "字".repeat(10000) }] });
    // 32k：壓縮門檻收成 26214，剩 6554；這次的請求約 1 萬，剩下的空間也不到 25000
    expect(Number(bodies[0].max_tokens)).toBeLessThanOrEqual(32768 - 10000);
    expect(Number(bodies[0].max_tokens)).toBe(6554);
  });

  it("第二次複查 P2：vLLM、LM Studio 的清單沒寫能力欄位：工具呼叫當成不知道（先用原生的，服務不收會改用 JSON 重來）；看圖也當成不知道（2026-12-09 使用者定案：照送，被拒時拿掉、記住；SPEC §12.6）", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        data: [
          { id: "vllm", max_model_len: 32768 },
          { id: "or-text", supported_parameters: ["temperature"], architecture: { input_modalities: ["text"] } },
          { id: "or-vision", supported_parameters: ["tools"], architecture: { input_modalities: ["text", "image"] } },
        ],
      }),
    );
    const cfg = { apiKey: "k", baseUrl: "https://x1.example/v1" };
    const vllm = await modelCapabilities(cfg, "vllm");
    expect([vllm?.tools, vllm?.images, vllm?.video, vllm?.contextLength]).toEqual([undefined, undefined, undefined, 32768]);
    // OpenRouter 寫了欄位：照寫的判斷
    const text = await modelCapabilities(cfg, "or-text");
    expect([text?.tools, text?.images]).toEqual([false, false]);
    const vision = await modelCapabilities(cfg, "or-vision");
    expect([vision?.tools, vision?.images]).toEqual([true, true]);
    // 用的地方：只有明確 false 才改用 JSON 協定、不附圖、不直接送影片
    const loop = readFileSync("src/agent/loop.ts", "utf8");
    expect(loop).toContain('(caps?.tools === false ? "json" : "native")');
    expect(loop).toContain("const supportsImages = caps?.images !== false;");
    expect(loop).toContain("modelVideo: caps?.video !== false");
  });

  it("第二次複查 P2：換了金鑰重新查（每把金鑰看得到的模型可能不一樣）；同時送出照金鑰分開等", async () => {
    let gets = 0;
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) {
        gets++;
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
        return Response.json({ data: auth === "Bearer B" ? [{ id: "m", top_provider: { max_completion_tokens: 8192 } }] : [] });
      }
      bodies.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
      return Response.json({ choices: [{ message: { content: "好" }, finish_reason: "stop" }] });
    });
    const base = { baseUrl: "https://x2.example/v1", maxTokens: 25000 };
    await chatCompletion({ ...base, apiKey: "A" }, { model: "m", messages: [] });
    await chatCompletion({ ...base, apiKey: "B" }, { model: "m", messages: [] });
    // 換回 A：A 查過、清單裡沒有，不再重查
    await chatCompletion({ ...base, apiKey: "A" }, { model: "m", messages: [] });
    expect(bodies.map((b) => b.max_tokens)).toEqual([25000, 8192, 25000]);
    expect(gets).toBe(2);
    // 用量列照現在的網址、模型、金鑰取：A 沒有查到能力、B 有
    const { cachedModelCapabilities } = await import("./openrouter");
    expect(cachedModelCapabilities("https://x2.example/v1", "m", "A")).toBeUndefined();
    expect(cachedModelCapabilities("https://x2.example/v1", "m", "B")?.maxOutput).toBe(8192);
  });

  it("第三、四次複查 P3：用量列照現在的金鑰取門檻——換金鑰後、送出下一輪之前就是現在這把的；查詢的先後、被取消的請求都不影響", async () => {
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) {
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
        return Response.json({ data: [{ id: "m", context_length: auth === "Bearer A" ? 64000 : 128000 }] });
      }
      return Response.json({ choices: [{ message: { content: "好" }, finish_reason: "stop" }] });
    });
    const { cachedModelCapabilities } = await import("./openrouter");
    const base = { baseUrl: "https://x4.example/v1" };
    await modelCapabilities({ ...base, apiKey: "A" }, "m");
    await modelCapabilities({ ...base, apiKey: "B" }, "m");
    // 最後查的是 B，但現在用 A：顯示 A 的
    expect(cachedModelCapabilities(base.baseUrl, "m", "A")?.contextLength).toBe(64000);
    expect(cachedModelCapabilities(base.baseUrl, "m", "B")?.contextLength).toBe(128000);
    // 用 A 的請求還沒送就取消了：現在用 B 的顯示不變
    const stop = new AbortController();
    stop.abort();
    await chatCompletion({ ...base, apiKey: "A", signal: stop.signal }, { model: "m", messages: [] }).catch(() => undefined);
    expect(cachedModelCapabilities(base.baseUrl, "m", "B")?.contextLength).toBe(128000);
    // 還沒查過的金鑰：沒有（照設定的門檻顯示）
    expect(cachedModelCapabilities(base.baseUrl, "m", "C")).toBeUndefined();
  });

  it("第五次複查 P3：第一次查模型清單、清單讀完但寫進快取之前按了停止：不採用、不記（查到的、空清單都一樣），下一次再查", async () => {
    let gets = 0;
    let stop = new AbortController();
    vi.stubGlobal("fetch", async (url: string) => {
      if (!url.endsWith("/models")) return Response.json({ choices: [{ message: { content: "好" }, finish_reason: "stop" }] });
      gets++;
      // 清單送到了，同時按了停止（還沒寫進快取）
      stop.abort();
      return Response.json({ data: gets === 1 ? [{ id: "m", context_length: 64000 }] : [] });
    });
    const { cachedModelCapabilities } = await import("./openrouter");
    const base = { baseUrl: "https://x6.example/v1", apiKey: "k" };
    expect(await modelCapabilities({ ...base, signal: stop.signal }, "m")).toBeUndefined();
    expect(cachedModelCapabilities(base.baseUrl, "m", "k")).toBeUndefined();
    // 空清單晚到也不記成「找不到模型」
    stop = new AbortController();
    expect(await modelCapabilities({ ...base, signal: stop.signal }, "m")).toBeUndefined();
    // 沒有按停止：照常查、照常記
    vi.stubGlobal("fetch", async () => {
      gets++;
      return Response.json({ data: [{ id: "m", context_length: 64000 }] });
    });
    expect((await modelCapabilities(base, "m"))?.contextLength).toBe(64000);
    expect(gets).toBe(3);
    expect(cachedModelCapabilities(base.baseUrl, "m", "k")?.contextLength).toBe(64000);
  });

  it("第五次複查 P3：讀清單時撤回同意（guard 丟錯）也不採用、不記", async () => {
    let allowed = true;
    vi.stubGlobal("fetch", async () => {
      allowed = false;
      return Response.json({ data: [{ id: "m", context_length: 64000 }] });
    });
    const cfg = {
      baseUrl: "https://x7.example/v1",
      apiKey: "k",
      guard: () => {
        if (!allowed) throw new LlmError("已撤回同意");
      },
    };
    expect(await modelCapabilities(cfg, "m")).toBeUndefined();
    const { cachedModelCapabilities } = await import("./openrouter");
    expect(cachedModelCapabilities(cfg.baseUrl, "m", "k")).toBeUndefined();
  });

  it("第四次複查 P3：家教、總導師的用量列帶現在用的金鑰（開發模式的金鑰也算）", () => {
    expect(readFileSync("src/app/App.tsx", "utf8")).toContain("apiKey: effectiveApiKey(settings, devKey), settings, connect");
    expect(readFileSync("src/app/SessionView.tsx", "utf8")).toContain("cachedModelCapabilities(ai.settings.baseUrl, ai.settings.agentModel, ai.apiKey ?? ai.settings.apiKey)");
    expect(readFileSync("src/mentor/MentorView.tsx", "utf8")).toContain('cachedModelCapabilities(aiNow.settings.baseUrl, roleModel(aiNow.settings, "mentor"), aiNow.apiKey ?? aiNow.settings.apiKey)');
  });

  it("第三次複查 P3：模型清單回錯誤（503）時，即使內容帶了這個模型的資料也不採用、不快取，下一次再查", async () => {
    let gets = 0;
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) {
        gets++;
        return Response.json({ data: [{ id: "m", top_provider: { max_completion_tokens: 4096 } }] }, { status: gets === 1 ? 503 : 200 });
      }
      bodies.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
      return Response.json({ choices: [{ message: { content: "好" }, finish_reason: "stop" }] });
    });
    const cfg = { apiKey: "k", baseUrl: "https://x5.example/v1", maxTokens: 25000 };
    await chatCompletion(cfg, { model: "m", messages: [] });
    await chatCompletion(cfg, { model: "m", messages: [] });
    expect(bodies.map((b) => b.max_tokens)).toEqual([25000, 4096]);
    expect(gets).toBe(2);
  });

  it("第二次複查 P2：查模型能力不跟隨重新導向（帶著金鑰）", async () => {
    const seen: Array<RequestInit | undefined> = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      seen.push(init);
      return Response.json({ data: [] });
    });
    await modelCapabilities({ apiKey: "k", baseUrl: "https://x3.example/v1" }, "m");
    expect(seen[0]?.redirect).toBe("error");
  });

  it("第二次複查 P3：LLM Rerank 的回應被截斷：這一段算沒有分數（分數可能只寫了一半）", async () => {
    const { httpRerankScore } = await import("./rerank");
    vi.stubGlobal("fetch", async () => Response.json({ choices: [{ message: { content: "0.9" }, finish_reason: "length" }] }));
    expect(await httpRerankScore({ baseUrl: "http://127.0.0.1:1234/v1", model: "r" })("問", "段")).toBeNull();
    vi.stubGlobal("fetch", async () => Response.json({ choices: [{ message: { content: "0.9" }, finish_reason: "stop" }] }));
    expect(await httpRerankScore({ baseUrl: "http://127.0.0.1:1234/v1", model: "r" })("問", "段")).toBe(0.9);
  });

  it("第二次複查 P3：設定欄位的說明註明校稿、Rerank 用服務的預設", () => {
    expect(readFileSync("src/components/SettingsDialog.tsx", "utf8")).toContain("（另外填網址的 LLM 校稿、LLM Rerank 用那個服務的預設）");
  });

  it("複查：模型清單回 503、內容剛好帶空清單：不記成查不到，下一次再查", async () => {
    let gets = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/models")) {
        gets++;
        return Response.json({ data: [] }, { status: 503 });
      }
      return Response.json({ choices: [{ message: { content: "好" }, finish_reason: "stop" }] });
    });
    const cfg = { apiKey: "k", baseUrl: "https://u.example/v1", maxTokens: 25000 };
    await chatCompletion(cfg, { model: "x", messages: [] });
    await chatCompletion(cfg, { model: "x", messages: [] });
    expect(gets).toBe(2);
  });

  it("複查：設定剛好等於模型的輸出上限時被截斷：說明是模型每次最多只能寫這麼多（調高沒有用）", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      url.endsWith("/models") ? Response.json({ data: [{ id: "short", top_provider: { max_completion_tokens: 8192 } }] }) : Response.json({ choices: [{ message: { content: "寫到一半" }, finish_reason: "length" }] }),
    );
    const err = (await chatCompletion({ apiKey: "k", baseUrl: "https://v.example/v1", maxTokens: 8192 }, { model: "short", messages: [] }).catch((e: unknown) => e)) as Error;
    expect(err.message).toContain("這個模型每次最多只能寫這麼多");
    expect(err.message).not.toContain("調高「每次回應最多幾個 token」");
  });

  it("指定了 max_tokens（測試連線的 1）：不查模型清單", async () => {
    let gets = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/models")) gets++;
      return Response.json({ choices: [{ message: { content: "好" }, finish_reason: "stop" }] });
    });
    await chatCompletion({ apiKey: "k", baseUrl: "https://i.example/v1" }, { model: "m", messages: [], max_tokens: 1 });
    expect(gets).toBe(0);
  });

  it("被模型的輸出上限收小後被截斷：說明改成這個模型每次最多只能寫這麼多（調高設定沒有用）", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      url.endsWith("/models") ? Response.json({ data: [{ id: "short", context_length: 163840, top_provider: { max_completion_tokens: 8192 } }] }) : Response.json({ choices: [{ message: { content: "寫到一半" }, finish_reason: "length" }] }),
    );
    const err = (await chatCompletion({ apiKey: "k", baseUrl: "https://j.example/v1", maxTokens: 25000 }, { model: "short", messages: [] }).catch((e: unknown) => e)) as Error;
    expect(err.message).toContain("8,192");
    expect(err.message).toContain("這個模型每次最多只能寫這麼多");
    expect(err.message).not.toContain("調高「每次回應最多幾個 token」");
  });

  it("模型清單的輸出上限是 0、負數、null：當成沒寫（不會送出 0 或負數）", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ data: [{ id: "z", top_provider: { max_completion_tokens: 0 } }, { id: "n", top_provider: { max_completion_tokens: -5 } }, { id: "u", top_provider: { max_completion_tokens: null } }] }),
    );
    const cfg = { apiKey: "k", baseUrl: "https://l.example/v1" };
    for (const m of ["z", "n", "u"]) expect((await modelCapabilities(cfg, m))?.maxOutput, m).toBeUndefined();
  });

  it("輸出上限也算進實際的上限：outputTokens 取最小的", () => {
    expect(outputTokens(25000, 128000, 163840, 8192)).toBe(8192);
    expect(outputTokens(6000, 128000, 163840, 8192)).toBe(6000);
    expect(outputTokens(25000, 128000, undefined, 16384)).toBe(16384);
    expect(outputTokens(40000, 128000, 128000, 32768)).toBe(25600);
  });

  it("subagent P3：OpenRouter 格式的產圖遇到 402（沒有送 max_tokens）：不提調低「每次回應最多幾個 token」", async () => {
    const { generateImage } = await import("./openrouter");
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { code: 402, message: "Insufficient credits" } }), { status: 402 }));
    const err = (await generateImage({ apiKey: "k", baseUrl: "https://k.example/v1" }, "img", "a heart", [], "openrouter").catch((e: unknown) => e)) as LlmError;
    expect(err.message).toContain("餘額不夠（402）");
    expect(err.message).not.toContain("每次回應最多幾個 token");
  });

  it("OpenRouter 餘額付不起這麼大的上限（402）：說明餘額不夠，或把上限調低", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { code: 402, message: "This request requires more credits, or fewer max_tokens." } }), { status: 402 }));
    const err = (await chatCompletion({ apiKey: "k", baseUrl: "https://f.example/v1" }, { model: "m", messages: [] }).catch((e: unknown) => e)) as LlmError;
    expect(err.status).toBe(402);
    expect(err.message).toContain("餘額不夠");
    expect(err.message).toContain("調低「每次回應最多幾個 token」");
    expect(err.message).toContain("requires more credits");
  });
});

describe("複查 P2：LLM 校稿被截斷時不採用；不送上限（用服務的預設）", () => {
  it("subagent P2：校稿不送 max_tokens（送 25,000 時，vLLM 遇到上下文小的校稿模型會直接拒絕）", async () => {
    const { proofConfig } = await import("../lib/settings");
    const { httpProofread } = await import("./voiceServices");
    const cfg = proofConfig({ ...DEFAULT_SETTINGS, proofEnabled: true, proofUrl: "http://127.0.0.1:8080/v1", proofModel: "p", maxTokens: 12000 })!;
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
      return Response.json({ choices: [{ message: { content: "校好的字" }, finish_reason: "stop" }] });
    });
    expect(await httpProofread(cfg, "前後文", "校好的字")).toBe("校好的字");
    expect(bodies[0]).not.toHaveProperty("max_tokens");
  });

  it("校稿的回應被截斷（finish_reason: length）：丟出說明（呼叫的人改用原本的辨識結果），不拿前半段取代", async () => {
    const { httpProofread, VoiceServiceError } = await import("./voiceServices");
    vi.stubGlobal("fetch", async () => Response.json({ choices: [{ message: { content: "只有前半" }, finish_reason: "length" }] }));
    const err = await httpProofread({ baseUrl: "http://127.0.0.1:8080/v1", model: "p" }, "", "只有前半段後半段").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(VoiceServiceError);
    expect((err as Error).message).toBe("校稿模型的回應被截斷了（寫到服務的上限）");
  });

  it("截斷後改用原本的辨識結果並提示（attach/browser.ts 的 proofread 把 VoiceServiceError 轉成「校稿沒有完成」）", () => {
    const src = readFileSync("src/attach/browser.ts", "utf8");
    expect(src).toContain("const fail = (why: string): VoiceText => ({ text, notice: `校稿沒有完成（${why}），先用原本的辨識結果。` });");
    expect(src).toContain("return fail((e as Error).message);");
  });

  it("LLM Rerank 照舊不送 max_tokens（使用者先前要求用服務的預設值；回應被截斷只是那一段沒有分數）", () => {
    const src = readFileSync("src/agent/rerank.ts", "utf8");
    expect(src).toContain("body: JSON.stringify({ model: cfg.model, messages: rerankMessages(query, passage) }),");
  });
});

describe("所有的呼叫都用同一個設定", () => {
  it("程式裡不再各自寫死 max_tokens（只有測試連線的 1）", () => {
    const files = ["src/agent/loop.ts", "src/agent/summarize.ts", "src/app/figureAi.ts", "src/figure/refine.ts", "src/figure/relabel.ts", "src/pdf/transcribe.ts", "src/quick/objectives.ts", "src/session/assess.ts", "src/session/contentReview.ts", "src/session/coverage.ts", "src/session/quiz.ts", "src/session/redPenReview.ts"];
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/max_tokens\s*:/);
    expect(readFileSync("src/components/SettingsDialog.tsx", "utf8")).toContain("max_tokens: 1 }");
  });

  it("App 的連線帶上設定值與壓縮門檻（所有角色都從這裡拿連線）", () => {
    expect(readFileSync("src/app/App.tsx", "utf8")).toContain("llm: { apiKey, baseUrl: s.baseUrl, signal, guard, maxTokens: maxTokens(s), contextLimit: contextLimit(s) }");
  });

  it("家教：每一步照設定送；安排對話歷史時預留的空間是同一個數字（不再固定 6000）", async () => {
    const src = readFileSync("src/agent/loop.ts", "utf8");
    expect(src).not.toContain("OUTPUT_RESERVE = 6000");
    expect(src).toContain("const reserve = outputTokens(opts.llm.maxTokens, opts.llm.contextLimit, caps?.contextLength, caps?.maxOutput);");
    expect(src).toContain("Math.floor(limit / 2) - fixed - reserve");
    // 模型能力（上下文長度）要傳進去，預留的才會和實際送出的一樣
    expect(src).toContain("planHistory(opts, limit, fixedTokens(opts, startBoard), push, caps)");
  });
});

describe("設定頁", () => {
  it("「AI 行為」有「每次回應最多幾個 token」，在上下文壓縮門檻旁邊；打 500 離開欄位變 1000；儲存照修正後的值", async () => {
    const { default: SettingsDialog } = await import("../components/SettingsDialog");
    const onSave = vi.fn();
    localStorage.setItem("wb.settingsTab.v1", "behavior");
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(SettingsDialog, { settings: { ...DEFAULT_SETTINGS } as Settings, onSave, onClose: () => undefined })));
    const panel = document.getElementById("settings-panel-behavior")!;
    const labels = [...panel.querySelectorAll("label")];
    const at = labels.findIndex((l) => l.textContent?.trim().startsWith("每次回應最多幾個 token"));
    expect(at).toBeGreaterThan(-1);
    expect(labels[at - 1].textContent).toContain("上下文壓縮門檻");
    const input = labels[at].querySelector("input")!;
    expect([input.type, input.min, input.max, input.value]).toEqual(["number", "1000", "100000", "25000"]);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "500");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(input.value).toBe("1000");
    act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "儲存") as HTMLButtonElement).click());
    expect((onSave.mock.calls[0][0] as Settings).maxTokens).toBe(1000);
  });

  it("打了 200000 沒離開欄位就按儲存：存成 100000", async () => {
    const { default: SettingsDialog } = await import("../components/SettingsDialog");
    const onSave = vi.fn();
    localStorage.setItem("wb.settingsTab.v1", "behavior");
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(SettingsDialog, { settings: { ...DEFAULT_SETTINGS } as Settings, onSave, onClose: () => undefined })));
    const input = [...document.getElementById("settings-panel-behavior")!.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith("每次回應最多幾個 token"))!.querySelector("input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "200000");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "儲存") as HTMLButtonElement).click());
    expect((onSave.mock.calls[0][0] as Settings).maxTokens).toBe(100000);
  });
});
