// @vitest-environment jsdom
/**
 * 快速學習：第三輪複查（docs/review/quick-learning.md 文末）。
 * 1. [P2] 教材更新後，評分仍引用舊的紅筆批改（只看白板）→ 批改紀錄記下教材的指紋，教材改了評分前重新批改
 * 2. [P3] 接連點兩個快速學習連結，第一個先讀完切過去，第二個被當成過時 → 照最後點的那一次
 * 3. [P3] 筆記開著時，按鈕開始的 🔍、🖍、🙋 用先前載入的教材 → 開始前重讀教材
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("mathlive", () => ({ MathfieldElement: class {} }));

/** 本機的模型替身：記下紅筆批改員、涵蓋度檢查員、口試官、評分員拿到的教材 */
const captured = vi.hoisted(() => ({
  redPen: [] as string[],
  coverage: [] as string[],
  quiz: [] as string[],
  answer: [] as string[],
  summarize: [] as string[],
  assess: [] as Array<{ lectureBody?: string; redPen?: string }>,
}));
vi.mock("../session/redPenReview", async (orig) => ({
  ...(await orig<typeof import("../session/redPenReview")>()),
  runRedPenReview: async (_llm: unknown, _model: string, input: { lectureBody?: string }) => {
    captured.redPen.push(input.lectureBody ?? "");
    return { marks: [] };
  },
}));
vi.mock("../session/coverage", async (orig) => ({
  ...(await orig<typeof import("../session/coverage")>()),
  runCoverageCheck: async (_llm: unknown, _model: string, input: { lectureBody: string; objectives: string[] }) => {
    captured.coverage.push(input.lectureBody);
    return input.objectives.map((objective) => ({ objective, level: "partial", lines: [1], missing: "" }));
  },
}));
vi.mock("../session/quiz", async (orig) => ({
  ...(await orig<typeof import("../session/quiz")>()),
  examinerStart: async (_llm: unknown, _model: string, input: { lectureBody?: string }) => {
    captured.quiz.push(input.lectureBody ?? "");
    return { question: "細胞膜由什麼構成？", objective: 1 };
  },
  examinerAnswer: async (_llm: unknown, _model: string, input: { lectureBody?: string }) => {
    captured.answer.push(input.lectureBody ?? "");
    return { result: "correct", feedback: "對", next: { question: "第二題？", objective: 1 } };
  },
  examinerSummarize: async (_llm: unknown, _model: string, input: { lectureBody?: string }) => {
    captured.summarize.push(input.lectureBody ?? "");
    return { text: "摘要", weak: [] };
  },
}));
vi.mock("../session/assess", async (orig) => ({
  ...(await orig<typeof import("../session/assess")>()),
  runAssessment: async (_llm: unknown, _model: string, input: { lectureBody?: string; redPen?: string }) => {
    captured.assess.push({ lectureBody: input.lectureBody, redPen: input.redPen });
    return { rubric: "notes-v1", score: 7, breakdown: [], strengths: [], weaknesses: [], suggestions: [], stats: {} };
  },
}));

import SessionView from "../app/SessionView";
import type { AiAccess } from "../app/ai";
import { DEFAULT_SETTINGS } from "../lib/settings";
import { boardHash, needsReview, type Annotations } from "../session/annotations";
import { emptyAttempt, loadAttemptAt, saveAttemptAt } from "../session/attempts";
import { materialHash } from "../session/coverage";
import { forgetUnsavedUnder } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { resetIntroSaves } from "./introSave";
import { loadQuickMaterial } from "./material";
import { createChapter, createNote, listNotes, noteDir, setNoteObjectives, writeIntro } from "./store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];
afterEach(() => {
  roots.forEach((r) => act(() => r.unmount()));
  roots = [];
  forgetUnsavedUnder("quick");
  resetIntroSaves();
  document.body.innerHTML = "";
  captured.redPen.length = 0;
  captured.coverage.length = 0;
  captured.quiz.length = 0;
  captured.answer.length = 0;
  captured.summarize.length = 0;
  captured.assess.length = 0;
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
const BOARD = "我寫的：細胞膜是磷脂雙層";
const OBJ = ["說明流體鑲嵌模型"];

/**
 * 筆記有學習目標與白板；annotations：上一次紅筆批改記的教材是「舊簡介」時的（白板一樣）。
 * reopen：先改課程簡介再打開（重開筆記）；否則打開之後才改（筆記開著時）
 */
async function setup(opts: { reopen: boolean; changeIntro?: boolean }) {
  const store = new MemoryStore();
  const c = await createChapter(store, "細胞");
  const n0 = await createNote(store, c.id, "細胞膜");
  await setNoteObjectives(store, c.id, n0.id, OBJ);
  const note = (await listNotes(store, c.id))[0];
  await writeIntro(store, c.id, "舊簡介");
  const old = await loadQuickMaterial(store, c.id, note.id);
  const annotations: Annotations = {
    version: 1,
    marks: [],
    runs: [{ id: "r1", time: "2026-11-24T10:00:00.000Z", trigger: "button", model: "m", boardHash: boardHash(BOARD), materialHash: materialHash(OBJ, old.body), added: 0 }],
  };
  await saveAttemptAt(store, noteDir(c.id, note.id), { ...emptyAttempt(note.id), markdown: BOARD, annotations }, new Set());
  const change = opts.changeIntro ?? true;
  if (change && opts.reopen) await writeIntro(store, c.id, "新簡介");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(createElement(SessionView, { store, place: { kind: "quick", chapter: c, note }, ai, onBusyChange: () => undefined, onHandle: () => undefined, onAssessed: () => undefined })));
  await waitFor(() => !!document.querySelector(".objectives"));
  if (change && !opts.reopen) await writeIntro(store, c.id, "新簡介");
  return { store, c, note };
}

/** 在對話框輸入並送出（口試中是回答） */
async function send(text: string) {
  const ta = document.querySelector(".chat-panel textarea, aside textarea") as HTMLTextAreaElement | null;
  const box = ta ?? ([...document.querySelectorAll("textarea")].pop() as HTMLTextAreaElement);
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setter.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("送出").click());
}

