/**
 * 關閉視窗前先存好（第 47 輪審查：家教、總導師加寫一行約 0.16 秒後正常關窗，磁碟上少了那一行；
 * 復原步數已經從 2 變 1，立刻關窗後檔案還記著 2 步）。
 * 第 48 輪審查：等關窗時又打字，新的字沒存；上一次的提醒讓之後的存檔失敗直接關窗。
 * 第 49 輪審查：自動存檔已經開始時關窗，等的時候的新字沒存；按 Enter 會放棄內容；離開的白板沒存成功的內容關窗前沒有重存。
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLOSE_WAIT_MS, guardClose, type CloseDeps } from "./closeGuard";

/** 假的視窗：requestClose() 照 Tauri 的做法跑處理函式，沒有 preventDefault 就算關掉 */
function fakeWindow() {
  let handler: ((e: { preventDefault(): void }) => Promise<void>) | null = null;
  const win = {
    closed: 0,
    onCloseRequested: async (h: (e: { preventDefault(): void }) => Promise<void>) => {
      handler = h;
      return () => void (handler = null);
    },
    /** 按一次關閉；回傳這一次有沒有關掉 */
    async requestClose(): Promise<boolean> {
      let prevented = false;
      await handler!({ preventDefault: () => void (prevented = true) });
      if (!prevented) win.closed++;
      return !prevented;
    },
  };
  return win;
}

/** 假的畫面：dirty 是還沒存的修改，flush 時存掉 */
type FakeDeps = CloseDeps & { log: string[]; asked: string[]; dirty: boolean };

function deps(over: Partial<CloseDeps> = {}, answer = false): FakeDeps {
  const d: FakeDeps = {
    log: [] as string[],
    asked: [] as string[],
    dirty: true,
    flush: async () => {
      d.log.push("flush");
      d.dirty = false;
    },
    waitAll: async () => void d.log.push("waitAll"),
    pending: () => d.dirty,
    saveLeft: async () => (d.log.push("saveLeft"), [] as string[]),
    leftover: () => false,
    confirmClose: async (m: string) => {
      d.asked.push(m);
      return answer;
    },
    ...over,
  };
  return d;
}

afterEach(() => vi.useRealTimers());

