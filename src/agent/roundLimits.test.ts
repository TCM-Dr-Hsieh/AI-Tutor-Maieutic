/**
 * 每一輪畫圖、AI 產圖、動畫的次數上限（2026-11-26 使用者定案）：拆成三個、設定可以調（1～50）；
 * 系統提示、工具說明、動畫指引寫的是設定的數字（原本寫死 4、10）。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { executeTool, toolsForMode, type TurnState, type WhiteboardHost } from "./tools";
import { clampLimit, DEFAULT_ROUND_LIMITS, fillLimits, LIMIT_TOKENS, ROUND_LIMIT_RANGE, type RoundLimits } from "./roundLimits";
import { systemFor } from "./loop";
import { systemPrompt } from "./prompt";
import { buildSystemPrompt, type SessionPromptInput } from "./sessionPrompt";
import { mentorSystemPrompt } from "../mentor/prompt";
import { GUIDES } from "./guides";
import { DEFAULT_SETTINGS, roundLimits } from "../lib/settings";

function host(): WhiteboardHost & { board: string } {
  const figures = new Map<string, string>();
  const h = {
    board: "第一行",
    getMarkdown: () => h.board,
    applyAgentEdit(md: string) {
      h.board = md;
    },
    saveFigure: (p: string, svg: string) => void figures.set(p, svg),
    getFigure: (p: string) => figures.get(p),
    svgToPng: async () => "data:image/png;base64,AAAA",
    generateImage: async () => ({ dataUrl: "data:image/png;base64,AAAA", width: 100, height: 80 }),
  };
  return h;
}

const STATIC = { spec: { elements: [{ type: "point", at: [0, 0] }] }, caption: "點" };
const ANIM = { spec: { animation: { duration: 2 }, elements: [{ type: "point", at: [0, 0], animate: { x: [0, 1] } }] }, caption: "動畫" };
const LESSON: SessionPromptInput = { kind: "notes", pack: { title: "測試", language: "zh-TW", subjectProfile: "science", audience: "高中" }, guidance: "", lecture: { title: "一講", objectives: ["目標一"] } };
const run = (name: string, args: Record<string, unknown>, h: WhiteboardHost, turn: TurnState) => executeTool(name, args, h, turn);

describe("三個上限分開算", () => {
  it("畫圖（圖形、標籤）、AI 產圖（產圖、微調）、動畫各自計次；用完一個不影響另外兩個", async () => {
    const h = host();
    const turn: TurnState = { mode: "chat", boardEdits: 0, limits: { draw: 2, image: 1, anim: 3 } };
    // AI 產圖 1 次
    const gen = await run("generate_image", { prompt: "a heart", caption: "心臟", insert_before_line: 1 }, h, turn);
    expect(gen.ok).toBe(true);
    const path = /\((figures\/[^)]+)\)/.exec(h.board)![1];
    // 第 2 次產圖（微調也算）被擋
    const edit = await run("edit_image", { path, prompt: "make it red" }, h, turn);
    expect(edit.ok).toBe(false);
    expect(edit.content).toContain("這一輪已經 AI 產圖 1 次");
    // 畫圖：標籤算畫圖，不算產圖
    expect((await run("annotate_image", { path, labels: [{ text: "右心房", at: [0.1, 0.4], pointTo: [0.3, 0.45] }] }, h, turn)).ok).toBe(true);
    expect((await run("draw_figure", STATIC, h, turn)).ok).toBe(true);
    const draw3 = await run("draw_figure", STATIC, h, turn);
    expect(draw3.ok).toBe(false);
    expect(draw3.content).toContain("這一輪已經畫了 2 次");
    // 動畫照樣 3 次
    for (let i = 0; i < 3; i++) expect((await run("draw_figure", ANIM, h, turn)).ok, `第 ${i + 1} 次動畫`).toBe(true);
    const anim4 = await run("draw_figure", ANIM, h, turn);
    expect(anim4.ok).toBe(false);
    expect(anim4.content).toContain("已經做了 3 次動畫");
    expect([turn.drawCalls, turn.imageCalls, turn.animCalls]).toEqual([3, 2, 4]);
  });

  it("產圖用完了照樣可以畫圖形；圖形用完了照樣可以產圖", async () => {
    const h = host();
    const turn: TurnState = { mode: "chat", boardEdits: 0, limits: { draw: 1, image: 1, anim: 1 } };
    expect((await run("draw_figure", STATIC, h, turn)).ok).toBe(true);
    expect((await run("draw_figure", STATIC, h, turn)).ok).toBe(false);
    expect((await run("generate_image", { prompt: "a cell", caption: "細胞", insert_before_line: 1 }, h, turn)).ok).toBe(true);
  });

  it("沒給上限（開發入口、測試直接呼叫）：用預設 4、4、10", async () => {
    expect(DEFAULT_ROUND_LIMITS).toEqual({ draw: 4, image: 4, anim: 10 });
    const h = host();
    // 對話模式（教學模式每輪只能改白板兩次，會先被那條規則擋下）
    const turn: TurnState = { mode: "chat", boardEdits: 0 };
    for (let i = 0; i < 4; i++) expect((await run("draw_figure", STATIC, h, turn)).ok).toBe(true);
    expect((await run("draw_figure", STATIC, h, turn)).content).toContain("這一輪已經畫了 4 次");
    for (let i = 0; i < 4; i++) expect((await run("generate_image", { prompt: "x", caption: "x", insert_before_line: 1 }, h, turn)).ok).toBe(true);
    expect((await run("generate_image", { prompt: "x", caption: "x", insert_before_line: 1 }, h, turn)).content).toContain("這一輪已經 AI 產圖 4 次");
    for (let i = 0; i < 10; i++) expect((await run("draw_figure", ANIM, h, turn)).ok).toBe(true);
    expect((await run("draw_figure", ANIM, h, turn)).content).toContain("已經做了 10 次動畫");
  });

  it("上限可以設到 50", async () => {
    const h = host();
    const turn: TurnState = { mode: "teach", boardEdits: 0, limits: { draw: 50, image: 1, anim: 1 } };
    for (let i = 0; i < 50; i++) expect((await run("draw_figure", STATIC, h, turn)).ok, `第 ${i + 1} 次`).toBe(true);
    expect((await run("draw_figure", STATIC, h, turn)).ok).toBe(false);
  });
});

describe("設定", () => {
  it("預設 4、4、10；範圍 1～50；不是數字、空白、0 用預設，超出範圍收進範圍", () => {
    expect(ROUND_LIMIT_RANGE).toEqual({ min: 1, max: 50 });
    expect(roundLimits(DEFAULT_SETTINGS)).toEqual({ draw: 4, image: 4, anim: 10 });
    // 0、負數和空白一樣用預設（和「每輪最多步驟」一樣；欄位清空時是 0：第一次檢查 P3）
    expect(roundLimits({ ...DEFAULT_SETTINGS, drawLimit: 0, imageLimit: 51, animLimit: 7.6 })).toEqual({ draw: 4, image: 50, anim: 8 });
    expect([clampLimit(-3, 4), clampLimit(0.4, 4), clampLimit(1, 4)]).toEqual([4, 1, 1]);
    expect(roundLimits({ ...DEFAULT_SETTINGS, drawLimit: Number.NaN, imageLimit: undefined as unknown as number, animLimit: "" as unknown as number })).toEqual({ draw: 4, image: 4, anim: 10 });
    expect(clampLimit("12", 4)).toBe(12);
  });
});

describe("寫給 AI 的說明用設定的數字", () => {
  const L: RoundLimits = { draw: 7, image: 3, anim: 23 };
  const noToken = (text: string) => expect(Object.keys(LIMIT_TOKENS).some((t) => text.includes(t)), "還有沒換掉的佔位符").toBe(false);

  it("draw_figure 的工具說明：動畫寫設定的次數；沒有剩下的佔位符", () => {
    const defs = toolsForMode("teach", { limits: L, imageGen: true });
    const draw = defs.find((d) => d.function.name === "draw_figure")!.function.description;
    expect(draw).toContain("每一輪最多 23 次（含重畫");
    expect(draw).toContain("畫圖類工具的 7 次");
    for (const d of defs) noToken(d.function.description);
    // 沒給上限時用預設
    expect(toolsForMode("teach", {}).find((d) => d.function.name === "draw_figure")!.function.description).toContain("每一輪最多 10 次（含重畫");
  });

  it("家教、總導師的系統提示（送出前換成設定的數字）", () => {
    const tutor = systemFor({ limits: L } as Parameters<typeof systemFor>[0]);
    expect(tutor).toContain("每一輪最多 23 次（含重畫");
    expect(tutor).toContain("annotate_image）最多 7 次");
    expect(tutor).toContain("AI 產圖（generate_image、edit_image）最多 3 次");
    noToken(tutor);
    const session = systemFor({ limits: L, context: { system: buildSystemPrompt(LESSON), text: "", ack: "", images: [] } } as unknown as Parameters<typeof systemFor>[0]);
    expect(session).toContain("每一輪最多 23 次（含重畫");
    noToken(session);
    const mentor = systemFor({ limits: L, context: { system: mentorSystemPrompt(), text: "", ack: "", images: [] } } as unknown as Parameters<typeof systemFor>[0]);
    expect(mentor).toContain("每一輪最多 23 次");
    noToken(mentor);
  });

  it("系統提示、工具說明的原文寫佔位符，不再寫死數字", () => {
    for (const [name, text] of [
      ["prompt.ts", systemPrompt()],
      ["sessionPrompt.ts", buildSystemPrompt(LESSON)],
      ["mentor/prompt.ts", mentorSystemPrompt()],
    ] as const) {
      expect(text, name).toContain("{{動畫上限}}");
      expect(text, name).not.toMatch(/每一輪最多 \d+ 次（含重畫|畫圖類工具最多 \d+ 次|畫圖類工具的 \d+ 次/);
    }
    const dsl = readFileSync("src/figure/dsl.ts", "utf8");
    expect(dsl).toContain("每一輪最多 {{動畫上限}} 次（含重畫；不算進畫圖類工具的 {{畫圖上限}} 次）");
  });

  it("動畫指引：原文不寫次數（拿原文比對指引有沒有載入），次數寫在最後的「目前的狀態」", async () => {
    expect(GUIDES.animation.text).not.toMatch(/\d+ 次動畫|每輪 \d+ 次/);
    expect(GUIDES.animation.text).not.toContain("{{");
    const turn: TurnState = { mode: "teach", boardEdits: 0, limits: L };
    const r = await executeTool("read_tool_guide", { names: ["animation"] }, host(), turn);
    expect(r.content).toContain(GUIDES.animation.text.trim());
    expect(r.content).toMatch(/## 目前的狀態[\s\S]*- 這一輪最多 23 次動畫（含重畫；不算進畫圖的 7 次；設定可以調）。/);
  });

  it("家教、總導師執行時帶著設定的上限；loop 把它交給工具（結構檢查）", () => {
    for (const file of ["src/app/SessionView.tsx", "src/mentor/MentorView.tsx"]) expect(readFileSync(file, "utf8"), file).toContain("        limits: roundLimits(conn.settings),\n");
    expect(readFileSync("src/agent/loop.ts", "utf8")).toMatch(/function toolOptions\(opts: RunOptions\): ToolOptions \{\s+return \{\s+limits: opts\.limits,/);
  });

  it("fillLimits：三個佔位符都換掉；同一個出現好幾次也都換", () => {
    expect(fillLimits("{{畫圖上限}}/{{產圖上限}}/{{動畫上限}}/{{動畫上限}}", L)).toBe("7/3/23/23");
    expect(fillLimits("{{畫圖上限}}")).toBe("4");
  });
});
