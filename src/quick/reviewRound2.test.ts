// @vitest-environment jsdom
/**
 * 快速學習：第二輪複查（docs/review/quick-learning.md 文末）。
 * 1. [P2] 教材更新後，提示與評分仍沿用舊涵蓋度（只看白板有沒有改）→ 涵蓋度記下教材的指紋，教材改了也算過時；評分前重讀教材
 * 2. [P3] 晚到的快速學習連結切走後來打開的頁面；等的時候刪掉目標筆記，停在「載入中」
 *    → 讀清單前記下 switchGuard、刪除中的筆記不算；清單讀到了還找不到就說明
 * 3. [P3] 科目改了的第一輪，提示詞要用化學工具、工具清單還是舊的 → 工具清單用這一輪的科目
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("mathlive", () => ({ MathfieldElement: class {} }));

/** 本機的模型替身：記下家教、涵蓋度檢查員、評分員拿到的東西 */
const captured = vi.hoisted(() => ({
  coverage: [] as string[],
  turns: [] as Array<{ chem: boolean; system: string; coverage?: string }>,
  assess: [] as Array<{ lectureBody?: string; coverage?: Array<{ objective: string; level: string }> }>,
}));
vi.mock("../agent/loop", async (orig) => ({
  ...(await orig<typeof import("../agent/loop")>()),
  runAgentTurn: async (opts: { chem?: boolean; context: { system: string }; coverage?: string }) => {
    captured.turns.push({ chem: !!opts.chem, system: opts.context.system, coverage: opts.coverage });
    return { reply: "好", trace: [], actions: [], steps: 1, protocol: "native" };
  },
}));
vi.mock("../session/redPenReview", async (orig) => ({
  ...(await orig<typeof import("../session/redPenReview")>()),
  runRedPenReview: async () => ({ marks: [] }),
}));
vi.mock("../session/coverage", async (orig) => ({
  ...(await orig<typeof import("../session/coverage")>()),
  runCoverageCheck: async (_llm: unknown, _model: string, input: { lectureBody: string; objectives: string[] }) => {
    captured.coverage.push(input.lectureBody);
    return input.objectives.map((objective) => ({ objective, level: "partial", lines: [1], missing: "新的檢查" }));
  },
}));
vi.mock("../session/assess", async (orig) => ({
  ...(await orig<typeof import("../session/assess")>()),
  runAssessment: async (_llm: unknown, _model: string, input: { lectureBody?: string; coverage?: Array<{ objective: string; level: string }> }) => {
    captured.assess.push({ lectureBody: input.lectureBody, coverage: input.coverage });
    return { rubric: "notes-v1", score: 7, breakdown: [], strengths: [], weaknesses: [], suggestions: [], stats: {} };
  },
}));

import SessionView from "../app/SessionView";
import type { AiAccess } from "../app/ai";
import { DEFAULT_SETTINGS } from "../lib/settings";
import { boardHash } from "../session/annotations";
import { emptyAttempt, loadAttemptAt, saveAttemptAt } from "../session/attempts";
import { isStale, materialHash, type CoverageResult } from "../session/coverage";
import { forgetUnsavedUnder } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { loadQuickMaterial } from "./material";
import QuickView from "./QuickView";
import { resetIntroSaves } from "./introSave";
import { createChapter, createNote, listNotes, noteDir, saveChapterSettings, setNoteObjectives, writeIntro } from "./store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];
afterEach(() => {
  roots.forEach((r) => act(() => r.unmount()));
  roots = [];
  forgetUnsavedUnder("quick");
  resetIntroSaves();
  document.body.innerHTML = "";
  captured.coverage.length = 0;
  captured.turns.length = 0;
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

function render(el: ReturnType<typeof createElement>) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(el));
  return host;
}

const BOARD = "我寫的：細胞膜是磷脂雙層";

/** 筆記有學習目標、白板，存了一次涵蓋度（當時的教材是「舊簡介」）；之後課程簡介改成「新簡介」 */
async function staleFixture() {
  const store = new MemoryStore();
  const c = await createChapter(store, "細胞");
  const n0 = await createNote(store, c.id, "細胞膜");
  await setNoteObjectives(store, c.id, n0.id, ["說明流體鑲嵌模型"]);
  const note = (await listNotes(store, c.id))[0];
  await writeIntro(store, c.id, "舊簡介");
  const old = await loadQuickMaterial(store, c.id, note.id);
  const cov: CoverageResult = {
    version: 1,
    time: "2026-11-24T10:00:00.000Z",
    trigger: "button",
    model: "m",
    boardHash: boardHash(BOARD),
    materialHash: materialHash(["說明流體鑲嵌模型"], old.body),
    items: [{ objective: "說明流體鑲嵌模型", level: "full", lines: [1], missing: "" }],
  } as CoverageResult;
  await saveAttemptAt(store, noteDir(c.id, note.id), { ...emptyAttempt(note.id), markdown: BOARD, coverage: cov }, new Set());
  await writeIntro(store, c.id, "新簡介");
  render(createElement(SessionView, { store, place: { kind: "quick", chapter: c, note }, ai, onBusyChange: () => undefined, onHandle: () => undefined, onAssessed: () => undefined }));
  await waitFor(() => !!document.querySelector(".cov-summary"));
  return { store, c, note };
}

