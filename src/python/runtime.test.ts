/**
 * PythonEngine（SPEC §12.9）：按了停止在每個階段都有效（下載、啟動、載入、執行）、逾時結束沙盒、
 * 檔案只傳一次、沙盒送回來的資料當成不可信。沙盒與快取用假的（Pyodide 本身在瀏覽器實測）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LockFile } from "./packages";
import type { PyRequest } from "./worker";

const h = vi.hoisted(() => {
  const NO_REPLY = Symbol("no reply");
  type Handler = (req: PyRequest) => unknown;
  const state = {
    NO_REPLY,
    handler: (() => NO_REPLY) as Handler,
    sent: [] as Array<PyRequest & { transfer: unknown[] }>,
    disposed: 0,
    sandboxes: 0,
    /** 下載：預設馬上完成；設成 "wait" 時等到按停止 */
    download: "done" as "done" | "wait",
    downloads: 0,
    /** 讀核心檔案（啟動時）：有值時等它完成才讀完 */
    coreWait: null as Promise<void> | null,
    coreReads: 0,
    /** 套件清單接下來幾次讀到時是壞的（已刪除） */
    lockBad: 0,
    /** 啟動時讀核心檔案、載入時讀套件檔案：接下來幾次是壞的（已刪除） */
    coreBad: 0,
    packageBad: 0,
    /** 最近建立的沙盒的通道（測試自己回覆用） */
    port: null as null | { onmessage: ((e: { data: unknown }) => void) | null },
    CachedFileError: class CachedFileError extends Error {},
  };
  return state;
});

vi.mock("./sandbox", () => ({
  createSandbox: vi.fn(async () => {
    h.sandboxes++;
    const port = {
      onmessage: null as ((e: { data: unknown }) => void) | null,
      postMessage(msg: PyRequest, transfer: unknown[] = []) {
        h.sent.push({ ...msg, transfer });
        const r = h.handler(msg);
        if (r === h.NO_REPLY) return;
        queueMicrotask(() => port.onmessage?.({ data: r instanceof Error ? { id: msg.id, ok: false, error: r.message } : { id: msg.id, ok: true, data: r } }));
      },
      close() {},
    };
    h.port = port;
    return { port, dispose: () => h.disposed++ };
  }),
}));

const pkg = (name: string, depends: string[] = []) => ({ name, version: "1", file_name: `${name}-1.whl`, sha256: `sha-${name}`, depends, imports: [name] });
const LOCK: LockFile = { info: { python: "3.14.2" }, packages: { numpy: pkg("numpy"), pandas: pkg("pandas", ["numpy"]), matplotlib: pkg("matplotlib", ["numpy"]) } };

vi.mock("./cache", () => ({
  cacheAvailable: () => true,
  removeOldVersions: async () => undefined,
  CachedFileError: h.CachedFileError,
  downloadFiles: vi.fn(async (_files: unknown, _p: unknown, signal?: AbortSignal) => {
    h.downloads++;
    if (h.download === "done") return 0;
    return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new DOMException("已取消下載", "AbortError"))));
  }),
  readVerified: async (files: Array<{ url: string }>) => {
    if (files.some((f) => f.url.endsWith("pyodide-lock.json") && files.length === 1)) {
      if (h.lockBad > 0) {
        h.lockBad--;
        throw new h.CachedFileError("已下載的檔案檢查不符（pyodide-lock.json），已刪除");
      }
      return [{ url: files[0].url, type: "application/json", bytes: new TextEncoder().encode(JSON.stringify(LOCK)).buffer }];
    }
    if (files.some((f) => f.url.endsWith("pyodide.mjs"))) {
      h.coreReads++;
      if (h.coreWait) await h.coreWait;
      if (h.coreBad > 0) {
        h.coreBad--;
        throw new h.CachedFileError("已下載的檔案檢查不符（pyodide-lock.json），已刪除");
      }
    } else if (h.packageBad > 0) {
      h.packageBad--;
      throw new h.CachedFileError("已下載的檔案檢查不符（pandas-1.whl），已刪除");
    }
    return files.map((f) => ({ url: f.url, type: "application/octet-stream", bytes: new ArrayBuffer(1) }));
  },
}));

const { PythonEngine, PythonTimeoutError, toRunOutput } = await import("./runtime");

