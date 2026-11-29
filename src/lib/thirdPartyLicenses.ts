// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 第三方開源套件清單（設定的「ℹ 關於」，SPEC §16.1）。清單在打包時產生（scripts/thirdPartyLicenses.ts），
 * 放在 dist 的 third-party-licenses.json；開發模式沒有這個檔案。
 */

export const LICENSE_LIST_FILE = "third-party-licenses.json";

/** 一個套件：名稱、版本、授權（SPDX 寫法；空字串＝套件沒寫，看全文）、授權檔（text 是 texts 的索引） */
export interface LicensePkg {
  name: string;
  version: string;
  license: string;
  files: { name: string; text: number }[];
  /** 原始碼連結（repository、npm 或 docs.rs 上這一版、預先編譯元件的上游版本）；沒有就不寫 */
  source?: string[];
}

/** 相同的授權全文（例如 Apache-2.0）只存一份 */
export interface LicenseList {
  texts: string[];
  /** 網頁介面（JavaScript）：實際打包進去的 npm 套件 */
  npm: LicensePkg[];
  /** 桌面程式（Rust）：主程式連結的 crate */
  cargo: LicensePkg[];
}

export function licenseTexts(list: LicenseList, p: LicensePkg): { name: string; text: string }[] {
  return p.files.map((f) => ({ name: f.name, text: list.texts[f.text] ?? "" }));
}

/** 搜尋名稱或授權，不分大小寫 */
export function filterPackages(pkgs: LicensePkg[], query: string): LicensePkg[] {
  const q = query.trim().toLowerCase();
  if (!q) return pkgs;
  return pkgs.filter((p) => p.name.toLowerCase().includes(q) || p.license.toLowerCase().includes(q));
}

export function isLicenseList(v: unknown): v is LicenseList {
  const x = v as LicenseList | null;
  return !!x && Array.isArray(x.texts) && Array.isArray(x.npm) && Array.isArray(x.cargo);
}
