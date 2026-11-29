// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 學習總導師讀取的資料（SPEC §12.5）：專案清單與進度、評分紀錄、某一刷的內容、講義。
 *
 * - 統計數字（進步速度、各章最近分數、提示用量的趨勢、學習時間）一律由程式算好，AI 只負責解讀。
 * - 不提供經典題目的參考答案與詳解（答案保護）。
 * - 「節點代碼」就是導覽用的代碼（notes:ch01/s01、problem:ch01/s01/p01、lecture:ch01/s01），
 *   工具之間通用，也用在對話裡的連結 [名稱](#go/<專案 id>/<節點代碼>)。
 */
import { navKey, parseNavKey, sessionOfTarget, sessionTarget } from "../app/nav";
import { iterLectures, type LectureRef, type PackJson } from "../pack/types";
import { splitFrontMatter } from "../pack/markdown";
import { listProjects, packPath, readPackJson } from "../projects/projects";
import { loadProjectIndex } from "../projects/projectIndex";
import { loadRecords, type AssessmentRecord } from "../session/analytics";
import { attemptDir, loadAttempt, readIndex } from "../session/attempts";
import { locateActive, markLine } from "../session/annotations";
import { coverageForPrompt } from "../session/coverage";
import { quizForPrompt } from "../session/quiz";
import { sessionKey, type Attempt, type AttemptMeta, type SessionRef } from "../session/types";
import { blameCheckpoints, NON_STUDENT_SOURCES } from "../lib/history";
import { joinPath, readText, type FileStore } from "../storage/fs";
import { chatTranscript, MODE_NAME } from "../session/chatText";
import { allAttachments } from "../attach/store";
import { attachmentList } from "../attach/agent";

export interface SessionInfo {
  ref: SessionRef;
  /** 節點代碼：notes:ch01/s01、problem:ch01/s01/p01 */
  code: string;
  /** 「教學筆記」或題目標題 */
  title: string;
  lecture: LectureRef;
  /** 各刷（不含已刪除的）；started：至少存過一次（只打開沒寫不算） */
  attempts: Array<AttemptMeta & { started: boolean }>;
  /** 已刪除的刷數（評分紀錄還在） */
  deleted: number;
}

export interface ProjectData {
  id: string;
  pack: PackJson;
  lectures: LectureRef[];
  sessions: SessionInfo[];
  records: AssessmentRecord[];
}

// ---------------------------------------------------------------------------
// 讀取
// ---------------------------------------------------------------------------

export async function loadProjectData(store: FileStore, projectId: string): Promise<ProjectData> {
  const pack = await readPackJson(store, projectId);
  const index = await loadProjectIndex(store, projectId, pack);
  const lectures = iterLectures(pack);
  const refs: Array<{ ref: SessionRef; lecture: LectureRef; title: string }> = [];
  for (const lec of lectures) {
    refs.push({ ref: { kind: "notes", node: lec.nodePath }, lecture: lec, title: "教學筆記" });
    for (const pid of lec.problems) refs.push({ ref: { kind: "problem", node: lec.nodePath, pid }, lecture: lec, title: index.problemTitles.get(`${lec.nodePath}/${pid}`) ?? pid });
  }
  const sessions = await Promise.all(
    refs.map(async ({ ref, lecture, title }): Promise<SessionInfo> => {
      const idx = await readIndex(store, projectId, ref);
      const live = idx.attempts.filter((a) => !a.deleted);
      const attempts = await Promise.all(live.map(async (a) => ({ ...a, started: await store.exists(joinPath(attemptDir(projectId, ref, a.id), "meta.json")) })));
      return { ref, code: navKey(sessionTarget(ref)), title, lecture, attempts, deleted: idx.attempts.length - live.length };
    }),
  );
  return { id: projectId, pack, lectures, sessions, records: await loadRecords(store, projectId) };
}

export async function loadAllProjects(store: FileStore): Promise<ProjectData[]> {
  const out: ProjectData[] = [];
  for (const p of await listProjects(store)) {
    if (!p.pack) continue;
    try {
      out.push(await loadProjectData(store, p.id));
    } catch {
      /* 學習包讀不到（匯入未完成、檔案損壞）：略過 */
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 統計（程式算好，AI 只負責解讀）
// ---------------------------------------------------------------------------

const keyOf = (r: AssessmentRecord) => sessionKey({ kind: r.sessionKind, node: r.nodePath, pid: r.problemId });
const pad = (n: number) => String(n).padStart(2, "0");
export const md = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const days = (a: string, b: string) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86_400_000);
const round1 = (n: number) => Math.round(n * 10) / 10;

export function maxScore(r: AssessmentRecord): number {
  const sum = r.breakdown.reduce((s, b) => s + (Number.isFinite(b.max) ? b.max : 0), 0);
  return sum > 0 ? sum : 10;
}

export type SessionStatus = "未開始" | "進行中" | "已完成";

export function sessionStatus(s: SessionInfo, records: AssessmentRecord[]): { status: SessionStatus; latest?: number; assessed: number } {
  const key = sessionKey(s.ref);
  const own = records.filter((r) => keyOf(r) === key);
  if (own.length) return { status: "已完成", latest: own[own.length - 1].score, assessed: own.length };
  return { status: s.attempts.some((a) => a.started) ? "進行中" : "未開始", assessed: 0 };
}

/** 同一個 session 評分 2 次以上：第一次 → 最近一次的分數變化與間隔天數 */
export function progressRows(data: ProjectData): Array<{ code: string; name: string; first: number; last: number; n: number; days: number; max: number }> {
  const out = [];
  for (const s of data.sessions) {
    const key = sessionKey(s.ref);
    const own = data.records.filter((r) => keyOf(r) === key);
    if (own.length < 2) continue;
    const a = own[0];
    const b = own[own.length - 1];
    out.push({ code: s.code, name: sessionName(s), first: a.score, last: b.score, n: own.length, days: days(a.time, b.time), max: maxScore(b) });
  }
  return out;
}

export function sessionName(s: SessionInfo): string {
  return s.ref.kind === "notes" ? `${s.lecture.title}・教學筆記` : `${s.lecture.title}・${s.title}`;
}

/** 各章（含課程總覽）：完成的 session 數、最近分數的平均 */
export function chapterRows(data: ProjectData): Array<{ id: string; title: string; done: number; total: number; avg: number | null }> {
  const groups: Array<{ id: string; title: string }> = [{ id: "", title: data.pack.overview.title }, ...data.pack.chapters.map((c) => ({ id: c.id, title: c.title }))];
  return groups.map((g) => {
    const list = data.sessions.filter((s) => (s.lecture.chapterId ?? "") === g.id);
    const latest = list.map((s) => sessionStatus(s, data.records)).filter((x) => x.latest !== undefined);
    return {
      id: g.id,
      title: g.title,
      done: latest.length,
      total: list.length,
      avg: latest.length ? round1(latest.reduce((sum, x) => sum + x.latest!, 0) / latest.length) : null,
    };
  });
}

/** 每一刷最近一次的評分（學習習慣、學習時間用；同一刷評分多次只算一次） */
export function latestPerAttempt(records: AssessmentRecord[]): AssessmentRecord[] {
  const m = new Map<string, AssessmentRecord>();
  for (const r of records) m.set(`${keyOf(r)}@${r.attemptId}`, r);
  return [...m.values()].sort((a, b) => a.time.localeCompare(b.time));
}

interface Habits {
  attempts: number;
  modes: Record<string, number>;
  /** 前一半、後一半的刷平均每刷用幾次提示（💡＋✍️＋📖） */
  helpEarly: number | null;
  helpLate: number | null;
  ownRatio: number | null;
  pasteRatio: number | null;
  minutes: number;
  weeks: Array<{ week: string; minutes: number; attempts: number }>;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const helpOf = (r: AssessmentRecord) => {
  const m = (r.stats?.modes ?? {}) as Record<string, number>;
  return num(m.hint) + num(m.step) + num(m.reveal);
};

export function habits(records: AssessmentRecord[]): Habits {
  const list = latestPerAttempt(records);
  const modes: Record<string, number> = {};
  let own = 0;
  let paste = 0;
  let total = 0;
  let minutes = 0;
  const weeks = new Map<string, { minutes: number; attempts: number }>();
  for (const r of list) {
    for (const [k, v] of Object.entries((r.stats?.modes ?? {}) as Record<string, number>)) modes[k] = (modes[k] ?? 0) + num(v);
    own += num(r.stats?.studentChars);
    paste += num(r.stats?.pasteChars);
    total += num(r.stats?.studentChars) + num(r.stats?.agentChars) + num(r.stats?.pasteChars);
    const m = num(r.stats?.activeMinutes);
    minutes += m;
    const d = new Date(r.time);
    const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
    const w = weeks.get(ymd(monday)) ?? { minutes: 0, attempts: 0 };
    w.minutes += m;
    w.attempts++;
    weeks.set(ymd(monday), w);
  }
  const half = Math.floor(list.length / 2);
  const avg = (xs: AssessmentRecord[]) => (xs.length ? round1(xs.reduce((s, r) => s + helpOf(r), 0) / xs.length) : null);
  return {
    attempts: list.length,
    modes,
    helpEarly: list.length >= 4 ? avg(list.slice(0, half)) : null,
    helpLate: list.length >= 4 ? avg(list.slice(half)) : null,
    ownRatio: total ? Math.round((own / total) * 100) : null,
    pasteRatio: total ? Math.round((paste / total) * 100) : null,
    minutes,
    weeks: [...weeks.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([week, v]) => ({ week, ...v })),
  };
}


// ---------------------------------------------------------------------------
// 給總導師看的文字
// ---------------------------------------------------------------------------

/** 每次工具結果的字數上限：超過就截斷並註明 */
export function capText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n…（結果超過 ${limit} 字，後面省略了。需要的話縮小範圍再查，例如指定節點、時間，或分次讀取。）`;
}

export function projectsOverview(projects: ProjectData[], today = new Date()): string {
  if (!projects.length) return "目前沒有任何專案（學生還沒有匯入學習包）。";
  const rows = projects.map((p, i) => {
    const st = p.sessions.map((s) => sessionStatus(s, p.records));
    const notes = p.sessions.map((s, j) => ({ s, st: st[j] })).filter((x) => x.s.ref.kind === "notes");
    const probs = p.sessions.map((s, j) => ({ s, st: st[j] })).filter((x) => x.s.ref.kind === "problem");
    const started = (xs: typeof notes) => xs.filter((x) => x.st.status !== "未開始").length;
    const done = (xs: typeof notes) => xs.filter((x) => x.st.status === "已完成").length;
    const times = [...p.records.map((r) => r.time), ...p.sessions.flatMap((s) => s.attempts.filter((a) => a.started).map((a) => a.createdAt))].sort();
    const last = times[times.length - 1];
    return [
      `${i + 1}. ${p.pack.title}（專案 id：${p.id}；版本 ${p.pack.version}；對象：${p.pack.audience}）`,
      `   教學筆記：已開始 ${started(notes)}／${notes.length}，已完成（評分過）${done(notes)}；經典題目：已開始 ${started(probs)}／${probs.length}，已完成 ${done(probs)}`,
      `   評分 ${p.records.length} 次${last ? `；最近活動 ${md(last)}` : "；還沒有開始"}`,
    ].join("\n");
  });
  return `今天：${ymd(today)}\n專案（${projects.length} 個）：\n${rows.join("\n")}`;
}

export function progressText(data: ProjectData): string {
  const lines: string[] = [
    `專案：${data.pack.title}（id：${data.id}）`,
    "格式：節點代碼｜名稱｜狀態（最近分數、刷數）",
    `虛擬檔案系統：講義 /projects/${data.id}/course/<節點>/lecture.md；各刷 /projects/${data.id}/attempts/<節點>/notes/<刷名>/ 或 …/<節點>/problems/<題目>/<刷名>/（attempt.md、chat.md、attachments/、figures/）`,
  ];
  let chapter: string | undefined = "\u0000";
  for (const lec of data.lectures) {
    if (lec.chapterId !== chapter) {
      chapter = lec.chapterId;
      lines.push("", `## ${chapter ? (data.pack.chapters.find((c) => c.id === chapter)?.title ?? chapter) : data.pack.overview.title}`);
    }
    lines.push(`### ${lec.title}（講義 lecture:${lec.nodePath}）`);
    const own = data.sessions.filter((s) => s.lecture.nodePath === lec.nodePath);
    const idle: string[] = [];
    for (const s of own) {
      const st = sessionStatus(s, data.records);
      if (st.status === "未開始" && s.ref.kind === "problem") {
        idle.push(s.code.slice(s.code.lastIndexOf("/") + 1));
        continue;
      }
      const started = s.attempts.filter((a) => a.started).length;
      const detail = st.status === "已完成" ? `最近 ${st.latest} 分，評分 ${st.assessed} 次，${started} 刷` : st.status === "進行中" ? `${started} 刷，還沒評分` : "";
      lines.push(`- ${s.code}｜${s.ref.kind === "notes" ? "教學筆記" : s.title}｜${st.status}${detail ? `（${detail}${s.deleted ? `，另有 ${s.deleted} 刷已刪除` : ""}）` : ""}`);
    }
    if (idle.length) lines.push(`- 未開始的題目：${idle.join("、")}（代碼 problem:${lec.nodePath}/<題目>）`);
  }
  lines.push("", "各章摘要：", "| 章 | 已完成 | 最近分數平均 |", "|---|---|---|");
  for (const c of chapterRows(data)) lines.push(`| ${c.title} | ${c.done}／${c.total} | ${c.avg ?? "—"} |`);
  return lines.join("\n");
}

export interface ScoreFilter {
  /** 節點代碼或節點路徑前綴（例如 ch01、notes:ch01/s01） */
  node?: string;
  /** 只看這個日期之後（YYYY-MM-DD） */
  since?: string;
}

export function filterRecords(data: ProjectData, f: ScoreFilter): AssessmentRecord[] {
  let list = data.records;
  if (f.since) {
    const t = new Date(f.since);
    if (!Number.isNaN(t.getTime())) list = list.filter((r) => new Date(r.time) >= t);
  }
  const node = f.node?.trim();
  if (node) {
    const target = parseNavKey(node);
    const s = target ? sessionOfTarget(target) : null;
    if (s) list = list.filter((r) => keyOf(r) === sessionKey(s));
    else {
      const path = target && "node" in target ? target.node : node.replace(/^(lecture|chapter):/, "");
      list = list.filter((r) => r.nodePath === path || r.nodePath.startsWith(`${path}/`));
    }
  }
  return list;
}

export function scoresText(data: ProjectData, f: ScoreFilter = {}): string {
  const list = filterRecords(data, f);
  if (!list.length) return `${data.pack.title}：${f.node || f.since ? "這個範圍內" : ""}還沒有評分紀錄。`;
  const byKey = new Map(data.sessions.map((s) => [sessionKey(s.ref), s]));
  const lines = [`${data.pack.title} 的評分紀錄（${list.length} 筆，時間由舊到新）：`, "| 日期 | 節點代碼 | 名稱 | 刷 | 分數 | 細項 |", "|---|---|---|---|---|---|"];
  for (const r of list) {
    const s = byKey.get(keyOf(r));
    const items = r.breakdown.map((b) => `${b.label} ${b.score}/${b.max}`).join("、");
    lines.push(`| ${md(r.time)} | ${s?.code ?? keyOf(r)} | ${s ? sessionName(s) : r.nodePath} | ${r.attemptName}${s && !s.attempts.some((a) => a.id === r.attemptId) ? "（已刪除）" : ""} | ${r.score}/${maxScore(r)} | ${items} |`);
  }
  const notes = list
    .slice(-6)
    .map((r) => {
      const parts = [r.weaknesses.length && `弱點：${r.weaknesses.slice(0, 3).join("；")}`, r.strengths.length && `強項：${r.strengths.slice(0, 2).join("；")}`].filter(Boolean);
      return parts.length ? `- ${md(r.time)} ${byKey.get(keyOf(r))?.code ?? keyOf(r)}：${parts.join("　")}` : "";
    })
    .filter(Boolean);
  if (notes.length) lines.push("", "最近幾次評分的強項與弱點：", ...notes);

  const scoped: ProjectData = { ...data, records: list };
  const prog = progressRows(scoped);
  lines.push("", "進步（同一個 session 評分 2 次以上，第一次 → 最近一次）：");
  if (prog.length) for (const p of prog) lines.push(`- ${p.code} ${p.name}：${p.first} → ${p.last}（${p.last - p.first >= 0 ? "+" : ""}${p.last - p.first}，${p.n} 次評分，相隔 ${p.days} 天）`);
  else lines.push("- 還沒有評分 2 次以上的 session");

  lines.push("", "各章最近分數：");
  for (const c of chapterRows(scoped)) if (c.done) lines.push(`- ${c.title}：平均 ${c.avg}（${c.done} 個 session）`);

  const h = habits(list);
  lines.push("", `學習習慣（${h.attempts} 刷，每一刷取最近一次評分的統計）：`);
  const used = Object.entries(h.modes).filter(([, v]) => v > 0);
  lines.push(`- 用過的功能：${used.length ? used.map(([k, v]) => `${MODE_NAME[k] ?? k} ${v} 次`).join("、") : "（沒有）"}`);
  if (h.helpEarly !== null) lines.push(`- 求助（提示＋寫一步＋看詳解）平均每刷：前一半 ${h.helpEarly} 次 → 後一半 ${h.helpLate} 次`);
  if (h.ownRatio !== null) lines.push(`- 白板上自己寫的字數占 ${h.ownRatio}%，貼上 ${h.pasteRatio}%（其餘是 AI 寫的）`);
  lines.push(`- 學習時間（評分過的刷，依修改時間估算）：共 ${h.minutes} 分鐘`);
  for (const w of h.weeks) lines.push(`  - ${md(w.week)} 那一週：${w.minutes} 分鐘（${w.attempts} 刷）`);
  return lines.join("\n");
}

/** 找出要讀的那一刷：名稱（「第 2 刷」）、id，或不給 = 最近開始寫的那一刷 */
export function pickAttempt(s: SessionInfo, which?: string): (AttemptMeta & { started: boolean }) | undefined {
  const w = which?.trim();
  if (w && w !== "latest") return s.attempts.find((a) => a.id === w || a.name === w || a.name.replace(/\s/g, "") === w.replace(/\s/g, ""));
  const started = s.attempts.filter((a) => a.started);
  return started[started.length - 1] ?? s.attempts[s.attempts.length - 1];
}

/**
 * 某一刷給總導師讀的文字（虛擬檔案系統的 attempt.md，SPEC §12.8）。
 * full：列出所有口試與評分（否則只列最近 2 次）；withChat：附上 AI 對話（虛擬檔案系統放在另一個檔案 chat.md）；
 * base：這一刷在虛擬檔案系統裡的資料夾（附件、對話的路徑）。
 */
export async function attemptText(store: FileStore, data: ProjectData, code: string, which: string | undefined, full: boolean, withChat = full, base = ""): Promise<string> {
  const target = parseNavKey(code.trim());
  const ref = target ? sessionOfTarget(target) : null;
  const s = ref ? data.sessions.find((x) => sessionKey(x.ref) === sessionKey(ref)) : undefined;
  if (!s) return `錯誤：找不到節點代碼「${code}」。教學筆記用 notes:<節點>，題目用 problem:<節點>/<題目>；可以先用 get_progress 查。`;
  const list = s.attempts.map((a) => `${a.name}${a.started ? "" : "（沒寫）"}`).join("、");
  const att = pickAttempt(s, which ?? (target && "attempt" in target ? target.attempt : undefined));
  if (!att) return `${sessionName(s)}（${s.code}）還沒有任何一刷。`;
  const a = await loadAttempt(store, data.id, s.ref, att.id);
  const out: string[] = [`${sessionName(s)}（${s.code}）`, `各刷：${list || "（無）"}；這裡是「${att.name}」（建立於 ${md(att.createdAt)}）`];
  if (s.ref.kind === "problem") {
    try {
      const q = splitFrontMatter(await readText(store, packPath(data.id, `${s.ref.node}/problems/${s.ref.pid}/question.md`)));
      out.push("", "【題目】（參考答案與詳解不提供）", q.body.trim());
    } catch {
      /* 題目讀不到就略過 */
    }
  }
  const recs = data.records.filter((r) => r.attemptId === att.id && keyOf(r) === sessionKey(s.ref));
  out.push(...attemptDetails(a, recs, { full, withChat, base }));
  return out.join("\n");
}

/**
 * 一刷（或快速學習的一個筆記）給 AI 讀的內容（SPEC §12.8、§8.4.4）：白板（標出 AI 寫的、貼上的行）、紅筆、涵蓋度、
 * 口試、評分、附件清單；withChat 時附上 AI 對話（否則註明在 base/chat.md）。
 */
export function attemptDetails(a: Attempt, recs: AssessmentRecord[], opts: { full: boolean; withChat: boolean; base: string }): string[] {
  const { full, withChat, base } = opts;
  const out: string[] = [];
  // 白板：AI 寫的、貼上的行加上標記，方便判斷哪些是學生自己寫的
  const blame = blameCheckpoints(a.checkpoints);
  const lines = a.markdown.split("\n");
  const sameAsBlame = blame.length === lines.length && blame.every((b, i) => b.text === lines[i]);
  const tag = (i: number) => {
    if (!sameAsBlame) return "";
    const src = blame[i].source;
    return src === "agent" ? "〔AI〕" : NON_STUDENT_SOURCES.includes(src) ? "〔貼上〕" : "";
  };
  out.push("", "【白板】（〔AI〕是 AI 寫的、〔貼上〕是貼上的，其餘是學生寫的）");
  out.push(a.markdown.trim() ? lines.map((l, i) => `${i + 1}: ${tag(i)}${l}`).join("\n") : "（空白）");
  const marks = locateActive(a.annotations, a.markdown);
  if (marks.length) out.push("", "【紅筆】", ...marks.map((x) => `- ${markLine({ ...x.mark, line: x.loc.line })}`));
  const dismissed = a.annotations.marks.filter((m) => m.status === "dismissed").length;
  if (dismissed) out.push(`（學生略過了 ${dismissed} 個紅筆標記）`);
  if (a.coverage) out.push("", `【涵蓋度】（${md(a.coverage.time)}）`, coverageForPrompt(a.coverage));
  // 完整版列出所有口試與評分；精簡版只列最近 2 次並註明還有幾次（SPEC §12.8）
  const quizzes = a.quizzes.filter((q) => q.status !== "active");
  const shownQuizzes = full ? quizzes : quizzes.slice(-2);
  if (shownQuizzes.length < quizzes.length) out.push("", `（還有 ${quizzes.length - shownQuizzes.length} 次較早的口試沒有列出）`);
  for (const q of shownQuizzes) out.push("", `【口試】（${md(q.startedAt)}）`, quizForPrompt(q));
  const shownRecs = full ? recs : recs.slice(-2);
  if (shownRecs.length < recs.length) out.push("", `（還有 ${recs.length - shownRecs.length} 次較早的評分沒有列出）`);
  for (const r of shownRecs) {
    out.push("", `【評分】${md(r.time)}：${r.score}/${maxScore(r)}`, ...r.breakdown.map((b) => `- ${b.label} ${b.score}/${b.max}${b.note ? `：${b.note}` : ""}`));
    if (r.strengths.length) out.push(`強項：${r.strengths.join("；")}`);
    if (r.weaknesses.length) out.push(`弱點：${r.weaknesses.join("；")}`);
    if (r.suggestions.length) out.push(`建議：${r.suggestions.join("；")}`);
  }
  // 這一刷的對話附件（SPEC §12.8）：文件用 read、圖片與 PDF 的頁用 view
  const files = allAttachments(a.chat);
  if (files.length) out.push("", "【附件】（文件用 read、圖片與 PDF 的頁用 view）", attachmentList(files, files.length, `${base}/attachments`));
  const chat = a.chat.filter((m) => !m.error);
  if (withChat) out.push("", `【AI 對話】（${chat.length} 則）`, chatTranscript(a.chat, "家教"));
  else if (chat.length) out.push("", `（AI 對話共 ${chat.length} 則，在 ${base}/chat.md）`);
  return out;
}

/**
 * 快速學習的連結（SPEC §8.4.5）：#quick/<章節 id>（章節主頁）、#quick/<章節 id>/<筆記 id>（筆記）。
 * 不放在 #go/ 底下（第一輪複查：quick 是合法的學習包 id，#go/quick/project 原本是那個學習包的封面）
 */
export function parseQuickLink(href: string): { chapterId: string; noteId?: string } | null {
  const m = /^#quick\/([^/#?\s]+)(?:\/([^/#?\s]+))?\/?$/.exec(href.trim());
  if (!m) return null;
  const dec = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  return { chapterId: dec(m[1]), ...(m[2] ? { noteId: dec(m[2]) } : {}) };
}

// ---------------------------------------------------------------------------
// 對話裡的連結：[名稱](#go/<專案 id>/<節點代碼>)
// ---------------------------------------------------------------------------

export function parseGoLink(href: string): { projectId: string; code: string } | null {
  const m = /^#go\/([^/]+)\/(.+)$/.exec(href);
  if (!m) return null;
  let code = m[2];
  try {
    code = decodeURIComponent(code);
  } catch {
    /* 保留原樣 */
  }
  return parseNavKey(code) ? { projectId: decodeURIComponent(m[1]), code } : null;
}
