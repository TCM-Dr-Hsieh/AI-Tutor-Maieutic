/** 左側選單：題目與刷題紀錄、匯入、白板（版本歷史、匯出、清空）、來源統計、設定。 */
import { useState } from "react";
import { SUBJECT_LABEL, type Problem } from "../lib/problems";
import { SOURCE_LABEL, type EditSource } from "../lib/history";
import type { SessionMeta } from "../lib/workspace";

export interface SidebarProps {
  problems: Problem[];
  currentId: string | null;
  sessions: SessionMeta[];
  currentSessionId: string | null;
  busy: boolean;
  checkpointCount: number;
  stats: Partial<Record<EditSource, number>>;
  onSelect(id: string): void;
  onSelectSession(id: string): void;
  onNewSession(): void;
  onRenameSession(id: string, name: string): void;
  onDeleteSession(id: string): void;
  onImport(): void;
  onDeleteImported(id: string): void;
  onHistory(): void;
  onExportMd(): void;
  onExportZip(): void;
  onClear(): void;
  onSettings(): void;
  onClose?(): void;
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 目前這一題的刷題紀錄：切換、改名、刪除、新增。 */
function SessionList(p: Pick<SidebarProps, "sessions" | "currentSessionId" | "busy" | "onSelectSession" | "onNewSession" | "onRenameSession" | "onDeleteSession">) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const commit = () => {
    if (editing && draft.trim()) p.onRenameSession(editing, draft);
    setEditing(null);
  };
  return (
    <ul className="session-list" aria-label="刷題紀錄">
      {p.sessions.map((s) => (
        <li key={s.id} className={s.id === p.currentSessionId ? "on" : ""}>
          {editing === s.id ? (
            <input
              className="session-input"
              value={draft}
              maxLength={40}
              autoFocus
              onFocus={(e) => e.target.select()}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) commit();
                if (e.key === "Escape") setEditing(null);
              }}
              aria-label="刷題紀錄名稱"
            />
          ) : (
            <button type="button" className="session-name" disabled={p.busy} onClick={() => p.onSelectSession(s.id)} title={`建立於 ${shortDate(s.createdAt)}`}>
              <span className="session-dot" />
              <span className="session-text">
                <span className="session-label">{s.name}</span>
                <span className="session-date">{shortDate(s.createdAt)}</span>
              </span>
            </button>
          )}
          {editing !== s.id && (
            <>
              <button
                type="button"
                className="icon-btn small"
                title="改名"
                aria-label={`改名：${s.name}`}
                onClick={() => {
                  setEditing(s.id);
                  setDraft(s.name);
                }}
              >
                ✎
              </button>
              <button type="button" className="icon-btn small" title="刪除這一刷" aria-label={`刪除：${s.name}`} disabled={p.busy} onClick={() => p.onDeleteSession(s.id)}>
                🗑
              </button>
            </>
          )}
        </li>
      ))}
      <li>
        <button type="button" className="session-new" disabled={p.busy} onClick={p.onNewSession}>
          ＋ 新的一刷
        </button>
      </li>
    </ul>
  );
}

const ORDER = ["math", "science"];

