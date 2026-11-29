// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * Python 的套件（SPEC §12.9）：照 pyodide-lock.json 與 manifest 決定要下載、載入哪些檔案。
 * 只允許清單內的套件（PYODIDE_ALLOWED 與它們的相依套件、PYPI_PACKAGES）；AI 的程式 import 了別的套件時不下載，
 * 由 Python 自己報 ModuleNotFoundError。
 */
import { PYODIDE_ALLOWED, PYODIDE_BASE, PYODIDE_BASE_PACKAGES, PYODIDE_PACKAGE_SIZES, PYPI_PACKAGES, type PyFile, type PypiPackage } from "./manifest";

/** pyodide-lock.json 裡的一個套件 */
export interface LockPackage {
  name: string;
  version: string;
  file_name: string;
  sha256: string;
  depends: string[];
  imports: string[];
}

export interface LockFile {
  info: { python: string; [k: string]: unknown };
  packages: Record<string, LockPackage>;
}

/** 解析後要載入的套件：Pyodide 的照相依順序；PyPI 的照相依順序（先載相依的） */
export interface Resolved {
  pyodide: LockPackage[];
  pypi: PypiPackage[];
}

const norm = (n: string) => n.toLowerCase().replace(/_/g, "-");

export class PackageIndex {
  private lock: Record<string, LockPackage>;
  private pypi = new Map(PYPI_PACKAGES.map((p) => [norm(p.name), p]));
  /** 允許的 Pyodide 套件：清單內的與它們的相依套件 */
  private allowed: Set<string>;
  /** import 的名稱 → 套件名稱 */
  private byImport = new Map<string, string>();

  constructor(lock: LockFile) {
    this.lock = Object.fromEntries(Object.entries(lock.packages).map(([k, v]) => [norm(k), v]));
    this.allowed = new Set(this.closure(PYODIDE_ALLOWED.map(norm)));
    // 所有 Pyodide 套件的 import 名稱都認得：清單外的（例如 requests）resolve 時列為不允許
    for (const [name, p] of Object.entries(this.lock)) for (const imp of p.imports ?? []) if (!this.byImport.has(imp) || this.allowed.has(name)) this.byImport.set(imp, name);
    for (const p of PYPI_PACKAGES) for (const imp of p.imports) this.byImport.set(imp, norm(p.name));
  }

  /** Pyodide 套件的相依閉包（只走 lock 裡有的） */
  private closure(names: string[]): string[] {
    const out: string[] = [];
    const visit = (n: string) => {
      if (out.includes(n) || !this.lock[n]) return;
      for (const d of this.lock[n].depends) visit(norm(d));
      out.push(n);
    };
    names.forEach(visit);
    return out;
  }

  /** 這個名稱是允許的套件（Pyodide 或 PyPI） */
  isAllowed(name: string): boolean {
    const n = norm(name);
    return this.allowed.has(n) || this.pypi.has(n);
  }

  /**
   * 這些套件（含相依套件）要載入哪些。不允許的名稱放進 rejected。
   * 順序：相依的在前（Pyodide 的 loadPackage 自己會處理順序；PyPI 的 wheel 照這個順序載入）
   */
  resolve(names: string[]): Resolved & { rejected: string[] } {
    const rejected: string[] = [];
    const pyodide: string[] = [];
    const pypi: PypiPackage[] = [];
    const visit = (raw: string) => {
      const n = norm(raw);
      const p = this.pypi.get(n);
      if (p) {
        if (pypi.includes(p)) return;
        p.depends.forEach(visit);
        pypi.push(p);
        return;
      }
      if (!this.allowed.has(n)) {
        if (!rejected.includes(raw)) rejected.push(raw);
        return;
      }
      for (const d of this.closure([n])) if (!pyodide.includes(d)) pyodide.push(d);
    };
    names.forEach(visit);
    return { pyodide: pyodide.map((n) => this.lock[n]), pypi, rejected };
  }

  /** 程式 import 的名稱 → 要載入的套件名稱（標準函式庫、不認得的名稱略過） */
  packagesForImports(imports: string[]): string[] {
    const out: string[] = [];
    for (const imp of imports) {
      const top = imp.split(".")[0];
      const name = this.byImport.get(top);
      if (name && !out.includes(name)) out.push(name);
    }
    return out;
  }

  /**
   * 程式沒有 import、但套件內部會用到的（pandas 的 read_excel、to_excel 要 openpyxl，.xls 要 xlrd，
   * df.plot 要 matplotlib，wb.table 要 pandas，wb.figure 要 matplotlib，wb.image 要 Pillow）：看程式的文字決定
   */
  implicitPackages(code: string): string[] {
    const out: string[] = [];
    const add = (...names: string[]) => names.forEach((n) => this.isAllowed(n) && !out.includes(n) && out.push(n));
    if (/\b(read_excel|to_excel|ExcelWriter|ExcelFile)\b/.test(code)) {
      add("openpyxl");
      if (/\.xls\b/i.test(code)) add("xlrd");
    }
    if (/\.(plot|hist|boxplot)\s*\(/.test(code)) add("matplotlib");
    if (/\b(read_html)\b/.test(code)) add("lxml", "beautifulsoup4");
    if (/\b(read_xml|to_xml)\b/.test(code)) add("lxml");
    // App 的 wb 模組：wb.table 內部用 pandas（給 dict、list 時程式本身不必 import pandas），wb.figure 用 matplotlib
    const wbNames = ["wb", ...[...code.matchAll(/\bimport\s+wb\s+as\s+([A-Za-z_]\w*)/g)].map((m) => m[1])];
    const fromWb = [...code.matchAll(/\bfrom\s+wb\s+import\s+([^\n#]+)/g)].map((m) => m[1]).join(" ");
    const usesWb = (fn: string) => wbNames.some((n) => new RegExp(`\\b${n}\\s*\\.\\s*${fn}\\b`).test(code)) || new RegExp(`\\b${fn}\\b|\\*`).test(fromWb);
    if (usesWb("table")) add("pandas");
    if (usesWb("figure")) add("matplotlib");
    if (usesWb("image")) add("pillow");
    return out;
  }

  /** 基本包（第一次就下載） */
  baseNames(): string[] {
    return [...PYODIDE_BASE_PACKAGES, ...PYPI_PACKAGES.filter((p) => p.base).map((p) => p.name)];
  }

  /** 完整套件清單（設定的「預先下載完整套件」） */
  fullNames(): string[] {
    return [...PYODIDE_ALLOWED, ...PYPI_PACKAGES.map((p) => p.name)];
  }

  /** 這些套件要下載的檔案 */
  files(r: Resolved): PyFile[] {
    return [
      ...r.pyodide.map((p) => ({ url: `${PYODIDE_BASE}${p.file_name}`, sha256: p.sha256, size: PYODIDE_PACKAGE_SIZES[p.name] ?? PYODIDE_PACKAGE_SIZES[norm(p.name)] ?? 0 })),
      ...r.pypi.map((p) => ({ url: p.url, sha256: p.sha256, size: p.size })),
    ];
  }
}

/** 位元組 → 「12.3 MB」 */
export function formatMB(bytes: number): string {
  return `${(bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB`;
}
