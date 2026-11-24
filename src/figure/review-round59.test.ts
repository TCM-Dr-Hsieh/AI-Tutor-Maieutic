// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 59 輪審查（docs/review/mixed-shapes.md §68）。
 * 1. [P2] 總導師對話刪除失敗後，白板還能編輯，存檔卻一直停用（關窗也不問）
 * 2. [P2] 專案刪除失敗時，等著關窗的照樣關掉，記憶體裡的新行沒存
 *    → 刪除失敗時恢復那個畫面的存檔，畫面上的內容再存一次（不再重新載入畫面）；恢復也算在刪除裡面
 * 3. [P3] 已經確認的刪除還在等專案的鎖時，關窗不等它 → 從確認開始就算正在刪除
 */
import { readFileSync } from "node:fs";
import { EditorView } from "@codemirror/view";
import { Transaction } from "@codemirror/state";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteWithView } from "../app/deleteWithView";
import { saveEverything, type SaveAllDeps } from "../app/saveEverything";
import SessionView, { type SessionHandle } from "../app/SessionView";
import { DEFAULT_SETTINGS } from "../lib/settings";
import MentorView from "../mentor/MentorView";
import { conversationDir, createConversation, deleteConversation, loadConversation, saveConversation } from "../mentor/store";
import type { PackJson } from "../pack/types";
import { deleteProject, touchProject } from "../projects/projects";
import { attemptDir, createAttempt, deleteAttempt, hasLeftToResave, loadAttemptAt, resaveLeftUnsaved, saveAttemptAt } from "../session/attempts";
import type { Attempt, SessionRef } from "../session/types";
import { forgetUnsavedUnder, leftUnsavedEntries } from "../session/unsaved";
import { writeJson } from "../storage/fs";
import { MemoryStore } from "../storage/memory";
import { readInQueue, unblockWritesUnder, waitForAllSaves } from "../storage/saveQueue";

