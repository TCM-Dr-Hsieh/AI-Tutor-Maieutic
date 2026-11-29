// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板的版本歷史（diff 點）與逐行來源（blame）。
 *
 * - undo / redo 由編輯器（CodeMirror）自己的歷史負責，粒度很細。
 * - 這裡的「diff 點」(checkpoint) 是給 AI 評分與防作弊用的：每個點存完整快照、來源與時間，
 *   相鄰兩點之間的差異以 unified diff 呈現。
 * - 產生時機：停止打字 3 秒、貼上、語音輸入、圖案/工具視窗按「完成並存檔」、agent 每次改白板、還原版本。
 * - blame：重播所有 diff 點，算出目前每一行是誰寫的（手打、貼上、agent…）。
 *   agent 寫的行之後不能拿去領費曼筆記的金幣。
 */
import { diffArrays, structuredPatch } from "diff";
import { splitLines, type KeptLines } from "./lineOps";

export type EditSource =
  | "typing" // 手打（含系統聽寫，因為程式分不出來）
  | "voice" // App 內的語音輸入按鈕
  | "paste" // 貼上 / 拖放
  | "math" // 數學式視窗
  | "chem" // 化學方程式視窗
  | "smiles" // 結構式視窗
  | "figure" // 圖案視窗（含手繪、AI 產圖/美化）
  | "mermaid" // 常用工具圖視窗
  | "table" // 表格視窗
  | "video" // 影片視窗
  | "agent" // 白板 AI agent
  | "undo" // 復原 / 重做
  | "replace" // 尋找、取代（改到的行保留原本的作者，src/editor/findReplace.ts）
  | "restore" // 從版本歷史還原
  | "import"; // 匯入

export const SOURCE_LABEL: Record<EditSource, string> = {
  typing: "手打",
  voice: "語音",
  paste: "貼上",
  math: "數學式",
  chem: "化學式",
  smiles: "結構式",
  figure: "圖案",
  mermaid: "工具圖",
  table: "表格",
  video: "影片",
  agent: "AI agent",
  undo: "復原/重做",
  replace: "尋找取代",
  restore: "還原版本",
  import: "匯入",
};

/** 這些來源不算學生自己寫的內容。 */
export const NON_STUDENT_SOURCES: EditSource[] = ["agent", "paste", "import"];

export interface Checkpoint {
  seq: number;
  time: string; // ISO
  source: EditSource;
  note?: string; // 例如 agent 的修改摘要、圖檔路徑
  text: string; // 完整快照
  /** 從版本歷史還原時，還原的是哪一個 diff 點（用來照那個版本找回每一行的作者） */
  restoredFrom?: number;
  /**
   * 這個點的每一行是上一個點的第幾行（白板照實際的修改算的；encodeKept 的格式）。逐行作者照這個對，不用比對文字：
   * 一樣的兩行刪了哪一個照實際的修改（第 40 輪審查：AI 刪了自己那張，留下的學生那張被標成 AI）。
   * 舊的點、對不上的時候照比對
   */
  kept?: KeptRuns;
  /**
   * 新的行（kept 裡沒有的）的作者不是這個點的來源時記在這裡：[這個點的第幾行, 來源, seq]。復原、重做放回的行
   * 是原本的作者（白板照編輯器的復原紀錄一筆一筆記的：第 43 輪審查）。有記 kept 的點都會記（沒有特別的作者時是空的），
   * 重播時照這個，不用猜
   */
  authors?: AuthorRuns;
}

/** 復原或重做 */
export type UndoStep = "undo" | "redo";

/** 新的行的作者：[這個點的第幾行, 來源, seq] */
export type AuthorRuns = [number, EditSource, number][];

const isSource = (s: unknown): s is EditSource => typeof s === "string" && Object.prototype.hasOwnProperty.call(SOURCE_LABEL, s);
const isInt = (n: unknown, min: number): n is number => Number.isInteger(n) && (n as number) >= min;

/** AuthorRuns → 第幾行的作者；有一筆格式不對、超出範圍（存檔被改過）時整個不用（null） */
export function decodeAuthors(raw: unknown, length: number): Map<number, { source: EditSource; seq: number }> | null {
  if (!Array.isArray(raw)) return null;
  const out = new Map<number, { source: EditSource; seq: number }>();
  for (const r of raw) {
    if (!Array.isArray(r) || r.length !== 3) return null;
    const [j, source, seq] = r as unknown[];
    if (!isInt(j, 0) || j >= length || out.has(j) || !isSource(source) || !isInt(seq, 0)) return null;
    out.set(j, { source, seq });
  }
  return out;
}

