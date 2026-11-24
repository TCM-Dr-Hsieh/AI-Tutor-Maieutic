// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 57 輪審查（docs/review/mixed-shapes.md §66）。
 * [P3] 白板還沒讀完時匯出，Markdown 少了待存的新行：匯出前先存一次畫面（還沒接手）、重存一次離開的白板
 * （等排隊中的工作時畫面才接手，重存就略過它），然後直接收集磁碟上的舊版
 * → 匯出前和關窗前用同一套（saveEverything）：每一輪最後看畫面有沒有還沒存的，畫面這時候才接手的也再存一輪
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { saveEverything } from "../app/saveEverything";
import SessionView, { type SessionHandle } from "../app/SessionView";
import { DEFAULT_SETTINGS } from "../lib/settings";
import type { PackJson } from "../pack/types";
import { attemptDir, createAttempt, loadAttemptAt, resaveLeftUnsaved, saveAttemptAt } from "../session/attempts";
import type { Attempt, SessionRef } from "../session/types";
import { forgetUnsavedUnder, leftUnsavedEntries } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { waitForAllSaves } from "../storage/saveQueue";

// 數學式編輯器在 jsdom 裡不能初始化（這裡只測存檔，用不到）
vi.mock("mathlive", () => ({ MathfieldElement: class {} }));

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

/** 讀白板（這一刷的 meta.json）時停住直到放行；寫某個檔案時失敗 */
function controlledStore() {
  const store = new MemoryStore();
  const write = store.writeBytes.bind(store);
  const read = store.readBytes.bind(store);
  const ctl = { fail: null as string | null, holdMeta: false, releaseMeta: () => undefined as void };
  let held: Promise<void> | null = null;
  store.writeBytes = async (path: string, data: Uint8Array) => {
    if (ctl.fail && path.endsWith(ctl.fail)) throw new Error(`${ctl.fail} 寫入失敗`);
    return write(path, data);
  };
  store.readBytes = async (path: string) => {
    if (ctl.holdMeta && path.includes("/sessions/") && path.endsWith("meta.json")) await (held ??= new Promise<void>((r) => (ctl.releaseMeta = r)));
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
  return { meta, dir };
}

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

describe("白板還沒讀完時匯出：匯出前的存檔照樣存到畫面接手的那一份", () => {
  it("檢查者的例子：開始存檔時白板還沒讀完，存的時候畫面才接手；存完後磁碟上（匯出讀的）有新的那一行", async () => {
    const { store, ctl } = controlledStore();
    const { meta, dir } = await leftDraft(store, ctl);
    ctl.holdMeta = true;
    const v = mount(store, meta);
    await act(() => tick(20));
    // 白板還沒讀完：畫面沒有可以存的，記憶體裡的那一份還在背景
    expect(v.handle().pending()).toBe(false);
    expect(leftUnsavedEntries().map(([d]) => d)).toEqual([dir]);
    // 匯出前的存檔（和 App 一樣的接法）
    let saving!: Promise<string | null>;
    await act(async () => {
      saving = saveEverything({
        flush: () => v.handle().flush(),
        waitAll: waitForAllSaves,
        pending: () => v.handle().pending(),
        saveLeft: () => resaveLeftUnsaved(store),
        leftover: () => leftUnsavedEntries().length > 0,
      });
      await tick(20);
      // 存的時候白板讀完、畫面接手
      ctl.holdMeta = false;
      ctl.releaseMeta();
    });
    let problem: string | null = "還沒完成";
    await act(async () => void (problem = await saving));
    expect(problem).toBeNull();
    expect((await loadAttemptAt(store, dir, meta.id)).markdown).toBe("舊的筆記\n新的一行\n");
    expect(leftUnsavedEntries()).toEqual([]);
  });

  it("匯出前、關窗前用同一套（saveEverything）", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toContain("const problem = await saveEverything(saveAll);");
    expect(app).toContain("void guardClose(getCurrentWindow(), {\n      ...saveAll,");
    expect(readFileSync("src/app/closeGuard.ts", "utf8")).toContain("const problem = await saveEverything(deps, CLOSE_WAIT_MS);");
  });
});
