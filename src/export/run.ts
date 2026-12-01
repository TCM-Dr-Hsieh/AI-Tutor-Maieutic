// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 匯出流程（SPEC §14）：依選取的節點收集各刷，輸出 Markdown（精簡／完整）。PDF 用同一份收集結果（print.ts）。
 */
import type { NavTarget, ProjectIndex } from "../app/nav";
import type { PackJson } from "../pack/types";
import { sessionKey, type Attempt, type AttemptMeta, type ChatMessage } from "../session/types";
import type { AssessmentRecord } from "../session/analytics";
import { attemptDir, listAttempts, loadAttempt } from "../session/attempts";
import { joinPath, type FileStore } from "../storage/fs";
import { attemptMedia, type AttemptMedia } from "./media";
import type { Attachment } from "../attach/types";
import { findOrphanSessions, type OrphanSession } from "../session/orphans";
import type { SessionRef } from "../session/types";
import { analysisMarkdown, chatMarkdown, escapeLinkText, escapePipes, transformNote, wikiSafe, type ExportRenderer, type VideoUse } from "./markdown";
import { exportUnits, safeName, type ExportUnit } from "./paths";
import { applyRedPen } from "./redPen";
import type { ExportSink } from "./sinks";

export interface CollectedAttempt {
  unit: ExportUnit;
  meta: AttemptMeta;
  attempt: Attempt;
  /** 這一刷的評分紀錄（時間順序） */
  records: AssessmentRecord[];
  /** 讀這一刷資料夾裡的檔案（對話附件，SPEC §12.6）；路徑相對於這一刷的資料夾 */
  readFile?(rel: string): Promise<Uint8Array>;
  /** 這一刷資料夾裡的影片（白板影片、影片附件）：截圖、複製 */
  media?: AttemptMedia;
  /** 只有白板（快速學習的課程簡介）：完整版也不寫 chat.md、analysis.md，PDF 不列評分 */
  boardOnly?: boolean;
  /** 完整版另外附上的檔案（快速學習的共用資源原檔：學習資源/<檔名>），路徑相對於這一刷的資料夾 */
  files?: Array<{ to: string; read(): Promise<Uint8Array> }>;
}

/**
 * 白板上的 PDF 原本的檔名（SPEC §11.5）：插入過的（documents/index.json）與對話附件裡的 PDF。
 * 讀不到清單時是空的（匯出的檔名改用檔案本身的名稱）
 */
async function pdfNamesOf(readFile: ((rel: string) => Promise<Uint8Array>) | undefined, chat: ChatMessage[]): Promise<Record<string, string>> {
  const names: Record<string, string> = {};
  for (const m of chat) for (const a of m.attachments ?? []) if (a.kind === "pdf") names[a.path] = a.name;
  if (!readFile) return names;
  try {
    const list = JSON.parse(new TextDecoder().decode(await readFile("documents/index.json"))) as Array<{ path?: unknown; name?: unknown }>;
    for (const d of Array.isArray(list) ? list : []) if (typeof d.path === "string" && typeof d.name === "string") names[d.path] = d.name;
  } catch {
    /* 沒有插入過 PDF */
  }
  return names;
}

/** 複製一支影片到匯出的位置：桌面版直接複製檔案，其他用 Blob */
/**
 * 複製失敗的影片：把 note.md 裡用到它的地方換成文字說明（只換記下的那個位置；Q74）。
 * - 影片本身：「🎬 說明（影片沒有匯出：原因）」
 * - 連到它的連結：「連結文字（影片沒有匯出：原因）」（Q84）；連結文字跨行時只拿掉網址、後面加上原因
 * - 寫在連結文字裡的影片（Q88）：外層連結連到同一支時不動（由外層寫原因，只寫一次），不然加上原因
 * 同一行從右往左換；外層連結裡面已經換過的（不同影片），連結文字用換過之後的。表格裡把「|」寫成 \|。
 */
