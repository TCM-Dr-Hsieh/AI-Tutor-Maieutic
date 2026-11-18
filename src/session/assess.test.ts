import { describe, expect, it } from "vitest";
import type { Checkpoint, EditSource, LineBlame } from "../lib/history";
import {
  autonomyScore,
  boardAtReveal,
  boardForAssessor,
  computeStats,
  coverageScore,
  independenceScore,
  parseAssessorReply,
  totalScore,
  type AssessInput,
} from "./assess";
import type { ChatMessage } from "./types";

const line = (text: string, source: EditSource = "typing"): LineBlame => ({ text, source }) as LineBlame;
const user = (mode: string, time = "2026-11-17T10:00:00Z"): ChatMessage => ({ id: mode + time, role: "user", text: "", mode, time });
const cp = (seq: number, time: string, text: string): Checkpoint => ({ seq, time, source: "typing", text });

describe("程式計算的統計", () => {
  it("有效字數不算空行、標題與 Markdown 符號；分開學生、AI、貼上", () => {
    const s = computeStats(
      [line("# 標題"), line(""), line("學生寫的五個字"), line("- AI寫的", "agent"), line("貼上的內容", "paste"), line("**粗體**")],
      [user("hint"), user("hint"), user("step")],
      [],
    );
    expect(s.studentChars).toBe(7 + 2);
    expect(s.agentChars).toBe(4);
    expect(s.pasteChars).toBe(5);
    expect(s.lines).toBe(5);
    expect(s.agentLines).toBe(1);
    expect(s.pasteLines).toBe(1);
    expect(s.modes).toEqual({ hint: 2, step: 1 });
  });
  it("「換你講」段落：只算學生自己寫的，遇到同級標題結束", () => {
    const s = computeStats([line("## 換你講", "agent"), line("我自己的總結", "typing"), line("AI 補的", "agent"), line("## 下一段"), line("不算")], [], []);
    expect(s.summaryChars).toBe(6);
  });
  it("作答時間：相隔超過 5 分鐘的不算", () => {
    const s = computeStats([], [], [cp(1, "2026-11-17T10:00:00Z", ""), cp(2, "2026-11-17T10:04:00Z", ""), cp(3, "2026-11-17T11:00:00Z", ""), cp(4, "2026-11-17T11:02:00Z", "")]);
    expect(s.activeMinutes).toBe(6);
  });
});

describe("獨立程度（經典題目）", () => {
  const base = computeStats([line("學生的解答")], [], []);
  const withModes = (modes: Record<string, number>) => ({ ...base, modes });
  it("依使用過的協助給分", () => {
    expect(independenceScore(withModes({}), false).score).toBe(3);
    expect(independenceScore(withModes({ hint: 2 }), false).score).toBe(2);
    expect(independenceScore(withModes({ chat: 1 }), false).score).toBe(2);
    // 寫到一半按 🖍 批改：和提示同級（評分前自動跑的批改沒有使用者訊息，不算）
    expect(independenceScore(withModes({ review: 1 }), false)).toMatchObject({ score: 2, note: "用過 1 次紅筆批改" });
    expect(independenceScore(withModes({ hint: 1, step: 1 }), false).score).toBe(1);
    expect(independenceScore(withModes({ reveal: 1 }), true).score).toBe(0);
    expect(independenceScore(withModes({ reveal: 1 }), false).score).toBe(3);
  });
  it("AI 寫的與貼上的超過一半再扣 1，最低 0", () => {
    const s = computeStats([line("a", "agent"), line("b", "paste"), line("c")], [], []);
    expect(independenceScore(s, false).score).toBe(2);
    expect(independenceScore({ ...s, modes: { reveal: 1 } }, true).score).toBe(0);
  });
});

describe("自主性（教學筆記）", () => {
  it("比例門檻", () => {
    expect(autonomyScore({ ...computeStats([], [], []), studentChars: 60, agentChars: 40 }).score).toBe(2);
    expect(autonomyScore({ ...computeStats([], [], []), studentChars: 30, agentChars: 70 }).score).toBe(1);
    expect(autonomyScore({ ...computeStats([], [], []), studentChars: 10, agentChars: 90 }).score).toBe(0);
  });
  it("AI 帶學時：自己寫的「換你講」達 150 字至少 1 分", () => {
    expect(autonomyScore({ ...computeStats([], [], []), studentChars: 160, agentChars: 2000, summaryChars: 150 }).score).toBe(1);
  });
});

