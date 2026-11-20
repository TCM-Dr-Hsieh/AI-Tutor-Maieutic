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
import { splitLines } from "./lineOps";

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
  /** 每一份全文最近一次出現在哪個 diff 點（復原時沒有指定版本，用最近的那一個） */
  latestSeqByText: Map<string, number>;
}

export function createOrigins(): LineOrigins {
  return { byText: new Map(), snapshots: new Map(), latestSeqByText: new Map() };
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
 * 2. 復原成某個舊版本的完整內容：照最近一次出現這份全文的版本；
 * 3. 否則逐行比對文字。同一段文字有多位作者時，依序分配、不重複使用，沒動到的行已經占用的作者也不再分配。
 */
export function advanceBlame(
  prev: LineBlame[],
  nextText: string,
  source: EditSource,
  seq: number,
  origins?: LineOrigins,
  restoredFrom?: number,
): LineBlame[] {
  const nextLines = splitLines(nextText);
  const restoring = RESTORING.includes(source);
  const matches = (snap?: LineBlame[]) => !!snap && snap.length === nextLines.length && snap.every((l, i) => l.text === nextLines[i]);
  let snapshot: LineBlame[] | undefined;
  if (restoring && origins) {
    const chosen = restoredFrom != null ? origins.snapshots.get(restoredFrom) : undefined;
    const latestSeq = origins.latestSeqByText.get(nextText);
    const latest = latestSeq != null ? origins.snapshots.get(latestSeq) : undefined;
    snapshot = matches(chosen) ? chosen : matches(latest) ? latest : undefined;
  }
  let out: LineBlame[];
  if (snapshot) {
    out = snapshot.map((l, i) => ({ ...l, text: nextLines[i] }));
  } else {
    const parts = diffArrays(
      prev.map((l) => l.text),
      nextLines,
    );
    // 沒動到的行已經占用的作者
    const taken = new Set<string>();
    let idx = 0;
    for (const part of parts) {
      if (part.added) continue;
      if (!part.removed) for (let k = 0; k < part.value.length; k++) taken.add(`${prev[idx + k].text}\u0000${originKey(prev[idx + k])}`);
      idx += part.value.length;
    }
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
    out = [];
    let oldIdx = 0;
    for (const part of parts) {
      const count = part.value.length;
      if (part.removed) {
        oldIdx += count;
      } else if (part.added) {
        for (const text of part.value) {
          const known = restoring ? pick(text) : undefined;
          out.push(known ? { text, source: known.source, seq: known.seq } : { text, source, seq });
        }
      } else {
        for (let k = 0; k < count; k++) out.push(prev[oldIdx + k]);
        oldIdx += count;
      }
    }
  }
  if (origins) {
    rememberOrigins(origins, out);
    if (seq >= 0) {
      origins.snapshots.set(seq, out);
      origins.latestSeqByText.set(nextText, seq);
    }
  }
  return out;
}

export function blameCheckpoints(checkpoints: Checkpoint[], origins: LineOrigins = createOrigins()): LineBlame[] {
  let blame: LineBlame[] = [];
  for (const cp of checkpoints) blame = advanceBlame(blame, cp.text, cp.source, cp.seq, origins, cp.restoredFrom);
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

/**
 * 把 diff 點整理成給 AI 讀的時間軸。
 * maxEntries：只取最後幾個點（agent 對話時只需要近期脈絡；費曼評分時給全部）。
 */
export function formatTimelineForAI(checkpoints: Checkpoint[], maxEntries = 8, maxDiffLines = 40): string {
  if (checkpoints.length === 0) return "（尚無任何修改紀錄）";
  const start = Math.max(0, checkpoints.length - maxEntries);
  const chunks: string[] = [];
  if (start > 0) chunks.push(`（較早的 ${start} 個修改點省略）`);
  for (let i = start; i < checkpoints.length; i++) {
    const cp = checkpoints[i];
    const before = i > 0 ? checkpoints[i - 1].text : "";
    let d = unifiedDiff(before, cp.text);
    const lines = d.split("\n");
    if (lines.length > maxDiffLines) d = lines.slice(0, maxDiffLines).join("\n") + `\n…（其餘 ${lines.length - maxDiffLines} 行省略）`;
    chunks.push(`#${cp.seq} ${hhmmss(cp.time)} [${SOURCE_LABEL[cp.source]}]${cp.note ? ` ${cp.note}` : ""}\n${d || "（無文字差異）"}`);
  }
  return chunks.join("\n\n");
}
