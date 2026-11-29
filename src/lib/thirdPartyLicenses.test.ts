/**
 * 設定「ℹ 關於」的第三方開源套件清單（SPEC §16.1，2026-11-29）：打包時從實際打包進去的模組（npm）與
 * 桌面程式連結的 Rust 套件，讀出名稱、版本、授權與授權全文，輸出 third-party-licenses.json。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyManual, buildLicenseList, cargoMetadataArgs, cargoTreeArgs, collectCargo, collectNpm, loadManual, packageDirOf, parseCargoTree, repoUrl, SOURCES_FILE, sourcesMarkdown, thirdPartyLicenses, toolchainVersion, type CargoMetadata, type RawPkg } from "../../scripts/thirdPartyLicenses";
import { filterPackages, LICENSE_LIST_FILE, licenseTexts, type LicenseList } from "./thirdPartyLicenses";

let tmp = "";
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = "";
});
function fixture(files: Record<string, string>): string {
  tmp = mkdtempSync(join(tmpdir(), "tpl-"));
  for (const [rel, text] of Object.entries(files)) {
    const p = join(tmp, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  }
  return tmp.replace(/\\/g, "/");
}
const pkg = (name: string, version: string, license: unknown) => JSON.stringify({ name, version, license });
const names = (list: { name: string; license: string; files: { name: string }[] }[]) => list.map((p) => [p.name, p.license, p.files.map((f) => f.name)]);

describe("npm 套件", () => {
  it("模組編號對應到套件資料夾：一般、scoped、巢狀 node_modules、虛擬模組與查詢字串；不是套件的不算", () => {
    expect(packageDirOf("D:/p/node_modules/katex/dist/katex.mjs")).toBe("D:/p/node_modules/katex");
    expect(packageDirOf("D:\\p\\node_modules\\@rdkit\\rdkit\\RDKit_minimal.wasm?url")).toBe("D:/p/node_modules/@rdkit/rdkit");
    expect(packageDirOf("/p/node_modules/a/node_modules/b/index.js")).toBe("/p/node_modules/a/node_modules/b");
    expect(packageDirOf("\0/p/node_modules/x/index.js?commonjs-proxy")).toBe("/p/node_modules/x");
    expect(packageDirOf("D:/p/src/app/App.tsx")).toBeNull();
    expect(packageDirOf("D:/p/docs/user-guide.md?raw")).toBeNull();
    // 查詢字串不是路徑的一部分（裡面出現 node_modules 也不算）
    expect(packageDirOf("D:/p/src/a.ts?from=D:/p/node_modules/x/b.js")).toBeNull();
    expect(packageDirOf("acorn")).toBeNull();
    expect(packageDirOf("__vite-browser-external")).toBeNull();
    expect(packageDirOf("\0vite/preload-helper.js")).toBeNull();
    expect(packageDirOf("D:/p/node_modules/.vite/deps/react.js")).toBeNull();
    expect(packageDirOf("D:/p/node_modules/@scope")).toBeNull();
  });

  it("讀 package.json 的名稱、版本、授權，與 LICENSE、NOTICE 全文；同一個套件只列一次、照名稱排序", () => {
    const root = fixture({
      "node_modules/zeta/package.json": pkg("zeta", "1.0.0", "MIT"),
      "node_modules/zeta/LICENSE": "MIT zeta\r\nline 2\r\n",
      // 名字像授權檔的程式（cytoscape 的 license-update.mjs）不算
      "node_modules/zeta/license-update.mjs": "console.log(1)",
      "node_modules/zeta/LICENSE.json": "{}",
      "node_modules/@s/alpha/package.json": pkg("@s/alpha", "2.0.0", "Apache-2.0"),
      "node_modules/@s/alpha/LICENSE.txt": "Apache text",
      "node_modules/@s/alpha/NOTICE": "notice alpha",
      "node_modules/@s/alpha/README.md": "not a license",
      "node_modules/@s/alpha/esm/package.json": JSON.stringify({ type: "module" }),
    });
    const ids = [`${root}/node_modules/zeta/lib/x.js`, `${root}/node_modules/zeta/index.js`, `${root}/node_modules/@s/alpha/esm/a.js`, `${root}/src/main.ts`];
    expect(collectNpm(ids, { root })).toEqual([
      {
        name: "@s/alpha",
        version: "2.0.0",
        license: "Apache-2.0",
        files: [{ name: "LICENSE.txt", text: "Apache text" }, { name: "NOTICE", text: "notice alpha" }],
        source: ["https://www.npmjs.com/package/@s/alpha/v/2.0.0"],
      },
      { name: "zeta", version: "1.0.0", license: "MIT", files: [{ name: "LICENSE", text: "MIT zeta\nline 2" }], source: ["https://www.npmjs.com/package/zeta/v/1.0.0"] },
    ]);
  });

  it("授權欄位的舊寫法、沒有附全文的套件、pdf.js 另外放的字型授權、Vite 與 Rolldown 的輔助程式碼", () => {
    const root = fixture({
      "node_modules/old/package.json": JSON.stringify({ name: "old", version: "0.1.0", licenses: [{ type: "MIT" }, { type: "GPL-2.0" }] }),
      "node_modules/obj/package.json": JSON.stringify({ name: "obj", version: "1.0.0", license: { type: "BSD-3-Clause" } }),
      "node_modules/bare/package.json": pkg("bare", "3.0.0", "ISC"),
      "node_modules/pdfjs-dist/package.json": pkg("pdfjs-dist", "5.0.0", "Apache-2.0"),
      "node_modules/pdfjs-dist/LICENSE": "pdfjs",
      "node_modules/pdfjs-dist/standard_fonts/LICENSE_FOXIT": "foxit",
      "node_modules/pdfjs-dist/standard_fonts/FoxitSans.pfb": "bin",
      // QuickJS（PDF 腳本的沙盒）App 沒用到、不打包：它的授權檔也不列
      "node_modules/pdfjs-dist/wasm/LICENSE_QUICKJS": "quickjs",
      "node_modules/pdfjs-dist/wasm/LICENSE_PDFJS_QUICKJS": "quickjs",
      "node_modules/pdfjs-dist/wasm/LICENSE_QCMS": "qcms",
      "node_modules/vite/package.json": pkg("vite", "8.0.0", "MIT"),
      "node_modules/vite/LICENSE.md": "vite",
      "node_modules/rolldown/package.json": pkg("rolldown", "1.0.0", "MIT"),
      "node_modules/rolldown/LICENSE": "rolldown",
    });
    const ids = ["old/a.js", "obj/a.js", "bare/a.js", "pdfjs-dist/build/pdf.mjs"].map((x) => `${root}/node_modules/${x}`).concat("\0vite/preload-helper.js");
    const got = collectNpm(ids, { root, extraDirs: { "pdfjs-dist": ["standard_fonts", "wasm"] }, skipFiles: /quickjs/i, always: ["rolldown"] });
    expect(names(got)).toEqual([
      ["bare", "ISC", []],
      ["obj", "BSD-3-Clause", []],
      ["old", "MIT OR GPL-2.0", []],
      ["pdfjs-dist", "Apache-2.0", ["LICENSE", "standard_fonts/LICENSE_FOXIT", "wasm/LICENSE_QCMS"]],
      ["rolldown", "MIT", ["LICENSE"]],
      ["vite", "MIT", ["LICENSE.md"]],
    ]);
  });

  it("原始碼連結（GPL-3.0 的對應原始碼涵蓋打包進去的程式庫）：套件的 repository（各種寫法）＋ npm 上這一版的檔案", () => {
    expect(repoUrl("git+https://github.com/a/b.git")).toBe("https://github.com/a/b");
    expect(repoUrl({ type: "git", url: "git://github.com/c/d.git" })).toBe("https://github.com/c/d");
    expect(repoUrl("github:e/f")).toBe("https://github.com/e/f");
    expect(repoUrl("e/f")).toBe("https://github.com/e/f");
    expect(repoUrl("git@github.com:g/h.git")).toBe("https://github.com/g/h");
    expect(repoUrl("https://gitlab.com/i/j")).toBe("https://gitlab.com/i/j");
    expect(repoUrl({ type: "git", url: "https://github.com/epam/ketcher.git", directory: "packages/ketcher-core" })).toBe("https://github.com/epam/ketcher/tree/HEAD/packages/ketcher-core");
    expect(repoUrl(undefined)).toBe("");
    expect(repoUrl("not a url")).toBe("");
    const root = fixture({ "node_modules/k/package.json": JSON.stringify({ name: "k", version: "3.0.0", license: "MIT", repository: { type: "git", url: "git+https://github.com/x/k.git" } }) });
    expect(collectNpm([`${root}/node_modules/k/index.js`], { root })[0].source).toEqual(["https://github.com/x/k", "https://www.npmjs.com/package/k/v/3.0.0"]);
  });

  it("最內層的資料夾沒有 package.json（套件自己打包進去的副本）：算外層的套件", () => {
    const root = fixture({
      "node_modules/outer/package.json": pkg("outer", "3.0.0", "Apache-2.0"),
      "node_modules/outer/LICENSE": "outer",
      "node_modules/outer/dist/node_modules/inner/index.js": "",
    });
    expect(names(collectNpm([`${root}/node_modules/outer/dist/node_modules/inner/index.js`], { root }))).toEqual([["outer", "Apache-2.0", ["LICENSE"]]]);
  });

  it("這個專案實際的套件：KaTeX 是 MIT、有授權全文", () => {
    const root = process.cwd().replace(/\\/g, "/");
    const [katex] = collectNpm([`${root}/node_modules/katex/dist/katex.mjs`], { root });
    expect(katex.name).toBe("katex");
    expect(katex.license).toBe("MIT");
    expect(katex.files.map((f) => f.text).join("\n")).toContain("Permission is hereby granted");
  });
});

describe("Rust 套件", () => {
  it("只列從主程式一路用到（一般相依）的套件；不列主程式自己、只在編譯時用的（build、proc-macro）與測試用的", () => {
    const root = fixture({
      "reg/serde/LICENSE-MIT": "mit serde",
      "reg/serde/LICENSE-APACHE": "apache",
      "reg/ring/LICENSE": "ring license",
      "reg/odd/COPYRIGHT.txt": "odd copyright",
      "reg/odd/legal/TERMS": "odd terms",
    });
    const p = (name: string, license: string | null, kind = "lib", license_file: string | null = null) => ({
      id: name,
      name,
      version: "1.0.0",
      license,
      license_file,
      manifest_path: `${root}/reg/${name}/Cargo.toml`,
      targets: [{ kind: [kind] }],
    });
    const dep = (pkg: string, ...kinds: (string | null)[]) => ({ pkg, dep_kinds: kinds.map((kind) => ({ kind, target: null })) });
    const meta: CargoMetadata = {
      packages: [p("app", "GPL-3.0-only", "bin"), p("serde", "MIT OR Apache-2.0"), p("serde_derive", "MIT", "proc-macro"), p("syn", "MIT"), p("cc", "MIT"), p("tempfile", "MIT"), p("ring", null, "lib", "LICENSE"), p("both", "MIT"), p("odd", null, "lib", "legal/TERMS")],
      resolve: {
        root: "app",
        nodes: [
          { id: "app", deps: [dep("serde", null), dep("cc", "build"), dep("tempfile", "dev"), dep("ring", null), dep("both", "build", null), dep("odd", null)] },
          { id: "serde", deps: [dep("serde_derive", null)] },
          { id: "serde_derive", deps: [dep("syn", null)] },
          { id: "syn", deps: [] },
          { id: "cc", deps: [] },
          { id: "tempfile", deps: [] },
          { id: "ring", deps: [] },
          { id: "both", deps: [dep("cc", null)] },
          { id: "odd", deps: [] },
        ],
      },
    };
    expect(collectCargo(meta).find((x) => x.name === "serde")!.source).toEqual(["https://docs.rs/crate/serde/1.0.0/source/"]);
    expect(names(collectCargo(meta))).toEqual([
      ["both", "MIT", []],
      ["cc", "MIT", []],
      ["odd", "", ["COPYRIGHT.txt", "legal/TERMS"]],
      ["ring", "", ["LICENSE"]],
      ["serde", "MIT OR Apache-2.0", ["LICENSE-APACHE", "LICENSE-MIT"]],
    ]);
  });
});

describe("Rust 的原始碼連結與工具鏈版本", () => {
  it("docs.rs 上這一版的原始碼（crate 本身就是原始碼）＋ repository；工具鏈版本照 cargo -V", () => {
    const meta: CargoMetadata = {
      packages: [
        { id: "app", name: "app", version: "1.0.0", license: "GPL-3.0-only", license_file: null, manifest_path: "x/Cargo.toml", targets: [{ kind: ["bin"] }] },
        { id: "t", name: "tauri", version: "2.9.0", license: "MIT", license_file: null, manifest_path: "y/Cargo.toml", targets: [{ kind: ["lib"] }], repository: "https://github.com/tauri-apps/tauri" },
      ],
      resolve: { root: "app", nodes: [{ id: "app", deps: [{ pkg: "t", dep_kinds: [{ kind: null, target: null }] }] }, { id: "t", deps: [] }] },
    };
    expect(collectCargo(meta)[0].source).toEqual(["https://docs.rs/crate/tauri/2.9.0/source/", "https://github.com/tauri-apps/tauri"]);
    expect(toolchainVersion("cargo 1.100.0 (0ef1bc386 2026-11-09)\n")).toBe("1.100.0");
    expect(toolchainVersion("cargo 1.101.0-nightly (abc 2026-12-01)")).toBe("1.101.0-nightly");
    expect(toolchainVersion("???")).toBe("");
  });
});

describe("Rust：照 cargo tree 篩掉只在編譯時用到的", () => {
  it("cargo metadata 的相依圖會把 build 用的 feature 合併進來；只留 cargo tree（一般相依、不含 proc-macro）有的", () => {
    const root = fixture({});
    const p = (name: string) => ({ id: name, name, version: "1.0.0", license: "MIT", license_file: null, manifest_path: `${root}/reg/${name}/Cargo.toml`, targets: [{ kind: ["lib"] }] });
    const dep = (pkg: string) => ({ pkg, dep_kinds: [{ kind: null, target: null }] });
    const meta: CargoMetadata = {
      packages: [p("app"), p("tauri-utils"), p("html5ever"), p("serde")],
      resolve: { root: "app", nodes: [{ id: "app", deps: [dep("tauri-utils")] }, { id: "tauri-utils", deps: [dep("html5ever"), dep("serde")] }, { id: "html5ever", deps: [] }, { id: "serde", deps: [] }] },
    };
    expect(collectCargo(meta).map((x) => x.name)).toEqual(["html5ever", "serde", "tauri-utils"]);
    const keep = parseCargoTree("app v1.0.0 (D:\\p\\src-tauri)\ntauri-utils v1.0.0\nserde v1.0.0\nserde v1.0.0 (*)\n\n");
    expect([...keep].sort()).toEqual(["app@1.0.0", "serde@1.0.0", "tauri-utils@1.0.0"]);
    expect(collectCargo(meta, keep).map((x) => x.name)).toEqual(["serde", "tauri-utils"]);
  });

  it("cargo 的參數：鎖定 Cargo.lock；只看要打包的平台；cargo tree 只要一般相依、不含 proc-macro", () => {
    expect(cargoMetadataArgs("m/Cargo.toml", "x86_64-pc-windows-msvc")).toEqual(["metadata", "--format-version", "1", "--locked", "--manifest-path", "m/Cargo.toml", "--filter-platform", "x86_64-pc-windows-msvc"]);
    expect(cargoMetadataArgs("m/Cargo.toml")).toEqual(["metadata", "--format-version", "1", "--locked", "--manifest-path", "m/Cargo.toml"]);
    expect(cargoTreeArgs("m/Cargo.toml", "x86_64-pc-windows-msvc")).toEqual(["tree", "--locked", "--manifest-path", "m/Cargo.toml", "-e", "normal,no-proc-macro", "--prefix", "none", "-f", "{p}", "--target", "x86_64-pc-windows-msvc"]);
    expect(cargoTreeArgs("m/Cargo.toml")).toEqual(["tree", "--locked", "--manifest-path", "m/Cargo.toml", "-e", "normal,no-proc-macro", "--prefix", "none", "-f", "{p}"]);
  });
});

describe("套件沒有附授權檔時手動補上（scripts/licenses）", () => {
  const raw = (name: string, files: RawPkg["files"] = []): RawPkg => ({ name, version: "1.0.0", license: "MIT", files, source: [] });

  it("只補沒有授權檔的；npm、Rust 分開對照；可以改寫顯示的授權名稱；extra 照 when 決定要不要加；還是沒有的、沒用到的列出來", () => {
    const dir = fixture({ "a.txt": "A notice\r\n", "apache.txt": "APACHE", "sdk.txt": "SDK", "w.txt": "W3C" });
    const manual = {
      packages: { npm: { a: ["a.txt", "apache.txt"], b: ["a.txt"], w: { license: "W3C（package.json 寫 Apache-2.0）", files: ["w.txt"] } }, cargo: { gone: ["a.txt"] } },
      extra: [
        { group: "cargo" as const, name: "SDK", version: "", license: "BSD-3-Clause", when: "sys", files: ["sdk.txt"] },
        { group: "cargo" as const, name: "std", version: "", license: "MIT OR Apache-2.0", when: "nope", files: ["sdk.txt"] },
      ],
    };
    // constructor：查表不會讀到物件原型上的東西；cargo 的 a：npm 那組的 a 不會補到 Rust 這邊
    const out = applyManual({ npm: [raw("a"), raw("b", [{ name: "LICENSE", text: "own" }]), raw("c"), raw("constructor"), raw("w")], cargo: [raw("sys"), raw("a")] }, manual, dir);
    expect(out.npm.map((p) => [p.name, p.license, p.files])).toEqual([
      ["a", "MIT", [{ name: "a.txt", text: "A notice" }, { name: "apache.txt", text: "APACHE" }]],
      ["b", "MIT", [{ name: "LICENSE", text: "own" }]],
      ["c", "MIT", []],
      ["constructor", "MIT", []],
      ["w", "W3C（package.json 寫 Apache-2.0）", [{ name: "w.txt", text: "W3C" }]],
    ]);
    expect(out.cargo.map((p) => [p.name, p.license, p.files.map((f) => f.name)])).toEqual([
      ["SDK", "BSD-3-Clause", ["sdk.txt"]],
      ["a", "MIT", []],
      ["sys", "MIT", []],
    ]);
    expect(out.missing).toEqual(["c@1.0.0", "constructor@1.0.0", "a@1.0.0", "sys@1.0.0"]);
    // b 自己有授權檔、gone 這次沒有用到
    expect(out.unused).toEqual(["npm:b", "cargo:gone"]);
    // 預先編譯、轉譯的元件：原始碼連結換成對應版本的上游；extra 的 {toolchain} 換成工具鏈版本
    const pre = applyManual(
      { npm: [raw("elkjs", [{ name: "LICENSE", text: "x" }])], cargo: [raw("sys", [{ name: "L", text: "y" }])] },
      {
        packages: {},
        // 照「名稱@版本」對：套件升級了，舊的連結不會默默套到新版本上（變成沒用到的項目，打包時提醒）
        sources: { npm: { "elkjs@1.0.0": ["https://github.com/kieler/elkjs/releases/tag/0.12.1", "https://github.com/eclipse-elk/elk/releases/tag/v0.12.1"] } },
        extra: [{ group: "cargo", name: "std", version: "{toolchain}", license: "MIT OR Apache-2.0", files: ["a.txt"], source: ["https://github.com/rust-lang/rust/tree/{toolchain}/library"] }],
      },
      dir,
      { toolchain: "1.100.0" },
    );
    expect(pre.npm[0].source).toEqual(["https://github.com/kieler/elkjs/releases/tag/0.12.1", "https://github.com/eclipse-elk/elk/releases/tag/v0.12.1"]);
    expect(pre.cargo.find((p) => p.name === "std")).toMatchObject({ version: "1.100.0", source: ["https://github.com/rust-lang/rust/tree/1.100.0/library"] });
    expect(pre.unused).toEqual([]);
    // sources 寫了、這次沒用到的也提醒
    expect(applyManual({ npm: [raw("a")], cargo: [] }, { packages: {}, sources: { npm: { "a@0.9.0": ["u"] } }, extra: [] }, dir).unused).toEqual(["sources.npm:a@0.9.0"]);
    // 沒有工具鏈版本（讀不到 cargo -V）：版本空白，帶 {toolchain} 的連結拿掉
    const noVer = applyManual({ npm: [], cargo: [raw("sys", [{ name: "L", text: "y" }])] }, { packages: {}, extra: [{ group: "cargo", name: "std", version: "{toolchain}", license: "MIT", files: ["a.txt"], source: ["https://x/{toolchain}", "https://y"] }] }, dir);
    expect(noVer.cargo.find((p) => p.name === "std")).toMatchObject({ version: "", source: ["https://y"] });
    // 沒有任何 Rust 套件（只打包網頁版）：Rust 的 extra 不加，Rust 那組也不檢查有沒有用到
    const web = applyManual({ npm: [], cargo: [] }, { packages: { cargo: { gone: ["a.txt"] } }, extra: [{ ...manual.extra[0], when: undefined }] }, dir);
    expect(web.cargo).toEqual([]);
    expect(web.unused).toEqual([]);
  });

  it("manifest 寫的檔案不存在：打包失敗（打錯字不會默默少一份）", () => {
    const dir = fixture({ "a.txt": "A" });
    expect(() => applyManual({ npm: [raw("a")], cargo: [] }, { packages: { npm: { a: ["nope.txt"] } }, extra: [] }, dir)).toThrow("manifest.json 寫了不存在的檔案：nope.txt");
  });

  it("repo 裡的 scripts/licenses：manifest 寫的檔案都在；WebView2 SDK、Rust 標準函式庫、RDKit 的版權聲明都有", () => {
    const manual = loadManual("scripts/licenses");
    const entries = [...Object.values(manual.packages.npm ?? {}), ...Object.values(manual.packages.cargo ?? {})];
    const files = [...entries.flatMap((e) => (Array.isArray(e) ? e : e.files)), ...manual.extra.flatMap((e) => e.files)];
    for (const f of files) expect(existsSync(join("scripts/licenses", f)), f).toBe(true);
    expect(manual.extra.map((e) => e.name)).toEqual(["Microsoft WebView2 SDK（WebView2LoaderStatic）", "Rust 標準函式庫（std）"]);
    expect(readFileSync("scripts/licenses/webview2-sdk.txt", "utf8")).toContain("Copyright (C) Microsoft Corporation. All rights reserved.");
    expect(readFileSync("scripts/licenses/rdkit.txt", "utf8")).toContain("Rational Discovery LLC, Greg Landrum");
    expect(readFileSync("scripts/licenses/rust-std.txt", "utf8")).toContain("dual-licensed under Apache 2.0 and MIT");
    // 預先編譯、轉譯的元件：README 的清單和 manifest 的 sources 是同一份（另一個 AI 第 3 次複查 P2）
    const readme = readFileSync("README.md", "utf8");
    const urls = [...Object.values(manual.sources?.npm ?? {}), ...Object.values(manual.sources?.cargo ?? {})].flat();
    expect(urls.length).toBeGreaterThanOrEqual(8);
    for (const u of urls) expect(readme, u).toContain(u);
    // 鍵是「名稱@版本」，版本要和現在裝的一樣
    const keys = Object.keys(manual.sources?.npm ?? {});
    // elkjs 不打包（2026-11-29 使用者決定，src/lib/elkStub.ts）：不在清單裡
    expect(keys.some((k) => k.startsWith("elkjs@"))).toBe(false);
    for (const n of ["openchemlib", "@rdkit/rdkit", "ketcher-standalone", "pdfjs-dist"]) {
      const v = (JSON.parse(readFileSync(`node_modules/${n}/package.json`, "utf8")) as { version: string }).version;
      expect(keys, n).toContain(`${n}@${v}`);
    }
    // 範本的佔位字不會出現在畫面上（子 agent 第 2 輪 P3）
    for (const f of new Set(files)) expect(readFileSync(join("scripts/licenses", f), "utf8"), f).not.toMatch(/<year>|<copyright holders>|<copyright notice>/);
  });
});

describe("GPL 第 7 條的額外許可（LICENSE-EXCEPTION.md）", () => {
  it("LICENSE 第一段指到它；它寫明允許結合的元件：WebView2 SDK 的載入器、pdf.js 的 JBIG2、OpenJPEG、qcms 解碼器；GPL 原文不動", () => {
    const license = readFileSync("LICENSE", "utf8").replace(/\r\n/g, "\n");
    const head = license.slice(0, license.indexOf("GNU GENERAL PUBLIC LICENSE"));
    expect(head).toContain("Copyright (C) 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)");
    expect(head).toContain("LICENSE-EXCEPTION.md");
    expect(license).toContain("                    GNU GENERAL PUBLIC LICENSE\n                       Version 3, 29 June 2007");
    const ex = readFileSync("LICENSE-EXCEPTION.md", "utf8");
    expect(ex).toContain("Additional permission under GNU GPL version 3 section 7");
    for (const part of ["WebView2LoaderStatic", "jbig2.wasm", "openjpeg.wasm", "qcms_bg.wasm", "nowasm_fallback"]) expect(ex, part).toContain(part);
    expect(ex).toContain("Corresponding Source");
  });
});

describe("Release 用的原始碼清單（third-party-sources.md）", () => {
  it("每個套件一列：名稱、版本、授權、原始碼連結；標題寫版本與提交；表格裡的 | 跳脫", () => {
    const md = sourcesMarkdown(
      {
        npm: [{ name: "react", version: "19.3.1", license: "MIT", files: [], source: ["https://github.com/react/react", "https://www.npmjs.com/package/react/v/19.3.1"] }],
        cargo: [
          { name: "Microsoft WebView2 SDK", version: "", license: "BSD-3-Clause", files: [], source: [] },
          { name: "odd", version: "1.0.0", license: "MIT | Apache-2.0", files: [], source: ["https://docs.rs/crate/odd/1.0.0/source/"] },
        ],
      },
      "AI-Tutor-Maieutic 1.0.0（提交 abc1234）",
    );
    expect(md).toContain("# 第三方套件的原始碼：AI-Tutor-Maieutic 1.0.0（提交 abc1234）");
    expect(md).toContain("## 網頁介面（JavaScript，1 個）");
    expect(md).toContain("## 桌面程式（Rust，2 個）");
    expect(md).toContain("| react | 19.3.1 | MIT | https://github.com/react/react<br>https://www.npmjs.com/package/react/v/19.3.1 |");
    expect(md).toContain("| Microsoft WebView2 SDK |  | BSD-3-Clause | （只有二進位檔） |");
    expect(md).toContain("| odd | 1.0.0 | MIT \\| Apache-2.0 | https://docs.rs/crate/odd/1.0.0/source/ |");
    expect(md).toContain("README");
    // 只有二進位檔的元件照 GPL 第 7 條的額外許可散佈
    expect(md).toContain("LICENSE-EXCEPTION.md");
    // 只打包網頁版：沒有 Rust 那一節
    expect(sourcesMarkdown({ npm: [], cargo: [] }, "x")).not.toContain("桌面程式");
  });
});

describe("輸出的清單", () => {
  it("相同的授權全文只存一份；畫面用的時候換回全文", () => {
    const list = buildLicenseList(
      [{ name: "a", version: "1", license: "Apache-2.0", files: [{ name: "LICENSE", text: "APACHE" }], source: ["https://github.com/x/a"] }],
      [{ name: "b", version: "2", license: "Apache-2.0", files: [{ name: "LICENSE-APACHE", text: "APACHE" }, { name: "LICENSE-MIT", text: "MIT b" }], source: [] }],
    );
    // 原始碼連結照樣帶著；沒有的不寫這個欄位
    expect(list.npm[0].source).toEqual(["https://github.com/x/a"]);
    expect("source" in list.cargo[0]).toBe(false);
    expect(list.texts).toEqual(["APACHE", "MIT b"]);
    expect(list.npm[0].files).toEqual([{ name: "LICENSE", text: 0 }]);
    expect(list.cargo[0].files).toEqual([{ name: "LICENSE-APACHE", text: 0 }, { name: "LICENSE-MIT", text: 1 }]);
    expect(licenseTexts(list, list.cargo[0])).toEqual([
      { name: "LICENSE-APACHE", text: "APACHE" },
      { name: "LICENSE-MIT", text: "MIT b" },
    ]);
  });

  it("搜尋：名稱或授權，不分大小寫", () => {
    const list: LicenseList = {
      texts: [],
      npm: [
        { name: "React", version: "19", license: "MIT", files: [] },
        { name: "pdfjs-dist", version: "5", license: "Apache-2.0", files: [] },
      ],
      cargo: [{ name: "tauri", version: "2", license: "Apache-2.0 OR MIT", files: [] }],
    };
    expect(filterPackages(list.npm, " react ").map((p) => p.name)).toEqual(["React"]);
    expect(filterPackages(list.npm, "APACHE").map((p) => p.name)).toEqual(["pdfjs-dist"]);
    expect(filterPackages(list.cargo, "").map((p) => p.name)).toEqual(["tauri"]);
  });
});

describe("打包時產生清單（Vite 外掛）", () => {
  const setup = () => {
    const root = fixture({
      "node_modules/a/package.json": pkg("a", "1.0.0", "MIT"),
      "node_modules/a/LICENSE": "A",
      "node_modules/b/package.json": pkg("b", "2.0.0", "ISC"),
      "node_modules/b/LICENSE": "B",
    });
    const meta: CargoMetadata = {
      packages: [
        { id: "app", name: "app", version: "1.0.0", license: "GPL-3.0-only", license_file: null, manifest_path: `${root}/app/Cargo.toml`, targets: [{ kind: ["bin"] }] },
        { id: "tauri", name: "tauri", version: "2.0.0", license: "Apache-2.0 OR MIT", license_file: null, manifest_path: `${root}/reg/tauri/Cargo.toml`, targets: [{ kind: ["lib"] }] },
      ],
      resolve: { root: "app", nodes: [{ id: "app", deps: [{ pkg: "tauri", dep_kinds: [{ kind: null, target: null }] }] }, { id: "tauri", deps: [] }] },
    };
    return { root, meta };
  };
  /** 假的 cargo：metadata 回傳 meta，tree 回傳 meta 裡所有套件 */
  const fakeCargo = (meta: CargoMetadata) =>
    vi.fn((args: string[]) => (args[0] === "-V" ? "cargo 1.100.0 (0ef1bc386 2026-11-09)" : args[0] === "metadata" ? JSON.stringify(meta) : meta.packages.map((p) => `${p.name} v${p.version}`).join("\n")));
  type Hook = (this: unknown, ...a: unknown[]) => void;
  const run = (plugin: { generateBundle?: unknown }, ctx: object) => (plugin.generateBundle as Hook).call(ctx, {}, {});

  it("主程式與 worker 的模組都算進去，輸出 third-party-licenses.json；只在打包時執行", () => {
    const { root, meta } = setup();
    const runCargo = fakeCargo(meta);
    const tp = thirdPartyLicenses({ root, manifestPath: "src-tauri/Cargo.toml", targetTriple: "x86_64-pc-windows-msvc", runCargo, desktop: true, title: "測試版" });
    expect(tp.main.apply).toBe("build");
    run(tp.worker(), { getModuleIds: () => [`${root}/node_modules/b/index.js`] });
    const emitFile = vi.fn();
    run(tp.main, { getModuleIds: () => [`${root}/node_modules/a/index.js`, `${root}/src/main.ts`], emitFile, warn: vi.fn() });
    // 給 App 的 JSON，和給 Release 頁面的 Markdown
    expect(emitFile.mock.calls.map((c) => (c[0] as { fileName: string }).fileName)).toEqual([LICENSE_LIST_FILE, SOURCES_FILE]);
    const md = (emitFile.mock.calls[1][0] as { source: string }).source;
    expect(md).toContain("# 第三方套件的原始碼：測試版");
    expect(md).toContain("| tauri | 2.0.0 | Apache-2.0 OR MIT | https://docs.rs/crate/tauri/2.0.0/source/ |");
    const out = emitFile.mock.calls[0][0] as { type: string; fileName: string; source: string };
    expect(out.type).toBe("asset");
    expect(out.fileName).toBe(LICENSE_LIST_FILE);
    const list = JSON.parse(out.source) as LicenseList;
    expect(list.npm.map((p) => p.name)).toEqual(["a", "b"]);
    expect(list.cargo.map((p) => [p.name, p.license])).toEqual([["tauri", "Apache-2.0 OR MIT"]]);
    expect(list.texts).toEqual(["A", "B"]);
    expect(runCargo.mock.calls.map((c) => c[0])).toEqual([cargoMetadataArgs("src-tauri/Cargo.toml", "x86_64-pc-windows-msvc"), cargoTreeArgs("src-tauri/Cargo.toml", "x86_64-pc-windows-msvc"), ["-V"]]);
    expect(list.cargo[0].source).toEqual(["https://docs.rs/crate/tauri/2.0.0/source/"]);
  });

  it("沒有授權檔、scripts/licenses 也沒補的套件：打包時提醒", () => {
    const root = fixture({ "node_modules/a/package.json": pkg("a", "1.0.0", "MIT"), "lic/manifest.json": JSON.stringify({ packages: {}, extra: [] }) });
    const warn = vi.fn();
    const tp = thirdPartyLicenses({ root, manifestPath: "x", runCargo: vi.fn(), desktop: false, manualDir: `${root}/lic` });
    run(tp.main, { getModuleIds: () => [`${root}/node_modules/a/index.js`], emitFile: vi.fn(), warn });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("a@1.0.0"));
  });

  it("manifest 裡寫了、這次沒有用到的項目：打包時提醒", () => {
    const root = fixture({ "node_modules/a/package.json": pkg("a", "1.0.0", "MIT"), "node_modules/a/LICENSE": "A", "lic/manifest.json": JSON.stringify({ packages: { npm: { zzz: ["x.txt"] } }, extra: [] }) });
    const warn = vi.fn();
    const tp = thirdPartyLicenses({ root, manifestPath: "x", runCargo: vi.fn(), desktop: false, manualDir: `${root}/lic` });
    run(tp.main, { getModuleIds: () => [`${root}/node_modules/a/index.js`], emitFile: vi.fn(), warn });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("npm:zzz"));
  });

  it("vite.config.ts：主程式與 worker 都掛上外掛；版本、提交編號給畫面用", async () => {
    const { default: config } = await import("../../vite.config");
    const c = await (config as (env: { mode: string; command: string }) => Promise<import("vite").UserConfig> | import("vite").UserConfig)({ mode: "production", command: "build" });
    const names = (c.plugins ?? []).flat().map((p) => (p as { name?: string } | null)?.name);
    expect(names).toContain("third-party-licenses");
    const worker = await (c.worker?.plugins as () => { name: string }[])();
    expect(worker.map((p) => p.name)).toContain("third-party-licenses-worker");
    expect(JSON.parse(c.define!.__APP_VERSION__ as string)).toBe(JSON.parse(readFileSync("package.json", "utf8")).version);
    // 不在 git 裡（原始碼壓縮檔）就是空字串；git 遇到前綴重複時會多給幾碼
    expect(JSON.parse(c.define!.__APP_COMMIT__ as string)).toMatch(/^([0-9a-f]{7,})?$/);
  });

  it("vite.config.ts：pdf.js 的 QuickJS（PDF 腳本的沙盒，App 沒用到）不複製進 dist；JBIG2、OpenJPEG、QCMS 照舊；清單標題寫版本", async () => {
    const { default: config } = await import("../../vite.config");
    const c = await (config as (env: { mode: string; command: string }) => Promise<import("vite").UserConfig> | import("vite").UserConfig)({ mode: "production", command: "build" });
    const plugins = (c.plugins ?? []).flat() as { name?: string; generateBundle?: unknown; api?: { options: { title?: string; skipFiles?: RegExp } } }[];
    const pdfjs = plugins.find((p) => p?.name === "pdfjs-assets")!;
    const emitFile = vi.fn();
    (pdfjs.generateBundle as (this: unknown) => void).call({ emitFile });
    const files = emitFile.mock.calls.map((x) => (x[0] as { fileName: string }).fileName);
    expect(files).toContain("pdfjs/wasm/jbig2.wasm");
    expect(files).toContain("pdfjs/wasm/openjpeg.wasm");
    expect(files).toContain("pdfjs/wasm/qcms_bg.wasm");
    expect(files.filter((f) => /quickjs/i.test(f))).toEqual([]);
    const opts = plugins.find((p) => p?.name === "third-party-licenses")!.api!.options;
    expect(opts.skipFiles!.test("LICENSE_PDFJS_QUICKJS")).toBe(true);
    const version = (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version;
    expect(opts.title).toContain(`AI-Tutor-Maieutic ${version}`);
  });

  it("vite.config.ts：tauri build 設的環境變數決定是不是桌面版、要打包的平台", async () => {
    const { default: config } = await import("../../vite.config");
    const opts = async () => {
      const c = await (config as (env: { mode: string; command: string }) => Promise<import("vite").UserConfig> | import("vite").UserConfig)({ mode: "production", command: "build" });
      const main = (c.plugins ?? []).flat().find((p) => (p as { name?: string } | null)?.name === "third-party-licenses") as { api: { options: { desktop: boolean; targetTriple?: string; manifestPath: string; manualDir?: string } } };
      return main.api.options;
    };
    vi.stubEnv("TAURI_ENV_PLATFORM", "windows");
    vi.stubEnv("TAURI_ENV_TARGET_TRIPLE", "x86_64-pc-windows-msvc");
    try {
      const o = await opts();
      expect(o.desktop).toBe(true);
      expect(o.targetTriple).toBe("x86_64-pc-windows-msvc");
      expect(o.manifestPath.replace(/\\/g, "/")).toMatch(/src-tauri\/Cargo\.toml$/);
      expect(o.manualDir!.replace(/\\/g, "/")).toMatch(/scripts\/licenses$/);
    } finally {
      vi.unstubAllEnvs();
    }
    vi.stubEnv("TAURI_ENV_PLATFORM", "");
    try {
      expect((await opts()).desktop).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("打包桌面版讀不到 Rust 套件（沒有 cargo）就失敗；只打包網頁版不跑 cargo（網頁版沒有 Rust 程式）", () => {
    const { root } = setup();
    const runCargo = vi.fn(() => {
      throw new Error("找不到 cargo");
    });
    const ids = { getModuleIds: () => [`${root}/node_modules/a/index.js`] };
    expect(() => run(thirdPartyLicenses({ root, manifestPath: "x", runCargo, desktop: true }).main, { ...ids, emitFile: vi.fn(), warn: vi.fn() })).toThrow("找不到 cargo");
    runCargo.mockClear();
    const emitFile = vi.fn();
    run(thirdPartyLicenses({ root, manifestPath: "x", runCargo, desktop: false }).main, { ...ids, emitFile, warn: vi.fn() });
    expect(runCargo).not.toHaveBeenCalled();
    const list = JSON.parse((emitFile.mock.calls.find((c) => (c[0] as { fileName: string }).fileName === LICENSE_LIST_FILE)![0] as { source: string }).source) as LicenseList;
    expect(list.npm.map((p) => p.name)).toEqual(["a"]);
    expect(list.cargo).toEqual([]);
  });
});
