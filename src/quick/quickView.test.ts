// @vitest-environment jsdom
/**
 * 快速學習的筆記用和教學筆記同一個白板頁（SPEC §8.4.3）：標題區的學習目標（選填、可以編輯）、
 * 沒有學習目標時不能評分、改了學習目標舊的涵蓋度作廢、白板存在筆記的資料夾。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import SessionView, { type SessionHandle } from "../app/SessionView";
import type { AiAccess } from "../app/ai";

// 數學式編輯器在 jsdom 裡不能初始化（這裡用不到）
vi.mock("mathlive", () => ({ MathfieldElement: class {} }));
import { DEFAULT_SETTINGS } from "../lib/settings";
import { resetDeviceIdCache } from "../session/analytics";
import { computeStats } from "../session/assess";
import { emptyAttempt, loadAttemptAt, saveAttemptAt } from "../session/attempts";
import type { CoverageResult } from "../session/coverage";
import { forgetUnsavedUnder } from "../session/unsaved";
import { writeText } from "../storage/fs";
import { MemoryStore } from "../storage/memory";
import { createChapter, createNote, listNotes, noteDir, setNoteObjectives, writeIntro } from "./store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];
afterEach(() => {
  roots.forEach((r) => act(() => r.unmount()));
  roots = [];
  forgetUnsavedUnder("quick");
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`等不到：${document.body.textContent?.slice(0, 300)}`);
    await act(() => tick(20));
  }
}

function mount(store: MemoryStore, chapter: { id: string; name: string }, note: Awaited<ReturnType<typeof createNote>>, ai?: AiAccess) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  let handle: SessionHandle | null = null;
  act(() =>
    root.render(
      createElement(SessionView, {
        store,
        place: { kind: "quick", chapter, note },
        ai: ai ?? { hasKey: false, settings: DEFAULT_SETTINGS, connect: async () => Promise.reject(new Error("沒有金鑰")), openSettings: () => undefined },
        onBusyChange: () => undefined,
        onHandle: (h) => void (h && (handle = h)),
        onAssessed: () => undefined,
      }),
    ),
  );
  return { host, handle: () => handle! };
}

const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label)) as HTMLButtonElement | undefined;

describe("快速學習的筆記（白板頁）", () => {
  it("沒有學習目標：說明照教材的順序教、📝 不能按；寫了學習目標之後可以評分", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store, "細胞");
    const n = await createNote(store, c.id, "細胞膜");
    await writeIntro(store, c.id, "範圍：第 3 章");
    mount(store, c, n);
    await waitFor(() => !!document.querySelector(".quick-no-objectives"));
    expect(document.body.textContent).toContain("✎ 細胞膜");
    expect(button("評分")?.disabled).toBe(true);
    expect(document.querySelector(".cov-check")).toBeNull();

    act(() => button("寫學習目標")!.click());
    const ta = document.querySelector(".quick-objectives-input") as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => {
      setter.call(ta, "1. 說明流體鑲嵌模型\n\n- 比較主動與被動運輸");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("儲存")!.click());
    await waitFor(() => document.querySelectorAll(".objectives li").length === 2);
    expect([...document.querySelectorAll(".objectives li")].map((l) => l.textContent)).toEqual(["說明流體鑲嵌模型", "比較主動與被動運輸"]);
    expect((await listNotes(store, c.id))[0].objectives).toEqual(["說明流體鑲嵌模型", "比較主動與被動運輸"]);
    expect(button("評分")?.disabled).toBe(false);
    expect(document.querySelector(".cov-check")).not.toBeNull();
    // 📖 課程簡介
    act(() => button("課程簡介")!.click());
    await waitFor(() => !!document.querySelector(".lecture-inline"));
    expect(document.querySelector(".lecture-inline")?.textContent).toContain("範圍：第 3 章");
  });

  it("改了學習目標：舊的涵蓋度結果作廢；白板存在筆記自己的資料夾", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store, "細胞");
    const n0 = await createNote(store, c.id, "細胞膜");
    await setNoteObjectives(store, c.id, n0.id, ["甲"]);
    const n = (await listNotes(store, c.id))[0];
    const board = "我的講解：甲";
    const cov: CoverageResult = { version: 1, time: "2026-11-24T10:00:00.000Z", trigger: "button", model: "m", boardHash: "x", items: [{ objective: "甲", level: "full", lines: [1], missing: "" }] } as unknown as CoverageResult;
    await saveAttemptAt(store, noteDir(c.id, n.id), { ...emptyAttempt(n.id), markdown: board, coverage: cov }, new Set());
    const { handle } = mount(store, c, n);
    await waitFor(() => !!document.querySelector(".cov-summary"));

    act(() => button("編輯學習目標")!.click());
    const ta = document.querySelector(".quick-objectives-input") as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => {
      setter.call(ta, "乙");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("儲存")!.click());
    await waitFor(() => [...document.querySelectorAll(".objectives li")].map((l) => l.textContent).join() === "乙");
    expect(document.querySelector(".cov-summary")).toBeNull();
    // 作廢也要存下來，以免把學習目標改回去再開啟時讀到舊結果。
    await act(() => handle().flush());
    const saved = await loadAttemptAt(store, noteDir(c.id, n.id), n.id);
    expect(saved.markdown).toBe(board);
    expect(saved.coverage).toBeNull();
  });

  it("評分前的涵蓋度請求失敗後，晚回來的紅筆不再寫進筆記", async () => {
    const store = new MemoryStore();
    const chapter = await createChapter(store, "細胞");
    const note = await createNote(store, chapter.id, "細胞膜");
    await setNoteObjectives(store, chapter.id, note.id, ["解釋細胞膜"]);
    const dir = noteDir(chapter.id, note.id);
    await saveAttemptAt(store, dir, { ...emptyAttempt(note.id), markdown: "細胞膜會控制物質的進出。" }, new Set());

    let redSignal: AbortSignal | null | undefined;
    let finishRed!: (response: Response) => void;
    const red = new Promise<Response>((resolve) => (finishRed = resolve));
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const { model } = JSON.parse(String(init.body)) as { model: string };
      if (model === "red") {
        redSignal = init.signal;
        return red;
      }
      expect(model).toBe("coverage");
      return Response.json({ error: { message: "涵蓋度服務出錯" } }, { status: 400 });
    });
    // 送出對話前會先查一次模型清單（每次回應的上限要看模型能輸出多少）：回空的清單，不佔用排好的回應、不算次數
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (String(url).endsWith("/models") ? Promise.resolve(Response.json({ data: [] })) : fetch(url, init as never)));
    const settings = { ...DEFAULT_SETTINGS, redPenModel: "red", coverageModel: "coverage" };
    const { handle } = mount(store, chapter, note, {
      hasKey: true,
      settings,
      connect: async (signal) => ({ settings, llm: { apiKey: "mock", baseUrl: "https://example.invalid", signal } }),
      openSettings: () => undefined,
    });
    await waitFor(() => document.querySelectorAll(".objectives li").length === 1);
    await act(async () => button("評分")!.click());
    await waitFor(() => document.body.textContent!.includes("涵蓋度服務出錯") && !button("評分")?.disabled);
    expect(redSignal).toBeDefined();
    await act(async () => finishRed(Response.json({ choices: [{ message: { content: '{"marks":[]}' } }] })));
    await act(() => handle().flush());
    expect((await loadAttemptAt(store, dir, note.id)).annotations.runs).toEqual([]);
    expect(redSignal?.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("device.json 寫不進去：評分在呼叫任何評分 API 之前就停（重試的情況見 session/programAudit2.test.ts）", async () => {
    resetDeviceIdCache();
    const store = new MemoryStore();
    const chapter = await createChapter(store, "細胞");
    const note = await createNote(store, chapter.id, "細胞膜");
    await setNoteObjectives(store, chapter.id, note.id, ["解釋細胞膜"]);
    const dir = noteDir(chapter.id, note.id);
    await saveAttemptAt(store, dir, { ...emptyAttempt(note.id), markdown: "細胞膜會控制物質的進出。" }, new Set());
    const write = store.writeBytes.bind(store);
    let broken = true;
    store.writeBytes = async (path, data) => {
      if (broken && path === "device.json") throw new Error("device.json 寫不進去");
      return write(path, data);
    };
    const fetch = vi.fn(async () => Response.json({ error: { message: "不該送出" } }, { status: 400 }));
    vi.stubGlobal("fetch", fetch);
    const settings = { ...DEFAULT_SETTINGS, redPenModel: "red", coverageModel: "coverage" };
    mount(store, chapter, note, {
      hasKey: true,
      settings,
      connect: async (signal) => ({ settings, llm: { apiKey: "mock", baseUrl: "https://example.invalid", signal } }),
      openSettings: () => undefined,
    });
    await waitFor(() => document.querySelectorAll(".objectives li").length === 1);
    await act(async () => button("評分")!.click());
    await waitFor(() => document.body.textContent!.includes("device.json 寫不進去") && !button("評分")?.disabled);
    expect(fetch).not.toHaveBeenCalled();
    resetDeviceIdCache();
  });

  it("步驟用完了（模型一直沒有輸出）：存進對話的回覆標成 exhausted，評分不算用過這個模式", async () => {
    const store = new MemoryStore();
    const chapter = await createChapter(store, "細胞");
    const note = await createNote(store, chapter.id, "細胞膜");
    await setNoteObjectives(store, chapter.id, note.id, ["解釋細胞膜"]);
    const dir = noteDir(chapter.id, note.id);
    const fetch = vi.fn(async (url: string) => (String(url).endsWith("/models") ? Response.json({ data: [] }) : Response.json({ choices: [{ message: { content: "" } }] })));
    vi.stubGlobal("fetch", fetch);
    const settings = { ...DEFAULT_SETTINGS, maxSteps: 3 };
    const { handle } = mount(store, chapter, note, {
      hasKey: true,
      settings,
      connect: async (signal) => ({ settings, llm: { apiKey: "mock", baseUrl: "https://example.invalid", signal } }),
      openSettings: () => undefined,
    });
    await waitFor(() => document.querySelectorAll(".objectives li").length === 1);
    await act(async () => button("教我下一段")!.click());
    await waitFor(() => document.body.textContent!.includes("步驟用完了") && !button("教我下一段")?.disabled);
    await act(() => handle().flush());
    const chat = (await loadAttemptAt(store, dir, note.id)).chat;
    const last = chat[chat.length - 1];
    expect(last.text).toContain("步驟用完了");
    expect(last.exhausted).toBe(true);
    expect(computeStats([], chat, []).modes.teach ?? 0).toBe(0);
  });

  it("對話裡的評分卡格式壞掉（lines: \"1\"、note: 5）：重開筆記照樣打得開，評分卡照常顯示", async () => {
    const store = new MemoryStore();
    const chapter = await createChapter(store, "細胞");
    const note = await createNote(store, chapter.id, "細胞膜");
    const dir = noteDir(chapter.id, note.id);
    const assessment = { id: "r1", deviceId: "d", projectId: chapter.id, source: "quick", packVersion: "", nodePath: note.id, sessionKind: "notes", attemptId: note.id, attemptName: "細胞膜", time: "2026-11-25T10:00:00Z", rubric: "notes-v1", score: 8, breakdown: [{ key: "correctness", label: "正確性", score: 2, max: 3, by: "llm", note: 5, lines: "1" }], strengths: [], weaknesses: [], suggestions: [], stats: {}, model: "m", checkpointSeq: 1 };
    const chat = [
      { id: "m1", role: "user", text: "評分", mode: "assess", time: "2026-11-25T10:00:00Z" },
      { id: "m2", role: "assistant", text: "評分完成：8 分", time: "2026-11-25T10:01:00Z", assessment },
    ];
    await saveAttemptAt(store, dir, { ...emptyAttempt(note.id), markdown: "細胞膜會控制物質的進出。", chat: chat as never }, new Set());
    mount(store, chapter, note);
    await waitFor(() => !!document.querySelector(".assess-card"));
    expect(document.querySelector(".assess-card")!.textContent).toContain("正確性");
  });

  it("對話的其他欄位格式壞掉（text: null、trace、outputs 是字串）：重開筆記照樣打得開，提示已經備份", async () => {
    const store = new MemoryStore();
    const chapter = await createChapter(store, "細胞");
    const note = await createNote(store, chapter.id, "細胞膜");
    const dir = noteDir(chapter.id, note.id);
    await saveAttemptAt(store, dir, { ...emptyAttempt(note.id), markdown: "細胞膜會控制物質的進出。" }, new Set());
    const chat = [
      { id: "m1", role: "user", text: "問題", time: "2026-11-25T10:00:00Z" },
      { id: "m2", role: "assistant", text: null, time: "2026-11-25T10:01:00Z", trace: "x", outputs: "a.png", actions: "x" },
      { id: "m3", role: "assistant", text: "正常的回覆", time: "2026-11-25T10:02:00Z" },
    ];
    await writeText(store, `${dir}/chat.json`, JSON.stringify(chat));
    mount(store, chapter, note);
    await waitFor(() => document.body.textContent!.includes("正常的回覆"));
    expect(document.body.textContent).toContain("已經備份成 chat.json.corrupt-");
  });

  it("紅筆、步驟紀錄的內層欄位壞掉（redPen.items: [null]、步驟的 title 是物件）：只有那一則顯示不出來，筆記照樣打得開", async () => {
    const store = new MemoryStore();
    const chapter = await createChapter(store, "細胞");
    const note = await createNote(store, chapter.id, "細胞膜");
    const dir = noteDir(chapter.id, note.id);
    await saveAttemptAt(store, dir, { ...emptyAttempt(note.id), markdown: "細胞膜會控制物質的進出。" }, new Set());
    const chat = [
      { id: "m1", role: "assistant", text: "批改完成", time: "2026-11-25T10:00:00Z", redPen: { runId: "r", trigger: "button", items: [null] } },
      { id: "m2", role: "assistant", text: "做了一些事", time: "2026-11-25T10:01:00Z", trace: [{ kind: "tool", title: { oops: true } }] },
      { id: "m3", role: "assistant", text: "正常的回覆", time: "2026-11-25T10:02:00Z" },
    ];
    await writeText(store, `${dir}/chat.json`, JSON.stringify(chat));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      mount(store, chapter, note);
      await waitFor(() => document.body.textContent!.includes("正常的回覆"));
      expect(document.querySelectorAll(".msg-broken")).toHaveLength(2);
    } finally {
      errors.mockRestore();
    }
  });

  it("附件沒有名稱（chat.json 裡 attachments: [{ id }]）：筆記照樣打得開", async () => {
    const store = new MemoryStore();
    const chapter = await createChapter(store, "細胞");
    const note = await createNote(store, chapter.id, "細胞膜");
    const dir = noteDir(chapter.id, note.id);
    await saveAttemptAt(store, dir, { ...emptyAttempt(note.id), markdown: "細胞膜會控制物質的進出。" }, new Set());
    const chat = [
      { id: "m1", role: "user", text: "看這個附件", time: "2026-11-25T10:00:00Z", attachments: [{ id: "a1" }] },
      { id: "m2", role: "assistant", text: "正常的回覆", time: "2026-11-25T10:01:00Z" },
    ];
    await writeText(store, `${dir}/chat.json`, JSON.stringify(chat));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      mount(store, chapter, note);
      await waitFor(() => document.body.textContent!.includes("正常的回覆"));
    } finally {
      errors.mockRestore();
    }
  });

  it("白板的修改紀錄不是陣列（history.json 是 {}）：筆記照樣打得開", async () => {
    const store = new MemoryStore();
    const chapter = await createChapter(store, "細胞");
    const note = await createNote(store, chapter.id, "細胞膜");
    const dir = noteDir(chapter.id, note.id);
    await saveAttemptAt(store, dir, { ...emptyAttempt(note.id), markdown: "細胞膜會控制物質的進出。" }, new Set());
    await writeText(store, `${dir}/history.json`, "{}");
    mount(store, chapter, note);
    await waitFor(() => document.body.textContent!.includes("已經備份成 history.json.corrupt-"));
  });

  it("涵蓋度有 null 項目（coverage.json 的 items: [null]）：有學習目標的筆記照樣打得開", async () => {
    const store = new MemoryStore();
    const chapter = await createChapter(store, "細胞");
    const note = await createNote(store, chapter.id, "細胞膜");
    await setNoteObjectives(store, chapter.id, note.id, ["解釋細胞膜"]);
    const dir = noteDir(chapter.id, note.id);
    await saveAttemptAt(store, dir, { ...emptyAttempt(note.id), markdown: "細胞膜會控制物質的進出。" }, new Set());
    await writeText(store, `${dir}/coverage.json`, JSON.stringify({ version: 1, time: "t", trigger: "button", boardHash: "h", items: [null] }));
    mount(store, chapter, note);
    await waitFor(() => document.body.textContent!.includes("已經備份成 coverage.json.corrupt-"));
    expect(document.querySelectorAll(".objectives li")).toHaveLength(1);
  });

  it("摘要的 turns 是物件、摘要對應到一則現有的訊息：對話框照常顯示", async () => {
    const store = new MemoryStore();
    const chapter = await createChapter(store, "細胞");
    const note = await createNote(store, chapter.id, "細胞膜");
    const dir = noteDir(chapter.id, note.id);
    const chat = [
      { id: "m1", role: "user", text: "問題", time: "2026-11-25T10:00:00Z" },
      { id: "m2", role: "assistant", text: "原本的回覆", time: "2026-11-25T10:01:00Z" },
    ];
    await saveAttemptAt(store, dir, { ...emptyAttempt(note.id), markdown: "細胞膜會控制物質的進出。", chat: chat as never }, new Set());
    await writeText(store, `${dir}/summary.json`, JSON.stringify({ upToId: "m2", turns: { n: 1 }, text: "摘要", updatedAt: "t", model: "m" }));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      mount(store, chapter, note);
      await waitFor(() => document.body.textContent!.includes("原本的回覆"));
    } finally {
      errors.mockRestore();
    }
  });
});
