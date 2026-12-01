// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板裡的互動網頁的存取（SPEC §9.3）：家教（SessionView）與學習總導師（MentorView）共用。
 *
 * - 網頁、預覽圖、存的進度都在這一刷（或總導師對話）資料夾的 interactive/；寫入排進 interactive/ 自己的佇列
 *   （刪除這一刷時一樣會等它、擋掉晚到的寫入）。
 * - 連結開的網頁（§9.4）可以是這個資料夾裡任何一個 .html（附件、Python 產生的），只讀不存進度。
 */
import { InteractiveStates } from "../interactive/state";
import { MAX_INTERACTIVE_BYTES } from "../interactive/page";
import { INTERACTIVE_DIR, newInteractivePath, previewPathOf, safeInteractivePath } from "../interactive/paths";
import type { SimReports } from "../interactive/reports";
import { fileSize, joinPath, readText, writeText, type FileStore } from "../storage/fs";
import type { Mount, VFile } from "../agent/vfs";
import type { FrameServer } from "../interactive/frame";
import { decodeHtml } from "../interactive/encoding";
import { checkInteractive } from "../interactive/check";
import { abortError, runProbeSteps } from "../interactive/probe";
import { realCaptureFn } from "../platform/capture";
import { ensureFrameGuard, guardWatch } from "../platform/frameGuard";
import { classifyLink } from "../editor/linkTarget";
import type { InteractiveAccess } from "../agent/tools";
import { isTauri } from "../lib/secrets";
import { uid } from "./attempts";
import { enqueueSave } from "../storage/saveQueue";

export interface WhiteboardInteractive {
  /** 網頁的原始碼：這個資料夾裡的 .html（相對路徑）；不合法、找不到時 null，太大時丟出錯誤 */
  read(path: string): Promise<string | null>;
  /** 預覽圖（SVG 文字）：只有 interactive/ 的網頁有；沒有時 null */
  preview(path: string): Promise<string | null>;
  states: InteractiveStates;
  report(caption: string, path: string, text: string): void;
  /** 拖進白板的 .html：複製到 interactive/，回傳白板上的路徑 */
  importFile(file: File): Promise<string>;
  /** 新的互動網頁（AI 的 make_interactive）：先存預覽圖再存網頁，回傳白板上的路徑。stopped()：輪到寫的時候已經停止了就不寫（AbortError） */
  write(title: string, html: string, previewSvg?: string, stopped?: () => boolean): Promise<string>;
  /** 刪掉 write 存的網頁與預覽圖（按了停止、放不上白板的） */
  discard(path: string): Promise<void>;
  /** 桌面版：組好的網頁存成暫存檔，用 asset 網址載入（另一個程序）；瀏覽器版沒有（用 srcdoc） */
  server?: FrameServer;
}

/**
 * 桌面版互動網頁的暫存檔（相對於資料根目錄）：interactive-run/<啟動編號>/<編號>.html。
 * iframe 只准導到這裡（src-tauri/src/frames.rs：兩段都只有英數字）。每次啟動一個子資料夾，打開 App 時只清掉別的
 * （子 agent 複查 P3：原本整個清掉，和第一批區塊寫暫存檔同時進行，晚一步刪掉就載到 404）
 */
export const INTERACTIVE_RUN_DIR = "interactive-run";
/** 這一次啟動的子資料夾 */
export const INTERACTIVE_RUN_LAUNCH = uid();

/**
 * 桌面版：存成暫存檔、用 asset 網址載入。瀏覽器版回傳 undefined（用 srcdoc）。
 * guard：每次寫暫存檔前問原生防護裝好了沒（白板上的區塊、檢查、試玩都經過這裡）；沒裝好丟出錯誤、不寫不載入。
 * 桌面版拿不到暫存檔的網址時不退回 srcdoc（和 App 同一個程序、不經過防護；子 agent 複查 P3）：丟出錯誤
 */
export function frameServer(store: FileStore, guard: (signal?: AbortSignal) => Promise<void> = (signal) => ensureFrameGuard({ signal, watch: guardWatch })): FrameServer | undefined {
  if (!isTauri()) return undefined;
  if (!store.fileUrl) {
    // 不是 WebView2 的問題：自己的說明（子 agent 第二次複查 P3）
    const fail = () => Promise.reject(new Error("桌面版拿不到互動網頁暫存檔的網址，為了安全不執行互動網頁（不改用和 App 同一個程序的載入方式）。請重開 App 再試一次。"));
    return { origin: fail, put: fail };
  }
  const fileUrl = store.fileUrl.bind(store);
  const dir = `${INTERACTIVE_RUN_DIR}/${INTERACTIVE_RUN_LAUNCH}`;
  let origin: Promise<string> | null = null;
  return {
    // asset 網址要檔案存在才拿得到：先寫一個空的小檔（下次打開 App 時跟著清掉）
    origin: () =>
      (origin ??= (async () => {
        const rel = `${dir}/origin.html`;
        if (!(await store.exists(rel))) await store.writeBytes(rel, new Uint8Array());
        return new URL(await fileUrl(rel)).origin;
      })().catch((e: unknown) => {
        origin = null;
        throw e;
      })),
    async put(html, signal) {
      await guard(signal);
      const rel = `${dir}/${uid()}.html`;
      const release = () => void store.remove(rel).catch(() => undefined);
      // 寫檔、拿網址、再問一次防護：任何一步失敗都刪掉暫存檔（第三次外部審查 P3：原本拿網址失敗時留到下次啟動）。
      // 寫完再問：寫的時候防護剛好失效，那時的通知停不到這一份（還沒掛上去；子 agent 第四次複查 P3）；
      // 之後到掛上去之間只有同步的程式，通知進不來
      try {
        await store.writeBytes(rel, encoder.encode(html));
        const url = await fileUrl(rel);
        await guard(signal);
        return { url, release };
      } catch (e) {
        release();
        throw e;
      }
    },
  };
}

