/** LLM Rerank（SPEC §12.8，2026-11-24）：打分、並行、失敗與停止、語意搜尋的排序、設定、撤回同意。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { httpRerankScore, parseScore, RERANK_REVOKED, RERANK_SYSTEM, rerankMessages, rerankPassages, RerankUnavailable, type ScoreFn } from "./rerank";
import { normalize, type EmbedFn, type SemanticConfig } from "./semantic";
import { Vfs } from "./vfs";
import { TOOL_DEFS } from "./tools";
import { MemoryStore } from "../storage/memory";
import { DEFAULT_SETTINGS, rerankConcurrency, rerankConfig, rerankCount, semanticConfig, semanticTopK, type Settings } from "../lib/settings";
import { semanticSearch } from "../session/semanticIndex";
import { createChapter, writeIntro } from "../quick/store";
import { chapterMount } from "../quick/vfs";
import { httpEmbed } from "./semantic";
import { chatCompletion, REDIRECT_HINT } from "./openrouter";
import { guardedRerank, setCurrentSemantic } from "../session/indexJobs";
import { thisMount } from "../session/vfsMounts";
import type { Attachment } from "../attach/types";
import { writeJson } from "../storage/fs";

afterEach(() => {
  vi.unstubAllGlobals();
  setCurrentSemantic(undefined);
});

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("打分的回覆", () => {
  it("取第一個數字、限制在 0～1；thinking 模型的 <think> 先拿掉；沒有數字是 null", () => {
    expect(parseScore("0.7")).toBe(0.7);
    expect(parseScore("分數：0.85")).toBe(0.85);
    expect(parseScore(" 1 ")).toBe(1);
    expect(parseScore(".5")).toBe(0.5);
    expect(parseScore("85")).toBe(1);
    // 第一輪複查：負分帶符號讀（-0.65 算 0，不是 0.65）
    expect(parseScore("-0.65")).toBe(0);
    expect(parseScore("分數：−0.3")).toBe(0);
    expect(parseScore("<think>這段大概 0.9 分吧</think>0.3")).toBe(0.3);
    expect(parseScore("<think>想了很久 0.9 還沒想完")).toBeNull();
    expect(parseScore("無關")).toBeNull();
    expect(parseScore("")).toBeNull();
  });

  it("送出的內容：評分量表在 system，問題與資料在 user；量表是學習用的通用版", () => {
    const m = rerankMessages("光合作用的原料？", "二氧化碳和水");
    expect(m[0]).toEqual({ role: "system", content: RERANK_SYSTEM });
    expect(m[1].content).toContain("問題：光合作用的原料？");
    expect(m[1].content).toContain("資料：二氧化碳和水");
    expect(RERANK_SYSTEM).toMatch(/只輸出一個 0 到 1 的數字/);
    expect(RERANK_SYSTEM).not.toMatch(/中醫/);
  });
});

describe("HTTP 打分（OpenAI 相容的 /chat/completions）", () => {
  const reply = (content: string, status = 200) => new Response(JSON.stringify(status === 200 ? { choices: [{ message: { content } }] } : { error: { message: content } }), { status });

  it("不設溫度、不設 max_tokens；有金鑰才帶 Authorization；回覆轉成分數", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => (calls.push({ url, init }), reply("0.6")));
    expect(await httpRerankScore({ baseUrl: "http://127.0.0.1:1234/v1/", model: "m" })("問", "段")).toBe(0.6);
    expect(calls[0].url).toBe("http://127.0.0.1:1234/v1/chat/completions");
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
    expect(body.model).toBe("m");
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("max_tokens");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBeUndefined();
    await httpRerankScore({ baseUrl: "http://x/v1", model: "m", apiKey: "k" })("問", "段");
    expect((calls[1].init.headers as Record<string, string>).Authorization).toBe("Bearer k");
  });

  it("第一輪複查：不跟隨重新導向（同意的是這個網址）；向量服務也一樣", async () => {
    const calls: RequestInit[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      calls.push(init);
      // 照 redirect: "error" 的規格：遇到重新導向就丟出 TypeError
      if (init.redirect === "error") throw new TypeError("Failed to fetch (redirect)");
      return reply("1");
    });
    await expect(httpRerankScore({ baseUrl: "http://127.0.0.1:1234/v1", model: "m" })("問", "段")).rejects.toThrow(/網址會轉到別的地方時也不送/);
    expect(calls[0].redirect).toBe("error");
    await expect(httpEmbed({ baseUrl: "http://127.0.0.1:1234/v1", model: "e" })(["段"])).rejects.toThrow(/向量服務連不上/);
    expect(calls[1].redirect).toBe("error");
  });

  it("第二輪複查：家教、總導師等主要的 AI 請求（共用的 postJson）也不跟隨重新導向；連不上時說明要填最終網址並重新同意", async () => {
    const calls: RequestInit[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      // 送出對話前會先查一次模型清單：不算進來
      if (url.endsWith("/models")) return Response.json({ data: [] });
      calls.push(init);
      if (init.redirect === "error") throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ choices: [{ message: { content: "送到轉址後的網址了" } }] }));
    });
    await expect(chatCompletion({ apiKey: "k", baseUrl: "https://example.com/api/v1" }, { model: "m", messages: [{ role: "user", content: "白板內容" }] })).rejects.toThrow(REDIRECT_HINT);
    // 原本就會重試一次：兩次都不跟隨重新導向
    expect(calls.map((c) => c.redirect)).toEqual(["error", "error"]);
    expect(REDIRECT_HINT).toContain("最終 API 網址，並重新同意");
  });

  it("第一輪複查：讀回應內容時被中止（撤回同意、按了停止）：照樣丟出 AbortError，不當成沒有分數", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, status: 200, json: async () => Promise.reject(new DOMException("aborted", "AbortError")) }) as unknown as Response);
    await expect(httpRerankScore({ baseUrl: "http://x/v1", model: "m" })("問", "段")).rejects.toMatchObject({ name: "AbortError" });
    await expect(httpEmbed({ baseUrl: "http://x/v1", model: "e" })(["段"])).rejects.toMatchObject({ name: "AbortError" });
    // 回應不是 JSON（不是被中止）：照舊當成沒有內容
    vi.stubGlobal("fetch", async () => new Response("not json", { status: 200 }));
    expect(await httpRerankScore({ baseUrl: "http://x/v1", model: "m" })("問", "段")).toBeNull();
  });

  it("連不上、400／401／403／404：整個不能做；429、5xx：這一段算失敗（null）；設定已經變更：不送", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(httpRerankScore({ baseUrl: "http://127.0.0.1:1234/v1", model: "m" })("問", "段")).rejects.toThrow(/Rerank 服務連不上/);
    for (const status of [400, 401, 403, 404]) {
      vi.stubGlobal("fetch", async () => reply("model not found", status));
      await expect(httpRerankScore({ baseUrl: "http://x/v1", model: "m" })("問", "段")).rejects.toBeInstanceOf(RerankUnavailable);
    }
    for (const status of [429, 500, 503]) {
      vi.stubGlobal("fetch", async () => reply("busy", status));
      expect(await httpRerankScore({ baseUrl: "http://x/v1", model: "m" })("問", "段")).toBeNull();
    }
    const fetch = vi.fn(async () => reply("1"));
    vi.stubGlobal("fetch", fetch);
    await expect(httpRerankScore({ baseUrl: "http://x/v1", model: "m" }, () => false)("問", "段")).rejects.toThrow(RERANK_REVOKED);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("替每一段打分（並行）", () => {
  it("結果照原本的順序；同時送出的不超過並行數；失敗的算一段", async () => {
    let inFlight = 0;
    let peak = 0;
    const score: ScoreFn = async (_q, p) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await tick(Number(p.split(":")[1]));
      inFlight--;
      if (p.startsWith("壞")) throw new Error("壞了");
      if (p.startsWith("空")) return null;
      return Number(p.split(":")[0]);
    };
    const passages = ["0.1:30", "0.9:5", "壞:10", "0.5:1", "空:20", "0.7:15"];
    const r = await rerankPassages("問", passages, score, { concurrency: 3 });
    expect(r.scores).toEqual([0.1, 0.9, null, 0.5, null, 0.7]);
    expect(r.failed).toBe(2);
    expect(r.concurrency).toBe(3);
    expect(peak).toBe(3);
    // 預設 1：一段一段送；並行數不超過段數
    peak = 0;
    expect((await rerankPassages("問", passages.slice(0, 2), score, { concurrency: 1 })).concurrency).toBe(1);
    expect(peak).toBe(1);
    expect((await rerankPassages("問", passages.slice(0, 2), score, { concurrency: 8 })).concurrency).toBe(2);
  });

  it("整個不能做：後面的不再送，丟出那個錯誤；按了停止：還沒送出的不送，丟出 AbortError", async () => {
    let calls = 0;
    const down: ScoreFn = async () => {
      calls++;
      throw new RerankUnavailable("Rerank 服務連不上");
    };
    await expect(rerankPassages("問", Array(10).fill("段"), down, { concurrency: 2 })).rejects.toBeInstanceOf(RerankUnavailable);
    expect(calls).toBe(2);
    const stop = new AbortController();
    calls = 0;
    const slow: ScoreFn = async () => {
      calls++;
      if (calls === 2) stop.abort();
      await tick(1);
      return 0.5;
    };
    await expect(rerankPassages("問", Array(10).fill("段"), slow, { concurrency: 1, signal: stop.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(2);
  });
});

/** 假的向量模型：字元雙字組雜湊（字面相近的比較像） */
const fakeEmbed: EmbedFn = async (inputs) =>
  inputs.map((t) => {
    const v = new Array<number>(64).fill(0);
    for (let i = 0; i + 1 < t.length; i++) v[(t.charCodeAt(i) * 31 + t.charCodeAt(i + 1)) % 64] += 1;
    return normalize(v);
  });

