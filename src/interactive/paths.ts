// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板裡的互動網頁的路徑與寫法（SPEC §9.3）：
 * - 存在這一刷資料夾的 interactive/：<標題>-<4 碼>.html；預覽圖 .preview.svg、存的進度 .state.json。
 * - 嵌入：自成一行的 `![說明](interactive/x.html#m=2&k=8)`（# 後面是起始值）。
 */
import { FIGURE_LINE_RE } from "../figure/svgFile";

export const INTERACTIVE_DIR = "interactive";

export interface InteractiveRef {
  /** 相對於這一刷資料夾的路徑（interactive/<檔名>.html，不含 #） */
  path: string;
  /** 起始值（# 後面） */
  params: Record<string, string>;
  /** 起始值整理成固定的順序（存進度時分開記的鍵；沒有起始值是空字串） */
  paramsKey: string;
}

/** interactive/ 底下的一個 .html（只有一層、沒有 ..、不是網址） */
export function safeInteractivePath(path: string): string | null {
  let p = path.trim().replace(/^\.\//, "");
  try {
    p = decodeURI(p);
  } catch {
    /* 不是合法的編碼：照原樣檢查 */
  }
  const m = /^interactive\/([^/\\]+)$/.exec(p);
  if (!m || m[1] === "." || m[1] === ".." || /[\u0000-\u001f]/.test(m[1])) return null;
  return /\.html?$/i.test(m[1]) && !/\.preview\.svg$|\.state\.json$/i.test(m[1]) ? p : null;
}

/** 起始值 → 固定順序的字串（同樣的起始值換個順序寫也是同一份進度） */
export function paramsKeyOf(params: Record<string, string>): string {
  const sp = new URLSearchParams();
  for (const k of Object.keys(params).sort()) sp.append(k, params[k]);
  return sp.toString();
}

/** 白板上的路徑（可以帶 #起始值）→ 互動網頁；不是 interactive/ 的 .html 時 null */
export function parseInteractiveRef(target: string): InteractiveRef | null {
  const hash = target.indexOf("#");
  const path = safeInteractivePath(hash >= 0 ? target.slice(0, hash) : target);
  if (!path) return null;
  const params: Record<string, string> = {};
  if (hash >= 0) {
    try {
      new URLSearchParams(target.slice(hash + 1)).forEach((v, k) => {
        if (k) params[k] = v;
      });
    } catch {
      /* 寫錯的起始值不用 */
    }
  }
  return { path, params, paramsKey: paramsKeyOf(params) };
}

/** 自成一行的嵌入；不是時 null（target：括號裡原本的寫法，含 #起始值） */
export function parseInteractiveLine(line: string): { caption: string; target: string; ref: InteractiveRef } | null {
  const m = FIGURE_LINE_RE.exec(line);
  if (!m) return null;
  const ref = parseInteractiveRef(m[2]);
  return ref ? { caption: m[1], target: m[2], ref } : null;
}

/** 預覽圖、存的進度的路徑 */
export const previewPathOf = (path: string) => path.replace(/\.html?$/i, ".preview.svg");
export const statePathOf = (path: string) => path.replace(/\.html?$/i, ".state.json");

/** 圖說：方括號、換行換成空格（不會變成連結、也不會切開這一行） */
export function cleanCaption(caption: string): string {
  return caption.replace(/[\[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

/** 嵌入的那一行 */
export function interactiveMarkdown(path: string, caption: string, params?: Record<string, string>): string {
  const key = params ? paramsKeyOf(params) : "";
  return `![${cleanCaption(caption) || "互動模擬"}](${path}${key ? `#${key}` : ""})`;
}

/** 檔名的標題部分：去掉不能用的字元（空白、括號、#、?、% 等換成 -），最多 40 字 */
export function titleSlug(title: string): string {
  const base = title
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
  return [...base].slice(0, 40).join("") || "interactive";
}

const CODE_CHARS = "abcdefghijkmnpqrstuvwxyz23456789";

/** 新的檔名：<標題>-<4 碼>.html；碰到已經有的再換（exists 檢查這一刷的 interactive/） */
export async function newInteractivePath(title: string, exists: (path: string) => Promise<boolean>, random: () => number = Math.random): Promise<string> {
  const slug = titleSlug(title);
  for (let i = 0; i < 50; i++) {
    let code = "";
    for (let j = 0; j < 4; j++) code += CODE_CHARS[Math.floor(random() * CODE_CHARS.length) % CODE_CHARS.length];
    const path = `${INTERACTIVE_DIR}/${slug}-${code}.html`;
    if (!(await exists(path))) return path;
  }
  throw new Error("找不到沒用過的檔名");
}
