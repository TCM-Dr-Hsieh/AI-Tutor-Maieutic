// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 3D 構形（SPEC §9.1.5）：OpenChemLib 的 ConformerGenerator，離線、任何分子都可以。
 * RDKit.js（MinimalLib）沒有 3D 嵌入，所以這裡用 OpenChemLib。只在打開 3D 檢視時載入。
 */
type OCLModule = typeof import("openchemlib");

let ready: Promise<OCLModule> | null = null;

async function loadOCL(): Promise<OCLModule> {
  ready ??= (async () => {
    const OCL = await import("openchemlib");
    let resources: string;
    if (typeof window !== "undefined") {
      // resources.json 沒有列在套件的 exports，用相對路徑讓 Vite 當成資源輸出
      const url = new URL("../../node_modules/openchemlib/dist/resources.json", import.meta.url);
      resources = await (await fetch(url)).text();
    } else {
      const { readFile } = await import("node:fs/promises");
      resources = await readFile("node_modules/openchemlib/dist/resources.json", "utf8");
    }
    OCL.Resources.register(resources);
    return OCL;
  })().catch((e: unknown) => {
    ready = null;
    throw new Error(`3D 模組（OpenChemLib）載入失敗：${(e as Error).message}`);
  });
  return ready;
}

/** SMILES 或 molfile → 含 3D 座標與氫原子的 molfile（給 3Dmol.js）。 */
export async function conformerMolfile(input: string, seed = 42): Promise<string> {
  const OCL = await loadOCL();
  // molfile 的第一行（標題）可以是空白，不能 trim
  const mol = input.includes("\n") ? OCL.Molecule.fromMolfile(input) : OCL.Molecule.fromSmiles(input.trim().replace(/\[([^\]]*?):\d+\]/g, "[$1]"));
  if (mol.getAllAtoms() === 0) throw new Error("讀不出這個分子的結構。");
  const conf = new OCL.ConformerGenerator(seed).getOneConformerAsMolecule(mol);
  if (!conf) throw new Error("無法產生這個分子的 3D 構形。");
  return conf.toMolfile();
}
