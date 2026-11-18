import { describe, expect, it } from "vitest";
import type { ProjectIndex } from "../app/nav";
import { wrapFigure } from "../figure/svgFile";
import type { PackJson } from "../pack/types";
import { appendRecord, loadRecords, resetDeviceIdCache, type AssessmentRecord } from "../session/analytics";
import { createAttempt, loadAttempt, saveAttempt } from "../session/attempts";
import { MemoryStore } from "../storage/memory";
import { analysisMarkdown, chatMarkdown, transformNote, type ExportRenderer } from "./markdown";
import { exportUnits, safeName } from "./paths";
import { collectAttempts, exportMarkdown } from "./run";
import type { ExportSink } from "./sinks";

const pack = {
  title: "國中數學：上冊",
  overview: { title: "課程總覽" },
  chapters: [
    {
      id: "ch01",
      title: "第 1 章 整數",
      intro: { title: "第 1 章總論" },
      sections: [
        { id: "s01", number: "1-1", title: "正負數", problems: ["p01", "p02"] },
        { id: "s02", number: "1-2", title: "絕對值" },
      ],
    },
  ],
} as unknown as PackJson;
const index: ProjectIndex = { videos: new Set(), problemTitles: new Map([["ch01/s01/p01", "溫度/高度?"]]) };

const fakeRenderer: ExportRenderer = {
  svgToPng: async (svg) => (svg.includes("NOPNG") ? null : new TextEncoder().encode("PNG")),
  blockSvg: async (lang, code) => (code.includes("bad") ? null : `<svg data-lang="${lang}"/>`),
};

class MemSink implements ExportSink {
  files = new Map<string, Uint8Array | string>();
  root = "";
  async begin(name: string) {
    this.root = name;
    return name;
  }
  async write(p: string, d: Uint8Array | string) {
    this.files.set(p, d);
  }
  async finish() {
    return { location: this.root };
  }
}

describe("匯出的範圍與資料夾名稱", () => {
  it("檔名去掉不允許的字元", () => {
    expect(safeName('溫度/高度? "a" ')).toBe("溫度 高度 a");
    expect(safeName("...")).toBe("未命名");
  });
  it("依選取的節點決定範圍", () => {
    const all = exportUnits(pack, index, { kind: "project" });
    expect(all.map((u) => u.dirs.join("/"))).toEqual([
      "00 課程總覽/教學筆記",
      "01 第 1 章 整數/00 總論/教學筆記",
      "01 第 1 章 整數/01 1-1 正負數/教學筆記",
      "01 第 1 章 整數/01 1-1 正負數/經典題目/01 溫度 高度",
      "01 第 1 章 整數/01 1-1 正負數/經典題目/02 p02",
      "01 第 1 章 整數/02 1-2 絕對值/教學筆記",
    ]);
    expect(exportUnits(pack, index, { kind: "chapter", chapterId: "ch01" })).toHaveLength(5);
    expect(exportUnits(pack, index, { kind: "lecture", node: "ch01/s01" })).toHaveLength(3);
    expect(exportUnits(pack, index, { kind: "problems", node: "ch01/s01" })).toHaveLength(2);
    expect(exportUnits(pack, index, { kind: "problem", node: "ch01/s01", pid: "p02" }).map((u) => u.session)).toEqual([{ kind: "problem", node: "ch01/s01", pid: "p02" }]);
    expect(exportUnits(pack, index, { kind: "notes", node: "overview" })).toHaveLength(1);
  });
});

