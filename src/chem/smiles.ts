// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * SMILES 的文字處理（不需要 RDKit）：依序列出原子、讀原子對應編號、去掉對應編號。
 * RDKit 讀 SMILES 時原子的順序就是在字串中出現的順序（保留明確的 [H] 原子時），
 * 所以「第 i 個原子」可以直接對到 RDKit 的原子索引 i。
 */

export interface SmilesAtom {
  /** 在字串中的位置 */
  start: number;
  end: number;
  /** 原子對應編號（[C:2] 的 2）；沒有時為 0 */
  map: number;
  bracket: boolean;
}

const ORGANIC = /^(Cl|Br|B|C|N|O|P|S|F|I|b|c|n|o|p|s|\*)/;

export function smilesAtoms(smiles: string): SmilesAtom[] {
  const out: SmilesAtom[] = [];
  let i = 0;
  while (i < smiles.length) {
    const ch = smiles[i];
    if (ch === "[") {
      const j = smiles.indexOf("]", i);
      if (j < 0) break;
      const inner = smiles.slice(i + 1, j);
      const m = /:(\d+)$/.exec(inner);
      out.push({ start: i, end: j + 1, map: m ? Number(m[1]) : 0, bracket: true });
      i = j + 1;
      continue;
    }
    if (ch === "%") {
      i += 3;
      continue;
    }
    const m = ORGANIC.exec(smiles.slice(i));
    if (m) {
      out.push({ start: i, end: i + m[1].length, map: 0, bracket: false });
      i += m[1].length;
      continue;
    }
    i++;
  }
  return out;
}

/** 原子對應編號 → 原子索引。 */
export function mapToIndex(smiles: string): Map<number, number> {
  const out = new Map<number, number>();
  smilesAtoms(smiles).forEach((a, idx) => {
    if (a.map && !out.has(a.map)) out.set(a.map, idx);
  });
  return out;
}

/** 去掉原子對應編號（[CH3:1] → [CH3]），原子順序不變。 */
export function stripMaps(smiles: string): string {
  return smiles.replace(/\[([^\]]*?):\d+\]/g, "[$1]");
}

/** 有沒有寫立體化學（@、/、\）。 */
export function hasStereo(smiles: string): boolean {
  return /[@/\\]/.test(smiles);
}

/** 看起來像 SMILES 的字元（不含空白）。 */
export const SMILES_CHARS = /^[A-Za-z0-9@+\-[\]()=#$:/\\.%*]+$/;
