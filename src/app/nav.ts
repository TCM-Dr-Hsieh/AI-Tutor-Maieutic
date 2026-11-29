// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 導覽模型（SPEC §7）：左欄的專案樹、麵包屑、主畫面要顯示的頁面。
 *
 * 樹的結構：
 *   專案
 *     課程總覽（lecture）→ 教學影片、教學筆記
 *     第 N 章（chapter）
 *       章總論（lecture）→ 教學影片、教學筆記
 *       N-M 節（lecture）→ 教學影片、教學筆記、經典題目（題目…）
 *
 * 教學筆記與每一題是 session；選到的 session 底下展開它的各刷（第 1 刷、第 2 刷…、＋ 新的一刷）。
 */
import { t } from "../i18n";
import type { PackJson } from "../pack/types";
import { sessionKey, type AttemptMeta, type SessionRef } from "../session/types";

export type NavTarget =
  | { kind: "project" }
  | { kind: "chapter"; chapterId: string }
  | { kind: "lecture"; node: string }
  | { kind: "video"; node: string }
  | { kind: "notes"; node: string; attempt?: string }
  | { kind: "problems"; node: string }
  | { kind: "problem"; node: string; pid: string; attempt?: string };

/** 「@刷 id」：刷的 id 只有英數字，不會出現 @ 與 /。 */
const at = (attempt?: string) => (attempt ? `@${attempt}` : "");

export function navKey(target: NavTarget): string {
  switch (target.kind) {
    case "project":
      return "project";
    case "chapter":
      return `chapter:${target.chapterId}`;
    case "problem":
      return `problem:${target.node}/${target.pid}${at(target.attempt)}`;
    case "notes":
      return `notes:${target.node}${at(target.attempt)}`;
    default:
      return `${target.kind}:${target.node}`;
  }
}

export function parseNavKey(key: string): NavTarget | null {
  if (key === "project") return { kind: "project" };
  const i = key.indexOf(":");
  if (i < 0) return null;
  const kind = key.slice(0, i);
  const rest = key.slice(i + 1);
  if (!rest) return null;
  const a = rest.indexOf("@");
  const path = a < 0 ? rest : rest.slice(0, a);
  const attempt = a < 0 ? undefined : rest.slice(a + 1) || undefined;
  switch (kind) {
    case "chapter":
      return { kind, chapterId: rest };
    case "lecture":
    case "video":
    case "problems":
      return { kind, node: rest };
    case "notes":
      return attempt ? { kind, node: path, attempt } : { kind, node: path };
    case "problem": {
      const j = path.lastIndexOf("/");
      if (j < 0) return null;
      const node = path.slice(0, j);
      const pid = path.slice(j + 1);
      return attempt ? { kind, node, pid, attempt } : { kind, node, pid };
    }
    default:
      return null;
  }
}

/** 專案內容的索引（需要讀檔才知道的資訊）：哪些 lecture 有影片、題目標題。 */
export interface ProjectIndex {
  videos: Set<string>;
  problemTitles: Map<string, string>;
}

/** 目標所在的 session（教學筆記或某一題）；不是 session 時回傳 null。 */
export function sessionOfTarget(target: NavTarget): SessionRef | null {
  if (target.kind === "notes") return { kind: "notes", node: target.node };
  if (target.kind === "problem") return { kind: "problem", node: target.node, pid: target.pid };
  return null;
}

/** session 的導覽目標（attempt 不給 = session 本身，打開時自動選上次的那一刷）。 */
export function sessionTarget(s: SessionRef, attempt?: string): NavTarget {
  const base: NavTarget = s.kind === "notes" ? { kind: "notes", node: s.node } : { kind: "problem", node: s.node, pid: s.pid! };
  return attempt ? { ...base, attempt } : base;
}

