// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 學習總導師看到的快速學習（SPEC §8.4.5）：各章節的筆記、狀態、評分，程式算好的統計。
 * 章節在工具裡的 id 是 quick/<章節 id>；檔案在虛擬檔案系統的 /quick/<章節名>/（quick/vfs.ts）。
 */
import type { AssessmentRecord } from "../session/analytics";
import { loadQuickRecords } from "../session/analytics";
import type { FileStore } from "../storage/fs";
import { habits, maxScore, md } from "../mentor/data";
import { MODE_NAME } from "../session/chatText";
import { noteFolderNames } from "./material";
import { listAllNotes, listChapters, listResources, noteStarted, noteUpdatedAt, readChapterSettings, type ChapterMeta, type ChapterSettings, type QuickNoteMeta } from "./store";
import { chapterFolderNames } from "./vfs";

/** 工具裡章節的 id 前綴 */
export const QUICK_ID_PREFIX = "quick/";

export interface QuickNoteInfo extends QuickNoteMeta {
  started: boolean;
  updatedAt?: string;
}

export interface QuickChapterData {
  id: string;
  name: string;
  createdAt: string;
  settings: ChapterSettings;
  /** 共用學習資源的數量 */
  resources: number;
  /** 筆記（不含已刪除的，照建立的順序） */
  notes: QuickNoteInfo[];
  /** 已刪除的筆記（評分紀錄還在） */
  deleted: QuickNoteMeta[];
  records: AssessmentRecord[];
  /** 在虛擬檔案系統裡的資料夾：/quick/<章節名> */
  folder: string;
}

export async function loadQuickChapter(store: FileStore, c: ChapterMeta, folder: string): Promise<QuickChapterData> {
  const [settings, all, resources, records] = await Promise.all([
    readChapterSettings(store, c.id).catch(() => ({ subjectProfile: "general", audience: "" })),
    listAllNotes(store, c.id).catch(() => [] as QuickNoteMeta[]),
    listResources(store, c.id).catch(() => []),
    loadQuickRecords(store, c.id).catch(() => [] as AssessmentRecord[]),
  ]);
  const live = all.filter((n) => !n.deleted);
  const notes = await Promise.all(live.map(async (n) => ({ ...n, started: await noteStarted(store, c.id, n.id).catch(() => false), updatedAt: await noteUpdatedAt(store, c.id, n.id) })));
  return { id: c.id, name: c.name, createdAt: c.createdAt, settings, resources: resources.length, notes, deleted: all.filter((n) => n.deleted), records: records.filter((r) => r.source === "quick"), folder };
}

export async function loadAllQuick(store: FileStore): Promise<QuickChapterData[]> {
  let chapters: ChapterMeta[];
  try {
    chapters = await listChapters(store);
  } catch {
    return [];
  }
  const folders = chapterFolderNames(chapters);
  return Promise.all(chapters.map((c) => loadQuickChapter(store, c, `/quick/${folders.get(c.id)}`)));
}

type Status = "未開始" | "進行中" | "已完成";

function noteStatus(n: QuickNoteInfo, records: AssessmentRecord[]): { status: Status; latest?: number; assessed: number } {
  const own = records.filter((r) => r.attemptId === n.id);
  if (own.length) return { status: "已完成", latest: own[own.length - 1].score, assessed: own.length };
  return { status: n.started ? "進行中" : "未開始", assessed: 0 };
}

/** 【專案概況】的快速學習部分 */
export function quickOverview(chapters: QuickChapterData[]): string {
  if (!chapters.length) return "快速學習：還沒有章節。";
  const rows = chapters.map((c, i) => {
    const st = c.notes.map((n) => noteStatus(n, c.records));
    const times = [...c.records.map((r) => r.time), ...c.notes.map((n) => n.updatedAt ?? "").filter(Boolean)].sort();
    const last = times[times.length - 1];
    return [
      `${i + 1}. ${c.name}（id：${QUICK_ID_PREFIX}${c.id}；科目：${c.settings.subjectProfile}；程度：${c.settings.audience || "沒有指定"}；共用資源 ${c.resources} 個）`,
      `   學習筆記：已開始 ${st.filter((s) => s.status !== "未開始").length}／${c.notes.length}，已完成（評分過）${st.filter((s) => s.status === "已完成").length}；評分 ${c.records.length} 次${last ? `；最近活動 ${md(last)}` : ""}`,
    ].join("\n");
  });
  return `快速學習（學生自己建立的章節，沒有學習包；${chapters.length} 個）：\n${rows.join("\n")}`;
}

