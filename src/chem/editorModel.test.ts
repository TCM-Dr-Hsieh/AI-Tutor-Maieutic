import { beforeAll, describe, expect, it } from "vitest";
import { molfileAtoms, normalizeForEditing, remapAtoms, remapMolecule, removeItem, smilesToMolfile } from "./editorModel";
import { loadRDKit, type RDKit } from "./rdkit";
import type { ChemSpec } from "./spec";

let rd: RDKit;
beforeAll(async () => {
  rd = await loadRDKit();
}, 30_000);

const shiftMolfile = (mf: string, dx: number, dy: number) =>
  mf
    .split("\n")
    .map((l, i) => {
      const n = Number(mf.split("\n")[3].slice(0, 3));
      if (i < 4 || i >= 4 + n) return l;
      const x = (Number(l.slice(0, 10)) + dx).toFixed(4).padStart(10);
      const y = (Number(l.slice(10, 20)) + dy).toFixed(4).padStart(10);
      return x + y + l.slice(20);
    })
    .join("\n");

describe("化學編輯視窗的資料處理", () => {
  it("開啟時 SMILES → molfile，參照換成原子序號", () => {
    const spec: ChemSpec = {
      items: [
        { type: "mol", id: "a", smiles: "[OH-:1]" },
        { type: "mol", id: "b", smiles: "C[C:2](=[O:3])Cl" },
      ],
      electrons: [
        { from: { mol: "a", atom: 1 }, to: { mol: "b", atom: 2 } },
        { from: { mol: "b", bond: [2, 3] }, to: { mol: "b", atom: 3 } },
      ],
      annotations: [{ mol: "b", atom: 3, partial: "-" }],
    };
    const { spec: out, errors } = normalizeForEditing(rd, spec);
    expect(errors).toEqual([]);
    expect(out.items.every((i) => i.type !== "mol" || (i.molfile && !i.smiles))).toBe(true);
    expect(out.electrons).toEqual([
      { from: { mol: "a", atom: 1 }, to: { mol: "b", atom: 2 } },
      { from: { mol: "b", bond: [2, 3] }, to: { mol: "b", atom: 3 } },
    ]);
    expect(out.annotations).toEqual([{ mol: "b", atom: 3, partial: "-" }]);
  });

  it("Ketcher 平移整個分子、刪掉一個原子後，依位置重新對應", () => {
    const old = smilesToMolfile(rd, "CC(=O)O")!;
    expect(molfileAtoms(old).map((a) => a.el)).toEqual(["C", "C", "O", "O"]);
    const moved = shiftMolfile(old, 9.19, -6.74);
    expect([...remapAtoms(old, moved)]).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 4],
    ]);
    // 刪掉第 1 個原子（甲基）：其他原子的序號往前移
    const lines = moved.split("\n");
    const without = [lines[0], lines[1], lines[2], "  3  2  0  0  0  0  0  0  0  0999 V2000", lines[5], lines[6], lines[7], "  1  2  2  0", "  1  3  1  0", "M  END"].join("\n");
    const map = remapAtoms(old, without);
    expect(map.get(1)).toBeUndefined();
    expect(map.get(2)).toBe(1);
    expect(map.get(4)).toBe(3);
  });

  it("結構換掉後移除對應不到的參照；刪除分子一併移除參照", () => {
    const spec: ChemSpec = {
      items: [{ type: "mol", id: "a", molfile: "x" }, { type: "plus" }, { type: "mol", id: "b", molfile: "y" }],
      electrons: [
        { from: { mol: "a", atom: 1 }, to: { mol: "b", atom: 2 } },
        { from: { mol: "b", bond: [1, 2] }, to: { mol: "b", atom: 2 } },
      ],
      annotations: [{ mol: "b", atom: 1, lonePairs: 2 }],
    };
    const r1 = remapMolecule(spec, "b", new Map([[2, 5]]));
    expect(r1.removed).toBe(2);
    expect(r1.spec.electrons).toEqual([{ from: { mol: "a", atom: 1 }, to: { mol: "b", atom: 5 } }]);
    const r2 = removeItem(spec, 0);
    expect(r2.spec.items).toHaveLength(2);
    expect(r2.spec.electrons).toHaveLength(1);
    expect(r2.removed).toBe(1);
  });
});