/** 正常回覆：init、imports（照程式裡的 import）、load、run */
const okHandler = (overrides: Partial<Record<PyRequest["type"], unknown>> = {}) => (req: PyRequest) => {
  if (req.type in overrides) return overrides[req.type];
  if (req.type === "init") return { python: "3.14.2" };
  if (req.type === "imports") return [...req.code.matchAll(/import (\w+)/g)].map((m) => m[1]);
  if (req.type === "load") return null;
  return { stdout: "ok\n", results: [], outputs: [], seconds: 0.1 };
};

const runReq = (code: string, signal?: AbortSignal, timeoutSec = 60) => ({ code, files: [], timeoutSec, signal });
const types = () => h.sent.map((m) => m.type);

beforeEach(() => {
  h.handler = okHandler();
  h.sent = [];
  h.disposed = 0;
  h.sandboxes = 0;
  h.download = "done";
  h.downloads = 0;
  h.coreWait = null;
  h.coreReads = 0;
  h.lockBad = 0;
  h.coreBad = 0;
  h.packageBad = 0;
});

describe("PythonEngine：停止、逾時", () => {
  it("啟動中按停止：馬上停（不等啟動逾時），沙盒收掉", async () => {
    h.handler = okHandler({ init: h.NO_REPLY });
    const engine = new PythonEngine();
    const ac = new AbortController();
    const p = engine.run(runReq("print(1)", ac.signal));
    await vi.waitFor(() => expect(types()).toEqual(["init"]));
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(h.disposed).toBe(1);
  });

  it("載入套件中按停止：馬上停，沙盒收掉；下一次從新的沙盒開始（全新的變數）", async () => {
    h.handler = okHandler({ load: h.NO_REPLY });
    const engine = new PythonEngine();
    const ac = new AbortController();
    const p = engine.run(runReq("import pandas", ac.signal));
    await vi.waitFor(() => expect(types()).toContain("load"));
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(h.disposed).toBe(1);
    h.handler = okHandler();
    const again = await engine.run(runReq("import pandas"));
    expect(again.freshState).toBe(true);
    expect(h.sandboxes).toBe(2);
  });

  it("下載中按停止：停止下載，沙盒和變數留著", async () => {
    const engine = new PythonEngine();
    await engine.run(runReq("x = 1"));
    h.download = "wait";
    const ac = new AbortController();
    const p = engine.run(runReq("import pandas", ac.signal));
    await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(h.disposed).toBe(0);
  });

  it("執行中按停止、逾時：沙盒收掉", async () => {
    h.handler = okHandler({ run: h.NO_REPLY });
    const engine = new PythonEngine();
    const ac = new AbortController();
    const p = engine.run(runReq("while True: pass", ac.signal));
    await vi.waitFor(() => expect(types()).toContain("run"));
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(h.disposed).toBe(1);
    await expect(engine.run(runReq("while True: pass", undefined, 0.05))).rejects.toBeInstanceOf(PythonTimeoutError);
    expect(h.disposed).toBe(2);
  });

  it("讀核心檔案時按停止：馬上停（不等讀完）；讀完之後也不建立沙盒", async () => {
    let release!: () => void;
    h.coreWait = new Promise<void>((r) => (release = r));
    const engine = new PythonEngine();
    const ac = new AbortController();
    const p = engine.run(runReq("print(1)", ac.signal));
    await vi.waitFor(() => expect(h.coreReads).toBe(1));
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(h.sandboxes).toBe(0);
    // 下一次照常啟動
    h.coreWait = null;
    expect((await engine.run(runReq("print(1)"))).stdout).toBe("ok\n");
    expect(h.sandboxes).toBe(1);
  });

  it("已經按了停止：不啟動", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(new PythonEngine().run(runReq("print(1)", ac.signal))).rejects.toMatchObject({ name: "AbortError" });
    expect(h.sandboxes).toBe(0);
  });
});

