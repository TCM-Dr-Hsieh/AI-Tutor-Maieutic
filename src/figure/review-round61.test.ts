// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 61 輪審查（docs/review/mixed-shapes.md §70）。
 * 1. [P2] 刪除沒開著的那一刷，資料夾刪到一半才失敗（Windows 逐檔刪除，遇到被占用的檔案才停）：清單還原了，
 *    重新打開只剩空白白板 → 第 62 輪起刪除先把整個資料夾搬進垃圾桶（一次改名）：有檔案被占用時整個搬不走、什麼都沒動，
 *    不會再有刪到一半的那一刷（垃圾桶清不掉的見 review-round62.test.ts）
 * 2. [P3] 刪除失敗後重存，復原紀錄寫不進去：版本號照樣更新、交易紀錄刪掉，重新打開復原步數變成 0
 *    → 復原紀錄和其他檔案一樣：寫不進去就停，交易紀錄留著、版本號不更新，重新打開照交易紀錄
 * 3. [P3] 先關窗，第一筆存檔失敗後重試時才確認刪除，再存一次也失敗就提早問
 *    → 存目前的畫面每一次失敗都一樣：有正在進行的刪除就等它做完再存，沒有才回報
 */
import { isolateHistory, undoDepth } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { Transaction } from "@codemirror/state";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteWithView } from "../app/deleteWithView";
import { ROUND_GAP_MS, saveEverything, type SaveAllDeps } from "../app/saveEverything";
import SessionView, { type SessionHandle } from "../app/SessionView";
import { DEFAULT_SETTINGS } from "../lib/settings";
import type { PackJson } from "../pack/types";
import { attemptDir, createAttempt, deleteAttempt, hasLeftToResave, listAttempts, loadAttemptAt, resaveLeftUnsaved, saveAttemptAt, setLastAttempt } from "../session/attempts";
import type { Attempt, SessionRef } from "../session/types";
import { forgetUnsavedUnder, leftUnsavedEntries, rememberUnsaved } from "../session/unsaved";
import { writeJson } from "../storage/fs";
import { MemoryStore } from "../storage/memory";
import { trackDeletion, unblockWritesUnder, waitForAllSaves, WritesBlockedError } from "../storage/saveQueue";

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
const AI = { hasKey: false, settings: DEFAULT_SETTINGS, connect: async () => Promise.reject(new Error("沒有金鑰")), openSettings: () => undefined };

/**
 * 照 Windows 的樣子：資料夾裡有被占用（locked）的檔案時，整個資料夾搬不走（改名失敗）；寫某個檔案時失敗
 */
function controlledStore() {
  const store = new MemoryStore();
  const write = store.writeBytes.bind(store);
  const moveDir = store.moveDir.bind(store);
  const ctl = { locked: null as string | null, fail: null as string | null };
  store.writeBytes = async (path: string, data: Uint8Array) => {
    if (ctl.fail && path.endsWith(ctl.fail)) throw new Error(`${ctl.fail} 寫入失敗`);
    return write(path, data);
  };
  store.moveDir = async (from: string, to: string) => {
    if (ctl.locked?.startsWith(`${from}/`)) throw new Error("檔案被占用，無法移動");
    return moveDir(from, to);
  };
  return { store, ctl };
}

const FIG = "figures/a1.svg";
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="3"/></svg>';

async function savedAttempt(store: MemoryStore, projectId: string, markdown: string) {
  const meta = await createAttempt(store, projectId, REF);
  const dir = attemptDir(projectId, REF, meta.id);
  const a: Attempt = { ...(await loadAttemptAt(store, dir, meta.id)), markdown: `${markdown}![圖](${FIG})\n`, figures: { [FIG]: SVG } };
  await saveAttemptAt(store, dir, a, new Set(), { rev: { current: a.rev }, closed: () => false });
  return { meta, dir };
}

/** 兩刷都存好；第二刷是上次打開的那一刷 */
async function twoAttempts(store: MemoryStore, projectId: string) {
  await store.writeBytes(`projects/${projectId}/pack/ch01/lecture.md`, new TextEncoder().encode("# 講義\n"));
  await writeJson(store, `projects/${projectId}/project.json`, { id: projectId, title: "測試" });
  const first = await savedAttempt(store, projectId, "第一刷\n");
  const second = await savedAttempt(store, projectId, "第二刷\n");
  await setLastAttempt(store, projectId, REF, second.meta.id);
  return { first, second };
}

