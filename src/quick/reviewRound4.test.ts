// @vitest-environment jsdom
/**
 * 快速學習：第四輪複查（docs/review/quick-learning.md 文末）。
 * 1. [P2] 舊口試替新學習目標加分：評分只比對目標序號，學習目標換了之後，舊口試答對的第 1 題算到新的第 1 個目標
 *    → 口試的每一題記下出題當時目標的文字，評分時照文字對到現在的學習目標，改掉的不算
 * 2. [P3] 已作廢的連結讀取失敗時照樣跳出錯誤 → 不是最後點的那一次、畫面換了就不報錯
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("mathlive", () => ({ MathfieldElement: class {} }));

/** 本機的模型替身：口試官、涵蓋度檢查員、評分員 */
const captured = vi.hoisted(() => ({ assess: [] as Array<{ correctObjectives?: number[]; text?: string }>, answers: 0 }));
vi.mock("../session/redPenReview", async (orig) => ({ ...(await orig<typeof import("../session/redPenReview")>()), runRedPenReview: async () => ({ marks: [] }) }));
vi.mock("../session/coverage", async (orig) => ({
  ...(await orig<typeof import("../session/coverage")>()),
  // 檢查員：白板上沒有講到，每個目標都是「未涵蓋」
  runCoverageCheck: async (_llm: unknown, _model: string, input: { objectives: string[] }) => input.objectives.map((objective) => ({ objective, level: "none", lines: [], missing: "全部" })),
}));
vi.mock("../session/quiz", async (orig) => ({
  ...(await orig<typeof import("../session/quiz")>()),
  examinerStart: async () => ({ question: "直線的斜率怎麼算？", objective: 1 }),
  // 第一次回答後出第二題，第二次結束
  examinerAnswer: async () => (++captured.answers === 1 ? { result: "correct", feedback: "對", next: { question: "斜率是負的代表什麼？", objective: 1 } } : { result: "correct", feedback: "對", summary: { text: "很好", weak: [] } }),
}));
vi.mock("../session/assess", async (orig) => ({
  ...(await orig<typeof import("../session/assess")>()),
  runAssessment: async (_llm: unknown, _model: string, input: { quiz?: { correctObjectives: number[]; text: string } }) => {
    captured.assess.push({ correctObjectives: input.quiz?.correctObjectives, text: input.quiz?.text });
    return { rubric: "notes-v1", score: 1, breakdown: [], strengths: [], weaknesses: [], suggestions: [], stats: {} };
  },
}));

import SessionView, { type SessionHandle } from "../app/SessionView";
import type { AiAccess } from "../app/ai";
import { DEFAULT_SETTINGS } from "../lib/settings";
import { emptyAttempt, loadAttemptAt, saveAttemptAt } from "../session/attempts";
import { applyAnswer, correctObjectives, currentObjective, newQuiz, quizForPrompt, type QuizRecord } from "../session/quiz";
import { forgetUnsavedUnder } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { resetIntroSaves } from "./introSave";
import { createChapter, createNote, listNotes, noteDir, setNoteObjectives } from "./store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];
afterEach(() => {
  roots.forEach((r) => act(() => r.unmount()));
  roots = [];
  forgetUnsavedUnder("quick");
  resetIntroSaves();
  document.body.innerHTML = "";
  captured.assess.length = 0;
  captured.answers = 0;
});
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`等不到：${document.body.textContent?.slice(0, 300)}`);
    await act(() => tick(20));
  }
}
const ai: AiAccess = {
  hasKey: true,
  settings: DEFAULT_SETTINGS,
  connect: async (signal: AbortSignal) => ({ settings: DEFAULT_SETTINGS, llm: { apiKey: "k", baseUrl: "http://localhost", signal } }),
  openSettings: () => undefined,
};
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label)) as HTMLButtonElement;

/** 答對「直線斜率」的口試（出題當時的學習目標是 ["說明直線斜率"]） */
function slopeQuiz(withText = true): QuizRecord {
  return {
    id: "q1",
    startedAt: "2026-11-24T10:00:00.000Z",
    endedAt: "2026-11-24T10:05:00.000Z",
    status: "finished",
    model: "m",
    questions: [{ n: 1, objective: 1, ...(withText ? { objectiveText: "說明直線斜率" } : {}), question: "直線的斜率怎麼算？", answer: "y 的變化除以 x 的變化", result: "correct", feedback: "對" }],
  };
}

