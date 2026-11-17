/** 左欄的專案樹：只展開目前所在的路徑（使用者也可以手動展開、收合）。 */
import { t } from "../i18n";
import type { NavTarget, TreeNode } from "./nav";

export default function ProjectTree(props: { nodes: TreeNode[]; selectedKey: string; expanded: Set<string>; onToggle(key: string): void; onSelect(target: NavTarget): void }) {
  return (
    <ul className="tree" role="tree">
      {props.nodes.map((n) => (
        <Node key={n.key} node={n} depth={0} {...props} />
      ))}
    </ul>
  );
}

function Node(props: { node: TreeNode; depth: number; selectedKey: string; expanded: Set<string>; onToggle(key: string): void; onSelect(target: NavTarget): void }) {
  const { node } = props;
  const hasChildren = !!node.children?.length;
  const open = hasChildren && props.expanded.has(node.key);
  const selected = node.key === props.selectedKey;
  return (
    <li role="treeitem" aria-expanded={hasChildren ? open : undefined} aria-selected={selected}>
      <div className={`tree-row ${selected ? "on" : ""}`} style={{ paddingLeft: 4 + props.depth * 12 }}>
        {hasChildren ? (
          <button type="button" className="tree-toggle" onClick={() => props.onToggle(node.key)} aria-label={open ? t("tree.collapse") : t("tree.expand")}>
            {open ? "▾" : "▸"}
          </button>
        ) : (
          <span className="tree-toggle-space" />
        )}
        <button type="button" className="tree-label" onClick={() => props.onSelect(node.target)} title={node.label}>
          {node.icon && <span className="tree-icon">{node.icon}</span>}
          <span className="tree-text">{node.label}</span>
        </button>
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
