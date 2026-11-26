import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditSource, LineBlame } from "../lib/history";
import {
  boardHash,
  checkProposals,
  commitReview,
  emptyAnnotations,
  hasReviewableLines,
  locateActive,
  locateQuote,
  marksForPrompt,
  needsReview,
  normalizeAnnotations,
  parseProposals,
  relocate,
  setMarkStatus,
  summaryText,
  type Annotations,
  type MarkProposal,
  type RedPenMark,
} from "./annotations";
import { runRedPenReview } from "./redPenReview";

let n = 0;
const newId = () => `rp-${++n}`;
const opts = (extra: Partial<Parameters<typeof checkProposals>[3]> = {}) => ({ runId: "run-1", now: "2026-11-18T10:00:00Z", dismissed: [], newId, ...extra });
const prop = (p: Partial<MarkProposal>): MarkProposal => ({ type: "cross", quote: "", line: 1, comment: "說明", ...p });
const mark = (p: Partial<RedPenMark>): RedPenMark => ({
  id: p.id ?? newId(),
  type: "cross",
  severity: "major",
  quote: "",
  line: 1,
  comment: "說明",
  suggestion: null,
  by: "agent",
  runId: "run-0",
  createdAt: "2026-11-18T09:00:00Z",
  status: "active",
  ...p,
});

describe("定位（原文片段）", () => {
  const text = "負數乘負數等於負數\n第二行\n再說一次：負數乘負數等於負數";
  it("有多處時選最接近原本行號的那一處", () => {
    expect(locateQuote(text, "負數乘負數", 1)).toMatchObject({ line: 1, from: 0 });
    expect(locateQuote(text, "負數乘負數", 3)?.line).toBe(3);
  });
  it("忽略空白也找得到，但不跨行", () => {
    const loc = locateQuote("速度 v = 3 m/s\n下一行", "v=3m/s", 1);
    expect(loc && "速度 v = 3 m/s".slice(loc.from, loc.to)).toBe("v = 3 m/s");
    expect(locateQuote("第一行尾\n第二行頭", "尾第二", 1)).toBeNull();
    expect(locateQuote(text, "跨\n行", 1)).toBeNull();
  });
  it("白板改了：找不到 → 已修改；改回來 → 恢復", () => {
    const a: Annotations = { version: 1, marks: [mark({ quote: "第二行", line: 2 })], runs: [] };
    const changed = relocate(a, "負數\n改過了");
    expect(changed.marks[0].status).toBe("changed");
    const back = relocate(changed, "新的第一行\n負數\n第二行");
    expect(back.marks[0]).toMatchObject({ status: "active", line: 3 });
    expect(relocate(back, "新的第一行\n負數\n第二行")).toBe(back); // 沒變就不產生新物件
  });
  it("已略過、已取代的不重新定位、也不顯示", () => {
    const a: Annotations = { version: 1, marks: [mark({ quote: "第二行", status: "dismissed" }), mark({ quote: "第二行", status: "replaced" })], runs: [] };
    expect(relocate(a, "x")).toBe(a);
    expect(locateActive(a, text)).toEqual([]);
  });
});