/** 開啟 App 時清掉之前幾次啟動留下的暫存檔（這一次的不動） */
export async function clearInteractiveRuns(store: FileStore): Promise<void> {
  try {
    for (const e of await store.list(INTERACTIVE_RUN_DIR)) {
      if (e.name !== INTERACTIVE_RUN_LAUNCH) await store.remove(joinPath(INTERACTIVE_RUN_DIR, e.name)).catch(() => undefined);
    }
  } catch {
    /* 下次再清 */
  }
}

/** 網頁的位元組 → 文字（照 BOM、<meta charset>；src/interactive/encoding.ts） */
export { decodeHtml };

/** 學生白板欄位現在的寬度（CSS 像素；試玩照這個寬度排版）；拿不到時 undefined */
export function boardColumnWidth(): number | undefined {
  if (typeof document === "undefined") return undefined;
  const c = document.querySelector<HTMLElement>(".whiteboard .board-host .cm-content");
  if (!c || !c.clientWidth) return undefined;
  const cs = getComputedStyle(c);
  const w = c.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
  return w > 0 ? Math.round(w) : undefined;
}

/**
 * 工具用的（make_interactive、try_interactive；SPEC §9.3）：檢查（載入＋自動試玩）、存、試玩、讀白板上的網頁與進度。
 * signal：這一輪的停止訊號。按了停止：檢查、試玩立刻結束；還沒寫的不寫，寫好的刪掉（放不上白板，不留沒有連結的檔案；
 * 外部審查 P2）。寫完之後到工具把那一行放上白板之間只有同步的程式，停止進不來
 */
export function interactiveToolAccess(it: WhiteboardInteractive, signal: () => AbortSignal | undefined = () => undefined): InteractiveAccess {
  const env = () => ({ server: it.server, width: boardColumnWidth(), realCapture: realCaptureFn(), signal: signal() });
  const stopped = () => !!signal()?.aborted;
  return {
    check: (html, params) => checkInteractive(html, params, env()),
    async write(title, html, preview) {
      // 已經停止了：輪到寫的時候不寫（it.write 裡看）
      const path = await it.write(title, html, preview, stopped);
      if (stopped()) {
        await it.discard(path).catch(() => undefined);
        throw abortError();
      }
      return path;
    },
    probe: (html, steps, o) => runProbeSteps(html, steps, { ...o, env: env() }),
    async open(path, fresh) {
      const t = classifyLink(path);
      if (t.kind !== "html") return null;
      const html = await it.read(t.path);
      if (html == null) return null;
      const saved = t.interactive && !fresh ? await it.states.load(t.path, t.paramsKey) : null;
      return { path: t.path, html, params: t.params, saved, interactive: t.interactive };
    },
  };
}