describe("刪除時有檔案被占用：整個搬不走，什麼都沒動（第 62 輪起）", () => {
  it("檢查者的例子：從第一刷刪除沒開著的第二刷，裡面有檔案被占用：刪除失敗，第二刷完整留在清單上（不會只剩空白白板）；解除占用後可以再刪", async () => {
    const { store, ctl } = controlledStore();
    const { first, second } = await twoAttempts(store, "p1");
    ctl.locked = `${second.dir}/chat.json`;
    const before = (await store.list(second.dir)).map((e) => e.name);
    await expect(deleteWithView(null, () => deleteAttempt(store, "p1", REF, second.meta.id))).rejects.toThrow("檔案被占用");
    // 什麼都沒動：檔案都在、清單上還在、打得開、照常可以存檔
    expect((await store.list(second.dir)).map((e) => e.name)).toEqual(before);
    expect((await listAttempts(store, "p1", REF)).attempts.map((a) => a.id)).toEqual([first.meta.id, second.meta.id]);
    const a = await loadAttemptAt(store, second.dir, second.meta.id);
    expect(a.markdown).toBe(`第二刷\n![圖](${FIG})\n`);
    expect(a.figures).toEqual({ [FIG]: SVG });
    await saveAttemptAt(store, second.dir, { ...a, markdown: "還能存\n" }, new Set());
    // 解除占用後再刪：刪掉了
    ctl.locked = null;
    expect(await deleteAttempt(store, "p1", REF, second.meta.id)).toEqual({ leftover: 0 });
    expect((await listAttempts(store, "p1", REF)).attempts.map((a) => a.id)).toEqual([first.meta.id]);
    expect(await store.list(second.dir)).toEqual([]);
    await expect(saveAttemptAt(store, second.dir, { ...a, rev: a.rev + 1 }, new Set())).rejects.toBeInstanceOf(WritesBlockedError);
    expect((await loadAttemptAt(store, first.dir, first.meta.id)).markdown).toBe(`第一刷\n![圖](${FIG})\n`);
  });

  it("刪除成功：那一刷的待存稿一起丟掉（不會在匯出、關窗前被寫回）；刪除期間關窗會等刪除做完", async () => {
    const { store } = controlledStore();
    const { second } = await twoAttempts(store, "p2");
    rememberUnsaved(second.dir, { ...(await loadAttemptAt(store, second.dir, second.meta.id)), markdown: "沒存成功的\n" }, true);
    const closing = saveEverything({ flush: async () => undefined, waitAll: waitForAllSaves, pending: () => false, saveLeft: (st) => resaveLeftUnsaved(store, st), leftover: hasLeftToResave });
    await deleteWithView(null, () => deleteAttempt(store, "p2", REF, second.meta.id));
    expect(await closing).toBeNull();
    expect(leftUnsavedEntries()).toEqual([]);
  });
});

/** 照 App 的做法畫出家教的畫面 */
function mountSession(store: MemoryStore, projectId: string, meta: Awaited<ReturnType<typeof createAttempt>>) {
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
        ai: AI,
        onBusyChange: () => undefined,
        onHandle: (h) => void (h && (handle = h)),
        onAssessed: () => undefined,
      }),
    ),
  );
  return { host, root, handle: () => handle };
}

const editorOf = (host: HTMLElement) => EditorView.findFromDOM(host.querySelector(".cm-editor") as HTMLElement)!;

/** 打一行字，成為單獨的一個復原步驟 */
function typeStep(host: HTMLElement, text: string) {
  const v = editorOf(host);
  v.dispatch({ changes: { from: v.state.doc.length, insert: text }, annotations: [Transaction.userEvent.of("input.type"), isolateHistory.of("full")] });
}

