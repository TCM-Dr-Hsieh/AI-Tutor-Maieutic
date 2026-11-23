import { describe, expect, it, vi } from "vitest";
import { baseImageOf, canCrop, cropLabels, derivedMeta, imageFigureSvg, isAiImage, photoFigure, photoSvg } from "./imageFigure";
import { readFigureMeta, wrapFigure, type FigureMeta } from "./svgFile";
import { parseRelabel } from "./relabel";
import { renderFigure } from "./dsl";
import { lectureImageRefs, resolveLectureImage, type LectureImageGroup } from "../session/lectureImages";
import { figureActionsFor } from "../components/ImageFlows";
import { executeTool, toolsForMode, type TurnState, type WhiteboardHost } from "../agent/tools";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const meta = (p: Partial<FigureMeta>): FigureMeta => ({ format: "wb-figure", version: 1, origin: "ai-image", createdBy: "agent", createdAt: "t", ...p });

describe("圖片類圖檔", () => {
  it("匯入／講義的圖：viewBox 是裁切範圍，顯示大小最長邊 1200", () => {
    const svg = photoSvg(PNG, { width: 2000, height: 1000 }, { x: 100, y: 50, width: 400, height: 200 });
    expect(svg).toContain('viewBox="100 50 400 200"');
    expect(svg).toContain('width="400" height="200"');
    const big = photoSvg(PNG, { width: 2400, height: 1200 });
    expect(big).toContain('width="1200" height="600"');
  });
  it("metadata：來源、裁切、從哪一張改來的；讀回底圖", () => {
    const svg = photoFigure(PNG, { width: 300, height: 200 }, { origin: "lecture", caption: "骨髓", source: "ch01/s01/images/a.png", crop: { x: 0, y: 0, width: 150, height: 100 }, parent: "figures/old.svg", createdBy: "student" });
    const m = readFigureMeta(svg)!;
    expect(m).toMatchObject({ origin: "lecture", caption: "骨髓", source: "ch01/s01/images/a.png", parent: "figures/old.svg", crop: { width: 150 } });
    expect(baseImageOf(svg, m)).toEqual({ href: PNG, width: 300, height: 200 });
  });
  it("哪些圖可以裁切、AI 微調、重新標註", () => {
    expect(canCrop(meta({ origin: "import" }))).toBe(true);
    expect(canCrop(meta({ origin: "lecture" }))).toBe(true);
    expect(canCrop(meta({ origin: "ai-image" }))).toBe(true);
    expect(canCrop(meta({ origin: "dsl" }))).toBe(false);
    expect(canCrop(meta({ origin: "chem" }))).toBe(false);
    expect(canCrop(meta({ origin: "editor" }))).toBe(false);
    expect(isAiImage(meta({ origin: "ai-image" }))).toBe(true);
    const ai = wrapFigure(imageFigureSvg({ dataUrl: PNG, width: 400, height: 300 }, [{ text: "心臟", at: [0.2, 0.2], pointTo: [0.5, 0.5] }]), meta({ image: { width: 400, height: 300 }, labels: [{ text: "心臟", at: [0.2, 0.2], pointTo: [0.5, 0.5] }] }));
    expect(figureActionsFor(ai, true)).toEqual(["crop", "refine", "relabel"]);
    expect(figureActionsFor(ai, false)).toEqual(["crop"]);
    // 插入的圖片、講義的圖也可以 AI 微調（SPEC §11.4）；沒有標籤，不能重新標註
    const photo = photoFigure(PNG, { width: 10, height: 10 }, { origin: "import", caption: "x", createdBy: "student" });
    const lecture = photoFigure(PNG, { width: 10, height: 10 }, { origin: "lecture", caption: "x", source: "a.png", createdBy: "student" });
    expect(figureActionsFor(photo, true)).toEqual(["crop", "refine"]);
    expect(figureActionsFor(lecture, true)).toEqual(["crop", "refine"]);
    // 沒有產圖模型（免費模式）：不能微調；帶標籤的 AI 產圖照樣可以重新標註（用的是家教的模型）
    expect(figureActionsFor(photo, true, false)).toEqual(["crop"]);
    expect(figureActionsFor(ai, true, false)).toEqual(["crop", "relabel"]);
    expect(figureActionsFor(photo, false)).toEqual(["crop"]);
    expect(figureActionsFor(undefined, true)).toEqual([]);
  });
  it("AI 圖裁切後標籤座標跟著換算，超出範圍的刪除", () => {
    const { labels, removed } = cropLabels(
      [
        { text: "左上", at: [0.1, 0.1] },
        { text: "中間", at: [0.5, 0.5], pointTo: [0.6, 0.6] },
        { text: "指到外面", at: [0.5, 0.5], pointTo: [0.95, 0.95] },
      ],
      { width: 100, height: 100 },
      { x: 25, y: 25, width: 50, height: 50 },
    );
    expect(labels).toEqual([{ text: "中間", at: [0.5, 0.5], pointTo: [0.7, 0.7] }]);
    expect(removed).toEqual(["左上", "指到外面"]);
  });
  it("新版本記下 parent 與每次的 prompt", () => {
    const m = derivedMeta(meta({ prompt: "a heart" }), "figures/img-1.svg", { prompt: "a heart, white background" });
    expect(m.parent).toBe("figures/img-1.svg");
    expect(m.promptHistory).toEqual(["a heart", "a heart, white background"]);
    expect(derivedMeta(m, "figures/img-2.svg", { prompt: "a big heart" }).promptHistory).toEqual(["a heart", "a heart, white background", "a big heart"]);
  });
  it("3D 坐標軸不再標原點「O」", () => {
    const svg = renderFigure({ width: 360, height: 300, axes3d: { length: 4 }, elements: [] }).svg;
    expect(svg).not.toMatch(/>O<\/text>/);
  });
});