// 數學式編輯器在 jsdom 裡不能初始化（這裡只測存檔，用不到）
vi.mock("mathlive", () => ({ MathfieldElement: class {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];
afterEach(() => {
  roots.forEach((r) => act(() => r.unmount()));
  roots = [];
  forgetUnsavedUnder("projects");
  forgetUnsavedUnder("tutor");
  unblockWritesUnder("projects");
  document.body.innerHTML = "";
});
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const REF: SessionRef = { kind: "notes", node: "ch01" };
const AI = { hasKey: false, settings: DEFAULT_SETTINGS, connect: async () => Promise.reject(new Error("沒有金鑰")), openSettings: () => undefined };

/** 寫某個檔案時失敗、或停住直到放行；刪除資料夾時停住直到放行（ok = false 時失敗）；讀這一刷的 meta.json 時停住 */
function controlledStore() {
  const store = new MemoryStore();
  const write = store.writeBytes.bind(store);
  const read = store.readBytes.bind(store);
  const moveDir = store.moveDir.bind(store);
  const ctl = {
    fail: null as string | null,
    holdWrite: null as string | null,
    releaseWrite: () => undefined as void,
    holdRemove: false,
    removing: false,
    releaseRemove: (_ok: boolean) => undefined as void,
    holdMeta: false,
    releaseMeta: () => undefined as void,
  };
  store.writeBytes = async (path: string, data: Uint8Array) => {
    if (ctl.fail && path.endsWith(ctl.fail)) throw new Error(`${ctl.fail} 寫入失敗`);
    if (ctl.holdWrite && path.endsWith(ctl.holdWrite)) {
      ctl.holdWrite = null;
      await new Promise<void>((r) => (ctl.releaseWrite = r));
    }
    return write(path, data);
  };
  store.readBytes = async (path: string) => {
    if (ctl.holdMeta && path.includes("/sessions/") && path.endsWith("meta.json")) await new Promise<void>((r) => (ctl.releaseMeta = r));
    return read(path);
  };
  // 刪除時整個資料夾搬進垃圾桶（第 62 輪起）：在這一步停住、失敗
  store.moveDir = async (from: string, to: string) => {
    if (ctl.holdRemove) {
      ctl.removing = true;
      const ok = await new Promise<boolean>((r) => (ctl.releaseRemove = r));
      ctl.removing = false;
      if (!ok) throw new Error("刪除失敗");
    }
    return moveDir(from, to);
  };
  return { store, ctl };
}

/** 看 promise 現在有沒有結束 */
function settled<T>(p: Promise<T>) {
  const s = { done: false, value: undefined as T | undefined, error: undefined as unknown };
  void p.then(
    (v) => ((s.done = true), (s.value = v)),
    (e: unknown) => ((s.done = true), (s.error = e)),
  );
  return s;
}

/** 和 App 一樣的接法（關窗前、匯出前） */
const appDeps = (store: MemoryStore, view: () => SessionHandle | null): SaveAllDeps => ({
  flush: () => view()?.flush() ?? Promise.resolve(),
  waitAll: waitForAllSaves,
  pending: () => view()?.pending() ?? false,
  saveLeft: (stopped) => resaveLeftUnsaved(store, stopped),
  leftover: hasLeftToResave,
});

/** 在白板最後打一行字（和使用者打字一樣的交易） */
function typeLine(host: HTMLElement, text: string) {
  const v = EditorView.findFromDOM(host.querySelector(".cm-editor") as HTMLElement)!;
  v.dispatch({ changes: { from: v.state.doc.length, insert: text }, annotations: [Transaction.userEvent.of("input.type")] });
}

function mountRoot() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  return { host, root };
}

function mountSession(store: MemoryStore, projectId: string, meta: Awaited<ReturnType<typeof createAttempt>>) {
  const { host, root } = mountRoot();
  let handle: SessionHandle | null = null;
  act(() =>
    root.render(
      createElement(SessionView, {
        store,
        place: { kind: "pack", projectId: projectId, pack: { title: "測試", tree: [] } as unknown as PackJson, session: REF, attempt: meta },
        ai: AI,
        onBusyChange: () => undefined,
        onHandle: (h) => void (h && (handle = h)),
        onAssessed: () => undefined,
      }),
    ),
  );
  return { host, root, handle: () => handle };
}

/** 一刷存好「原來的字」 */
async function savedAttempt(store: MemoryStore, projectId: string, markdown = "原來的字\n") {
  await store.writeBytes(`projects/${projectId}/pack/ch01/lecture.md`, new TextEncoder().encode("# 講義\n"));
  await writeJson(store, `projects/${projectId}/project.json`, { id: projectId, title: "測試" });
  const meta = await createAttempt(store, projectId, REF);
  const dir = attemptDir(projectId, REF, meta.id);
  const a: Attempt = { ...(await loadAttemptAt(store, dir, meta.id)), markdown };
  await saveAttemptAt(store, dir, a, new Set(), { rev: { current: a.rev }, closed: () => false });
  return { meta, dir };
}

const diskOf = async (store: MemoryStore, dir: string, id: string) => (await loadAttemptAt(store, dir, id)).markdown;

describe("刪除失敗：畫面恢復存檔", () => {
  it("檢查者的例子 1：總導師對話刪除失敗（對話清單寫不進去）後打的新行，自動存檔照常存", async () => {
    const { store, ctl } = controlledStore();
    const conv = await createConversation(store, "對話");
    const loaded = await loadConversation(store, conv.id);
    await saveConversation(store, { ...loaded, markdown: "原來的字\n" }, new Set(), { rev: { current: loaded.rev }, closed: () => false });
    const { host, root } = mountRoot();
    let handle: SessionHandle | null = null;
    act(() =>
      root.render(
        createElement(MentorView, {
          store,
          conversation: conv,
          ai: AI,
          projects: [],
          onAutoRunDone: () => undefined,
          onBusyChange: () => undefined,
          onHandle: (h) => void (h && (handle = h)),
          onLink: () => undefined,
          onReport: () => undefined,
        }),
      ),
    );
    await act(() => tick(50));
    // 對話清單寫不進去：刪除失敗
    ctl.fail = "conversations/index.json";
    await act(() => expect(deleteWithView(handle, () => deleteConversation(store, conv.id))).rejects.toThrow("寫入失敗"));
    ctl.fail = null;
    // 原對話還開著，打一行新的：自動存檔照常存
    act(() => typeLine(host, "新的一行\n"));
    expect(handle!.pending()).toBe(true);
    await act(() => tick(800));
    expect((await loadConversation(store, conv.id)).markdown).toBe("原來的字\n新的一行\n");
    // 再打一行馬上關窗：存好才關
    act(() => typeLine(host, "第二行\n"));
    let problem: string | null = "還沒完成";
    await act(async () => void (problem = await saveEverything(appDeps(store, () => handle))));
    expect(problem).toBeNull();
    expect((await loadConversation(store, conv.id)).markdown).toBe("原來的字\n新的一行\n第二行\n");
    expect(await store.list(conversationDir(conv.id))).not.toEqual([]);
  });

  it("檢查者的例子 2：新行只在記憶體時刪除專案，刪除途中關窗；刪除失敗後接著存好（含刪除途中打的字）才關", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await savedAttempt(store, "p2");
    const v = mountSession(store, "p2", meta);
    await act(() => tick(50));
    // 新行存不進去，只在記憶體
    ctl.fail = "saving.json";
    act(() => typeLine(v.host, "新的一行\n"));
    await act(() => tick(700));
    expect(v.handle()!.pending()).toBe(true);
    expect(await diskOf(store, dir, meta.id)).toBe("原來的字\n");
    ctl.fail = null;
    // 確認刪除專案（App 的做法：先存一次、停止存檔），刪除停在刪檔案
    ctl.holdRemove = true;
    ctl.fail = "saving.json";
    const deleting = settled(deleteWithView(v.handle(), () => deleteProject(store, "p2"), true));
    await act(() => tick(50));
    ctl.fail = null;
    expect(ctl.removing).toBe(true);
    // 刪除途中還能打字；這時候按關閉
    act(() => typeLine(v.host, "刪除途中打的字\n"));
    const closing = settled(saveEverything(appDeps(store, v.handle)));
    await act(() => tick(100));
    expect(closing.done).toBe(false);
    // 刪除失敗：專案還在，可以寫入
    await act(async () => {
      ctl.releaseRemove(false);
      await tick(100);
    });
    expect(deleting.error).toBeInstanceOf(Error);
    expect(closing.done).toBe(true);
    expect(closing.value).toBeNull();
    expect(await diskOf(store, dir, meta.id)).toBe("原來的字\n新的一行\n刪除途中打的字\n");
    expect(leftUnsavedEntries()).toEqual([]);
  });

  it("刪除一刷失敗：停止存檔時排到、被略過的那一筆，恢復後照樣存", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await savedAttempt(store, "p3");
    const v = mountSession(store, "p3", meta);
    await act(() => tick(50));
    act(() => typeLine(v.host, "新的一行\n"));
    // 這一刷的佇列卡住：存檔排在後面
    let releaseRead!: () => void;
    void readInQueue(dir, () => new Promise<void>((r) => (releaseRead = r)));
    await act(() => tick(5));
    void v.handle()!.flush().catch(() => undefined);
    expect(v.handle()!.pending()).toBe(false);
    // 確認刪除：先停止存檔（排到時略過那一筆），刪除時清單寫不進去
    ctl.fail = "notes/index.json";
    const deleting = settled(deleteWithView(v.handle(), () => deleteAttempt(store, "p3", REF, meta.id)));
    await act(async () => {
      releaseRead();
      await tick(50);
    });
    ctl.fail = null;
    expect(deleting.error).toBeInstanceOf(Error);
    await act(() => tick(50));
    expect(await diskOf(store, dir, meta.id)).toBe("原來的字\n新的一行\n");
  });

  it("白板還沒讀完時刪除失敗：恢復後沒有要存的（不會讓關窗一直等）；讀完後照常存檔", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await savedAttempt(store, "p4");
    ctl.holdMeta = true;
    const v = mountSession(store, "p4", meta);
    await act(() => tick(20));
    // （真的刪除會先等這一刷的讀取；這裡只看畫面還沒讀完時恢復存檔的做法）
    await act(() => expect(deleteWithView(v.handle(), () => Promise.reject(new Error("刪除失敗")))).rejects.toThrow("刪除失敗"));
    expect(v.handle()!.pending()).toBe(false);
    ctl.holdMeta = false;
    await act(async () => {
      ctl.releaseMeta();
      await tick(50);
    });
    act(() => typeLine(v.host, "新的一行\n"));
    await act(() => tick(800));
    expect(await diskOf(store, dir, meta.id)).toBe("原來的字\n新的一行\n");
  });
});

