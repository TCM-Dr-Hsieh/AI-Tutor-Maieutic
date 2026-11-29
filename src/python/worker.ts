// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/// <reference lib="webworker" />
/**
 * Python 的背景執行緒（SPEC §12.9）：載入 Pyodide、執行 AI 的程式。
 *
 * 隔離由瀏覽器平台保證，不靠拿掉全域物件：這個執行緒在沙盒 iframe 裡啟動（sandbox.ts）——
 * opaque origin 沒有任何儲存權限（App 的資料、快取、IndexedDB 都碰不到），CSP 禁止一切連網。
 *
 * 整個 pythonWorkerMain 會轉成文字（toString）放進 blob 網址執行，所以：
 * - 函式裡不能用到外面的東西（import 進來的值、這個檔案的其他函式）：需要的都由主執行緒在訊息裡給。
 * - 不能直接寫 import(…)（Vite 會改寫它）：用 new Function 產生。
 * Pyodide 的核心、套件、字型由主執行緒從快取讀出、檢查過 SHA-256 後傳進來：fetch 只在這些檔案裡找。
 */

/* ------------------------------------------------------------------------- */
/* 訊息                                                                      */
/* ------------------------------------------------------------------------- */

/** 主執行緒傳進來的一個檔案（Pyodide 的核心、套件、字型） */
export interface SentFile {
  url: string;
  type: string;
  bytes: ArrayBuffer;
}

export interface PyFileIn {
  /** 虛擬檔案系統的路徑（放在 /data 底下同一個路徑） */
  path: string;
  bytes: Uint8Array;
}

export interface PyRawResult {
  kind: "table" | "figure";
  title: string;
  /** 表格：表頭與各列的文字（純文字） */
  header?: string[];
  cells?: string[][];
  svg?: string;
}

/** 背景執行緒回傳的執行結果（錯誤訊息還沒整理） */
export interface PyWorkerOutput {
  stdout: string;
  /** 執行時的錯誤（Python 的原始訊息） */
  error?: string;
  /** 執行完取結果時的錯誤 */
  takeError?: string;
  results: PyRawResult[];
  /** /outputs 裡新增或改過的檔案（相對於 /outputs） */
  outputs: Array<{ path: string; bytes: Uint8Array }>;
  seconds: number;
}

export type PyRequest =
  | { id: number; type: "init"; indexURL: string; loader: string; module: string; files: SentFile[]; libs: Record<string, string> }
  | { id: number; type: "imports"; code: string }
  | { id: number; type: "load"; files: SentFile[]; packages: string[]; sdists: Array<{ url: string; prefix: string }>; font?: { url: string; family: string; file: string } }
  | { id: number; type: "run"; code: string; files: PyFileIn[]; reset: boolean };

export type PyResponse = { id: number; ok: true; data: unknown } | { id: number; ok: false; error: string };

/* ------------------------------------------------------------------------- */