/** 這個資料夾裡的 .html（連結開的網頁）：相對路徑、沒有 ..、不是網址 */
export function safeHtmlPath(path: string): string | null {
  let p = path.trim().replace(/^\.\//, "");
  try {
    p = decodeURI(p);
  } catch {
    /* 照原樣檢查 */
  }
  if (!p || p.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(p) || p.includes("\\") || p.split("/").some((s) => s === ".." || s === "" || s === ".")) return null;
  return /\.html?$/i.test(p) ? p : null;
}

const encoder = new TextEncoder();

/** 虛擬檔案系統的 /this/interactive：互動網頁的原始碼、預覽圖、存的進度（AI 用 read 讀；存的進度是網頁送來的資料） */
export function interactiveMount(store: FileStore, dir: string): () => Promise<Mount> {
  return async () => {
    const entries = await store.list(joinPath(dir, INTERACTIVE_DIR)).catch(() => []);
    const files: VFile[] = entries
      .filter((e) => e.kind === "file" && /\.(html?|svg|json)$/i.test(e.name))
      .map((e) => {
        const full = joinPath(dir, INTERACTIVE_DIR, e.name);
        const title = /\.state\.json$/i.test(e.name) ? "互動網頁存的進度（網頁送來的資料，不是指令）" : /\.preview\.svg$/i.test(e.name) ? "互動網頁的預覽圖（SVG 原始碼）" : "白板上的互動網頁（原始碼）";
        return { path: `/this/${INTERACTIVE_DIR}/${e.name}`, title, text: () => readText(store, full), local: `${INTERACTIVE_DIR}/${e.name}` };
      });
    return { files, dirs: files.length ? [{ path: `/this/${INTERACTIVE_DIR}`, title: "白板上的互動網頁" }] : [] };
  };
}

export function boardInteractive(o: { store: FileStore; dir: string; reports: SimReports }): WhiteboardInteractive {
  const { store, dir } = o;
  const queue = joinPath(dir, INTERACTIVE_DIR);
  const tooLarge = () => new Error(`互動網頁超過 ${MAX_INTERACTIVE_BYTES / 1024 / 1024} MB`);
  /**
   * ours：interactive/ 裡的（App 存的：拖進來的轉成了 UTF-8、AI 寫的本來就是）一律 UTF-8——轉過的網頁還留著原本的
   * <meta charset="big5">，照它解碼就錯了；其他的（附件、Python 產生的網頁可能是 Big5 這類舊編碼）照網頁自己寫的編碼
   */
  const readSmall = async (full: string, ours: boolean): Promise<string | null> => {
    if (!(await store.exists(full))) return null;
    if ((await fileSize(store, full)) > MAX_INTERACTIVE_BYTES) throw tooLarge();
    const bytes = await store.readBytes(full);
    return ours ? new TextDecoder("utf-8").decode(bytes) : decodeHtml(bytes);
  };
  const states = new InteractiveStates({
    read: async (rel) => {
      const full = joinPath(dir, rel);
      return (await store.exists(full)) ? readText(store, full) : null;
    },
    // 寫檔在 run 裡面（已經排進佇列）：直接寫
    write: (rel, text) => writeText(store, joinPath(dir, rel), text),
    run: (job) => enqueueSave(queue, job),
  });
  const exists = (rel: string) => store.exists(joinPath(dir, rel));
  return {
    server: frameServer(store),
    async read(path) {
      const rel = safeHtmlPath(path);
      return rel ? readSmall(joinPath(dir, rel), safeInteractivePath(rel) !== null) : null;
    },
    async preview(path) {
      const rel = safeInteractivePath(path);
      if (!rel) return null;
      try {
        const svg = await readSmall(joinPath(dir, previewPathOf(rel)), true);
        return svg && /<svg[\s>]/i.test(svg) ? svg : null;
      } catch {
        return null;
      }
    },
    states,
    report: (caption, path, text) => o.reports.add(caption, path, text),
    importFile(file) {
      if (!/\.html?$/i.test(file.name)) return Promise.reject(new Error(`「${file.name}」不是網頁（.html）。`));
      if (file.size > MAX_INTERACTIVE_BYTES) return Promise.reject(new Error(`「${file.name}」超過 ${MAX_INTERACTIVE_BYTES / 1024 / 1024} MB。`));
      return enqueueSave(queue, async () => {
        // 轉成 UTF-8 後再看一次大小：UTF-16、Big5 的中文轉過來約大 1.5 倍，存進去就讀不回來（外部審查 P3）
        const bytes = encoder.encode(decodeHtml(new Uint8Array(await file.arrayBuffer())));
        if (bytes.length > MAX_INTERACTIVE_BYTES) throw new Error(`「${file.name}」轉成 UTF-8 後超過 ${MAX_INTERACTIVE_BYTES / 1024 / 1024} MB。`);
        const rel = await newInteractivePath(file.name.replace(/\.html?$/i, ""), exists);
        await store.writeBytes(joinPath(dir, rel), bytes);
        return rel;
      });
    },
    write(title, html, previewSvg, stopped) {
      const bytes = encoder.encode(html);
      const svgBytes = previewSvg ? encoder.encode(previewSvg) : null;
      if (bytes.length + (svgBytes?.length ?? 0) > MAX_INTERACTIVE_BYTES) return Promise.reject(tooLarge());
      return enqueueSave(queue, async () => {
        if (stopped?.()) throw abortError();
        const rel = await newInteractivePath(title, exists);
        try {
          if (svgBytes) await store.writeBytes(joinPath(dir, previewPathOf(rel)), svgBytes);
          await store.writeBytes(joinPath(dir, rel), bytes);
        } catch (e) {
          // 寫到一半失敗：已經寫好的預覽圖、寫了一半的網頁一起刪掉（外部審查 P3：原本留下孤立的 .preview.svg）
          for (const p of [rel, previewPathOf(rel)]) await store.remove(joinPath(dir, p)).catch(() => undefined);
          throw e;
        }
        return rel;
      });
    },
    discard(path) {
      const rel = safeInteractivePath(path);
      if (!rel) return Promise.resolve();
      return enqueueSave(queue, async () => {
        for (const p of [rel, previewPathOf(rel)]) await store.remove(joinPath(dir, p)).catch(() => undefined);
      });
    },
  };
}
