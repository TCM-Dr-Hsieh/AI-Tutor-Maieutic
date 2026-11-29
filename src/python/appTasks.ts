// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * App 自己用 Python 做的事（SPEC §11.5）：
 * - PDF 某一頁的表格（pdfplumber 照字的位置切好格子）與圖片的確切位置：轉寫時給 AI 參考、裁圖用確切的範圍
 * - 整理掃描頁（拉直、背景變白、加強對比）
 * - iPhone 的 HEIC 照片轉成 JPEG
 *
 * App 自己開一個 Python（AppPython），和 AI 的分開（2026-11-24 複查）：學生的照片不會進到 AI 的 Python，
 * AI 的程式也改不到 App 拿回來的結果；App 停止、逾時只結束自己的，AI 的變數留著；兩邊不用互相排隊。
 * 下載的檔案共用（同一份快取）。用 wb_app 模組；傳進去的檔案用完就刪，結果印成 JSON。
 * Python 還沒下載、離線、失敗時丟出錯誤：呼叫端照沒有 Python 的做法繼續。
 */
import { uid } from "../session/attempts";
import { PythonEngine, type PythonRunReport, type PythonRunRequest, type PythonStatus } from "./runtime";

export interface PdfPageInfo {
  /** 表格：範圍（0～1）與每一格的文字 */
  tables: Array<{ box: [number, number, number, number]; rows: string[][] }>;
  /** PDF 裡記錄的圖片範圍（0～1，相對於整頁） */
  images: Array<[number, number, number, number]>;
}

export interface JpegImage {
  dataUrl: string;
  width: number;
  height: number;
}

export interface PythonTasks {
  pdfPage(pdf: Uint8Array, page: number, signal?: AbortSignal): Promise<PdfPageInfo>;
  /** 整理掃描頁：angle 是拉直了幾度。給了 angle 就照這個角度拉直（重新裁切時重做同一個版本） */
  cleanScan(image: Uint8Array, signal?: AbortSignal, angle?: number): Promise<JpegImage & { angle: number }>;
  heicToJpeg(heic: Uint8Array, signal?: AbortSignal): Promise<JpegImage>;
}

const isBox = (b: unknown): b is [number, number, number, number] => Array.isArray(b) && b.length === 4 && b.every((v) => typeof v === "number" && Number.isFinite(v));

/** Python 印出來的 JSON（最後一行）：形狀不對的丟掉 */
export function parsePdfPageInfo(raw: unknown): PdfPageInfo {
  const r = (raw && typeof raw === "object" ? raw : {}) as { tables?: unknown; images?: unknown };
  const tables: PdfPageInfo["tables"] = [];
  for (const t of Array.isArray(r.tables) ? (r.tables as Array<{ box?: unknown; rows?: unknown }>) : []) {
    if (!t || !isBox(t.box) || !Array.isArray(t.rows)) continue;
    const rows = (t.rows as unknown[]).filter(Array.isArray).map((row) => (row as unknown[]).map((c) => (typeof c === "string" ? c : c == null ? "" : String(c))));
    if (rows.length) tables.push({ box: t.box, rows });
  }
  const images = (Array.isArray(r.images) ? (r.images as unknown[]) : []).filter(isBox);
  return { tables, images };
}

function lastJson(stdout: string): unknown {
  const line = stdout.trim().split("\n").pop() ?? "";
  return JSON.parse(line);
}

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const sideOk = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 20000;

/**
 * Python 傳回的圖片（base64 的 JPEG）。從 Python 印出來的文字解析，照樣當成不可信的資料：
 * 只收純 base64、合理的寬高（data URL 會放進圖檔 SVG 的屬性，不能夾帶引號、角括號）
 */