/** 筆記有學習目標、白板，涵蓋度是用現在的教材檢查的（不過時）；打開後才改課程簡介 */
async function openThenChangeIntro() {
  const store = new MemoryStore();
  const c = await createChapter(store, "細胞");
  const n0 = await createNote(store, c.id, "細胞膜");
  await setNoteObjectives(store, c.id, n0.id, ["說明流體鑲嵌模型"]);
  const note = (await listNotes(store, c.id))[0];
  await writeIntro(store, c.id, "舊簡介");
  const m = await loadQuickMaterial(store, c.id, note.id);
  const cov = { version: 1, time: "", trigger: "button", model: "m", boardHash: boardHash(BOARD), materialHash: materialHash(["說明流體鑲嵌模型"], m.body), items: [{ objective: "說明流體鑲嵌模型", level: "full", lines: [1], missing: "" }] } as unknown as CoverageResult;
  await saveAttemptAt(store, noteDir(c.id, note.id), { ...emptyAttempt(note.id), markdown: BOARD, coverage: cov }, new Set());
  render(createElement(SessionView, { store, place: { kind: "quick", chapter: c, note }, ai, onBusyChange: () => undefined, onHandle: () => undefined, onAssessed: () => undefined }));
  await waitFor(() => !!document.querySelector(".cov-summary"));
  expect(document.querySelector(".cov-stale")).toBeNull();
  await writeIntro(store, c.id, "新簡介");
  return { store, c, note };
}

describe("1. 教材改了：涵蓋度算過時，提示與評分都重新檢查", () => {
  it("isStale：白板一樣、教材不一樣也算過時；之前存的結果沒有教材的指紋，只看白板", () => {
    const base = { version: 1, time: "", trigger: "button", model: "m", boardHash: boardHash("白板"), items: [] } as unknown as CoverageResult;
    const a = materialHash(["甲"], "舊");
    const b = materialHash(["甲"], "新");
    expect(a).not.toBe(b);
    expect(materialHash(["乙"], "舊")).not.toBe(a);
    expect(isStale({ ...base, materialHash: a }, "白板", a)).toBe(false);
    expect(isStale({ ...base, materialHash: a }, "白板", b)).toBe(true);
    expect(isStale({ ...base, materialHash: a }, "改過的白板", a)).toBe(true);
    expect(isStale(base, "白板", b)).toBe(false);
    expect(isStale({ ...base, materialHash: a }, "白板")).toBe(false);
  });

  let last: Awaited<ReturnType<typeof staleFixture>> | null = null;
  it("檢查者的例子：存了涵蓋度後改課程簡介、重開筆記：標示可能過時；💡 提示重新檢查，家教拿到的是新的結果", async () => {
    last = await staleFixture();
    expect(document.querySelector(".cov-stale")?.textContent).toContain("教材");
    await act(async () => button("💡").click());
    await waitFor(() => captured.turns.length === 1);
    expect(captured.coverage).toHaveLength(1);
    expect(captured.coverage[0]).toContain("新簡介");
    expect(captured.turns[0].coverage).toContain("新的檢查");
    // 存下來的新結果記著新教材的指紋：之後不再算過時
    expect(document.querySelector(".cov-stale")).toBeNull();
    const { store, c, note } = last!;
    await act(() => tick(700));
    const saved = await loadAttemptAt(store, noteDir(c.id, note.id), note.id);
    const now = await loadQuickMaterial(store, c.id, note.id);
    expect(saved.coverage?.materialHash).toBe(materialHash(["說明流體鑲嵌模型"], now.body));
  });

  it("📝 評分：重新檢查涵蓋度，評分員拿到新的結果與新的教材", async () => {
    await staleFixture();
    await act(async () => button("評分").click());
    await waitFor(() => captured.assess.length === 1);
    expect(captured.coverage).toHaveLength(1);
    expect(captured.coverage[0]).toContain("新簡介");
    expect(captured.assess[0].lectureBody).toContain("新簡介");
    expect(captured.assess[0].coverage?.map((x) => x.level)).toEqual(["partial"]);
  });

  it("筆記開著時改了課程簡介：📝 評分先重讀教材，重新檢查涵蓋度，評分員拿到新版", async () => {
    await openThenChangeIntro();
    await act(async () => button("評分").click());
    await waitFor(() => captured.assess.length === 1);
    expect(captured.coverage).toHaveLength(1);
    expect(captured.coverage[0]).toContain("新簡介");
    expect(captured.assess[0].lectureBody).toContain("新簡介");
  });

  it("筆記開著時改了課程簡介：🎓 這一輪重讀教材之後，涵蓋度標示可能過時", async () => {
    await openThenChangeIntro();
    await act(async () => button("🎓").click());
    await waitFor(() => captured.turns.length === 1);
    await waitFor(() => !!document.querySelector(".cov-stale"));
    expect(captured.coverage).toHaveLength(0);
  });

  it("教材沒改：沿用存下的涵蓋度（不多花一次檢查）", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store, "細胞");
    const n0 = await createNote(store, c.id, "細胞膜");
    await setNoteObjectives(store, c.id, n0.id, ["說明流體鑲嵌模型"]);
    const note = (await listNotes(store, c.id))[0];
    await writeIntro(store, c.id, "簡介");
    const m = await loadQuickMaterial(store, c.id, note.id);
    const cov = { version: 1, time: "", trigger: "button", model: "m", boardHash: boardHash(BOARD), materialHash: materialHash(["說明流體鑲嵌模型"], m.body), items: [{ objective: "說明流體鑲嵌模型", level: "full", lines: [1], missing: "" }] } as unknown as CoverageResult;
    await saveAttemptAt(store, noteDir(c.id, note.id), { ...emptyAttempt(note.id), markdown: BOARD, coverage: cov }, new Set());
    render(createElement(SessionView, { store, place: { kind: "quick", chapter: c, note }, ai, onBusyChange: () => undefined, onHandle: () => undefined, onAssessed: () => undefined }));
    await waitFor(() => !!document.querySelector(".cov-summary"));
    expect(document.querySelector(".cov-stale")).toBeNull();
    await act(async () => button("💡").click());
    await waitFor(() => captured.turns.length === 1);
    expect(captured.coverage).toHaveLength(0);
  });
});

