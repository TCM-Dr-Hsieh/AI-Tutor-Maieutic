// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 打包時產生第三方開源套件清單（設定的「ℹ 關於」，SPEC §16.1，2026-11-29）。
 *
 * - npm：打包工具讀到的模組（主程式與 worker 的 getModuleIds）對應到 node_modules 裡的套件資料夾。
 *   整個被 tree-shake 掉的套件也會列（多列不影響）。Vite 的輔助程式碼（\0vite/…）算 vite；
 *   Rolldown 的執行時期輔助程式碼不在模組編號裡，由 always 加進來。
 * - Rust：只有打包桌面版才列（網頁版沒有 Rust 程式）。cargo metadata 的相依圖從主程式沿著一般相依（kind 是 null）走，
 *   不走 build、dev 相依與 proc-macro；再用 cargo tree（一般相依、不含 proc-macro、要打包的平台）篩一次：
 *   metadata 的相依圖會把 build 用到的 feature 合併進來（例如 tauri-utils 的 build feature 帶進 html5ever），
 *   cargo tree 照實際編譯的 feature 算。
 * - 授權全文：套件資料夾裡的 LICENSE、LICENCE、COPYING、COPYRIGHT、NOTICE、UNLICENSE 開頭的檔案（程式檔除外）；
 *   套件沒有附的，從 scripts/licenses 補（manifest.json）；相同的全文只存一份。
 * - 原始碼連結（GPL-3.0 §6：散佈安裝檔時，對應原始碼涵蓋打包進去的程式庫）：npm 是套件的 repository 與 npm 上這一版的檔案，
 *   Rust 是 docs.rs 上這一版的原始碼（crate 本身就是原始碼）與 repository；轉譯或預先編譯的元件（openchemlib、RDKit 的 wasm 等）
 *   照 manifest.json 的 sources 換成對應版本的上游。
 *
 * 輸出 dist/third-party-licenses.json（App 用，格式見 src/lib/thirdPartyLicenses.ts）與 dist/third-party-sources.md
 * （放在 Release 的下載頁：每個套件的名稱、版本、授權、原始碼連結；GPL-3.0 §6(d) 要在下載處寫清楚怎麼取得原始碼）。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { Plugin } from "vite";
import { LICENSE_LIST_FILE, type LicenseList, type LicensePkg } from "../src/lib/thirdPartyLicenses.ts";

/** 還沒去重的套件：授權全文直接放在 files 裡 */
export interface RawPkg {
  name: string;
  version: string;
  license: string;
  files: { name: string; text: string }[];
  /** 原始碼連結 */
  source: string[];
}

const LICENSE_FILE = /^(licen[cs]e|copying|copyright|notice|unlicense)/i;
/** 名字像授權檔的程式或資料（例如 cytoscape 的 license-update.mjs）不算 */
const NOT_TEXT = /\.(m?[jt]sx?|c[jt]s|json|map|html?|css|sh|py|rs|toml|lock|ya?ml)$/i;
const NODE_MODULES = "/node_modules/";

const slash = (p: string) => p.replace(/\\/g, "/");
const cleanText = (t: string) => t.replace(/\r\n?/g, "\n").trimEnd();
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byName = (a: RawPkg, b: RawPkg) => cmp(a.name, b.name) || cmp(a.version, b.version);

/** 模組編號 → 套件資料夾（最內層的 node_modules；scoped 套件是兩層）；不是 node_modules 裡的模組回傳 null */
export function packageDirOf(id: string): string | null {
  const path = slash(id.replace(/^\0/, "").replace(/\?.*$/s, ""));
  const at = path.lastIndexOf(NODE_MODULES);
  if (at < 0) return null;
  const [first, second] = path.slice(at + NODE_MODULES.length).split("/");
  const name = first.startsWith("@") ? (second ? `${first}/${second}` : "") : first;
  if (!name || name.startsWith(".")) return null;
  return `${path.slice(0, at)}${NODE_MODULES}${name}`;
}

/**
 * 有 package.json 的套件資料夾：最內層沒有時（套件自己打包進去的副本，例如 ketcher-core/dist/node_modules/…）
 * 往外層找它所屬的套件
 */
function owningPackage(dir: string): string | null {
  let d: string | null = dir;
  while (d && !existsSync(join(d, "package.json"))) {
    const at = d.lastIndexOf(NODE_MODULES);
    d = at < 0 ? null : packageDirOf(d.slice(0, at));
  }
  return d;
}

