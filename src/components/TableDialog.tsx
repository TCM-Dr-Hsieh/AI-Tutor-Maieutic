// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 表格視窗：格子編輯 → GFM 表格。儲存格可以寫 $數學式$。 */
import { useState } from "react";
import Modal from "./Modal";
import { renderMarkdown } from "../lib/markdown";

export function parseTable(md: string): string[][] {
  const rows = md
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("|"));
  const cells = rows
    .filter((_, i) => i !== 1)
    .map((l) =>
      l
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split(/(?<!\\)\|/)
        .map((c) => c.trim().replace(/\\\|/g, "|")),
    );
  const cols = Math.max(1, ...cells.map((r) => r.length));
  return cells.map((r) => Array.from({ length: cols }, (_, i) => r[i] ?? ""));
}

export function toTable(grid: string[][]): string {
  const esc = (c: string) => c.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const [head, ...body] = grid;
  return [`| ${head.map(esc).join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...body.map((r) => `| ${r.map(esc).join(" | ")} |`)].join("\n");
}

export default function TableDialog(props: { initial?: string; onSave(md: string): void; onClose(): void }) {
  const [grid, setGrid] = useState<string[][]>(() =>
    props.initial
      ? parseTable(props.initial)
      : [
          ["", "", ""],
          ["", "", ""],
          ["", "", ""],
        ],
  );
  const rows = grid.length;
  const cols = grid[0]?.length ?? 1;
  const set = (r: number, c: number, v: string) => setGrid((g) => g.map((row, i) => (i === r ? row.map((x, j) => (j === c ? v : x)) : row)));
  const addRow = () => setGrid((g) => [...g, Array(cols).fill("")]);
  const addCol = () => setGrid((g) => g.map((r) => [...r, ""]));
  const delRow = () => rows > 2 && setGrid((g) => g.slice(0, -1));
  const delCol = () => cols > 1 && setGrid((g) => g.map((r) => r.slice(0, -1)));
  const md = toTable(grid);
  return (
    <Modal
      title="▦ 表格"
      wide
      onClose={props.onClose}
      footer={
        <>
          <button type="button" className="btn small" onClick={addRow}>＋ 列</button>
          <button type="button" className="btn small" onClick={delRow}>－ 列</button>
          <button type="button" className="btn small" onClick={addCol}>＋ 欄</button>
          <button type="button" className="btn small" onClick={delCol}>－ 欄</button>
          <div className="spacer" />
          <button type="button" className="btn" onClick={props.onClose}>取消</button>
          <button type="button" className="btn primary" onClick={() => props.onSave(md)}>完成並存檔</button>
        </>
      }
    >
      <p className="muted small">第一列是標題列。儲存格裡可以寫 $數學式$。</p>
      <div className="table-editor" style={{ gridTemplateColumns: `repeat(${cols}, minmax(90px, 1fr))` }}>
        {grid.map((row, r) =>
          row.map((cell, c) => (
            <input key={`${r}-${c}`} className={r === 0 ? "head" : ""} value={cell} onChange={(e) => set(r, c, e.target.value)} placeholder={r === 0 ? `標題 ${c + 1}` : ""} />
          )),
        )}
      </div>
      <div className="table-preview md" dangerouslySetInnerHTML={{ __html: renderMarkdown(md) }} />
    </Modal>
  );
}
