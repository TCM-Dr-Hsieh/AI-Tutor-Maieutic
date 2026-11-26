import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditSource, LineBlame } from "../lib/history";
import { boardHash } from "./annotations";
import { parseAssessorReply, computeStats, type AssessInput } from "./assess";
import { coverageForPrompt, coverageState, isStale, normalizeCoverage, parseCoverage, runCoverageCheck, type CoverageItem, type CoverageResult } from "./coverage";
import {
  activeQuiz,
  applyAnswer,
  correctObjectives,
  endQuiz,
  examinerAnswer,
  examinerText,
  latestDoneQuiz,
  newQuiz,
  parseExaminerReply,
  quizForPrompt,
  type QuizRecord,
} from "./quiz";
import { executeTool, toolsForMode, type TurnState, type WhiteboardHost } from "../agent/tools";

const reply = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }), { status: 200 });
const blame = (lines: Array<[string, EditSource]>): LineBlame[] => lines.map(([text, source]) => ({ text, source }) as LineBlame);
const llm = { apiKey: "test", baseUrl: "https://example.test/v1" };
afterEach(() => vi.unstubAllGlobals());

describe("涵蓋度", () => {
  const objectives = ["說出定義", "說出三類成因", "舉例"];
  it("逐條解析：每個目標都要有；行號限制在白板範圍內；full 不需要「缺什麼」", () => {
    const items = parseCoverage(
      {
        objectives: [
          { objective: 1, level: "full", aiTaught: false, lines: [2, 2, 99], missing: "不該出現" },
          { objective: 2, level: "PARTIAL", aiTaught: true, lines: [3], missing: "少了免疫調節" },
          { objective: 3, level: "none", aiTaught: true, lines: [], missing: "還沒舉例" },
        ],
      },
      objectives,
      5,
    );
    expect(items.map((x) => [x.level, x.lines, x.missing])).toEqual([
      ["full", [2], ""],
      ["partial", [3], "少了免疫調節"],
      ["none", [], "還沒舉例"],
    ]);
    expect(items.map(coverageState)).toEqual(["full", "partial", "ai"]);
    expect(() => parseCoverage({ objectives: [{ objective: 1, level: "full" }] }, objectives, 5)).toThrow("漏了第 2 個");
    expect(() => parseCoverage({ objectives: objectives.map((_, i) => ({ objective: i + 1, level: "good" })) }, objectives, 5)).toThrow("level");
  });
  it("白板改過就過時；學習目標改過時舊結果作廢", () => {
    const c: CoverageResult = { version: 1, time: "t", trigger: "button", model: "m", boardHash: boardHash("abc"), items: objectives.map((objective) => ({ objective, level: "none", aiTaught: false, lines: [], missing: "" })) };
    expect(isStale(c, "abc")).toBe(false);
    expect(isStale(c, "abcd")).toBe(true);
    expect(normalizeCoverage(c, objectives)).toBe(c);
    expect(normalizeCoverage(c, ["別的目標"])).toBeNull();
    expect(normalizeCoverage({ items: "x" })).toBeNull();
  });
  it("給 AI 看的文字版", () => {
    const items: CoverageItem[] = [
      { objective: "說出定義", level: "full", aiTaught: false, lines: [2], missing: "" },
      { objective: "舉例", level: "none", aiTaught: true, lines: [], missing: "還沒舉例" },
    ];
    expect(coverageForPrompt({ version: 1, time: "t", trigger: "hint", model: "m", boardHash: "h", items })).toBe(
      "1. ✓ 你講清楚了：說出定義（第 2 行）\n2. 🤖 AI 教過（或貼上的），還沒自己講：舉例；缺：還沒舉例",
    );
  });
  it("檢查員漏了目標就重試一次；提示詞把 AI 寫的行標成 [AI]", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(reply('{"objectives":[{"objective":1,"level":"full","lines":[1]}]}'))
      .mockResolvedValueOnce(reply(JSON.stringify({ objectives: objectives.map((_, i) => ({ objective: i + 1, level: "none", aiTaught: i === 2, lines: [], missing: "缺" })) })));
    // 送出對話前會先查一次模型清單（每次回應的上限要看模型能輸出多少）：回空的清單，不佔用排好的回應、不算次數
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (String(url).endsWith("/models") ? Promise.resolve(Response.json({ data: [] })) : fetch(url, init as never)));
    const items = await runCoverageCheck(llm, "m", { language: "zh-TW", lectureTitle: "講", objectives, lectureBody: "講義", blame: blame([["我寫的", "typing"], ["AI 舉的例子", "agent"]]) });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(items[2].aiTaught).toBe(true);
    const body = JSON.parse(fetch.mock.calls[1][1].body as string) as { messages: Array<{ content: string }> };
    expect(body.messages[1].content).toContain("2 [AI] AI 舉的例子");
    expect(body.messages[2].content).toContain("漏了第 2 個");
  });
});

