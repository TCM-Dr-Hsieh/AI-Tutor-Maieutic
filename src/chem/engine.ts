// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 化學引擎（SPEC §9.1.6）：驗證 SMILES、正規化比對是否為同一分子、分子式、分子量、不飽和度、立體標示。
 */
import { loadRDKit, readMol, withMol, type RDKit } from "./rdkit";
import { hasStereo, mapToIndex, smilesAtoms, stripMaps } from "./smiles";

const SYMBOLS =
  "H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn".split(
    " ",
  );
export const elementSymbol = (z: number) => SYMBOLS[z - 1] ?? `Z${z}`;

interface RdJsonAtom {
  z?: number;
  impHs?: number;
  chg?: number;
  nRad?: number;
}
interface RdJson {
  defaults: { atom: Required<RdJsonAtom> };
  molecules: Array<{ atoms: RdJsonAtom[]; bonds?: Array<{ atoms: [number, number]; bo?: number }> }>;
}

/** RDKit 的 JSON：每個原子的元素、隱含氫、電荷、自由基電子數。 */
export function atomTable(json: string): Array<{ z: number; impHs: number; chg: number; nRad: number }> {
  const j = JSON.parse(json) as RdJson;
  const d = j.defaults.atom;
  return (j.molecules[0]?.atoms ?? []).map((a) => ({ z: a.z ?? d.z, impHs: a.impHs ?? d.impHs, chg: a.chg ?? d.chg, nRad: a.nRad ?? d.nRad }));
}

export function bondTable(json: string): Array<{ a: number; b: number; order: number }> {
  const j = JSON.parse(json) as RdJson;
  return (j.molecules[0]?.bonds ?? []).map((b) => ({ a: b.atoms[0], b: b.atoms[1], order: b.bo ?? 1 }));
}

/** 分子式（Hill 排序：C、H 在前，其餘依字母）與總電荷。 */
export function formulaOf(atoms: Array<{ z: number; impHs: number; chg: number }>): { formula: string; charge: number; counts: Record<string, number> } {
  const counts: Record<string, number> = {};
  let charge = 0;
  for (const a of atoms) {
    const s = elementSymbol(a.z);
    counts[s] = (counts[s] ?? 0) + 1;
    if (a.impHs) counts.H = (counts.H ?? 0) + a.impHs;
    charge += a.chg;
  }
  const keys = Object.keys(counts).sort((a, b) => a.localeCompare(b));
  const order = counts.C ? ["C", ...(counts.H ? ["H"] : []), ...keys.filter((k) => k !== "C" && k !== "H")] : keys;
  const formula = order.map((k) => `${k}${counts[k] > 1 ? counts[k] : ""}`).join("");
  const chgText = charge === 0 ? "" : `${Math.abs(charge) > 1 ? Math.abs(charge) : ""}${charge > 0 ? "+" : "-"}`;
  return { formula: formula + chgText, charge, counts };
}

/** 不飽和度（DBE）= C + 1 + N/2 − (H + X)/2；含其他元素或帶電時只作參考。 */
export function unsaturation(counts: Record<string, number>): number {
  const c = (counts.C ?? 0) + (counts.Si ?? 0);
  const n = (counts.N ?? 0) + (counts.P ?? 0);
  const hx = (counts.H ?? 0) + (counts.F ?? 0) + (counts.Cl ?? 0) + (counts.Br ?? 0) + (counts.I ?? 0);
  return c + 1 + n / 2 - hx / 2;
}

export interface MolInfo {
  ok: true;
  canonical: string;
  formula: string;
  charge: number;
  mw: number;
  unsaturation: number;
  /** R/S：原子索引、對應編號（有的話）、標示 */
  cip: Array<{ atom: number; map: number; label: string }>;
  /** E/Z */
  cipBonds: Array<{ a: number; b: number; label: string }>;
  unspecifiedStereocenters: number;
  /** 有未成對電子的原子（常見原因：方括號原子忘了寫氫，例如 [C:1] 應寫成 [CH3:1]） */
  radicals: Array<{ atom: number; map: number; symbol: string; electrons: number }>;
}

