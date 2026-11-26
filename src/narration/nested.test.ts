// @vitest-environment jsdom
/**
 * 實測（2026-11-26）：AI 把旁白寫在 animation 裡面（animation: {duration, narration: [...]}），
 * 程式只看 spec 最上層的 narration，結果沒有合成旁白、白板上沒有「🔊 有旁白播放」；
 * 工具回報也沒提到沒有旁白，AI 照樣跟學生說「按 🔊 有旁白播放」。
 * 修正：animation 裡的 narration、cast 搬到最上層（和 animation 並列）；動畫沒有旁白時，工具回報明講。
 */
import { describe, expect, it } from "vitest";
import { executeTool } from "../agent/tools";
import { readFigureMeta } from "../figure/svgFile";
import { DEFAULT_SETTINGS } from "../lib/settings";
import { narrationControl } from "./control";
import { liftNarration, type NarrationLine } from "./spec";

function fakeHost() {
  const saved = new Map<string, string>();
  const prepared: NarrationLine[][] = [];
  const casts: Record<string, string>[] = [];
  const host = {
    getMarkdown: () => "",
    applyAgentEdit: () => {},
    saveFigure: (p: string, svg: string) => void saved.set(p, svg),
    getFigure: (p: string) => saved.get(p),
    svgToPng: async () => null,
    generateImage: async () => ({ dataUrl: "", width: 0, height: 0 }),
    narration: {
      status: () => "",
      prepare: async (lines: NarrationLine[], cast: Record<string, string>) => {
        prepared.push(lines);
        casts.push(cast);
        return {
          meta: { engine: "system" as const, lines: lines.map(() => ({ key: null, voice: "", slot: 0 })) },
          lines: lines.map(() => ({ key: null, status: "system" as const })),
          plan: { clips: [], waits: [], lines: lines.map((l) => ({ start: l.at, end: l.at + 1, rate: 1, waited: 0, overflow: 0 })), end: 1 },
          estimated: true,
          notes: [],
        };
      },
    },
  };
  return { host, saved, prepared, casts };
}

const elements = [{ type: "point", at: ["t", 0] }];

describe("旁白寫在 animation 裡面", () => {
  it("照樣合成旁白；存下來的圖檔旁白在最上層，白板上有「🔊 有旁白播放」；回報提到旁白", async () => {
    const { host, saved, prepared, casts } = fakeHost();
    const spec = { animation: { duration: 4, loop: false, narration: [{ at: 0, text: "開始" }, { at: 2, text: "{一半@2.5}了", speaker: "老師" }], cast: { 老師: "Kore" } }, elements };
    const r = await executeTool("draw_figure", { spec, caption: "動畫" }, host as never, { mode: "chat", boardEdits: 0 });
    expect(r.ok).toBe(true);
    expect(prepared.map((ls) => ls.map((l) => l.display))).toEqual([["開始", "一半了"]]);
    expect(casts).toEqual([{ 老師: "Kore" }]);
    expect(r.content).toContain("🔊 有旁白播放");
    expect(r.content).not.toContain("沒有旁白");
    const [path, svg] = [...saved.entries()][0];
    const meta = readFigureMeta(svg)!;
    const s = meta.spec as unknown as Record<string, unknown> & { animation: Record<string, unknown> };
    expect(s.narration).toHaveLength(2);
    expect(s.cast).toEqual({ 老師: "Kore" });
    expect(s.animation).toEqual({ duration: 4, loop: false });
    expect(meta.narration?.lines).toHaveLength(2);
    expect(narrationControl(path, (p) => saved.get(p), undefined, DEFAULT_SETTINGS)).not.toBeNull();
  });

  it("寫在 animation 裡面、格式不對：一樣先擋下（不畫、不算次數）", async () => {
    const { host, saved } = fakeHost();
    const turn = { mode: "chat" as const, boardEdits: 0 };
    const r = await executeTool("draw_figure", { spec: JSON.stringify({ animation: { duration: 4, narration: [{ at: 9, text: "太晚" }] }, elements }), caption: "動畫" }, host as never, turn);
    expect(r.ok).toBe(false);
    expect(r.content).toContain("narration[0].at（9 秒）要在一輪（0～4 秒）之內");
    expect(saved.size).toBe(0);
    expect((turn as { animCalls?: number }).animCalls ?? 0).toBe(0);
  });

  it("動畫沒有旁白：回報明講（學生看不到「🔊 有旁白播放」），不會讓 AI 以為有", async () => {
    const { host } = fakeHost();
    const r = await executeTool("draw_figure", { spec: { animation: { duration: 4 }, elements }, caption: "動畫" }, host as never, { mode: "chat", boardEdits: 0 });
    expect(r.ok).toBe(true);
    expect(r.content).toContain("這張動畫沒有旁白");
    expect(r.content).not.toContain("按「🔊 有旁白播放」從頭播一次旁白");
    // subagent P3：不是要求補旁白；也不要叫學生按
    expect(r.content).toContain("不需要旁白就不用加");
    expect(r.content).toContain("不要叫學生按它");
  });

  it("subagent P3：draw_figure 的工具說明寫明 narration 和 animation 並列（不是放在 animation 裡）", async () => {
    const { FIGURE_DSL_GUIDE } = await import("../figure/dsl");
    expect(FIGURE_DSL_GUIDE).toContain("要旁白時另外加 narration（和 animation 並列，放在 spec 的最上層）");
    expect(FIGURE_DSL_GUIDE).not.toContain("可以加旁白 narration）");
    const { GUIDES } = await import("../agent/guides");
    expect(GUIDES.animation.text).toContain("放在 spec 的最上層，不是放在 animation 裡面");
  });
});

describe("liftNarration", () => {
  it("最上層已經有旁白：照用最上層的，animation 不動", () => {
    const spec = { animation: { duration: 4, narration: [{ at: 0, text: "裡面" }] }, narration: [{ at: 0, text: "外面" }] };
    expect(liftNarration(spec)).toBe(spec);
  });
  it("不是動畫、animation 裡沒有旁白：原樣回傳", () => {
    const a = { elements: [] };
    const b = { animation: { duration: 4 }, elements: [] };
    expect(liftNarration(a)).toBe(a);
    expect(liftNarration(b)).toBe(b);
  });
  it("subagent P3：最上層是空陣列、空物件（算沒有旁白）：照樣搬 animation 裡的", () => {
    expect(liftNarration({ narration: [], cast: {}, animation: { duration: 4, narration: [{ at: 0, text: "一" }], cast: { 甲: "v" } } })).toEqual({ narration: [{ at: 0, text: "一" }], cast: { 甲: "v" }, animation: { duration: 4 } });
  });
  it("只有 cast 寫在裡面：cast 搬出來", () => {
    expect(liftNarration({ animation: { duration: 4, cast: { 甲: "v" } }, narration: [{ at: 0, text: "一" }] })).toEqual({ animation: { duration: 4 }, narration: [{ at: 0, text: "一" }], cast: { 甲: "v" } });
  });
});