export function replaceFailedUses(lines: string[], failed: Array<{ use: VideoUse; note: string }>): void {
  const order = [...failed].sort((x, y) => x.use.line - y.use.line || y.use.col - x.use.col);
  const edits = new Map<number, Array<{ col: number; oldLen: number; newLen: number }>>();
  for (const { use: u, note } of order) {
    if (u.kind === "inner" && u.outerSame) continue;
    const l = lines[u.line];
    if (l === undefined) continue;
    // 這一處裡面已經換過的（例如外層連結裡、不同影片的那一支）：長度跟著變
    const inside = (edits.get(u.line) ?? []).filter((e) => e.col >= u.col && e.col < u.col + u.text.length);
    const len = u.text.length + inside.reduce((d, e) => d + e.newLen - e.oldLen, 0);
    const cur = l.slice(u.col, u.col + len);
    // 確認那裡還是當初換上去的文字（裡面換過的話，至少開頭與網址那一段要一樣）
    const tailLen = u.kind === "link" ? u.text.length - 1 - u.label.length : 0;
    const same = inside.length ? cur.startsWith(u.text.slice(0, 1)) && cur.endsWith(u.text.slice(u.text.length - tailLen)) : cur === u.text;
    if (!same) continue;
    let to = u.kind === "link" ? `${cur.slice(1, cur.length - tailLen)}${note}` : u.kind === "linkTail" ? `]${note}` : `🎬 ${u.label}${note}`;
    if (u.pipes) to = escapePipes(to);
    lines[u.line] = l.slice(0, u.col) + to + l.slice(u.col + len);
    edits.set(u.line, [...(edits.get(u.line) ?? []), { col: u.col, oldLen: len, newLen: to.length }]);
  }
}

async function copyVideo(sink: ExportSink, media: AttemptMedia, from: string, to: string): Promise<void> {
  if (sink.copyIn && media.diskPath) return sink.copyIn(to, await media.diskPath(from));
  await sink.write(to, await media.blob(from));
}

/** 這一刷對話裡的附件，以及匯出到 appendix/ 的檔名（同名時加編號；副檔名用實際存的格式） */
export function appendixNames(chat: Array<{ attachments?: Attachment[] }>, obsidian = false): Array<{ a: Attachment; file: string }> {
  const used = new Set<string>();
  const out: Array<{ a: Attachment; file: string }> = [];
  for (const a of chat.flatMap((m) => m.attachments ?? [])) {
    const ext = /\.([a-z0-9]+)$/i.exec(a.path)?.[1] ?? "bin";
    // 給 Obsidian 用：去掉 [[連結]] 不能用的字元
    const raw = safeName(a.name.replace(/\.[^.]+$/, ""));
    const base = (obsidian ? wikiSafe(raw) : raw) || "附件";
    let file = `${base}.${ext}`;
    for (let n = 2; used.has(file.toLowerCase()); n++) file = `${base}（${n}）.${ext}`;
    used.add(file.toLowerCase());
    out.push({ a, file });
  }
  return out;
}

/** 依選取的節點收集要匯出的各刷（略過已刪除的、白板與對話都是空的）。 */
export async function collectAttempts(
  store: FileStore,
  projectId: string,
  pack: PackJson,
  index: ProjectIndex,
  target: NavTarget,
  records: AssessmentRecord[],
): Promise<CollectedAttempt[]> {
  const only = (target.kind === "notes" || target.kind === "problem") && target.attempt ? target.attempt : null;
  const out: CollectedAttempt[] = [];
  for (const unit of exportUnits(pack, index, target)) {
    const { attempts } = await listAttempts(store, projectId, unit.session);
    for (const meta of attempts) {
      if (only && meta.id !== only) continue;
      const attempt = await loadAttempt(store, projectId, unit.session, meta.id);
      if (skipForExport(attempt)) continue;
      const key = sessionKey(unit.session);
      const recs = records.filter(
        (r) => r.attemptId === meta.id && sessionKey({ kind: r.sessionKind, node: r.nodePath, pid: r.problemId }) === key,
      );
      const dir = attemptDir(projectId, unit.session, meta.id);
      out.push({ unit, meta, attempt, records: recs, readFile: (rel) => store.readBytes(joinPath(dir, rel)), media: attemptMedia(store, dir) });
    }
  }
  // 匯出整個專案時，已移除的節點的紀錄也一起匯出
  if (target.kind === "project") for (const o of await findOrphanSessions(store, projectId, pack)) out.push(...(await collectOrphan(store, projectId, pack.title, o, records)));
  return out;
}