export type MolCheck = MolInfo | { ok: false; error: string };

export async function describeSmiles(smiles: string): Promise<MolCheck> {
  return describeWith(await loadRDKit(), smiles);
}

export function describeWith(rdkit: RDKit, input: string): MolCheck {
  const isMolfile = input.includes("\n");
  const maps = isMolfile ? [] : smilesAtoms(input).map((a) => a.map);
  const info = withMol(rdkit, isMolfile ? input : stripMaps(input), (mol): MolInfo => {
    const atoms = atomTable(mol.get_json());
    const { formula, charge, counts } = formulaOf(atoms);
    const desc = JSON.parse(mol.get_descriptors()) as Record<string, number>;
    const tags = JSON.parse(mol.get_stereo_tags() || "{}") as { CIP_atoms?: Array<[number, string]>; CIP_bonds?: Array<[number, number, string]> };
    return {
      ok: true,
      canonical: mol.get_smiles(),
      formula,
      charge,
      mw: Math.round((desc.amw ?? 0) * 100) / 100,
      unsaturation: unsaturation(counts),
      cip: (tags.CIP_atoms ?? []).map(([atom, label]) => ({ atom, map: maps[atom] ?? 0, label: label.replace(/[()]/g, "") })),
      cipBonds: (tags.CIP_bonds ?? []).map(([a, b, label]) => ({ a, b, label: label.replace(/[()]/g, "") })),
      unspecifiedStereocenters: desc.NumUnspecifiedAtomStereoCenters ?? 0,
      radicals: atoms
        .map((a, i) => ({ atom: i, map: maps[i] ?? 0, symbol: elementSymbol(a.z), electrons: a.nRad }))
        .filter((r) => r.electrons > 0),
    };
  });
  return info ?? { ok: false, error: `無法解析：${input.length > 80 ? input.slice(0, 80) + "…" : input}` };
}

/** 正規化 SMILES（去掉原子對應編號）；stereo = false 時不含立體化學。讀不出來回傳 null。 */
export function canonicalWith(rdkit: RDKit, input: string, stereo = true): string | null {
  const isMolfile = input.includes("\n");
  return withMol(rdkit, isMolfile ? input : stripMaps(input), (mol) => {
    // 把明確寫出的氫併回去，[H]OC 與 OC 才會得到相同的結果
    const clean = readMol(rdkit, mol.remove_hs());
    try {
      const m = clean ?? mol;
      return stereo ? m.get_smiles() : m.get_smiles(JSON.stringify({ doIsomericSmiles: false }));
    } finally {
      clean?.delete();
    }
  });
}

/**
 * 是否為同一分子。參考答案（answer）有標立體化學才比對立體。
 * 回傳 null 表示其中一個讀不出來。
 */
export function sameMoleculeWith(rdkit: RDKit, answer: string, candidate: string): boolean | null {
  const stereo = answer.includes("\n") || hasStereo(stripMaps(answer));
  const a = canonicalWith(rdkit, answer, stereo);
  const b = canonicalWith(rdkit, candidate, stereo);
  if (a === null || b === null) return null;
  return a === b;
}

export async function sameMolecule(answer: string, candidate: string): Promise<boolean | null> {
  return sameMoleculeWith(await loadRDKit(), answer, candidate);
}

/** 把 SMILES 依「.」拆成各個分子（例如學生一次畫了兩個產物）。 */
export function splitComponents(smiles: string): string[] {
  return smiles.includes("\n") ? [smiles] : smiles.split(".").map((s) => s.trim()).filter(Boolean);
}

/** 原子對應編號 → RDKit 原子索引（SMILES）；molfile 用 1 起算的原子序號。 */
export function atomIndexOf(input: string, ref: number): number | null {
  if (input.includes("\n")) return ref >= 1 ? ref - 1 : null;
  const idx = mapToIndex(input).get(ref);
  return idx === undefined ? null : idx;
}
