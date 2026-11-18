import { describe, expect, it } from "vitest";
import { readFigureMeta } from "../figure/svgFile";
import { executeTool, toolsForMode, type TurnState, type WhiteboardHost } from "./tools";

function memoryHost(initial = "# 筆記\n") {
  let md = initial;
  const figures = new Map<string, string>();
  const host: WhiteboardHost = {
    getMarkdown: () => md,
    applyAgentEdit: (m) => {
      md = m;
    },
    saveFigure: (p, svg) => figures.set(p, svg),
    getFigure: (p) => figures.get(p),
    svgToPng: async () => null,
    generateImage: async () => {
      throw new Error("no");
    },
    lookupCompound: async (name) => ({ cid: 702, name, smiles: "CCO", formula: "C2H6O", iupac: "ethanol", mw: 46.07 }),
  };
  return { host, figures, md: () => md };
}

const names = (mode: Parameters<typeof toolsForMode>[0], chem: boolean) => toolsForMode(mode, { chem }).map((t) => t.function.name);

describe("化學工具", () => {
  it("只有自然科學的學習包才提供；唯讀模式不能畫", () => {
    expect(names("step", false)).not.toContain("draw_chem");
    expect(names("step", true)).toEqual(expect.arrayContaining(["draw_chem", "chem_check", "lookup_compound"]));
    expect(names("feynman", true)).toEqual(["calculate", "view_figure", "chem_check", "lookup_compound", "reply"]);
    expect(names("teach", true).at(-1)).toBe("reply");
  });

  it("draw_chem：畫好、插入白板、metadata 存 JSON", async () => {
    const { host, figures, md } = memoryHost();
    const turn: TurnState = { mode: "chat", boardEdits: 0, chem: true };
    const chem = {
      items: [
        { type: "mol", id: "a", smiles: "[OH-:1]" },
        { type: "plus" },
        { type: "mol", id: "b", smiles: "[CH3:1][Br:2]" },
      ],
      electrons: [
        { from: { mol: "a", atom: 1 }, to: { mol: "b", atom: 1 } },
        { from: { mol: "b", bond: [1, 2] }, to: { mol: "b", atom: 2 } },
      ],
      annotations: [{ mol: "a", atom: 1, lonePairs: 3 }],
    };
    const r = await executeTool("draw_chem", { chem, caption: "SN2", insert_before_line: 2 }, host, turn);
    expect(r.ok).toBe(true);
    expect(r.modified).toBe(true);
    expect(turn.boardEdits).toBe(1);
    const path = [...figures.keys()][0];
    expect(md()).toContain(`](${path})`);
    expect(readFigureMeta(figures.get(path)!)).toMatchObject({ origin: "chem", chem: { items: chem.items } });
  });

  it("draw_chem：原子編號錯了就不建立圖檔", async () => {
    const { host, figures } = memoryHost();
    const r = await executeTool(
      "draw_chem",
      { chem: { items: [{ type: "mol", id: "a", smiles: "CC[OH:1]" }], electrons: [{ from: { mol: "a", atom: 2 }, to: { mol: "a", atom: 1 } }] }, caption: "x" },
      host,
      { mode: "chat", boardEdits: 0, chem: true },
    );
    expect(r.ok).toBe(false);
    expect(r.content).toContain("原子 2");
    expect(figures.size).toBe(0);
  });

  it("chem_check：分子式、R/S、比對答案、提醒忘了寫氫", async () => {
    const { host } = memoryHost();
    const r = await executeTool("chem_check", { smiles: ["OCC", "C[C@@H](O)CC", "[C:1]C"], compare_to: "CCO" }, host, { mode: "hint", boardEdits: 0, chem: true });
    expect(r.ok).toBe(true);
    expect(r.content).toContain("C2H6O");
    expect(r.content).toContain("與 compare_to 是同一分子 ✓");
    expect(r.content).toMatch(/R\/S：原子 #2 R/);
    expect(r.content).toContain("忘了寫氫");
  });

  it("lookup_compound：經過 host（設定關閉時 host 不提供）", async () => {
    const { host } = memoryHost();
    const ok = await executeTool("lookup_compound", { name: "ethanol" }, host, { mode: "chat", boardEdits: 0, chem: true });
    expect(ok.content).toContain("SMILES CCO");
    const off = await executeTool("lookup_compound", { name: "ethanol" }, { ...host, lookupCompound: undefined }, { mode: "chat", boardEdits: 0, chem: true });
    expect(off.ok).toBe(false);
  });

  it("沒有開化學工具時拒絕", async () => {
    const { host } = memoryHost();
    const r = await executeTool("draw_chem", { chem: { items: [] }, caption: "x" }, host, { mode: "chat", boardEdits: 0 });
    expect(r.ok).toBe(false);
  });
});
