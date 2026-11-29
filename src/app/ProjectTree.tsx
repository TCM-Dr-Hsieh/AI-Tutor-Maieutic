// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 左欄的專案樹：只展開目前所在的路徑（使用者也可以手動展開、收合）。
 * 選到的 session 底下列出各刷：切換、✎ 改名、🗑 刪除、＋ 新的一刷。
 */
import { useState } from "react";
import { t } from "../i18n";
import type { SessionRef } from "../session/types";
import type { NavTarget, TreeNode } from "./nav";

export interface ProjectTreeProps {
  nodes: TreeNode[];
  selectedKey: string;
  expanded: Set<string>;
  /** AI 家教工作中：不能切換（按鈕變灰） */
  locked?: boolean;
  onToggle(key: string): void;
  onSelect(target: NavTarget): void;
  onNewAttempt(session: SessionRef): void;
  onRenameAttempt(session: SessionRef, id: string, name: string): void;
  onDeleteAttempt(session: SessionRef, id: string, name: string): void;
}

export default function ProjectTree(props: ProjectTreeProps) {
  return (
    <ul className="tree" role="tree">
      {props.nodes.map((n) => (
        <Node key={n.key} node={n} depth={0} {...props} />
      ))}
    </ul>
  );
}

function Node(props: ProjectTreeProps & { node: TreeNode; depth: number }) {
  const { node } = props;
  const [editing, setEditing] = useState<string | null>(null);
  const hasChildren = !!node.children?.length;
  const open = hasChildren && props.expanded.has(node.key);
  const selected = node.key === props.selectedKey;
  const indent = { paddingLeft: 4 + props.depth * 12 };

  if (node.newAttempt) {
    const s = node.newAttempt;
    return (
      <li role="treeitem" aria-selected={false}>
        <div className="tree-row" style={indent}>
          <span className="tree-toggle-space" />
          <button type="button" className="tree-label tree-new" disabled={props.locked} onClick={() => props.onNewAttempt(s)}>
            <span className="tree-text">{node.label}</span>
          </button>
        </div>
      </li>
    );
  }

  const att = node.attempt;
  return (
    <li role="treeitem" aria-expanded={hasChildren ? open : undefined} aria-selected={selected}>
      <div className={`tree-row ${selected ? "on" : ""} ${att ? "tree-attempt" : ""}`} style={indent}>
        {hasChildren ? (
          <button type="button" className="tree-toggle" onClick={() => props.onToggle(node.key)} aria-label={open ? t("tree.collapse") : t("tree.expand")}>
            {open ? "▾" : "▸"}
          </button>
        ) : (
          <span className="tree-toggle-space" />
        )}
        {att && editing !== null ? (
          <input
            className="tree-rename"
            autoFocus
            value={editing}
            maxLength={40}
            aria-label={t("tree.renameLabel")}
            onChange={(e) => setEditing(e.target.value)}
            onBlur={() => {
              if (editing.trim() && editing.trim() !== att.name) props.onRenameAttempt(att.session, att.id, editing);
              setEditing(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setEditing(null);
            }}
          />
        ) : (
          <button
            type="button"
            className="tree-label"
            disabled={props.locked && !selected}
            onClick={() => props.onSelect(node.target)}
            title={props.locked && !selected ? t("tree.locked") : node.label}
          >
            {node.icon && <span className="tree-icon">{node.icon}</span>}
            {att && <span className="tree-dot" />}
            <span className="tree-text">{node.label}</span>
            {node.badge && <span className="tree-badge">{node.badge}</span>}
          </button>
        )}
        {att && editing === null && (
          <span className="tree-actions">
            <button type="button" className="icon-btn small" title={props.locked ? t("tree.locked") : t("tree.rename")} aria-label={`${t("tree.rename")}：${att.name}`} disabled={props.locked} onClick={() => setEditing(att.name)}>
              ✎
            </button>
            <button
              type="button"
              className="icon-btn small"
              title={t("tree.delete")}
              aria-label={`${t("tree.delete")}：${att.name}`}
              disabled={props.locked}
              onClick={() => props.onDeleteAttempt(att.session, att.id, att.name)}
            >
              🗑
            </button>
          </span>
        )}
      </div>
      {open && (
        <ul role="group">
          {node.children!.map((c) => (
            <Node key={c.key} {...props} node={c} depth={props.depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}
