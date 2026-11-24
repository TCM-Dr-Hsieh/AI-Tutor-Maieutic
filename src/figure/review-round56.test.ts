// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 56 輪審查（docs/review/mixed-shapes.md §65）。
 * 1. [P2] 講義還在載入時關窗、切走再關、講義讀不到後切走再關，接手的待存稿都不見：
 *    原本全部（講義、設定、白板）載入好才準備存檔，接手的那一份沒人存，關窗時也不算沒存成功的
 *    → 白板一讀到就準備好存檔（不等講義）
 * 2. [P2] 快速切走再回來，先開的那一次把後來那一次接手的待存稿還給背景 → 記下是哪一次打開接手的，只有那一次能還
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import SessionView, { type SessionHandle } from "../app/SessionView";

// 數學式編輯器在 jsdom 裡不能初始化（這裡只測存檔，用不到）
vi.mock("mathlive", () => ({ MathfieldElement: class {} }));
import { DEFAULT_SETTINGS } from "../lib/settings";
import type { PackJson } from "../pack/types";
import { attemptDir, createAttempt, loadAttemptAt, openAttemptAt, resaveLeftUnsaved, saveAttemptAt } from "../session/attempts";
import type { Attempt, SessionRef } from "../session/types";
import { forgetUnsavedUnder, leftUnsavedEntries } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];
afterEach(() => {
  roots.forEach((r) => act(() => r.unmount()));
  roots = [];
  forgetUnsavedUnder("projects");
  document.body.innerHTML = "";
});
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const REF: SessionRef = { kind: "notes", node: "ch01" };

/** 讀講義（lecture.md）時停住直到放行，或讀不到；寫某個檔案時失敗 */
function controlledStore() {
  const store = new MemoryStore();
  const write = store.writeBytes.bind(store);
  const read = store.readBytes.bind(store);
  const ctl = { fail: null as string | null, lectureMissing: false, release: () => undefined as void, holdLecture: true, holdMeta: false, releaseMeta: () => undefined as void };
  let held: Promise<void> | null = null;
  let heldMeta: Promise<void> | null = null;
  store.writeBytes = async (path: string, data: Uint8Array) => {
    if (ctl.fail && path.endsWith(ctl.fail)) throw new Error(`${ctl.fail} 寫入失敗`);
    return write(path, data);
  };
  store.readBytes = async (path: string) => {
    if (ctl.holdMeta && path.includes("/sessions/") && path.endsWith("meta.json")) await (heldMeta ??= new Promise<void>((r) => (ctl.releaseMeta = r)));
    if (path.endsWith("lecture.md")) {
      if (ctl.holdLecture) await (held ??= new Promise<void>((r) => (ctl.release = r)));
      if (ctl.lectureMissing) throw new Error("講義讀不到");
    }
    return read(path);
  };
  return { store, ctl };
}

/** 這一刷存好一次；再改一行，離開時存檔失敗（交易紀錄沒寫成），新的那一行只在記憶體 */
async function leftDraft(store: MemoryStore, ctl: ReturnType<typeof controlledStore>["ctl"]) {
  await store.writeBytes("projects/p/pack/ch01/lecture.md", new TextEncoder().encode("# 講義\n"));
  const meta = await createAttempt(store, "p", REF);
  const dir = attemptDir("p", REF, meta.id);
  const base: Attempt = { ...(await loadAttemptAt(store, dir, meta.id)), markdown: "舊的筆記\n" };
  const rev = { current: base.rev };
  await saveAttemptAt(store, dir, base, new Set(), { rev, closed: () => false });
  ctl.fail = "saving.json";
  await expect(saveAttemptAt(store, dir, { ...base, markdown: "舊的筆記\n新的一行\n" }, new Set(), { rev, closed: () => true })).rejects.toThrow();
  ctl.fail = null;
  expect(leftUnsavedEntries().map(([d]) => d)).toEqual([dir]);
  return { meta, dir };
}

/** 照 App 的做法畫出家教的畫面，記下它的存檔 handle */
function mount(store: MemoryStore, meta: Awaited<ReturnType<typeof createAttempt>>) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  let handle: SessionHandle | null = null;
  act(() =>
    root.render(
      createElement(SessionView, {
        store,
        place: { kind: "pack", projectId: "p", pack: { title: "測試", tree: [] } as unknown as PackJson, session: REF, attempt: meta },
        ai: { hasKey: false, settings: DEFAULT_SETTINGS, connect: async () => Promise.reject(new Error("沒有金鑰")), openSettings: () => undefined },
        onBusyChange: () => undefined,
        onHandle: (h) => void (h && (handle = h)),
        onAssessed: () => undefined,
      }),
    ),
  );
  return { root, handle: () => handle! };
}

