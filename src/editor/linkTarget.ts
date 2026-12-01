// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板的連結開到哪裡（SPEC §9.4）：
 * - 這個對話裡的檔案（相對路徑、在這一刷資料夾裡）：.html 用 App 內的大視窗（隔離）、PDF 用 PDF 檢視、圖與影片在 App 內看、
 *   其他檔案複製一份暫存的用系統預設的軟體開；執行檔類一律不開。
 * - 網址（http、https）：系統瀏覽器。
 * - 其他資料夾的本機檔案（file:///D:/…、D:\…、D:/…、\\伺服器\…）：先確認；執行檔類只能「在檔案總管顯示」。
 * - 其他寫法（javascript:、data:、mailto:、App 不認得的、這一刷以外的相對路徑）：不動作。
 */
import { parsePdfHref } from "../pdf/documents";
import { parseInteractiveRef, paramsKeyOf } from "../interactive/paths";
import { LOCAL_VIDEO_EXTS } from "../figure/video";

/**
 * 可以用預設的軟體開的檔案（白名單，和 src-tauri/src/localfiles.rs 的 OPENABLE_EXTS 一樣）：文件、圖、聲音、影片、網頁。
 * 不在裡面的一律不開（.py、.chm 這類的預設動作就是執行，黑名單列不完；子 agent 複查 P1）；巨集文件（.docm、.xlsm…）也不開
 */
export const OPENABLE_EXTS = [
  "pdf", "txt", "md", "csv", "tsv", "json", "log", "xml", "yaml", "yml", "rtf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods",
  "odp", "epub", "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "tif", "tiff", "heic", "avif", "ico", "mp3", "wav", "m4a", "aac", "ogg",
  "flac", "mp4", "webm", "m4v", "mov", "mkv", "avi", "wmv", "html", "htm",
];

const IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];

export type LinkTarget =
  | { kind: "html"; path: string; params: Record<string, string>; paramsKey: string; interactive: boolean }
  | { kind: "pdf"; path: string; page?: number }
  | { kind: "image" | "video"; path: string }
  | { kind: "file"; path: string }
  | { kind: "web"; url: string }
  | { kind: "local"; path: string; blocked: boolean; isDir: boolean }
  | { kind: "blocked"; path: string }
  | { kind: "none"; reason: string };

/** 檔名的副檔名（小寫；沒有時空字串） */
export function extOf(name: string): string {
  const base = name.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i + 1).toLowerCase() : "";
}

/**
 * 不開的檔案：不在白名單上（含沒有副檔名的）、檔名結尾是點或空白（Windows 會去掉，副檔名就變了）、
 * 磁碟代號以外有 :（替代資料流）
 */
export function isBlockedFile(path: string): boolean {
  if ([...path].some((c, i) => c === ":" && i !== 1)) return true;
  const name = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  if (!name || /[. ]$/.test(name)) return true;
  return !OPENABLE_EXTS.includes(extOf(name));
}

/** file:// 網址 → 本機路徑（Windows：file:///D:/a/b → D:/a/b；file://伺服器/分享/x → \\伺服器\分享\x） */
function fileUrlPath(href: string): string | null {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  let p: string;
  try {
    p = decodeURIComponent(u.pathname);
  } catch {
    p = u.pathname;
  }
  if (u.host) return `\\\\${u.host}${p.replace(/\//g, "\\")}`;
  return p.replace(/^\/([a-zA-Z]:)/, "$1");
}

/** 連結的目的地 → 開到哪裡 */
export function classifyLink(href: string): LinkTarget {
  const raw = href.trim();
  if (!raw) return { kind: "none", reason: "空的連結" };
  if (raw.startsWith("#")) return { kind: "none", reason: "頁內的連結" };
  if (/^https?:\/\//i.test(raw)) return { kind: "web", url: raw };
  if (/^file:/i.test(raw)) {
    const p = fileUrlPath(raw);
    if (!p) return { kind: "none", reason: "這個連結不能開" };
    return localTarget(p);
  }
  // Windows 的完整路徑、網路上的分享資料夾
  if (/^[a-zA-Z]:[\\/]/.test(raw) || /^\\\\[^\\]/.test(raw)) {
    let p = raw;
    try {
      p = decodeURI(raw);
    } catch {
      /* 照原樣 */
    }
    return localTarget(p);
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return { kind: "none", reason: "這個連結不能開" };
  // 這個對話裡的檔案（相對路徑）
  const hash = raw.indexOf("#");
  let path = hash >= 0 ? raw.slice(0, hash) : raw;
  try {
    path = decodeURI(path);
  } catch {
    /* 照原樣 */
  }
  path = path.replace(/^\.\//, "");
  if (!path || path.startsWith("/") || path.includes("\\") || path.split("/").some((s) => s === ".." || s === "." || s === "")) {
    return { kind: "none", reason: "只能開這個對話裡的檔案（不能用 .. 跑到別的資料夾）" };
  }
  const ext = extOf(path);
  if (ext === "pdf") {
    const pdf = parsePdfHref(raw);
    return pdf ? { kind: "pdf", path: pdf.path, ...(pdf.page ? { page: pdf.page } : {}) } : { kind: "file", path };
  }
  if (ext === "html" || ext === "htm") {
    const ref = parseInteractiveRef(raw);
    if (ref) return { kind: "html", path: ref.path, params: ref.params, paramsKey: ref.paramsKey, interactive: true };
    const params: Record<string, string> = {};
    if (hash >= 0) {
      try {
        new URLSearchParams(raw.slice(hash + 1)).forEach((v, k) => {
          if (k) params[k] = v;
        });
      } catch {
        /* 寫錯的起始值不用 */
      }
    }
    return { kind: "html", path, params, paramsKey: paramsKeyOf(params), interactive: false };
  }
  if (IMAGE_EXTS.includes(ext)) return { kind: "image", path };
  if (LOCAL_VIDEO_EXTS.includes(`.${ext}`)) return { kind: "video", path };
  if (isBlockedFile(path)) return { kind: "blocked", path };
  return { kind: "file", path };
}

function localTarget(p: string): LinkTarget {
  // 結尾是斜線、或沒有副檔名的當成資料夾（真的是不是資料夾、不是的話能不能開，由 Rust 的 open_local_file 決定；
  // 子 agent 第 2 次複查 P3：原本沒有結尾斜線的資料夾判斷成「沒有副檔名、不開」）
  const isDir = /[\\/]$/.test(p) || !extOf(p);
  return { kind: "local", path: p, isDir, blocked: !isDir && isBlockedFile(p) };
}

/**
 * 編輯時 Ctrl＋點：這一行裡、col（行內第幾個字）落在哪一個連結上（Markdown 連結、<自動連結>、直接寫的網址）
 */
export function linkAtCol(lineText: string, col: number): string | null {
  const md = /\[(?:[^\]\\]|\\.)*\]\(<([^>]+)>(?:\s+"[^"]*")?\)|\[(?:[^\]\\]|\\.)*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  for (let m = md.exec(lineText); m; m = md.exec(lineText)) if (col >= m.index && col <= m.index + m[0].length) return m[1] ?? m[2];
  const auto = /<((?:https?|file):[^>\s]+)>/gi;
  for (let m = auto.exec(lineText); m; m = auto.exec(lineText)) if (col >= m.index && col <= m.index + m[0].length) return m[1];
  const bare = /https?:\/\/[^\s<>()[\]]+[^\s<>()[\].,;:!?，。；：！？、）」』]/gi;
  for (let m = bare.exec(lineText); m; m = bare.exec(lineText)) if (col >= m.index && col <= m.index + m[0].length) return m[0];
  return null;
}
