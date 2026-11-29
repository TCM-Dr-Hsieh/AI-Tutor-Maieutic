// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 匯出的範圍與資料夾名稱（SPEC §14.1、§14.2）。依左欄選取的節點決定匯出哪些 session：
 *
 *   <專案名>/
 *     00 課程總覽/教學筆記/第 1 刷/
 *     01 第 1 章 …/
 *       00 總論/教學筆記/第 1 刷/
 *       01 1-1 …/教學筆記/第 1 刷/
 *       01 1-1 …/經典題目/01 <題名>/第 1 刷/
 */
import type { NavTarget, ProjectIndex } from "../app/nav";
import type { PackJson } from "../pack/types";
import type { SessionRef } from "../session/types";

/** 檔名可用的文字：去掉 Windows 不允許的字元、結尾的點與空白，限制長度。 */
export function safeName(s: string, max = 60): string {
  const clean = s
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  const cut = [...clean].slice(0, max).join("").trim();
  return cut || "未命名";
}

const two = (n: number) => String(n).padStart(2, "0");

export interface ExportUnit {
  session: SessionRef;
  /** 從專案資料夾到 session 資料夾的各層名稱 */
  dirs: string[];
  /** 麵包屑（PDF 頁首用） */
  crumbs: string[];
}

interface LectureNode {
  node: string;
  dirs: string[];
  crumbs: string[];
  problems: string[];
}

function lectures(pack: PackJson): LectureNode[] {
  const out: LectureNode[] = [{ node: "overview", dirs: [safeName(`00 ${pack.overview.title}`)], crumbs: [pack.overview.title], problems: [] }];
  pack.chapters.forEach((c, ci) => {
    const chDir = safeName(`${two(ci + 1)} ${c.title}`);
    if (c.intro) out.push({ node: `${c.id}/intro`, dirs: [chDir, "00 總論"], crumbs: [c.title, c.intro.title], problems: [] });
    c.sections.forEach((s, si) => {
      const label = [s.number, s.title].filter(Boolean).join(" ");
      out.push({ node: `${c.id}/${s.id}`, dirs: [chDir, safeName(`${two(si + 1)} ${label}`)], crumbs: [c.title, label], problems: s.problems ?? [] });
    });
  });
  return out;
}

function unitsOf(l: LectureNode, index: ProjectIndex, only?: { notes?: boolean; pid?: string }): ExportUnit[] {
  const out: ExportUnit[] = [];
  if (!only || only.notes) out.push({ session: { kind: "notes", node: l.node }, dirs: [...l.dirs, "教學筆記"], crumbs: [...l.crumbs, "教學筆記"] });
  if (!only || only.pid !== undefined) {
    l.problems.forEach((pid, i) => {
      if (only?.pid && only.pid !== pid) return;
      const title = index.problemTitles.get(`${l.node}/${pid}`) ?? pid;
      out.push({ session: { kind: "problem", node: l.node, pid }, dirs: [...l.dirs, "經典題目", safeName(`${two(i + 1)} ${title}`)], crumbs: [...l.crumbs, "經典題目", title] });
    });
  }
  return out;
}

/** 依選取的節點列出要匯出的 session（還沒讀各刷）。 */
export function exportUnits(pack: PackJson, index: ProjectIndex, target: NavTarget): ExportUnit[] {
  const all = lectures(pack);
  const byNode = (node: string) => all.find((l) => l.node === node);
  switch (target.kind) {
    case "project":
      return all.flatMap((l) => unitsOf(l, index));
    case "chapter":
      return all.filter((l) => l.node.startsWith(`${target.chapterId}/`)).flatMap((l) => unitsOf(l, index));
    case "lecture":
    case "video": {
      const l = byNode(target.node);
      return l ? unitsOf(l, index) : [];
    }
    case "notes": {
      const l = byNode(target.node);
      return l ? unitsOf(l, index, { notes: true }) : [];
    }
    case "problems": {
      const l = byNode(target.node);
      return l ? unitsOf(l, index, { pid: "" }) : [];
    }
    case "problem": {
      const l = byNode(target.node);
      return l ? unitsOf(l, index, { pid: target.pid }) : [];
    }
  }
}

/** 匯出範圍的說明（對話框顯示）。 */
export function scopeLabel(pack: PackJson, target: NavTarget, index: ProjectIndex): string {
  const units = exportUnits(pack, index, target);
  if (target.kind === "project") return `整個專案「${pack.title}」`;
  const first = units[0];
  if (!first) return "（沒有可以匯出的內容）";
  if ((target.kind === "notes" || target.kind === "problem") && target.attempt) return `${first.crumbs.join(" › ")} 的這一刷`;
  if (target.kind === "notes" || target.kind === "problem") return `${first.crumbs.join(" › ")} 的每一刷`;
  if (target.kind === "chapter") return `${first.crumbs[0]}（整章）`;
  if (target.kind === "problems") return `${first.crumbs.slice(0, -1).join(" › ")}（所有題目）`;
  return `${first.crumbs.slice(0, 2).join(" › ")}（這一講的筆記與題目）`;
}