function licenseFilesIn(dir: string, prefix = ""): RawPkg["files"] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && LICENSE_FILE.test(e.name) && !NOT_TEXT.test(e.name))
    .map((e) => e.name)
    .sort(cmp)
    .map((n) => ({ name: prefix + n, text: cleanText(readFileSync(join(dir, n), "utf8")) }));
}

/**
 * package.json 的 repository → 網頁網址：git+https、git://、git@host:、github: 與「使用者/名稱」的簡寫；
 * 有 directory（monorepo 裡的子資料夾）時，GitHub 加上 /tree/HEAD/資料夾。認不出來的回傳空字串
 */
export function repoUrl(repo: unknown): string {
  const r = repo as { url?: unknown; directory?: unknown } | string | null | undefined;
  let u = (typeof r === "string" ? r : typeof r?.url === "string" ? r.url : "").trim();
  const dir = typeof r === "object" && r && typeof r.directory === "string" ? r.directory.replace(/^\/+|\/+$/g, "") : "";
  if (!u) return "";
  if (/^github:/i.test(u)) u = `https://github.com/${u.slice(7)}`;
  else if (/^[\w.-]+\/[\w.-]+$/.test(u)) u = `https://github.com/${u}`;
  u = u
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^ssh:\/\/git@/, "https://")
    .replace(/^git@([^:/]+):/, "https://$1/")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s/]+\/\S+$/.test(u)) return "";
  return dir && u.startsWith("https://github.com/") ? `${u}/tree/HEAD/${dir}` : u;
}

/** package.json 的授權：license 字串、舊的 { type } 寫法、或 licenses 陣列（多個授權擇一） */
function npmLicense(pj: { license?: unknown; licenses?: unknown }): string {
  const one = (x: unknown) => (typeof x === "string" ? x : typeof (x as { type?: unknown } | null)?.type === "string" ? (x as { type: string }).type : "");
  if (pj.license != null) return one(pj.license);
  if (Array.isArray(pj.licenses)) return pj.licenses.map(one).filter(Boolean).join(" OR ");
  return "";
}

export interface NpmOptions {
  /** 專案資料夾（vite 與 always 的套件在它的 node_modules 裡） */
  root: string;
  /** 套件另外放授權檔的子資料夾，例如 pdf.js 的字型與 wasm（照樣複製進 dist） */
  extraDirs?: Record<string, string[]>;
  /** 一定列入的套件（打包工具放進輸出的執行時期程式碼） */
  always?: string[];
  /** extraDirs 裡不列的檔案（沒有複製進 dist 的元件的授權檔，例如 pdf.js 的 QuickJS） */
  skipFiles?: RegExp;
}

