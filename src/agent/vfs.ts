// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 唯讀的虛擬檔案系統（SPEC §12.8）：App 為每個 AI 組一棵整理過的檔案樹，AI 用 list、read、search、view 取得資料。
 *
 * - 權限就是掛了哪些資料夾：參考答案、別刷的塗鴉牆、學習者畫像沒有掛上去，AI 就看不到。
 * - 檔案的內容是整理過的文字（講義、題目、字幕、對話紀錄、各刷內容）；read、search、語意搜尋用同一份，行號一致。
 * - 所有平台都一樣：檔案一律由 App 的檔案層讀出（不接真的終端機）。
 */
import { pageLines, textLines } from "./paging";
import { formatResults, parseSearchArgs, runSearch, type SearchDoc } from "./search";

export interface VImage {
  label: string;
  dataUrl: string;
}

/**
 * 影片（SPEC §9.2）：insert_video 插入白板、view_video 看某一段。
 * file：本機影片檔（store 是 App 的檔案路徑）；online：線上影片；slides：旁白投影片（不是影片檔，不能插入）。
 */
export type VFileVideo =
  | { kind: "file"; store: string; duration?: number }
  | { kind: "online"; url: string; start?: number; end?: number }
  | { kind: "slides" };

export interface VFile {
  /** 絕對路徑，例如 /course/ch01/s01/lecture.md */
  path: string;
  title?: string;
  /** 文字檔的內容（read、search、語意搜尋都用這一份） */
  text?: () => Promise<string>;
  /** 可以用 view 看的：圖片、PDF 附件的頁（page）、Word 附件的內嵌圖片（image）；回傳字串表示錯誤 */
  view?: (opts: { page?: number; image?: number }) => Promise<VImage | string>;
  /** 搜不到的部分（例如 PDF 沒有文字的頁），搜尋結果最後註明 */
  unsearchable?: string;
  /** 語意搜尋的向量快取放在哪個資料夾（App 的檔案路徑）；pack：學習包的內容（由「重建索引」建立） */
  index?: { dir: string; pack?: boolean };
  /**
   * 沒有內容時 text() 回的那一行說明（例如「（這個對話還沒有訊息）」）：讀到的正好是它時不進語意搜尋
   * （LLM Rerank 第一輪複查：原本用「一行全形括號」判斷，使用者寫的「（繳交期限是 9 月 12 日）」也被擋掉）
   */
  emptyNote?: string;
  /** 這個檔案代表一支影片（影片附件；學習包影片的字幕檔） */
  video?: VFileVideo;
  /**
   * 原檔的內容（Python 資料分析用，SPEC §12.9）：附件是附上的原檔（例如 Excel 的 .xlsx），Python 產生的檔案是那個檔案本身。
   * 沒有時 Python 拿到的是 text（整理過的文字）
   */
  bytes?: () => Promise<Uint8Array>;
  /**
   * 這一刷（或總導師對話）資料夾裡的路徑（attachments/x.pdf、documents/x.pdf）：AI 裁切放上白板的圖記下這個來源，
   * 使用者之後 ✂ 裁切時才讀得回整張（SPEC §11.5）。別處的檔案（學習包、別刷的附件）沒有
   */
  local?: string;
}

export interface VDir {
  path: string;
  title?: string;
}

export interface Mount {
  files: VFile[];
  dirs: VDir[];
}

export type MountLoader = () => Promise<Mount>;

export interface VfsOutcome {
  ok: boolean;
  content: string;
  summary: string;
  images?: VImage[];
}

/** 最多列幾筆 */
export const MAX_LIST = 300;
/** list 預設列幾層、最多幾層（SPEC §12.8） */
export const LIST_DEPTH = { default: 2, max: 3 } as const;
/** list 顯示的標題最多幾個字：路徑、檔名優先保住（2026-11-25 複查 P3：很長的標題讓整份列表只剩省略的說明） */
export const LIST_TITLE_CHARS = 60;
const shownTitle = (t: string | undefined) => (t && t.length > LIST_TITLE_CHARS ? `${t.slice(0, LIST_TITLE_CHARS)}…` : t);
/** 列出的檔案不超過這個數目時，附上行數（要讀內容） */
const COUNT_LINES_UP_TO = 80;