describe("重新標註", () => {
  const original = [
    { text: "左心室", at: [0.1, 0.1], pointTo: [0.4, 0.4] },
    { text: "主動脈", at: [0.8, 0.1] },
  ];
  it("文字要一一對應；照原本的順序；沒給指引線時保留原本的", () => {
    const out = parseRelabel({ labels: [{ text: "主動脈", at: [0.7, 0.2] }, { text: "左心室", at: [0.2, 0.3], pointTo: [0.5, 0.6] }, { text: "多的", at: [0, 0] }] }, original);
    expect(out).toEqual([
      { text: "左心室", at: [0.2, 0.3], pointTo: [0.5, 0.6] },
      { text: "主動脈", at: [0.7, 0.2] },
    ]);
    expect(parseRelabel({ labels: [{ text: "左心室", at: [0.3, 0.3] }, { text: "主動脈", at: [0.5, 0.5] }] }, original)[0].pointTo).toEqual([0.4, 0.4]);
    expect(() => parseRelabel({ labels: [{ text: "左心室", at: [0.2, 0.3] }] }, original)).toThrow("少了標籤：主動脈");
  });
});

describe("講義的圖", () => {
  it("找出講義引用的圖（學習包內的路徑、不重複、略過外部與非圖片）", () => {
    const md = "---\ntitle: x\n---\n![骨髓](images/a.png)\n![](images/a.png)\n![外部](https://x.org/b.png)\n[檔案](images/c.pdf)\n![影片](video/v.mp4)\n```\n![程式碼裡](images/d.png)\n```\n![向量](./images/e.svg)";
    expect(lectureImageRefs("ch01/s01", md)).toEqual([
      { path: "ch01/s01/images/a.png", caption: "骨髓" },
      { path: "ch01/s01/images/e.svg", caption: "向量" },
    ]);
  });
  it("家教 agent 的路徑：相對於這一講，或學習包內的完整路徑", () => {
    const groups: LectureImageGroup[] = [
      { nodePath: "ch01/s01", title: "1-1", current: true, images: [{ path: "ch01/s01/images/a.png", caption: "a" }] },
      { nodePath: "ch02/s01", title: "2-1", current: false, images: [{ path: "ch02/s01/images/b.svg", caption: "b" }] },
    ];
    expect(resolveLectureImage(groups, "ch01/s01", "images/a.png")?.caption).toBe("a");
    expect(resolveLectureImage(groups, "ch01/s01", "ch02/s01/images/b.svg")?.caption).toBe("b");
    expect(resolveLectureImage(groups, "ch01/s01", "images/zzz.png")).toBeNull();
  });
});