/** 這些虛擬模組是套件的程式碼（不在 node_modules 的路徑裡） */
const VIRTUAL: [RegExp, string][] = [[/^\0vite\//, "vite"]];

export function collectNpm(ids: Iterable<string>, opt: NpmOptions): RawPkg[] {
  const nm = `${slash(opt.root).replace(/\/+$/, "")}/node_modules/`;
  const dirs = new Set((opt.always ?? []).map((n) => nm + n));
  for (const id of ids) {
    const d = packageDirOf(id);
    if (d) dirs.add(d);
    for (const [re, name] of VIRTUAL) if (re.test(id)) dirs.add(nm + name);
  }
  const out = new Map<string, RawPkg>();
  for (const found of dirs) {
    const dir = owningPackage(found);
    if (!dir) continue;
    const pj = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: unknown; version?: unknown; license?: unknown; licenses?: unknown; repository?: unknown };
    if (typeof pj.name !== "string") continue;
    const key = `${pj.name}@${String(pj.version ?? "")}`;
    if (out.has(key)) continue;
    const files = licenseFilesIn(dir);
    for (const sub of opt.extraDirs?.[pj.name] ?? []) files.push(...licenseFilesIn(join(dir, sub), `${sub}/`).filter((f) => !opt.skipFiles?.test(f.name)));
    const version = String(pj.version ?? "");
    const source = [repoUrl(pj.repository), `https://www.npmjs.com/package/${pj.name}/v/${version}`].filter(Boolean);
    out.set(key, { name: pj.name, version, license: npmLicense(pj), files, source });
  }
  return [...out.values()].sort(byName);
}

/** cargo metadata --format-version 1 用到的欄位 */
export interface CargoMetadata {
  packages: {
    id: string;
    name: string;
    version: string;
    license: string | null;
    license_file: string | null;
    manifest_path: string;
    targets: { kind: string[] }[];
    repository?: string | null;
  }[];
  resolve: {
    root: string | null;
    nodes: { id: string; deps: { pkg: string; dep_kinds: { kind: string | null; target: string | null }[] }[] }[];
  };
}

function readCrate(p: CargoMetadata["packages"][number]): RawPkg {
  const dir = dirname(p.manifest_path);
  const files = licenseFilesIn(dir);
  if (p.license_file) {
    const file = resolve(dir, p.license_file);
    const name = slash(relative(dir, file));
    if (!files.some((f) => f.name === name) && existsSync(file)) {
      files.push({ name, text: cleanText(readFileSync(file, "utf8")) });
      files.sort((a, b) => cmp(a.name, b.name));
    }
  }
  const source = [`https://docs.rs/crate/${p.name}/${p.version}/source/`, p.repository ?? ""].filter(Boolean);
  return { name: p.name, version: p.version, license: p.license ?? "", files, source };
}

/** keep：cargo tree 列出的「名稱@版本」（parseCargoTree）；沒給就不篩 */
export function collectCargo(meta: CargoMetadata, keep?: Set<string>): RawPkg[] {
  const root = meta.resolve.root;
  if (!root) return [];
  const pkgs = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const seen = new Set([root]);
  const stack = [root];
  const out: RawPkg[] = [];
  while (stack.length) {
    for (const d of nodes.get(stack.pop()!)?.deps ?? []) {
      // 只沿著一般相依走：build（build script）、dev（測試）不會進到程式裡
      if (seen.has(d.pkg) || !d.dep_kinds.some((k) => k.kind === null)) continue;
      const p = pkgs.get(d.pkg);
      // proc-macro 只在編譯時執行，它和它用到的套件都不會進到程式裡
      if (!p || p.targets.some((t) => t.kind.includes("proc-macro"))) continue;
      seen.add(d.pkg);
      stack.push(d.pkg);
      if (!keep || keep.has(`${p.name}@${p.version}`)) out.push(readCrate(p));
    }
  }
  return out.sort(byName);
}

/** cargo tree -f "{p}" 的輸出（每行「名稱 v版本」，後面可能有路徑或 (*)）→「名稱@版本」 */
export function parseCargoTree(text: string): Set<string> {
  const out = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\S+) v(\S+)/.exec(line.trim());
    if (m) out.add(`${m[1]}@${m[2]}`);
  }
  return out;
}

/** cargo -V 的輸出（「cargo 1.100.0 (… 日期)」）→ 工具鏈版本（和 rustc 同一個版本）；認不出來回傳空字串 */
export function toolchainVersion(text: string): string {
  return /^cargo\s+(\S+)/.exec(text.trim())?.[1] ?? "";
}

export function cargoMetadataArgs(manifestPath: string, targetTriple?: string): string[] {
  return ["metadata", "--format-version", "1", "--locked", "--manifest-path", manifestPath, ...(targetTriple ? ["--filter-platform", targetTriple] : [])];
}

export function cargoTreeArgs(manifestPath: string, targetTriple?: string): string[] {
  return ["tree", "--locked", "--manifest-path", manifestPath, "-e", "normal,no-proc-macro", "--prefix", "none", "-f", "{p}", ...(targetTriple ? ["--target", targetTriple] : [])];
}

