// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 左欄：學習總導師（對話清單、學習者畫像）、快速學習（章節與筆記）、我的專案（目前的專案底下展開章節樹）、匯入學習包、設定。 */
import { useState } from "react";
import { t } from "../i18n";
import type { ConversationMeta } from "../mentor/store";
import type { ChapterMeta, QuickNoteMeta } from "../quick/store";
import type { OrphanSession } from "../session/orphans";
import type { AttemptMeta } from "../session/types";
import type { ProjectInfo } from "../projects/projects";
import type { SessionRef } from "../session/types";
import type { NavTarget, TreeNode } from "./nav";
import ProjectTree from "./ProjectTree";

/** 收起章節樹的專案（記在這台裝置） */
const FOLD_KEY = "wb.sideFolded.v1";

export function loadFolded(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(FOLD_KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function saveFolded(s: Set<string>): void {
  try {
    localStorage.setItem(FOLD_KEY, JSON.stringify([...s]));
  } catch {
    /* 存不了：這次有效 */
  }
}

/** 左欄的學習總導師：active 是目前開著的對話 id 或 "profile"；null = 沒有開著（清單收起） */
export interface SidebarMentor {
  active: string | null;
  conversations: ConversationMeta[];
  onOpen(): void;
  onProfile(): void;
  onSelect(id: string): void;
  onNew(): void;
  onRename(id: string, name: string): void;
  onDelete(id: string, name: string): void;
}

/** 只顯示最近幾個對話，其餘收在「顯示全部」 */
const RECENT = 5;

function MentorSection({ m, locked }: { m: SidebarMentor; locked?: boolean }) {
  const [all, setAll] = useState(false);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const open = m.active !== null;
  const shown = all ? m.conversations : m.conversations.slice(0, RECENT);
  // 正在看的對話一定要列出來
  const current = m.conversations.find((c) => c.id === m.active);
  if (current && !shown.includes(current)) shown.push(current);
  return (
    <section className="mentor-side">
      <button type="button" className={`side-btn mentor-btn ${open ? "on" : ""}`} disabled={locked && !open} onClick={m.onOpen}>
        {t("side.tutor")}
      </button>
      {open && (
        <ul className="tree mentor-list">
          <li>
            <div className={`tree-row ${m.active === "profile" ? "on" : ""}`}>
              <button type="button" className="tree-label" disabled={locked} onClick={m.onProfile}>
                <span className="tree-text">{t("side.profile")}</span>
              </button>
            </div>
          </li>
          {shown.map((c) => (
            <li key={c.id}>
              <div className={`tree-row tree-attempt ${c.id === m.active ? "on" : ""}`}>
                {editing?.id === c.id ? (
                  <input
                    className="tree-rename"
                    autoFocus
                    value={editing.name}
                    maxLength={40}
                    aria-label={t("tree.renameLabel")}
                    onChange={(e) => setEditing({ id: c.id, name: e.target.value })}
                    onBlur={() => {
                      if (editing.name.trim() && editing.name.trim() !== c.name) m.onRename(c.id, editing.name);
                      setEditing(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
                      if (e.key === "Escape") setEditing(null);
                    }}
                  />
                ) : (
                  <button type="button" className="tree-label" disabled={locked && c.id !== m.active} onClick={() => m.onSelect(c.id)} title={c.name}>
                    <span className="tree-dot" />
                    <span className="tree-text">{c.name}</span>
                  </button>
                )}
                {editing?.id !== c.id && (
                  <span className="tree-actions">
                    <button type="button" className="icon-btn small" title={locked ? t("tree.locked") : t("tree.rename")} aria-label={`${t("tree.rename")}：${c.name}`} disabled={locked} onClick={() => setEditing({ id: c.id, name: c.name })}>
                      ✎
                    </button>
                    <button type="button" className="icon-btn small" title={t("tree.delete")} aria-label={`${t("tree.delete")}：${c.name}`} disabled={locked} onClick={() => m.onDelete(c.id, c.name)}>
                      🗑
                    </button>
                  </span>
                )}
              </div>
            </li>
          ))}
          {m.conversations.length > RECENT && (
            <li>
              <div className="tree-row">
                <button type="button" className="tree-label tree-new" onClick={() => setAll(!all)}>
                  <span className="tree-text">{all ? t("side.showLess") : t("side.showAll", { n: m.conversations.length })}</span>
                </button>
              </div>
            </li>
          )}
          <li>
            <div className="tree-row">
              <button type="button" className="tree-label tree-new" disabled={locked} onClick={m.onNew}>
                <span className="tree-text">{t("side.newConversation")}</span>
              </button>
            </div>
          </li>
        </ul>
      )}
    </section>
  );
}

/** 快速學習開著的畫面（SPEC §8.4.1）：首頁、章節主頁、某個筆記 */
export type QuickTarget = { kind: "home" } | { kind: "chapter"; id: string } | { kind: "note"; chapterId: string; noteId: string };

/** 左欄的快速學習：active 是開著的畫面；null = 沒有開著（清單收起） */
export interface SidebarQuick {
  active: QuickTarget | null;
  chapters: ChapterMeta[];
  /** 目前章節的筆記（還沒讀到時 null） */
  notes: { chapterId: string; list: QuickNoteMeta[] } | null;
  /** 筆記 id → 最近一次的分數 */
  scores: Map<string, number>;
  onOpen(): void;
  onChapter(id: string): void;
  onNote(chapterId: string, noteId: string): void;
  onNewChapter(): void;
  onNewNote(chapterId: string): void;
  onRenameChapter(id: string, name: string): void;
  onDeleteChapter(id: string, name: string): void;
  onRenameNote(chapterId: string, id: string, name: string): void;
  onDeleteNote(chapterId: string, id: string, name: string): void;
}

/** 左欄的一列：名稱（點了打開）、✎ 改名（就地編輯）、🗑 刪除 */
function EditableRow(props: {
  name: string;
  on: boolean;
  locked?: boolean;
  className?: string;
  indent?: number;
  icon?: string;
  dot?: boolean;
  badge?: string;
  renameLabel: string;
  deleteLabel: string;
  onOpen(): void;
  onRename(name: string): void;
  onDelete(): void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <div className={`tree-row ${props.className ?? ""} ${props.on ? "on" : ""}`} style={props.indent ? { paddingLeft: props.indent } : undefined}>
      {editing !== null ? (
        <input
          className="tree-rename"
          autoFocus
          value={editing}
          maxLength={40}
          aria-label={props.renameLabel}
          onChange={(e) => setEditing(e.target.value)}
          onBlur={() => {
            if (editing.trim() && editing.trim() !== props.name) props.onRename(editing);
            setEditing(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") setEditing(null);
          }}
        />
      ) : (
        <button type="button" className="tree-label" disabled={props.locked && !props.on} onClick={props.onOpen} title={props.locked && !props.on ? t("tree.locked") : props.name}>
          {props.icon && <span className="tree-icon">{props.icon}</span>}
          {props.dot && <span className="tree-dot" />}
          <span className="tree-text">{props.name}</span>
          {props.badge && <span className="tree-badge">{props.badge}</span>}
        </button>
      )}
      {editing === null && (
        <span className="tree-actions">
          <button type="button" className="icon-btn small" title={props.locked ? t("tree.locked") : t("tree.rename")} aria-label={`${t("tree.rename")}：${props.name}`} disabled={props.locked} onClick={() => setEditing(props.name)}>
            ✎
          </button>
          <button type="button" className="icon-btn small" title={props.deleteLabel} aria-label={`${props.deleteLabel}：${props.name}`} disabled={props.locked} onClick={props.onDelete}>
            🗑
          </button>
        </span>
      )}
    </div>
  );
}

function QuickSection({ q, locked }: { q: SidebarQuick; locked?: boolean }) {
  const open = q.active !== null;
  const currentChapter = q.active?.kind === "chapter" ? q.active.id : q.active?.kind === "note" ? q.active.chapterId : null;
  const currentNote = q.active?.kind === "note" ? q.active.noteId : null;
  return (
    <section className="mentor-side quick-side">
      <button type="button" className={`side-btn mentor-btn ${open ? "on" : ""}`} disabled={locked && !open} onClick={q.onOpen}>
        {t("quick.side")}
      </button>
      {open && (
        <ul className="tree mentor-list quick-list">
          {q.chapters.map((c) => {
            const expanded = c.id === currentChapter;
            const notes = expanded && q.notes?.chapterId === c.id ? q.notes.list : null;
            return (
              <li key={c.id}>
                <EditableRow
                  name={c.name}
                  on={q.active?.kind === "chapter" && q.active.id === c.id}
                  locked={locked}
                  icon={expanded ? "▾" : "▸"}
                  renameLabel={t("quick.renameChapterLabel")}
                  deleteLabel={t("quick.deleteChapter")}
                  onOpen={() => q.onChapter(c.id)}
                  onRename={(name) => q.onRenameChapter(c.id, name)}
                  onDelete={() => q.onDeleteChapter(c.id, c.name)}
                />
                {expanded && (
                  <ul>
                    {(notes ?? []).map((n) => {
                      const score = q.scores.get(n.id);
                      return (
                        <li key={n.id}>
                          <EditableRow
                            name={n.name}
                            on={n.id === currentNote}
                            locked={locked}
                            className="tree-attempt"
                            indent={22}
                            dot
                            badge={score !== undefined ? t("tree.done", { n: score }) : undefined}
                            renameLabel={t("quick.renameNoteLabel")}
                            deleteLabel={t("quick.deleteNote")}
                            onOpen={() => q.onNote(c.id, n.id)}
                            onRename={(name) => q.onRenameNote(c.id, n.id, name)}
                            onDelete={() => q.onDeleteNote(c.id, n.id, n.name)}
                          />
                        </li>
                      );
                    })}
                    <li>
                      <div className="tree-row" style={{ paddingLeft: 22 }}>
                        <button type="button" className="tree-label tree-new" disabled={locked || !notes} onClick={() => q.onNewNote(c.id)}>
                          <span className="tree-text">{t("quick.newNote")}</span>
                        </button>
                      </div>
                    </li>
                  </ul>
                )}
              </li>
            );
          })}
          <li>
            <div className="tree-row">
              <button type="button" className="tree-label tree-new" disabled={locked} onClick={q.onNewChapter}>
                <span className="tree-text">{t("quick.newChapter")}</span>
              </button>
            </div>
          </li>
        </ul>
      )}
    </section>
  );
}

/** 已移除的節點：學習包更新後不在了的節點，紀錄保留在這裡（唯讀） */
function OrphanSection({ o, locked }: { o: NonNullable<Parameters<typeof AppSidebar>[0]["orphans"]>; locked?: boolean }) {
  const [open, setOpen] = useState(!!o.active);
  const n = o.list.reduce((s, x) => s + x.attempts.length, 0);
  return (
    <div className="orphan-side">
      <button type="button" className="tree-label orphan-toggle" onClick={() => setOpen(!open)} title={t("orphan.tip")}>
        {open ? "▾" : "▸"} 🗂 {t("orphan.title", { n })}
      </button>
      {open && (
        <ul className="tree">
          {o.list.map((s) => (
            <li key={s.label}>
              <div className="tree-row orphan-session">
                <span className="tree-text">{s.label}</span>
              </div>
              <ul>
                {s.attempts.map((a) => {
                  const key = `${s.label}@${a.id}`;
                  return (
                    <li key={a.id}>
                      <div className={`tree-row tree-attempt ${o.active === key ? "on" : ""}`} style={{ paddingLeft: 16 }}>
                        <button type="button" className="tree-label" disabled={locked} onClick={() => o.onSelect(s, a)}>
                          <span className="tree-dot" />
                          <span className="tree-text">{a.name}</span>
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function AppSidebar(props: {
  projects: ProjectInfo[];
  currentId: string | null;
  tree: TreeNode[] | null;
  selectedKey: string;
  expanded: Set<string>;
  /** AI 家教工作中：不能切換 */
  locked?: boolean;
  onToggle(key: string): void;
  onNavigate(target: NavTarget): void;
  onSelectProject(id: string): void;
  onNewAttempt(session: SessionRef): void;
  onRenameAttempt(session: SessionRef, id: string, name: string): void;
  onDeleteAttempt(session: SessionRef, id: string, name: string): void;
  /** 刪除學習包（含所有學習紀錄）：跳出確認視窗 */
  onDeleteProject(p: ProjectInfo): void;
  onImport(): void;
  onSettings(): void;
  /** 匯出目前選取的範圍（沒有開啟專案時不顯示） */
  onExport?(): void;
  onHome(): void;
  /** 窄螢幕的抽屜模式：關閉抽屜 */
  onClose?(): void;
  /** 收起左欄（寬螢幕） */
  onCollapse?(): void;
  /** 已移除的節點（學習包更新後不在了的節點的紀錄）；active 是目前開著的那一刷 */
  orphans?: { list: OrphanSession[]; active?: string; onSelect(o: OrphanSession, a: AttemptMeta): void };
  mentor: SidebarMentor;
  quick?: SidebarQuick;
}) {
  const [folded, setFolded] = useState(loadFolded);
  const toggleFold = (id: string) =>
    setFolded((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      saveFolded(next);
      return next;
    });
  return (
    <nav className="sidebar" aria-label="選單">
      <div className="brand">
        <button type="button" className="brand-btn" onClick={props.onHome}>
          <span className="brand-mark">◆</span>
          <span>
            <span className="brand-title">{t("app.name")}</span>
            <span className="brand-sub">{t("app.tagline")}</span>
          </span>
        </button>
        {props.onCollapse && (
          <button type="button" className="icon-btn side-collapse" onClick={props.onCollapse} title="收起左欄（把空間留給白板）" aria-label="收起左欄">
            «
          </button>
        )}
        {props.onClose && (
          <button type="button" className="icon-btn drawer-close" onClick={props.onClose} aria-label={t("common.close")}>
            ✕
          </button>
        )}
      </div>

      <MentorSection m={props.mentor} locked={props.locked} />

      {props.quick && <QuickSection q={props.quick} locked={props.locked} />}

      <section>
        <h4>{t("side.projects")}</h4>
        {props.projects.length === 0 && <p className="muted small side-empty">{t("side.noProjects")}</p>}
        <ul className="project-list">
          {props.projects.map((p) => {
            const current = p.id === props.currentId;
            const title = p.pack?.title ?? p.id;
            // 只有目前的專案會展開章節樹：可以收起成一行（記在這台裝置）
            const open = current && !folded.has(p.id);
            return (
              <li key={p.id} className={current ? "on" : ""}>
                <div className="project-row">
                  {current ? (
                    <button type="button" className="project-fold" aria-expanded={open} aria-label={open ? "收起章節" : "展開章節"} title={open ? "收起章節（只留專案名稱）" : "展開章節"} onClick={() => toggleFold(p.id)}>
                      {open ? "▾" : "▸"}
                    </button>
                  ) : (
                    <span className="project-fold" aria-hidden="true" />
                  )}
                  <button
                    type="button"
                    className={`project-btn ${current && props.selectedKey === "project" ? "selected" : ""}`}
                    disabled={props.locked}
                    onClick={() => (current ? props.onNavigate({ kind: "project" }) : props.onSelectProject(p.id))}
                    title={p.pack ? `${title}（v${p.pack.version} · ${p.pack.audience ?? ""}）` : title}
                  >
                    {/* 標題只顯示一行（滑鼠移上去看完整標題、版本與適用對象）；學習包有問題時才多一行說明 */}
                    <span className="project-title">{title}</span>
                    {p.problem && <span className="project-meta">⚠ {p.problem}</span>}
                  </button>
                  <span className="project-actions">
                    <button
                      type="button"
                      className="icon-btn small"
                      disabled={props.locked}
                      title={props.locked ? t("tree.locked") : "刪除這個學習包與所有學習紀錄"}
                      aria-label={`刪除「${title}」`}
                      onClick={() => props.onDeleteProject(p)}
                    >
                      🗑
                    </button>
                  </span>
                </div>
                {open && props.orphans && props.orphans.list.length > 0 && <OrphanSection o={props.orphans} locked={props.locked} />}
                {open && props.tree && (
                  <ProjectTree
                    nodes={props.tree}
                    selectedKey={props.selectedKey}
                    expanded={props.expanded}
                    locked={props.locked}
                    onToggle={props.onToggle}
                    onSelect={props.onNavigate}
                    onNewAttempt={props.onNewAttempt}
                    onRenameAttempt={props.onRenameAttempt}
                    onDeleteAttempt={props.onDeleteAttempt}
                  />
                )}
              </li>
            );
          })}
        </ul>
        <button type="button" className="side-btn" disabled={props.locked} title={props.locked ? t("tree.locked") : undefined} onClick={props.onImport}>
          {t("side.import")}
        </button>
      </section>

      <div className="sidebar-bottom">
        {props.onExport && (
          <button type="button" className="side-btn" disabled={props.locked} title={props.locked ? t("tree.locked") : undefined} onClick={props.onExport}>
            {t("export.button")}
          </button>
        )}
        <button type="button" className="side-btn" onClick={props.onSettings}>
          {t("side.settings")}
        </button>
      </div>
    </nav>
  );
}