describe("語意搜尋的排序", () => {
  /** 6 個附件，各一段；照向量相似度排是 細胞1 > 細胞2 > … */
  async function setup() {
    const store = new MemoryStore();
    const texts = ["細胞細胞細胞細胞 甲", "細胞細胞細胞 乙", "細胞細胞 丙", "細胞 丁", "粒線體 戊", "葉綠體 己"];
    const files: Attachment[] = texts.map((t, i) => ({ id: `f${i}`, name: `${i}.txt`, kind: "text", mime: "text/plain", size: 1, path: `attachments/f${i}.txt`, textPath: `attachments/f${i}.json`, parts: 1, chars: t.length }));
    for (const [i, t] of texts.entries()) await writeJson(store, `s/attachments/f${i}.json`, { format: "text", parts: [{ title: "全文", text: t }], images: [] });
    const vfs = new Vfs([thisMount({ store, dir: "s", chat: () => [], assistant: "家教", attachments: () => files })], 8000);
    return { store, vfs };
  }
  const cfg = (rerank?: Partial<NonNullable<SemanticConfig["rerank"]>>): SemanticConfig => ({
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "fake",
    chunkChars: 200,
    overlapChars: 0,
    topK: 2,
    queryPrefix: "INSTRUCT: ",
    ...(rerank ? { rerank: { baseUrl: "http://127.0.0.1:1234/v1", model: "r", count: 4, concurrency: 1, ...rerank } } : {}),
  });
  const order = (content: string) => [...content.matchAll(/^\[\d+\] \S+\/(\d)\.txt/gm)].map((m) => Number(m[1]));

  it("沒有開 Rerank：照向量相似度取匯入片段數量段", async () => {
    const { store, vfs } = await setup();
    const r = await semanticSearch(store, vfs, { query: "細胞細胞細胞細胞" }, cfg(), fakeEmbed);
    expect(order(r.content)).toEqual([0, 1]);
    expect(r.content).not.toContain("Rerank");
    // 沒有 Rerank 設定時，給了打分函式也不做
    const score = vi.fn(async () => 1);
    await semanticSearch(store, vfs, { query: "細胞細胞細胞細胞" }, cfg(), fakeEmbed, undefined, undefined, score);
    expect(score).not.toHaveBeenCalled();
  });

  it("開了 Rerank：先取 Rerank 數量段打分（問題不加查詢前綴），取分數最高的匯入片段數量段；同分照相似度；附上兩個分數", async () => {
    const { store, vfs } = await setup();
    const seen: Array<{ q: string; p: string }> = [];
    const score: ScoreFn = async (q, p) => {
      seen.push({ q, p });
      return p.includes("丁") || p.includes("丙") ? 0.8 : p.includes("甲") ? 0.2 : 0.5;
    };
    const r = await semanticSearch(store, vfs, { query: "細胞細胞細胞細胞" }, cfg({}), fakeEmbed, undefined, undefined, score);
    expect(seen).toHaveLength(4);
    expect(seen.every((x) => x.q === "細胞細胞細胞細胞")).toBe(true);
    // 丙、丁同分：丙的相似度比較高
    expect(order(r.content)).toEqual([2, 3]);
    expect(r.content).toMatch(/\[1\] \/this\/attachments\/2\.txt 第 1–2 行（Rerank 0\.80，相似度 [\d.]+）/);
    expect(r.content).toContain("Rerank 4 段後分數最高的 2 段");
    expect(r.summary).toMatch(/^語意搜尋「細胞細胞細胞細胞」：Rerank 4 段，[\d.]+ 秒（並行 1，失敗 0 段）$/);
  });

  it("全部沒拿到分數、服務連不上：照向量相似度，開頭註明；這一次照樣成功", async () => {
    const { store, vfs } = await setup();
    const none: ScoreFn = async () => null;
    let r = await semanticSearch(store, vfs, { query: "細胞細胞細胞細胞" }, cfg({}), fakeEmbed, undefined, undefined, none);
    expect(r.ok).toBe(true);
    expect(order(r.content)).toEqual([0, 1]);
    expect(r.content).toMatch(/^（Rerank 全部 4 段都沒有拿到分數，這次照向量相似度）/);
    expect(r.summary).toContain("失敗 4 段");
    const down: ScoreFn = async () => {
      throw new RerankUnavailable("Rerank 服務連不上（http://127.0.0.1:1234/v1；LM Studio 有開嗎？）");
    };
    r = await semanticSearch(store, vfs, { query: "細胞細胞細胞細胞" }, cfg({}), fakeEmbed, undefined, undefined, down);
    expect(r.ok).toBe(true);
    expect(order(r.content)).toEqual([0, 1]);
    expect(r.content).toMatch(/^（Rerank 服務連不上（.+），這次照向量相似度）/);
    expect(r.summary).toContain("Rerank 沒有做");
  });

  it("沒有內容的檔案（只有一行說明，例如空的對話紀錄）不進語意搜尋", async () => {
    const { store, vfs } = await setup();
    const seen: string[] = [];
    const score: ScoreFn = async (_q, p) => (seen.push(p), 0.5);
    const r = await semanticSearch(store, vfs, { query: "這個對話還沒有訊息" }, cfg({ count: 10 }), fakeEmbed, undefined, undefined, score);
    expect(r.content).not.toContain("/this/chat.md");
    expect(seen.some((p) => p.includes("還沒有訊息"))).toBe(false);
  });

  it("第一輪複查：使用者寫的一行全形括號內容照樣搜得到（只有掛載標記的空白說明才不搜）", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store, "細胞");
    await writeIntro(store, c.id, "（繳交期限是 9 月 12 日）");
    const vfs = new Vfs([chapterMount({ store, chapter: c, records: async () => [] })], 8000);
    const r = await semanticSearch(store, vfs, { query: "繳交期限" }, cfg(), fakeEmbed);
    expect(r.content).toContain("/chapter/intro.md");
    expect(r.content).toContain("（繳交期限是 9 月 12 日）");
    // 沒寫課程簡介：讀得到說明，但不進語意搜尋
    await writeIntro(store, c.id, "");
    const empty = new Vfs([chapterMount({ store, chapter: c, records: async () => [] })], 8000);
    expect((await empty.read({ path: "/chapter/intro.md" })).content).toContain("（沒有寫課程簡介）");
    expect((await semanticSearch(store, empty, { query: "課程簡介" }, cfg(), fakeEmbed)).content).toContain("沒有可以語意搜尋的文字");
  });

  it("有一部分失敗：失敗的算 0 分", async () => {
    const { store, vfs } = await setup();
    const score: ScoreFn = async (_q, p) => (p.includes("甲") ? null : p.includes("乙") ? 0.1 : 0.3);
    const r = await semanticSearch(store, vfs, { query: "細胞細胞細胞細胞" }, cfg({ count: 3 }), fakeEmbed, undefined, undefined, score);
    expect(order(r.content)).toEqual([2, 1]);
    expect(r.summary).toContain("失敗 1 段");
  });

  it("按了停止：整輪停下來（丟出 AbortError），不改照向量相似度", async () => {
    const { store, vfs } = await setup();
    const stop = new AbortController();
    const score: ScoreFn = async () => (stop.abort(), 0.5);
    await expect(semanticSearch(store, vfs, { query: "細胞" }, cfg({}), fakeEmbed, stop.signal, undefined, score)).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("設定", () => {
  const s = (over: Partial<Settings>): Settings => ({ ...DEFAULT_SETTINGS, semanticEnabled: true, semanticModel: "e", ...over });

  it("預設關閉；開啟、有模型、本機或已同意才有；外部服務換網址要重新同意", () => {
    expect(DEFAULT_SETTINGS.rerankEnabled).toBe(false);
    expect(DEFAULT_SETTINGS.rerankUrl).toBe("http://127.0.0.1:1234/v1");
    expect(DEFAULT_SETTINGS.rerankModel).toBe("");
    expect(DEFAULT_SETTINGS.rerankCount).toBe(30);
    expect(DEFAULT_SETTINGS.rerankConcurrency).toBe(1);
    expect(rerankConfig(s({}))).toBeNull();
    expect(rerankConfig(s({ rerankEnabled: true }))).toBeNull();
    expect(rerankConfig(s({ rerankEnabled: true, rerankModel: "r" }))).toEqual({ baseUrl: "http://127.0.0.1:1234/v1", model: "r", count: 30, concurrency: 1 });
    expect(rerankConfig(s({ rerankEnabled: true, rerankModel: "r", rerankUrl: "https://x.ai/v1" }))).toBeNull();
    expect(rerankConfig(s({ rerankEnabled: true, rerankModel: "r", rerankUrl: "https://x.ai/v1", rerankConsentUrl: "https://x.ai/v1", rerankKey: "k" }))?.apiKey).toBe("k");
    expect(rerankConfig(s({ rerankEnabled: true, rerankModel: "r", rerankUrl: "https://y.ai/v1", rerankConsentUrl: "https://x.ai/v1" }))).toBeNull();
    expect(semanticConfig(s({ rerankEnabled: true, rerankModel: "r" }))?.rerank?.model).toBe("r");
    expect(semanticConfig(s({}))).not.toHaveProperty("rerank");
    // 語意搜尋關閉：Rerank 也沒有
    expect(semanticConfig(s({ semanticEnabled: false, rerankEnabled: true, rerankModel: "r" }))).toBeNull();
  });

  it("Rerank 數量至少匯入片段數量 + 1、最多 100；並行數 1～20；匯入片段數量 1～50", () => {
    expect(rerankCount({ rerankCount: 5, semanticTopK: 10 })).toBe(11);
    expect(rerankCount({ rerankCount: 10, semanticTopK: 10 })).toBe(11);
    expect(rerankCount({ rerankCount: 30, semanticTopK: 10 })).toBe(30);
    expect(rerankCount({ rerankCount: 500, semanticTopK: 10 })).toBe(100);
    expect(rerankCount({ rerankCount: Number.NaN, semanticTopK: 10 })).toBe(30);
    expect(rerankConcurrency({ rerankConcurrency: 0 })).toBe(1);
    expect(rerankConcurrency({ rerankConcurrency: 99 })).toBe(20);
    expect(semanticTopK({ semanticTopK: 80 })).toBe(50);
    expect(semanticConfig(s({ rerankEnabled: true, rerankModel: "r", semanticTopK: 20, rerankCount: 15 }))?.rerank?.count).toBe(21);
  });

  it("semantic_search 的說明：query 要自己看得懂，不要用代名詞", () => {
    const d = TOOL_DEFS.semantic_search.function;
    expect(d.description).toMatch(/要自己看得懂：把對話裡指的東西寫出來，不要用「它」「這個」/);
    expect(d.description).toContain("Rerank 分數");
  });
});

describe("撤回同意、換了服務：進行中的 Rerank 停下來", () => {
  const base = (rerank: Partial<NonNullable<SemanticConfig["rerank"]>> = {}): SemanticConfig => ({
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "e",
    chunkChars: 500,
    overlapChars: 100,
    topK: 10,
    queryPrefix: "",
    rerank: { baseUrl: "http://127.0.0.1:1234/v1", model: "r", count: 30, concurrency: 1, ...rerank },
  });

  it("設定變了（關閉 Rerank、換模型）：之後的打分不送，丟出「設定已經變更」；只改數量、並行數不算", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "0.5" } }] })));
    vi.stubGlobal("fetch", fetch);
    setCurrentSemantic(base());
    const score = guardedRerank(base())!;
    expect(await score("問", "段")).toBe(0.5);
    setCurrentSemantic(base({ count: 50, concurrency: 4 }));
    expect(await score("問", "段")).toBe(0.5);
    setCurrentSemantic(base({ model: "別的" }));
    await expect(score("問", "段")).rejects.toThrow(RERANK_REVOKED);
    expect(fetch).toHaveBeenCalledTimes(2);
    // 換回原本的模型：是新的版本，之前建立的照樣不送
    setCurrentSemantic(base());
    await expect(score("問", "段")).rejects.toThrow(RERANK_REVOKED);
    const { rerank: _r, ...noRerank } = base();
    expect(guardedRerank(noRerank)).toBeUndefined();
  });

  it("第一輪複查：讀最後一段的回應時撤回：整個 Rerank 不算，語意搜尋改照向量相似度（不採用前面的分數）", async () => {
    const store = new MemoryStore();
    const texts = ["細胞細胞細胞 甲", "細胞細胞 乙", "細胞 丙"];
    const files: Attachment[] = texts.map((t, i) => ({ id: `f${i}`, name: `${i}.txt`, kind: "text", mime: "text/plain", size: 1, path: `attachments/f${i}.txt`, textPath: `attachments/f${i}.json`, parts: 1, chars: t.length }));
    for (const [i, t] of texts.entries()) await writeJson(store, `s/attachments/f${i}.json`, { format: "text", parts: [{ title: "全文", text: t }], images: [] });
    const vfs = new Vfs([thisMount({ store, dir: "s", chat: () => [], assistant: "家教", attachments: () => files })], 8000);
    let n = 0;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      n++;
      // 前兩段：最後一名給高分；第三段：讀回應內容時撤回同意
      if (n < 3) return new Response(JSON.stringify({ choices: [{ message: { content: n === 2 ? "1" : "0" } }] }));
      return {
        ok: true,
        status: 200,
        json: () =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
            setCurrentSemantic(null);
          }),
      } as unknown as Response;
    });
    const sem = { ...base({ count: 3 }), topK: 2 };
    setCurrentSemantic(sem);
    const r = await semanticSearch(store, vfs, { query: "細胞細胞細胞" }, sem, fakeEmbed, undefined, undefined, guardedRerank(sem));
    expect(r.ok).toBe(true);
    expect(r.content).toMatch(/^（Rerank 的設定已經變更（或撤回了同意），已停止送出資料，這次照向量相似度）/);
    expect(r.content).not.toContain("Rerank 1.00");
    expect([...r.content.matchAll(/^\[\d+\] \S+\/(\d)\.txt/gm)].map((m) => Number(m[1]))).toEqual([0, 1]);
  });

  it("送到一半時撤回：請求立刻中止", async () => {
    let aborted = false;
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => ((aborted = true), reject(new DOMException("aborted", "AbortError"))))));
    setCurrentSemantic(base());
    const pending = guardedRerank(base())!("問", "段");
    await tick();
    setCurrentSemantic(null);
    await expect(pending).rejects.toThrow(RERANK_REVOKED);
    expect(aborted).toBe(true);
  });
});
