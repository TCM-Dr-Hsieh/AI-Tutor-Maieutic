/**
 * 工具指引（SPEC §12.10）：做動畫前要先讀「動畫製作技巧指引」；沒讀過（或被修剪掉）時 draw_figure 不畫、改回傳指引、不算次數；
 * 已經在上下文裡就不再送；旁白格式不對也不算次數
 */
import { describe, expect, it } from "vitest";
import { executeTool, type TurnState, type WhiteboardHost } from "./tools";
import { GUIDES, guideLoaded, guideText } from "./guides";
import { messagesContain } from "./loop";

const SPEC = {
  animation: { duration: 4 },
  view: { xMin: -3, xMax: 3, yMin: -1.5, yMax: 1.5 },
  elements: [{ type: "point", at: ["2*cos(t)", 0], name: "P" }],
};

function host(): WhiteboardHost & { saved: string[] } {
  const saved: string[] = [];
  let md = "第一行";
  return {
    saved,
    getMarkdown: () => md,
    applyAgentEdit: (m) => {
      md = m;
    },
    saveFigure: (p) => void saved.push(p),
    getFigure: () => undefined,
    svgToPng: async () => null,
    generateImage: async () => {
      throw new Error("no");
    },
  };
}

describe("動畫製作技巧指引", () => {
  it("全文開頭是版本標記；附上即時狀態", () => {
    const g = GUIDES.animation;
    expect(g.marker).toBe("【動畫製作技巧指引 v1】");
    const text = guideText("animation", "- 朗讀：系統語音");
    expect(text.startsWith(g.marker)).toBe(true);
    expect(text).toMatch(/## 目前的狀態\n- 朗讀：系統語音$/);
    expect(text).toMatch(/narration/);
    expect(guideText("沒有這篇")).toBe("");
  });

  it("在不在上下文裡：這一輪送過、全文還在訊息裡（被修剪掉的找不到；只有標記不算）；沒提供時當成在", () => {
    const msgs = [
      { role: "system" as const, content: "系統提示提到 read_tool_guide(\"animation\") 與「動畫製作技巧指引」" },
      { role: "tool" as const, content: "（第 2 步 read_tool_guide：結果已省略以節省空間；需要時再執行一次）", tool_call_id: "1" },
    ];
    const has = (t: string) => messagesContain(msgs as never, t);
    const sent = new Set(["animation"]);
    expect(guideLoaded("animation", has, sent)).toBe(false);
    msgs.push({ role: "tool", content: guideText("animation"), tool_call_id: "2" });
    expect(guideLoaded("animation", has, sent)).toBe(true);
    expect(guideLoaded("animation", has, new Set())).toBe(false); // 全文在，但這一輪工具沒有送過（使用者貼上的）
    expect(messagesContain([{ role: "user", content: [{ type: "text", text: "abc" }] }] as never, "b")).toBe(true);
    expect(guideLoaded("animation", undefined)).toBe(true);
  });
});

describe("做動畫要先讀指引", () => {
  it("沒讀過：不畫、回傳指引（附上狀態）、不算畫圖與動畫的次數；讀過之後照常畫", async () => {
    const h = host();
    let inContext = false;
    const turn: TurnState = { mode: "teach", boardEdits: 0, hasInContext: () => inContext };
    const first = await executeTool("draw_figure", { spec: SPEC, caption: "動畫" }, h, turn);
    expect(first.ok).toBe(false);
    expect(first.content).toMatch(/這一輪還沒有讀「動畫製作技巧指引」，這次沒有畫、不算次數/);
    expect(first.content).toContain(GUIDES.animation.marker);
    // 次數上限寫在「目前的狀態」（不寫在指引原文裡：原文用來比對指引有沒有載入；2026-11-26）
    expect(first.content).toMatch(/## 目前的狀態\n- 這一輪最多 10 次動畫（含重畫；不算進畫圖的 4 次；設定可以調）。\n- 朗讀：系統語音/);
    expect([turn.drawCalls, turn.animCalls, h.saved.length]).toEqual([undefined, undefined, 0]);
    inContext = true;
    const second = await executeTool("draw_figure", { spec: SPEC, caption: "動畫" }, h, turn);
    expect(second.ok).toBe(true);
    // 動畫只算動畫的次數，不算進每輪 4 次的畫圖（2026-11-26）
    expect([turn.drawCalls, turn.animCalls, h.saved.length]).toEqual([undefined, 1, 1]);
  });

  it("靜態圖不用讀指引", async () => {
    const turn: TurnState = { mode: "teach", boardEdits: 0, hasInContext: () => false };
    const r = await executeTool("draw_figure", { spec: { ...SPEC, animation: undefined, elements: [{ type: "point", at: [0, 0] }] }, caption: "圖" }, host(), turn);
    expect(r.ok).toBe(true);
  });

  it("read_tool_guide：第一次回傳全文；已經在上下文裡只說在上面；沒有這篇時說明", async () => {
    let inContext = false;
    const turn: TurnState = { mode: "teach", boardEdits: 0, hasInContext: () => inContext };
    const a = await executeTool("read_tool_guide", { name: "animation" }, host(), turn);
    expect(a.content).toContain(GUIDES.animation.marker);
    inContext = true;
    expect((await executeTool("read_tool_guide", { name: "animation" }, host(), turn)).content).toMatch(/已經在上面/);
    expect((await executeTool("read_tool_guide", { name: "music" }, host(), turn)).content).toMatch(/沒有這個指引「music」/);
  });

  it("旁白格式不對：不畫、說明哪裡不對、不算次數", async () => {
    const turn: TurnState = { mode: "teach", boardEdits: 0, hasInContext: () => true, guidesDelivered: new Set(["animation"]) };
    const r = await executeTool("draw_figure", { spec: { ...SPEC, narration: [{ at: 9, text: "太晚了" }] }, caption: "動畫" }, host(), turn);
    expect(r.ok).toBe(false);
    expect(r.content).toMatch(/旁白（narration）的格式不對，這次沒有畫、不算次數：\n- narration\[0\]\.at（9 秒）要在一輪（0～4 秒）之內/);
    expect([turn.drawCalls, turn.animCalls]).toEqual([undefined, undefined]);
  });

  it("有旁白、沒有存聲音的地方：照系統語音估時間，回報給 AI，圖檔記下旁白", async () => {
    const h = host();
    const figures: string[] = [];
    h.saveFigure = (_p, svg) => void figures.push(svg);
    const turn: TurnState = { mode: "teach", boardEdits: 0, hasInContext: () => true, guidesDelivered: new Set(["animation"]) };
    const r = await executeTool("draw_figure", { spec: { ...SPEC, narration: [{ at: 0, text: "物體來回振動" }] }, caption: "動畫" }, h, turn);
    expect(r.ok).toBe(true);
    expect(r.content).toMatch(/旁白（系統語音，播放時現唸；時間是照每秒約 4\.5 字估的）/);
    expect(r.content).toMatch(/按「🔊 有旁白播放」從頭播一次旁白/);
    expect(figures[0]).toMatch(/"narration":\{"engine":"system"/);
  });
});
