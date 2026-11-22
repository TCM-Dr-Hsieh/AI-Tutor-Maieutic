// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 39 輪審查（docs/review/mixed-shapes.md §48）：
 * AI 刪了一樣的兩張圖的第一張，留下的卻是第一張的播放器 → 白板只拿到新的全文，比對（lineChanges）猜不出一樣的兩行刪了哪一個。
 * 照行號改的修改自己記留下了哪幾行（applyLineOps 的 kept → LineEditPlan），白板照這個換（plannedChanges）
 */
import { afterEach, describe, expect, it } from "vitest";
import { composePlans, executeTool, type TurnState, type WhiteboardHost } from "../agent/tools";
import { BoardController } from "../editor/board";
import { applyLineOps, lineChanges, plannedChanges, type LineEditPlan, type TextChange } from "../lib/lineOps";

const SVG_NS = "http://www.w3.org/2000/svg";
const FIG = "![a](images/a.svg)";
/** 照 CodeMirror 的規則套用：位置都是修改前的；同一個位置的照陣列的順序 */
const apply = (text: string, changes: TextChange[]) =>
  changes
    .map((c, i) => ({ c, i }))
    .sort((x, y) => y.c.from - x.c.from || y.i - x.i)
    .reduce((s, { c }) => s.slice(0, c.from) + c.insert + s.slice(c.to), text);
const ok = (r: ReturnType<typeof applyLineOps>) => {
  if (!r.ok) throw new Error(r.errors.join("；"));
  return r;
};

describe("照行號改的修改自己記留下了哪幾行", () => {
  it("檢查者的例子：一樣的兩張圖刪第一張：照修改本身改第一張那裡（比對會猜成刪第二張）", () => {
    const before = `${FIG}\n\n${FIG}\n`;
    const r = ok(applyLineOps(before, [{ op: "delete", line: 1 }, { op: "delete", line: 2 }]));
    expect(r.kept).toEqual([2, 3]);
    expect(plannedChanges(before, r.text, r.kept)).toEqual([{ from: 0, to: FIG.length + 2, insert: "" }]);
    // 比對：一樣的結果，卻是改在第二張那裡
    expect(lineChanges(before, r.text)[0].from).toBeGreaterThan(0);
    const second = ok(applyLineOps(before, [{ op: "delete", line: 3 }, { op: "delete", line: 4 }]));
    expect(second.text).toBe(r.text);
    expect(plannedChanges(before, second.text, second.kept)![0].from).toBeGreaterThan(0);
  });

  it("applyLineOps 的 kept：插入、取代的是 null，留下的是原本的行號（從 0 起）", () => {
    const r = ok(applyLineOps("a\nb\nc", [{ op: "insert", line: 1, content: "x\ny" }, { op: "replace", line: 2, content: "B" }, { op: "delete", line: 3 }]));
    expect([r.text, r.kept]).toEqual(["x\ny\na\nB", [null, null, 0, null]]);
  });

  it("對不上的 plan 不用（行數、順序、內容、超出範圍）", () => {
    expect(plannedChanges("a\nb", "a\nb", [0])).toBeNull();
    expect(plannedChanges("a\nb", "a", [0, 1])).toBeNull();
    expect(plannedChanges("a\nb", "b\na", [1, 0])).toBeNull();
    expect(plannedChanges("a\nb", "a\nc", [0, 1])).toBeNull();
    expect(plannedChanges("a\nb", "a\nb\nc", [0, 1, 2])).toBeNull();
  });

  it("隨機的行式修改（2,000 次，有很多一樣的行）：套用後一定是新的內容，留下的行一個字都不碰", () => {
    let seed = 11;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    const pool = [FIG, "", "a", FIG, ""];
    for (let k = 0; k < 2000; k++) {
      const before = Array.from({ length: 1 + rand(7) }, () => pool[rand(pool.length)]).join("\n");
      const n = before.split("\n").length;
      const used = new Set<number>();
      const ops: unknown[] = [];
      for (let m = 1 + rand(3); m > 0; m--) {
        const line = 1 + rand(n);
        const op = rand(3);
        if (op === 0) ops.push({ op: "insert", line: 1 + rand(n + 1), content: pool[rand(pool.length)] });
        else if (!used.has(line)) (used.add(line), ops.push(op === 1 ? { op: "delete", line } : { op: "replace", line, content: "z" }));
      }
      const r = applyLineOps(before, ops);
      if (!r.ok) continue;
      const changes = plannedChanges(before, r.text, r.kept)!;
      expect(apply(before, changes), JSON.stringify([before, ops])).toBe(r.text);
      // 修改之間一定隔開（接在一起的合成一個：同一個位置不會有兩個修改）
      for (let c = 1; c < changes.length; c++) expect(changes[c].from, JSON.stringify([before, ops])).toBeGreaterThan(changes[c - 1].to);
      // 留下的行（原本的位置）不在任何修改的範圍裡面（空的行沒有字可以碰：接在一起的修改可能跨過它）
      const lines = before.split("\n");
      const starts = lines.map((_, i) => lines.slice(0, i).reduce((sum, l) => sum + l.length + 1, 0));
      for (const keptLine of r.kept.filter((x): x is number => x !== null && lines[x] !== "")) {
        const [s, e] = [starts[keptLine], starts[keptLine] + lines[keptLine].length];
        expect(changes.some((c) => c.from < e && c.to > s), JSON.stringify([before, ops, keptLine])).toBe(false);
      }
    }
  });

  it("composePlans：暫存的白板改了兩次，合成相對於一開始的；改的不是上一次的結果時不給", () => {
    const before = "a\nb\nc";
    const r1 = ok(applyLineOps(before, [{ op: "delete", line: 1 }]));
    const p1 = composePlans(before, null, { base: before, kept: r1.kept });
    const r2 = ok(applyLineOps(r1.text, [{ op: "insert", line: 2, content: "x" }]));
    const p2 = composePlans(before, { md: r1.text, plan: p1 }, { base: r1.text, kept: r2.kept });
    expect(p2).toEqual({ base: before, kept: [1, null, 2] });
    expect(apply(before, plannedChanges(before, r2.text, p2!.kept)!)).toBe(r2.text);
    expect(composePlans(before, { md: r1.text, plan: p1 }, { base: "別的", kept: [] })).toBeUndefined();
    expect(composePlans(before, null, { base: "別的", kept: [] })).toBeUndefined();
  });
});

