// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 化學圖 JSON（docs/chem.md §2）：型別與結構檢查（不需要 RDKit）。
 */

export type ArrowKind = "forward" | "equilibrium" | "resonance" | "retro";

export interface MolItem {
  type: "mol";
  id: string;
  smiles?: string;
  molfile?: string;
  label?: string;
  bracket?: "intermediate" | "ts";
  /** 顯示 R/S、E/Z */
  showCIP?: boolean;
}
export interface PlusItem {
  type: "plus";
}
export interface ArrowItem {
  type: "arrow";
  kind?: ArrowKind;
  above?: string;
  below?: string;
}
export interface TextItem {
  type: "text";
  text: string;
}
export interface BreakItem {
  type: "break";
}

export interface NewmanSpec {
  projection: "newman";
  front: string[];
  back: string[];
  angle?: number;
}
export interface ChairSpec {
  projection: "chair";
  substituents?: Record<string, { axial?: string; equatorial?: string }>;
  numbers?: boolean;
}
export interface FischerSpec {
  projection: "fischer";
  top?: string;
  rows: string[][];
  bottom?: string;
}
export interface HaworthSpec {
  projection: "haworth";
  ring?: "pyranose" | "furanose";
  substituents?: Record<string, { up?: string; down?: string }>;
}
export type ProjectionSpec = NewmanSpec | ChairSpec | FischerSpec | HaworthSpec;
export type ProjectionItem = { type: "projection"; label?: string } & ProjectionSpec;

export type ChemItem = MolItem | PlusItem | ArrowItem | TextItem | BreakItem | ProjectionItem;

export interface AtomRef {
  mol: string;
  atom: number;
}
export interface BondRef {
  mol: string;
  bond: [number, number];
}
export interface BetweenRef {
  between: [AtomRef, AtomRef];
}
export type ElectronEnd = AtomRef | BondRef | BetweenRef;

export interface ElectronArrow {
  from: AtomRef | BondRef;
  to: ElectronEnd;
  kind?: "pair" | "single";
  bend?: "left" | "right";
  color?: string;
}

export interface Annotation {
  mol: string;
  atom: number;
  lonePairs?: number;
  partial?: "+" | "-";
  radical?: boolean;
  note?: string;
}

export interface ChemSpec {
  items: ChemItem[];
  electrons?: ElectronArrow[];
  annotations?: Annotation[];
  caption?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isPosInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

function checkAtomRef(v: unknown, where: string, mols: Set<string>, errors: string[]): v is AtomRef {
  if (!isObj(v) || !isStr(v.mol) || !isPosInt(v.atom)) {
    errors.push(`${where} 要寫成 { "mol": 分子 id, "atom": 原子編號 }`);
    return false;
  }
  if (!mols.has(v.mol)) errors.push(`${where} 的分子「${v.mol}」不在 items 裡`);
  return true;
}

function checkEnd(v: unknown, where: string, mols: Set<string>, errors: string[], allowBetween: boolean): void {
  if (!isObj(v)) {
    errors.push(`${where} 必須是物件`);
    return;
  }
  if ("between" in v) {
    if (!allowBetween) errors.push(`${where} 不能用 between`);
    else if (!Array.isArray(v.between) || v.between.length !== 2) errors.push(`${where}.between 要有兩個原子`);
    else v.between.forEach((r, i) => checkAtomRef(r, `${where}.between[${i}]`, mols, errors));
    return;
  }
  if ("bond" in v) {
    if (!isStr(v.mol) || !Array.isArray(v.bond) || v.bond.length !== 2 || !v.bond.every(isPosInt)) errors.push(`${where} 的鍵要寫成 { "mol", "bond": [原子編號, 原子編號] }`);
    else if (!mols.has(v.mol)) errors.push(`${where} 的分子「${v.mol}」不在 items 裡`);
    return;
  }
  checkAtomRef(v, where, mols, errors);
}

/** 檢查化學圖 JSON 的結構（SMILES 是否畫得出來由畫圖時檢查）。 */
export function checkSpec(raw: unknown): { spec: ChemSpec | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw) || !Array.isArray(raw.items)) return { spec: null, errors: ["化學圖必須是 { \"items\": [...] }"] };
  if (raw.items.length === 0) errors.push("items 是空的");
  const mols = new Set<string>();
  raw.items.forEach((it, i) => {
    const w = `items[${i}]`;
    if (!isObj(it) || !isStr(it.type)) {
      errors.push(`${w} 缺少 type`);
      return;
    }
    switch (it.type) {
      case "mol":
        if (!isStr(it.id) || !it.id) errors.push(`${w} 缺少 id`);
        else if (mols.has(it.id)) errors.push(`${w} 的 id「${it.id}」重複`);
        else mols.add(it.id);
        if (!isStr(it.smiles) && !isStr(it.molfile)) errors.push(`${w} 要有 smiles 或 molfile`);
        if (it.bracket !== undefined && it.bracket !== "intermediate" && it.bracket !== "ts") errors.push(`${w}.bracket 只能是 intermediate 或 ts`);
        break;
      case "arrow":
        if (it.kind !== undefined && !["forward", "equilibrium", "resonance", "retro"].includes(it.kind as string)) errors.push(`${w}.kind 只能是 forward、equilibrium、resonance、retro`);
        break;
      case "text":
        if (!isStr(it.text)) errors.push(`${w} 缺少 text`);
        break;
      case "projection":
        if (!["newman", "chair", "fischer", "haworth"].includes(it.projection as string)) errors.push(`${w}.projection 只能是 newman、chair、fischer、haworth`);
        else if (it.projection === "newman" && (!Array.isArray(it.front) || !Array.isArray(it.back))) errors.push(`${w}（newman）要有 front 與 back`);
        else if (it.projection === "fischer" && !Array.isArray(it.rows)) errors.push(`${w}（fischer）要有 rows`);
        break;
      case "plus":
      case "break":
        break;
      default:
        errors.push(`${w} 的 type「${it.type}」不認得`);
    }
  });
  if (raw.electrons !== undefined) {
    if (!Array.isArray(raw.electrons)) errors.push("electrons 必須是陣列");
    else
      raw.electrons.forEach((e, i) => {
        if (!isObj(e)) return errors.push(`electrons[${i}] 必須是物件`);
        checkEnd(e.from, `electrons[${i}].from`, mols, errors, false);
        checkEnd(e.to, `electrons[${i}].to`, mols, errors, true);
        if (e.kind !== undefined && e.kind !== "pair" && e.kind !== "single") errors.push(`electrons[${i}].kind 只能是 pair 或 single`);
      });
  }
  if (raw.annotations !== undefined) {
    if (!Array.isArray(raw.annotations)) errors.push("annotations 必須是陣列");
    else raw.annotations.forEach((a, i) => checkAtomRef(a, `annotations[${i}]`, mols, errors));
  }
  return { spec: errors.length ? null : (raw as unknown as ChemSpec), errors };
}

/** 圖上所有分子的 SMILES 或 molfile（評分時找「學生畫的結構」）。 */
export function specMolecules(spec: ChemSpec): string[] {
  return spec.items.flatMap((it) => (it.type === "mol" ? [it.molfile ?? it.smiles ?? ""] : [])).filter(Boolean);
}
