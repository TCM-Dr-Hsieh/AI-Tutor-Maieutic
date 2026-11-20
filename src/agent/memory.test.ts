/** 長上下文壓縮（SPEC §12.8 第 2 階段）：對話歷史依預算放，放不下的分批併進摘要。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { runAgentTurn, MIN_KEPT_TURNS, SUMMARY_BATCH_TOKENS, type HistorySummary, type HistoryTurn, type MemoryOptions } from "./loop";
import { estimateTokens } from "./context";
import { makeSummarizer, turnsTranscript } from "./summarize";
import type { ChatMsg } from "./openrouter";
import type { WhiteboardHost } from "./tools";
import { Vfs } from "./vfs";
import { MemoryStore } from "../storage/memory";
import { writeText } from "../storage/fs";
import { readSummary, writeSummary } from "../session/summary";

/** 每一輪約 500 token（中文字一個算 1） */
const turns = (n: number, size = 240): HistoryTurn[] =>
  Array.from({ length: n }, (_, i) => ({ user: `問題${i + 1}：${"細".repeat(size)}`, mode: "chat", reply: `回答${i + 1}：${"胞".repeat(size)}`, actions: [], id: `a${i + 1}` }));

describe("長上下文壓縮", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** 回傳每次請求的訊息 */
  async function run(history: HistoryTurn[], memory: MemoryOptions | undefined, opts: { contextLimit?: number } = {}) {
    const bodies: ChatMsg[][] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith("/models")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        bodies.push((JSON.parse(String(init?.body)) as { messages: ChatMsg[] }).messages);
        const call = { id: "c1", type: "function", function: { name: "reply", arguments: JSON.stringify({ message: "好" }) } };
        return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [call] } }] }), { status: 200 });
      }),
    );
    const host = { getMarkdown: () => "", vfs: new Vfs([], 8000) } as unknown as WhiteboardHost;
    const res = await runAgentTurn({
      llm: { apiKey: "k", baseUrl: `https://example.invalid/${Math.random()}` },
      model: "m",
      protocol: "native",
      maxSteps: 2,
      context: { system: "系統", text: "講義", ack: "好", images: [] },
      history,
      mode: "chat",
      userText: "繼續",
      timeline: "",
      contextLimit: opts.contextLimit ?? 16000,
      memory,
      host,
    });
    return { res, text: JSON.stringify(bodies[0]) };
  }

  function memoryOf(summary: HistorySummary | null, summarizeImpl?: MemoryOptions["summarize"]) {
    const saved: HistorySummary[] = [];
    const summarize = vi.fn(summarizeImpl ?? (async (prev: string, ts: HistoryTurn[], first: number) => `摘要（之前：${prev || "無"}；第 ${first}～${first + ts.length - 1} 輪）`));
    return { memory: { summary, summarize, save: async (s: HistorySummary) => void saved.push(s) } as MemoryOptions, saved, summarize };
  }

  it("放不下時：最舊的一批併進摘要，最近幾輪留原文；摘要放在對話歷史前面", async () => {
    const { memory, saved, summarize } = memoryOf(null);
    const { res, text } = await run(turns(20), memory);
    // 預算 4000（門檻 16000 的一半扣掉固定部分與預留輸出，至少 4000）：降到 60% 以下，最近 4 輪約 2000
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(summarize.mock.calls[0][1]).toHaveLength(16);
    expect(summarize.mock.calls[0][2]).toBe(1);
    expect(saved).toEqual([{ upToId: "a16", turns: 16, text: "摘要（之前：無；第 1～16 輪）" }]);
    expect(text).toContain("【較早的對話摘要】（第 1～16 輪；原文在 /this/chat.md）");
    expect(text).not.toContain("問題16：");
    expect(text).toContain("問題17：");
    expect(text).toContain("第 1～16 輪的對話已摘要在前面");
    expect(text.indexOf("【較早的對話摘要】")).toBeLessThan(text.indexOf("問題17："));
    expect(res.trace.some((t) => t.title === "較早的 16 輪對話已併進摘要（共摘要了 16 輪）")).toBe(true);
  });

  it("已經有摘要：從摘要之後算；放得下就不再摘要", async () => {
    const { memory, summarize } = memoryOf({ upToId: "a16", turns: 16, text: "舊的摘要" });
    const { text } = await run(turns(20), memory);
    expect(summarize).not.toHaveBeenCalled();
    expect(text).toContain("【較早的對話摘要】（第 1～16 輪；原文在 /this/chat.md）\\n舊的摘要");
    expect(text).toContain("問題17：");
  });

  it("已經有摘要、後面又放不下：舊摘要＋新的一批 → 新摘要（滾動更新）", async () => {
    const { memory, saved, summarize } = memoryOf({ upToId: "a10", turns: 10, text: "舊的摘要" });
    await run(turns(20), memory);
    expect(summarize.mock.calls[0][0]).toBe("舊的摘要");
    expect(summarize.mock.calls[0][2]).toBe(11);
    expect(saved[0]).toMatchObject({ upToId: "a16", turns: 16, text: "摘要（之前：舊的摘要；第 11～16 輪）" });
  });

  it(`最近 ${MIN_KEPT_TURNS} 輪一定保留原文；摘要到的那一輪不在了就不用那份摘要`, async () => {
    const { memory, saved } = memoryOf({ upToId: "不存在", turns: 3, text: "舊的摘要" });
    // 每輪約 2000 token：5 輪超過預算，但最近 4 輪一定保留，所以只併掉第 1 輪
    const { text } = await run(turns(5, 1000), memory, { contextLimit: 8000 });
    expect(saved[0]).toMatchObject({ upToId: "a1", turns: 1, text: "摘要（之前：無；第 1～1 輪）" });
    expect(text).not.toContain("舊的摘要");
    for (const n of [2, 3, 4, 5]) expect(text).toContain(`問題${n}：`);
  });

  it("摘要失敗：只帶放得下的最近幾輪，步驟紀錄註明，不寫入摘要", async () => {
    const { memory, saved } = memoryOf(null, async () => {
      throw new Error("模型忙碌");
    });
    const { res, text } = await run(turns(20), memory);
    expect(saved).toEqual([]);
    expect(res.trace.some((t) => t.kind === "error" && t.title.includes("較早的對話摘要失敗"))).toBe(true);
    expect(text).not.toContain("【較早的對話摘要】");
    expect(text).toMatch(/上面只附了最近 \d+ 輪對話，更早還有 \d+ 輪/);
    expect(text).toContain("問題20：");
  });

  it("摘要時按了停止：整輪停止，不寫入摘要", async () => {
    const { memory, saved } = memoryOf(null, async () => {
      throw new DOMException("已停止", "AbortError");
    });
    await expect(run(turns(20), memory)).rejects.toMatchObject({ name: "AbortError" });
    expect(saved).toEqual([]);
  });

  it(`很長的舊對話第一次摘要：分批滾動（每批最多 ${SUMMARY_BATCH_TOKENS} token），每批成功就存檔`, async () => {
    const { memory, saved, summarize } = memoryOf(null);
    const { res, text } = await run(turns(200), memory);
    const calls = summarize.mock.calls;
    expect(calls.length).toBeGreaterThan(1);
    // 每批都不超過上限；依序接著（第一批從第 1 輪開始，下一批接在上一批後面），前一批的摘要傳給下一批
    let next = 1;
    calls.forEach(([prev, batch, first], i) => {
      expect(estimateTokens(turnsTranscript(batch, first))).toBeLessThanOrEqual(SUMMARY_BATCH_TOKENS);
      expect(first).toBe(next);
      next += batch.length;
      expect(prev).toBe(i ? saved[i - 1].text : "");
    });
    expect(saved).toHaveLength(calls.length);
    expect(saved.map((s) => s.turns)).toEqual(calls.map(([, b, f]) => f + b.length - 1));
    const last = saved[saved.length - 1];
    expect(text).toContain(`【較早的對話摘要】（第 1～${last.turns} 輪；原文在 /this/chat.md）`);
    expect(text).toContain("問題200：");
    expect(res.trace.some((t) => t.title === `較早的 ${last.turns} 輪對話已併進摘要（分 ${calls.length} 批，共摘要了 ${last.turns} 輪）`)).toBe(true);
  });

  it("分批摘要中途失敗：已經成功的那幾批保留，剩下的只帶放得下的最近幾輪", async () => {
    let n = 0;
    const { memory, saved } = memoryOf(null, async (_prev, ts, first) => {
      if (++n === 2) throw new Error("模型忙碌");
      return `第 ${first}～${first + ts.length - 1} 輪的摘要`;
    });
    const { res, text } = await run(turns(200), memory);
    expect(saved).toHaveLength(1);
    const done = saved[0].turns;
    expect(res.trace.some((t) => t.kind === "error" && t.title.includes(`（已併進 ${done} 輪）`))).toBe(true);
    expect(text).toContain(`【較早的對話摘要】（第 1～${done} 輪；原文在 /this/chat.md）`);
    expect(text).toMatch(new RegExp(`第 1～${done} 輪的對話已摘要在前面；之後還有 \\d+ 輪沒有附上`));
    expect(text).toContain("問題200：");
  });

  it("單一輪就超過上限的舊對話：送去摘要時只留開頭和結尾，每批都不超過上限，摘要照樣往前推進", async () => {
    const history = turns(30);
    history[0] = { ...history[0], user: `一整本講義：${"講".repeat(60_000)}` };
    const { memory, saved, summarize } = memoryOf(null);
    await run(history, memory);
    expect(saved.length).toBeGreaterThan(0);
    for (const [, batch, first] of summarize.mock.calls) expect(estimateTokens(turnsTranscript(batch, first))).toBeLessThanOrEqual(SUMMARY_BATCH_TOKENS);
    expect(summarize.mock.calls[0][1][0].user).toMatch(/中間省略約 \d+ 字；原文在 \/this\/chat\.md/);
  });
});