describe("PythonEngine：同時有好幾個執行（AI 的 run_python 和 App 自己用的 Python，SPEC §11.5）", () => {
  /** 第一個 run 不回覆，等測試自己回 */
  const holdFirstRun = () => {
    let held: PyRequest | null = null;
    h.handler = (req) => {
      if (req.type === "run" && !held) {
        held = req;
        return h.NO_REPLY;
      }
      return okHandler()(req);
    };
    return {
      held: () => held,
      reply: () => h.port!.onmessage?.({ data: { id: held!.id, ok: true, data: { stdout: "first\n", results: [], outputs: [], seconds: 3 } } }),
    };
  };

  it("照順序一個一個跑：後面那個等前面的跑完才送進沙盒，時間上限從輪到它才算（不會因為排隊逾時、清掉沙盒）", async () => {
    const first = holdFirstRun();
    const engine = new PythonEngine();
    const a = engine.run(runReq("long_analysis()", undefined, 60));
    await vi.waitFor(() => expect(first.held()).not.toBeNull());
    const b = engine.run(runReq("print(2)", undefined, 0.05));
    await new Promise((r) => setTimeout(r, 120));
    expect(types().filter((t) => t === "run")).toHaveLength(1); // 第二個還在排隊
    expect(h.disposed).toBe(0);
    first.reply();
    expect((await a).stdout).toBe("first\n");
    expect((await b).stdout).toBe("ok\n");
    expect(h.disposed).toBe(0);
    expect(h.sandboxes).toBe(1);
  });

  it("排隊時按停止：馬上回來，正在跑的照常完成，之後的也照常排隊", async () => {
    const first = holdFirstRun();
    const engine = new PythonEngine();
    const a = engine.run(runReq("long_analysis()"));
    await vi.waitFor(() => expect(first.held()).not.toBeNull());
    const ac = new AbortController();
    const b = engine.run(runReq("print(2)", ac.signal));
    const c = engine.run(runReq("print(3)"));
    ac.abort();
    await expect(b).rejects.toMatchObject({ name: "AbortError" });
    expect(h.disposed).toBe(0);
    await new Promise((r) => setTimeout(r, 20));
    expect(types().filter((t) => t === "run")).toHaveLength(1); // 第三個等第一個跑完
    first.reply();
    expect((await a).stdout).toBe("first\n");
    expect((await c).stdout).toBe("ok\n");
    expect(types().filter((t) => t === "run")).toHaveLength(2);
  });
});

describe("PythonEngine：close（換對話、關掉、App 的 Python 閒置；2026-11-24 第二輪複查）", () => {
  it("讀核心檔案時 close：準備中、排隊中的都停止，放行之後也不會再開沙盒；之後的執行直接丟出錯誤", async () => {
    let release!: () => void;
    h.coreWait = new Promise<void>((r) => (release = r));
    const engine = new PythonEngine();
    const a = engine.run(runReq("print(1)"));
    const b = engine.run(runReq("print(2)"));
    await vi.waitFor(() => expect(h.coreReads).toBe(1));
    engine.close();
    await expect(a).rejects.toMatchObject({ name: "AbortError" });
    await expect(b).rejects.toMatchObject({ name: "AbortError" });
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(h.sandboxes).toBe(0);
    expect(h.coreReads).toBe(1);
    await expect(engine.run(runReq("print(3)"))).rejects.toThrow("Python 已停止");
    expect(h.sandboxes).toBe(0);
  });

  it("執行中 close：正在跑的、排隊中的都停止，沙盒結束、不再開新的", async () => {
    h.handler = (req) => (req.type === "run" ? h.NO_REPLY : okHandler()(req));
    const engine = new PythonEngine();
    const a = engine.run(runReq("long_analysis()"));
    await vi.waitFor(() => expect(types()).toContain("run"));
    const b = engine.run(runReq("print(2)"));
    engine.close();
    await expect(a).rejects.toMatchObject({ name: "AbortError" });
    await expect(b).rejects.toMatchObject({ name: "AbortError" });
    await new Promise((r) => setTimeout(r, 20));
    expect(h.sandboxes).toBe(1);
    expect(h.disposed).toBeGreaterThanOrEqual(1);
    expect(types().filter((t) => t === "run")).toHaveLength(1);
  });

  it("對照組：只有 dispose（逾時、按了停止）時，之後的執行照常開新的沙盒（變數清空、重新開始）", async () => {
    const engine = new PythonEngine();
    await engine.run(runReq("print(1)"));
    engine.dispose();
    expect((await engine.run(runReq("print(2)"))).stdout).toBe("ok\n");
    expect(h.sandboxes).toBe(2);
  });
});

describe("PythonEngine：把檔案傳進沙盒", () => {
  it("核心檔案在啟動時、套件檔案在載入時傳進去（transfer），同一個沙盒裡只傳一次", async () => {
    const engine = new PythonEngine();
    await engine.run(runReq("import pandas"));
    const init = h.sent.find((m) => m.type === "init")!;
    expect(init.transfer.length).toBeGreaterThan(0);
    const load = h.sent.find((m) => m.type === "load") as Extract<PyRequest, { type: "load" }> & { transfer: unknown[] };
    expect(load.files.map((f) => f.url.split("/").pop())).toEqual(["numpy-1.whl", "pandas-1.whl"]);
    expect(load.transfer).toHaveLength(2);
    h.sent = [];
    await engine.run(runReq("import pandas\nimport matplotlib"));
    const load2 = h.sent.find((m) => m.type === "load") as Extract<PyRequest, { type: "load" }>;
    expect(load2.files.map((f) => f.url.split(/[/]/).pop())).toEqual(["matplotlib-1.whl", "NotoSansTC-Regular.otf"]);
    expect(load2.font).toBeTruthy();
  });
});