/** 復原紀錄的一步拿掉的一行：作者紀錄，和復原（重做）這一步放回的白板上這一行從第幾個字開始 */
export interface RemovedLine {
  line: LineBlame;
  at: number;
}

/** 存下的復原紀錄每一步拿掉的行（[文字, 來源, seq, 位置]）→ RemovedLine；格式不對時 null */
export function decodeLineFrames(raw: unknown): RemovedLine[][] | null {
  if (!Array.isArray(raw)) return null;
  const out: RemovedLine[][] = [];
  for (const frame of raw) {
    if (!Array.isArray(frame)) return null;
    const lines: RemovedLine[] = [];
    for (const l of frame) {
      if (!Array.isArray(l) || l.length !== 4) return null;
      const [text, source, seq, at] = l as unknown[];
      if (typeof text !== "string" || /[\r\n]/.test(text) || !isSource(source) || !isInt(seq, -1) || !isInt(at, 0)) return null;
      lines.push({ line: { text, source, seq }, at });
    }
    out.push(lines);
  }
  return out;
}

/** 留下的行，一段一段記：[這個點的第幾行起, 上一個點的第幾行起, 幾行]（從 0 起；沒記到的是新的行） */
export type KeptRuns = [number, number, number][];

/** KeptLines（每一行一個）→ 一段一段的（存檔用，連續留下的行只記一筆） */
export function encodeKept(kept: KeptLines): KeptRuns {
  const runs: KeptRuns = [];
  kept.forEach((k, j) => {
    if (k === null) return;
    const last = runs[runs.length - 1];
    if (last && last[0] + last[2] === j && last[1] + last[2] === k) last[2]++;
    else runs.push([j, k, 1]);
  });
  return runs;
}

/**
 * 一段一段的 → KeptLines（length 是這個點的行數）。有一筆格式不對、超出範圍、重疊時整個不用（null：照比對）。
 * 第 41 輪審查：原本只跳過那一筆，其他的行都當成新寫的，學生沒改的內容被算成這個點的來源（AI）
 */
export function decodeKept(runs: unknown, length: number): KeptLines | null {
  const kept: KeptLines = new Array(length).fill(null);
  if (!Array.isArray(runs)) return null;
  for (const run of runs) {
    if (!Array.isArray(run) || run.length !== 3 || !run.every((x) => Number.isInteger(x) && x >= 0)) return null;
    const [j, k, n] = run as number[];
    if (n < 1 || j + n > length) return null;
    for (let d = 0; d < n; d++) {
      if (kept[j + d] !== null) return null;
      kept[j + d] = k + d;
    }
  }
  return kept;
}

export interface LineBlame {
  text: string;
  source: EditSource;
  seq: number; // 這一行最後被改動的 diff 點；-1 代表尚未存成 diff 點
}

export function makeCheckpoint(prev: Checkpoint[], text: string, source: EditSource, note?: string): Checkpoint | null {
  const last = prev[prev.length - 1];
  if (last && last.text === text) return null;
  return { seq: (last?.seq ?? 0) + 1, time: new Date().toISOString(), source, note, text };
}

