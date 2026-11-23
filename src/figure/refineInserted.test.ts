/**
 * 微調插入的圖片、講義的圖（SPEC §11.4）：
 * - 沒有原始 prompt：看得懂圖的模型先看原圖寫產圖 prompt；看不到圖時直接把要改的地方交給產圖模型
 * - 圖上原本的文字預設保留，勾「去掉圖上的文字」才拿掉
 * - 結果是新的 AI 產圖（parent 記下從哪一張改來的），原本的裁切範圍、講義路徑不再適用
 * - 白板、圖案視窗、家教 AI 的 edit_image 都可以用（edit_image 的測試在 images.test.ts）
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const chatCompletion = vi.fn();
vi.mock("../agent/openrouter", () => ({
  chatCompletion: (...args: unknown[]) => chatCompletion(...args),
  ensureActive: () => undefined,
}));

const { directEditPrompt, refinePromptFromImage, textRule } = await import("./refine");
const { canRefine, refinedPhotoMeta } = await import("./imageFigure");

const llm = {} as never;
const PNG = "data:image/png;base64,iVBORw0KGgo=";
const KEEP = "Keep all existing text, labels and numbers in the image exactly as they are";
const REMOVE = "no text, no letters, no numbers, no labels, no watermark";

beforeEach(() => chatCompletion.mockReset());

describe("圖上的文字", () => {
  it("預設保留原本的文字；勾「去掉圖上的文字」才照 AI 產圖的規則拿掉", () => {
    expect(textRule(true)).toContain(KEEP);
    expect(textRule(true)).not.toContain(REMOVE);
    expect(textRule(false)).toContain(REMOVE);
  });
});

describe("看圖寫產圖 prompt", () => {
  it("把原圖、圖說、要改的地方一起交給看得懂圖的模型；回覆後面接上文字規則", async () => {
    chatCompletion.mockResolvedValue({ message: { content: "A cross-section of a plant cell with a green cell wall. Make the nucleus larger." } });
    const prompt = await refinePromptFromImage(llm, "vision-model", PNG, "植物細胞", "細胞核畫大一點", "生物", true);
    const req = chatCompletion.mock.calls[0][1] as { model: string; messages: Array<{ role: string; content: unknown }> };
    expect(req.model).toBe("vision-model");
    const user = req.messages.find((m) => m.role === "user")!.content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    expect(user.find((p) => p.type === "image_url")?.image_url?.url).toBe(PNG);
    expect(user.find((p) => p.type === "text")?.text).toContain("細胞核畫大一點");
    expect(prompt).toMatch(/^A cross-section of a plant cell/);
    expect(prompt).toContain(KEEP);
  });

  it("要去掉文字：回覆後面接上「不要文字」；模型自己寫了規則就不重複", async () => {
    chatCompletion.mockResolvedValue({ message: { content: "A heart diagram." } });
    expect(await refinePromptFromImage(llm, "m", PNG, "心臟", "改成彩色", "生物", false)).toBe(`A heart diagram. ${textRule(false)}`);
    chatCompletion.mockResolvedValue({ message: { content: `A heart diagram. ${textRule(false)}` } });
    expect(await refinePromptFromImage(llm, "m", PNG, "心臟", "改成彩色", "生物", false)).toBe(`A heart diagram. ${textRule(false)}`);
  });

  it("模型沒有回覆：改用直接交給產圖模型的寫法", async () => {
    chatCompletion.mockResolvedValue({ message: { content: "  " } });
    expect(await refinePromptFromImage(llm, "m", PNG, "心臟", "改成彩色", "生物", true)).toBe(directEditPrompt("改成彩色", true));
  });

  it("看不到圖的模型：直接把要改的地方連同原圖交給產圖模型，其他保持不變", () => {
    const p = directEditPrompt(" 背景改成白色 ", true);
    expect(p).toContain("Edit the reference image: 背景改成白色.");
    expect(p).toContain("Keep everything else in the image unchanged");
    expect(p).toContain(KEEP);
  });
});

describe("微調之後的圖檔", () => {
  it("可以微調的圖：AI 產圖、插入的圖片、講義的圖", () => {
    const m = (origin: string) => ({ format: "wb-figure", version: 1, origin, createdBy: "student", createdAt: "t" }) as never;
    expect(canRefine(m("ai-image"))).toBe(true);
    expect(canRefine(m("import"))).toBe(true);
    expect(canRefine(m("lecture"))).toBe(true);
    expect(canRefine(m("dsl"))).toBe(false);
    expect(canRefine(m("editor"))).toBe(false);
    expect(canRefine(m("chem"))).toBe(false);
    expect(canRefine(null)).toBe(false);
  });

  it("變成 AI 產圖（之後再微調就用這次的 prompt）；記下從哪一張改來的；不留裁切範圍、講義路徑", () => {
    const old = { format: "wb-figure", version: 1, origin: "lecture", caption: "骨髓", source: "ch01/a.png", crop: { x: 0, y: 0, width: 10, height: 10 }, image: { width: 300, height: 200 }, createdBy: "student", createdAt: "t" } as const;
    const m = refinedPhotoMeta(old, "figures/img-old.svg", "bone marrow, brighter", { width: 512, height: 512 });
    expect(m).toMatchObject({ origin: "ai-image", caption: "骨髓", parent: "figures/img-old.svg", prompt: "bone marrow, brighter", promptHistory: ["bone marrow, brighter"], image: { width: 512, height: 512 }, labels: [], createdBy: "student" });
    expect("crop" in m).toBe(false);
    expect("source" in m).toBe(false);
  });
});

describe("畫面接上（白板、圖案視窗、看圖寫 prompt 的模型）", () => {
  it("白板的 🪄 AI 微調：插入的圖片用白板上看到的範圍當參考圖、先看圖寫 prompt；對話框可以勾「去掉圖上的文字」", () => {
    const src = readFileSync("src/components/ImageFlows.tsx", "utf8");
    expect(src).toMatch(/if \(hasAi && canGenerate && canRefine\(meta\)\) out\.push\("refine"\);/);
    // 插入的、講義的圖，以及從它們微調來的版本（refinesAsPhoto）
    expect(src).toMatch(/if \(refinesAsPhoto\(r\.meta\)\) \{[\s\S]*?const reference = await svgToPngDataUrl\(r\.svg, 1\);[\s\S]*?ai\.refineFromImage\(reference, r\.caption, r\.request\.trim\(\), propsRef\.current\.subjectHint, r\.keepText, signal\)[\s\S]*?ai\.generate\(prompt, reference, signal\)[\s\S]*?refinedPhotoMeta\(r\.meta, r\.path, prompt,/);
    expect(src).toContain('setRefine({ ...info, request: "", keepText: true, stage: "input" })');
    expect(src).toMatch(/checked=\{!refine\.keepText\}[\s\S]{0,200}去掉圖上的文字/);
  });

  it("圖案視窗的「🪄 微調這張圖」：選到插入的圖片也有；送出看得到的範圍、先看圖寫 prompt；AI 產的圖照舊", () => {
    const src = readFileSync("src/figure/FigureEditor.tsx", "utf8");
    expect(src).toContain("setSelectedImage(croppable(o) ? o : null);");
    expect(src).toMatch(/const reference = ai \? target\.getSrc\(\) : visibleImagePng\(target\);/);
    expect(src).toMatch(/: await props\.ai\.refineFromImage\(reference, caption\.trim\(\), request, props\.subjectHint, keepText, signal\);/);
    expect(src).toMatch(/drawImage\(el, img\.cropX \?\? 0, img\.cropY \?\? 0, w, h, 0, 0, w, h\)/);
    // 插入的圖片（和從它微調來的）才出現「去掉圖上的文字」（AI 產的圖本來就沒有字）
    // 面板替它開的那張圖（第 6 次複查：不是當下選的那張）
    expect(src).toMatch(/photo=\{panel === "refine" && !!refineTarget && refinesAsPhotoObject\(refineTarget\)\}/);
    expect(src).toMatch(/function refinesAsPhotoObject\(o: FabricImage\): boolean \{\s+const d = [^\n]*\n\s+return !d \|\| \(d\.kind === "ai" && d\.photo === true\);/);
    expect(src).not.toContain("selectedAi");
  });

  it("看圖寫 prompt：家教模型看不到圖、或看圖失敗（不是取消）時，直接交給產圖模型", () => {
    // 行為測試在 refineInserted-review.test.ts（makeFigureAi）；這裡確認 SessionView 用的是它
    expect(readFileSync("src/app/SessionView.tsx", "utf8")).toContain('useMemo(() => makeFigureAi(ai, t("session.purposeImage"), currentImage), [ai])');
    const src = readFileSync("src/app/figureAi.ts", "utf8");
    // 查模型能力之後再照當下的設定看一次（第 2 次複查），才決定看圖或直接交給產圖模型
    expect(src).toMatch(/async refineFromImage\(imagePng, caption, request, subject, keepText, signal\) \{[\s\S]*?const caps = await modelCapabilities\(first\.llm, first\.settings\.agentModel\);[\s\S]*?const \{ settings, llm \} = await genConn\(signal\);[\s\S]*?if \(caps\?\.images === false\) return directEditPrompt\(request, keepText\);[\s\S]*?catch \(e\) \{[\s\S]*?if \(signal\?\.aborted \|\| !currentImage\(\)\.model\.trim\(\)\) throw e;[\s\S]*?return directEditPrompt\(request, keepText\);/);
  });
});