describe("套件清單（pyodide-lock.json）", () => {
  it("快取裡的壞掉（檢查不符、已刪除）：同一次就重新下載再讀", async () => {
    vi.resetModules();
    const fresh = await import("./runtime");
    h.lockBad = 1;
    await fresh.ensureBase();
    // 核心、核心（重下）、基本包
    expect(h.downloads).toBe(3);
    expect((await fresh.packageIndex()).isAllowed("pandas")).toBe(true);
  });

  it("重下之後還是壞的：丟出錯誤（下一次再試）", async () => {
    vi.resetModules();
    const fresh = await import("./runtime");
    h.lockBad = 2;
    await expect(fresh.ensureBase()).rejects.toThrow(/檢查不符/);
    await expect(fresh.ensureBase()).resolves.toBe(0);
  });
});

describe("啟動、載入時才發現快取裡的檔案壞掉：同一次就重新下載再試", () => {
  it("已經用過 Python（套件清單在記憶體裡）後，新的沙盒讀到壞的核心檔案：重新下載、這次照常完成", async () => {
    await new PythonEngine().run(runReq("print(1)"));
    h.coreBad = 1;
    const before = h.downloads;
    const out = await new PythonEngine().run(runReq("print(2)"));
    expect(out.stdout).toBe("ok\n");
    // ensureBase 的兩次 + 重新下載核心檔案一次
    expect(h.downloads - before).toBe(3);
    expect(h.coreReads).toBe(3);
  });

  it("載入套件時讀到壞的套件檔案：重新下載、這次照常完成", async () => {
    h.packageBad = 1;
    const before = h.downloads;
    const out = await new PythonEngine().run(runReq("import pandas"));
    expect(out.installed).toEqual(["pandas"]);
    // ensureBase 的兩次、套件一次、重新下載一次
    expect(h.downloads - before).toBe(4);
  });

  it("重新下載後還是壞的：丟出錯誤（不無限重試）", async () => {
    h.coreBad = 2;
    await expect(new PythonEngine().run(runReq("print(1)"))).rejects.toThrow(/檢查不符/);
  });
});

describe("沙盒送回來的資料當成不可信", () => {
  it("形狀不對的欄位、項目丟掉；錯誤訊息整理過", () => {
    const out = toRunOutput({
      stdout: 5,
      error: 'Traceback (most recent call last):\n  File "/lib/python3.14/site-packages/_pyodide/_base.py", line 1, in eval_code\n    x\nNameError: name \'y\' is not defined',
      results: [
        { kind: "table", title: "t", header: ["a"], cells: [["1"]] },
        // Python 給的 Markdown 不收；形狀不對、超過 200 列的表格整張丟掉
        { kind: "table", title: "偽造", markdown: "![x](https://evil.example/x.png)" },
        { kind: "table", title: "數字", header: ["a"], cells: [[1]] },
        { kind: "table", title: "太長", header: ["a"], cells: Array.from({ length: 201 }, () => ["x"]) },
        { kind: "script", svg: "<script>" },
        null,
        { kind: "figure", title: 3, svg: "<svg/>" },
      ],
      outputs: [{ path: "a.csv", bytes: new Uint8Array([1]) }, { path: "b.csv", bytes: "not bytes" }, { path: 1, bytes: new Uint8Array([1]) }],
      seconds: "x",
    });
    expect(out.stdout).toBe("");
    expect(out.error).toBe("Traceback (most recent call last):\nNameError: name 'y' is not defined");
    expect(out.results).toEqual([
      { kind: "table", title: "t", header: ["a"], cells: [["1"]] },
      { kind: "figure", title: "", svg: "<svg/>" },
    ]);
    expect(out.outputs.map((o) => o.path)).toEqual(["a.csv"]);
    expect(out.seconds).toBe(0);
    expect(toRunOutput(null)).toEqual({ stdout: "", results: [], outputs: [], seconds: 0 });
    expect(toRunOutput({ takeError: "ValueError: x" }).error).toBe("存結果時出錯：ValueError: x");
  });
});
