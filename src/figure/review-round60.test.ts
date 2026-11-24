// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 60 輪審查（docs/review/mixed-shapes.md §69）。
 * 1. [P2] 刪除一刷、總導師對話時資料夾刪不掉：清單上的刪除標記還在，切走再回來就不能從清單打開原本的白板
 *    → 刪除資料夾失敗時拿掉刪除標記（清單改回刪除前的樣子）；畫面恢復存檔時連圖檔也重寫
 * 2. [P3] 確認刪除專案時有一筆存檔在跑，關窗等的也是同一筆；它一失敗，刪除還沒做完就問「不存直接關閉」
 *    → 存目前的畫面失敗時先等完排隊中的工作（含已經確認的刪除）再存一次，還是失敗才回報
 */
import { EditorView } from "@codemirror/view";
import { Transaction } from "@codemirror/state";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteWithView } from "../app/deleteWithView";
import { ROUND_GAP_MS, saveEverything, type SaveAllDeps } from "../app/saveEverything";
import SessionView, { type SessionHandle } from "../app/SessionView";
import { DEFAULT_SETTINGS } from "../lib/settings";
import { conversationDir, createConversation, deleteConversation, listConversations, loadConversation, saveConversation, setLastConversation } from "../mentor/store";
import type { PackJson } from "../pack/types";
import { deleteProject } from "../projects/projects";
import { attemptDir, createAttempt, deleteAttempt, hasLeftToResave, listAttempts, loadAttemptAt, resaveLeftUnsaved, saveAttemptAt, setLastAttempt } from "../session/attempts";
import type { Attempt, SessionRef } from "../session/types";
import { forgetUnsavedUnder } from "../session/unsaved";
import { writeJson } from "../storage/fs";
import { MemoryStore } from "../storage/memory";
import { trackDeletion, unblockWritesUnder, waitForAllSaves } from "../storage/saveQueue";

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

/**
 * 寫某個檔案時失敗、或停住直到放行（ok = false 時失敗）；
 * 刪除（把資料夾搬進垃圾桶）時失敗（partial：先刪掉原本的檔案再失敗）、或停住直到放行
 */
function controlledStore() {
  const store = new MemoryStore();
  const write = store.writeBytes.bind(store);
  const remove = store.remove.bind(store);
  const moveDir = store.moveDir.bind(store);
  const ctl = {
    fail: null as string | null,
    holdWrite: null as string | null,
    releaseWrite: (_ok: boolean) => undefined as void,
    removeFails: false,
    partial: false,
    holdRemove: false,
    removing: false,
    releaseRemove: () => undefined as void,
  };
  store.writeBytes = async (path: string, data: Uint8Array) => {
    if (ctl.fail && path.endsWith(ctl.fail)) throw new Error(`${ctl.fail} 寫入失敗`);
    if (ctl.holdWrite && path.endsWith(ctl.holdWrite)) {
      ctl.holdWrite = null;
      if (!(await new Promise<boolean>((r) => (ctl.releaseWrite = r)))) throw new Error("寫入失敗（停住後）");
    }
    return write(path, data);
  };
  // 刪除時整個資料夾搬進垃圾桶（第 62 輪起）：在這一步停住、失敗。
  // partial：不是一次完成的搬法（瀏覽器版是複製再刪），刪掉原本的一部分才失敗
  store.moveDir = async (from: string, to: string) => {
    if (ctl.holdRemove) {
      ctl.removing = true;
      await new Promise<void>((r) => (ctl.releaseRemove = r));
      ctl.removing = false;
    }
    if (ctl.removeFails) {
      if (ctl.partial) await remove(from);
      throw new Error("資料夾刪不掉（檔案被占用）");
    }
    return moveDir(from, to);
  };
  return { store, ctl };
}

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

function typeLine(host: HTMLElement, text: string) {
  const v = EditorView.findFromDOM(host.querySelector(".cm-editor") as HTMLElement)!;
  v.dispatch({ changes: { from: v.state.doc.length, insert: text }, annotations: [Transaction.userEvent.of("input.type")] });
}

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

const FIG = "figures/a1.svg";
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="3"/></svg>';

/** 一刷存好「原來的字」（含一張圖），設成上次打開的那一刷 */
async function savedAttempt(store: MemoryStore, projectId: string) {
  await store.writeBytes(`projects/${projectId}/pack/ch01/lecture.md`, new TextEncoder().encode("# 講義\n"));
  await writeJson(store, `projects/${projectId}/project.json`, { id: projectId, title: "測試" });
  const meta = await createAttempt(store, projectId, REF);
  const dir = attemptDir(projectId, REF, meta.id);
  const a: Attempt = { ...(await loadAttemptAt(store, dir, meta.id)), markdown: `原來的字\n![圖](${FIG})\n`, figures: { [FIG]: SVG } };
  await saveAttemptAt(store, dir, a, new Set(), { rev: { current: a.rev }, closed: () => false });
  await setLastAttempt(store, projectId, REF, meta.id);
  return { meta, dir };
}