describe("講義還在載入時：接手的待存稿照樣存", () => {
  it("檢查者的例子：講義還在等時直接關窗（存目前的畫面）：接手的內容存進磁碟", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await leftDraft(store, ctl);
    const v = mount(store, meta);
    await act(() => tick(20));
    // 白板讀到、接手了；講義還在等
    expect(leftUnsavedEntries()).toEqual([]);
    expect(v.handle().pending()).toBe(true);
    await act(() => v.handle().flush());
    expect((await loadAttemptAt(store, dir, meta.id)).markdown).toBe("舊的筆記\n新的一行\n");
    ctl.release();
  });

  it("檢查者的例子：講義還在等時切走（畫面離開）：接手的內容存進磁碟", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await leftDraft(store, ctl);
    const v = mount(store, meta);
    await act(() => tick(20));
    act(() => v.root.unmount());
    roots = roots.filter((r) => r !== v.root);
    await act(() => tick(20));
    expect((await loadAttemptAt(store, dir, meta.id)).markdown).toBe("舊的筆記\n新的一行\n");
    ctl.release();
  });

  it("檢查者的例子：講義讀不到之後切走：接手的內容存進磁碟", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await leftDraft(store, ctl);
    ctl.lectureMissing = true;
    const v = mount(store, meta);
    await act(() => tick(20));
    ctl.release();
    await act(() => tick(20));
    expect(document.body.textContent).toContain("講義讀不到");
    act(() => v.root.unmount());
    roots = roots.filter((r) => r !== v.root);
    await act(() => tick(20));
    expect((await loadAttemptAt(store, dir, meta.id)).markdown).toBe("舊的筆記\n新的一行\n");
  });

  it("白板還沒讀到就切走：讀到時接手的內容還給背景（關窗時重存）", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await leftDraft(store, ctl);
    ctl.holdMeta = true;
    const v = mount(store, meta);
    await act(() => tick(20));
    act(() => v.root.unmount());
    roots = roots.filter((r) => r !== v.root);
    ctl.holdMeta = false;
    ctl.releaseMeta();
    await act(() => tick(20));
    expect(leftUnsavedEntries().map(([d]) => d)).toEqual([dir]);
    expect(await resaveLeftUnsaved(store)).toEqual([]);
    expect((await loadAttemptAt(store, dir, meta.id)).markdown).toBe("舊的筆記\n新的一行\n");
    ctl.release();
  });

  it("切走時存不成功：內容還給背景（關窗時重存，存不成功就問）", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await leftDraft(store, ctl);
    const v = mount(store, meta);
    await act(() => tick(20));
    ctl.fail = "saving.json";
    act(() => v.root.unmount());
    roots = roots.filter((r) => r !== v.root);
    await act(() => tick(20));
    ctl.fail = null;
    expect(leftUnsavedEntries().map(([d]) => d)).toEqual([dir]);
    expect(await resaveLeftUnsaved(store)).toEqual([]);
    expect((await loadAttemptAt(store, dir, meta.id)).markdown).toBe("舊的筆記\n新的一行\n");
    ctl.release();
  });
});

describe("同一份待存稿被兩次打開接手：只有接手的那一次能還給背景", () => {
  it("檢查者的例子：先開的那一次比較晚結束、還回去時，後來那一次接手的不動；背景不重存它，畫面接著存沒有衝突", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await leftDraft(store, ctl);
    ctl.holdLecture = false;
    const first = await openAttemptAt(store, dir, meta.id);
    const second = await openAttemptAt(store, dir, meta.id);
    expect(first.restored?.markdown).toBe("舊的筆記\n新的一行\n");
    expect(second.restored?.markdown).toBe("舊的筆記\n新的一行\n");
    // 先開的那一次（已經離開）比較晚結束：還回去
    first.release();
    expect(leftUnsavedEntries()).toEqual([]);
    expect(await resaveLeftUnsaved(store)).toEqual([]);
    expect((await loadAttemptAt(store, dir, meta.id)).markdown).toBe("舊的筆記\n");
    // 後來那一次的畫面加一行再存：沒有衝突
    const rev = { current: second.disk.rev };
    await saveAttemptAt(store, dir, { ...second.restored!, markdown: "舊的筆記\n新的一行\n再加一行\n" }, new Set(), { rev, closed: () => false });
    expect((await loadAttemptAt(store, dir, meta.id)).markdown).toBe("舊的筆記\n新的一行\n再加一行\n");
    // 後來那一次自己還回去才會回到背景
    const third = await openAttemptAt(store, dir, meta.id);
    expect(third.restored).toBeNull();
  });

  it("後來那一次自己還回去：回到背景，照常重存", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await leftDraft(store, ctl);
    ctl.holdLecture = false;
    const first = await openAttemptAt(store, dir, meta.id);
    const second = await openAttemptAt(store, dir, meta.id);
    first.release();
    second.release();
    expect(leftUnsavedEntries().map(([d]) => d)).toEqual([dir]);
    expect(await resaveLeftUnsaved(store)).toEqual([]);
    expect((await loadAttemptAt(store, dir, meta.id)).markdown).toBe("舊的筆記\n新的一行\n");
  });
});