/** 背景執行緒的全部程式（轉成文字執行；見檔案開頭） */
export function pythonWorkerMain(): void {
  interface PyProxy {
    toJs(opts?: { dict_converter?: (entries: Iterable<[unknown, unknown]>) => unknown }): unknown;
    destroy(): void;
    (...args: unknown[]): unknown;
  }
  interface PyodideAPI {
    runPython(code: string, opts?: { globals?: PyProxy }): unknown;
    runPythonAsync(code: string, opts?: { globals?: PyProxy }): Promise<unknown>;
    loadPackage(names: string[], opts?: { messageCallback?: (s: string) => void; errorCallback?: (s: string) => void }): Promise<unknown>;
    setStdout(opts: { batched: (s: string) => void }): void;
    setStderr(opts: { batched: (s: string) => void }): void;
    FS: {
      mkdirTree(path: string): void;
      writeFile(path: string, data: Uint8Array): void;
      readFile(path: string): Uint8Array;
      readdir(path: string): string[];
      stat(path: string): { mode: number; size: number; mtime: Date | number };
      isDir(mode: number): boolean;
    };
    globals: PyProxy & { get(name: string): PyProxy };
    isPyProxy?(v: unknown): v is PyProxy;
  }

  let port: MessagePort | null = null;
  // 一開始就留下：Python 的程式改了 MessagePort.prototype 也影響不到回覆
  const send = MessagePort.prototype.postMessage;
  let py: PyodideAPI | null = null;
  let globals: PyProxy | null = null;
  let fontReady = false;
  const out: string[] = [];
  /** 這次要用的檔案（網址 → 內容）：init、load 結束就清掉 */
  const files = new Map<string, { type: string; bytes: ArrayBuffer }>();
  const dynamicImport = new Function("url", "return import(url)") as (url: string) => Promise<Record<string, unknown>>;
  const encode = (s: string) => new TextEncoder().encode(s);

  const urlOf = (input: RequestInfo | URL): string => (typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  // 只能讀主執行緒給的檔案（CSP 本來就禁止連網；這裡讓 Pyodide 讀得到傳進來的檔案）
  const fileFetch = async (input: RequestInfo | URL): Promise<Response> => {
    const f = files.get(urlOf(input));
    if (!f) throw new TypeError("Python 不能連網：只能讀 App 給的檔案");
    return new Response(f.bytes, { headers: { "content-type": f.type } });
  };
  Object.defineProperty(self, "fetch", { value: fileFetch, configurable: true, writable: true });

  const fileBytes = (url: string): Uint8Array => {
    const f = files.get(url);
    if (!f) throw new Error(`缺少檔案（${url.split("/").pop()}）`);
    return new Uint8Array(f.bytes);
  };

  const newGlobals = (): void => {
    globals?.destroy();
    globals = py!.runPython("{'__name__': '__main__'}") as PyProxy;
    py!.runPython("import wb", { globals });
  };

  const init = async (req: Extract<PyRequest, { type: "init" }>): Promise<{ python: string }> => {
    const moduleUrl = (url: string) => URL.createObjectURL(new Blob([fileBytes(url) as BlobPart], { type: "text/javascript" }));
    const { loadPyodide } = (await dynamicImport(moduleUrl(req.loader))) as { loadPyodide(opts: Record<string, unknown>): Promise<PyodideAPI> };
    const createPyodideModule = (await dynamicImport(moduleUrl(req.module))).default;
    py = await loadPyodide({ indexURL: req.indexURL, createPyodideModule, env: { HOME: "/home/pyodide", MPLBACKEND: "Agg" } });
    py.setStdout({ batched: (s) => out.push(`${s}\n`) });
    py.setStderr({ batched: (s) => out.push(`${s}\n`) });
    py.FS.mkdirTree("/home/pyodide/lib");
    for (const [name, src] of Object.entries(req.libs)) py.FS.writeFile(`/home/pyodide/lib/${name}`, encode(src));
    py.FS.mkdirTree("/data");
    py.FS.mkdirTree("/outputs");
    py.runPython(`import sys, os\nsys.path.insert(0, "/home/pyodide/lib")\nos.chdir("/outputs")\nfrom pyodide.code import find_imports as _wb_find_imports`);
    newGlobals();
    return { python: String(py.runPython("import sys\nsys.version.split()[0]")) };
  };

  const imports = (code: string): string[] => {
    const find = py!.globals.get("_wb_find_imports");
    try {
      const r = find(code) as PyProxy;
      const list = r.toJs() as string[];
      r.destroy();
      return list;
    } catch {
      return []; // 語法錯誤：執行時由 Python 回報
    } finally {
      find.destroy();
    }
  };

  const load = async (req: Extract<PyRequest, { type: "load" }>): Promise<void> => {
    const errors: string[] = [];
    if (req.packages.length) await py!.loadPackage(req.packages, { messageCallback: () => undefined, errorCallback: (s) => errors.push(s) });
    if (errors.length) throw new Error(errors.join("\n"));
    // PyPI 只有原始碼包的純 Python 套件（jieba）：解開那個資料夾放進 site-packages，先編譯（不顯示舊寫法的 SyntaxWarning）
    for (const sd of req.sdists) {
      py!.FS.mkdirTree("/tmp");
      py!.FS.writeFile("/tmp/_wb_sdist.tar.gz", fileBytes(sd.url));
      py!.runPython(
        [
          "import tarfile, sys, os, compileall, warnings",
          `_prefix = ${JSON.stringify(sd.prefix)}`,
          "_top = _prefix.split('/')[0] + '/'",
          "_site = [p for p in sys.path if p.endswith('site-packages')][0]",
          "with tarfile.open('/tmp/_wb_sdist.tar.gz', 'r:gz') as _tf:",
          "    _ms = [m for m in _tf.getmembers() if m.name.startswith(_prefix) and (m.isfile() or m.isdir())]",
          "    for _m in _ms:",
          "        _m.name = _m.name[len(_top):]",
          "    _tf.extractall(_site, members=_ms, filter='data')",
          "with warnings.catch_warnings():",
          "    warnings.simplefilter('ignore')",
          "    compileall.compile_dir(os.path.join(_site, _prefix[len(_top):].rstrip('/')), quiet=1)",
          "os.remove('/tmp/_wb_sdist.tar.gz')",
        ].join("\n"),
      );
    }
    if (req.font && !fontReady) {
      // 圖表的中文字：思源黑體繁中設成預設字型；SVG 的文字轉成外框（不依賴系統字型）
      py!.FS.mkdirTree("/home/pyodide/fonts");
      const path = `/home/pyodide/fonts/${req.font.file}`;
      py!.FS.writeFile(path, fileBytes(req.font.url));
      py!.runPython(
        [
          "import matplotlib",
          "matplotlib.use('Agg')",
          "from matplotlib import font_manager as _fm",
          `_fm.fontManager.addfont(${JSON.stringify(path)})`,
          "matplotlib.rcParams['font.family'] = 'sans-serif'",
          `matplotlib.rcParams['font.sans-serif'] = [${JSON.stringify(req.font.family)}, 'DejaVu Sans']`,
          "matplotlib.rcParams['axes.unicode_minus'] = False",
          "matplotlib.rcParams['svg.fonttype'] = 'path'",
        ].join("\n"),
      );
      fontReady = true;
    }
  };

  /** /outputs 裡每個檔案的大小與修改時間 */
  const snapshot = (dir: string, into = new Map<string, string>()): Map<string, string> => {
    const fs = py!.FS;
    for (const name of fs.readdir(dir)) {
      if (name === "." || name === "..") continue;
      const p = `${dir}/${name}`;
      const st = fs.stat(p);
      if (fs.isDir(st.mode)) snapshot(p, into);
      else into.set(p, `${st.size}:${st.mtime instanceof Date ? st.mtime.getTime() : st.mtime}`);
    }
    return into;
  };

  const show = (value: unknown): string | null => {
    if (value === undefined || value === null) return null;
    if (py!.isPyProxy?.(value)) {
      const str = py!.globals.get("str");
      try {
        return String(str(value));
      } finally {
        str.destroy();
        value.destroy();
      }
    }
    return String(value);
  };

  const run = async (req: Extract<PyRequest, { type: "run" }>): Promise<PyWorkerOutput> => {
    if (req.reset || !globals) newGlobals();
    const fs = py!.FS;
    for (const f of req.files) {
      const p = `/data${f.path.startsWith("/") ? "" : "/"}${f.path}`;
      fs.mkdirTree(p.slice(0, p.lastIndexOf("/")) || "/");
      fs.writeFile(p, f.bytes);
    }
    const before = snapshot("/outputs");
    out.length = 0;
    const t0 = performance.now();
    let error: string | undefined;
    try {
      // 最後一行是運算式時，顯示它的值（像筆記本）
      const last = show(await py!.runPythonAsync(req.code, { globals: globals! }));
      if (last != null) out.push(`${last}\n`);
    } catch (e) {
      error = String((e as Error).message ?? e);
    }
    const seconds = (performance.now() - t0) / 1000;
    let results: PyRawResult[] = [];
    let takeError: string | undefined;
    try {
      const taken = py!.runPython("import wb as _wb_mod\n_wb_mod._take()") as PyProxy;
      results = taken.toJs({ dict_converter: Object.fromEntries }) as PyRawResult[];
      taken.destroy();
    } catch (e) {
      takeError = String((e as Error).message ?? e);
    }
    const after = snapshot("/outputs");
    const outputs: PyWorkerOutput["outputs"] = [];
    for (const [p, sig] of after) if (before.get(p) !== sig) outputs.push({ path: p.slice("/outputs/".length), bytes: fs.readFile(p) });
    return { stdout: out.join(""), error, takeError, results, outputs, seconds };
  };

  const handle = async (req: PyRequest): Promise<void> => {
    try {
      let data: unknown;
      if (req.type === "init" || req.type === "load") for (const f of req.files) files.set(f.url, { type: f.type, bytes: f.bytes });
      if (req.type === "init") data = await init(req);
      else if (!py) throw new Error("Python 還沒啟動");
      else if (req.type === "imports") data = imports(req.code);
      else if (req.type === "load") data = await load(req);
      else data = await run(req);
      const transfer = req.type === "run" ? (data as PyWorkerOutput).outputs.map((o) => o.bytes.buffer as ArrayBuffer) : [];
      send.call(port!, { id: req.id, ok: true, data } satisfies PyResponse, { transfer });
    } catch (err) {
      send.call(port!, { id: req.id, ok: false, error: String((err as Error).message ?? err) } satisfies PyResponse);
    } finally {
      files.clear();
    }
  };

  // 沙盒 iframe 第一個訊息給的 port：之後只透過它跟主執行緒說話
  self.addEventListener("message", (e: MessageEvent<{ port?: unknown }>) => {
    if (port || !(e.data?.port instanceof MessagePort)) return;
    port = e.data.port;
    port.onmessage = (m: MessageEvent<PyRequest>) => void handle(m.data);
  });
}