describe("摘要模型與存檔", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("送出舊摘要與這一批對話（含動作摘要）；沒有回傳內容時是錯誤", async () => {
    let body = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        body = String(init?.body);
        return new Response(JSON.stringify({ choices: [{ message: { content: "- 新摘要" } }] }), { status: 200 });
      }),
    );
    const sum = makeSummarizer({ apiKey: "k", baseUrl: "https://example.invalid/v1" }, "m");
    expect(await sum("舊的", [{ user: "什麼是細胞", mode: "teach", reply: "細胞是…", actions: ["讀 /course/ch01/s01/lecture.md 第 1–40 行"] }], 3)).toBe("- 新摘要");
    expect(body).toContain("舊的");
    expect(body).toContain("第 3 輪");
    expect(body).toContain("讀 /course/ch01/s01/lecture.md 第 1–40 行");
    expect(turnsTranscript([{ user: "q", mode: "chat", reply: "a", actions: [] }], 5)).toBe("第 5 輪\n學生〔chat〕：q\nAI：a");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "" } }] }), { status: 200 })),
    );
    await expect(sum("", [{ user: "q", mode: "chat", reply: "a", actions: [] }], 1)).rejects.toThrow("摘要模型沒有回傳內容");
  });

  it("summary.json：讀寫；停止後不寫入；內容不對時是 null", async () => {
    const store = new MemoryStore();
    expect(await readSummary(store, "d")).toBeNull();
    const s = { upToId: "a3", turns: 3, text: "摘要", updatedAt: "2026-11-19T00:00:00Z", model: "m" };
    await writeSummary(store, "d", s);
    expect(await readSummary(store, "d")).toEqual(s);
    await expect(
      writeSummary(store, "d", { ...s, text: "不該寫入" }, () => {
        throw new DOMException("已停止", "AbortError");
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect((await readSummary(store, "d"))?.text).toBe("摘要");
    await writeText(store, "e/summary.json", JSON.stringify({ foo: 1 }));
    expect(await readSummary(store, "e")).toBeNull();
  });

  it("summary.json 內容壞掉：備份後當成還沒有摘要（只備份一份）；暫時讀不出來時丟出錯誤", async () => {
    const store = new MemoryStore();
    await writeText(store, "f/summary.json", "{壞掉");
    expect(await readSummary(store, "f")).toBeNull();
    expect(await readSummary(store, "f")).toBeNull();
    const backups = (await store.list("f")).map((e) => e.name).filter((n) => n.startsWith("summary.json.corrupt-"));
    expect(backups).toHaveLength(1);
    expect(new TextDecoder().decode(await store.readBytes(`f/${backups[0]}`))).toBe("{壞掉");
    const flaky = new MemoryStore();
    await writeText(flaky, "g/summary.json", JSON.stringify({ upToId: "a1", turns: 1, text: "摘要" }));
    flaky.readBytes = async () => {
      throw new Error("磁碟忙碌");
    };
    await expect(readSummary(flaky, "g")).rejects.toThrow("磁碟忙碌");
  });
});