/** get_progress：一個章節的筆記、學習目標、狀態 */
export function quickProgressText(c: QuickChapterData): string {
  const folders = noteFolderNames(c.notes);
  const lines = [
    `快速學習的章節：${c.name}（id：${QUICK_ID_PREFIX}${c.id}）`,
    `虛擬檔案系統：課程簡介 ${c.folder}/intro.md；共用資源 ${c.folder}/resources/；各筆記 ${c.folder}/notes/<筆記名>/（note.md、chat.md、attachments/、documents/、figures/）`,
    `連結：章節主頁 [${c.name}](#quick/${c.id})；筆記 [筆記名](#quick/${c.id}/<筆記 id>)`,
    "",
    "格式：筆記 id｜名稱｜狀態（最近分數、評分次數）｜學習目標",
  ];
  if (!c.notes.length) lines.push("（還沒有筆記）");
  for (const n of c.notes) {
    const st = noteStatus(n, c.records);
    const detail = st.status === "已完成" ? `（最近 ${st.latest} 分，評分 ${st.assessed} 次）` : "";
    const obj = n.objectives?.length ? n.objectives.map((o, i) => `${i + 1}. ${o}`).join("；") : "沒有列出";
    lines.push(`- ${n.id}｜${n.name}（${c.folder}/notes/${folders.get(n.id)}/）｜${st.status}${detail}｜${obj}`);
  }
  if (c.deleted.length) lines.push("", `已刪除的筆記 ${c.deleted.length} 個（評分紀錄還在）：${c.deleted.map((n) => n.name).join("、")}`);
  return lines.join("\n");
}

/** get_scores：一個章節的評分紀錄與學習習慣（since：只看這一天之後） */
export function quickScoresText(c: QuickChapterData, f: { node?: string; since?: string } = {}): string {
  let list = c.records;
  if (f.since) {
    const t = new Date(f.since);
    if (!Number.isNaN(t.getTime())) list = list.filter((r) => new Date(r.time) >= t);
  }
  const node = f.node?.trim();
  if (node) list = list.filter((r) => r.attemptId === node || r.attemptName === node);
  if (!list.length) return `${c.name}（快速學習）：${f.node || f.since ? "這個範圍內" : ""}還沒有評分紀錄。`;
  const names = new Map(c.notes.map((n) => [n.id, n.name]));
  const lines = [`${c.name}（快速學習）的評分紀錄（${list.length} 筆，時間由舊到新）：`, "| 日期 | 筆記 id | 名稱 | 分數 | 細項 |", "|---|---|---|---|---|"];
  for (const r of list) {
    const items = r.breakdown.map((b) => `${b.label} ${b.score}/${b.max}`).join("、");
    lines.push(`| ${md(r.time)} | ${r.attemptId} | ${names.get(r.attemptId) ?? `${r.attemptName}（已刪除）`} | ${r.score}/${maxScore(r)} | ${items} |`);
  }
  const notes = list
    .slice(-6)
    .map((r) => {
      const parts = [r.weaknesses.length && `弱點：${r.weaknesses.slice(0, 3).join("；")}`, r.strengths.length && `強項：${r.strengths.slice(0, 2).join("；")}`].filter(Boolean);
      return parts.length ? `- ${md(r.time)} ${names.get(r.attemptId) ?? r.attemptName}：${parts.join("　")}` : "";
    })
    .filter(Boolean);
  if (notes.length) lines.push("", "最近幾次評分的強項與弱點：", ...notes);
  // 同一個筆記評分 2 次以上：第一次 → 最近一次
  const prog: string[] = [];
  for (const id of new Set(list.map((r) => r.attemptId))) {
    const own = list.filter((r) => r.attemptId === id);
    if (own.length < 2) continue;
    const a = own[0];
    const b = own[own.length - 1];
    const days = Math.round((new Date(b.time).getTime() - new Date(a.time).getTime()) / 86_400_000);
    prog.push(`- ${names.get(id) ?? a.attemptName}：${a.score} → ${b.score}（${b.score - a.score >= 0 ? "+" : ""}${b.score - a.score}，${own.length} 次評分，相隔 ${days} 天）`);
  }
  lines.push("", "進步（同一個筆記評分 2 次以上，第一次 → 最近一次）：", ...(prog.length ? prog : ["- 還沒有評分 2 次以上的筆記"]));
  const h = habits(list);
  lines.push("", `學習習慣（${h.attempts} 個筆記，每個取最近一次評分的統計）：`);
  const used = Object.entries(h.modes).filter(([, v]) => v > 0);
  lines.push(`- 用過的功能：${used.length ? used.map(([k, v]) => `${MODE_NAME[k] ?? k} ${v} 次`).join("、") : "（沒有）"}`);
  if (h.ownRatio !== null) lines.push(`- 白板上自己寫的字數占 ${h.ownRatio}%，貼上 ${h.pasteRatio}%（其餘是 AI 寫的）`);
  lines.push(`- 學習時間（評分過的筆記，依修改時間估算）：共 ${h.minutes} 分鐘`);
  return lines.join("\n");
}
