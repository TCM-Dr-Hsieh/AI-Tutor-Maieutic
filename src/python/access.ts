// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * Python 資料分析給 AI 的介面（SPEC §12.9）：把 AI 指定的檔案放進 Python、執行、把產生的檔案存進對話的 outputs/、
 * 把結果（表格、圖）編號存在對話的 python/，回給模型印出來的內容、結果與檔案清單。
 * 一個對話一份：對話資料夾（dir）、虛擬檔案系統、PythonEngine 都是這個對話的。
 */
import type { Vfs, VFile, Mount } from "../agent/vfs";
import { joinPath, type FileStore } from "../storage/fs";
import { PythonEngine, PythonTimeoutError, type PyFileIn, type PythonRunReport } from "./runtime";
import { RESULT_ID_RE, type PythonAccess, type PythonResultRecord, type PythonToolOutcome } from "./types";

/** 產生的檔案在虛擬檔案系統裡的位置 */
export const OUTPUTS_ROOT = "/this/outputs";
/** 產生的檔案在對話資料夾裡的位置 */
export const OUTPUTS_DIR = "outputs";
/** 結果（編號、表格、圖）在對話資料夾裡的位置：一份結果一個 result-<編號>.json（圖另有 result-<編號>.svg） */
const RESULTS_DIR = "python";
const RESULT_FILE_RE = /^result-(\d+)(?:-([0-9a-z]+))?\.(json|svg)$/;
/** 單一產生檔案的大小上限 */
const MAX_OUTPUT_BYTES = 30 * 1024 * 1024;
/** 一次放進 Python 的檔案總大小上限 */
const MAX_INPUT_BYTES = 200 * 1024 * 1024;

/** 看得懂的文字檔（read、搜尋可以直接讀） */
const TEXT_EXT = /\.(csv|tsv|txt|md|markdown|json|xml|html?|py|yaml|yml|log)$/i;

export interface PythonAccessOptions {
  store: FileStore;
  /** 這個對話（這一刷或總導師對話）的資料夾 */
  dir: string;
  engine: PythonEngine;
  /** 這一輪的虛擬檔案系統（AI 用 read 讀得到的，Python 就讀得到） */
  vfs(): Vfs | undefined;
  settings(): { timeout: number; maxRuns: number; readLimit: number };
  /** 下載、載入時的進度（顯示在對話的狀態列） */
  onStatus?(text: string | null): void;
  /** 按了 ⏹：停止下載 */
  signal?(): AbortSignal | undefined;
  /** SVG → PNG（把圖附給模型檢查） */
  svgToPng?(svg: string): Promise<string | null>;
  /** 存好產生的檔案之後（對話裡顯示下載按鈕；相對於 outputs/） */
  onOutputs?(paths: string[]): void;
  /** PDF 的一頁 → PNG（files 寫 講義.pdf#page=3 時；Python 畫不出 PDF，App 先畫好；SPEC §11.5） */
  renderPdfPage?(bytes: Uint8Array, page: number): Promise<{ dataUrl: string }>;
}

/** files 裡的「PDF 的某一頁」：/this/documents/講義.pdf#page=3 */
const PDF_PAGE_RE = /^(.*\.pdf)#page=(\d+)$/i;

