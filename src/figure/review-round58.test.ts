// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 58 輪審查（docs/review/mixed-shapes.md §67）。
 * 1. [P2] 刪除有待存稿的專案時關窗，App 卡住：刪除期間寫入被封鎖，關窗前的存檔一直重試同一份草稿
 *    （每一次都馬上被擋下又加回去，整個程式卡在這個迴圈，刪除、逾時都不會繼續）
 *    → 正在刪除、已經刪除的不重存、不算沒存成功；關窗、匯出前等刪除做完；兩輪之間停一下
 * 2. [P3] 匯出逾時後，卡住的讀取恢復時舊流程照樣重存草稿 → 回傳之後（包括逾時）這一次的流程停下來
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROUND_GAP_MS, saveEverything, type SaveAllDeps } from "../app/saveEverything";
import SessionView, { type SessionHandle } from "../app/SessionView";
import { DEFAULT_SETTINGS } from "../lib/settings";
import type { PackJson } from "../pack/types";
import { deleteProject } from "../projects/projects";
import { attemptDir, createAttempt, deleteAttempt, deleteFolderSafely, hasLeftToResave, loadAttemptAt, resaveLeftUnsaved, saveAttemptAt } from "../session/attempts";
import type { Attempt, SessionRef } from "../session/types";
import { forgetUnsavedUnder, leftUnsavedEntries, rememberUnsaved, stillUnsaved } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { blockWritesUnder, readInQueue, unblockWritesUnder, waitForAllSaves } from "../storage/saveQueue";

