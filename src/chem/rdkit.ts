// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * RDKit.js（MinimalLib，BSD-3）載入器：第一次用到化學功能時才下載 WASM（約 7 MB）。
 * 瀏覽器：WASM 由 Vite 當成資源輸出；Node（測試、agent-smoke）：Emscripten 自己在套件目錄找到 WASM。
 */
import type { MainModule, Mol } from "@rdkit/rdkit";

export type RDKit = MainModule;
export type { Mol };

let ready: Promise<RDKit> | null = null;

export function loadRDKit(): Promise<RDKit> {
  ready ??= (async () => {
    const mod = (await import("@rdkit/rdkit")) as unknown as { default?: (o?: unknown) => Promise<RDKit> } & ((o?: unknown) => Promise<RDKit>);
    const init = mod.default ?? mod;
    let options: Record<string, unknown> = {};
    if (typeof window !== "undefined") {
      const { default: wasmUrl } = await import("@rdkit/rdkit/RDKit_minimal.wasm?url");
      options = { locateFile: () => wasmUrl };
    }
    const rdkit = await init(options);
    rdkit.prefer_coordgen(true);
    return rdkit;
  })().catch((e: unknown) => {
    ready = null;
    throw new Error(`化學引擎（RDKit）載入失敗：${(e as Error).message}`);
  });
  return ready;
}

/** 讀分子；讀不出來回傳 null。保留明確寫出的氫原子（原子順序才會與 SMILES、molfile 一致）。 */
export function readMol(rdkit: RDKit, input: string): Mol | null {
  // molfile 的第一行（標題）可以是空白，不能 trim；SMILES 才去掉前後空白
  const text = input.includes("\n") ? input : input.trim();
  if (!text.trim()) return null;
  try {
    const mol = rdkit.get_mol(text, JSON.stringify({ removeHs: false }));
    if (!mol) return null;
    if (!mol.is_valid()) {
      mol.delete();
      return null;
    }
    return mol;
  } catch {
    return null;
  }
}

/** 用完自動釋放 WASM 記憶體。 */
export function withMol<T>(rdkit: RDKit, input: string, fn: (mol: Mol) => T): T | null {
  const mol = readMol(rdkit, input);
  if (!mol) return null;
  try {
    return fn(mol);
  } finally {
    mol.delete();
  }
}
