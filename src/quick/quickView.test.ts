// @vitest-environment jsdom
/**
 * 快速學習的筆記用和教學筆記同一個白板頁（SPEC §8.4.3）：標題區的學習目標（選填、可以編輯）、
 * 沒有學習目標時不能評分、改了學習目標舊的涵蓋度作廢、白板存在筆記的資料夾。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import SessionView, { type SessionHandle } from "../app/SessionView";

// 數學式編輯器在 jsdom 裡不能初始化（這裡用不到）
vi.mock("mathlive", () => ({ MathfieldElement: class {} }));
import { DEFAULT_SETTINGS } from "../lib/settings";
import { emptyAttempt, loadAttemptAt, saveAttemptAt } from "../session/attempts";
import type { CoverageResult } from "../session/coverage";
import { forgetUnsavedUnder } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { createChapter, createNote, listNotes, noteDir, setNoteObjectives, writeIntro } from "./store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];
afterEach(() => {
  roots.forEach((r) => act(() => r.unmount()));
  roots = [];
  forgetUnsavedUnder("quick");
  document.body.innerHTML = "";
});
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`等不到：${document.body.textContent?.slice(0, 300)}`);
    await act(() => tick(20));
  }
}

function mount(store: MemoryStore, chapter: { id: string; name: string }, note: Awaited<ReturnType<typeof createNote>>) {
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
        ai: { hasKey: false, settings: DEFAULT_SETTINGS, connect: async () => Promise.reject(new Error("沒有金鑰")), openSettings: () => undefined },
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
    // 存檔照常（白板沒改：不寫；存一次確認資料夾是筆記的）
    await act(() => handle().flush());
    const saved = await loadAttemptAt(store, noteDir(c.id, n.id), n.id);
    expect(saved.markdown).toBe(board);
  });
});
