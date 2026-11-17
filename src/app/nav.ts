/**
 * 導覽模型（SPEC §7）：左欄的專案樹、麵包屑、主畫面要顯示的頁面。
 *
 * 樹的結構：
 *   專案
 *     課程總覽（lecture）→ 教學影片、教學筆記
 *     第 N 章（chapter）
 *       章總論（lecture）→ 教學影片、教學筆記
 *       N-M 節（lecture）→ 教學影片、教學筆記、經典題目（題目…）
 */
import { t } from "../i18n";
import type { PackJson } from "../pack/types";

export type NavTarget =
  | { kind: "project" }
  | { kind: "chapter"; chapterId: string }
  | { kind: "lecture"; node: string }
  | { kind: "video"; node: string }
  | { kind: "notes"; node: string }
  | { kind: "problems"; node: string }
  | { kind: "problem"; node: string; pid: string };

export function navKey(target: NavTarget): string {
  switch (target.kind) {
    case "project":
      return "project";
    case "chapter":
      return `chapter:${target.chapterId}`;
    case "problem":
      return `problem:${target.node}/${target.pid}`;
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
  switch (kind) {
    case "chapter":
      return { kind, chapterId: rest };
    case "lecture":
    case "video":
    case "notes":
    case "problems":
      return { kind, node: rest };
    case "problem": {
      const j = rest.lastIndexOf("/");
      return j < 0 ? null : { kind, node: rest.slice(0, j), pid: rest.slice(j + 1) };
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

export interface TreeNode {
  key: string;
  label: string;
  icon?: string;
  target: NavTarget;
  children?: TreeNode[];
}

const chapterOf = (node: string): string | null => (node === "overview" ? null : node.split("/")[0]);

/** 對應的 lecture 節點：課程總覽、章總論、各節。 */
function lectureChildren(node: string, problems: string[], index: ProjectIndex): TreeNode[] {
  const out: TreeNode[] = [];
  if (index.videos.has(node)) out.push({ key: `video:${node}`, label: t("tree.video"), icon: "▶", target: { kind: "video", node } });
  out.push({ key: `notes:${node}`, label: t("tree.notes"), icon: "✎", target: { kind: "notes", node } });
  if (problems.length) {
    out.push({
      key: `problems:${node}`,
      label: t("tree.problems", { n: problems.length }),
      icon: "✍",
      target: { kind: "problems", node },
      children: problems.map((pid, i) => ({
        key: `problem:${node}/${pid}`,
        label: `${i + 1}. ${index.problemTitles.get(`${node}/${pid}`) ?? pid}`,
        target: { kind: "problem", node, pid },
      })),
    });
  }
  return out;
}

export function buildTree(pack: PackJson, index: ProjectIndex): TreeNode[] {
  const tree: TreeNode[] = [
    { key: "lecture:overview", label: pack.overview.title, icon: "◎", target: { kind: "lecture", node: "overview" }, children: lectureChildren("overview", [], index) },
  ];
  for (const c of pack.chapters) {
    const children: TreeNode[] = [];
    if (c.intro) {
      const node = `${c.id}/intro`;
      children.push({ key: `lecture:${node}`, label: c.intro.title, icon: "◇", target: { kind: "lecture", node }, children: lectureChildren(node, [], index) });
    }
    for (const s of c.sections) {
      const node = `${c.id}/${s.id}`;
      const label = [s.number, s.title].filter(Boolean).join(" ");
      children.push({ key: `lecture:${node}`, label, target: { kind: "lecture", node }, children: lectureChildren(node, s.problems ?? [], index) });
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
    case "notes":
    case "problems": {
      const ch = chapterOf(target.node);
      return [...(ch ? [`chapter:${ch}`] : []), `lecture:${target.node}`];
    }
    case "problem": {
      const ch = chapterOf(target.node);
      return [...(ch ? [`chapter:${ch}`] : []), `lecture:${target.node}`, `problems:${target.node}`];
    }
  }
}

export interface Crumb {
  label: string;
  target: NavTarget;
}

/** 麵包屑：專案 › 章 › 節 › 頁面。 */
export function breadcrumb(pack: PackJson, target: NavTarget, index: ProjectIndex): Crumb[] {
  const out: Crumb[] = [{ label: pack.title, target: { kind: "project" } }];
  if (target.kind === "project") return out;
  const chId = target.kind === "chapter" ? target.chapterId : chapterOf(target.node);
  const chapter = chId ? pack.chapters.find((c) => c.id === chId) : undefined;
  if (chapter) out.push({ label: chapter.title, target: { kind: "chapter", chapterId: chapter.id } });
  if (target.kind === "chapter") return out;
  const node = target.node;
  out.push({ label: lectureTitle(pack, node), target: { kind: "lecture", node } });
  if (target.kind === "video") out.push({ label: t("tree.video"), target });
  if (target.kind === "notes") out.push({ label: t("tree.notes"), target });
  if (target.kind === "problems" || target.kind === "problem") {
    const n = sectionOf(pack, node)?.problems?.length ?? 0;
    out.push({ label: t("tree.problems", { n }), target: { kind: "problems", node } });
  }
  if (target.kind === "problem") out.push({ label: index.problemTitles.get(`${node}/${target.pid}`) ?? target.pid, target });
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