describe("1. 口試記下出題當時的學習目標", () => {
  it("新的口試：每一題記下目標的文字；評分照文字對到現在的學習目標", () => {
    let q = newQuiz("q", "m", "t", { question: "斜率？", objective: 1 }, ["說明直線斜率", "說明截距"]);
    expect(q.questions[0].objectiveText).toBe("說明直線斜率");
    q = applyAnswer(q, "答", { result: "correct", feedback: "對", next: { question: "截距？", objective: 2 } }, "t", ["說明直線斜率", "說明截距"]);
    expect(q.questions[1].objectiveText).toBe("說明截距");
    q = applyAnswer(q, "答", { result: "correct", feedback: "對", summary: { text: "好", weak: [] } }, "t", ["說明直線斜率", "說明截距"]);
    // 目標沒改
    expect(correctObjectives(q, ["說明直線斜率", "說明截距"])).toEqual([1, 2]);
    // 順序換了：照文字對到新的序號
    expect(correctObjectives(q, ["說明截距", "說明直線斜率"])).toEqual([1, 2]);
    expect(currentObjective(q.questions[0], ["說明截距", "說明直線斜率"])).toBe(2);
    // 檢查者的例子：唯一的目標換成別的，舊的答對不算
    expect(correctObjectives(slopeQuiz(), ["說明圓面積公式"])).toEqual([]);
    expect(quizForPrompt(slopeQuiz(), ["說明圓面積公式"])).toContain("當時的學習目標「說明直線斜率」，現在已經改了");
    expect(quizForPrompt(slopeQuiz(), ["說明直線斜率"])).toContain("（學習目標 1）");
    // 沒給現在的目標（總導師讀紀錄）：寫出目標的文字
    expect(quizForPrompt(slopeQuiz())).toContain("（學習目標：說明直線斜率）");
    // 之前的紀錄沒有文字：照序號（和原本一樣）
    expect(correctObjectives(slopeQuiz(false), ["說明圓面積公式"])).toEqual([1]);
    // 沒有對應目標的題目不算
    expect(correctObjectives({ ...slopeQuiz(), questions: [{ ...slopeQuiz().questions[0], objective: null }] }, ["說明直線斜率"])).toEqual([]);
  });

  it("第五輪複查：兩個目標文字完全一樣，分別答對時各自算（不合併到第 1 個）；換了順序照文字對", () => {
    const same = ["說明斜率", "說明斜率", "說明截距"];
    let q = newQuiz("q", "m", "t", { question: "第一題", objective: 1 }, same);
    q = applyAnswer(q, "答", { result: "correct", feedback: "對", next: { question: "第二題", objective: 2 } }, "t", same);
    q = applyAnswer(q, "答", { result: "correct", feedback: "對", summary: { text: "好", weak: [] } }, "t", same);
    expect(q.questions.map((x) => [x.objective, x.objectiveText, x.objectiveNth])).toEqual([
      [1, "說明斜率", undefined],
      [2, "說明斜率", 1],
    ]);
    expect(correctObjectives(q, same)).toEqual([1, 2]);
    expect(quizForPrompt(q, same)).toContain("第 2 題（學習目標 2）");
    // 第六輪複查的例子：同文字的兩個換到後面，各自跟著走（不是都算到第 2 個）
    expect(correctObjectives(q, ["說明截距", "說明斜率", "說明斜率"])).toEqual([2, 3]);
    expect(quizForPrompt(q, ["說明截距", "說明斜率", "說明斜率"])).toContain("第 2 題（學習目標 3）");
    // 同文字的只剩一個：第一個對到它，第二個不算（不會兩題都算到同一個）
    expect(correctObjectives(q, ["說明截距", "說明斜率", "說明圓面積"])).toEqual([2]);
    expect(quizForPrompt(q, ["說明截距", "說明斜率", "說明圓面積"])).toContain("第 2 題（當時的學習目標「說明斜率」，現在已經改了");
  });

  async function mountNote(objectives: string[], quizzes: QuizRecord[]) {
    const store = new MemoryStore();
    const c = await createChapter(store, "數學");
    const n0 = await createNote(store, c.id, "直線");
    await setNoteObjectives(store, c.id, n0.id, ["說明直線斜率"]);
    await saveAttemptAt(store, noteDir(c.id, n0.id), { ...emptyAttempt(n0.id), markdown: "我寫的：斜率是 y 的變化除以 x 的變化", quizzes }, new Set());
    await setNoteObjectives(store, c.id, n0.id, objectives);
    const note = (await listNotes(store, c.id))[0];
    let handle: SessionHandle | null = null;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        createElement(SessionView, { store, place: { kind: "quick", chapter: c, note }, ai, onBusyChange: () => undefined, onHandle: (h) => void (h && (handle = h)), onAssessed: () => undefined }),
      ),
    );
    await waitFor(() => !!document.querySelector(".objectives"));
    return { store, c, note, handle: () => handle! };
  }

  it("檢查者的例子：答對「直線斜率」後把唯一的目標換成「說明圓面積公式」，📝 評分不算舊的答對", async () => {
    await mountNote(["說明圓面積公式"], [slopeQuiz()]);
    await act(async () => button("評分").click());
    await waitFor(() => captured.assess.length === 1);
    expect(captured.assess[0].correctObjectives).toEqual([]);
    expect(captured.assess[0].text).toContain("現在已經改了");
  });

  it("目標沒改：口試答對的照樣算", async () => {
    await mountNote(["說明直線斜率"], [slopeQuiz()]);
    await act(async () => button("評分").click());
    await waitFor(() => captured.assess.length === 1);
    expect(captured.assess[0].correctObjectives).toEqual([1]);
  });

  it("實際口試：存下的每一題記著目標的文字", async () => {
    const { store, c, note, handle } = await mountNote(["說明直線斜率"], []);
    await act(async () => button("🙋").click());
    await waitFor(() => !!button("結束口試"));
    const box = [...document.querySelectorAll("textarea")].pop() as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    const answer = async (text: string) => {
      act(() => {
        setter.call(box, text);
        box.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => button("送出").click());
    };
    await answer("y 的變化除以 x 的變化");
    await waitFor(() => captured.answers === 1 && !button("結束口試").disabled);
    await answer("往右下降");
    await waitFor(() => !button("結束口試"));
    await act(() => handle().flush());
    const saved = await loadAttemptAt(store, noteDir(c.id, note.id), note.id);
    expect(saved.quizzes[0].questions.map((x) => [x.objective, x.objectiveText, x.result])).toEqual([
      [1, "說明直線斜率", "correct"],
      [1, "說明直線斜率", "correct"],
    ]);
  });
});

describe("2. 已作廢的連結讀取失敗時不報錯", () => {
  it("App：讀取失敗時也比對是不是最後點的那一次、畫面有沒有換", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    const fn = app.slice(app.indexOf("const followLink = (href: string) => {"), app.indexOf("const link = parseGoLink(href);"));
    expect(fn).toContain(".catch((e: unknown) => linkTicket === linkSeq.current && valid() && setError((e as Error).message));");
  });
});