describe("口試", () => {
  const start = () => newQuiz("q1", "m", "t0", { question: "什麼是三系血球減少？", objective: 1 });
  const step = (q: QuizRecord, result: "correct" | "partial" | "wrong", next?: string) =>
    applyAnswer(q, "我的回答", { result, feedback: "回饋", ...(next ? { next: { question: next, objective: 2 } } : { summary: { text: "摘要", weak: ["成因"] } }) }, "t");

  it("題數上下限：不到 3 題一定要給下一題；第 5 題一定要結束；中間由口試官決定", () => {
    const answer = (o: object, k: number) => parseExaminerReply(o, { kind: "answer", answer: "a" }, k, 3);
    // 不到 3 題：就算說要結束，有下一題就繼續；沒有下一題是錯誤
    expect(answer({ result: "correct", feedback: "好", finish: true, next: { question: "Q2", objective: 2 } }, 1)).toMatchObject({ next: { question: "Q2" } });
    expect(() => answer({ result: "correct", feedback: "好", finish: true, summary: { text: "s" } }, 2)).toThrow("還不到 3 題");
    // 第 5 題：一定要摘要
    expect(() => answer({ result: "wrong", feedback: "不對", next: { question: "Q6" } }, 5)).toThrow("必須結束");
    expect(answer({ result: "wrong", feedback: "不對", summary: { text: "s", weak: ["x"] } }, 5)).toMatchObject({ summary: { text: "s", weak: ["x"] } });
    // 第 3 題：口試官可以結束
    expect(answer({ result: "correct", feedback: "好", finish: true, summary: { text: "s" } }, 3)).toMatchObject({ summary: { text: "s", weak: [] } });
    expect(() => answer({ result: "maybe", feedback: "好" }, 3)).toThrow("result");
    // 學習目標超出範圍 → null
    expect(parseExaminerReply({ question: "Q", objective: 9 }, { kind: "start" }, 0, 3)).toEqual({ question: "Q", objective: null });
  });
  it("記錄每一題的判定；結束後算答對的學習目標", () => {
    let q = start();
    q = step(q, "correct", "第二題");
    q = step(q, "wrong", "第三題");
    expect(activeQuiz([q])).toBe(q);
    expect(q.questions.map((x) => x.n)).toEqual([1, 2, 3]);
    q = step(q, "partial");
    expect(q.status).toBe("finished");
    expect(activeQuiz([q])).toBeUndefined();
    expect(latestDoneQuiz([q])).toBe(q);
    expect(correctObjectives(q)).toEqual([1]);
    expect(quizForPrompt(q)).toContain("第 2 題（學習目標 2） ✗ 答錯");
    expect(quizForPrompt(q)).toContain("不穩的概念：成因");
  });
  it("提早結束：拿掉還沒回答的那一題；一題都沒答的不算", () => {
    const q = step(start(), "correct", "第二題");
    const ended = endQuiz(q, "t1", { text: "提早結束", weak: [] });
    expect(ended).toMatchObject({ status: "ended", endedAt: "t1" });
    expect(ended.questions).toHaveLength(1);
    expect(latestDoneQuiz([ended, endQuiz(start(), "t2")])).toBe(ended);
  });
  it("口試官訊息的文字", () => {
    expect(examinerText({ result: "partial", feedback: "方向對", next: { question: "再說一次？", objective: 1 }, n: 2 })).toBe("**◐ 部分對**　方向對\n\n**第 2 題**：再說一次？");
  });
  it("回答時把題數規則告訴口試官（不到 3 題不能結束）", async () => {
    const fetch = vi.fn().mockResolvedValue(reply('{"result":"correct","feedback":"好","next":{"question":"第二題","objective":2}}'));
    vi.stubGlobal("fetch", fetch);
    const out = await examinerAnswer(
      llm,
      "m",
      { language: "zh-TW", audience: "高中生", lectureTitle: "講", objectives: ["a", "b"], blame: blame([["x", "typing"]]) },
      start(),
      "我覺得是紅白血球和血小板",
    );
    expect(out.next?.question).toBe("第二題");
    const body = JSON.parse(fetch.mock.calls[0][1].body as string) as { messages: Array<{ content: string }> };
    expect(body.messages[0].content).toContain("你不是家教");
    expect(body.messages[1].content).toContain("還不能結束");
    expect(body.messages[1].content).toContain("我覺得是紅白血球和血小板");
  });
});

