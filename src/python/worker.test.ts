/**
 * 沙盒裡的背景執行緒（SPEC §12.9）：程式轉成文字後自成一體（跟在沙盒裡一樣用文字執行），
 * 只透過 iframe 給的 port 說話，fetch 只讀主執行緒傳進來的檔案、用完清掉。Pyodide 用假的。
 */
import { describe, expect, it, vi } from "vitest";
import { sandboxDocument, SANDBOX_CSP, workerSource } from "./sandbox";
import type { PyResponse } from "./worker";

class FakePort {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  replies: PyResponse[] = [];
  transfers: unknown[][] = [];
  postMessage(msg: PyResponse, opts?: { transfer?: unknown[] }) {
    this.replies.push(msg);
    this.transfers.push(opts?.transfer ?? []);
  }
}

/**
 * 測試環境不能在 new Function 產生的程式裡 import：blob 網址記下內容，import 時照內容給假的模組
 * （確認背景執行緒用的是傳進來的檔案）
 */
const blobs: string[] = [];
class FakeBlob {
  constructor(public parts: Uint8Array[]) {}
}
class FakeURL {
  static createObjectURL(b: FakeBlob) {
    blobs.push(new TextDecoder().decode(b.parts[0]));
    return `fake-blob:${blobs.length - 1}`;
  }
}
const fakeImport = async (url: string) => {
  const src = blobs[Number(url.slice("fake-blob:".length))];
  if (src.includes("loadPyodide")) return { loadPyodide: (o: unknown) => (globalThis as unknown as { __wbFakePy(o: unknown): unknown }).__wbFakePy(o) };
  if (src.includes("createPyodideModule")) return { default: {} };
  throw new Error(`不是傳進來的模組：${url}`);
};
const FakeFunction = function (...args: string[]) {
  if (args.join("|") === "url|return import(url)") return fakeImport;
  return Function(...args);
};

const BASE = "https://cdn.example/pyodide/";
const enc = new TextEncoder();
const file = (url: string, text: string) => ({ url, type: "text/javascript", bytes: enc.encode(text).buffer as ArrayBuffer });

function fakePyodide() {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>(["/"]);
  let stdout: (s: string) => void = () => undefined;
  const proxy = (v: unknown) => ({ toJs: () => v, destroy() {} });
  const py = {
    fetched: [] as string[],
    files,
    setStdout(o: { batched: (s: string) => void }) {
      stdout = o.batched;
    },
    setStderr() {},
    FS: {
      mkdirTree: (p: string) => dirs.add(p),
      writeFile: (p: string, d: Uint8Array) => files.set(p, d),
      readFile: (p: string) => files.get(p)!,
      readdir: (dir: string) => [".", "..", ...[...files.keys()].filter((k) => k.startsWith(`${dir}/`) && !k.slice(dir.length + 1).includes("/")).map((k) => k.slice(dir.length + 1))],
      stat: (p: string) => ({ mode: dirs.has(p) ? 1 : 0, size: files.get(p)?.length ?? 0, mtime: 0 }),
      isDir: (m: number) => m === 1,
    },
    runPython(code: string) {
      if (code.includes("'__name__'")) return proxy(null);
      if (code.includes("sys.version")) return "3.14.2";
      if (code.includes("_take()")) return proxy([{ kind: "table", title: "t", header: ["a"], cells: [["1"]] }]);
      return undefined;
    },
    globals: { get: () => Object.assign(() => proxy(["pandas"]), { destroy() {} }) },
    async runPythonAsync() {
      stdout("hi");
      files.set("/outputs/a.csv", enc.encode("1,2"));
      return undefined;
    },
    loadPackage: async () => undefined,
  };
  return py;
}