describe("刪除資料夾失敗：清單上的刪除標記拿掉", () => {
  it("檢查者的例子（一刷）：刪除失敗後打的字存進磁碟，切走再回來（重讀清單）還能從清單打開原本的白板", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await savedAttempt(store, "p1");
    const v = mountSession(store, "p1", meta);
    await act(() => tick(50));
    ctl.removeFails = true;
    await act(() => expect(deleteWithView(v.handle(), () => deleteAttempt(store, "p1", REF, meta.id))).rejects.toThrow("資料夾刪不掉"));
    ctl.removeFails = false;
    act(() => typeLine(v.host, "新的一行\n"));
    await act(() => tick(800));
    expect((await loadAttemptAt(store, dir, meta.id)).markdown).toBe(`原來的字\n![圖](${FIG})\n新的一行\n`);
    // 重讀清單：還在，也還是上次打開的那一刷
    const { attempts, lastId } = await listAttempts(store, "p1", REF);
    expect(attempts.map((a) => a.id)).toEqual([meta.id]);
    expect(lastId).toBe(meta.id);
  });

  it("檢查者的例子（總導師對話）：刪除失敗後重讀清單還在", async () => {
    const { store, ctl } = controlledStore();
    const conv = await createConversation(store, "對話");
    const loaded = await loadConversation(store, conv.id);
    await saveConversation(store, { ...loaded, markdown: "原來的字\n" }, new Set(), { rev: { current: loaded.rev }, closed: () => false });
    await setLastConversation(store, conv.id);
    ctl.removeFails = true;
    await expect(deleteConversation(store, conv.id)).rejects.toThrow("資料夾刪不掉");
    const { list, lastId } = await listConversations(store);
    expect(list.map((c) => c.id)).toEqual([conv.id]);
    expect(lastId).toBe(conv.id);
    expect((await loadConversation(store, conv.id)).markdown).toBe("原來的字\n");
    // 刪除成功時照常從清單拿掉
    ctl.removeFails = false;
    await deleteConversation(store, conv.id);
    expect((await listConversations(store)).list).toEqual([]);
    expect(await store.list(conversationDir(conv.id))).toEqual([]);
  });

  it("清單寫不進去（刪除標記沒寫上）：只回報這個錯誤；拿掉標記也失敗時：刪除照樣算數，下次開啟 App 時再搬（第 64 輪起）", async () => {
    const { store, ctl } = controlledStore();
    const { meta } = await savedAttempt(store, "p3");
    ctl.fail = "notes/index.json";
    await expect(deleteAttempt(store, "p3", REF, meta.id)).rejects.toThrow(/^notes\/index\.json 寫入失敗$/);
    ctl.fail = null;
    // 刪除標記寫上了、資料夾刪不掉，拿掉標記時清單又寫不進去
    ctl.removeFails = true;
    ctl.holdRemove = true;
    const deleting = deleteAttempt(store, "p3", REF, meta.id);
    await tick(20);
    expect(ctl.removing).toBe(true);
    ctl.fail = "notes/index.json";
    ctl.releaseRemove();
    expect(await deleting).toEqual({ leftover: 0, deferred: true });
    ctl.fail = null;
    // 還在清單上沒有出現（不會讓人以為沒刪、又在裡面寫東西）
    expect((await listAttempts(store, "p3", REF)).attempts.map((a) => a.id)).not.toContain(meta.id);
  });

  it("刪除專案時資料夾刪掉了一部分才失敗：畫面恢復存檔時連圖檔也重寫，白板打得開、圖也在", async () => {
    // （桌面版搬資料夾是一次完成的；瀏覽器版是複製再刪，刪掉原本的一部分才失敗時，開著的那一刷由畫面重存）
    const { store, ctl } = controlledStore();
    const { meta, dir } = await savedAttempt(store, "p4");
    const v = mountSession(store, "p4", meta);
    await act(() => tick(50));
    ctl.removeFails = true;
    ctl.partial = true;
    await act(async () => {
      await expect(deleteWithView(v.handle(), () => deleteProject(store, "p4"), true)).rejects.toThrow("資料夾刪不掉");
      await tick(50);
    });
    ctl.removeFails = false;
    const back = await loadAttemptAt(store, dir, meta.id);
    expect(back.markdown).toBe(`原來的字\n![圖](${FIG})\n`);
    expect(back.figures).toEqual({ [FIG]: SVG });
  });
});

