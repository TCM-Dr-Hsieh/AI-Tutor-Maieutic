/**
 * 匯出流程（SPEC §14）：依選取的節點收集各刷，輸出 Markdown（精簡／完整）。PDF 用同一份收集結果（print.ts）。
 */
import type { NavTarget, ProjectIndex } from "../app/nav";
import type { PackJson } from "../pack/types";
import { sessionKey, type Attempt, type AttemptMeta } from "../session/types";
import type { AssessmentRecord } from "../session/analytics";
import { attemptDir, listAttempts, loadAttempt } from "../session/attempts";
import { joinPath, type FileStore } from "../storage/fs";
import type { Attachment } from "../attach/types";
import { findOrphanSessions, type OrphanSession } from "../session/orphans";
import type { SessionRef } from "../session/types";
import { analysisMarkdown, chatMarkdown, transformNote, type ExportRenderer } from "./markdown";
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
}

/** 這一刷對話裡的附件，以及匯出到 appendix/ 的檔名（同名時加編號；副檔名用實際存的格式） */
export function appendixNames(chat: Array<{ attachments?: Attachment[] }>): Array<{ a: Attachment; file: string }> {
  const used = new Set<string>();
  const out: Array<{ a: Attachment; file: string }> = [];
  for (const a of chat.flatMap((m) => m.attachments ?? [])) {
    const ext = /\.([a-z0-9]+)$/i.exec(a.path)?.[1] ?? "bin";
    const base = safeName(a.name.replace(/\.[^.]+$/, "")) || "附件";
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
      if (!attempt.markdown.trim() && !attempt.chat.length) continue;
      const key = sessionKey(unit.session);
      const recs = records.filter(
        (r) => r.attemptId === meta.id && sessionKey({ kind: r.sessionKind, node: r.nodePath, pid: r.problemId }) === key,
      );
      const dir = attemptDir(projectId, unit.session, meta.id);
      out.push({ unit, meta, attempt, records: recs, readFile: (rel) => store.readBytes(joinPath(dir, rel)) });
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
    if (!attempt.markdown.trim() && !attempt.chat.length) continue;
    const dir = attemptDir(projectId, o.ref, meta.id);
    // 原有的評分紀錄照樣帶上（節點不在了，紀錄還在）
    const recs = records.filter((r) => r.attemptId === meta.id && sessionKey({ kind: r.sessionKind, node: r.nodePath, pid: r.problemId }) === key);
    out.push({ unit, meta, attempt, records: recs, readFile: (rel) => store.readBytes(joinPath(dir, rel)) });
  }
  return out;
}

export interface ExportResult {
  attempts: number;
  rootName: string;
  location: string;
  reveal?: () => Promise<void>;
}

export async function exportMarkdown(opts: {
  pack: Pick<PackJson, "title">;
  items: CollectedAttempt[];
  full: boolean;
  sink: ExportSink;
  renderer: ExportRenderer;
  onProgress?(done: number, total: number): void;
}): Promise<ExportResult> {
  const { pack, items, full, sink, renderer } = opts;
  const rootName = await sink.begin(safeName(pack.title));
  const used = new Set<string>();
  for (let i = 0; i < items.length; i++) {
    opts.onProgress?.(i, items.length);
    const { unit, meta, attempt, records } = items[i];
    // 同一個 session 裡兩刷同名時，資料夾加上編號
    let dir = [...unit.dirs, safeName(meta.name)].join("/");
    // Windows 的資料夾不分大小寫：Review 和 review 要當成同名
    for (let n = 2; used.has(dir.toLowerCase()); n++) dir = [...unit.dirs, safeName(`${meta.name}（${n}）`)].join("/");
    used.add(dir.toLowerCase());
    // 紅筆：紅色 HTML 標記與註腳（精簡版、完整版都有）
    const marked = applyRedPen(attempt.markdown, attempt.annotations, "md").markdown;
    const { text, files } = await transformNote(marked, attempt.figures, renderer);
    await sink.write(`${dir}/note.md`, text);
    for (const f of files) await sink.write(`${dir}/${f.path}`, f.data);
    if (full) {
      const title = [...unit.crumbs, meta.name].join(" › ");
      // 對話附件（含手寫圖）放在 appendix/，chat.md 用連結指過去（SPEC §14.2）
      const links = new Map<string, string>();
      for (const { a, file } of appendixNames(attempt.chat)) {
        try {
          if (!items[i].readFile) break;
          await sink.write(`${dir}/appendix/${file}`, await items[i].readFile!(a.path));
          links.set(a.id, `appendix/${file}`);
        } catch {
          /* 附件不見了：chat.md 只列檔名 */
        }
      }
      await sink.write(`${dir}/chat.md`, chatMarkdown(title, attempt.chat, links));
      await sink.write(`${dir}/analysis.md`, analysisMarkdown(title, records));
    }
  }
  if (full) {
    const all = items.flatMap((x) => x.records).sort((a, b) => a.time.localeCompare(b.time));
    await sink.write("analytics.jsonl", all.map((r) => JSON.stringify(r)).join("\n") + (all.length ? "\n" : ""));
  }
  opts.onProgress?.(items.length, items.length);
  const done = await sink.finish();
  return { attempts: items.length, rootName, ...done };
}