describe("從確認刪除開始就算正在刪除", () => {
  it("檢查者的例子 3：切換白板正在更新 project.json 時確認刪除，這時候關窗：等刪除做完才結束", async () => {
    const { store, ctl } = controlledStore();
    await savedAttempt(store, "p5");
    // 切換白板：更新 project.json（拿著專案的鎖）停在寫入
    ctl.holdWrite = "projects/p5/project.json";
    const touching = touchProject(store, "p5");
    await tick(20);
    const deleting = settled(deleteWithView(null, () => deleteProject(store, "p5")));
    await tick(20);
    // 刪除還在等鎖；這時候關窗
    const closing = settled(saveEverything(appDeps(store, () => null)));
    await tick(100);
    expect(deleting.done).toBe(false);
    expect(closing.done).toBe(false);
    ctl.releaseWrite();
    await touching;
    await tick(50);
    expect(deleting.done).toBe(true);
    expect(deleting.error).toBeUndefined();
    expect(closing.value).toBeNull();
    expect(await store.list("projects/p5")).toEqual([]);
  });

  it("刪除專案本身也是一呼叫就算正在刪除（等專案的鎖的時候也算）", async () => {
    const { store, ctl } = controlledStore();
    await savedAttempt(store, "p6");
    ctl.holdWrite = "projects/p6/project.json";
    const touching = touchProject(store, "p6");
    await tick(20);
    const deleting = deleteProject(store, "p6");
    const waiting = settled(waitForAllSaves());
    await tick(50);
    expect(waiting.done).toBe(false);
    ctl.releaseWrite();
    await touching;
    await deleting;
    await tick();
    expect(waiting.done).toBe(true);
  });

  it("刪除失敗時恢復畫面的存檔也算在刪除裡面：等所有存檔的，等到恢復之後才結束（會接著等恢復後的存檔）", async () => {
    const log: string[] = [];
    const view = {
      flush: async () => void log.push("flush"),
      discard: async () => void log.push("discard"),
      resume: () => void log.push("resume"),
    };
    let fail!: () => void;
    const deleting = deleteWithView(view, () => new Promise<void>((_, reject) => (fail = () => reject(new Error("刪除失敗")))), true);
    await tick(10);
    const waiting = settled(waitForAllSaves().then(() => [...log]));
    await tick(20);
    expect(waiting.done).toBe(false);
    fail();
    await expect(deleting).rejects.toThrow("刪除失敗");
    await tick();
    expect(waiting.value).toEqual(["flush", "discard", "resume"]);
  });

  it("App 的三個刪除都用 deleteWithView（刪除專案先存一次）；刪除失敗不再重新載入畫面", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toContain("noteLeftover(await deleteWithView(h, () => deleteAttempt(store, projectId, s, id)));");
    expect(app).toContain("noteLeftover(await deleteWithView(h, () => deleteConversation(store, id)));");
    expect(app).toMatch(/await deleteWithView\(\s+h,\s+\(\) => \{\s+cancelPackIndex\(id\);\s+return deleteProject\(store, id\);\s+\},\s+true,\s+\);/);
    expect(app).not.toContain("h.discard()");
    expect(app).not.toContain("setSessionNonce");
    for (const f of ["src/app/SessionView.tsx", "src/mentor/MentorView.tsx"]) expect(readFileSync(f, "utf8"), f).toContain("onHandle({ flush, discard, resume, stop:");
    // 總導師恢復存檔的做法和家教一樣
    const resumeOf = (f: string) => /\n {2}const resume = useCallback\(\(\) => \{[\s\S]*?\n {2}\}, \[flush\]\);\n/.exec(readFileSync(f, "utf8"))?.[0];
    expect(resumeOf("src/app/SessionView.tsx")).toContain("dirty.current = true;");
    expect(resumeOf("src/mentor/MentorView.tsx")).toBe(resumeOf("src/app/SessionView.tsx"));
  });
});
