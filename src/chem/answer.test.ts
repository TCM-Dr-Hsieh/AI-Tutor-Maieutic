import { describe, expect, it } from "vitest";
import type { EditSource, LineBlame } from "../lib/history";
import { wrapFigure } from "../figure/svgFile";
import { computeStats, parseAssessorReply, type AssessInput } from "../session/assess";
import { checkStructureAnswer, findStudentStructures } from "./answer";

const blameOf = (md: string, sources: Record<number, EditSource> = {}, fallback: EditSource = "typing"): LineBlame[] =>
  md.split("\n").map((text, i) => ({ text, source: sources[i + 1] ?? fallback }) as LineBlame);

describe("找出學生最後畫的結構", () => {
  it("取最後一個：反應式的最終產物；AI 寫的不算", () => {
    const md = ["```smiles", "CCO", "```", "", "```reaction", "OC1CCCCC1 --[H2SO4]--> C1=CCCCC1 + O", "```", "", "```smiles", "CC(=O)O", "```"].join("\n");
    // 最後的 smiles 區塊是 AI 寫的
    const blame = blameOf(md, { 9: "agent", 10: "agent", 11: "agent" });
    expect(findStudentStructures(md, blame, {})).toEqual({ line: 6, where: "reaction", structures: ["C1=CCCCC1", "O"] });
  });
  it("學生的化學圖：最後一個箭頭之後的分子", () => {
    const svg = wrapFigure("<svg/>", {
      format: "wb-figure",
      version: 1,
      origin: "chem",
      chem: { items: [{ type: "mol", id: "a", smiles: "CCO" }, { type: "arrow" }, { type: "mol", id: "b", smiles: "C=C" }, { type: "plus" }, { type: "mol", id: "c", smiles: "O" }] },
      createdBy: "student",
      createdAt: "",
    });
    const md = "答案如下\n\n![脫水](figures/f1.svg)";
    expect(findStudentStructures(md, blameOf(md, { 3: "figure" }), { "figures/f1.svg": svg })).toEqual({ line: 3, where: "figure", structures: ["C=C", "O"] });
    expect(findStudentStructures(md, blameOf(md, { 3: "agent" }), { "figures/f1.svg": svg })).toBeNull();
  });
});

describe("結構答案比對與評分", () => {
  it("每一個參考答案都要畫出來", async () => {
    const found = { line: 1, where: "smiles" as const, structures: ["C1=CCCCC1.O"] };
    expect((await checkStructureAnswer(["C1CCC=CC1"], found)).matched).toBe(true);
    const r = await checkStructureAnswer(["C1=CCCCC1", "CCO"], found);
    expect(r.matched).toBe(false);
    expect(r.missing).toEqual(["CCO"]);
    expect((await checkStructureAnswer(["CCO"], null)).matched).toBeNull();
  });

  it("相同 → 答案至少 2；不同 → 最多 1；沒畫結構 → 不調整", async () => {
    const base: AssessInput = {
      kind: "problem",
      lectureTitle: "x",
      objectives: [],
      problem: { title: "t", type: "short-answer", question: "q", answer: "a" },
      blame: blameOf("答案"),
      chat: [],
      checkpoints: [],
    };
    const reply = (score: number) => ({ answer: { score }, reasoning: { score: 2 }, expression: { score: 1 } });
    const stats = computeStats(base.blame, [], []);
    const ans = (input: AssessInput, s: number) => parseAssessorReply(input, stats, reply(s), false).breakdown[0];
    const same = { ...base, structure: await checkStructureAnswer(["CCO"], { line: 1, where: "smiles", structures: ["OCC"] }) };
    const diff = { ...base, structure: await checkStructureAnswer(["CCO"], { line: 1, where: "smiles", structures: ["COC"] }) };
    const none = { ...base, structure: await checkStructureAnswer(["CCO"], null) };
    expect(ans(same, 0).score).toBe(2);
    expect(ans(same, 3).score).toBe(3);
    expect(ans(diff, 3).score).toBe(1);
    expect(ans(diff, 3).note).toContain("缺少或不同");
    expect(ans(none, 3).score).toBe(3);
  });
});