describe("評分使用涵蓋度與口試", () => {
  const objectives = ["定義", "成因", "舉例"];
  const input = (extra: Partial<AssessInput>): AssessInput => ({ kind: "notes", lectureTitle: "講", objectives, blame: blame([["我寫的定義", "typing"]]), chat: [], checkpoints: [], ...extra });
  const coverage: CoverageItem[] = [
    { objective: "定義", level: "full", aiTaught: false, lines: [1], missing: "" },
    { objective: "成因", level: "none", aiTaught: true, lines: [], missing: "" },
    { objective: "舉例", level: "none", aiTaught: false, lines: [], missing: "" },
  ];
  it("涵蓋度由檢查員的結果計算；口試答對的目標至少算「部分」", () => {
    const i = input({ coverage, quiz: { text: "q", correctObjectives: [2], questions: 3 } });
    const out = parseAssessorReply(i, computeStats(i.blame, [], []), { correctness: { score: 3 }, clarity: { score: 2 } }, false);
    const cov = out.breakdown.find((b) => b.key === "coverage")!;
    // full 1 + 口試提高的 partial 0.5 = 1.5／3 = 50% → 1 分
    expect(cov.score).toBe(1);
    expect(cov.note).toBe("學習目標涵蓋 1.5／3（涵蓋度檢查員）；口試答對，第 2 個目標提高為「部分」");
    expect(out.stats.coverage?.map((c) => c.level)).toEqual(["full", "partial", "none"]);
    expect(out.stats.quizQuestions).toBe(3);
  });
  it("沒有檢查員的結果時，照舊由評分員判斷", () => {
    const i = input({});
    expect(() => parseAssessorReply(i, computeStats(i.blame, [], []), { correctness: { score: 3 }, clarity: { score: 2 } }, false)).toThrow("涵蓋度");
  });
});

describe("家教 agent 的 start_quiz", () => {
  const names = (mode: Parameters<typeof toolsForMode>[0], quiz: boolean) => toolsForMode(mode, { quiz }).map((t) => t.function.name);
  it("只在自由對話、教學筆記（有 startQuiz）時提供", () => {
    expect(names("chat", true)).toContain("start_quiz");
    expect(names("chat", false)).not.toContain("start_quiz");
    expect(names("teach", true)).not.toContain("start_quiz");
    expect(names("hint", true)).not.toContain("start_quiz");
  });
  it("呼叫後回傳說明給 agent", async () => {
    let called = 0;
    const host = { getMarkdown: () => "", startQuiz: () => (called++, "已安排口試") } as unknown as WhiteboardHost;
    const turn: TurnState = { mode: "chat", boardEdits: 0, quiz: true };
    const out = await executeTool("start_quiz", {}, host, turn);
    expect(out).toMatchObject({ ok: true, content: "已安排口試" });
    expect(called).toBe(1);
    const denied = await executeTool("start_quiz", {}, host, { mode: "teach", boardEdits: 0, quiz: true });
    expect(denied.ok).toBe(false);
  });
});