describe("存目前的畫面失敗：先等完已經確認的刪除再判斷", () => {
  it("檢查者的例子：確認刪除專案時有一筆存檔在跑，關窗等同一筆；它失敗了也等刪除做完，刪除成功就不問、直接關", async () => {
    const { store, ctl } = controlledStore();
    const { meta } = await savedAttempt(store, "p5");
    const v = mountSession(store, "p5", meta);
    await act(() => tick(50));
    // 打字後存檔，寫交易紀錄時停住
    act(() => typeLine(v.host, "新的一行\n"));
    ctl.holdWrite = "saving.json";
    void v.handle()!.flush().catch(() => undefined);
    await act(() => tick(20));
    // 確認刪除專案（先存一次：等的是同一筆）；接著關窗
    ctl.holdRemove = true;
    const deleting = settled(deleteWithView(v.handle(), () => deleteProject(store, "p5"), true));
    const closing = settled(saveEverything(appDeps(store, v.handle)));
    await act(() => tick(20));
    // 那一筆存檔失敗：刪除還沒做完，關窗不問、繼續等
    await act(async () => {
      ctl.releaseWrite(false);
      await tick(50);
    });
    expect(ctl.removing).toBe(true);
    expect(closing.done).toBe(false);
    // 刪除成功：畫面已經停止存檔，沒有要保留的內容，直接關
    await act(async () => {
      ctl.releaseRemove();
      await tick(50);
    });
    expect(deleting.error).toBeUndefined();
    expect(closing.value).toBeNull();
    expect(await store.list("projects/p5")).toEqual([]);
  });

  it("刪除失敗、恢復後的存檔也失敗：照常回報（選「等一下」）", async () => {
    const { store, ctl } = controlledStore();
    const { meta } = await savedAttempt(store, "p6");
    const v = mountSession(store, "p6", meta);
    await act(() => tick(50));
    act(() => typeLine(v.host, "新的一行\n"));
    ctl.fail = "saving.json";
    ctl.holdRemove = true;
    ctl.removeFails = true;
    const deleting = settled(deleteWithView(v.handle(), () => deleteProject(store, "p6"), true));
    await act(() => tick(20));
    const closing = settled(saveEverything(appDeps(store, v.handle)));
    await act(async () => {
      ctl.releaseRemove();
      await tick(100);
    });
    expect(deleting.error).toBeInstanceOf(Error);
    expect(closing.value).toBe("saving.json 寫入失敗");
    expect(v.handle()!.pending()).toBe(true);
    ctl.fail = null;
  });

  it("存目前的畫面失敗、有正在進行的刪除：等它做完再存一次，那一次成功就不問；沒有正在進行的刪除：馬上回報", async () => {
    let calls = 0;
    const log: string[] = [];
    const deps: SaveAllDeps = {
      flush: async () => {
        log.push("flush");
        if (++calls === 1) throw new Error("暫時寫不進去");
      },
      waitAll: async () => (log.push("waitAll"), waitForAllSaves()),
      pending: () => false,
      saveLeft: async () => (log.push("saveLeft"), []),
      leftover: () => false,
    };
    let finish!: () => void;
    const deleting = trackDeletion(() => new Promise<void>((r) => (finish = r)));
    const saving = settled(saveEverything(deps));
    await tick(20);
    expect(saving.done).toBe(false);
    finish();
    await deleting;
    await tick(ROUND_GAP_MS * 2);
    expect(saving.value).toBeNull();
    // 先等完刪除，才再存一次
    expect(log).toEqual(["flush", "waitAll", "flush", "waitAll", "saveLeft", "waitAll"]);
    // 沒有正在進行的刪除：馬上回報，不再存一次
    calls = 0;
    log.length = 0;
    expect(await saveEverything(deps)).toBe("暫時寫不進去");
    expect(log).toEqual(["flush"]);
  });

  it("存目前的畫面失敗、等刪除的時候逾時：之後不再存一次", async () => {
    let flushes = 0;
    const deps: SaveAllDeps = {
      flush: async () => {
        flushes++;
        throw new Error("寫不進去");
      },
      waitAll: waitForAllSaves,
      pending: () => true,
      saveLeft: async () => [],
      leftover: () => false,
    };
    let finish!: () => void;
    const deleting = trackDeletion(() => new Promise<void>((r) => (finish = r)));
    expect(await saveEverything(deps, 200)).toMatch(/還沒完成/);
    finish();
    await deleting;
    await tick(ROUND_GAP_MS * 3);
    expect(flushes).toBe(1);
  });
});