export function unifiedDiff(before: string, after: string, context = 2): string {
  // 直接組 hunk，不經過檔頭過濾（以前用前綴過濾檔頭，會把刪掉的「---」分隔線也一起濾掉）
  const patch = structuredPatch("before.md", "after.md", ensureNl(before), ensureNl(after), undefined, undefined, { context });
  const out: string[] = [];
  for (const h of patch.hunks) {
    out.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`);
    for (const l of h.lines) if (!l.startsWith("\\")) out.push(l);
  }
  return out.join("\n").trim();
}

function ensureNl(s: string): string {
  return s === "" || s.endsWith("\n") ? s : s + "\n";
}

/** 復原 / 還原時用來找回原作者 */
export interface LineOrigins {
  /** 每一段文字出現過的所有作者（依出現順序；同一段文字可能學生和 AI 各寫過一次） */
  byText: Map<string, LineBlame[]>;
  /** 每個 diff 點（seq）的完整逐行來源：還原到某個舊版本時，直接照那個版本逐行對回去 */
  snapshots: Map<number, LineBlame[]>;
  /** 每一份全文出現過的 diff 點（照順序）：復原時沒有指定版本，從最近的往前找和實際的修改對得上的那一個 */
  seqsByText: Map<string, number[]>;
}

export function createOrigins(): LineOrigins {
  return { byText: new Map(), snapshots: new Map(), seqsByText: new Map() };
}

/**
 * advanceBlame 的選項：restoredFrom 是從版本歷史還原的那個點，kept 是實際的修改留下的行，
 * authors 是新的行裡作者不是這個點的來源的（diff 點的 authors；有給時新的行照這個，其他的是這個點的來源，不用猜）
 */
export interface BlameOptions {
  restoredFrom?: number;
  kept?: KeptLines;
  authors?: Map<number, { source: EditSource; seq: number }>;
}

/** 記下一個 diff 點的逐行來源（還原、復原時找原作者用） */
export function recordVersion(origins: LineOrigins, seq: number, text: string, blame: LineBlame[]): void {
  rememberOrigins(origins, blame);
  if (seq < 0) return;
  origins.snapshots.set(seq, blame);
  const seqs = origins.seqsByText.get(text);
  if (seqs) seqs.push(seq);
  else origins.seqsByText.set(text, [seq]);
}

/** 這些來源只是把舊內容放回來，不代表新寫的內容 */
const RESTORING: EditSource[] = ["undo", "restore"];

const originKey = (l: LineBlame) => `${l.source}\u0000${l.seq}`;

export function rememberOrigins(origins: LineOrigins, blame: LineBlame[]): void {
  for (const l of blame) {
    if (!l.text.trim() || RESTORING.includes(l.source)) continue;
    const list = origins.byText.get(l.text);
    if (!list) origins.byText.set(l.text, [l]);
    else if (!list.some((o) => originKey(o) === originKey(l))) list.push(l);
  }
}

/**
 * 把 prev 的逐行來源，依 next 的內容更新：沒動的行保留來源，新增或改過的行記為 source。
 * source 是「復原 / 還原」時找回原作者（避免還原後 AI 寫的行被算成學生寫的）：
 * 1. 從版本歷史還原（restoredFrom = 選的那個 diff 點）：照那個版本的逐行來源；
 *    兩個版本全文相同、作者不同時（學生寫了一句、清空後 AI 寫出同一句），以選的版本為準；
 * 2. 復原成某個舊版本的完整內容：照出現過這份全文的版本，從最近的往前找，要和 kept（實際的修改留下的行）
 *    的作者對得上（第 41 輪審查：學生貼圖、AI 加一樣的副本、學生刪原圖，三個版本有兩個全文一樣、作者不同；
 *    連按兩次復原回到第一個版本時，原本照最近的（第三個）把學生的圖標成 AI）；
 * 3. 否則哪幾行沒動照 kept（白板照實際的修改算的：一樣的兩行刪了哪一個不用猜），沒有、對不上時逐行比對文字。
 *    新的行：同一段文字有多位作者時，依序分配、不重複使用，沒動到的行已經占用的作者也不再分配。
 * 有 authors（白板照實際的修改、編輯器的復原紀錄算好的）而且 kept 對得上時：留下的行照原本的，新的行照 authors，
 * 其他的是這個點的來源，不用猜（第 43 輪審查：照版本、文字找的作者在一次放回兩行一樣的、復原到兩個點之間時會認錯）
 */
export function advanceBlame(
  prev: LineBlame[],
  nextText: string,
  source: EditSource,
  seq: number,
  origins?: LineOrigins,
  opts: BlameOptions = {},
): LineBlame[] {
  const { restoredFrom, kept, authors } = opts;
  const nextLines = splitLines(nextText);
  const restoring = RESTORING.includes(source);
  const prevTexts = prev.map((l) => l.text);
  const known = kept && keptFits(kept, prevTexts, nextLines) ? kept : null;
  const map = known ?? diffKept(prevTexts, nextLines);
  const matches = (snap?: LineBlame[]) => !!snap && snap.length === nextLines.length && snap.every((l, i) => l.text === nextLines[i]);
  /** 這個版本和實際的修改對得上：留下的行在那個版本也是同一個作者 */
  const agrees = (snap: LineBlame[]) => !known || known.every((k, j) => k === null || originKey(snap[j]) === originKey(prev[k]));
  let snapshot: LineBlame[] | undefined;
  let chosenVersion = false;
  if (restoring && origins) {
    const chosen = restoredFrom != null ? origins.snapshots.get(restoredFrom) : undefined;
    if (matches(chosen)) {
      snapshot = chosen;
      chosenVersion = true;
    } else
      for (const s of [...(origins.seqsByText.get(nextText) ?? [])].reverse()) {
        const snap = origins.snapshots.get(s);
        if (matches(snap) && agrees(snap!)) {
          snapshot = snap;
          break;
        }
      }
  }
  // 照記好的作者（不用猜）；從版本歷史指定還原時照選的版本
  const exact = known && authors && !chosenVersion ? authors : null;
  let out: LineBlame[];
  if (snapshot && !exact) {
    out = snapshot.map((l, i) => ({ ...l, text: nextLines[i] }));
  } else {
    // 沒動到的行已經占用的作者
    const taken = new Set<string>();
    for (const k of map) if (k !== null) taken.add(`${prev[k].text}\u0000${originKey(prev[k])}`);
    const pick = (text: string): LineBlame | undefined => {
      const list = origins?.byText.get(text);
      if (!list?.length) return undefined;
      for (const o of list) {
        const k = `${text}\u0000${originKey(o)}`;
        if (!taken.has(k)) {
          taken.add(k);
          return o;
        }
      }
      return list[list.length - 1];
    };
    out = nextLines.map((text, j) => {
      const k = map[j];
      if (k !== null) return prev[k];
      if (exact) {
        const a = exact.get(j);
        return a ? { text, source: a.source, seq: a.seq } : { text, source, seq };
      }
      const origin = restoring ? pick(text) : undefined;
      return origin ? { text, source: origin.source, seq: origin.seq } : { text, source, seq };
    });
    if (!known) out = preferStudent(out, map, prev);
  }
  if (origins) recordVersion(origins, seq, nextText, out);
  return out;
}

/** kept 和這兩份文字對得上：行數一樣，留下的行照順序、在範圍裡、文字一樣 */
function keptFits(kept: KeptLines, prev: string[], next: string[]): boolean {
  if (kept.length !== next.length) return false;
  let last = -1;
  return kept.every((k, j) => {
    if (k === null) return true;
    const ok = Number.isInteger(k) && k > last && k < prev.length && prev[k] === next[j];
    last = k;
    return ok;
  });
}

/** 逐行比對文字（jsdiff）得出的 kept：一樣的行有好幾個時是猜的 */
function diffKept(prev: string[], next: string[]): KeptLines {
  const out: KeptLines = [];
  let oldIdx = 0;
  for (const part of diffArrays(prev, next)) {
    const count = part.value.length;
    if (part.removed) oldIdx += count;
    else if (part.added) out.push(...part.value.map(() => null));
    else {
      for (let k = 0; k < count; k++) out.push(oldIdx + k);
      oldIdx += count;
    }
  }
  return out;
}

/**
 * 照比對猜的留下的行（不知道實際的修改：存檔中斷後白板比版本紀錄新、舊的紀錄）：一樣的文字學生寫過時，
 * 比對認成 AI 的那幾行都當成學生的（寧可多保護學生，AI 的那幾行也一起保護）；都是 AI 寫的時照舊是 AI。
 * 「學生寫過」包括上一個點裡學生的行，和這一次新的、一樣的行（來源不是 AI：例如學生新貼的）。
 * 一樣的行都留著時也一樣：可能是對調了位置、刪一張又貼一張，比對看不出來。
 * 第 47 輪審查：學生和 AI 各一張一樣的圖，刪掉 AI 的那張後重開，比對猜成留下的是 AI 的；
 * 第 48 輪審查：挑出學生的作者照順序填，「AI、學生、AI」刪掉第一張後留下的學生的圖還是 AI；
 * 第 49 輪審查：一樣的圖張數沒變（對調、刪一張又貼一張）時沒有猜，學生的圖還是 AI；
 * 第 50 輪審查：上一個點只有 AI 的那張，學生在前面貼了一張一樣的，比對把學生的那張認成 AI 的（AI 的那張才是新的）
 */
function preferStudent(out: LineBlame[], map: KeptLines, prev: LineBlame[]): LineBlame[] {
  const students = new Map<string, LineBlame[]>();
  const add = (l: LineBlame) => students.set(l.text, [...(students.get(l.text) ?? []), l]);
  for (const l of prev) if (l.source !== "agent") add(l);
  out.forEach((l, j) => {
    if (map[j] === null && l.source !== "agent") add(l);
  });
  const used = new Map<string, number>();
  return out.map((l, j) => {
    const list = students.get(l.text);
    if (map[j] === null || l.source !== "agent" || !list) return l;
    // 這一行可能是學生的那幾行之一：照學生的作者（輪流用，不夠時用最後一個）
    const n = used.get(l.text) ?? 0;
    used.set(l.text, n + 1);
    const s = list[Math.min(n, list.length - 1)];
    return { text: l.text, source: s.source, seq: s.seq };
  });
}

export function blameCheckpoints(checkpoints: Checkpoint[], origins: LineOrigins = createOrigins()): LineBlame[] {
  let blame: LineBlame[] = [];
  for (const cp of checkpoints) {
    const length = splitLines(cp.text).length;
    const kept = cp.kept ? decodeKept(cp.kept, length) : null;
    const authors = cp.authors ? decodeAuthors(cp.authors, length) : null;
    blame = advanceBlame(blame, cp.text, cp.source, cp.seq, origins, { restoredFrom: cp.restoredFrom, kept: kept ?? undefined, authors: authors ?? undefined });
  }
  return blame;
}

/** 依來源統計行數（不含空白行），給 UI 與將來的費曼筆記評分用。 */
export function blameStats(blame: LineBlame[]): Partial<Record<EditSource, number>> {
  const stats: Partial<Record<EditSource, number>> = {};
  for (const l of blame) {
    if (!l.text.trim()) continue;
    stats[l.source] = (stats[l.source] ?? 0) + 1;
  }
  return stats;
}

function hhmmss(iso: string): string {
  const d = new Date(iso);
  return d.toTimeString().slice(0, 8);
}

/** 時間軸的一筆：一個 diff 點，或連續的復原、重做併成的一筆（from～to 是在 checkpoints 裡的位置） */
interface TimelineEntry {
  from: number;
  to: number;
}

/**
 * 給 AI 讀的時間軸怎麼分筆：連續的復原、重做併成一筆，只看前後的淨變化；淨變化是零（復原之後又重做回原樣、
 * 只改了作者）就不列（2026-11-23 定案，SPEC §12.2）。其他的點照舊一點一筆，打了又復原的嘗試也照列
 */
function timelineEntries(checkpoints: Checkpoint[]): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  for (let i = 0; i < checkpoints.length; i++) {
    let j = i;
    const undo = checkpoints[i].source === "undo";
    if (undo) while (j + 1 < checkpoints.length && checkpoints[j + 1].source === "undo") j++;
    const before = i > 0 ? checkpoints[i - 1].text : "";
    if (!undo || checkpoints[j].text !== before) out.push({ from: i, to: j });
    i = j;
  }
  return out;
}

/** 連續的復原、重做：各幾次 */
function undoRunNote(run: Checkpoint[]): string {
  const redo = run.filter((c) => c.note === "重做").length;
  const undo = run.length - redo;
  const parts = [undo && `復原 ${undo} 次`, redo && `重做 ${redo} 次`].filter(Boolean).join("、");
  return `連續 ${run.length} 步（${parts}），只列前後的淨變化`;
}

/**
 * 把 diff 點整理成給 AI 讀的時間軸。
 * maxEntries：只取最後幾筆（agent 對話時只需要近期脈絡；費曼評分時給全部）。
 * 連續的復原、重做併成一筆（timelineEntries），學生連按幾次復原時，最後幾筆不會都被復原佔掉；
 * 只有這裡併，檔案和白板上的版本歷史照舊每一步都記、都列，逐行作者、作答時間也照完整的紀錄算
 */
export function formatTimelineForAI(checkpoints: Checkpoint[], maxEntries = 8, maxDiffLines = 40): string {
  if (checkpoints.length === 0) return "（尚無任何修改紀錄）";
  const entries = timelineEntries(checkpoints);
  if (!entries.length) return "（只有復原、重做，前後沒有變化）";
  const shown = entries.slice(-maxEntries);
  const chunks: string[] = [];
  // 省略了幾筆：照合併後的時間軸算（不是 diff 點的位置：前面不列的復原、重做不算；第 66 輪後的複查）
  const omitted = entries.length - shown.length;
  if (omitted > 0) chunks.push(`（較早的 ${omitted} 筆修改省略）`);
  for (const { from, to } of shown) {
    const first = checkpoints[from];
    const last = checkpoints[to];
    const before = from > 0 ? checkpoints[from - 1].text : "";
    let d = unifiedDiff(before, last.text);
    const lines = d.split("\n");
    if (lines.length > maxDiffLines) d = lines.slice(0, maxDiffLines).join("\n") + `\n…（其餘 ${lines.length - maxDiffLines} 行省略）`;
    const head =
      to > from
        ? `#${first.seq}～#${last.seq} ${hhmmss(first.time)}～${hhmmss(last.time)} [${SOURCE_LABEL.undo}] ${undoRunNote(checkpoints.slice(from, to + 1))}`
        : `#${last.seq} ${hhmmss(last.time)} [${SOURCE_LABEL[last.source]}]${last.note ? ` ${last.note}` : ""}`;
    chunks.push(`${head}\n${d || "（無文字差異）"}`);
  }
  return chunks.join("\n\n");
}