function runCargo(args: string[]): string {
  return execFileSync("cargo", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

/** 資料夾裡的檔名；或加上 license，改寫清單上顯示的授權名稱 */
export type ManualEntry = string[] | { license?: string; files: string[] };

/** scripts/licenses/manifest.json：套件沒有附授權檔時手動補上的聲明（說明見那個資料夾的 README.md） */
export interface ManualLicenses {
  /** npm、Rust 分開：套件名稱 → 補的檔案；只有套件自己沒有授權檔時才用 */
  packages: { npm?: Record<string, ManualEntry>; cargo?: Record<string, ManualEntry> };
  /**
   * 轉譯或預先編譯的元件：「名稱@版本」→ 對應版本的上游原始碼與建置方式（取代自動產生的原始碼連結）。
   * 套件升級了，舊的項目變成沒用到、打包時提醒（不會把舊版本的連結套到新版本上）
   */
  sources?: { npm?: Record<string, string[]>; cargo?: Record<string, string[]> };
  /**
   * 不是 npm 套件、也不是 crate，但會進到程式裡的（WebView2 SDK、Rust 標準函式庫）；when 的套件有列入時才加。
   * version、source 裡的 {toolchain} 換成 Rust 工具鏈的版本（沒有時版本空白、那個連結拿掉）
   */
  extra: { group: "npm" | "cargo"; name: string; version: string; license: string; when?: string; files: string[]; source?: string[] }[];
}

export function loadManual(dir: string): ManualLicenses {
  return JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as ManualLicenses;
}

/**
 * 補上手動的聲明。missing：補完還是沒有任何授權全文的套件；unused：manifest 裡寫了、這次沒有用到的項目
 * （套件已經自己附授權檔，或不再用了；沒有 Rust 套件時不檢查 Rust 那組）。兩個都在打包時提醒
 */
export function applyManual(
  lists: { npm: RawPkg[]; cargo: RawPkg[] },
  manual: ManualLicenses,
  dir: string,
  vars: { toolchain?: string } = {},
): { npm: RawPkg[]; cargo: RawPkg[]; missing: string[]; unused: string[] } {
  const read = (names: string[]) =>
    names.map((n) => {
      const file = join(dir, n);
      if (!existsSync(file)) throw new Error(`scripts/licenses 的 manifest.json 寫了不存在的檔案：${n}`);
      return { name: n, text: cleanText(readFileSync(file, "utf8")) };
    });
  const groups = ["npm", "cargo"] as const;
  const used = new Set<string>();
  const fill = (group: (typeof groups)[number]) => {
    const table = manual.packages[group] ?? {};
    const sources = manual.sources?.[group] ?? {};
    return lists[group].map((p) => {
      const key = `${p.name}@${p.version}`;
      let out = p;
      if (Object.hasOwn(sources, key)) {
        used.add(`sources.${group}:${key}`);
        out = { ...out, source: sources[key] };
      }
      // Object.hasOwn：套件叫 constructor 之類的名字時，不會讀到物件原型上的東西
      if (p.files.length || !Object.hasOwn(table, p.name)) return out;
      used.add(`${group}:${p.name}`);
      const e = table[p.name];
      const files = Array.isArray(e) ? e : e.files;
      const license = !Array.isArray(e) && e.license ? e.license : p.license;
      return { ...out, license, files: read(files) };
    });
  };
  const out = { npm: fill("npm"), cargo: fill("cargo") };
  for (const e of manual.extra) {
    const list = out[e.group];
    // 沒有這一組的程式（例如網頁版沒有 Rust），或 when 的套件沒有用到
    if (!list.length || (e.when && !list.some((p) => p.name === e.when))) continue;
    const toolchain = vars.toolchain ?? "";
    const sub = (t: string) => t.replaceAll("{toolchain}", toolchain);
    const source = (e.source ?? []).filter((u) => toolchain || !u.includes("{toolchain}")).map(sub);
    list.push({ name: e.name, version: sub(e.version), license: e.license, files: read(e.files), source });
  }
  out.npm.sort(byName);
  out.cargo.sort(byName);
  const missing = [...out.npm, ...out.cargo].filter((p) => !p.files.length).map((p) => `${p.name}@${p.version}`);
  const unused = groups
    .filter((g) => lists[g].length)
    .flatMap((g) => [
      ...Object.keys(manual.packages[g] ?? {}).filter((n) => !used.has(`${g}:${n}`)).map((n) => `${g}:${n}`),
      ...Object.keys(manual.sources?.[g] ?? {}).filter((k) => !used.has(`sources.${g}:${k}`)).map((k) => `sources.${g}:${k}`),
    ]);
  return { ...out, missing, unused };
}

/** 相同的授權全文只存一份（Apache-2.0、MIT 的全文很多套件一樣） */
export function buildLicenseList(npm: RawPkg[], cargo: RawPkg[]): LicenseList {
  const texts: string[] = [];
  const index = new Map<string, number>();
  const at = (text: string) => {
    let i = index.get(text);
    if (i === undefined) {
      i = texts.push(text) - 1;
      index.set(text, i);
    }
    return i;
  };
  const conv = (p: RawPkg): LicensePkg => ({
    name: p.name,
    version: p.version,
    license: p.license,
    files: p.files.map((f) => ({ name: f.name, text: at(f.text) })),
    ...(p.source.length ? { source: p.source } : {}),
  });
  return { texts, npm: npm.map(conv), cargo: cargo.map(conv) };
}

export const SOURCES_FILE = "third-party-sources.md";

/** Markdown 表格的一格：| 要跳脫，換行換成空白 */
const cell = (t: string) => t.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");

/**
 * 給 Release 下載頁的原始碼清單：每個套件一列（名稱、版本、授權、原始碼連結）。
 * 授權全文在 App 的「ℹ 關於」與 third-party-licenses.json；轉譯或預先編譯的元件另見 README 的「隨附元件的原始碼」
 */
export function sourcesMarkdown(lists: { npm: RawPkg[]; cargo: RawPkg[] }, title: string): string {
  const table = (pkgs: RawPkg[]) =>
    ["| 名稱 | 版本 | 授權 | 原始碼 |", "|---|---|---|---|", ...pkgs.map((p) => `| ${cell(p.name)} | ${cell(p.version)} | ${cell(p.license)} | ${p.source.length ? p.source.map(cell).join("<br>") : "（只有二進位檔）"} |`)].join("\n");
  const out = [
    `# 第三方套件的原始碼：${title}`,
    "",
    "安裝檔包含下列第三方套件與元件。授權全文在 App 的「設定 → ℹ 關於」，也在同一個 Release 的 third-party-licenses.json。轉譯或預先編譯的元件（npm 套件裡只有轉譯後的程式或 wasm），對應版本的上游原始碼與建置方式另見本專案 README 的「隨附元件的原始碼」。只有二進位檔、或對不到確切原始碼版本的元件（Microsoft WebView2 SDK 的載入器、pdf.js 附的 JBIG2、OpenJPEG、qcms 解碼器），依本專案 LICENSE-EXCEPTION.md 的額外許可（GPL-3.0 第 7 條）散佈。",
    "",
    `## 網頁介面（JavaScript，${lists.npm.length} 個）`,
    "",
    table(lists.npm),
  ];
  if (lists.cargo.length) out.push("", `## 桌面程式（Rust，${lists.cargo.length} 個）`, "", table(lists.cargo));
  return `${out.join("\n")}\n`;
}

export interface LicensePluginOptions extends NpmOptions {
  /** src-tauri/Cargo.toml */
  manifestPath: string;
  /** 要打包的平台（tauri build 設的 TAURI_ENV_TARGET_TRIPLE）；沒有就是這台電腦的平台 */
  targetTriple?: string;
  /** 打包桌面版（tauri build）：才列 Rust 套件；讀不到就讓打包失敗，不要出一份缺了 Rust 的清單 */
  desktop: boolean;
  /** 手動補的授權聲明（scripts/licenses） */
  manualDir?: string;
  /** 執行 cargo、回傳標準輸出（測試換掉） */
  runCargo?: (args: string[]) => string;
  /** third-party-sources.md 的標題（App 名稱、版本、提交） */
  title?: string;
}

/**
 * main 放在 plugins，worker() 放在 worker.plugins：worker 另外打包（先於主程式的 generateBundle），
 * 它用到的模組記下來，主程式輸出清單時一起算。main.api.options 是給測試看的設定。
 */
export function thirdPartyLicenses(opt: LicensePluginOptions): { main: Plugin; worker: () => Plugin } {
  const workerIds = new Set<string>();
  return {
    main: {
      name: "third-party-licenses",
      apply: "build",
      api: { options: opt },
      generateBundle() {
        const npm = collectNpm([...this.getModuleIds(), ...workerIds], opt);
        let cargo: RawPkg[] = [];
        let toolchain = "";
        if (opt.desktop) {
          const run = opt.runCargo ?? runCargo;
          try {
            const meta = JSON.parse(run(cargoMetadataArgs(opt.manifestPath, opt.targetTriple))) as CargoMetadata;
            cargo = collectCargo(meta, parseCargoTree(run(cargoTreeArgs(opt.manifestPath, opt.targetTriple))));
            // Rust 標準函式庫的版本與原始碼連結（manifest 的 {toolchain}）
            toolchain = toolchainVersion(run(["-V"]));
          } catch (e) {
            throw new Error(`讀不到 Rust 套件的授權（cargo）：${(e as Error).message}`);
          }
        }
        const done = applyManual({ npm, cargo }, opt.manualDir ? loadManual(opt.manualDir) : { packages: {}, extra: [] }, opt.manualDir ?? "", { toolchain });
        if (done.missing.length) this.warn(`這些套件沒有附授權全文，scripts/licenses 也沒有補上：${done.missing.join("、")}`);
        if (done.unused.length) this.warn(`scripts/licenses/manifest.json 有這次沒用到的項目（套件已經自己附授權檔、換了版本，或不再用了）：${done.unused.join("、")}`);
        this.emitFile({ type: "asset", fileName: LICENSE_LIST_FILE, source: JSON.stringify(buildLicenseList(done.npm, done.cargo)) });
        this.emitFile({ type: "asset", fileName: SOURCES_FILE, source: sourcesMarkdown(done, opt.title ?? "") });
      },
    },
    worker: () => ({
      name: "third-party-licenses-worker",
      apply: "build",
      generateBundle() {
        for (const id of this.getModuleIds()) workerIds.add(id);
      },
    }),
  };
}