describe("關窗前先存好", () => {
  it("存目前的畫面、等存檔寫完、重存離開的白板沒存成功的內容，才關", async () => {
    const win = fakeWindow();
    const d = deps();
    await guardClose(win, d);
    expect(await win.requestClose()).toBe(true);
    expect(d.log).toEqual(["flush", "waitAll", "saveLeft", "waitAll"]);
    expect(d.asked).toEqual([]);
  });

  it("剛打完字就關（存檔還在寫）：等寫完才關", async () => {
    const win = fakeWindow();
    let finish!: () => void;
    const writing = new Promise<void>((r) => (finish = r));
    const d = deps({ waitAll: () => writing });
    await guardClose(win, d);
    const closing = win.requestClose();
    await Promise.resolve();
    expect(win.closed).toBe(0);
    finish();
    expect(await closing).toBe(true);
  });

  it("等的時候又打字（畫面只標成還沒存，還沒排存檔；第 48、49 輪）：再存一次，存到沒有還沒存的才關", async () => {
    const win = fakeWindow();
    const d = deps();
    d.waitAll = async () => {
      // 前兩輪寫入時都又打了字
      if (d.log.filter((x) => x === "flush").length <= 2) d.dirty = true;
    };
    await guardClose(win, d);
    expect(await win.requestClose()).toBe(true);
    expect(d.log.filter((x) => x === "flush")).toHaveLength(3);
    expect(d.dirty).toBe(false);
  });

  it("存不成功：問使用者；選「等一下」就不關，選「不存直接關閉」就關", async () => {
    const fail = { flush: async () => Promise.reject(new Error("磁碟滿了")) };
    let win = fakeWindow();
    let d = deps(fail, false);
    await guardClose(win, d);
    expect(await win.requestClose()).toBe(false);
    expect(d.asked).toEqual(["磁碟滿了"]);
    win = fakeWindow();
    d = deps(fail, true);
    await guardClose(win, d);
    expect(await win.requestClose()).toBe(true);
  });

  it("每一次存不成功都問，不記上一次", async () => {
    const win = fakeWindow();
    let failing = true;
    const d = deps({
      flush: async () => {
        if (failing) throw new Error("磁碟滿了");
      },
      pending: () => false,
    });
    await guardClose(win, d);
    expect(await win.requestClose()).toBe(false);
    expect(await win.requestClose()).toBe(false);
    expect(d.asked).toHaveLength(2);
    failing = false;
    expect(await win.requestClose()).toBe(true);
    expect(d.asked).toHaveLength(2);
  });

  it("離開的白板沒存成功的內容：關窗前重存；重存成功就關，不成功就問（第 49 輪）", async () => {
    let win = fakeWindow();
    let resaved = 0;
    let d = deps({ saveLeft: async () => (resaved++, []) });
    await guardClose(win, d);
    expect(await win.requestClose()).toBe(true);
    expect(resaved).toBe(1);
    win = fakeWindow();
    d = deps({ saveLeft: async () => ["磁碟滿了", "暫時讀不到"] });
    await guardClose(win, d);
    expect(await win.requestClose()).toBe(false);
    expect(d.asked).toEqual(["還有 2 份離開的白板沒存成功：磁碟滿了；暫時讀不到"]);
  });

  it("存檔一直沒完成、或一直有新的修改：等 10 秒就問", async () => {
    vi.useFakeTimers();
    expect(CLOSE_WAIT_MS).toBe(10_000);
    for (const kind of ["hang", "typing"]) {
      const win = fakeWindow();
      const d = deps();
      d.waitAll =
        kind === "hang"
          ? () => new Promise<void>(() => undefined)
          : () => new Promise<void>((r) => setTimeout(() => ((d.dirty = true), r()), 100));
      await guardClose(win, d);
      const closing = win.requestClose();
      await vi.advanceTimersByTimeAsync(CLOSE_WAIT_MS - 1);
      expect(d.asked).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(await closing).toBe(false);
      expect(d.asked).toEqual(["存檔超過 10 秒還沒完成"]);
    }
  });

  it("正在存的時候又按關閉：這一次不關，等第一次存好再關", async () => {
    const win = fakeWindow();
    let finish!: () => void;
    let held = true;
    const d = deps({ waitAll: () => (held ? new Promise<void>((r) => (finish = () => ((held = false), r()))) : Promise.resolve()) });
    await guardClose(win, d);
    const first = win.requestClose();
    await Promise.resolve();
    expect(await win.requestClose()).toBe(false);
    finish();
    expect(await first).toBe(true);
    expect(win.closed).toBe(1);
  });

  it("App 的接法：目前畫面的 handle、離開的內容照匯出前的做法重存，問的是 App 內的視窗（Esc、✕ 都是等一下）；權限", () => {
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toContain("void guardClose(getCurrentWindow(), {");
    expect(app).toContain("flush: () => sessionHandle.current?.flush() ?? Promise.resolve(),");
    expect(app).toContain("waitAll: waitForAllSaves,");
    expect(app).toContain("pending: () => sessionHandle.current?.pending() ?? false,");
    // 已經離開的白板，加上章節主頁沒存成功的課程簡介（快速學習；第一輪複查）
    expect(app).toContain("saveLeft: async (stopped) => [...(await resaveLeftUnsaved(store, stopped)), ...(await resaveLeftIntros(store, stopped))],");
    expect(app).toContain("leftover: () => hasLeftToResave() || hasLeftIntros(),");
    expect(app).toMatch(/cancelLabel=\{t\("app\.closeWait"\)\}\s+danger\s+onCancel=\{\(\) => closeAsk\.answer\(false\)\}\s+onConfirm=\{\(\) => closeAsk\.answer\(true\)\}/);
    for (const f of ["src/app/SessionView.tsx", "src/mentor/MentorView.tsx"]) expect(readFileSync(f, "utf8"), f).toContain("pending: () => dirty.current && !discarded.current });");
    // 匯出前和關窗前用同一套重存
    expect(readFileSync("src/session/attempts.ts", "utf8")).toContain("const failed = await resaveLeftUnsaved(store);");
    const cap = JSON.parse(readFileSync("src-tauri/capabilities/default.json", "utf8")) as { permissions: string[] };
    expect(cap.permissions).toContain("core:window:allow-destroy");
  });
});