describe("1. 教材改了：評分前重新批改紅筆", () => {
  it("needsReview：白板一樣、教材不一樣也要重新批改；之前存的紀錄沒有教材的指紋，只看白板", () => {
    const run = { id: "r", time: "", trigger: "button" as const, model: "m", boardHash: boardHash("白板"), added: 0 };
    const a = materialHash(["甲"], "舊");
    const b = materialHash(["甲"], "新");
    const ann = (extra: object): Annotations => ({ version: 1, marks: [], runs: [{ ...run, ...extra }] });
    expect(needsReview(ann({ materialHash: a }), "白板", a)).toBe(false);
    expect(needsReview(ann({ materialHash: a }), "白板", b)).toBe(true);
    expect(needsReview(ann({ materialHash: a }), "改過", a)).toBe(true);
    expect(needsReview(ann({}), "白板", b)).toBe(false);
    expect(needsReview({ version: 1, marks: [], runs: [] }, "白板", a)).toBe(true);
  });

  it("檢查者的例子：紅筆批改後改課程簡介、白板不動、重開筆記：📝 評分前重新批改（用新教材）", async () => {
    await setup({ reopen: true });
    await act(async () => button("評分").click());
    await waitFor(() => captured.assess.length === 1);
    expect(captured.redPen).toHaveLength(1);
    expect(captured.redPen[0]).toContain("新簡介");
    expect(captured.assess[0].lectureBody).toContain("新簡介");
  });

  it("筆記開著時改了課程簡介：📝 評分前也重新批改", async () => {
    await setup({ reopen: false });
    await act(async () => button("評分").click());
    await waitFor(() => captured.assess.length === 1);
    expect(captured.redPen).toHaveLength(1);
    expect(captured.redPen[0]).toContain("新簡介");
  });

  it("教材沒改、白板沒改：沿用上一次的紅筆（不多花一次批改）", async () => {
    await setup({ reopen: true, changeIntro: false });
    await act(async () => button("評分").click());
    await waitFor(() => captured.assess.length === 1);
    expect(captured.redPen).toHaveLength(0);
  });
});

describe("3. 筆記開著時改了課程簡介：按鈕開始的 AI 動作用新版", () => {
  it("🔍 檢查涵蓋度", async () => {
    await setup({ reopen: false });
    await act(async () => (document.querySelector(".cov-check") as HTMLButtonElement).click());
    await waitFor(() => captured.coverage.length === 1);
    expect(captured.coverage[0]).toContain("新簡介");
  });

  it("🖍 批改", async () => {
    const last = setup({ reopen: false });
    await last;
    // 對話框的「🖍 批改」（白板工具列另有「🖍 紅筆」顯示開關）
    const redPen = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("🖍") && b.textContent.includes("批改") && !b.textContent.includes("紅筆")) as HTMLButtonElement;
    const { store, c, note } = await last;
    await act(async () => redPen.click());
    await waitFor(() => captured.redPen.length === 1);
    expect(captured.redPen[0]).toContain("新簡介");
    // 這次批改記著新教材的指紋：之後評分前不會再因為教材重新批改
    await act(() => tick(700));
    const saved = await loadAttemptAt(store, noteDir(c.id, note.id), note.id);
    const now = await loadQuickMaterial(store, c.id, note.id);
    expect(saved.annotations.runs[saved.annotations.runs.length - 1].materialHash).toBe(materialHash(OBJ, now.body));
  });

  it("🙋 考考我", async () => {
    await setup({ reopen: false });
    await act(async () => button("🙋").click());
    await waitFor(() => captured.quiz.length === 1);
    expect(captured.quiz[0]).toContain("新簡介");
  });

  it("口試中又改了課程簡介：回答交給口試官、提早結束寫摘要，都用最新的", async () => {
    const { store, c } = await setup({ reopen: false });
    await act(async () => button("🙋").click());
    await waitFor(() => captured.quiz.length === 1 && !!button("結束口試"));
    await writeIntro(store, c.id, "第三版簡介");
    await send("磷脂雙層和蛋白質");
    await waitFor(() => captured.answer.length === 1);
    expect(captured.answer[0]).toContain("第三版簡介");
    await waitFor(() => !button("結束口試").disabled);
    await writeIntro(store, c.id, "第四版簡介");
    await act(async () => button("結束口試").click());
    await waitFor(() => captured.summarize.length === 1);
    expect(captured.summarize[0]).toContain("第四版簡介");
  });
});

describe("2. 接連點兩個快速學習連結：照最後點的那一次", () => {
  it("App：點連結時記下第幾次，讀完清單時不是最後一次就不切過去", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    const fn = app.slice(app.indexOf("const followLink = (href: string) => {"), app.indexOf("const link = parseGoLink(href);"));
    expect(fn.indexOf("const linkTicket = ++linkSeq.current;")).toBeGreaterThan(0);
    expect(fn.indexOf("const linkTicket = ++linkSeq.current;")).toBeLessThan(fn.indexOf("const q = parseQuickLink(href);"));
    expect(fn).toContain("if (linkTicket !== linkSeq.current || !valid()) return;");
  });
});