/** 路徑正規化：一律以 / 開頭、不以 / 結尾；反斜線、./、../ 都處理 */
export function normalizeVPath(raw: string): string {
  const parts: string[] = [];
  for (const p of String(raw ?? "").replace(/\\/g, "/").split("/")) {
    if (!p || p === ".") continue;
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  return `/${parts.join("/")}`;
}

const parentOf = (p: string) => (p === "/" ? "/" : normalizeVPath(p.slice(0, p.lastIndexOf("/")) || "/"));
const baseOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const under = (path: string, dir: string) => dir === "/" || path === dir || path.startsWith(`${dir}/`);

/** 檔名篩選：沒有 / 時比對檔名；有 / 時比對相對於 base 的路徑（** 跨資料夾、* 不跨、? 一個字） */
export function globMatcher(pattern: string, base: string): (path: string) => boolean {
  const pat = pattern.trim().replace(/\\/g, "/");
  const re = new RegExp(
    `^${pat
      .replace(/^\.\//, "")
      .split(/(\*\*\/?|\*|\?)/)
      .map((t) => (t === "**/" ? "(?:.*/)?" : t === "**" ? ".*" : t === "*" ? "[^/]*" : t === "?" ? "[^/]" : t.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
      .join("")}$`,
    "i",
  );
  if (!pat.includes("/")) return (path) => re.test(baseOf(path));
  if (pat.startsWith("/")) return (path) => re.test(path);
  const prefix = base === "/" ? "/" : `${base}/`;
  return (path) => path.startsWith(prefix) && re.test(path.slice(prefix.length));
}

export class Vfs {
  private mount: Promise<{ files: Map<string, VFile>; dirs: Map<string, VDir> }> | null = null;
  private texts = new Map<string, Promise<string>>();

  constructor(
    private loaders: MountLoader[],
    private limit: number,
  ) {}

  private load() {
    return (this.mount ??= (async () => {
      const files = new Map<string, VFile>();
      const dirs = new Map<string, VDir>();
      for (const m of await Promise.all(this.loaders.map((l) => l()))) {
        for (const d of m.dirs) dirs.set(normalizeVPath(d.path), { ...d, path: normalizeVPath(d.path) });
        for (const f of m.files) {
          const path = normalizeVPath(f.path);
          if (!files.has(path)) files.set(path, { ...f, path });
        }
      }
      // 每個檔案的上層資料夾都算存在
      for (const path of files.keys()) for (let d = parentOf(path); d !== "/"; d = parentOf(d)) if (!dirs.has(d)) dirs.set(d, { path: d });
      return { files, dirs };
    })());
  }

  /** 所有檔案（語意搜尋用） */
  async files(prefix = "/"): Promise<VFile[]> {
    const dir = normalizeVPath(prefix);
    return [...(await this.load()).files.values()].filter((f) => under(f.path, dir));
  }

  async file(path: string): Promise<VFile | undefined> {
    return (await this.load()).files.get(normalizeVPath(path));
  }

  /** 文字檔的內容（同一輪只讀一次） */
  text(f: VFile): Promise<string> {
    if (!f.text) return Promise.resolve("");
    let t = this.texts.get(f.path);
    if (!t) {
      t = f.text().then((s) => textLines(s).join("\n"));
      this.texts.set(f.path, t);
    }
    return t;
  }

  private async notFound(path: string): Promise<string> {
    const { files, dirs } = await this.load();
    let dir = parentOf(path);
    while (dir !== "/" && !dirs.has(dir)) dir = parentOf(dir);
    const near = [...dirs.keys(), ...files.keys()].filter((p) => p !== dir && parentOf(p) === dir).slice(0, 20);
    return `錯誤：找不到「${path}」。${dir} 底下有：${near.length ? near.map((p) => baseOf(p) + (dirs.has(p) ? "/" : "")).join("、") : "（空的）"}。用 list 看完整的目錄。`;
  }

  /**
   * 列目錄（SPEC §12.8，2026-11-25 改）：縮排的樹，預設列 path 底下 2 層（depth 1～3）；更深的資料夾只寫有幾個檔案、幾個子資料夾，
   * 要看就對它再 list。照要求的層數超過 300 筆時自動少展開一層。給了 pattern 就搜整棵、只列符合的檔案（完整路徑）。
   * 結果受讀取字數上限管。原本 recursive 列整棵：300 筆完整路徑約 1～2 萬字，樹深時只看到照字母排前面的一部分
   */
  async list(args: Record<string, unknown>): Promise<VfsOutcome> {
    const path = normalizeVPath(String(args.path ?? "/"));
    const pattern = typeof args.pattern === "string" && args.pattern.trim() ? args.pattern.trim() : "";
    const { files, dirs } = await this.load();
    const clip = (text: string) => {
      if (text.length <= this.limit) return text;
      const cut = text.slice(0, this.limit);
      return `${cut.slice(0, Math.max(0, cut.lastIndexOf("\n")))}\n…（結果超過 ${this.limit} 字，後面省略了。請用更深的 path、較小的 depth 或 pattern 縮小範圍。）`;
    };
    if (files.has(path)) {
      const f = files.get(path)!;
      return { ok: true, content: clip(await this.describe(f, true)), summary: `列出 ${path}` };
    }
    if (path !== "/" && !dirs.has(path)) return { ok: false, content: await this.notFound(path), summary: "列目錄失敗" };
    const head = shownTitle(dirs.get(path)?.title);
    const top = `${path === "/" ? "/" : `${path}/`}${head ? `（${head}）` : ""}`;

    // 檔名篩選：搜整棵子樹，只列符合的檔案（完整路徑）
    if (pattern) {
      const match = globMatcher(pattern, path);
      const hits = [...files.values()].filter((f) => under(f.path, path) && match(f.path)).sort((a, b) => a.path.localeCompare(b.path));
      if (!hits.length) return { ok: true, content: `${path} 底下沒有符合「${pattern}」的檔案。`, summary: `列出 ${path}（${pattern}）` };
      const count = hits.length <= COUNT_LINES_UP_TO;
      const rows = [`${top}　共 ${hits.length} 個檔案`];
      for (const f of hits.slice(0, MAX_LIST)) rows.push(await this.describe(f, count, true));
      if (hits.length > MAX_LIST) rows.push(`…還有 ${hits.length - MAX_LIST} 筆；用更深的 path 或更精確的 pattern 縮小範圍`);
      return { ok: true, content: clip(rows.join("\n")), summary: `列出 ${path}（${pattern}）` };
    }

    // 樹：每個資料夾直接底下的資料夾與檔案、整個子樹的檔案數
    const levelOf = (p: string) => (path === "/" ? p : p.slice(path.length)).split("/").length - 1;
    const subdirs = new Map<string, string[]>();
    const direct = new Map<string, VFile[]>();
    const fileCount = new Map<string, number>();
    for (const d of dirs.keys()) {
      if (d === path || !under(d, path)) continue;
      const p = parentOf(d);
      subdirs.set(p, [...(subdirs.get(p) ?? []), d]);
    }
    let totalFiles = 0;
    for (const f of files.values()) {
      if (!under(f.path, path)) continue;
      totalFiles++;
      const p = parentOf(f.path);
      direct.set(p, [...(direct.get(p) ?? []), f]);
      for (let d = p; d !== path && d !== "/"; d = parentOf(d)) fileCount.set(d, (fileCount.get(d) ?? 0) + 1);
    }
    const within = (depth: number) => [...dirs.keys()].filter((d) => d !== path && under(d, path) && levelOf(d) <= depth).length + [...files.values()].filter((f) => under(f.path, path) && levelOf(f.path) <= depth).length;
    if (!within(1)) return { ok: true, content: `${path} 是空的。`, summary: `列出 ${path}` };
    const n = Number(args.depth);
    // 舊的 recursive: true 照最多的層數
    const want = Number.isFinite(n) && n >= 1 ? Math.min(LIST_DEPTH.max, Math.floor(n)) : args.recursive === true ? LIST_DEPTH.max : LIST_DEPTH.default;
    let depth = want;
    while (depth > 1 && within(depth) > MAX_LIST) depth--;
    const count = [...files.values()].filter((f) => under(f.path, path) && levelOf(f.path) <= depth).length <= COUNT_LINES_UP_TO;

    const entries: string[] = [];
    let folded = false;
    const walk = async (dir: string, level: number): Promise<void> => {
      const indent = "  ".repeat(level);
      for (const d of (subdirs.get(dir) ?? []).sort()) {
        const title = shownTitle(dirs.get(d)?.title);
        const subs = subdirs.get(d)?.length ?? 0;
        const open = level < depth;
        if (!open && (subs || direct.get(d)?.length)) folded = true;
        entries.push(`${indent}${baseOf(d)}/${title ? `　${title}` : ""}（${fileCount.get(d) ?? 0} 個檔案${!open && subs ? `、${subs} 個子資料夾` : ""}）`);
        if (open) await walk(d, level + 1);
      }
      for (const f of (direct.get(dir) ?? []).sort((a, b) => a.path.localeCompare(b.path))) entries.push(`${indent}${await this.describe(f, count, false)}`);
    };
    await walk(path, 1);
    const rows = [`${top}　共 ${totalFiles} 個檔案${depth > 1 ? `（列出 ${depth} 層）` : ""}`];
    if (depth < want) rows.push(`（第 ${want} 層以內共 ${within(want)} 筆，超過 ${MAX_LIST} 筆，只展開到第 ${depth} 層；要看更深的，對個別資料夾再 list）`);
    rows.push(...entries.slice(0, MAX_LIST));
    if (entries.length > MAX_LIST) rows.push(`…還有 ${entries.length - MAX_LIST} 筆；用更深的 path 或 pattern 縮小範圍`);
    else if (folded) rows.push("（最深一層的資料夾只寫有幾個檔案；要看裡面，對那個資料夾再 list）");
    return { ok: true, content: clip(rows.join("\n")), summary: `列出 ${path}${depth > 1 ? `（${depth} 層）` : ""}` };
  }

  private async describe(f: VFile, withLines: boolean, full = true): Promise<string> {
    const name = full ? f.path : baseOf(f.path);
    const kind = f.text ? (withLines ? `${textLines(await this.text(f)).length} 行` : "") : f.video ? "" : "用 view 看";
    const video = !f.video ? "" : f.video.kind === "slides" ? "旁白投影片" : f.video.kind === "online" ? "線上影片，可以用 insert_video 插入白板" : "影片，可以用 view_video 看、insert_video 插入白板";
    const bits = [kind, f.text && f.view ? "也可以用 view 看" : "", video].filter(Boolean).join("，");
    const title = shownTitle(f.title);
    return `${name}${title ? `　${title}` : ""}${bits ? `（${bits}）` : ""}`;
  }

  async read(args: Record<string, unknown>, startLine?: number): Promise<VfsOutcome> {
    const path = normalizeVPath(String(args.path ?? ""));
    const f = await this.file(path);
    if (!f) {
      const { dirs } = await this.load();
      if (dirs.has(path) || path === "/") return { ok: false, content: `錯誤：${path} 是資料夾，請用 list 看裡面有什麼。`, summary: "讀檔失敗" };
      return { ok: false, content: await this.notFound(path), summary: "讀檔失敗" };
    }
    if (!f.text) return { ok: false, content: f.video ? `錯誤：${path} 是影片，不是文字檔；用 view_video 看某一段的畫面與聲音，或用 insert_video 插入白板。` : `錯誤：${path} 不是文字檔，請用 view 看。`, summary: "讀檔失敗" };
    const page = pageLines(await this.text(f), startLine, this.limit);
    const lines = /^（第 (\d+)–(\d+) 行/.exec(page.text);
    return {
      ok: page.ok,
      content: page.text,
      // 動作摘要寫出讀了哪幾行，下一輪需要時直接再讀（SPEC §12.8）
      summary: page.ok ? `讀 ${path}${lines ? ` 第 ${lines[1]}–${lines[2]} 行` : `（全文 ${textLines(page.text).length} 行）`}` : "讀檔失敗",
    };
  }

  /** 搜尋用的資料：path 底下的文字檔 */
  async searchDocs(prefix: string): Promise<SearchDoc[]> {
    const out: SearchDoc[] = [];
    for (const f of await this.files(prefix)) {
      const label = `${f.path}${f.title ? `（${f.title}）` : ""}`;
      if (f.text) out.push({ label, read: `read path="${f.path}"`, lines: textLines(await this.text(f)) });
      if (f.unsearchable) out.push({ label, lines: [], unsearchable: f.unsearchable });
    }
    return out;
  }

  async search(args: Record<string, unknown>): Promise<VfsOutcome> {
    const q = parseSearchArgs(args);
    if (typeof q === "string") return { ok: false, content: q, summary: "搜尋參數錯誤" };
    const path = normalizeVPath(String(args.path ?? "/"));
    const { files, dirs } = await this.load();
    if (path !== "/" && !files.has(path) && !dirs.has(path)) return { ok: false, content: await this.notFound(path), summary: "搜尋失敗" };
    const docs = await this.searchDocs(path);
    if (!docs.length) return { ok: true, content: `${path} 底下沒有可以搜尋的文字。`, summary: "搜尋：沒有資料" };
    let found;
    try {
      found = await runSearch(docs, q);
    } catch (e) {
      return { ok: false, content: `錯誤：${(e as Error).message}`, summary: "搜尋失敗" };
    }
    const page = Math.max(1, Math.floor(Number(args.page) || 1));
    const text = formatResults(docs, found, q, page);
    const content = text.length <= this.limit ? text : `${text.slice(0, this.limit)}\n…（結果超過 ${this.limit} 字，後面省略了。請加關鍵字或用 path 縮小範圍。）`;
    const what = q.regex ? `/${q.regex}/` : q.keywords.join("、");
    return { ok: true, content, summary: `搜尋「${what}」${path === "/" ? "" : `（${path}）`}（${found.total} 處${page > 1 ? `，第 ${page} 批` : ""}）` };
  }

  async view(args: Record<string, unknown>): Promise<VfsOutcome> {
    const path = normalizeVPath(String(args.path ?? ""));
    const f = await this.file(path);
    if (!f) return { ok: false, content: await this.notFound(path), summary: "看圖失敗" };
    if (!f.view) return { ok: false, content: `錯誤：${path} 沒有圖可以看，請用 read 讀。`, summary: "看圖失敗" };
    const num = (v: unknown) => (v == null || v === "" ? undefined : Number.isFinite(Number(v)) ? Math.round(Number(v)) : undefined);
    const r = await f.view({ page: num(args.page), image: num(args.image) });
    if (typeof r === "string") return { ok: false, content: r, summary: "看圖失敗" };
    return { ok: true, content: `${r.label}`, images: [r], summary: `看 ${path}${args.page ? ` 第 ${String(args.page)} 頁` : args.image ? ` 圖 ${String(args.image)}` : ""}` };
  }
}
