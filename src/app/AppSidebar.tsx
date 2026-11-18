/** 左欄：學習總導師（對話清單、學習者畫像）、我的專案（目前的專案底下展開章節樹）、匯入學習包、設定。 */
import { useState } from "react";
import { t } from "../i18n";
import type { ConversationMeta } from "../mentor/store";
import type { OrphanSession } from "../session/orphans";
import type { AttemptMeta } from "../session/types";
import type { ProjectInfo } from "../projects/projects";
import type { SessionRef } from "../session/types";
import type { NavTarget, TreeNode } from "./nav";
import ProjectTree from "./ProjectTree";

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
}) {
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

      <section>
        <h4>{t("side.projects")}</h4>
        {props.projects.length === 0 && <p className="muted small side-empty">{t("side.noProjects")}</p>}
        <ul className="project-list">
          {props.projects.map((p) => {
            const current = p.id === props.currentId;
            return (
              <li key={p.id} className={current ? "on" : ""}>
                <button
                  type="button"
                  className={`project-btn ${current && props.selectedKey === "project" ? "selected" : ""}`}
                  disabled={props.locked}
                  onClick={() => (current ? props.onNavigate({ kind: "project" }) : props.onSelectProject(p.id))}
                  title={p.pack?.title ?? p.id}
                >
                  <span className="project-title">{p.pack?.title ?? p.id}</span>
                  <span className="project-meta">{p.problem ? "⚠ " + p.problem : `v${p.pack?.version} · ${p.pack?.audience ?? ""}`}</span>
                </button>
                {current && props.orphans && props.orphans.list.length > 0 && <OrphanSection o={props.orphans} locked={props.locked} />}
                {current && props.tree && (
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