describe("白板：AI 照行號刪了一樣的兩張圖的第一張，留下第二張自己的播放器", () => {
  let board: BoardController | null = null;
  afterEach(() => {
    board?.destroy();
    board = null;
    document.body.innerHTML = "";
  });

  function open(initialText: string, review: boolean) {
    const built: SVGSVGElement[] = [];
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const b = new BoardController({
      parent,
      initialText,
      checkpoints: [],
      handlers: {
        resolveAsset: () => undefined,
        edit: () => undefined,
        animatedFigure: () => {
          const svg = document.createElementNS(SVG_NS, "svg") as SVGSVGElement;
          built.push(svg);
          return svg;
        },
      },
      onChange: () => undefined,
    });
    board = b;
    // 只用到白板的部分（畫圖、產生圖片等用不到）
    const host = {
      getMarkdown: () => b.getText(),
      applyAgentEdit: (md: string, note: string, plan?: LineEditPlan) => b.replaceAll(md, "agent", note, { plan }),
      saveFigure: () => undefined,
      getFigure: () => undefined,
      svgToPng: async () => null,
      ...(review ? { reviewWrite: async () => ({ pass: true, feedback: "（沒有問題）" }) } : {}),
    } as unknown as WhiteboardHost;
    // reveal、chat 可以改白板（hint、feynman 不行）；有 reviewWrite 時 chat 先審查再寫
    const turn: TurnState = { mode: review ? "chat" : "reveal", boardEdits: 0 };
    /** 畫面上的播放器是第幾個建立的（照身分比：空的 <svg> 用 toEqual 比都一樣） */
    const players = () => [...parent.querySelectorAll(".cm-preview-figure svg")].map((s) => built.indexOf(s as SVGSVGElement));
    return { b, host, turn, built, players };
  }

  for (const review of [false, true])
    it(`檢查者的例子：edit_whiteboard 刪第一張和後面的空行${review ? "（嚴格模式：先審查再寫）" : ""}`, async () => {
      const { b, host, turn, players } = open(`${FIG}\n\n${FIG}\n`, review);
      const out = await executeTool("edit_whiteboard", { operations: [{ op: "delete", line: 1 }, { op: "delete", line: 2 }], summary: "刪第一張" }, host, turn);
      expect(out.ok).toBe(true);
      expect(b.getText()).toBe(`${FIG}\n`);
      expect(players()).toEqual([1]);
    });

  it("刪第二張：留下第一張自己的", async () => {
    const { host, turn, players } = open(`${FIG}\n\n${FIG}\n`, false);
    await executeTool("edit_whiteboard", { operations: [{ op: "delete", line: 3 }, { op: "delete", line: 4 }] }, host, turn);
    expect(players()).toEqual([0]);
  });

  it("白板不是改之前的那一份（plan 過期）時不照 plan，改用比對", () => {
    const { b, players } = open(`${FIG}\n\n${FIG}\n`, false);
    // 這份 plan 說留下第二張，但它是別的白板的：照比對（留下第一張）
    b.replaceAll(`${FIG}\n`, "agent", "比對", { plan: { base: "別的", kept: [2, 3] } });
    expect(b.getText()).toBe(`${FIG}\n`);
    expect(players()).toEqual([0]);
  });
});
