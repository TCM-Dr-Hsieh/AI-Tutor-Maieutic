// @vitest-environment jsdom
/**
 * 快速學習：第一輪複查（docs/review/quick-learning.md 文末）。
 * 1. [P2] 離開章節時存檔失敗，舊頁面的重試蓋掉新頁面存好的簡介；剛離開、還在寫時打開筆記讀到上一版
 *    → 每一次修改有號碼，比已經寫進去的新才寫；沒存成功的留成待存稿，離開的頁面不再自己重試，新打開的主頁接手；讀簡介排進佇列
 * 2. [P2] 同一輪家教與紅筆批改（以及提示前的涵蓋度檢查）用不同版本的教材 → 傳這一輪重讀的教材
 * 3. [P3] 比較早開始讀的章節清單晚回來，已刪的章節又出現 → 照開始讀的順序、刪掉的不放回
 * 4. [P3] 存了學習目標，章節主頁還是舊的數量 → 存好後通知 App 重讀筆記清單
 * 5. [P3] id 叫 quick 的學習包的連結被當成快速學習 → 快速學習的連結改成 #quick/（quick.test.ts）
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

// 數學式編輯器在 jsdom 裡不能初始化（這裡用不到）
vi.mock("mathlive", () => ({ MathfieldElement: class {} }));

/** 本機的模型替身：記下紅筆批改員、涵蓋度檢查員拿到的教材；家教這一輪呼叫紅筆批改 */
const captured = vi.hoisted(() => ({ redPen: [] as string[], coverage: [] as string[], turns: 0 }));
vi.mock("../agent/loop", async (orig) => ({
  ...(await orig<typeof import("../agent/loop")>()),
  runAgentTurn: async (opts: { host: { redPenReview?: (focus?: string) => Promise<string> } }) => {
    captured.turns++;
    await opts.host.redPenReview?.("整份");
    return { reply: "好", trace: [], actions: [], steps: 1, protocol: "native" };
  },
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
    return input.objectives.map((objective) => ({ objective, level: "none", lines: [], missing: "全部" }));
  },
}));

import SessionView from "../app/SessionView";
import type { AiAccess } from "../app/ai";
import { DEFAULT_SETTINGS } from "../lib/settings";
import { emptyAttempt, saveAttemptAt } from "../session/attempts";
import { forgetUnsavedUnder } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import ChapterHome from "./ChapterHome";
import { hasLeftIntros, nextIntroSeq, rememberIntro, resaveLeftIntros, resetIntroSaves, saveIntro, takeIntroDraft } from "./introSave";
import { createChapter, createNote, listChapters, listNotes, noteDir, readIntro, setNoteObjectives, writeIntro, type ChapterMeta } from "./store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];
afterEach(() => {
  roots.forEach((r) => act(() => r.unmount()));
  roots = [];
  forgetUnsavedUnder("quick");
  resetIntroSaves();
  document.body.innerHTML = "";
});
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check: () => boolean | Promise<boolean>, ms = 3000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`等不到：${document.body.textContent?.slice(0, 300)}`);
    await act(() => tick(20));
  }
}
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
function type(el: HTMLTextAreaElement, text: string) {
  act(() => {
    setter.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** intro.md 寫入失敗、或停住直到放行；attempts 是寫 intro.md 的次數 */
function controlledStore() {
  const store = new MemoryStore();
  const write = store.writeBytes.bind(store);
  const ctl = { fail: false, hold: null as Promise<void> | null, attempts: 0 };
  store.writeBytes = async (path: string, data: Uint8Array) => {
    if (path.endsWith("intro.md")) {
      ctl.attempts++;
      if (ctl.fail) throw new Error("寫入失敗");
      if (ctl.hold) await ctl.hold;
    }
    return write(path, data);
  };
  return { store, ctl };
}

const ai = (hasKey = false): AiAccess => ({
  hasKey,
  settings: DEFAULT_SETTINGS,
  connect: async (signal: AbortSignal) => ({ settings: DEFAULT_SETTINGS, llm: { apiKey: "k", baseUrl: "http://localhost", signal } }),
  openSettings: () => undefined,
});

function mountHome(store: MemoryStore, chapter: ChapterMeta) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      createElement(ChapterHome, {
        store,
        chapter,
        notes: [],
        scores: new Map(),
        ai: ai(),
        onRename: () => undefined,
        onOpenNote: () => undefined,
        onNewNote: () => undefined,
        onDelete: () => undefined,
        onHandle: () => undefined,
      }),
    ),
  );
  const textarea = () => host.querySelector(".quick-intro") as HTMLTextAreaElement;
  return { host, root, textarea };
}

