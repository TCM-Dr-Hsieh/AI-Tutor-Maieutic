// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * Python 的主執行緒端（SPEC §12.9）：下載與快取、在沙盒裡啟動背景執行緒（sandbox.ts）、依程式 import 的套件
 * 下載並把檔案傳進沙盒載入、時間上限（超過就結束沙盒）。一個對話一個 PythonEngine：變數在同一個對話裡一直留著（像筆記本）。
 */
import { cacheAvailable, CachedFileError, downloadFiles, readVerified, removeOldVersions, type DownloadProgress } from "./cache";
import { CJK_FONT, CORE_FILES, PYODIDE_BASE, type PyFile } from "./manifest";
import { formatMB, PackageIndex, type LockFile } from "./packages";
import { createSandbox, type Sandbox } from "./sandbox";
import { MAX_TABLE_ROWS } from "./table";
import { cleanTraceback } from "./traceback";
import { PYPDFIUM2_STUB, WB_APP_MODULE, WB_MODULE } from "./wbModule";
import type { PyFileIn, PyRawResult, PyRequest, PyResponse, PyWorkerOutput, SentFile } from "./worker";

export type { PyFileIn, PyRawResult } from "./worker";

/** 執行結果（錯誤訊息已去掉 Pyodide 內部的呼叫紀錄） */
export interface PyRunOutput {
  stdout: string;
  error?: string;
  results: PyRawResult[];
  /** /outputs 裡新增或改過的檔案（相對於 /outputs） */
  outputs: Array<{ path: string; bytes: Uint8Array }>;
  seconds: number;
}

/** 下載或載入時給使用者看的進度（例如「第一次使用 Python：下載基本套件 12 / 46 MB」） */
export type PythonStatus = (text: string | null) => void;

export class PythonTimeoutError extends Error {
  constructor(public seconds: number) {
    super(`超過時間上限（${seconds} 秒），已停止執行；Python 的變數已清空，下一次會重新開始`);
    this.name = "PythonTimeoutError";
  }
}

/** 第一次使用時一起下載的檔案：核心、基本包、中文字型 */
function coreFiles(): PyFile[] {
  return Object.values(CORE_FILES);
}

let indexPromise: Promise<PackageIndex> | null = null;

/**
 * 套件清單（pyodide-lock.json，先確定核心檔案已下載）：先檢查 SHA-256 再解析。
 * 不符時刪掉、丟出 CachedFileError（重新下載就好；ensureBase 會自己重下一次）
 */
export async function packageIndex(): Promise<PackageIndex> {
  return (indexPromise ??= (async () => {
    const [lock] = await readVerified([CORE_FILES.lock]);
    return new PackageIndex(JSON.parse(new TextDecoder().decode(lock.bytes)) as LockFile);
  })().catch((e) => {
    indexPromise = null;
    throw e;
  }));
}

/** 基本包（第一次使用就下載）的檔案 */
export async function baseFiles(): Promise<PyFile[]> {
  const index = await packageIndex();
  return [...index.files(index.resolve(index.baseNames())), CJK_FONT];
}

/** 完整套件清單的檔案（設定的「預先下載完整套件」） */
export async function fullFiles(): Promise<PyFile[]> {
  const index = await packageIndex();
  return [...coreFiles(), ...index.files(index.resolve(index.fullNames())), CJK_FONT];
}

/** 下載核心檔案、讀出套件清單；快取裡的套件清單壞掉時（已刪除）重新下載一次 */
async function ensureCore(onProgress?: DownloadProgress, signal?: AbortSignal): Promise<number> {
  if (!cacheAvailable()) throw new Error("這個環境不能使用 Python（瀏覽器不支援 Cache Storage）");
  void removeOldVersions();
  let done = await downloadFiles(coreFiles(), onProgress, signal);
  try {
    await packageIndex();
  } catch (e) {
    if (!(e instanceof CachedFileError)) throw e;
    done += await downloadFiles(coreFiles(), onProgress, signal);
    await packageIndex();
  }
  return done;
}

/** 下載核心與基本包（第一次使用、設定裡預先下載都用這個）；回傳實際下載了多少 */
export async function ensureBase(onProgress?: DownloadProgress, signal?: AbortSignal): Promise<number> {
  const done = await ensureCore(onProgress, signal);
  return done + (await downloadFiles(await baseFiles(), onProgress, signal));
}

/** 預先下載完整套件（設定） */
export async function ensureFull(onProgress?: DownloadProgress, signal?: AbortSignal): Promise<number> {
  const done = await ensureCore(onProgress, signal);
  return done + (await downloadFiles(await fullFiles(), onProgress, signal));
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const strings = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null);