describe("檢查批改員的提議", () => {
  const text = "# 正負數\n負數乘負數等於負數\nAI 寫的說明\n溫度下降 3 度記為 -3";
  const sources: EditSource[] = ["typing", "typing", "agent", "paste"];
  it("四種結果：added、duplicate、not_found、invalid", () => {
    const r = checkProposals(
      [
        prop({ quote: "負數乘負數等於負數", line: 2 }),
        prop({ quote: "負數乘負數等於負數", line: 2 }),
        prop({ quote: "這句話不存在", line: 2 }),
        prop({ quote: "AI 寫的說明", line: 3 }),
        prop({ type: "wavy", quote: "負數", line: 2 }),
        prop({ type: "underline", quote: "溫度下降 3 度", line: 4, comment: "貼上的行也批改" }),
      ],
      text,
      sources,
      opts(),
    );
    expect(r.map((x) => x.result)).toEqual(["added", "duplicate", "not_found", "invalid", "invalid", "added"]);
    expect(r[3].reason).toContain("AI 寫的");
  });
  it("cross 預設重大、strike 預設小錯；其他類型沒有嚴重程度", () => {
    const r = checkProposals(
      [prop({ quote: "負數乘負數", line: 2 }), prop({ type: "strike", quote: "等於負數", line: 2 }), prop({ type: "check", quote: "-3", line: 4, comment: "", severity: "major" })],
      text,
      sources,
      opts(),
    );
    expect(r.map((x) => x.mark?.severity)).toEqual(["major", "minor", undefined]);
  });
  it("最多 8 個標記、✓ 最多 3 個", () => {
    const long = Array.from({ length: 12 }, (_, i) => `第${i}句`).join("\n");
    const ps = Array.from({ length: 12 }, (_, i) => prop({ type: i < 5 ? "check" : "comment", quote: `第${i}句`, line: i + 1, comment: "c" }));
    const r = checkProposals(ps, long, Array(12).fill("typing"), opts());
    const added = r.filter((x) => x.result === "added").map((x) => x.mark!);
    expect(added.filter((m) => m.type === "check")).toHaveLength(3);
    expect(added).toHaveLength(8);
  });
  it("學生略過的同樣標記不再標；quote 存的是白板上的原文", () => {
    const dismissed = [mark({ quote: "負數乘負數等於負數", status: "dismissed" })];
    const r = checkProposals([prop({ quote: "負數乘負數等於負數", line: 2 }), prop({ type: "comment", quote: "溫度下降3度", line: 4 })], text, sources, opts({ dismissed }));
    expect(r[0]).toMatchObject({ result: "duplicate", reason: "學生已經略過同樣的標記" });
    expect(r[1].mark?.quote).toBe("溫度下降 3 度");
  });
  it("suggest：去掉模型重複寫的「可以補」開頭", () => {
    const r = checkProposals([prop({ type: "suggest", quote: "負數乘負數", line: 2, suggestion: "可以補上：負×正的情形" })], text, sources, opts());
    expect(r[0].mark?.suggestion).toBe("負×正的情形");
  });
  it("缺少 comment、跨行、太長都是 invalid", () => {
    const r = checkProposals([prop({ comment: "", quote: "負數" }), prop({ quote: "a\nb" }), prop({ quote: "長".repeat(200) })], text, sources, opts());
    expect(r.every((x) => x.result === "invalid")).toBe(true);
  });
  it("JSON 格式：沒有 marks 陣列就丟出錯誤", () => {
    expect(() => parseProposals({})).toThrow();
    expect(parseProposals({ marks: [{ type: "CROSS", quote: "x", line: "3", comment: " c ", suggestion: "" }] })).toEqual([
      { type: "cross", severity: undefined, quote: "x", line: 3, comment: "c", suggestion: null },
    ]);
  });
});

describe("一次批改的結果", () => {
  it("新的批改取代上一次還有效（含已修改）的標記；略過的保留", () => {
    const a: Annotations = {
      version: 1,
      marks: [mark({ id: "a", status: "active" }), mark({ id: "b", status: "changed" }), mark({ id: "c", status: "dismissed" })],
      runs: [],
    };
    const next = commitReview(a, [mark({ id: "d", runId: "run-2" })], { id: "run-2", time: "t", trigger: "button", model: "m", boardHash: boardHash("x"), added: 1 });
    expect(next.marks.map((m) => `${m.id}:${m.status}`)).toEqual(["a:replaced", "b:replaced", "c:dismissed", "d:active"]);
    expect(needsReview(next, "x")).toBe(false);
    expect(needsReview(next, "y")).toBe(true);
    expect(needsReview(emptyAnnotations(), "x")).toBe(true);
  });
  it("略過與恢復", () => {
    const a: Annotations = { version: 1, marks: [mark({ id: "a" })], runs: [] };
    expect(setMarkStatus(a, "a", "dismissed").marks[0].status).toBe("dismissed");
  });
  it("摘要與給 AI 看的清單", () => {
    const marks = [mark({ type: "cross", severity: "major" }), mark({ type: "cross", severity: "minor" }), mark({ type: "check", severity: undefined }), mark({ type: "underline", severity: undefined })];
    expect(summaryText(marks)).toBe("批改了 4 處：✗ 2（重大 1）、注意 1、✓ 1");
    expect(summaryText([])).toContain("沒有發現問題");
    const a: Annotations = { version: 1, marks: [mark({ quote: "第二行", line: 9, comment: "說清楚" })], runs: [] };
    expect(marksForPrompt(a, "第一行\n第二行")).toBe("- 第 2 行 ✗ 錯誤（重大）「第二行」：說清楚");
  });
  it("讀檔時丟掉壞掉的標記；只有 AI 寫的白板不批改", () => {
    expect(normalizeAnnotations({ marks: [{ type: "x", quote: "a" }, mark({ quote: "ok" })] }).marks).toHaveLength(1);
    expect(normalizeAnnotations(null)).toEqual(emptyAnnotations());
    expect(hasReviewableLines([{ text: "AI", source: "agent" }, { text: " ", source: "typing" }])).toBe(false);
    expect(hasReviewableLines([{ text: "我寫的", source: "voice" }])).toBe(true);
  });
});