export interface TreeNode {
  key: string;
  label: string;
  icon?: string;
  /** 右側的小標籤，例如「已完成(8)」 */
  badge?: string;
  target: NavTarget;
  children?: TreeNode[];
  /** 這一列是某一刷：可以改名、刪除 */
  attempt?: { session: SessionRef; id: string; name: string };
  /** 這一列是「＋ 新的一刷」 */
  newAttempt?: SessionRef;
}

/** 樹上需要額外讀檔才知道的資訊：各 session 最近一次的分數、目前選取的 session 的各刷。 */
export interface TreeExtras {
  scores?: { byAttempt: Map<string, number>; bySession: Map<string, number> };
  attempts?: { session: SessionRef; list: AttemptMeta[] };
}

const doneBadge = (n: number | undefined) => (n === undefined ? undefined : t("tree.done", { n }));

/** session 節點：分數標籤，以及選到時展開的各刷。 */
function sessionNode(s: SessionRef, base: Omit<TreeNode, "target" | "key">, extras: TreeExtras): TreeNode {
  const target = sessionTarget(s);
  const key = navKey(target);
  const sk = sessionKey(s);
  const node: TreeNode = { ...base, key, target, badge: doneBadge(extras.scores?.bySession.get(sk)) };
  if (extras.attempts && sessionKey(extras.attempts.session) === sk) {
    node.children = [
      ...extras.attempts.list.map((a) => ({
        key: navKey(sessionTarget(s, a.id)),
        label: a.name,
        badge: doneBadge(extras.scores?.byAttempt.get(`${sk}@${a.id}`)),
        target: sessionTarget(s, a.id),
        attempt: { session: s, id: a.id, name: a.name },
      })),
      { key: `${key}@+`, label: t("tree.newAttempt"), target, newAttempt: s },
    ];
  }
  return node;
}

const chapterOf = (node: string): string | null => (node === "overview" ? null : node.split("/")[0]);

/** 對應的 lecture 節點：課程總覽、章總論、各節。 */
function lectureChildren(node: string, problems: string[], index: ProjectIndex, extras: TreeExtras): TreeNode[] {
  const out: TreeNode[] = [];
  if (index.videos.has(node)) out.push({ key: `video:${node}`, label: t("tree.video"), icon: "▶", target: { kind: "video", node } });
  out.push(sessionNode({ kind: "notes", node }, { label: t("tree.notes"), icon: "✎" }, extras));
  if (problems.length) {
    out.push({
      key: `problems:${node}`,
      label: t("tree.problems", { n: problems.length }),
      icon: "✍",
      target: { kind: "problems", node },
      children: problems.map((pid, i) =>
        sessionNode({ kind: "problem", node, pid }, { label: `${i + 1}. ${index.problemTitles.get(`${node}/${pid}`) ?? pid}` }, extras),
      ),
    });
  }
  return out;
}

export function buildTree(pack: PackJson, index: ProjectIndex, extras: TreeExtras = {}): TreeNode[] {
  const tree: TreeNode[] = [
    {
      key: "lecture:overview",
      label: pack.overview.title,
      icon: "◎",
      target: { kind: "lecture", node: "overview" },
      children: lectureChildren("overview", [], index, extras),
    },
  ];
  for (const c of pack.chapters) {
    const children: TreeNode[] = [];
    if (c.intro) {
      const node = `${c.id}/intro`;
      children.push({ key: `lecture:${node}`, label: c.intro.title, icon: "◇", target: { kind: "lecture", node }, children: lectureChildren(node, [], index, extras) });
    }
    for (const s of c.sections) {
      const node = `${c.id}/${s.id}`;
      const label = [s.number, s.title].filter(Boolean).join(" ");
      children.push({ key: `lecture:${node}`, label, target: { kind: "lecture", node }, children: lectureChildren(node, s.problems ?? [], index, extras) });
    }
    tree.push({ key: `chapter:${c.id}`, label: c.title, target: { kind: "chapter", chapterId: c.id }, children });
  }
  return tree;
}

