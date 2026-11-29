// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 結構答案（docs/chem.md §3）：找出學生最後畫的結構，與 answerSmiles 比對。
 *
 * 學生畫的結構 = 學生自己寫的化學圖檔、```smiles、```reaction 區塊（AI 寫的、貼上的、匯入的不算）。
 * 化學圖與反應式取「最後一個箭頭之後」的分子（最終產物）；沒有箭頭時取全部。
 */
import { fencedBlocks } from "../pack/markdown";
import { FIGURE_LINE_RE, readFigureMeta } from "../figure/svgFile";
import { NON_STUDENT_SOURCES, type LineBlame } from "../lib/history";
import { canonicalWith, sameMoleculeWith, splitComponents } from "./engine";
import { loadRDKit } from "./rdkit";
import { parseReaction } from "./reaction";
import type { ChemSpec } from "./spec";

export interface FoundStructures {
  /** 白板上的行號（1 起算） */
  line: number;
  where: "figure" | "reaction" | "smiles";
  structures: string[];
}

/** 係數最多算到幾個（避免異常大的數字讓配對變慢） */
const MAX_COEF = 20;

/** 係數（「2」）代表幾個；沒有或不合理時算 1 個 */
function coefCount(coef: string | undefined): number {
  const n = coef && /^\d+$/.test(coef) ? Number(coef) : 1;
  return Math.min(Math.max(n, 1), MAX_COEF);
}

export function finalProducts(spec: ChemSpec): string[] {
  let lastArrow = -1;
  spec.items.forEach((it, i) => {
    if (it.type === "arrow") lastArrow = i;
  });
  // 反應式轉成的化學圖：係數是分子前面的一個數字文字（2 [Cl-] → 兩個 [Cl-]）
  const out: string[] = [];
  let coef: string | undefined;
  for (const it of spec.items.slice(lastArrow + 1)) {
    if (it.type === "text" && /^\d+$/.test(it.text.trim())) {
      coef = it.text.trim();
      continue;
    }
    if (it.type === "mol") {
      const s = it.molfile ?? it.smiles ?? "";
      if (s) for (let k = 0; k < coefCount(coef); k++) out.push(s);
    }
    coef = undefined;
  }
  return out;
}

/** 學生最後畫的結構；白板上沒有學生畫的結構時回傳 null。 */
export function findStudentStructures(markdown: string, blame: LineBlame[], figures: Record<string, string>): FoundStructures | null {
  const lines = markdown.split("\n");
  const isStudent = (i: number) => {
    const s = blame[i]?.source;
    return !!s && !NON_STUDENT_SOURCES.includes(s);
  };
  const found: FoundStructures[] = [];

  for (const b of fencedBlocks(lines)) {
    const first = b.firstLine - 1; // 0-based 的內容第一行
    const own = b.content.some((_, k) => isStudent(first + k));
    if (!own) continue;
    if (b.lang === "smiles") {
      const s = b.content.map((x) => x.trim()).filter(Boolean);
      if (s.length) found.push({ line: b.firstLine, where: "smiles", structures: s });
    } else if (b.lang === "reaction") {
      const p = parseReaction(b.content.join("\n"));
      const last = p.rows[p.rows.length - 1];
      if (!last) continue;
      let start = 0;
      last.tokens.forEach((t, k) => {
        if (t.kind === "arrow") start = k + 1;
      });
      // 係數算成那麼多個：2 [Cl-] 和 [Cl-] + [Cl-] 一樣
      const s = last.tokens.slice(start).flatMap((t) => (t.kind === "species" && t.species === "smiles" ? Array<string>(coefCount(t.coef)).fill(t.value) : []));
      if (s.length) found.push({ line: b.firstLine + last.line - 1, where: "reaction", structures: s });
    }
  }
  lines.forEach((l, i) => {
    const m = FIGURE_LINE_RE.exec(l);
    if (!m || !isStudent(i)) return;
    const svg = figures[m[2]];
    const meta = svg ? readFigureMeta(svg) : null;
    if (meta?.origin !== "chem" || !meta.chem) return;
    const s = finalProducts(meta.chem);
    if (s.length) found.push({ line: i + 1, where: "figure", structures: s });
  });
  if (!found.length) return null;
  return found.sort((a, b) => a.line - b.line)[found.length - 1];
}

export interface StructureCheck {
  answers: string[];
  found: FoundStructures | null;
  /** 每個參考答案是否都畫出來了；沒找到學生的結構時為 null（不套用規則） */
  matched: boolean | null;
  missing: string[];
}

/** 比對：每一個參考答案都要在學生的結構裡找到同一分子（含多成分的 SMILES）。 */
export async function checkStructureAnswer(answers: string[], found: FoundStructures | null): Promise<StructureCheck> {
  if (!found) return { answers, found, matched: null, missing: [] };
  const rdkit = await loadRDKit();
  // Molfile 先轉成 SMILES 才能拆成分（同一份 Molfile 可能畫了好幾個成分）
  const smilesOf = (s: string) => (s.includes("\n") ? (canonicalWith(rdkit, s) ?? s) : s);
  const structures = found.structures.map(smilesOf);
  const candidates = structures.flatMap(splitComponents);
  const cache = new Map<string, boolean>();
  const same = (part: string, j: number): boolean => {
    const key = `${j}|${part}`;
    let v = cache.get(key);
    if (v === undefined) cache.set(key, (v = sameMoleculeWith(rdkit, part, candidates[j]) === true));
    return v;
  };
  /**
   * 所有參考答案一起配對（例如兩個 [Cl-] 分開列在 answerSmiles，或寫在同一項 [Ca+2].[Cl-].[Cl-]）：
   * 每個參考成分都要配到「不同的」學生成分，學生畫的同一個成分不能重複使用。
   * 用二分圖最大配對（增廣路徑）：後面的參考成分可以把前面已經配好的改派到別的學生成分，
   * 例如沒指定立體構型的答案先佔了指定構型答案唯一能配的成分時會讓出來，結果不受學生畫的順序影響。
   * 一個參考答案的成分配不齊時，這個答案列為缺少，已經配好的其他答案不受影響。
   */
  const refParts: string[] = [];
  const owner = new Array<number>(candidates.length).fill(-1); // 學生成分 j 配給了第幾個參考成分
  const augment = (k: number, seen: Set<number>): boolean => {
    for (let j = 0; j < candidates.length; j++) {
      if (seen.has(j) || !same(refParts[k], j)) continue;
      seen.add(j);
      if (owner[j] === -1 || augment(owner[j], seen)) {
        owner[j] = k;
        return true;
      }
    }
    return false;
  };
  const missing = answers.filter((a) => {
    const parts = splitComponents(smilesOf(a));
    if (!parts.length) return true;
    const saved = [...owner];
    const start = refParts.length;
    refParts.push(...parts);
    for (let k = start; k < refParts.length; k++) {
      if (augment(k, new Set())) continue;
      // 配不齊：還原，這個答案列為缺少
      owner.splice(0, owner.length, ...saved);
      refParts.length = start;
      return true;
    }
    return false;
  });
  return { answers, found, matched: missing.length === 0, missing };
}