// 數學式編輯器在 jsdom 裡不能初始化（這裡只測存檔，用不到）
vi.mock("mathlive", () => ({ MathfieldElement: class {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];
afterEach(() => {
  roots.forEach((r) => act(() => r.unmount()));
  roots = [];
  forgetUnsavedUnder("projects");
  unblockWritesUnder("projects");
  document.body.innerHTML = "";
});
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const REF: SessionRef = { kind: "notes", node: "ch01" };

/** 刪除資料夾時停住直到放行（ok = false 時刪除失敗；存檔最後刪掉交易紀錄不算）；寫某個檔案時失敗；記下寫了哪些檔案 */
function controlledStore() {
  const store = new MemoryStore();
  const write = store.writeBytes.bind(store);
  const moveDir = store.moveDir.bind(store);
  const ctl = { fail: null as string | null, writes: [] as string[], holdRemove: false, removing: false, releaseRemove: (_ok: boolean) => undefined as void };
  store.writeBytes = async (path: string, data: Uint8Array) => {
    ctl.writes.push(path);
    if (ctl.fail && path.endsWith(ctl.fail)) throw new Error(`${ctl.fail} 寫入失敗`);
    return write(path, data);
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

/** 這一刷存好一次；再改一行，離開時存檔失敗（交易紀錄沒寫成），新的那一行只在記憶體（離開的白板的待存稿） */
async function leftDraft(store: MemoryStore, ctl: ReturnType<typeof controlledStore>["ctl"], projectId: string) {
  await store.writeBytes(`projects/${projectId}/pack/ch01/lecture.md`, new TextEncoder().encode("# 講義\n"));
  const meta = await createAttempt(store, projectId, REF);
  const dir = attemptDir(projectId, REF, meta.id);
  const base: Attempt = { ...(await loadAttemptAt(store, dir, meta.id)), markdown: "舊的筆記\n" };
  const rev = { current: base.rev };
  await saveAttemptAt(store, dir, base, new Set(), { rev, closed: () => false });
  ctl.fail = "saving.json";
  await expect(saveAttemptAt(store, dir, { ...base, markdown: "舊的筆記\n新的一行\n" }, new Set(), { rev, closed: () => true })).rejects.toThrow();
  ctl.fail = null;
  expect(leftUnsavedEntries().map(([d]) => d)).toEqual([dir]);
  return { meta, dir };
}

/** 和 App 一樣的接法（關窗前、匯出前）；重存一直被叫就停下來（原本會卡在迴圈裡，測試本身也會卡住） */
function appDeps(store: MemoryStore, view?: () => SessionHandle | null): SaveAllDeps & { rounds: number } {
  const d = {
    rounds: 0,
    flush: () => view?.()?.flush() ?? Promise.resolve(),
    waitAll: waitForAllSaves,
    pending: () => view?.()?.pending() ?? false,
    saveLeft: (stopped: () => boolean) => (++d.rounds > 50 ? Promise.reject(new Error("一直重試同一份")) : resaveLeftUnsaved(store, stopped)),
    leftover: hasLeftToResave,
  };
  return d;
}

/** 看 promise 現在有沒有結束 */
function settled<T>(p: Promise<T>) {
  const s = { done: false, value: undefined as T | undefined };
  void p.then((v) => ((s.done = true), (s.value = v)));
  return s;
}

function mount(store: MemoryStore, projectId: string, meta: Awaited<ReturnType<typeof createAttempt>>) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  let handle: SessionHandle | null = null;
  act(() =>
    root.render(
      createElement(SessionView, {
        store,
        place: { kind: "pack", projectId: projectId, pack: { title: "測試", tree: [] } as unknown as PackJson, session: REF, attempt: meta },
        ai: { hasKey: false, settings: DEFAULT_SETTINGS, connect: async () => Promise.reject(new Error("沒有金鑰")), openSettings: () => undefined },
        onBusyChange: () => undefined,
        onHandle: (h) => void (h && (handle = h)),
        onAssessed: () => undefined,
      }),
    ),
  );
  return { root, handle: () => handle };
}

describe("刪除途中關窗：不重試被擋下的草稿，等刪除做完", () => {
  it("檢查者的例子：刪除有待存稿的專案，刪除途中關窗：等刪除做完才結束，沒有重存、沒有卡住", async () => {
    const { store, ctl } = controlledStore();
    const { dir } = await leftDraft(store, ctl, "p1");
    ctl.holdRemove = true;
    const deleting = deleteProject(store, "p1");
    await tick(20);
    expect(ctl.removing).toBe(true);
    ctl.writes = [];
    // 刪除途中按關閉
    const deps = appDeps(store);
    const saving = settled(saveEverything(deps));
    await tick(100);
    // 還在等刪除（不會先關掉、讓專案只刪一半），也沒有一直重試
    expect(saving.done).toBe(false);
    expect(deps.rounds).toBe(0);
    ctl.releaseRemove(true);
    await deleting;
    await tick(20);
    expect(saving.done).toBe(true);
    expect(saving.value).toBeNull();
    expect(deps.rounds).toBe(1);
    // 被刪掉的那一刷沒有被寫回來，待存稿一起丟掉
    expect(ctl.writes.filter((p) => p.startsWith(dir))).toEqual([]);
    expect(await store.list("projects/p1")).toEqual([]);
    expect(leftUnsavedEntries()).toEqual([]);
  });

  it("刪除失敗：專案還在，關窗前接著把草稿存好", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await leftDraft(store, ctl, "p2");
    ctl.holdRemove = true;
    const deleting = deleteProject(store, "p2");
    await tick(20);
    const deps = appDeps(store);
    const saving = saveEverything(deps);
    await tick(50);
    ctl.releaseRemove(false);
    await expect(deleting).rejects.toThrow("刪除失敗");
    expect(await saving).toBeNull();
    expect((await loadAttemptAt(store, dir, meta.id)).markdown).toBe("舊的筆記\n新的一行\n");
    expect(leftUnsavedEntries()).toEqual([]);
  });

  it("寫入被封鎖、沒有刪除在進行的草稿（已經刪除的地方）：不重存、不算沒存成功，馬上結束", async () => {
    const { store, ctl } = controlledStore();
    const { dir } = await leftDraft(store, ctl, "p3");
    const entry = leftUnsavedEntries()[0][1];
    blockWritesUnder("projects/p3");
    expect(hasLeftToResave()).toBe(false);
    ctl.writes = [];
    const deps = appDeps(store);
    expect(await saveEverything(deps)).toBeNull();
    expect(deps.rounds).toBe(1);
    // 沒有排重存（原本每一輪都排一次、被擋下又換成新的一份）
    expect(stillUnsaved(dir, entry)).toBe(true);
    expect(ctl.writes).toEqual([]);
  });

  it("刪除正開著、存檔失敗過的那一刷：停止存檔的畫面不算還沒存，關窗等刪除做完就結束", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await leftDraft(store, ctl, "p4");
    // 畫面接手待存稿，0.3 秒後自動存檔時失敗（還是「還沒存」）
    ctl.fail = "saving.json";
    const v = mount(store, "p4", meta);
    await act(() => tick(400));
    expect(v.handle()!.pending()).toBe(true);
    ctl.fail = null;
    // App 刪除這一刷的做法：先停止畫面的存檔，再刪
    await act(() => v.handle()!.discard());
    expect(v.handle()!.pending()).toBe(false);
    await expect(v.handle()!.flush()).resolves.toBeUndefined();
    ctl.holdRemove = true;
    const deleting = deleteAttempt(store, "p4", REF, meta.id);
    await tick(20);
    expect(ctl.removing).toBe(true);
    const deps = appDeps(store, v.handle);
    const saving = settled(saveEverything(deps));
    await tick(100);
    expect(saving.done).toBe(false);
    ctl.releaseRemove(true);
    await deleting;
    await tick(20);
    expect(saving.value).toBeNull();
    expect(deps.rounds).toBe(1);
    expect(await store.list(dir)).toEqual([]);
  });
  it("刪除資料夾的共用做法（一刷、對話）本身也記成正在刪除：等所有存檔時會等它做完", async () => {
    const { store, ctl } = controlledStore();
    await store.writeBytes("projects/p8/x/a.json", new TextEncoder().encode("{}"));
    ctl.holdRemove = true;
    const deleting = deleteFolderSafely(store, "projects/p8/x", { path: "projects/p8/list.json", key: "attempts", id: "x" });
    await tick(20);
    expect(ctl.removing).toBe(true);
    const waiting = settled(waitForAllSaves());
    await tick(20);
    expect(waiting.done).toBe(false);
    ctl.releaseRemove(true);
    await deleting;
    await tick();
    expect(waiting.done).toBe(true);
  });
});

describe("逾時後舊流程停下來", () => {
  it("檢查者的例子：讀取卡住、匯出逾時；之後讀取恢復，舊流程不再重存草稿；接著刪除也不會卡住", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await leftDraft(store, ctl, "p5");
    // 這一刷的讀取卡住（例如畫面正在打開這一刷）
    let releaseRead!: () => void;
    void readInQueue(dir, () => new Promise<void>((r) => (releaseRead = r)));
    const deps = appDeps(store);
    expect(await saveEverything(deps, 200)).toMatch(/還沒完成/);
    expect(deps.rounds).toBe(0);
    // 讀取恢復：舊流程不再接著重存
    ctl.writes = [];
    releaseRead();
    await tick(ROUND_GAP_MS * 3);
    expect(deps.rounds).toBe(0);
    expect(ctl.writes).toEqual([]);
    expect((await loadAttemptAt(store, dir, meta.id)).markdown).toBe("舊的筆記\n");
    expect(leftUnsavedEntries().map(([d]) => d)).toEqual([dir]);
    // 之後刪除這一刷：照常做完
    await deleteAttempt(store, "p5", REF, meta.id);
    expect(await store.list(dir)).toEqual([]);
    expect(leftUnsavedEntries()).toEqual([]);
  });

  it("重存已經排進佇列、排到前就逾時：不開始寫，待存稿留著", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await leftDraft(store, ctl, "p6");
    const [, u] = leftUnsavedEntries()[0];
    let releaseRead!: () => void;
    void readInQueue(dir, () => new Promise<void>((r) => (releaseRead = r)));
    let stopped = false;
    const job = saveAttemptAt(store, dir, u.attempt, new Set(), { rev: { current: u.attempt.rev }, closed: () => true, current: () => stillUnsaved(dir, u), stopped: () => stopped });
    stopped = true;
    ctl.writes = [];
    await tick(10);
    releaseRead();
    expect(await job).toBe(u.attempt.rev);
    expect(ctl.writes).toEqual([]);
    expect((await loadAttemptAt(store, dir, meta.id)).markdown).toBe("舊的筆記\n");
    expect(stillUnsaved(dir, u)).toBe(true);
  });

  it("重存到一半逾時：正在寫的寫完，後面的不再開始", async () => {
    const { store, ctl } = controlledStore();
    const a = await leftDraft(store, ctl, "p7");
    forgetUnsavedUnder("projects/p7");
    const first = await loadAttemptAt(store, a.dir, a.meta.id);
    const second = await createAttempt(store, "p7", REF);
    const dir2 = attemptDir("p7", REF, second.id);
    const at2 = await loadAttemptAt(store, dir2, second.id);
    rememberUnsaved(a.dir, { ...first, markdown: "第一份\n" }, true);
    rememberUnsaved(dir2, { ...at2, markdown: "第二份\n" }, true);
    // 寫第一份時停住，這時候逾時
    let stopped = false;
    const write = store.writeBytes;
    let releaseWrite!: () => void;
    store.writeBytes = async (path: string, data: Uint8Array) => {
      if (path.startsWith(a.dir) && path.endsWith("saving.json")) await new Promise<void>((r) => (releaseWrite = r));
      return write(path, data);
    };
    const resaving = resaveLeftUnsaved(store, () => stopped);
    await tick(20);
    stopped = true;
    releaseWrite();
    expect(await resaving).toEqual([]);
    expect((await loadAttemptAt(store, a.dir, a.meta.id)).markdown).toBe("第一份\n");
    expect((await loadAttemptAt(store, dir2, second.id)).markdown).toBe("");
    expect(leftUnsavedEntries().map(([d]) => d)).toEqual([dir2]);
  });

  it("每一步都馬上完成、一直有還沒存的：兩輪之間停一下（計時照常跑、會逾時），回傳之後不再存", async () => {
    let flushed = 0;
    let lastStopped: (() => boolean) | null = null;
    const deps: SaveAllDeps = {
      flush: async () => {
        if (++flushed > 10_000) throw new Error("一直在跑");
      },
      waitAll: async () => undefined,
      pending: () => true,
      saveLeft: async (s) => ((lastStopped = s), []),
      leftover: () => false,
    };
    let ticks = 0;
    const iv = setInterval(() => ticks++, 10);
    const problem = await saveEverything(deps, 500);
    clearInterval(iv);
    expect(problem).toMatch(/還沒完成/);
    expect(ticks).toBeGreaterThan(10);
    expect(flushed).toBeGreaterThan(3);
    expect(flushed).toBeLessThan(500 / ROUND_GAP_MS + 3);
    const after = flushed;
    await tick(ROUND_GAP_MS * 4);
    expect(flushed).toBe(after);
    // 交給重存的「停下來了沒」也變成 true（正在重存的不再開始下一份）
    expect(lastStopped!()).toBe(true);
  });

  it("畫面停止存檔（刪除前）之後：不算還有沒存的，存檔也不回報之前沒存成功的那一筆（家教、總導師）", () => {
    for (const f of ["src/app/SessionView.tsx", "src/mentor/MentorView.tsx"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toContain("pending: () => dirty.current && !discarded.current });");
      expect(src, f).toContain(
        "    if (discarded.current) return (lastJob.current ?? Promise.resolve()).catch(() => undefined);\n    const a = attRef.current;\n    if (!a || !dirty.current) return lastJob.current ?? Promise.resolve();",
      );
    }
  });
});
