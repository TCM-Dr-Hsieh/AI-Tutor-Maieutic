/**
 * 化學機構圖指引（SPEC §12.10）的範例都畫得出來（RDKit）、沒有警告：AI 照著寫不會一開始就錯
 */
import { readFileSync } from "node:fs";
import { beforeAll, expect, it } from "vitest";
import { loadRDKit, type RDKit } from "./rdkit";
import { renderChemWith } from "./render";
import { checkSpec } from "./spec";

let rd: RDKit;
beforeAll(async () => {
  rd = await loadRDKit();
}, 30_000);

it("每個範例都通過檢查、畫得出來、沒有警告", () => {
  const md = readFileSync("src/agent/guides/chem.md", "utf8");
  const blocks = [...md.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => m[1]);
  expect(blocks.length).toBeGreaterThanOrEqual(4);
  for (const b of blocks) {
    const { spec, errors } = checkSpec(JSON.parse(b));
    expect(errors, b.slice(0, 60)).toEqual([]);
    const r = renderChemWith(rd, spec!);
    expect(r.warnings, b.slice(0, 60)).toEqual([]);
  }
});
