// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * ```reaction 區塊（docs/chem.md §1）：解析成一列一列的物種、加號、箭頭，再轉成化學圖 JSON。
 * 只檢查語法；SMILES 畫不畫得出來在畫圖時處理。ai-tutor-skill 的 render_chem.py 與 validate_pack.py 用同樣的規則與訊息。
 */
import { SMILES_CHARS } from "./smiles";
import type { ArrowKind, ChemItem, ChemSpec } from "./spec";

export type ReactionToken =
  | { kind: "species"; species: "smiles" | "text"; value: string; coef?: string; label?: string }
  | { kind: "plus" }
  | { kind: "arrow"; arrow: ArrowKind; above: string; below: string };

export interface ReactionRow {
  /** 原始行號（1 起算，區塊內） */
  line: number;
  tokens: ReactionToken[];
  /** 以箭頭開頭：接續上一列 */
  continues: boolean;
}

export interface ReactionParse {
  rows: ReactionRow[];
  errors: Array<{ line: number; message: string }>;
}

/** 以空白分開，但方括號與雙引號裡的空白不分開。 */
export function splitTokens(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  let quote = false;
  for (const ch of line) {
    if (ch === '"') quote = !quote;
    else if (!quote && ch === "[") depth++;
    else if (!quote && ch === "]") depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0 && !quote) {
      if (cur) out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function conditions(s: string): { above: string; below: string } {
  const parts = [...s.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1].trim());
  return { above: parts[0] ?? "", below: parts[1] ?? "" };
}

export function parseArrow(tok: string): { arrow: ArrowKind; above: string; below: string } | null {
  if (tok === "-->") return { arrow: "forward", above: "", below: "" };
  if (tok === "<=>") return { arrow: "equilibrium", above: "", below: "" };
  if (tok === "<->") return { arrow: "resonance", above: "", below: "" };
  if (tok === "==>") return { arrow: "retro", above: "", below: "" };
  let m = /^--((?:\[[^\]]*\]){1,2})-->$/.exec(tok);
  if (m) return { arrow: "forward", ...conditions(m[1]) };
  m = /^<=((?:\[[^\]]*\]){1,2})=>$/.exec(tok);
  if (m) return { arrow: "equilibrium", ...conditions(m[1]) };
  return null;
}

export function parseReaction(text: string): ReactionParse {
  const rows: ReactionRow[] = [];
  const errors: ReactionParse["errors"] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const lineNo = i + 1;
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const err = (message: string) => errors.push({ line: lineNo, message });
    const tokens: ReactionToken[] = [];
    let coef: string | undefined;
    let ok = true;
    for (const tok of splitTokens(line)) {
      const arrow = parseArrow(tok);
      const prev = tokens[tokens.length - 1];
      if (arrow) {
        if (coef) return err(`係數「${coef}」後面少了物種`);
        if (prev && prev.kind !== "species") {
          ok = false;
          return err("箭頭前面少了物種");
        }
        tokens.push({ kind: "arrow", ...arrow });
        continue;
      }
      if (tok === "+") {
        if (coef || !prev || prev.kind !== "species") {
          ok = false;
          return err("「+」前面少了物種");
        }
        tokens.push({ kind: "plus" });
        continue;
      }
      const label = /^\{([^{}\s]+)\}$/.exec(tok);
      if (label) {
        if (!prev || prev.kind !== "species" || coef) {
          ok = false;
          return err(`化合物編號「${tok}」要接在物種後面`);
        }
        prev.label = label[1];
        continue;
      }
      if (/^\d+$/.test(tok)) {
        coef = tok;
        continue;
      }
      let species: ReactionToken | null = null;
      if (/^".*"$/.test(tok) && tok.length >= 2) species = { kind: "species", species: "text", value: tok.slice(1, -1) };
      else if (SMILES_CHARS.test(tok) && !/^[-=<>]+$/.test(tok)) species = { kind: "species", species: "smiles", value: tok };
      if (!species) {
        ok = false;
        return err(`看不懂「${tok}」：物種要寫 SMILES 或 "文字"，箭頭要寫 -->、<=>、<->、==> 或 --[條件]-->`);
      }
      if (prev && prev.kind === "species") {
        ok = false;
        return err("兩個物種之間要有「 + 」或箭頭");
      }
      if (coef) species.coef = coef;
      coef = undefined;
      tokens.push(species);
    }
    if (!ok) return;
    if (coef) return err(`係數「${coef}」後面少了物種`);
    const last = tokens[tokens.length - 1];
    if (!last) return;
    if (last.kind === "plus") return err("「+」後面少了物種");
    if (last.kind === "arrow") return err("箭頭後面少了物種");
    const continues = tokens[0].kind === "arrow";
    if (continues && rows.length === 0) return err("第一列不能以箭頭開頭");
    rows.push({ line: lineNo, tokens, continues });
  });
  return { rows, errors };
}

/** 轉成化學圖 JSON：每一列一行，列與列之間換列。 */
export function reactionToSpec(parse: ReactionParse): ChemSpec {
  const items: ChemItem[] = [];
  parse.rows.forEach((row, r) => {
    if (r > 0) items.push({ type: "break" });
    row.tokens.forEach((t, k) => {
      if (t.kind === "plus") items.push({ type: "plus" });
      else if (t.kind === "arrow") items.push({ type: "arrow", kind: t.arrow, above: t.above || undefined, below: t.below || undefined });
      else {
        if (t.coef) items.push({ type: "text", text: t.coef });
        if (t.species === "text") items.push({ type: "text", text: t.value });
        else items.push({ type: "mol", id: `r${r + 1}s${k + 1}`, smiles: t.value, label: t.label });
      }
    });
  });
  return { items };
}