describe("家教 agent 的圖片工具", () => {
  const board = { text: "第一行\n" };
  const figures: Record<string, string> = {};
  const host = (extra: Partial<WhiteboardHost> = {}): WhiteboardHost => ({
    getMarkdown: () => board.text,
    applyAgentEdit: (md) => {
      board.text = md;
    },
    saveFigure: (p, svg) => {
      figures[p] = svg;
    },
    getFigure: (p) => figures[p],
    svgToPng: async () => null,
    generateImage: vi.fn(async () => ({ dataUrl: "data:image/jpeg;base64,NEW", width: 512, height: 512 })),
    ...extra,
  });
  const turn = (): TurnState => ({ mode: "chat", boardEdits: 0, lectureImages: true });

  it("insert_lecture_image 只在有講義圖片、可以改白板的模式提供", () => {
    const names = (mode: Parameters<typeof toolsForMode>[0], li: boolean) => toolsForMode(mode, { lectureImages: li }).map((t) => t.function.name);
    expect(names("chat", true)).toContain("insert_lecture_image");
    expect(names("chat", false)).not.toContain("insert_lecture_image");
    expect(names("hint", true)).not.toContain("insert_lecture_image");
    expect(names("teach", true)).toContain("edit_image");
    expect(names("feynman", true)).not.toContain("edit_image");
  });
  it("插入講義的圖：建立圖檔（origin lecture、記下來源）並插入白板", async () => {
    board.text = "第一行\n";
    const h = host({ lectureImage: async (ref) => (ref === "images/a.png" ? { path: "ch01/s01/images/a.png", caption: "骨髓", dataUrl: PNG, width: 300, height: 200 } : null) });
    const out = await executeTool("insert_lecture_image", { path: "images/a.png", insert_before_line: 2 }, h, turn());
    expect(out.ok).toBe(true);
    expect(board.text).toMatch(/!\[骨髓\]\(figures\/img-[^)]+\.svg\)/);
    const path = /\((figures\/[^)]+)\)/.exec(board.text)![1];
    expect(readFigureMeta(figures[path])).toMatchObject({ origin: "lecture", source: "ch01/s01/images/a.png", createdBy: "agent" });
    const bad = await executeTool("insert_lecture_image", { path: "images/none.png", insert_before_line: 1 }, h, turn());
    expect(bad.ok).toBe(false);
  });
  it("edit_image：只能用在 AI 產圖；原圖當參考圖、標籤保留、取代原圖", async () => {
    const labels = [{ text: "心臟", at: [0.2, 0.2], pointTo: [0.5, 0.5] }];
    figures["figures/img-old.svg"] = wrapFigure(imageFigureSvg({ dataUrl: PNG, width: 400, height: 400 }, labels), meta({ prompt: "a heart", caption: "心臟", image: { width: 400, height: 400 }, labels }));
    figures["figures/fig-dsl.svg"] = wrapFigure("<svg></svg>", meta({ origin: "dsl" }));
    board.text = "說明\n![心臟](figures/img-old.svg)\n";
    const h = host();
    const out = await executeTool("edit_image", { path: "figures/img-old.svg", prompt: "a heart, white background, no text" }, h, turn());
    expect(out.ok).toBe(true);
    expect(h.generateImage).toHaveBeenCalledWith("a heart, white background, no text", PNG);
    const path = /\((figures\/img-[^)]+)\)/.exec(board.text)![1];
    expect(path).not.toBe("figures/img-old.svg");
    expect(readFigureMeta(figures[path])).toMatchObject({ parent: "figures/img-old.svg", labels, promptHistory: ["a heart", "a heart, white background, no text"] });
    expect(out.content).toContain("annotate_image");
    const dsl = await executeTool("edit_image", { path: "figures/fig-dsl.svg", prompt: "x" }, h, turn());
    expect(dsl.ok).toBe(false);
  });
  it("edit_image：插入的圖片（裁切過）用白板上看到的範圍當參考圖；結果變成 AI 產圖，不留裁切、講義路徑", async () => {
    figures["figures/img-photo.svg"] = photoFigure(PNG, { width: 300, height: 200 }, { origin: "lecture", caption: "骨髓", source: "ch01/s01/images/a.png", crop: { x: 0, y: 0, width: 150, height: 100 }, createdBy: "student" });
    board.text = "說明\n![骨髓](figures/img-photo.svg)\n";
    const svgToPng = vi.fn(async (svg: string) => (svg.includes('viewBox="0 0 150 100"') && !svg.includes("wb-figure") ? "data:image/png;base64,VISIBLE" : null));
    const h = host({ svgToPng });
    const out = await executeTool("edit_image", { path: "figures/img-photo.svg", prompt: "bone marrow, brighter colors. Keep all existing text, labels and numbers exactly as they are." }, h, turn());
    expect(out.ok).toBe(true);
    expect(h.generateImage).toHaveBeenCalledWith(expect.stringContaining("brighter colors"), "data:image/png;base64,VISIBLE");
    const path = /\((figures\/img-[^)]+)\)/.exec(board.text)![1];
    expect(path).not.toBe("figures/img-photo.svg");
    const m = readFigureMeta(figures[path])!;
    expect(m).toMatchObject({ origin: "ai-image", parent: "figures/img-photo.svg", caption: "骨髓", labels: [], createdBy: "agent" });
    expect(m.prompt).toContain("brighter colors");
    expect(m.crop).toBeUndefined();
    expect(m.source).toBeUndefined();
    expect(out.content).toContain("字有沒有被改錯");
  });
});