describe("1. 課程簡介的存檔：號碼、待存稿、讀取排隊", () => {
  it("比已經寫進去的舊就不寫；待存稿：離開的頁面留下的才交給新頁面，寫好比它新的就丟掉", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store);
    const s1 = nextIntroSeq();
    const s2 = nextIntroSeq();
    expect(await saveIntro(store, c.id, "新的", s2)).toBe(true);
    expect(await saveIntro(store, c.id, "舊的", s1)).toBe(false);
    expect(await readIntro(store, c.id)).toBe("新的");
    // 還開著的頁面的待存稿不交出去；離開之後才交
    const s3 = nextIntroSeq();
    rememberIntro(c.id, "第三版", s3, false);
    expect(takeIntroDraft(c.id)).toBeNull();
    rememberIntro(c.id, "第三版", s3, true);
    // 比較舊的不會蓋掉比較新的待存稿
    rememberIntro(c.id, "舊的", s1, true);
    expect(hasLeftIntros()).toBe(true);
    expect(takeIntroDraft(c.id)).toBe("第三版");
    expect(takeIntroDraft(c.id)).toBeNull();
    // 關窗、匯出前重存；寫好了就不再是待存稿
    rememberIntro(c.id, "第三版", s3, true);
    expect(await resaveLeftIntros(store)).toEqual([]);
    expect(await readIntro(store, c.id)).toBe("第三版");
    expect(hasLeftIntros()).toBe(false);
    // 已經寫過更新的，不會記成待存稿
    rememberIntro(c.id, "舊的", s1, true);
    expect(hasLeftIntros()).toBe(false);
    // 還沒寫過的章節：比較舊的（號碼小）不會蓋掉比較新的待存稿（例如舊頁面的存檔比較晚才失敗）
    const d = await createChapter(store);
    const older = nextIntroSeq();
    const newer = nextIntroSeq();
    rememberIntro(d.id, "新的草稿", newer, true);
    rememberIntro(d.id, "舊的草稿", older, true);
    expect(takeIntroDraft(d.id)).toBe("新的草稿");
  });

  it("讀簡介排在還沒寫完的存檔後面：剛離開主頁就打開筆記，讀到的是新版", async () => {
    const { store, ctl } = controlledStore();
    const c = await createChapter(store);
    await writeIntro(store, c.id, "上一版");
    let release = () => undefined as void;
    ctl.hold = new Promise<void>((r) => (release = r));
    const saving = saveIntro(store, c.id, "新版", nextIntroSeq());
    const reading = readIntro(store, c.id);
    await tick(20);
    release();
    await saving;
    expect(await reading).toBe("新版");
  });

  it("檢查者的例子：離開時存檔失敗，回到同一章接手那一份；之後輸入新的存好，舊頁面不會再寫回舊草稿", async () => {
    const { store, ctl } = controlledStore();
    const c = await createChapter(store, "細胞");
    const a = mountHome(store, c);
    await waitFor(() => !!a.textarea() && !a.textarea().disabled);
    type(a.textarea(), "第一版");
    await waitFor(async () => (await readIntro(store, c.id)) === "第一版");
    ctl.fail = true;
    type(a.textarea(), "第二版");
    act(() => a.root.unmount());
    await act(() => tick(50));
    ctl.fail = false;
    const b = mountHome(store, c);
    roots.push(b.root);
    // 新頁面接手離開時沒存成功的那一份，再存一次
    await waitFor(() => b.textarea()?.value === "第二版");
    expect(b.host.textContent).toContain("已經恢復");
    await waitFor(async () => (await readIntro(store, c.id)) === "第二版");
    type(b.textarea(), "第三版");
    await waitFor(async () => (await readIntro(store, c.id)) === "第三版");
    // 舊頁面原本 5 秒後的重試：不會發生，也不會蓋掉
    await act(() => tick(5600));
    expect(await readIntro(store, c.id)).toBe("第三版");
    expect(b.textarea().value).toBe("第三版");
  }, 15000);

  it("離開之後一直存不成功：舊頁面不再自己重試（留給新頁面、關窗前重存）", async () => {
    const { store, ctl } = controlledStore();
    const c = await createChapter(store, "細胞");
    const a = mountHome(store, c);
    await waitFor(() => !!a.textarea() && !a.textarea().disabled);
    ctl.fail = true;
    type(a.textarea(), "沒存成功的");
    act(() => a.root.unmount());
    await act(() => tick(50));
    const tried = ctl.attempts;
    expect(tried).toBe(1);
    await act(() => tick(5600));
    expect(ctl.attempts).toBe(tried);
    expect(hasLeftIntros()).toBe(true);
    ctl.fail = false;
    expect(await resaveLeftIntros(store)).toEqual([]);
    expect(await readIntro(store, c.id)).toBe("沒存成功的");
  }, 15000);
});