export default function Sidebar(p: SidebarProps) {
  const groups = new Map<string, Problem[]>();
  for (const prob of p.problems) {
    const key = prob.origin === "imported" ? "imported" : prob.subject;
    groups.set(key, [...(groups.get(key) ?? []), prob]);
  }
  const keys = [...groups.keys()].sort((a, b) => {
    const ia = ORDER.indexOf(a);
    const ib = ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  const total = Object.values(p.stats).reduce((s, n) => s + (n ?? 0), 0);
  const studentLines = Object.entries(p.stats)
    .filter(([k]) => !["agent", "paste", "import"].includes(k))
    .reduce((s, [, n]) => s + (n ?? 0), 0);

  return (
    <nav className="sidebar" aria-label="選單">
      <div className="brand">
        <span className="brand-mark">◆</span>
        <div>
          <div className="brand-title">例題白板</div>
          <div className="brand-sub">塔防 × 學科解題・原型</div>
        </div>
        {p.onClose && (
          <button type="button" className="icon-btn drawer-close" onClick={p.onClose} aria-label="關閉選單">
            ✕
          </button>
        )}
      </div>

      <section>
        <h4>題目</h4>
        {keys.map((k) => (
          <div key={k} className="problem-group">
            <div className="problem-group-title">{SUBJECT_LABEL[k] ?? k}</div>
            <ul>
              {groups.get(k)!.map((prob) => (
                <li key={prob.id} className={prob.id === p.currentId ? "on" : ""}>
                  <div className="problem-row">
                    <button type="button" className="problem-btn" disabled={p.busy} onClick={() => p.onSelect(prob.id)} title={prob.meta.source ?? prob.title}>
                      <span className="problem-title">{prob.title}</span>
                      <span className="problem-meta">{[prob.meta.grade, prob.meta.unit].filter(Boolean).join("・")}</span>
                    </button>
                    {prob.origin === "imported" && (
                      <button
                        type="button"
                        className="icon-btn small"
                        disabled={p.busy}
                        title="刪除這個匯入的題目（含所有刷題紀錄）"
                        onClick={() => confirm(`刪除匯入的題目「${prob.title}」？\n所有刷題紀錄也會一起刪除。`) && p.onDeleteImported(prob.id)}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                  {prob.id === p.currentId && p.sessions.length > 0 && (
                    <SessionList
                      sessions={p.sessions}
                      currentSessionId={p.currentSessionId}
                      busy={p.busy}
                      onSelectSession={p.onSelectSession}
                      onNewSession={p.onNewSession}
                      onRenameSession={p.onRenameSession}
                      onDeleteSession={p.onDeleteSession}
                    />
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
        <button type="button" className="side-btn" onClick={p.onImport} disabled={p.busy}>
          📥 匯入題目
        </button>
      </section>

      <section>
        <h4>白板</h4>
        <button type="button" className="side-btn" onClick={p.onHistory}>
          🕘 版本歷史 <span className="badge">{p.checkpointCount}</span>
        </button>
        <button type="button" className="side-btn" onClick={p.onExportMd}>
          ⬇ 匯出 .md
        </button>
        <button type="button" className="side-btn" onClick={p.onExportZip}>
          🗜 匯出 .zip（含圖檔與歷史）
        </button>
        <button type="button" className="side-btn danger" onClick={p.onClear} disabled={p.busy} title="只清空這一刷的白板內容，版本歷史與 AI 對話保留">
          🧹 清空白板（保留歷史）
        </button>
      </section>

      <section>
        <h4>誰寫的？</h4>
        <div className="legend">
          <span>
            <i className="src-mark src-agent" /> AI agent
          </span>
          <span>
            <i className="src-mark src-paste" /> 貼上
          </span>
          <span>
            <i className="src-mark src-voice" /> 語音
          </span>
        </div>
        {total > 0 ? (
          <div className="stats">
            <div className="stat-bar">
              <div style={{ width: `${(studentLines / total) * 100}%` }} className="stat-student" />
              <div style={{ width: `${((p.stats.agent ?? 0) / total) * 100}%` }} className="stat-agent" />
              <div style={{ width: `${((p.stats.paste ?? 0) / total) * 100}%` }} className="stat-paste" />
            </div>
            <div className="muted small">
              自己寫 {studentLines} 行・AI {p.stats.agent ?? 0} 行・貼上 {p.stats.paste ?? 0} 行
            </div>
            <div className="muted tiny">
              {Object.entries(p.stats)
                .map(([k, n]) => `${SOURCE_LABEL[k as EditSource]} ${n}`)
                .join("・")}
            </div>
          </div>
        ) : (
          <p className="muted small">白板還是空的。</p>
        )}
      </section>

      <div className="sidebar-bottom">
        <button type="button" className="side-btn" onClick={p.onSettings}>
          ⚙ 設定（API 金鑰、模型）
        </button>
      </div>
    </nav>
  );
}
