// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 虛線的長度（SPEC §11.2.4）：圖案視窗、手寫草稿（lineStyle.ts）與 AI 的繪圖 DSL（dsl.ts）共用；不用 Fabric。
 *
 * - 短虛線每段 4、間隔 3，長虛線每段 8、間隔 3，單位是線寬（最小 2）；Office 的 dash、lgDash。
 * - 這是看到的長度：圓的線頭兩邊各多出半個線寬，所以每段扣掉一個線寬、間隔加上一個線寬。
 * - 線型從每段和間隔的比例判斷（小於 1.5 是短虛線）：不另外存線型。
 */

export type DashKind = "solid" | "short" | "long";

export const DASH_OPTIONS: ReadonlyArray<{ kind: DashKind; label: string; title: string }> = [
  { kind: "solid", label: "─ 實線", title: "實線" },
  { kind: "short", label: "┄ 短虛線", title: "短虛線（每段比較短；線和形狀用，✎ 筆的筆跡不會變虛線）" },
  { kind: "long", label: "╌ 長虛線", title: "長虛線（每段比較長；線和形狀用，✎ 筆的筆跡不會變虛線）" },
];

/** 每段、間隔是幾個單位（單位是線寬） */
const PATTERN: Record<Exclude<DashKind, "solid">, [number, number]> = { short: [4, 3], long: [8, 3] };
/** 單位最小是 2：很細的線，虛線才不會密得像點線 */
const MIN_UNIT = 2;
/** 每段 ÷ 間隔小於這個是短虛線（短：0.75～1.33；長：1.75～2.67） */
const SHORT_RATIO = 1.5;

const r2 = (n: number) => Math.round(n * 100) / 100;

/** 線型的 dash 陣列（實線是 null）；roundCap：線頭是圓的 */
export function dashArray(kind: DashKind, width: number, roundCap: boolean): number[] | null {
  if (kind === "solid") return null;
  const w = Number.isFinite(width) && width > 0 ? width : 1;
  const u = Math.max(w, MIN_UNIT);
  const [d, g] = PATTERN[kind];
  return roundCap ? [r2(d * u - w), r2(g * u + w)] : [r2(d * u), r2(g * u)];
}

/** dash 陣列是哪一種線型（沒有虛線、間隔是 0 的是實線） */
export function dashKindOf(arr: unknown): DashKind {
  if (!Array.isArray(arr) || arr.length < 2) return "solid";
  const [d, g] = arr.map(Number);
  if (!(d > 0) || !(g > 0)) return "solid";
  return d / g < SHORT_RATIO ? "short" : "long";
}
