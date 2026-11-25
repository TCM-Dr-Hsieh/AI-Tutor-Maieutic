/** 手動壓縮上下文與上下文用量（SPEC §12.8，2026-11-25）。自動壓縮的行為照舊（同一套併進摘要的流程）。 */
import { describe, expect, it, vi } from "vitest";
import { compactableTurns, compactHistory, historyUsage, MIN_KEPT_TURNS, type HistorySummary, type HistoryTurn, type MemoryOptions } from "./loop";
import { estimateTokens } from "./context";

const turn = (i: number, id: string | undefined = `a${i}`): HistoryTurn => ({ user: `第 ${i} 輪的問題`, mode: "chat", reply: `第 ${i} 輪的回覆`, actions: [], id });
const turns = (n: number) => Array.from({ length: n }, (_, i) => turn(i + 1));
const llm = { apiKey: "k", baseUrl: "https://x" };

function memory(summary: HistorySummary | null = null, summarize?: MemoryOptions["summarize"]) {
  const saved: HistorySummary[] = [];
  const m: MemoryOptions = {
    summary,
    summarize: summarize ?? vi.fn(async (prev: string, batch: HistoryTurn[], first: number) => `${prev ? `${prev}＋` : ""}第 ${first}～${first + batch.length - 1} 輪的摘要`),
    save: vi.fn(async (s: HistorySummary) => {
      saved.push(s);
    }),
  };
  return { m, saved };
}

describe("手動壓縮：最近 4 輪以外全部併進摘要", () => {
  it("10 輪：前 6 輪併進摘要，最近 4 輪保留原文", async () => {
    const { m, saved } = memory();
    const r = await compactHistory(turns(10), m, llm);
    expect(r).toEqual({ folded: 6, summary: { upToId: "a6", turns: 6, text: "第 1～6 輪的摘要" }, remaining: 4 });
    expect(saved).toEqual([{ upToId: "a6", turns: 6, text: "第 1～6 輪的摘要" }]);
    expect(MIN_KEPT_TURNS).toBe(4);
  });

  it("已經有摘要：接著摘要之後、最近 4 輪以外的部分（滾動更新）", async () => {
    const { m, saved } = memory({ upToId: "a3", turns: 3, text: "舊摘要" });
    const r = await compactHistory(turns(10), m, llm);
    expect(r.folded).toBe(3);
    expect(saved[0]).toEqual({ upToId: "a6", turns: 6, text: "舊摘要＋第 4～6 輪的摘要" });
  });

  it("沒東西可壓（不到 5 輪、或最近 4 輪以外都已經摘要過）：不送請求", async () => {
    const a = memory();
    expect(await compactHistory(turns(4), a.m, llm)).toEqual({ folded: 0, summary: null, remaining: 4 });
    const b = memory({ upToId: "a6", turns: 6, text: "x" });
    expect((await compactHistory(turns(10), b.m, llm)).folded).toBe(0);
    expect(a.m.summarize).not.toHaveBeenCalled();
    expect(b.m.summarize).not.toHaveBeenCalled();
  });

  it("很長的對話分批滾動（每批成功就存檔）", async () => {
    const long = Array.from({ length: 12 }, (_, i) => ({ ...turn(i + 1), reply: "長".repeat(9000) }));
    const { m, saved } = memory();
    const r = await compactHistory(long, m, llm);
    expect(r.folded).toBe(8);
    expect(saved.length).toBeGreaterThan(1);
    expect(saved[saved.length - 1].upToId).toBe("a8");
  });

  it("摘要失敗：丟出說明（已經併進的批次保留）；按了停止照樣是 AbortError", async () => {
    const long = Array.from({ length: 12 }, (_, i) => ({ ...turn(i + 1), reply: "長".repeat(9000) }));
    let n = 0;
    const fail = memory(null, async (_p, batch, first) => {
      if (n++ > 0) throw new Error("服務錯誤");
      return `第 ${first}～${first + batch.length - 1} 輪`;
    });
    await expect(compactHistory(long, fail.m, llm)).rejects.toThrow(/^壓縮失敗（已併進 \d+ 輪）：服務錯誤$/);
    expect(fail.saved).toHaveLength(1);
    const stop = memory(null, async () => Promise.reject(new DOMException("已停止", "AbortError")));
    await expect(compactHistory(turns(10), stop.m, llm)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("沒有 id 的舊輪次摘要不了：從那裡停", () => {
    const h = [turn(1), turn(2), { ...turn(3), id: undefined }, ...turns(9).slice(3)];
    expect(compactableTurns(h, null)).toBe(2);
    expect(compactableTurns(turns(10), null)).toBe(6);
    expect(compactableTurns(turns(4), null)).toBe(0);
  });
});

describe("上下文用量：摘要＋還留著原文的輪次", () => {
  it("有摘要時只算摘要之後的輪次；摘要到的那一輪不在了就當作沒有摘要", () => {
    const s: HistorySummary = { upToId: "a6", turns: 6, text: "摘要的內容" };
    const u = historyUsage(turns(10), s);
    expect(u.keptTurns).toBe(4);
    expect(u.summary).toBe(estimateTokens("摘要的內容") + 40);
    expect(u.history).toBeGreaterThan(0);
    const all = historyUsage(turns(10), null);
    expect(all.keptTurns).toBe(10);
    expect(all.history).toBeGreaterThan(u.history);
    expect(historyUsage(turns(3), { upToId: "不在了", turns: 9, text: "x" })).toMatchObject({ summary: 0, keptTurns: 3 });
  });
});
