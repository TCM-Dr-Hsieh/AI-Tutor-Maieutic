// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 化學方程式（SPEC §9.1.1）：仍存成 mhchem 文字，方便比較差異，agent 也能直接讀寫。
 *
 *   $\ce{N2 + 3H2 <=>[Fe][\Delta] 2NH3}$
 *   $\ce{N2 + 3H2 -> 2NH3} \quad \Delta H = \pu{-92 kJ/mol}$     （有反應熱時）
 */

export type ArrowKind = "->" | "<=>" | "<=>>" | "<<=>" | "<->" | "<-";

export const ARROWS: Array<{ code: ArrowKind; symbol: string; label: string }> = [
  { code: "->", symbol: "→", label: "反應" },
  { code: "<=>", symbol: "⇌", label: "可逆" },
  { code: "<=>>", symbol: "⇀", label: "偏向生成物" },
  { code: "<<=>", symbol: "↽", label: "偏向反應物" },
  { code: "<->", symbol: "↔", label: "共振" },
  { code: "<-", symbol: "←", label: "逆向" },
];

/** 箭頭上下的中文要包成 \text{}，才會用一般字型顯示。 */
export function wrapCjk(s: string): string {
  return s.replace(/[　-〿㐀-鿿豈-﫿＀-￯]+/g, (m) => `{\\text{${m}}}`);
}

/** 箭頭（含上方、下方的條件）：「 ->[Fe][\Delta] 」。條件裡的方括號會破壞語法，換成圓括號。 */
export function arrowCode(kind: ArrowKind, above = "", below = ""): string {
  const clean = (s: string) => wrapCjk(s.trim().replace(/\[/g, "(").replace(/\]/g, ")"));
  const a = clean(above);
  const b = clean(below);
  if (!a && !b) return ` ${kind} `;
  return b ? ` ${kind}[${a}][${b}] ` : ` ${kind}[${a}] `;
}

export interface ChemEquation {
  /** \ce{} 裡面的內容 */
  equation: string;
  /** 反應熱（例如 -92 kJ/mol），可以空白 */
  deltaH: string;
}

export function buildChemTex(c: ChemEquation): string {
  const eq = c.equation.trim();
  if (!eq) return "";
  const dh = c.deltaH.trim().replace(/[{}]/g, "");
  return dh ? `\\ce{${eq}} \\quad \\Delta H = \\pu{${dh}}` : `\\ce{${eq}}`;
}

/** 讀回化學方程式（點白板上的式子重新編輯）；不是化學方程式就回傳 null。 */
export function parseChemTex(tex: string): ChemEquation | null {
  const s = tex.trim();
  const withDh = /^\\ce\{([\s\S]*)\}\s*\\quad\s*\\Delta H\s*=\s*\\pu\{([^{}]*)\}$/.exec(s);
  if (withDh) return { equation: withDh[1], deltaH: withDh[2] };
  const plain = /^\\ce\{([\s\S]*)\}$/.exec(s);
  return plain ? { equation: plain[1], deltaH: "" } : null;
}

/** 在游標處插入文字；回傳新的文字與游標位置。 */
export function insertAt(text: string, start: number, end: number, snippet: string): { text: string; cursor: number } {
  const s = Math.max(0, Math.min(start, text.length));
  const e = Math.max(s, Math.min(end, text.length));
  // 前後已經有空白時，不重複插入箭頭與 + 號兩邊的空白
  let ins = snippet;
  if (ins.startsWith(" ") && (s === 0 || /\s$/.test(text.slice(0, s)))) ins = ins.slice(1);
  if (ins.endsWith(" ") && /^\s/.test(text.slice(e))) ins = ins.slice(0, -1);
  return { text: text.slice(0, s) + ins + text.slice(e), cursor: s + ins.length };
}
