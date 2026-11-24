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

  async list(args: Record<string, unknown>): Promise<VfsOutcome> {
    const path = normalizeVPath(String(args.path ?? "/"));
    const pattern = typeof args.pattern === "string" && args.pattern.trim() ? args.pattern.trim() : "";
    const recursive = args.recursive === true || !!pattern;
    const { files, dirs } = await this.load();
    if (files.has(path)) {
      const f = files.get(path)!;
      return { ok: true, content: await this.describe(f, true), summary: `列出 ${path}` };
    }
    if (path !== "/" && !dirs.has(path)) return { ok: false, content: await this.notFound(path), summary: "列目錄失敗" };
    const match = pattern ? globMatcher(pattern, path) : () => true;
    const childDirs = [...dirs.keys()].filter((d) => d !== path && under(d, path) && (recursive ? !pattern : parentOf(d) === path)).sort();
    const childFiles = [...files.values()].filter((f) => under(f.path, path) && (recursive || parentOf(f.path) === path) && match(f.path)).sort((a, b) => a.path.localeCompare(b.path));
    const total = childDirs.length + childFiles.length;
    if (!total) return { ok: true, content: pattern ? `${path} 底下沒有符合「${pattern}」的檔案。` : `${path} 是空的。`, summary: `列出 ${path}` };
    const count = childFiles.length <= COUNT_LINES_UP_TO;
    const rows: string[] = [];
    const head = dirs.get(path)?.title;
    rows.push(`${path === "/" ? "/" : `${path}/`}${head ? `（${head}）` : ""}${recursive ? `　共 ${childFiles.length} 個檔案` : ""}`);
    for (const d of childDirs.slice(0, MAX_LIST)) {
      const n = [...files.keys()].filter((p) => under(p, d)).length;
      const title = dirs.get(d)?.title;
      rows.push(`${recursive ? d : `  ${baseOf(d)}`}/${title ? `　${title}` : ""}（${n} 個檔案）`);
    }
    for (const f of childFiles.slice(0, Math.max(0, MAX_LIST - childDirs.length))) rows.push(`${recursive ? "" : "  "}${await this.describe(f, count, recursive)}`);
    if (total > MAX_LIST) rows.push(`…還有 ${total - MAX_LIST} 筆；用更深的 path 或 pattern 縮小範圍`);
    return { ok: true, content: rows.join("\n"), summary: `列出 ${path}${pattern ? `（${pattern}）` : recursive ? "（整棵）" : ""}` };
  }

  private async describe(f: VFile, withLines: boolean, full = true): Promise<string> {
    const name = full ? f.path : baseOf(f.path);
    const kind = f.text ? (withLines ? `${textLines(await this.text(f)).length} 行` : "") : f.video ? "" : "用 view 看";
    const video = !f.video ? "" : f.video.kind === "slides" ? "旁白投影片" : f.video.kind === "online" ? "線上影片，可以用 insert_video 插入白板" : "影片，可以用 view_video 看、insert_video 插入白板";
    const bits = [kind, f.text && f.view ? "也可以用 view 看" : "", video].filter(Boolean).join("，");
    return `${name}${f.title ? `　${f.title}` : ""}${bits ? `（${bits}）` : ""}`;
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
