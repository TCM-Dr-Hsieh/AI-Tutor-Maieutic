/**
 * 結構答案（docs/chem.md §3）：找出學生最後畫的結構，與 answerSmiles 比對。
 *
 * 學生畫的結構 = 學生自己寫的化學圖檔、```smiles、```reaction 區塊（AI 寫的、貼上的、匯入的不算）。
 * 化學圖與反應式取「最後一個箭頭之後」的分子（最終產物）；沒有箭頭時取全部。
 */
import { fencedBlocks } from "../pack/markdown";
import { FIGURE_LINE_RE, readFigureMeta } from "../figure/svgFile";
import { NON_STUDENT_SOURCES, type LineBlame } from "../lib/history";
import { sameMoleculeWith, splitComponents } from "./engine";
import { loadRDKit } from "./rdkit";
import { parseReaction } from "./reaction";
import type { ChemSpec } from "./spec";

export interface FoundStructures {
  /** 白板上的行號（1 起算） */
  line: number;
  where: "figure" | "reaction" | "smiles";
  structures: string[];
}

function finalProducts(spec: ChemSpec): string[] {
  let lastArrow = -1;
  spec.items.forEach((it, i) => {
    if (it.type === "arrow") lastArrow = i;
  });
  return spec.items
    .slice(lastArrow + 1)
    .flatMap((it) => (it.type === "mol" ? [it.molfile ?? it.smiles ?? ""] : []))
    .filter(Boolean);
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
      const s = last.tokens.slice(start).flatMap((t) => (t.kind === "species" && t.species === "smiles" ? [t.value] : []));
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
  const candidates = found.structures.flatMap(splitComponents);
  const missing = answers.filter((a) => !candidates.some((c) => sameMoleculeWith(rdkit, a, c) === true));
  return { answers, found, matched: missing.length === 0, missing };
}
