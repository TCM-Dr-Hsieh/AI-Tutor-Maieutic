import { beforeAll, describe, expect, it } from "vitest";
import { conformerMolfile } from "./conformer";
import { atomIndexOf, canonicalWith, describeWith, formulaOf, sameMoleculeWith, unsaturation } from "./engine";
import { hasCjk, lookupCompound, LookupError } from "./pubchem";
import { loadRDKit, type RDKit } from "./rdkit";
import { mapToIndex, smilesAtoms, stripMaps } from "./smiles";

let rd: RDKit;
beforeAll(async () => {
  rd = await loadRDKit();
}, 30_000);

describe("SMILES 文字處理", () => {
  it("依序列出原子與對應編號", () => {
    expect(smilesAtoms("C[C:2](=[O:3])Cl").map((a) => a.map)).toEqual([0, 2, 3, 0]);
    expect(smilesAtoms("Brc1ccccc1%10").length).toBe(7);
    expect(mapToIndex("[OH-:1].C[C:2](=O)Cl").get(2)).toBe(2);
    expect(stripMaps("[CH3:1][C@@H:2](O)N")).toBe("[CH3][C@@H](O)N");
  });
});

describe("化學引擎", () => {
  it("分子式、分子量、不飽和度、R/S", () => {
    const info = describeWith(rd, "C[C@H](N)C(=O)O");
    if (!info.ok) throw new Error(info.error);
    expect(info.formula).toBe("C3H7NO2");
    expect(info.mw).toBeCloseTo(89.09, 1);
    expect(info.unsaturation).toBe(1);
    expect(info.cip).toEqual([{ atom: 1, map: 0, label: "S" }]);
    expect(info.radicals).toEqual([]);
  });
  it("帶電的分子與 E/Z", () => {
    const info = describeWith(rd, "C/C=C/C(=O)[O-]");
    if (!info.ok) throw new Error(info.error);
    expect(info.formula).toBe("C4H5O2-");
    expect(info.charge).toBe(-1);
    expect(info.cipBonds[0]?.label).toBe("E");
  });
  it("方括號原子忘了寫氫：回報自由基", () => {
    const info = describeWith(rd, "[C:1][C:2](=O)O");
    if (!info.ok) throw new Error(info.error);
    expect(info.radicals[0]).toMatchObject({ atom: 0, map: 1, symbol: "C", electrons: 3 });
  });
  it("讀不出來的 SMILES", () => {
    expect(describeWith(rd, "C1CC").ok).toBe(false);
  });
  it("比對同一分子：寫法不同、明確的氫、對應編號都不影響", () => {
    expect(sameMoleculeWith(rd, "CCO", "OCC")).toBe(true);
    expect(sameMoleculeWith(rd, "CCO", "[H]OCC")).toBe(true);
    expect(sameMoleculeWith(rd, "CCO", "[CH3:1][CH2:2][OH:3]")).toBe(true);
    expect(sameMoleculeWith(rd, "CCO", "COC")).toBe(false);
  });
  it("立體化學：答案有標才比對", () => {
    expect(sameMoleculeWith(rd, "C[C@H](N)C(=O)O", "C[C@@H](N)C(=O)O")).toBe(false);
    expect(sameMoleculeWith(rd, "CC(N)C(=O)O", "C[C@@H](N)C(=O)O")).toBe(true);
    expect(sameMoleculeWith(rd, "C/C=C/C", "C/C=C\\C")).toBe(false);
  });
  it("正規化", () => {
    expect(canonicalWith(rd, "OCC")).toBe("CCO");
    expect(canonicalWith(rd, "C[C@H](N)C(=O)O", false)).toBe("CC(N)C(=O)O");
  });
  it("原子編號：SMILES 用對應編號、molfile 用原子序號", () => {
    expect(atomIndexOf("C[C:2](=O)O", 2)).toBe(1);
    expect(atomIndexOf("C[C:2](=O)O", 5)).toBeNull();
    expect(atomIndexOf("\n  RDKit\n", 3)).toBe(2);
  });
  it("分子式的 Hill 排序與不飽和度", () => {
    const f = formulaOf([{ z: 6, impHs: 3, chg: 0 }, { z: 35, impHs: 0, chg: 0 }]);
    expect(f.formula).toBe("CH3Br");
    expect(unsaturation({ C: 6, H: 6 })).toBe(4);
  });
});

describe("3D 構形", () => {
  it("OpenChemLib 產生含氫的 3D molfile", async () => {
    const mf = await conformerMolfile("C[C@H](N)C(=O)O");
    const counts = mf.split("\n")[3];
    expect(Number(counts.slice(0, 3))).toBe(13);
    const z = mf
      .split("\n")
      .slice(4, 17)
      .map((l) => Number(l.slice(20, 30)));
    expect(z.some((v) => Math.abs(v) > 0.1)).toBe(true);
  });
  it("molfile 也可以（第一行是空白標題，不能被去掉）", async () => {
    const mf = rd.get_mol("CC(=O)Cl")!.get_molblock();
    expect(mf.startsWith("\n")).toBe(true);
    const out = await conformerMolfile(mf);
    expect(Number(out.split("\n")[3].slice(0, 3))).toBe(7);
  });
});

describe("PubChem 名稱查詢", () => {
  const fake = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  it("英文名稱 → SMILES", async () => {
    const hit = await lookupCompound("ethanol", {
      fetchImpl: fake(200, { PropertyTable: { Properties: [{ CID: 702, SMILES: "CCO", MolecularFormula: "C2H6O", IUPACName: "ethanol", MolecularWeight: "46.07" }] } }),
    });
    expect(hit).toMatchObject({ cid: 702, smiles: "CCO", formula: "C2H6O", mw: 46.07 });
  });
  it("中文名稱、找不到", async () => {
    expect(hasCjk("乙醇")).toBe(true);
    await expect(lookupCompound("乙醇")).rejects.toBeInstanceOf(LookupError);
    await expect(lookupCompound("notacompound", { fetchImpl: fake(404, {}) })).rejects.toThrow("找不到");
  });
});
