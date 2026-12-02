// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 匯出的範圍與資料夾名稱（SPEC §14.1、§14.2）。依左欄選取的節點決定匯出哪些 session：
 *
 *   <專案名>/
 *     00 課程總覽/教學筆記/第 1 刷.md、第 1 刷.assets/
 *     01 第 1 章 …/
 *       00 總論/教學筆記/第 1 刷.md …
 *       01 1-1 …/教學筆記/第 1 刷.md …
 *       01 1-1 …/經典題目/01 <題名>/第 1 刷.md …
 *
 * 最外層的資料夾是選取的節點（2026-12-02 使用者定案）：只建它底下的層，例如只匯出某一題時是
 * 「01 <題名>/第 1 刷.md」，上面的專案、章、節不建。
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
  /** 從最外層的資料夾（選取的節點）到 session 資料夾的各層名稱 */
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

/** 依選取的節點列出要匯出的 session（還沒讀各刷）；dirs 從選取的節點底下算起（selectedDirs 那幾層不建） */
export function exportUnits(pack: PackJson, index: ProjectIndex, target: NavTarget): ExportUnit[] {
  const depth = selectedDirs(pack, index, target)?.length ?? 0;
  return unitsUnder(pack, index, target).map((u) => ({ ...u, dirs: u.dirs.slice(depth) }));
}

/** 選取的節點本身在整個專案匯出時的資料夾（各層名稱）；整個專案、找不到的節點是 null */
function selectedDirs(pack: PackJson, index: ProjectIndex, target: NavTarget): string[] | null {
  if (target.kind === "project") return null;
  if (target.kind === "chapter") {
    const ci = pack.chapters.findIndex((c) => c.id === target.chapterId);
    return ci < 0 ? null : [safeName(`${two(ci + 1)} ${pack.chapters[ci].title}`)];
  }
  const l = lectures(pack).find((x) => x.node === target.node);
  if (!l) return null;
  if (target.kind === "lecture" || target.kind === "video") return l.dirs;
  if (target.kind === "notes") return [...l.dirs, "教學筆記"];
  if (target.kind === "problems") return [...l.dirs, "經典題目"];
  const unit = unitsOf(l, index, { pid: target.pid }).find((u) => u.session.kind === "problem");
  return unit ? unit.dirs : null;
}

/** 已移除的節點的資料夾名稱：匯出整個專案時在「已移除的節點/」底下；單獨匯出時是最外層的資料夾（SPEC §14.1） */
export function orphanFolder(label: string): string {
  return safeName(label.replace(/\//g, "-"));
}

/** 通用的資料夾名稱：單獨當最外層時看不出是哪裡的，前面要加上一層的名稱 */
const GENERIC = new Set(["教學筆記", "經典題目", "00 總論"]);

/**
 * Markdown 最外層的資料夾名稱（SPEC §14.1）：選取的節點在整個專案匯出時的資料夾名稱；
 * 是「教學筆記」「經典題目」「00 總論」這種通用的名稱時，前面加上一層，直到有一層不是通用的
 * （「01 1-1 正負數的意義 - 教學筆記」）。整個專案是專案名。
 */
export function exportRootName(pack: PackJson, index: ProjectIndex, target: NavTarget): string {
  const dirs = selectedDirs(pack, index, target);
  if (!dirs?.length) return safeName(pack.title, 80);
  let from = dirs.length - 1;
  while (from > 0 && GENERIC.has(dirs[from])) from--;
  return safeName(dirs.slice(from).join(" - "), 80);
}

function unitsUnder(pack: PackJson, index: ProjectIndex, target: NavTarget): ExportUnit[] {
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