/** 從樹根到目標（不含目標本身）經過的節點：自動展開用。 */
export function ancestorKeys(target: NavTarget): string[] {
  switch (target.kind) {
    case "project":
    case "chapter":
      return [];
    case "lecture": {
      const ch = chapterOf(target.node);
      return ch ? [`chapter:${ch}`] : [];
    }
    case "video":
    case "problems": {
      const ch = chapterOf(target.node);
      return [...(ch ? [`chapter:${ch}`] : []), `lecture:${target.node}`];
    }
    case "notes": {
      const ch = chapterOf(target.node);
      const own = target.attempt ? [`notes:${target.node}`] : [];
      return [...(ch ? [`chapter:${ch}`] : []), `lecture:${target.node}`, ...own];
    }
    case "problem": {
      const ch = chapterOf(target.node);
      const own = target.attempt ? [`problem:${target.node}/${target.pid}`] : [];
      return [...(ch ? [`chapter:${ch}`] : []), `lecture:${target.node}`, `problems:${target.node}`, ...own];
    }
  }
}

export interface Crumb {
  label: string;
  target: NavTarget;
}

/** 麵包屑：專案 › 章 › 節 › 頁面（› 刷）。 */
export function breadcrumb(pack: PackJson, target: NavTarget, index: ProjectIndex, attemptName?: string): Crumb[] {
  const out: Crumb[] = [{ label: pack.title, target: { kind: "project" } }];
  if (target.kind === "project") return out;
  const chId = target.kind === "chapter" ? target.chapterId : chapterOf(target.node);
  const chapter = chId ? pack.chapters.find((c) => c.id === chId) : undefined;
  if (chapter) out.push({ label: chapter.title, target: { kind: "chapter", chapterId: chapter.id } });
  if (target.kind === "chapter") return out;
  const node = target.node;
  out.push({ label: lectureTitle(pack, node), target: { kind: "lecture", node } });
  if (target.kind === "video") out.push({ label: t("tree.video"), target });
  if (target.kind === "notes") out.push({ label: t("tree.notes"), target: { kind: "notes", node } });
  if (target.kind === "problems" || target.kind === "problem") {
    const n = sectionOf(pack, node)?.problems?.length ?? 0;
    out.push({ label: t("tree.problems", { n }), target: { kind: "problems", node } });
  }
  if (target.kind === "problem") out.push({ label: index.problemTitles.get(`${node}/${target.pid}`) ?? target.pid, target: { kind: "problem", node, pid: target.pid } });
  if ((target.kind === "notes" || target.kind === "problem") && target.attempt) out.push({ label: attemptName ?? "…", target });
  return out;
}

export function sectionOf(pack: PackJson, node: string) {
  const [chId, secId] = node.split("/");
  return pack.chapters.find((c) => c.id === chId)?.sections.find((s) => s.id === secId);
}

export function lectureTitle(pack: PackJson, node: string): string {
  if (node === "overview") return pack.overview.title;
  const [chId, secId] = node.split("/");
  const ch = pack.chapters.find((c) => c.id === chId);
  if (!ch) return node;
  if (secId === "intro") return ch.intro?.title ?? node;
  const s = ch.sections.find((x) => x.id === secId);
  return s ? [s.number, s.title].filter(Boolean).join(" ") : node;
}

/** 目標是否存在於這個學習包（學習包更新後，舊的位置可能已經不見）。 */
export function targetExists(pack: PackJson, target: NavTarget): boolean {
  switch (target.kind) {
    case "project":
      return true;
    case "chapter":
      return pack.chapters.some((c) => c.id === target.chapterId);
    case "problems":
      return !!sectionOf(pack, target.node)?.problems?.length;
    case "problem":
      return !!sectionOf(pack, target.node)?.problems?.includes(target.pid);
    default: {
      if (target.node === "overview") return true;
      const [chId, secId] = target.node.split("/");
      const ch = pack.chapters.find((c) => c.id === chId);
      if (!ch) return false;
      return secId === "intro" ? !!ch.intro : ch.sections.some((s) => s.id === secId);
    }
  }
}
