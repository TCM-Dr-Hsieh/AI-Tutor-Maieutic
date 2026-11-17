import { mkdirSync, writeFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { loadRDKit, type RDKit } from "./rdkit";
import { parseArrow, parseReaction, reactionToSpec, splitTokens } from "./reaction";
import { renderChemWith } from "./render";
import { checkSpec, type ChemSpec } from "./spec";
import { chemLines, chemRuns } from "./textFormat";

let rd: RDKit;
beforeAll(async () => {
  rd = await loadRDKit();
}, 30_000);

/** 範例圖存到 playground/（不進版本控制），方便用瀏覽器檢查 */
function sample(name: string, svg: string) {
  mkdirSync("playground/chem-samples", { recursive: true });
  writeFileSync(`playground/chem-samples/${name}.svg`, svg);
}

describe("條件文字", () => {
  it("下標、上標、分行", () => {
    expect(chemRuns("H2SO4")).toEqual([
      { text: "H", kind: "normal" },
      { text: "2", kind: "sub" },
      { text: "SO", kind: "normal" },
      { text: "4", kind: "sub" },
    ]);
    expect(chemRuns("H3O+").map((r) => r.kind)).toEqual(["normal", "sub", "normal", "sup"]);
    expect(chemRuns("Fe2+")).toEqual([
      { text: "Fe", kind: "normal" },
      { text: "2+", kind: "sup" },
    ]);
    expect(chemRuns("OH-")[1]).toEqual({ text: "−", kind: "sup" });
    expect(chemRuns("(CH3)2CO").filter((r) => r.kind === "sub").map((r) => r.text)).toEqual(["3", "2"]);
    expect(chemRuns("-78 °C").every((r) => r.kind === "normal")).toBe(true);
    expect(chemLines("1) O3; 2) Zn, H2O")).toHaveLength(2);
  });
});

describe("```reaction 語法", () => {
  it("切開記號：方括號與引號裡的空白不切", () => {
    expect(splitTokens('A --[1) O3; 2) Zn, H2O]--> "crude product" {2}')).toEqual(["A", "--[1) O3; 2) Zn, H2O]-->", '"crude product"', "{2}"]);
  });
  it("箭頭", () => {
    expect(parseArrow("-->")).toEqual({ arrow: "forward", above: "", below: "" });
    expect(parseArrow("--[H2SO4][Δ]-->")).toEqual({ arrow: "forward", above: "H2SO4", below: "Δ" });
    expect(parseArrow("--[][Δ]-->")).toEqual({ arrow: "forward", above: "", below: "Δ" });
    expect(parseArrow("<=[H+]=>")).toEqual({ arrow: "equilibrium", above: "H+", below: "" });
    expect(parseArrow("<->")?.arrow).toBe("resonance");
    expect(parseArrow("->")).toBeNull();
  });
  it("多列、接續、係數、編號、文字、註解", () => {
    const p = parseReaction(`# 註解
OC1CCCCC1 {1} --[H2SO4][Δ]--> C1=CCCCC1 {2} + O

--[Br2][CCl4]--> BrC1CCCCC1Br
2 CCO --> "product"`);
    expect(p.errors).toEqual([]);
    expect(p.rows.map((r) => [r.line, r.continues, r.tokens.length])).toEqual([
      [2, false, 5],
      [4, true, 2],
      [5, false, 3],
    ]);
    const spec = reactionToSpec(p);
    expect(spec.items.map((i) => i.type)).toEqual(["mol", "arrow", "mol", "plus", "mol", "break", "arrow", "mol", "break", "text", "mol", "arrow", "text"]);
    expect(spec.items[0]).toMatchObject({ type: "mol", smiles: "OC1CCCCC1", label: "1" });
  });
  it("語法錯誤", () => {
    const p = parseReaction(`CCO CCC
CCO +
--> CCO
CCO -> CC
{1} CCO
CCO -->`);
    expect(p.errors.map((e) => e.line)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(p.errors[0].message).toBe("兩個物種之間要有「 + 」或箭頭");
    expect(p.errors[2].message).toBe("第一列不能以箭頭開頭");
  });
});

describe("化學圖 JSON 檢查", () => {
  it("結構錯誤", () => {
    expect(checkSpec({}).errors[0]).toContain("items");
    const r = checkSpec({
      items: [{ type: "mol", id: "a", smiles: "CCO" }, { type: "mol", id: "a" }, { type: "bad" }],
      electrons: [{ from: { mol: "x", atom: 1 }, to: { between: [{ mol: "a", atom: 1 }] } }],
    });
    expect(r.spec).toBeNull();
    expect(r.errors).toEqual([
      "items[1] 的 id「a」重複",
      "items[1] 要有 smiles 或 molfile",
      "items[2] 的 type「bad」不認得",
      "electrons[0].from 的分子「x」不在 items 裡",
      "electrons[0].to.between 要有兩個原子",
    ]);
  });
});

describe("畫圖", () => {
  it("醯氯的加成－脫去機構：電子箭頭、孤對電子、δ±、中間體方括號", () => {
    const spec: ChemSpec = {
      items: [
        { type: "mol", id: "a", smiles: "[OH-:1]" },
        { type: "plus" },
        { type: "mol", id: "b", smiles: "C[C:2](=[O:3])[Cl:4]", label: "1" },
        { type: "arrow", kind: "forward" },
        { type: "mol", id: "c", smiles: "C[C:2]([O-:3])([OH:1])[Cl:4]", bracket: "intermediate", label: "2" },
        { type: "break" },
        { type: "arrow", kind: "forward", above: "-Cl-" },
        { type: "mol", id: "d", smiles: "CC(=O)O", label: "3" },
      ],
      electrons: [
        { from: { mol: "a", atom: 1 }, to: { mol: "b", atom: 2 } },
        { from: { mol: "b", bond: [2, 3] }, to: { mol: "b", atom: 3 } },
        { from: { mol: "c", atom: 3 }, to: { mol: "c", bond: [2, 3] } },
        { from: { mol: "c", bond: [2, 4] }, to: { mol: "c", atom: 4 } },
      ],
      annotations: [
        { mol: "a", atom: 1, lonePairs: 3 },
        { mol: "b", atom: 2, partial: "+" },
        { mol: "b", atom: 3, partial: "-" },
        { mol: "c", atom: 3, lonePairs: 3 },
      ],
    };
    const r = renderChemWith(rd, spec);
    sample("mechanism", r.svg);
    expect(r.warnings).toEqual([]);
    expect(r.svg).not.toContain("<ellipse");
    expect((r.svg.match(/stroke="#d22"/g) ?? []).length).toBe(4);
    const c2 = r.atoms.find((a) => a.mol === "b" && a.ref === 2)!;
    expect(c2.symbol).toBe("C");
    expect(r.atoms.filter((a) => a.mol === "c")).toHaveLength(5);
    expect(r.width).toBeLessThanOrEqual(960);
  });
  it("找不到的原子與畫不出的分子回報在 warnings，其他照畫", () => {
    const r = renderChemWith(rd, {
      items: [
        { type: "mol", id: "a", smiles: "CC[O:1]" },
        { type: "mol", id: "b", smiles: "C1CC" },
      ],
      electrons: [{ from: { mol: "a", atom: 9 }, to: { mol: "a", atom: 1 } }],
    });
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings[0]).toContain("畫不出來");
    expect(r.warnings[1]).toContain("原子 9");
  });
  it("反應式區塊與投影式", () => {
    const rx = renderChemWith(rd, reactionToSpec(parseReaction("OC1CCCCC1 {1} --[H2SO4][Δ]--> C1=CCCCC1 {2} + O\nC1=CCCCC1 --[Br2][CCl4]--> BrC1CCCCC1Br {3}")));
    sample("reaction", rx.svg);
    expect(rx.warnings).toEqual([]);
    const pj = renderChemWith(rd, {
      items: [
        { type: "projection", projection: "newman", front: ["CH3", "H", "H"], back: ["CH3", "H", "H"], angle: 180, label: "anti" },
        { type: "projection", projection: "chair", substituents: { "1": { axial: "CH3", equatorial: "H" }, "4": { equatorial: "C(CH3)3" } }, numbers: true },
        { type: "projection", projection: "fischer", top: "CHO", rows: [["H", "OH"], ["HO", "H"], ["H", "OH"], ["H", "OH"]], bottom: "CH2OH", label: "D-葡萄糖" },
        { type: "projection", projection: "haworth", ring: "pyranose", substituents: { "1": { up: "H", down: "OH" }, "2": { up: "H", down: "OH" }, "3": { up: "OH", down: "H" }, "4": { up: "H", down: "OH" }, "5": { up: "CH2OH", down: "H" } } },
      ],
    });
    sample("projections", pj.svg);
    expect(pj.warnings).toEqual([]);
  });
});