async function startWorker() {
  const listeners: Array<(e: { data: unknown }) => void> = [];
  const self = { addEventListener: (_t: string, fn: (e: { data: unknown }) => void) => listeners.push(fn) } as unknown as { fetch(u: string): Promise<Response> };
  // 跟沙盒裡一樣：只有這段文字，外面的東西都拿不到
  new Function("self", "MessagePort", "URL", "Blob", "Function", workerSource())(self, FakePort, FakeURL, FakeBlob, FakeFunction);
  const port = new FakePort();
  listeners.forEach((fn) => fn({ data: { port: { not: "a port" } } }));
  listeners.forEach((fn) => fn({ data: { port } }));
  let id = 0;
  const call = async (msg: Record<string, unknown>) => {
    const n = port.replies.length;
    port.onmessage!({ data: { ...msg, id: ++id } });
    await vi.waitFor(() => expect(port.replies.length).toBe(n + 1), { timeout: 5000 });
    return port.replies[n];
  };
  return { self, port, call };
}

describe("沙盒裡的背景執行緒", () => {
  it("轉成文字執行：啟動前拒絕；啟動時只讀得到傳進來的檔案，用完清掉；執行結果從 port 回傳", async () => {
    const py = fakePyodide();
    const { self, port, call } = await startWorker();
    expect(await call({ type: "imports", code: "import pandas" })).toEqual({ id: 1, ok: false, error: "Python 還沒啟動" });

    (globalThis as Record<string, unknown>).__wbFakePy = async (opts: { indexURL: string }) => {
      const lock = await (await self.fetch(`${opts.indexURL}pyodide-lock.json`)).text();
      py.fetched.push(lock);
      await expect(self.fetch("https://example.com/")).rejects.toThrow(/不能連網/);
      return py;
    };
    const init = await call({
      type: "init",
      indexURL: BASE,
      loader: `${BASE}pyodide.mjs`,
      module: `${BASE}pyodide.asm.mjs`,
      files: [file(`${BASE}pyodide.mjs`, "export function loadPyodide() {}"), file(`${BASE}pyodide.asm.mjs`, "export default function createPyodideModule() {}"), file(`${BASE}pyodide-lock.json`, '{"lock":1}')],
      libs: { "wb.py": "# wb" },
    });
    expect(init).toEqual({ id: 2, ok: true, data: { python: "3.14.2" } });
    expect(py.fetched).toEqual(['{"lock":1}']);
    expect(new TextDecoder().decode(py.files.get("/home/pyodide/lib/wb.py"))).toBe("# wb");
    // 用完就清掉：之後讀不到
    await expect(self.fetch(`${BASE}pyodide-lock.json`)).rejects.toThrow(/不能連網/);

    expect(await call({ type: "imports", code: "import pandas" })).toEqual({ id: 3, ok: true, data: ["pandas"] });

    const run = await call({ type: "run", code: "x", files: [{ path: "/this/attachments/a.csv", bytes: enc.encode("x,y") }], reset: false });
    expect(run.ok).toBe(true);
    const data = (run as { data: { stdout: string; outputs: Array<{ path: string }>; results: unknown[] } }).data;
    expect(data.stdout).toBe("hi\n");
    expect(data.outputs.map((o) => o.path)).toEqual(["a.csv"]);
    expect(data.results).toHaveLength(1);
    expect(port.transfers.at(-1)).toHaveLength(1);
    expect(new TextDecoder().decode(py.files.get("/data/this/attachments/a.csv"))).toBe("x,y");
    delete (globalThis as Record<string, unknown>).__wbFakePy;
  });

  it("沙盒的頁面：CSP 禁止連網、只能用 blob 建立背景執行緒", () => {
    expect(SANDBOX_CSP).toContain("connect-src 'none'");
    expect(SANDBOX_CSP).toContain("default-src 'none'");
    expect(SANDBOX_CSP).not.toMatch(/https?:|\*/);
    const doc = sandboxDocument();
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf("<script>"));
    expect(workerSource()).not.toMatch(/__vite|__name\(|import\.meta/);
  });
});
