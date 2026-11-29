// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 結構式（SMILES）視窗。SMILES 是描述分子結構的文字格式（例如乙醇 CCO），
 * 存成 ```smiles 區塊：純文字、可以 diff、agent 也寫得出來，顯示時用 SmilesDrawer 畫成 2D 結構式。
 */
import { useEffect, useRef, useState } from "react";
import Modal from "./Modal";
import { renderSmiles } from "../lib/markdown";

const PRESETS: Array<[string, string]> = [
  ["水", "O"],
  ["二氧化碳", "O=C=O"],
  ["甲烷", "C"],
  ["乙烷", "CC"],
  ["乙烯", "C=C"],
  ["乙醇", "CCO"],
  ["乙酸", "CC(=O)O"],
  ["乙酸乙酯", "CCOC(C)=O"],
  ["葡萄糖", "OC[C@H]1OC(O)[C@H](O)[C@@H](O)[C@@H]1O"],
  ["苯", "c1ccccc1"],
  ["氨", "N"],
  ["丙烷", "CCC"],
];

export default function SmilesDialog(props: { initial?: string; onSave(smiles: string): void; onClose(): void }) {
  const [smiles, setSmiles] = useState(props.initial ?? "CCO");
  const [err, setErr] = useState("");
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      renderSmiles(smiles.trim(), 360, 240)
        .then((svg) => {
          if (!alive || !hostRef.current) return;
          hostRef.current.innerHTML = "";
          hostRef.current.appendChild(svg);
          setErr("");
        })
        .catch(() => alive && setErr("無法解析這個 SMILES"));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [smiles]);
  return (
    <Modal
      title="⬡ 結構式（SMILES）"
      onClose={props.onClose}
      footer={
        <>
          <div className="spacer" />
          <button type="button" className="btn" onClick={props.onClose}>取消</button>
          <button type="button" className="btn primary" disabled={!!err || !smiles.trim()} onClick={() => props.onSave(smiles.trim())}>完成並存檔</button>
        </>
      }
    >
      <div className="chips">
        {PRESETS.map(([name, s]) => (
          <button key={name} type="button" className="chip" onClick={() => setSmiles(s)}>
            {name}
          </button>
        ))}
      </div>
      <input className="mono full big" value={smiles} onChange={(e) => setSmiles(e.target.value)} placeholder="SMILES，例如 CCO" />
      <p className="muted small">C 碳、O 氧、N 氮；= 雙鍵、# 三鍵；括號表示分支，例如乙酸 CC(=O)O。</p>
      <div className="smiles-preview" ref={hostRef} />
      {err && <div className="fe-warn">{err}</div>}
    </Modal>
  );
}