describe("紅筆批改員（AI 呼叫以假的 API 代替）", () => {
  afterEach(() => vi.unstubAllGlobals());
  const reply = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }), { status: 200 });
  const blame = (lines: Array<[string, EditSource]>): LineBlame[] => lines.map(([text, source]) => ({ text, source }) as LineBlame);
  const input = (b: LineBlame[]) => ({ kind: "notes" as const, language: "zh-TW", lectureTitle: "正負數", objectives: ["說明負負得正"], lectureBody: "負 × 負 = 正", blame: b, dismissed: [] });
  const llm = { apiKey: "test", baseUrl: "https://example.test/v1" };

  it("找不到原文的標記交回批改員重新擷取一次", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(reply(JSON.stringify({ marks: [{ type: "cross", severity: "major", line: 1, quote: "負負得負啦", comment: "再想想" }, { type: "check", line: 2, quote: "例子", comment: "" }] })))
      .mockResolvedValueOnce(reply('```json\n{"marks":[{"type":"cross","severity":"major","line":1,"quote":"負負得負","comment":"再想想"}]}\n```'));
    // 送出對話前會先查一次模型清單（每次回應的上限要看模型能輸出多少）：回空的清單，不佔用排好的回應、不算次數
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (String(url).endsWith("/models") ? Promise.resolve(Response.json({ data: [] })) : fetch(url, init as never)));
    const out = await runRedPenReview(llm, "m", input(blame([["負負得負", "typing"], ["舉個例子", "typing"]])), { runId: "r", now: "t", newId });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(out.marks.map((m) => `${m.type}:${m.quote}`)).toEqual(["check:例子", "cross:負負得負"]);
    // 第二次請求帶著無法套用的原因
    const second = JSON.parse(fetch.mock.calls[1][1].body as string) as { messages: Array<{ content: string }> };
    expect(second.messages[second.messages.length - 1].content).toContain("白板上找不到這段文字");
  });

  it("格式錯兩次就放棄，不寫任何標記（fail-closed）", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => reply("我覺得寫得不錯")));
    await expect(runRedPenReview(llm, "m", input(blame([["我寫的", "typing"]])), { runId: "r", now: "t", newId })).rejects.toThrow("紅筆批改失敗");
  });

  it("提示詞：AI 寫的行標成 [AI]、略過的標記與重點提醒一併送出；題目不洩漏答案", async () => {
    const fetch = vi.fn().mockResolvedValue(reply('{"marks":[]}'));
    vi.stubGlobal("fetch", fetch);
    const dismissed = [mark({ quote: "我寫的", status: "dismissed", comment: "太短" })];
    await runRedPenReview(
      llm,
      "m",
      { ...input(blame([["我寫的", "typing"], ["AI 補充", "agent"]])), kind: "problem", problem: { title: "題", question: "Q", answer: "答案是 42" }, dismissed, focus: "第 1 行對嗎" },
      { runId: "r", now: "t", newId },
    );
    const body = JSON.parse(fetch.mock.calls[0][1].body as string) as { messages: Array<{ content: string }> };
    expect(body.messages[0].content).toContain("答案保護");
    expect(body.messages[1].content).toContain("2 [AI] AI 補充");
    expect(body.messages[1].content).toContain("【學生略過的標記】");
    expect(body.messages[1].content).toContain("第 1 行對嗎");
  });
});
