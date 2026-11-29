// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 化學編輯視窗的資料處理（不含畫面）：
 * - 開啟時把 SMILES 分子換成 molfile（座標固定、原子以 1 起算的序號參照），學生才能點任何原子加箭頭。
 * - 學生在 Ketcher 改過結構後，依「元素＋位置」重新對應原子編號（Ketcher 會平移整個分子，但不改比例與原子順序）。
 * - 刪除分子或原子時，移除指到它們的電子箭頭與標記。
 */
import { readMol, type RDKit } from "./rdkit";
import { mapToIndex, stripMaps } from "./smiles";
import type { Annotation, AtomRef, ChemItem, ChemSpec, ElectronArrow, ElectronEnd, MolItem } from "./spec";

export interface MolAtom {
  el: string;
  x: number;
  y: number;
}

/** V2000 molfile 的原子（元素、座標）。 */
export function molfileAtoms(molfile: string): MolAtom[] {
  const lines = molfile.split("\n");
  const n = Number(lines[3]?.slice(0, 3));
  const out: MolAtom[] = [];
  for (let i = 0; i < n; i++) {
    const l = lines[4 + i] ?? "";
    out.push({ x: Number(l.slice(0, 10)), y: Number(l.slice(10, 20)), el: l.slice(31, 34).trim() });
  }
  return out;
}

/** SMILES → molfile（RDKit 產生座標）。讀不出來回傳 null。 */
export function smilesToMolfile(rdkit: RDKit, smiles: string): string | null {
  const mol = readMol(rdkit, stripMaps(smiles));
  if (!mol) return null;
  try {
    mol.set_new_coords(true);
    return mol.get_molblock();
  } finally {
    mol.delete();
  }
}

function mapEnd<T extends ElectronEnd>(end: T, f: (r: AtomRef) => AtomRef | null): T | null {
  if ("between" in end) {
    const a = f(end.between[0]);
    const b = f(end.between[1]);
    return a && b ? ({ between: [a, b] } as T) : null;
  }
  if ("bond" in end) {
    const a = f({ mol: end.mol, atom: end.bond[0] });
    const b = f({ mol: end.mol, atom: end.bond[1] });
    return a && b ? ({ mol: end.mol, bond: [a.atom, b.atom] } as T) : null;
  }
  return f(end) as T | null;
}

/** 依對應表改寫所有參照；對應不到的箭頭與標記移除。回傳新的 JSON 與移除的數量。 */
export function remapRefs(spec: ChemSpec, f: (r: AtomRef) => AtomRef | null): { spec: ChemSpec; removed: number } {
  let removed = 0;
  const electrons: ElectronArrow[] = [];
  for (const e of spec.electrons ?? []) {
    const from = mapEnd(e.from, f);
    const to = mapEnd(e.to, f);
    if (from && to) electrons.push({ ...e, from, to });
    else removed++;
  }
  const annotations: Annotation[] = [];
  for (const a of spec.annotations ?? []) {
    const r = f({ mol: a.mol, atom: a.atom });
    if (r) annotations.push({ ...a, atom: r.atom });
    else removed++;
  }
  return { spec: { ...spec, electrons, annotations }, removed };
}

/** 開啟編輯：SMILES 分子換成 molfile，參照從原子對應編號換成原子序號。 */
export function normalizeForEditing(rdkit: RDKit, spec: ChemSpec): { spec: ChemSpec; errors: string[] } {
  const errors: string[] = [];
  const conv = new Map<string, Map<number, number>>();
  const items: ChemItem[] = spec.items.map((it) => {
    if (it.type !== "mol" || it.molfile || !it.smiles) return it;
    const molfile = smilesToMolfile(rdkit, it.smiles);
    if (!molfile) {
      errors.push(`分子「${it.id}」的 SMILES 讀不出來：${it.smiles}`);
      return it;
    }
    const m = new Map<number, number>();
    for (const [map, idx] of mapToIndex(it.smiles)) m.set(map, idx + 1);
    conv.set(it.id, m);
    const next: MolItem = { ...it, molfile };
    delete next.smiles;
    return next;
  });
  const { spec: out } = remapRefs({ ...spec, items }, (r) => {
    const m = conv.get(r.mol);
    if (!m) return r;
    const atom = m.get(r.atom);
    return atom ? { mol: r.mol, atom } : null;
  });
  return { spec: out, errors };
}