describe("復原紀錄寫不進去：交易紀錄留著，重新打開照它", () => {
  it("檢查者的例子：白板有 2 步復原，重存時 undo.json 被占用：重新打開還是 2 步，版本號對得上", async () => {
    const { store, ctl } = controlledStore();
    await store.writeBytes("projects/p5/pack/ch01/lecture.md", new TextEncoder().encode("# 講義\n"));
    const meta = await createAttempt(store, "p5", REF);
    const dir = attemptDir("p5", REF, meta.id);
    let v = mountSession(store, "p5", meta);
    await act(() => tick(50));
    act(() => typeStep(v.host, "第一行\n"));
    act(() => typeStep(v.host, "第二行\n"));
    await act(() => v.handle()!.flush());
    expect(undoDepth(editorOf(v.host).state)).toBe(2);
    // undo.json 被占用時再存一次（例如刪除失敗後畫面恢復存檔，或任何一次存檔）
    ctl.fail = "undo.json";
    act(() => typeStep(v.host, "第三行\n"));
    await act(() => v.handle()!.flush());
    expect(v.handle()!.pending()).toBe(false);
    ctl.fail = null;
    // 交易紀錄留著（版本號比 meta.json 新）
    expect(await store.exists(`${dir}/saving.json`)).toBe(true);
    // 重新打開：3 步都在
    act(() => v.root.unmount());
    roots = roots.filter((r) => r !== v.root);
    v = mountSession(store, "p5", meta);
    await act(() => tick(50));
    expect(editorOf(v.host).state.doc.toString()).toBe("第一行\n第二行\n第三行\n");
    expect(undoDepth(editorOf(v.host).state)).toBe(3);
    // 之後存成功：檔案寫齊、交易紀錄刪掉，重新打開照樣 3 步
    await act(async () => {
      typeStep(v.host, "第四行\n");
      await v.handle()!.flush();
    });
    expect(await store.exists(`${dir}/saving.json`)).toBe(false);
    const back = await loadAttemptAt(store, dir, meta.id);
    expect(back.markdown).toBe("第一行\n第二行\n第三行\n第四行\n");
    expect(back.undo).toBeDefined();
  });
});

describe("存目前的畫面每一次失敗都一樣：有正在進行的刪除就先等它做完", () => {
  it("檢查者的例子：先關窗，存檔失敗；再存一次之前才確認刪除，那一次也失敗：照樣等刪除做完才判斷", async () => {
    const log: string[] = [];
    let calls = 0;
    const finishers: Array<() => void> = [];
    const startDeletion = () => void trackDeletion(() => new Promise<void>((r) => finishers.push(r)));
    // 一開始已經有一個刪除在等（先確認的那一個）
    startDeletion();
    const deps: SaveAllDeps = {
      flush: async () => {
        log.push("flush");
        calls++;
        // 第二次存檔時又確認了一個刪除，這一次也失敗
        if (calls === 2) startDeletion();
        if (calls <= 2) throw new Error(`第 ${calls} 次寫不進去`);
      },
      waitAll: async () => (log.push("waitAll"), waitForAllSaves()),
      pending: () => false,
      saveLeft: async () => [],
      leftover: () => false,
    };
    let result: string | null | undefined;
    void saveEverything(deps).then((r) => (result = r));
    await tick(20);
    finishers[0]();
    await tick(ROUND_GAP_MS * 2);
    // 第二次也失敗：第二個刪除還沒做完，不問
    expect(calls).toBe(2);
    expect(result).toBeUndefined();
    finishers[1]();
    await tick(ROUND_GAP_MS * 2);
    expect(result).toBeNull();
    expect(calls).toBe(3);
  });

  it("有正在進行的刪除時一直失敗、等待又馬上完成：每次再存之前停一下（計時照常跑、會逾時），不會卡住", async () => {
    let calls = 0;
    const deps: SaveAllDeps = {
      flush: async () => {
        // （一直馬上重試時，第 10,000 次就讓它成功，測試才不會卡住）
        if (++calls > 10_000) return;
        throw new Error("寫不進去");
      },
      waitAll: async () => undefined,
      pending: () => false,
      saveLeft: async () => [],
      leftover: () => false,
    };
    let finish!: () => void;
    const deleting = trackDeletion(() => new Promise<void>((r) => (finish = r)));
    let ticks = 0;
    const iv = setInterval(() => ticks++, 10);
    const problem = await saveEverything(deps, 300);
    clearInterval(iv);
    finish();
    await deleting;
    expect(problem).toMatch(/還沒完成/);
    expect(ticks).toBeGreaterThan(5);
    expect(calls).toBeLessThan(300 / ROUND_GAP_MS + 3);
  });
});