describe("涵蓋度與總分", () => {
  it("full 1、partial 0.5", () => {
    expect(coverageScore(["full", "full", "full", "full", "partial"])).toBe(3);
    expect(coverageScore(["full", "partial", "none"])).toBe(1);
    expect(coverageScore(["full", "full", "none"])).toBe(2);
    expect(coverageScore([])).toBe(0);
  });
  it("總分最低 1", () => {
    expect(totalScore([])).toBe(1);
    expect(totalScore([{ key: "a", label: "a", score: 3, max: 3, by: "llm" }, { key: "b", label: "b", score: 4, max: 4, by: "program" }])).toBe(7);
  });
});

describe("給評分員的白板", () => {
  it("附行號與作者", () => {
    expect(boardForAssessor([line("x"), line("y", "agent")])).toBe("1 [學生] x\n2 [AI] y");
  });
  it("看詳解那一刻的白板", () => {
    const chat = [user("hint", "2026-11-17T10:01:00Z"), user("reveal", "2026-11-17T10:05:00Z")];
    const cps = [cp(1, "2026-11-17T10:00:00Z", "a"), cp(2, "2026-11-17T10:04:00Z", "ab"), cp(3, "2026-11-17T10:06:00Z", "abc")];
    expect(boardAtReveal(chat, cps)).toBe("ab");
    expect(boardAtReveal([user("hint")], cps)).toBeNull();
  });
});

describe("解析評分員的回覆（fail-closed）", () => {
  const problemInput: AssessInput = {
    kind: "problem",
    lectureTitle: "1-1",
    objectives: ["目標一"],
    problem: { title: "t", type: "single-choice", question: "q", answer: "a" },
    blame: [line("答案是 B")],
    chat: [user("hint")],
    checkpoints: [],
  };
  const stats = computeStats(problemInput.blame, problemInput.chat, []);

  it("經典題目：LLM 三項＋程式的獨立程度；分數夾在範圍內", () => {
    const out = parseAssessorReply(
      problemInput,
      stats,
      { answer: { score: 9, note: "對", lines: [1, "x"] }, reasoning: { score: 1 }, expression: { score: 1 }, strengths: ["好"], weaknesses: [], suggestions: [] },
      false,
    );
    expect(out.breakdown.map((b) => [b.key, b.score, b.by])).toEqual([
      ["answer", 3, "llm"],
      ["reasoning", 1, "llm"],
      ["expression", 1, "llm"],
      ["independence", 2, "program"],
    ]);
    expect(out.breakdown[0].lines).toEqual([1]);
    expect(out.score).toBe(7);
    expect(out.rubric).toBe("problem-v1");
  });
  it("看過詳解卻沒判斷寫出答案了沒：拒絕", () => {
    expect(() => parseAssessorReply(problemInput, stats, { answer: { score: 3 }, reasoning: { score: 3 }, expression: { score: 1 } }, true)).toThrow();
  });
  it("缺少分數：拒絕", () => {
    expect(() => parseAssessorReply(problemInput, stats, { answer: {}, reasoning: { score: 3 }, expression: { score: 1 } }, false)).toThrow();
  });
  it("教學筆記：涵蓋度由程式換算，沒列到的目標算 none", () => {
    const notesInput: AssessInput = { ...problemInput, kind: "notes", problem: undefined, objectives: ["一", "二", "三", "四"], blame: [line("我自己寫的很長的筆記內容")] };
    const out = parseAssessorReply(
      notesInput,
      computeStats(notesInput.blame, [], []),
      { correctness: { score: 3 }, coverage: [{ objective: 1, level: "full", lines: [1] }, { objective: 2, level: "partial" }, { objective: 3, level: "full" }], clarity: { score: 2 } },
      false,
    );
    const cov = out.breakdown.find((b) => b.key === "coverage")!;
    expect(cov.score).toBe(2); // 2.5／4 = 62.5%
    expect(cov.note).toBe("學習目標涵蓋 2.5／4");
    expect(out.breakdown.find((b) => b.key === "autonomy")!.score).toBe(2);
    expect(out.score).toBe(9);
    expect(out.stats.coverage?.[3]).toEqual({ objective: "四", level: "none" });
  });
});
