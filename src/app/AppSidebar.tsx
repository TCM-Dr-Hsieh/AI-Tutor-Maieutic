/** 左欄：學習總導師（M3）、我的專案（目前的專案底下展開章節樹）、匯入學習包、設定。 */
import { t } from "../i18n";
import type { ProjectInfo } from "../projects/projects";
import type { SessionRef } from "../session/types";
import type { NavTarget, TreeNode } from "./nav";
import ProjectTree from "./ProjectTree";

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
        {props.onClose && (
          <button type="button" className="icon-btn drawer-close" onClick={props.onClose} aria-label={t("common.close")}>
            ✕
          </button>
        )}
      </div>

      <section>
        <button type="button" className="side-btn" disabled title={t("side.tutorSoon")}>
          {t("side.tutor")} <span className="badge">{t("side.tutorSoon")}</span>
        </button>
      </section>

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
        <button type="button" className="side-btn" onClick={props.onImport}>
          {t("side.import")}
        </button>
      </section>

      <div className="sidebar-bottom">
        {props.onExport && (
          <button type="button" className="side-btn" disabled={props.locked} onClick={props.onExport}>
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