describe("2. 同一輪的家教、紅筆批改、提示前的涵蓋度檢查用同一版教材", () => {
  it("筆記打開之後改了課程簡介、加了共用資源：這一輪全部用新版", async () => {
    captured.redPen.length = 0;
    captured.coverage.length = 0;
    const store = new MemoryStore();
    const c = await createChapter(store, "細胞");
    const n0 = await createNote(store, c.id, "細胞膜");
    await setNoteObjectives(store, c.id, n0.id, ["說明流體鑲嵌模型"]);
    const note = (await listNotes(store, c.id))[0];
    await writeIntro(store, c.id, "舊簡介");
    await saveAttemptAt(store, noteDir(c.id, note.id), { ...emptyAttempt(note.id), markdown: "我寫的：細胞膜是磷脂雙層" }, new Set());
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        createElement(SessionView, {
          store,
          place: { kind: "quick", chapter: c, note },
          ai: ai(true),
          onBusyChange: () => undefined,
          onHandle: () => undefined,
          onAssessed: () => undefined,
        }),
      ),
    );
    await waitFor(() => !!document.querySelector(".objectives"));
    // 筆記打開之後才改（例如別的視窗）：這一輪開始時重讀
    await writeIntro(store, c.id, "新簡介");
    const hint = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("💡")) as HTMLButtonElement;
    await act(async () => hint.click());
    await waitFor(() => captured.redPen.length === 1);
    expect(captured.coverage).toHaveLength(1);
    expect(captured.coverage[0]).toContain("新簡介");
    expect(captured.redPen[0]).toContain("新簡介");
    expect(captured.redPen[0]).not.toContain("舊簡介");
  });
});

describe("3. 章節、筆記清單的讀取順序（App）", () => {
  it("章節清單照開始讀的順序放上去、刪掉的不放回；筆記清單也是", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toMatch(/const \[chapterList\] = useState\(\(\) =>\s+listApplier<ChapterMeta>\(\s+\(\) => removingChapters\.current,/);
    expect(app).toMatch(/const seq = chapterList\.start\(\);\s+await ready;\s+return chapterList\.finish\(seq, await listChapters\(store\)\);/);
    const del = app.slice(app.indexOf("const confirmDeleteChapter"), app.indexOf("const confirmDeleteNote"));
    expect(del.indexOf("removingChapters.current.add(id);")).toBeGreaterThan(0);
    expect(del.indexOf("removingChapters.current.add(id);")).toBeLessThan(del.indexOf("deleteWithView("));
    expect(del).toContain("removingChapters.current.delete(id);");
    const notes = app.slice(app.indexOf("const readQuickNotes"), app.indexOf("const reloadQuickNotes"));
    expect(notes).toContain(".filter((n) => !removingNotes.current.has(n.id))");
    expect(notes).toContain("seq > notesRead.current.applied");
    const delNote = app.slice(app.indexOf("const confirmDeleteNote"), app.indexOf("const currentChapter ="));
    expect(delNote.indexOf("removingNotes.current.add(id);")).toBeGreaterThan(0);
    expect(delNote.indexOf("removingNotes.current.add(id);")).toBeLessThan(delNote.indexOf("deleteWithView("));
  });

  it("listChapters 在刪除前開始讀、刪除後才回來：讀到的清單還有它（所以畫面要自己擋）", async () => {
    const store = new MemoryStore();
    const a = await createChapter(store);
    const early = listChapters(store);
    const { deleteChapter } = await import("./store");
    await deleteChapter(store, a.id);
    // 這個讀取在刪除之前就排好了：回傳的是刪除前的清單
    expect((await early).map((c) => c.id)).toEqual([a.id]);
    expect(await listChapters(store)).toEqual([]);
  });
});

describe("5. 對話裡的 #quick/ 連結", () => {
  it("對話框攔下 #go/ 與 #quick/ 的連結；Markdown 保留這個網址", async () => {
    const chat = readFileSync("src/app/ChatPanel.tsx", "utf8");
    expect(chat).toContain('if (!href.startsWith("#go/") && !href.startsWith("#quick/")) return;');
    const { renderMarkdown } = await import("../lib/markdown");
    expect(renderMarkdown("[細胞膜](#quick/c1/n2)")).toContain('href="#quick/c1/n2"');
  });
});

describe("4. 存了學習目標：通知 App 重讀筆記清單", () => {
  it("儲存後呼叫 onQuickNoteChanged", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store, "細胞");
    const note = await createNote(store, c.id, "細胞膜");
    const changed = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        createElement(SessionView, {
          store,
          place: { kind: "quick", chapter: c, note },
          ai: ai(),
          onBusyChange: () => undefined,
          onHandle: () => undefined,
          onAssessed: () => undefined,
          onQuickNoteChanged: changed,
        }),
      ),
    );
    await waitFor(() => !!document.querySelector(".quick-no-objectives"));
    const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label)) as HTMLButtonElement;
    act(() => button("寫學習目標").click());
    type(document.querySelector(".quick-objectives-input") as HTMLTextAreaElement, "甲\n乙");
    await act(async () => button("儲存").click());
    await waitFor(() => changed.mock.calls.length === 1);
    expect((await listNotes(store, c.id))[0].objectives).toEqual(["甲", "乙"]);
  });
});