describe("2. 快速學習的連結、找不到的章節與筆記", () => {
  it("App：讀清單前記下 switchGuard，畫面換了就不切、不報錯；刪除中的筆記不算", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    const link = app.slice(app.indexOf("const q = parseQuickLink(href);"), app.indexOf("const link = parseGoLink(href);"));
    expect(link.indexOf("const valid = switchGuard();")).toBeGreaterThan(0);
    expect(link.indexOf("const valid = switchGuard();")).toBeLessThan(link.indexOf("await reloadChapters()"));
    expect(link.indexOf("!valid()) return;")).toBeGreaterThan(link.indexOf("await listNotes("));
    expect(link.indexOf("!valid()) return;")).toBeLessThan(link.indexOf("throw new Error"));
    expect(link).toContain(".filter((n) => !removingNotes.current.has(n.id))");
  });

  it("QuickView：清單讀到了還找不到章節、筆記就說明並可以回去；還沒讀到時顯示載入中", () => {
    const opened: unknown[] = [];
    const base = {
      store: new MemoryStore(),
      scores: new Map<string, number>(),
      ai,
      locked: false,
      onBusyChange: () => undefined,
      onHandle: () => undefined,
      onAssessed: () => undefined,
      onNotesChanged: () => undefined,
      onOpen: (t: unknown) => void opened.push(t),
      onNewChapter: () => undefined,
      onNewNote: () => undefined,
      onRenameChapter: () => undefined,
      onDeleteChapter: () => undefined,
    };
    const chapter = { id: "c1", name: "細胞", createdAt: "" };
    let host = render(createElement(QuickView, { ...base, target: { kind: "chapter", id: "gone" }, chapters: [chapter], chaptersReady: false, notes: null }));
    expect(host.textContent).toContain("載入中");
    host = render(createElement(QuickView, { ...base, target: { kind: "chapter", id: "gone" }, chapters: [chapter], chaptersReady: true, notes: null }));
    expect(host.textContent).toContain("找不到這個章節");
    act(() => (host.querySelector("button") as HTMLButtonElement).click());
    expect(opened.pop()).toEqual({ kind: "home" });
    host = render(createElement(QuickView, { ...base, target: { kind: "note", chapterId: "c1", noteId: "gone" }, chapters: [chapter], chaptersReady: true, notes: null }));
    expect(host.textContent).toContain("載入中");
    host = render(createElement(QuickView, { ...base, target: { kind: "note", chapterId: "c1", noteId: "gone" }, chapters: [chapter], chaptersReady: true, notes: [] }));
    expect(host.textContent).toContain("找不到這個筆記");
    act(() => (host.querySelector("button") as HTMLButtonElement).click());
    expect(opened.pop()).toEqual({ kind: "chapter", id: "c1" });
  });
});

describe("3. 科目改了的第一輪：工具清單和提示詞用同一個科目", () => {
  it("筆記開著時章節改成自然科學，這一輪的 system prompt 有化學模組、工具清單也開化學工具", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store, "細胞");
    const note = await createNote(store, c.id, "細胞膜");
    render(createElement(SessionView, { store, place: { kind: "quick", chapter: c, note }, ai, onBusyChange: () => undefined, onHandle: () => undefined, onAssessed: () => undefined }));
    await waitFor(() => !!document.querySelector(".quick-no-objectives"));
    await saveChapterSettings(store, c.id, { subjectProfile: "science", audience: "" });
    await act(async () => button("💡").click());
    await waitFor(() => captured.turns.length === 1);
    expect(captured.turns[0].system).toContain("═══ 化學 ═══");
    expect(captured.turns[0].chem).toBe(true);
  });
});