/** 已移除的節點（SPEC §5.8）的各刷：放在「已移除的節點」資料夾 */
export async function collectOrphan(store: FileStore, projectId: string, packTitle: string, o: OrphanSession, records: AssessmentRecord[], onlyAttempt?: string): Promise<CollectedAttempt[]> {
  const key = sessionKey(o.ref);
  const out: CollectedAttempt[] = [];
  const unit = { session: o.ref as SessionRef, dirs: ["已移除的節點", safeName(o.label.replace(/\//g, "-"))], crumbs: [packTitle, "已移除的節點", o.label] };
  for (const meta of o.attempts) {
    if (onlyAttempt && meta.id !== onlyAttempt) continue;
    const attempt = await loadAttempt(store, projectId, o.ref, meta.id);
    if (skipForExport(attempt)) continue;
    const dir = attemptDir(projectId, o.ref, meta.id);
    // 原有的評分紀錄照樣帶上（節點不在了，紀錄還在）
    const recs = records.filter((r) => r.attemptId === meta.id && sessionKey({ kind: r.sessionKind, node: r.nodePath, pid: r.problemId }) === key);
    out.push({ unit, meta, attempt, records: recs, readFile: (rel) => store.readBytes(joinPath(dir, rel)), media: attemptMedia(store, dir) });
  }
  return out;
}

export interface ExportResult {
  attempts: number;
  rootName: string;
  location: string;
  reveal?: () => Promise<void>;
  /** 沒有匯出成功的影片（白板上的影片、影片附件），完成時列給使用者看 */
  warnings: string[];
}

/**
 * 讀這一刷時的提示（內容壞掉已經備份、交易紀錄壞掉先用上一次存好的內容…）：匯出完成時列出來，免得以為匯出的是完整的
 * （2026-11-25 程式複查：原本只在打開筆記時顯示，匯出照常顯示成功，匯出的其實是舊版白板）。PDF 匯出也用這一份
 */
export function loadWarnings(items: CollectedAttempt[]): string[] {
  return items.flatMap((it) => (it.attempt.loadNotices ?? []).map((n) => `${[...it.unit.crumbs, it.meta.name].join(" › ")}：${n}`));
}

/**
 * 匯出時略過的一刷：白板與對話都是空的，而且讀檔時沒有提示。有提示的（例如交易紀錄壞掉、回退成空白）照樣列出，
 * 完成時看得到警告（2026-11-25 程式複查：原本連同警告一起略過，完整版顯示成功、少了一筆）
 */
export function skipForExport(a: Attempt): boolean {
  return !a.markdown.trim() && !a.chat.length && !a.loadNotices?.length;
}

/** 錯誤的簡短說明 */
const reasonOf = (e: unknown) => ((e as Error)?.message || String(e)).replace(/\s+/g, " ").slice(0, 80);

export async function exportMarkdown(opts: {
  pack: Pick<PackJson, "title">;
  items: CollectedAttempt[];
  full: boolean;
  sink: ExportSink;
  renderer: ExportRenderer;
  /** 給 Obsidian 用（影片嵌入、附件用 [[連結]]） */
  obsidian?: boolean;
  onProgress?(done: number, total: number): void;
}): Promise<ExportResult> {
  const { pack, items, full, sink, renderer } = opts;
  const obsidian = !!opts.obsidian;
  const rootName = await sink.begin(safeName(pack.title));
  const used = new Set<string>();
  const warnings: string[] = [];
  for (let i = 0; i < items.length; i++) {
    opts.onProgress?.(i, items.length);
    const { unit, meta, attempt, records } = items[i];
    // 同一個 session 裡兩刷同名時，資料夾加上編號
    let dir = [...unit.dirs, safeName(meta.name)].join("/");
    // Windows 的資料夾不分大小寫：Review 和 review 要當成同名
    for (let n = 2; used.has(dir.toLowerCase()); n++) dir = [...unit.dirs, safeName(`${meta.name}（${n}）`)].join("/");
    used.add(dir.toLowerCase());
    for (const n of attempt.loadNotices ?? []) warnings.push(`${dir}：${n}`);
    // 紅筆：紅色 HTML 標記與註腳（精簡版、完整版都有）
    const marked = applyRedPen(attempt.markdown, attempt.annotations, "md").markdown;
    const media = items[i].media;
    const pdfNames = await pdfNamesOf(items[i].readFile, attempt.chat);
    const { text, files, videos, pdfs, missing, unconverted } = await transformNote(marked, attempt.figures, renderer, media, { obsidian, pdfNames });
    for (const m of missing) warnings.push(`${dir}：${/\.pdf$/i.test(m) ? "PDF" : /\.html?$/i.test(m) ? "互動網頁" : "影片"} ${pdfNames[m] ?? m.split("/").pop()} 找不到（匯出前就不見了）`);
    for (const u of unconverted) warnings.push(`${dir}：${u}`);
    // 白板上的影片（精簡版、完整版都有）：先複製，再寫 note.md。複製不了的那幾行改成文字說明、不放截圖，完成時列出來
    const lines = text.split("\n");
    const dropped = new Set<string>();
    const copied = new Map<string, string>();
    const failed: Array<{ use: VideoUse; note: string }> = [];
    for (const v of videos) {
      try {
        await copyVideo(sink, media!, v.from, `${dir}/${v.to}`);
        copied.set(v.from, v.to);
      } catch (e) {
        const why = reasonOf(e);
        // 只有這種情況筆記裡會改成文字說明（Q81：完成畫面的標題不再寫「影片沒有匯出」，每一條自己說清楚）
        warnings.push(`${dir}：影片 ${v.from.split("/").pop()} 沒有匯出（${why}；筆記裡改成文字說明）`);
        for (const u of v.uses) {
          failed.push({ use: u, note: `（影片沒有匯出：${escapeLinkText(why)}）` });
          if (u.shot) dropped.add(u.shot);
        }
      }
    }
    replaceFailedUses(lines, failed);
    // 白板上用到的 PDF（SPEC §11.5）：複製到 pdf/；複製不了的連結照留，完成時列出來
    for (const d of pdfs) {
      try {
        await copyVideo(sink, media!, d.from, `${dir}/${d.to}`);
      } catch (e) {
        warnings.push(`${dir}：PDF ${pdfNames[d.from] ?? d.from.split("/").pop()} 沒有匯出（${reasonOf(e)}）`);
      }
    }
    await sink.write(`${dir}/note.md`, lines.join("\n"));
    for (const f of files) if (!dropped.has(f.path)) await sink.write(`${dir}/${f.path}`, f.data);
    if (full && items[i].files?.length) {
      // 快速學習的共用資源原檔（SPEC §8.4.6）：同名的加編號；讀不到的列出來
      const taken = new Set<string>();
      for (const f of items[i].files!) {
        let to = f.to;
        for (let n = 2; taken.has(to.toLowerCase()); n++) to = f.to.replace(/(\.[^./]+)?$/, (ext) => `（${n}）${ext}`);
        taken.add(to.toLowerCase());
        try {
          await sink.write(`${dir}/${to}`, await f.read());
        } catch (e) {
          warnings.push(`${dir}：${to.split("/").pop()} 沒有匯出（${reasonOf(e)}）`);
        }
      }
    }
    if (full && !items[i].boardOnly) {
      const title = [...unit.crumbs, meta.name].join(" › ");
      // 對話附件（含手寫圖）放在 appendix/，chat.md 用連結指過去（SPEC §14.2）
      const links = new Map<string, string>();
      for (const { a, file } of appendixNames(attempt.chat, obsidian)) {
        try {
          if (a.kind === "video") {
            // 影片：白板上也用到的，連到 media/ 那一份（不複製兩次）
            const same = copied.get(a.path);
            if (same) links.set(a.id, same);
            else if (media) {
              try {
                await copyVideo(sink, media, a.path, `${dir}/appendix/${file}`);
                links.set(a.id, `appendix/${file}`);
              } catch (e) {
                warnings.push(`${dir}：對話附件的影片 ${a.name} 沒有匯出（${reasonOf(e)}）`);
              }
            }
            continue;
          }
          if (!items[i].readFile) break;
          await sink.write(`${dir}/appendix/${file}`, await items[i].readFile!(a.path));
          links.set(a.id, `appendix/${file}`);
        } catch (e) {
          // 附件不見了、寫不進去：chat.md 只列檔名，完成時列出來（2026-11-25 程式複查：原本不說，當成備份會缺原檔）
          warnings.push(`${dir}：對話附件 ${a.name} 沒有匯出（${reasonOf(e)}；chat.md 只列檔名）`);
        }
      }
      await sink.write(`${dir}/chat.md`, chatMarkdown(title, attempt.chat, links, { obsidian }));
      await sink.write(`${dir}/analysis.md`, analysisMarkdown(title, records));
    }
  }
  if (full) {
    const all = items.flatMap((x) => x.records).sort((a, b) => a.time.localeCompare(b.time));
    await sink.write("analytics.jsonl", all.map((r) => JSON.stringify(r)).join("\n") + (all.length ? "\n" : ""));
  }
  opts.onProgress?.(items.length, items.length);
  const done = await sink.finish();
  return { attempts: items.length, rootName, ...done, warnings };
}