/**
 * 背景執行緒的原始結果 → 給 AI 看的（錯誤去掉 Pyodide 內部的呼叫紀錄）。
 * 沙盒送回來的都當成不可信的資料（Python 的程式可能偽造回覆）：形狀不對的欄位、項目丟掉
 */
export function toRunOutput(input: unknown): PyRunOutput {
  const raw = (input && typeof input === "object" ? input : {}) as Partial<Record<keyof PyWorkerOutput, unknown>>;
  const error = str(raw.error);
  const takeError = str(raw.takeError);
  const errors = [error ? cleanTraceback(error) : "", takeError ? `存結果時出錯：${cleanTraceback(takeError)}` : ""].filter(Boolean);
  const results: PyRawResult[] = [];
  for (const r of Array.isArray(raw.results) ? (raw.results as Array<Record<string, unknown>>) : []) {
    if (!r || typeof r !== "object") continue;
    if (r.kind === "table") {
      // 表格只收表頭與儲存格的文字（Markdown 由 App 產生）；形狀不對、超過列數上限的整張丟掉
      const header = strings(r.header);
      const cells = Array.isArray(r.cells) ? r.cells.map(strings) : null;
      if (header && cells && cells.length <= MAX_TABLE_ROWS && cells.every((c) => c)) results.push({ kind: "table", title: str(r.title) ?? "", header, cells: cells as string[][] });
    } else if (r.kind === "figure") results.push({ kind: "figure", title: str(r.title) ?? "", svg: str(r.svg) ?? "" });
  }
  const outputs: PyRunOutput["outputs"] = [];
  for (const o of Array.isArray(raw.outputs) ? (raw.outputs as Array<Record<string, unknown>>) : []) {
    if (o && typeof o.path === "string" && o.bytes instanceof Uint8Array) outputs.push({ path: o.path, bytes: o.bytes });
  }
  return { stdout: str(raw.stdout) ?? "", results, outputs, seconds: Math.max(0, num(raw.seconds) ?? 0), ...(errors.length ? { error: errors.join("\n") } : {}) };
}

/** 執行要求 */
export interface PythonRunRequest {
  code: string;
  files: PyFileIn[];
  /** 先清空變數 */
  reset?: boolean;
  /** 這次執行的時間上限（秒） */
  timeoutSec: number;
  /** 下載、載入時的進度 */
  onStatus?: PythonStatus;
  signal?: AbortSignal;
}

export interface PythonRunReport extends PyRunOutput {
  /** 這次為了 import 下載、載入的套件 */
  installed: string[];
  /** 程式 import 了不在清單裡的套件（沒有下載；Python 會報 ModuleNotFoundError） */
  rejected: string[];
  /** 這次開始前變數被清空了（第一次、逾時後、reset） */
  freshState: boolean;
}

const stopped = () => new DOMException("已停止", "AbortError");

/** 等 p 完成；按了停止就不等了，馬上丟出 AbortError（p 之後的結果不理） */
function untilAborted<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(stopped());
    if (signal.aborted) {
      p.catch(() => undefined);
      return onAbort();
    }
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;

/** 兩個停止訊號合成一個（任何一個停止就停止）；用完 release 拿掉監聽 */
function eitherSignal(a: AbortSignal | undefined, b: AbortSignal): { signal: AbortSignal; release(): void } {
  const c = new AbortController();
  const stop = () => c.abort();
  if (a?.aborted || b.aborted) stop();
  a?.addEventListener("abort", stop, { once: true });
  b.addEventListener("abort", stop, { once: true });
  return {
    signal: c.signal,
    release: () => {
      a?.removeEventListener("abort", stop);
      b.removeEventListener("abort", stop);
    },
  };
}

/** 一個對話的 Python（變數一直留著，直到逾時、按了停止、reset 或關掉對話） */
export class PythonEngine {
  private sandbox: Sandbox | null = null;
  /** 每建一次沙盒加一：舊的沙盒啟動到一半被停止時，不會接上新的 */
  private generation = 0;
  private seq = 0;
  private pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private started: Promise<void> | null = null;
  /** 已經載入沙盒的套件（Pyodide 名稱或 wheel 網址）、已經傳進去的檔案、字型 */
  private loaded = new Set<string>();
  private sent = new Set<string>();
  private fontLoaded = false;
  private ranOnce = false;
  /** close() 之後不再開沙盒 */
  private closed = false;
  /** close() 時停止所有正在跑、準備中、排隊中的執行 */
  private readonly closing = new AbortController();