function jpegOf(raw: unknown): JpegImage & { angle?: unknown } {
  const r = raw as { data?: unknown; width?: unknown; height?: unknown; angle?: unknown };
  if (typeof r?.data !== "string" || !sideOk(r.width) || !sideOk(r.height)) throw new Error("Python 沒有傳回圖片");
  if (!BASE64_RE.test(r.data)) throw new Error("Python 傳回的圖片格式不對");
  return { dataUrl: `data:image/jpeg;base64,${r.data}`, width: r.width, height: r.height, angle: r.angle };
}

/**
 * 呼叫 wb_app 的程式。imports 要寫出來，App 才會自動載入那些套件（照程式裡的 import 判斷，函式裡的也算）；
 * 包在函式裡、用完就刪：一次工作的名稱不留到下一次
 */
export function appTaskCode(imports: string, task: string, file: string, args = ""): string {
  return [
    "def _wb_app_task():",
    `    import ${imports}`,
    "    import wb_app",
    `    wb_app.run(wb_app.${task}, ${JSON.stringify(file)}${args ? `, ${args}` : ""})`,
    "try:",
    "    _wb_app_task()",
    "finally:",
    "    del _wb_app_task",
  ].join("\n");
}

/** App 的 Python 閒置多久就關掉（省記憶體；下次用時再開，檔案從快取讀，不用重新下載） */
export const APP_PYTHON_IDLE_MS = 120_000;

/**
 * App 自己的 Python：一個對話一個，和 AI 的 PythonEngine 分開。閒置 2 分鐘關掉；close 之後（換對話、關掉）不再開
 */
export class AppPython {
  private engine: PythonEngine | null = null;
  private active = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(
    private readonly make: () => PythonEngine = () => new PythonEngine(),
    private readonly idleMs = APP_PYTHON_IDLE_MS,
  ) {}

  async run(req: PythonRunRequest): Promise<PythonRunReport> {
    if (this.closed) throw new Error("Python 已停止");
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.active++;
    try {
      return await (this.engine ??= this.make()).run(req);
    } finally {
      this.active--;
      if (!this.active && !this.closed) this.timer = setTimeout(() => this.release(), this.idleMs);
    }
  }

  /** 換對話、關掉：結束（正在跑、準備中、排隊中的一起停止），之後不再開 */
  close(): void {
    this.closed = true;
    this.release();
  }

  /** 關掉這個 PythonEngine（close：準備中、排隊中的也停，不會再開沙盒）；下次用時另開一個 */
  private release(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.engine?.close();
    this.engine = null;
  }
}

export function pythonTasks(engine: () => Pick<PythonEngine, "run">, opts: { timeoutSec?: number; onStatus?: PythonStatus } = {}): PythonTasks {
  /** imports：要寫出來才會自動載入的套件 */
  const run = async (imports: string, task: string, ext: string, bytes: Uint8Array, signal?: AbortSignal, args = ""): Promise<unknown> => {
    const name = `/app/${uid()}.${ext}`;
    const code = appTaskCode(imports, task, `/data${name}`, args);
    const rep = await engine().run({ code, files: [{ path: name, bytes }], timeoutSec: opts.timeoutSec ?? 120, onStatus: opts.onStatus, signal });
    if (rep.error) throw new Error(`Python：${rep.error.trim().split("\n").pop()}`);
    return lastJson(rep.stdout);
  };
  return {
    async pdfPage(pdf, page, signal) {
      return parsePdfPageInfo(await run("pdfplumber", "pdf_page", "pdf", pdf, signal, String(Math.max(1, Math.round(page)))));
    },
    async cleanScan(image, signal, angle) {
      const fixed = angle !== undefined && Number.isFinite(angle) ? `88, ${Math.max(-5, Math.min(5, angle))}` : "";
      const r = jpegOf(await run("numpy, PIL", "clean_scan", "jpg", image, signal, fixed));
      const a = typeof r.angle === "number" && Number.isFinite(r.angle) ? Math.max(-5, Math.min(5, r.angle)) : 0;
      return { ...r, angle: a };
    },
    async heicToJpeg(heic, signal) {
      return jpegOf(await run("pillow_heif, PIL", "heic_to_jpeg", "heic", heic, signal));
    },
  };
}