describe("一刷 → Markdown", () => {
  it("圖檔轉 PNG、保留原始 SVG；區塊轉圖片、原始碼另存；畫不出來的保留原樣", async () => {
    const fig = wrapFigure('<svg width="10" height="10"/>', { format: "wb-figure", version: 1, origin: "dsl", createdBy: "student", createdAt: "" });
    const md = ["# 筆記", "![圖 1](figures/f1.svg)", "$x^2$", "```mermaid", "graph TD; A-->B", "```", "```smiles", "bad", "```", "![沒有的圖](figures/none.svg)"].join("\n");
    const { text, files } = await transformNote(md, { "figures/f1.svg": fig }, fakeRenderer);
    expect(text).toBe(
      [
        "# 筆記",
        "![圖 1](images/f1.png)",
        "$x^2$",
        "![工具圖](images/block-1.png)",
        "<!-- 工具圖的原始碼：images/_source/block-1.mermaid -->",
        "```smiles",
        "bad",
        "```",
        "![沒有的圖](figures/none.svg)",
      ].join("\n"),
    );
    expect(files.map((f) => f.path)).toEqual(["images/f1.png", "images/_source/f1.svg", "images/_source/block-1.mermaid", "images/block-1.png", "images/_source/block-2.smiles"]);
    expect(files.find((f) => f.path === "images/_source/block-1.mermaid")?.data).toBe("graph TD; A-->B");
  });
  it("PNG 畫不出來時改用 SVG", async () => {
    const { text, files } = await transformNote("![x](figures/a.svg)", { "figures/a.svg": "<svg>NOPNG</svg>" }, fakeRenderer);
    expect(text).toBe("![x](images/a.svg)");
    expect(files[0]).toEqual({ path: "images/a.svg", data: "<svg>NOPNG</svg>" });
  });
  it("對話與評分", () => {
    const chat = chatMarkdown("t", [
      { id: "1", role: "user", text: "提示一下", mode: "hint", time: "2026-11-18T10:00:00Z" },
      { id: "2", role: "assistant", text: "想想看", time: "2026-11-18T10:00:05Z" },
    ]);
    expect(chat).toContain("## 🧑 學生（提示）");
    expect(chat).toContain("想想看");
    const rec = { time: "2026-11-18T10:00:00Z", score: 7, breakdown: [{ key: "a", label: "答案", score: 3, max: 3, by: "llm", note: "對|的" }], strengths: ["好"], weaknesses: [], suggestions: [], model: "m" } as unknown as AssessmentRecord;
    const a = analysisMarkdown("t", [rec]);
    expect(a).toContain("7／10");
    expect(a).toContain("| 答案 | 3／3 | AI | 對／的 |");
  });
});

describe("匯出流程", () => {
  it("收集各刷（略過空的與已刪除的），完整版加對話、評分與 analytics.jsonl", async () => {
    resetDeviceIdCache();
    const store = new MemoryStore();
    const s = { kind: "problem" as const, node: "ch01/s01", pid: "p01" };
    const a1 = await createAttempt(store, "p", s);
    await createAttempt(store, "p", s); // 空的第 2 刷
    const att = await loadAttempt(store, "p", s, a1.id);
    att.markdown = "答案是 3";
    att.chat.push({ id: "m", role: "user", text: "嗨", time: "2026-11-18T10:00:00Z" });
    // 紅筆存在 annotations.json，匯出時變成紅色標記與註腳
    att.annotations = {
      version: 1,
      runs: [],
      marks: [{ id: "x", type: "cross", severity: "minor", quote: "3", line: 1, comment: "再算一次", suggestion: null, by: "agent", runId: "r", createdAt: "t", status: "active" }],
    };
    await saveAttempt(store, "p", s, att, new Set());
    await appendRecord(store, {
      id: "r",
      deviceId: "d",
      projectId: "p",
      packVersion: "1",
      nodePath: "ch01/s01",
      sessionKind: "problem",
      problemId: "p01",
      attemptId: a1.id,
      attemptName: "第 1 刷",
      time: "2026-11-18T10:00:00Z",
      rubric: "problem-v1",
      score: 8,
      breakdown: [],
      strengths: [],
      weaknesses: [],
      suggestions: [],
      stats: {},
      model: "m",
      checkpointSeq: 1,
    });
    const items = await collectAttempts(store, "p", pack, index, { kind: "project" }, await loadRecords(store, "p"));
    expect(items).toHaveLength(1);
    expect(items[0].records).toHaveLength(1);
    const sink = new MemSink();
    const r = await exportMarkdown({ pack, items, full: true, sink, renderer: fakeRenderer });
    expect(r.attempts).toBe(1);
    expect([...sink.files.keys()].sort()).toEqual([
      "01 第 1 章 整數/01 1-1 正負數/經典題目/01 溫度 高度/第 1 刷/analysis.md",
      "01 第 1 章 整數/01 1-1 正負數/經典題目/01 溫度 高度/第 1 刷/chat.md",
      "01 第 1 章 整數/01 1-1 正負數/經典題目/01 溫度 高度/第 1 刷/note.md",
      "analytics.jsonl",
    ]);
    expect(sink.files.get("01 第 1 章 整數/01 1-1 正負數/經典題目/01 溫度 高度/第 1 刷/note.md")).toBe(
      '答案是 <span style="color:#d22;text-decoration:underline wavy #d22">3</span>[^rp1]\n\n[^rp1]: 🖍 ✗ 錯誤（小錯）：再算一次\n',
    );
    const lean = new MemSink();
    await exportMarkdown({ pack, items, full: false, sink: lean, renderer: fakeRenderer });
    expect([...lean.files.keys()]).toEqual(["01 第 1 章 整數/01 1-1 正負數/經典題目/01 溫度 高度/第 1 刷/note.md"]);
  });
});