  /**
   * 不再使用（換對話、關掉、App 的 Python 閒置）：正在跑的、準備中的（下載、讀檔、啟動）、排隊中的一起停止
   * （丟出 AbortError），之後的執行直接丟出錯誤。只有 dispose 的話，準備中、排隊中的之後還會再開一個沙盒
   * （2026-11-24 第二輪複查：關掉 App 的 Python 後，排著的兩筆照樣跑完，還留下一個新的沙盒）
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.closing.abort();
    this.dispose();
  }

  /** 結束沙盒（逾時、按了停止）：變數清空，下一次執行重新開始 */
  dispose(reason = "Python 已停止"): void {
    this.generation++;
    this.sandbox?.dispose();
    this.sandbox = null;
    this.started = null;
    this.loaded.clear();
    this.sent.clear();
    this.fontLoaded = false;
    this.ranOnce = false;
    for (const p of this.pending.values()) p.reject(new Error(reason));
    this.pending.clear();
  }

  private call<T>(msg: WithoutId<PyRequest>, timeoutMs?: number, onTimeout?: () => Error, transfer: Transferable[] = []): Promise<T> {
    const port = this.sandbox?.port;
    if (!port) return Promise.reject(new Error("Python 還沒啟動"));
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      this.pending.set(id, {
        resolve: (v) => {
          if (timer) clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          if (timer) clearTimeout(timer);
          reject(e);
        },
      });
      if (timeoutMs) {
        timer = setTimeout(() => {
          const err = onTimeout?.() ?? new Error("Python 沒有回應");
          this.pending.delete(id);
          this.dispose();
          reject(err);
        }, timeoutMs);
      }
      port.postMessage({ ...msg, id } as PyRequest, transfer);
    });
  }

  private onMessage = (e: MessageEvent<PyResponse>) => {
    const msg = e.data;
    if (!msg || typeof msg !== "object" || typeof msg.id !== "number") return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.data);
    else p.reject(new Error(String(msg.error)));
  };

  private start(onStatus?: PythonStatus, signal?: AbortSignal): Promise<void> {
    if (this.closed) return Promise.reject(new Error("Python 已停止"));
    if (this.started) return this.started;
    const gen = ++this.generation;
    this.started = (async () => {
      onStatus?.("啟動 Python…");
      const files = await readVerified(coreFiles(), signal);
      // 讀檔時按了停止（這次啟動已經作廢）：不建立沙盒
      if (gen !== this.generation) throw stopped();
      const sandbox = await createSandbox((m) => gen === this.generation && this.dispose(`Python 停止了：${m}`));
      if (gen !== this.generation) {
        sandbox.dispose();
        throw new Error("Python 已停止");
      }
      this.sandbox = sandbox;
      sandbox.port.onmessage = this.onMessage;
      await this.call(
        { type: "init", indexURL: PYODIDE_BASE, loader: CORE_FILES.loader.url, module: CORE_FILES.module.url, files, libs: { "wb.py": WB_MODULE, "wb_app.py": WB_APP_MODULE, "pypdfium2.py": PYPDFIUM2_STUB } },
        120_000,
        () => new Error("Python 啟動逾時"),
        files.map((f) => f.bytes),
      );
    })().catch((e) => {
      // 這個沙盒還是目前的（沒有被停止、換掉）才收掉
      if (gen === this.generation) this.dispose();
      throw e;
    });
    return this.started;
  }

  /** 排隊：一次只跑一個（同一個 Python 同時有好幾個執行時，例如 App 同時整理掃描頁又轉 HEIC 照片） */
  private tail: Promise<void> = Promise.resolve();

  /**
   * 執行一段程式：第一次先下載基本包；程式 import 了清單內還沒下載的套件就下載；把檔案傳進沙盒載入；執行（時間上限只算執行本身）。
   * 逾時丟出 PythonTimeoutError（沙盒已結束，變數清空）。
   * 按了 ⏹（signal）：下載中就停止下載（變數留著）；啟動、載入、執行中就結束沙盒（變數清空）。丟出 AbortError。
   * 同時有好幾個執行時照順序一個一個跑：時間上限從輪到它才開始算（原本一起送進沙盒，等前一個的時間也算進去，
   * 逾時會結束沙盒、連前一個的變數一起清掉）；排隊時按停止就直接回來，不影響正在跑的。
   */
  async run(req: PythonRunRequest): Promise<PythonRunReport> {
    if (this.closed) throw new Error("Python 已停止");
    const prev = this.tail;
    let done!: () => void;
    const mine = new Promise<void>((r) => (done = r));
    // 下一個要等前面的全部（包括這一個）結束；這一個排隊時被停止，下一個照樣等前面那個
    this.tail = prev.then(() => mine);
    // 按了停止、或整個 Python 關掉（close）都算停止
    const stop = eitherSignal(req.signal, this.closing.signal);
    try {
      await untilAborted(prev, stop.signal);
      return await this.runNow({ ...req, signal: stop.signal });
    } finally {
      stop.release();
      done();
    }
  }

  private async runNow(req: PythonRunRequest): Promise<PythonRunReport> {
    const { onStatus: status, signal } = req;
    if (signal?.aborted) throw stopped();
    let inSandbox = false;
    const stop = () => {
      if (inSandbox) this.dispose();
    };
    signal?.addEventListener("abort", stop, { once: true });
    const enter = () => {
      if (signal?.aborted) throw stopped();
      inSandbox = true;
    };
    /**
     * 啟動、載入時才發現快取裡的檔案壞掉（已刪除）或不見：同一次就重新下載再做一次（只重試一次）。
     * 例如套件清單在記憶體裡已經有了（ensureBase 不會再讀快取），新的沙盒讀核心檔案時才發現壞掉
     */
    const repairing = async <T>(attempt: () => Promise<T>, files: PyFile[]): Promise<T> => {
      try {
        return await attempt();
      } catch (e) {
        if (!(e instanceof CachedFileError) || signal?.aborted) throw e;
        inSandbox = false;
        await downloadFiles(files, (done, total) => total > 0 && status?.(`重新下載損壞的 Python 檔案 ${formatMB(done)} / ${formatMB(total)}`), signal);
        return attempt();
      }
    };
    try {
      await ensureBase((done, total) => total > 0 && status?.(`第一次使用 Python：下載基本套件 ${formatMB(done)} / ${formatMB(total)}`), signal);
      const freshState = !this.ranOnce || !!req.reset;
      // 啟動（讀核心檔案、建立沙盒）中按了停止：馬上回來，不等讀完
      await repairing(async () => {
        enter();
        await untilAborted(this.start(status, signal), signal);
      }, coreFiles());
      const index = await packageIndex();
      const found = await this.call<unknown>({ type: "imports", code: req.code }, 30_000);
      inSandbox = false;
      const imports = Array.isArray(found) ? found.filter((s): s is string => typeof s === "string") : [];
      const wanted = [...new Set([...index.packagesForImports(imports), ...index.implicitPackages(req.code)])];
      const resolved = index.resolve(wanted);
      const files = index.files(resolved);
      const installed: string[] = [];
      // Pyodide 的套件用名稱、PyPI 的 wheel 用網址交給 loadPackage；只有原始碼包的另外解開
      const todo = [...resolved.pyodide.map((p) => p.name), ...resolved.pypi.filter((p) => !p.sdist).map((p) => p.url)].filter((n) => !this.loaded.has(n));
      const sdists = resolved.pypi.filter((p) => p.sdist && !this.loaded.has(p.url)).map((p) => ({ url: p.url, prefix: p.sdist! }));
      if (files.length) {
        const label = wanted.join("、");
        await downloadFiles(files, (done, total) => total > 0 && status?.(`下載 Python 套件（${label}）${formatMB(done)} / ${formatMB(total)}`), signal);
      }
      const needFont = wanted.some((n) => n === "matplotlib" || n === "seaborn") && !this.fontLoaded;
      if (todo.length || sdists.length || needFont) {
        status?.(`載入 Python 套件${wanted.length ? `（${wanted.join("、")}）` : ""}…`);
        const sendList = [...files, ...(needFont ? [CJK_FONT] : [])].filter((f) => !this.sent.has(f.url));
        const toSend = await repairing(() => untilAborted(readVerified(sendList, signal), signal), sendList);
        enter();
        await this.call(
          { type: "load", files: toSend, packages: todo, sdists, ...(needFont ? { font: { url: CJK_FONT.url, family: CJK_FONT.family, file: CJK_FONT.file } } : {}) },
          180_000,
          () => new Error("載入 Python 套件逾時"),
          toSend.map((f: SentFile) => f.bytes),
        );
        todo.forEach((n) => this.loaded.add(n));
        sdists.forEach((s) => this.loaded.add(s.url));
        toSend.forEach((f) => this.sent.add(f.url));
        if (needFont) this.fontLoaded = true;
        installed.push(...wanted);
      }
      status?.("執行 Python…");
      enter();
      const raw = await this.call<unknown>(
        { type: "run", code: req.code, files: req.files, reset: !!req.reset },
        Math.max(1, req.timeoutSec) * 1000,
        () => new PythonTimeoutError(req.timeoutSec),
      );
      this.ranOnce = true;
      return { ...toRunOutput(raw), installed, rejected: resolved.rejected, freshState };
    } catch (e) {
      if (signal?.aborted) throw stopped();
      throw e;
    } finally {
      signal?.removeEventListener("abort", stop);
      status?.(null);
    }
  }
}