/** 找出新舊座標之間的平移（讓最多同元素的原子重疊）。 */
function bestShift(a: MolAtom[], b: MolAtom[], tol: number): { dx: number; dy: number } | null {
  let best: { dx: number; dy: number; hits: number } | null = null;
  for (const p of a.slice(0, 8)) {
    for (const q of b) {
      if (q.el !== p.el) continue;
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      let hits = 0;
      for (const s of a) if (b.some((t) => t.el === s.el && Math.hypot(t.x - s.x - dx, t.y - s.y - dy) < tol)) hits++;
      if (!best || hits > best.hits) best = { dx, dy, hits };
    }
  }
  return best;
}

/** Ketcher 改過結構後：舊的原子序號（1 起算）→ 新的原子序號。找不到的原子不在表裡。 */
export function remapAtoms(oldMolfile: string, newMolfile: string): Map<number, number> {
  const a = molfileAtoms(oldMolfile);
  const b = molfileAtoms(newMolfile);
  const out = new Map<number, number>();
  if (!a.length || !b.length) return out;
  // 容許誤差：平均最近鄰距離的 25%
  const near = a.map((p, i) => Math.min(...a.filter((_, j) => j !== i).map((q) => Math.hypot(q.x - p.x, q.y - p.y)), 1.5));
  const tol = Math.max(0.05, (near.reduce((s, d) => s + d, 0) / near.length) * 0.25);
  const shift = bestShift(a, b, tol);
  if (!shift) return out;
  const used = new Set<number>();
  a.forEach((p, i) => {
    let bestJ = -1;
    let bestD = tol;
    b.forEach((q, j) => {
      if (used.has(j) || q.el !== p.el) return;
      const d = Math.hypot(q.x - p.x - shift.dx, q.y - p.y - shift.dy);
      if (d < bestD) {
        bestD = d;
        bestJ = j;
      }
    });
    if (bestJ >= 0) {
      used.add(bestJ);
      out.set(i + 1, bestJ + 1);
    }
  });
  return out;
}

/** 一個分子的結構換掉之後，改寫指到它的參照。 */
export function remapMolecule(spec: ChemSpec, molId: string, map: Map<number, number> | null): { spec: ChemSpec; removed: number } {
  return remapRefs(spec, (r) => {
    if (r.mol !== molId) return r;
    const atom = map?.get(r.atom);
    return atom ? { mol: r.mol, atom } : null;
  });
}

/** 刪除一個項目（分子的話一併移除指到它的參照）。 */
export function removeItem(spec: ChemSpec, index: number): { spec: ChemSpec; removed: number } {
  const it = spec.items[index];
  const items = spec.items.filter((_, i) => i !== index);
  if (it?.type !== "mol") return { spec: { ...spec, items }, removed: 0 };
  return remapRefs({ ...spec, items }, (r) => (r.mol === it.id ? null : r));
}

export function newMolId(spec: ChemSpec): string {
  const ids = new Set(spec.items.flatMap((i) => (i.type === "mol" ? [i.id] : [])));
  for (let k = 1; ; k++) if (!ids.has(`m${k}`)) return `m${k}`;
}

export function moveItem(spec: ChemSpec, index: number, delta: number): ChemSpec {
  const j = index + delta;
  if (j < 0 || j >= spec.items.length) return spec;
  const items = [...spec.items];
  [items[index], items[j]] = [items[j], items[index]];
  return { ...spec, items };
}