function dataUrlBytes(dataUrl: string): Uint8Array {
  const bin = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 檔名不能跳出 outputs/（..、絕對路徑、反斜線） */
export function safeOutputPath(path: string): string | null {
  const parts = path.replace(/\\/g, "/").split("/").filter((p) => p && p !== ".");
  if (!parts.length || parts.some((p) => p === ".." || /[\0:*?"<>|]/.test(p))) return null;
  return parts.join("/");
}

function size(n: number): string {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${(n / 1e3).toFixed(1)} KB` : `${n} B`;
}

/** 印出來的內容：超過上限就截斷並說明 */
export function clipOutput(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n…（後面還有 ${text.length - limit} 字沒有顯示；需要的話只印出需要的部分，或存成結果、檔案）`;
}

/** outputs/ 裡的檔案（遞迴，相對路徑） */
async function listOutputs(store: FileStore, dir: string, sub = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await store.list(joinPath(dir, OUTPUTS_DIR, sub))) {
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (e.kind === "dir") out.push(...(await listOutputs(store, dir, rel)));
    else out.push(rel);
  }
  return out;
}

/** 虛擬檔案系統的 /this/outputs：Python 產生的檔案（AI 用 read 讀文字檔，下一次執行時可以用 files 帶入） */
export function outputsMount(store: FileStore, dir: string, root = OUTPUTS_ROOT): () => Promise<Mount> {
  return async () => {
    const names = await listOutputs(store, dir).catch(() => []);
    const files: VFile[] = names.map((rel) => {
      const p = joinPath(dir, OUTPUTS_DIR, rel);
      return {
        path: `${root}/${rel}`,
        title: `Python 產生的檔案：${rel}`,
        bytes: () => store.readBytes(p),
        text: TEXT_EXT.test(rel) ? async () => new TextDecoder().decode(await store.readBytes(p)) : async () => `（${rel} 不是文字檔；在 run_python 的 files 帶入 ${root}/${rel} 再用 Python 讀）`,
      };
    });
    return { files, dirs: names.length ? [{ path: root, title: "Python 產生的檔案" }] : [] };
  };
}

/** 存在 result-<n>.json 的內容（圖的 SVG 另外存在 result-<n>.svg） */
type StoredResult = Omit<PythonResultRecord, "svg"> & { svgFile?: string };

/** 這次執行產生的檔案放在 outputs/run-<編號>/：舊回覆的下載按鈕一直拿得到當次的檔案 */
export const RUN_DIR_RE = /^run-(\d+)(?:-[0-9a-z]+)?$/;

/**
 * 不會重複的編號：<順序>-<隨機 6 碼>。順序接在現有的最大順序之後（好讀、看得出先後）；
 * 最新的檔案不見時順序可能再用一次，但隨機碼不同（約 22 億種，也避開現有的），所以舊的引用照樣找不到，不會拿到新的資料
 */
export function uniqueId(order: number, taken: Set<string> = new Set()): string {
  for (;;) {
    const b = new Uint8Array(6);
    crypto.getRandomValues(b);
    const id = `${order}-${[...b].map((x) => (x % 36).toString(36)).join("")}`;
    if (!taken.has(id)) return id;
  }
}

function validStored(raw: unknown, id: string): raw is StoredResult {
  const r = raw as StoredResult | null;
  if (!r || typeof r !== "object" || r.id !== id || typeof r.title !== "string") return false;
  if (r.kind === "table") return Array.isArray(r.header) && Array.isArray(r.cells);
  return r.kind === "figure" && typeof r.svgFile === "string";
}

export function createPythonAccess(o: PythonAccessOptions): PythonAccess {
  const resultsDir = joinPath(o.dir, RESULTS_DIR);
  const enc = new TextEncoder();

  /**
   * 現有結果的最大順序與用過的編號（python/ 裡的 result-<編號>.json、.svg）。
   * 沒有共用的索引：一份結果壞掉、不見都不影響別的。資料夾讀不到時丟出錯誤（不存）
   */
  const existingResults = async (): Promise<{ max: number; taken: Set<string> }> => {
    let max = 0;
    const taken = new Set<string>();
    for (const e of await o.store.list(resultsDir)) {
      const m = e.kind === "file" ? RESULT_FILE_RE.exec(e.name) : null;
      if (!m) continue;
      max = Math.max(max, Number(m[1]));
      taken.add(m[2] ? `${m[1]}-${m[2]}` : m[1]);
    }
    return { max, taken };
  };

  /** 這次執行的檔案要放的資料夾（outputs/run-<順序>-<隨機碼>，不會和以前的重複） */
  const nextRunDir = async (): Promise<string> => {
    let max = 0;
    const taken = new Set<string>();
    for (const e of await o.store.list(joinPath(o.dir, OUTPUTS_DIR))) {
      const m = e.kind === "dir" ? RUN_DIR_RE.exec(e.name) : null;
      if (!m) continue;
      max = Math.max(max, Number(m[1]));
      taken.add(e.name.slice("run-".length));
    }
    return `run-${uniqueId(max + 1, taken)}`;
  };

  /** AI 指定的檔案 → Python 的 /data/<同一個路徑> */
  const inputFiles = async (raw: unknown): Promise<{ files: PyFileIn[]; error?: string }> => {
    const list = (Array.isArray(raw) ? raw : typeof raw === "string" && raw.trim() ? [raw] : []).map((x) => String(x).trim()).filter(Boolean);
    const files: PyFileIn[] = [];
    let total = 0;
    for (const path of list) {
      const norm = path.startsWith("/") ? path : `/${path}`;
      // PDF 的某一頁當圖片（App 先畫好）：/data/<PDF 的路徑>-page-<n>.png
      const pageRef = PDF_PAGE_RE.exec(norm);
      if (pageRef) {
        if (!o.renderPdfPage) return { files, error: "這裡不能把 PDF 的頁畫成圖片。" };
        const vfs = o.vfs();
        const f = vfs ? await vfs.file(pageRef[1]) : undefined;
        if (!f?.bytes) return { files, error: `找不到 ${pageRef[1]}（PDF 的頁要寫成 /this/documents/講義.pdf#page=3）。` };
        const page = Number(pageRef[2]);
        let png: Uint8Array;
        try {
          png = dataUrlBytes((await o.renderPdfPage(await f.bytes(), page)).dataUrl);
        } catch (e) {
          return { files, error: `${pageRef[1]} 第 ${page} 頁畫不出來：${(e as Error).message}` };
        }
        total += png.length;
        if (total > MAX_INPUT_BYTES) return { files, error: `一次帶入的檔案太大（超過 ${size(MAX_INPUT_BYTES)}），請分次處理。` };
        files.push({ path: `${pageRef[1]}-page-${page}.png`, bytes: png });
        continue;
      }
      let bytes: Uint8Array | null = null;
      // 這一輪剛產生的檔案還不在這一輪的檔案清單裡：直接從對話資料夾讀
      if (norm.startsWith(`${OUTPUTS_ROOT}/`)) {
        const rel = safeOutputPath(norm.slice(OUTPUTS_ROOT.length + 1));
        if (rel && (await o.store.exists(joinPath(o.dir, OUTPUTS_DIR, rel)))) bytes = await o.store.readBytes(joinPath(o.dir, OUTPUTS_DIR, rel));
      }
      if (!bytes) {
        const vfs = o.vfs();
        const f = vfs ? await vfs.file(norm) : undefined;
        if (!f) return { files, error: `找不到 ${path}。用 list 看有哪些檔案（對話附件在 /this/attachments/，Python 產生的檔案在 ${OUTPUTS_ROOT}/）。` };
        if (f.bytes) bytes = await f.bytes();
        else if (f.text) bytes = enc.encode(await vfs!.text(f));
        else return { files, error: `${path} 沒有內容可以給 Python（影片、資料夾不行）。` };
      }
      total += bytes.length;
      if (total > MAX_INPUT_BYTES) return { files, error: `一次帶入的檔案太大（超過 ${size(MAX_INPUT_BYTES)}），請分次處理。` };
      files.push({ path: norm, bytes });
    }
    return { files };
  };

  /** 產生的檔案存進對話的 outputs/run-<n>/（每次執行一個資料夾，不蓋掉之前的） */
  const saveOutputs = async (outputs: PythonRunReport["outputs"]): Promise<{ saved: Array<{ path: string; size: number }>; skipped: string[] }> => {
    const saved: Array<{ path: string; size: number }> = [];
    const skipped: string[] = [];
    const ok: Array<{ rel: string; bytes: Uint8Array }> = [];
    for (const f of outputs) {
      const rel = safeOutputPath(f.path);
      if (!rel) skipped.push(`${f.path}（檔名不合法）`);
      else if (f.bytes.length > MAX_OUTPUT_BYTES) skipped.push(`${rel}（${size(f.bytes.length)}，超過 ${size(MAX_OUTPUT_BYTES)}）`);
      else ok.push({ rel, bytes: f.bytes });
    }
    if (!ok.length) return { saved, skipped };
    let run: string;
    try {
      run = await nextRunDir();
    } catch (e) {
      for (const f of ok) skipped.push(`${f.rel}（存檔失敗：${(e as Error).message}）`);
      return { saved, skipped };
    }
    for (const f of ok) {
      const rel = `${run}/${f.rel}`;
      try {
        await o.store.writeBytes(joinPath(o.dir, OUTPUTS_DIR, rel), f.bytes);
        saved.push({ path: `${OUTPUTS_ROOT}/${rel}`, size: f.bytes.length });
      } catch (e) {
        skipped.push(`${f.rel}（存檔失敗：${(e as Error).message}）`);
      }
    }
    return { saved, skipped };
  };

  /** 結果編號、存檔：先存圖檔再存 result-<編號>.json（存到一半失敗時，圖檔也占著這個編號） */
  const saveResults = async (report: PythonRunReport, code: string, files: string[]): Promise<PythonResultRecord[]> => {
    if (!report.results.length) return [];
    const { max, taken } = await existingResults();
    let order = max + 1;
    const time = new Date().toISOString();
    const records: PythonResultRecord[] = [];
    for (const r of report.results) {
      const id = uniqueId(order++, taken);
      taken.add(id);
      const rec: PythonResultRecord = { id, kind: r.kind, title: r.title || (r.kind === "table" ? "表格" : "圖"), code, files, time };
      if (r.kind === "table") Object.assign(rec, { header: r.header ?? [], cells: r.cells ?? [] });
      else rec.svg = r.svg ?? "";
      const { svg, ...stored } = rec;
      let svgFile: string | undefined;
      if (rec.kind === "figure") {
        svgFile = `result-${id}.svg`;
        await o.store.writeBytes(joinPath(resultsDir, svgFile), enc.encode(svg ?? ""));
      }
      await o.store.writeBytes(joinPath(resultsDir, `result-${id}.json`), enc.encode(JSON.stringify({ ...stored, ...(svgFile ? { svgFile } : {}) })));
      records.push(rec);
    }
    return records;
  };

  return {
    maxRuns: () => o.settings().maxRuns,

    // 沒有這份結果：undefined。讀不到、內容壞掉：丟出錯誤（insert_result 說明讀不到，不說成找不到）
    async result(id) {
      // 編號會放進檔名：只收 <順序>-<隨機碼> 的樣子
      if (!RESULT_ID_RE.test(id)) return undefined;
      const path = joinPath(resultsDir, `result-${id}.json`);
      if (!(await o.store.exists(path))) return undefined;
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder().decode(await o.store.readBytes(path)));
      } catch (e) {
        throw e instanceof SyntaxError ? new Error(`結果 #${id} 的資料壞掉了`) : e;
      }
      if (!validStored(raw, id)) throw new Error(`結果 #${id} 的資料壞掉了`);
      const { svgFile, ...rec } = raw;
      if (!svgFile) return rec;
      return { ...rec, svg: new TextDecoder().decode(await o.store.readBytes(joinPath(resultsDir, svgFile))) };
    },

    async run(args): Promise<PythonToolOutcome> {
      const code = String(args.code ?? "").replace(/\r\n?/g, "\n");
      if (!code.trim()) return { ok: false, content: "錯誤：code 不可為空", summary: "Python：沒有程式" };
      const { files, error } = await inputFiles(args.files);
      if (error) return { ok: false, content: `錯誤：${error}`, summary: "Python：找不到檔案" };
      const s = o.settings();
      let report: PythonRunReport;
      try {
        report = await o.engine.run({ code, files, reset: args.reset === true, timeoutSec: s.timeout, onStatus: o.onStatus, signal: o.signal?.() });
      } catch (e) {
        if (e instanceof PythonTimeoutError) {
          return {
            ok: false,
            content: `錯誤：${e.message}。請把工作拆小（例如先篩選、抽樣、分批），或請使用者到設定調高「每次執行的時間上限」。`,
            summary: `Python 逾時（${e.seconds} 秒）`,
          };
        }
        if ((e as Error).name === "AbortError") return { ok: false, content: "錯誤：使用者按了停止，Python 沒有執行完（變數可能已清空）。", summary: "Python 已停止" };
        return { ok: false, content: `錯誤：Python 無法使用：${(e as Error).message}`, summary: "Python 無法使用" };
      }
      const usedFiles = files.map((f) => f.path);
      let results: PythonResultRecord[] = [];
      let resultsError = "";
      try {
        results = await saveResults(report, code, usedFiles);
      } catch (e) {
        resultsError = (e as Error).message;
      }
      const { saved, skipped } = await saveOutputs(report.outputs);
      if (saved.length) o.onOutputs?.(saved.map((f) => f.path.slice(OUTPUTS_ROOT.length + 1)));
      const sec = report.seconds < 10 ? report.seconds.toFixed(2) : report.seconds.toFixed(1);
      const lines: string[] = [report.error ? `執行時發生錯誤（${sec} 秒）。` : `執行完成（${sec} 秒）。`];
      if (report.freshState) lines.push("（這次是全新的 Python 環境：之前的變數都不在了，需要的資料要重新載入。）");
      if (report.installed.length) lines.push(`載入了：${report.installed.join("、")}`);
      if (report.rejected.length) lines.push(`不允許的套件（不在 App 允許的清單，沒有下載）：${report.rejected.join("、")}。請改用清單內的套件；做不到的話告訴使用者可以改用 Claude Code、Codex。`);
      if (files.length) lines.push(`帶入的檔案：${files.map((f) => `/data${f.path}`).join("、")}`);
      if (report.stdout.trim()) lines.push("", "【印出來的內容】", clipOutput(report.stdout.trimEnd(), s.readLimit));
      if (report.error) lines.push("", "【錯誤】", report.error);
      if (results.length) {
        lines.push("", "【結果】（用 insert_result 依編號放上白板，數字不用自己抄）");
        for (const r of results) lines.push(r.kind === "table" ? `#${r.id} 表格「${r.title}」${r.cells?.length ?? 0} 列 × ${r.header?.length ?? 0} 欄` : `#${r.id} 圖「${r.title}」（附在後面，請檢查）`);
      }
      if (saved.length) {
        lines.push("", `【產生的檔案】（使用者可以下載；之後執行時用 files 帶入 ${OUTPUTS_ROOT}/<檔名>）`);
        for (const f of saved) lines.push(`${f.path}（${size(f.size)}）`);
      }
      if (resultsError) lines.push("", `結果（${report.results.length} 個）沒有存下：${resultsError}。之前的結果都還在；請再執行一次。`);
      if (skipped.length) lines.push("", `沒有存下的檔案：${skipped.join("、")}`);
      const images: Array<{ label: string; dataUrl: string }> = [];
      if (o.svgToPng) {
        for (const r of results) {
          if (r.kind !== "figure" || !r.svg) continue;
          const png = await o.svgToPng(r.svg).catch(() => null);
          if (png) images.push({ label: `Python 結果 #${r.id}：${r.title}`, dataUrl: png });
        }
      }
      const parts = [results.length ? `${results.length} 個結果` : "", saved.length ? `${saved.length} 個檔案` : ""].filter(Boolean).join("、");
      return {
        ok: !report.error && !resultsError,
        content: lines.join("\n"),
        summary: report.error ? `執行 Python 出錯（${sec} 秒）` : resultsError ? "Python 的結果沒有存下" : `🐍 執行 Python（${sec} 秒${parts ? `，${parts}` : ""}）`,
        ...(images.length ? { images } : {}),
      };
    },
  };
}
