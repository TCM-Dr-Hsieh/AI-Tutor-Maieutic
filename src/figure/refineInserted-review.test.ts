// @vitest-environment jsdom
/**
 * 微調插入的圖片：檢查者回報的 5 項（照實際操作重現）。
 * 1. [P2] 圖案視窗微調後圖片尺寸改變（120 × 60 收到正方形結果變 120 × 120）→ 維持原本的顯示寬高，從中間裁成原本的比例
 * 2. [P2] 同一張圖第二次微調要求移除原圖的字、選項不見 → 「AI 產生」和「怎麼處理圖上的字」分開記（refineAs: "photo"）
 * 3. [P2] 白板開著時停用產圖，按鈕還在、按下去照樣送出看圖和模型名稱空白的產圖請求 → 指到圖上時重排按鈕、按下去和開始時再看一次、送出前照當下的設定擋下
 * 4. [P3] 沒有金鑰時圖案視窗的「開始微調」沒反應 → 和 AI 產圖一樣說明（結構檢查）
 * 5. [P3] 內容審查摘要看不到圖案視窗裡哪張圖經過 AI → 讀個別圖片的標記
 */
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { FabricImage, FabricObject, Group } from "fabric";
import { readFileSync } from "node:fs";
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./browser", async (orig) => ({
  ...(await orig<typeof import("./browser")>()),
  // jsdom 沒有畫布：白板上看到的範圍轉 PNG 用替身
  svgToPngDataUrl: vi.fn(async () => "data:image/png;base64,VISIBLE"),
  compressImage: vi.fn(async (url: string) => ({ dataUrl: url, width: 512, height: 512 })),
}));
const chatCompletion = vi.fn();
const generateImage = vi.fn();
const modelCapabilities = vi.fn();
vi.mock("../agent/openrouter", async (orig) => ({
  ...(await orig<typeof import("../agent/openrouter")>()),
  chatCompletion: (...a: unknown[]) => chatCompletion(...a),
  generateImage: (...a: unknown[]) => generateImage(...a),
  modelCapabilities: (...a: unknown[]) => modelCapabilities(...a),
  ensureActive: () => undefined,
}));

const { default: ImageFlows } = await import("../components/ImageFlows");
const { executeTool } = await import("../agent/tools");
const { agentImageGenerator } = await import("../app/figureAi");
const { placeRefinedImage, stillOnCanvas, swapInPlace } = await import("./swapImage");
const { livePreview } = await import("../editor/livePreview");
const { makeFigureAi, NO_IMAGE_MODEL_MESSAGE } = await import("../app/figureAi");
const { aiImagesInDrawing, coverFit, photoFigure, refinesAsPhoto } = await import("./imageFigure");
const { describeFigure, figureKind } = await import("./figureSummary");
const { readFigureMeta } = await import("./svgFile");
const { textRule } = await import("./refine");

type FigureAi = import("./FigureEditor").FigureAi;
type ImageFlowsHandle = import("../components/ImageFlows").ImageFlowsHandle;

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

let root: Root | null = null;
let view: EditorView | null = null;
beforeEach(() => {
  chatCompletion.mockReset();
  generateImage.mockReset();
  modelCapabilities.mockReset();
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  view?.destroy();
  view = null;
  document.body.innerHTML = "";
});

describe("[P2] 不同長寬比：微調後維持原本的顯示寬高、不變形", () => {
  it("檢查者的例子：畫布上 120 × 60 的圖收到 512 × 512 的結果：還是 120 × 60，從中間裁掉上下", () => {
    const fit = coverFit({ width: 512, height: 512 }, { width: 120, height: 60 });
    expect(fit).toEqual({ cropX: 0, cropY: 128, width: 512, height: 256, scaleX: 120 / 512, scaleY: 60 / 256 });
    expect(fit.scaleX).toBeCloseTo(fit.scaleY); // 不變形
  });

  it("直的、橫的、一樣比例都對", () => {
    const tall = coverFit({ width: 512, height: 1024 }, { width: 100, height: 100 });
    expect(tall).toMatchObject({ cropX: 0, cropY: 256, width: 512, height: 512 });
    const wide = coverFit({ width: 1024, height: 512 }, { width: 60, height: 120 });
    expect(wide).toMatchObject({ cropX: 384, cropY: 0, width: 256, height: 512 });
    const same = coverFit({ width: 1024, height: 512 }, { width: 120, height: 60 });
    expect(same).toMatchObject({ cropX: 0, cropY: 0, width: 1024, height: 512 });
  });

  it("套在真的 Fabric 圖片上：顯示的寬高和原圖一樣（裁切是圖片物件自己的，之後還能調整）", () => {
    const canvasOf = (w: number, h: number) => Object.assign(document.createElement("canvas"), { width: w, height: h });
    const target = new FabricImage(canvasOf(240, 120), { left: 30, top: 40, scaleX: 0.5, scaleY: 0.5 });
    for (const [w, h] of [
      [512, 512],
      [512, 1024],
      [1536, 512],
    ]) {
      const next = new FabricImage(canvasOf(w, h));
      next.set({ left: target.left, top: target.top, ...coverFit({ width: next.width, height: next.height }, { width: target.getScaledWidth(), height: target.getScaledHeight() }) });
      expect(next.getScaledWidth()).toBeCloseTo(120);
      expect(next.getScaledHeight()).toBeCloseTo(60);
      expect([next.left, next.top]).toEqual([30, 40]);
    }
  });

  it("圖案視窗：換圖時用 coverFit，原本只照寬度算同一個倍率", () => {
    const src = readFileSync("src/figure/FigureEditor.tsx", "utf8");
    expect(src).toMatch(/const fit = coverFit\(\{ width: next\.width, height: next\.height \}, \{ width: target\.getScaledWidth\(\), height: target\.getScaledHeight\(\) \}\);\s+next\.set\(\{ left: target\.left, top: target\.top, originX: target\.originX, originY: target\.originY, angle: target\.angle, \.\.\.fit \}\);/);
    expect(src).not.toContain("const k = target.getScaledWidth() / (next.width || 1);");
    // 換圖照舊算一個復原步驟、圖層順序不變（placeRefinedImage → swapInPlace；行為測試在下面「刪圖後才收到回覆」「按取消之後才載入完」）
    expect(src).toMatch(/batch: \(run\) => \{\s+restoring\.current = true;\s+try \{\s+run\(\);\s+\} finally \{\s+restoring\.current = false;/);
  });
});

/** 白板的 ImageFlows：真的畫出來操作 */
function renderFlows(state: { canGenerate: boolean; cannotGenerate?: string }) {
  const figures: Record<string, string> = {};
  let doc = "";
  const board = {
    replaceRange: vi.fn((from: number, to: number, text: string) => {
      doc = doc.slice(0, from) + text + doc.slice(to);
    }),
    // 記下圖檔那一行的位置（這裡的假白板不會移動它）
    trackFigure: (path: string, range: { from: number; to: number }) => ({ path, range, alone: true }),
    // 圖檔那一行現在的範圍（ImageFlows 寫進去前照路徑重新找）
    figureRange: vi.fn(({ path }: { path: string }) => {
      const at = doc.indexOf(`](${path})`);
      if (at < 0) return null;
      const from = doc.lastIndexOf("![", at);
      const end = doc.indexOf("\n", at);
      return { from, to: end < 0 ? doc.length : end };
    }),
  };
  const figureAi: FigureAi = {
    get canGenerate() {
      return state.canGenerate;
    },
    get cannotGenerate() {
      return state.cannotGenerate;
    },
    expandPrompt: vi.fn(),
    refinePrompt: vi.fn(async () => "a heart. no text, no letters, no numbers, no labels, no watermark."),
    refineFromImage: vi.fn(async (_img: string, _cap: string, request: string, _subj: string, keepText: boolean) => `photo: ${request}. ${textRule(keepText)}`),
    generate: vi.fn(async () => ({ dataUrl: "data:image/png;base64,NEW", width: 512, height: 512 })),
    relabel: vi.fn(),
  };
  const ref = createRef<ImageFlowsHandle>();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      createElement(ImageFlows, {
        ref,
        board: () => board as never,
        getFigure: (p: string) => figures[p],
        addFigure: (p: string, svg: string) => void (figures[p] = svg),
        figureAi,
        subjectHint: "生物",
      }),
    ),
  );
  const put = (path: string, svg: string, caption: string) => {
    figures[path] = svg;
    doc = `![${caption}](${path})\n`;
  };
  const open = (path: string, caption: string) => act(() => ref.current!.figureAction("refine", 0, doc.indexOf("\n"), path, caption));
  const textarea = () => document.querySelector<HTMLTextAreaElement>(".refine-request textarea");
  const type = (v: string) =>
    act(() => {
      const el = textarea()!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
  const removeTextBox = () => [...document.querySelectorAll<HTMLLabelElement>("label.inline-check")].find((l) => l.textContent?.includes("去掉圖上的文字"))?.querySelector("input");
  const newestPath = () => /\((figures\/[^)]+)\)/.exec(doc)?.[1] ?? "";
  return { figures, figureAi, put, open, textarea, type, button, removeTextBox, newestPath, doc: () => doc };
}

describe("[P2] 同一張圖連續微調：照樣保留圖上的字、可以選去掉", () => {
  it("檢查者的例子：有字的講義圖第一次微調（保留字），第二次只換背景：還是看圖寫 prompt、預設保留字，選項也在", async () => {
    const f = renderFlows({ canGenerate: true });
    f.put("figures/img-lec.svg", photoFigure(PNG, { width: 300, height: 200 }, { origin: "lecture", caption: "骨髓", source: "ch01/a.png", createdBy: "student" }), "骨髓");
    await f.open("figures/img-lec.svg", "骨髓");
    expect(f.removeTextBox()).toBeTruthy();
    await f.type("顏色鮮明一點");
    await act(async () => f.button("開始微調")!.click());
    await flush();
    expect(f.figureAi.refineFromImage).toHaveBeenLastCalledWith("data:image/png;base64,VISIBLE", "骨髓", "顏色鮮明一點", "生物", true, expect.anything());
    const first = f.newestPath();
    expect(first).not.toBe("figures/img-lec.svg");
    expect(readFigureMeta(f.figures[first])).toMatchObject({ origin: "ai-image", refineAs: "photo", parent: "figures/img-lec.svg" });
    await act(async () => f.button("完成")!.click());

    // 第二次：只要求換背景
    await f.open(first, "骨髓");
    expect(f.removeTextBox()).toBeTruthy(); // 選項還在
    expect(f.removeTextBox()!.checked).toBe(false); // 預設保留字
    await f.type("背景改成白色");
    await act(async () => f.button("開始微調")!.click());
    await flush();
    expect(f.figureAi.refinePrompt).not.toHaveBeenCalled(); // 沒有走 AI 產圖「不要字」的路
    expect(f.figureAi.refineFromImage).toHaveBeenLastCalledWith("data:image/png;base64,VISIBLE", "骨髓", "背景改成白色", "生物", true, expect.anything());
    const prompt = (f.figureAi.generate as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as string;
    expect(prompt).toContain(textRule(true));
    expect(prompt).not.toContain("no letters");
    const second = f.newestPath();
    expect(readFigureMeta(f.figures[second])).toMatchObject({ refineAs: "photo", parent: first });
    await act(async () => f.button("完成")!.click());

    // 第三次：明確選去掉字
    await f.open(second, "骨髓");
    await act(async () => f.removeTextBox()!.click());
    await f.type("把字拿掉");
    await act(async () => f.button("開始微調")!.click());
    await flush();
    expect(f.figureAi.refineFromImage).toHaveBeenLastCalledWith("data:image/png;base64,VISIBLE", "骨髓", "把字拿掉", "生物", false, expect.anything());
  });

  it("純 AI 產的圖照舊：用原本的 prompt 改寫、不問要不要去掉字", async () => {
    const f = renderFlows({ canGenerate: true });
    const { wrapFigure } = await import("./svgFile");
    const { imageFigureSvg } = await import("./imageFigure");
    f.put("figures/img-ai.svg", wrapFigure(imageFigureSvg({ dataUrl: PNG, width: 400, height: 400 }, []), { format: "wb-figure", version: 1, origin: "ai-image", prompt: "a heart", image: { width: 400, height: 400 }, createdBy: "student", createdAt: "t" }), "心臟");
    await f.open("figures/img-ai.svg", "心臟");
    expect(f.removeTextBox()).toBeFalsy();
    await f.type("改成彩色");
    await act(async () => f.button("開始微調")!.click());
    await flush();
    expect(f.figureAi.refinePrompt).toHaveBeenCalled();
    expect(f.figureAi.refineFromImage).not.toHaveBeenCalled();
  });

  it("判斷規則：插入的、講義的圖，和從它們微調來的版本照插入的圖片處理；純 AI 產圖不是", () => {
    const m = (p: object) => ({ format: "wb-figure", version: 1, createdBy: "student", createdAt: "t", ...p }) as never;
    expect(refinesAsPhoto(m({ origin: "import" }))).toBe(true);
    expect(refinesAsPhoto(m({ origin: "lecture" }))).toBe(true);
    expect(refinesAsPhoto(m({ origin: "ai-image", refineAs: "photo" }))).toBe(true);
    expect(refinesAsPhoto(m({ origin: "ai-image" }))).toBe(false);
    expect(refinesAsPhoto(m({ origin: "editor" }))).toBe(false);
  });

  it("圖案視窗：從插入的圖片微調來的記下 photo，再微調照插入的圖片處理（有選項、看圖寫 prompt）", () => {
    const src = readFileSync("src/figure/FigureEditor.tsx", "utf8");
    expect(src).toMatch(/const ai = target\.wbData\?\.kind === "ai" && !target\.wbData\.photo \? target\.wbData : null;/);
    expect(src).toContain('wbData = ai ? { kind: "ai", prompt } : { kind: "ai", prompt, photo: true };');
  });

  it("家教 AI 的 edit_image 也一樣（從插入的圖片微調來的版本照插入的圖片處理）", () => {
    expect(readFileSync("src/agent/tools.ts", "utf8")).toContain("const photo = refinesAsPhoto(meta);");
  });
});

describe("[P2] 白板開著時停用產圖：什麼都不送出", () => {
  const photo = () => photoFigure(PNG, { width: 300, height: 200 }, { origin: "import", caption: "照片", createdBy: "student" });

  it("檢查者的例子：對話框開著時在設定拿掉產圖模型，按「開始微調」：看圖、產圖都不送出，說明原因", async () => {
    const state = { canGenerate: true };
    const f = renderFlows(state);
    f.put("figures/img-p.svg", photo(), "照片");
    await f.open("figures/img-p.svg", "照片");
    state.canGenerate = false; // 到設定清空產圖模型、儲存
    await f.type("背景改成白色");
    await act(async () => f.button("開始微調")!.click());
    await flush();
    expect(f.figureAi.refineFromImage).not.toHaveBeenCalled();
    expect(f.figureAi.generate).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("目前沒有產圖模型");
  });

  it("不能產圖的原因照 FigureAi 給的說（例如產圖服務還沒同意），不再一律說換成付費模型（複查 P3）", async () => {
    const f = renderFlows({ canGenerate: false, cannotGenerate: "產圖服務不是這台電腦上的服務：要先到「設定」的「🖼 圖片與動畫」打勾同意" });
    f.put("figures/img-p.svg", photo(), "照片");
    await f.open("figures/img-p.svg", "照片");
    expect(f.textarea()).toBeNull();
    expect(document.body.textContent).toContain("不能 AI 微調。產圖服務不是這台電腦上的服務：要先到「設定」的「🖼 圖片與動畫」打勾同意");
    expect(document.body.textContent).not.toContain("付費");
  });

  it("預覽畫好之後才停用：按「🪄 AI 微調」時再看一次，不開對話框、說明原因", async () => {
    const f = renderFlows({ canGenerate: false });
    f.put("figures/img-p.svg", photo(), "照片");
    await f.open("figures/img-p.svg", "照片");
    expect(f.textarea()).toBeNull();
    expect(document.body.textContent).toContain("目前沒有產圖模型");
  });

  it("指到圖上時按鈕照當下的設定重排：🪄 AI 微調不見；圖本身不重畫", () => {
    let canGenerate = true;
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    view = new EditorView({
      state: EditorState.create({
        doc: "![照片](figures/img-p.svg)\n",
        extensions: [
          livePreview({
            resolveAsset: () => PNG,
            edit: () => undefined,
            figureActions: () => (canGenerate ? ["crop", "refine"] : ["crop"]),
            figureAction: () => undefined,
            media: async () => null,
          }),
        ],
      }),
      parent,
    });
    const block = view.dom.querySelector<HTMLElement>(".cm-preview-figure")!;
    const labels = () => [...block.querySelectorAll("button")].map((b) => b.textContent);
    expect(labels()).toContain("🪄 AI 微調");
    const body = block.firstElementChild;
    canGenerate = false;
    block.dispatchEvent(new Event("pointerenter"));
    expect(labels()).not.toContain("🪄 AI 微調");
    expect(labels()).toContain("✂ 裁切");
    expect(block.firstElementChild).toBe(body);
    // 再設定回來：指到圖上時又出現
    canGenerate = true;
    block.dispatchEvent(new Event("pointerenter"));
    expect(labels()).toContain("🪄 AI 微調");
  });

  describe("送出前照當下的設定擋下（makeFigureAi）", () => {
    const access = (settings: { imageModel: string; agentModel: string }) => ({
      hasKey: true,
      settings: { ...settings },
      connect: vi.fn(async () => ({ settings, llm: {} })),
      openSettings: () => undefined,
    });

    it("建好之後在設定拿掉產圖模型：微調、產圖、AI 產圖都在送出前擋下，一個請求都沒有", async () => {
      const settings = { imageModel: "seedream", agentModel: "tutor" };
      const fa = makeFigureAi(access(settings) as never, "使用 AI 產圖")!;
      expect(fa.canGenerate).toBe(true);
      settings.imageModel = "";
      await expect(fa.refineFromImage(PNG, "照片", "背景改成白色", "生物", true)).rejects.toThrow(NO_IMAGE_MODEL_MESSAGE);
      await expect(fa.generate("x", PNG)).rejects.toThrow(NO_IMAGE_MODEL_MESSAGE);
      await expect(fa.refinePrompt("a", "b", "c", "d")).rejects.toThrow(NO_IMAGE_MODEL_MESSAGE);
      await expect(fa.expandPrompt("心臟", "生物")).rejects.toThrow(NO_IMAGE_MODEL_MESSAGE);
      expect(chatCompletion).not.toHaveBeenCalled();
      expect(modelCapabilities).not.toHaveBeenCalled();
      expect(generateImage).not.toHaveBeenCalled();
    });

    it("沒有產圖模型：canGenerate 是 false；沒有金鑰：null", () => {
      expect(makeFigureAi(access({ imageModel: " ", agentModel: "t" }) as never, "x")!.canGenerate).toBe(false);
      expect(makeFigureAi({ ...access({ imageModel: "m", agentModel: "t" }), hasKey: false } as never, "x")).toBeNull();
    });

    it("家教模型看不到圖：直接交給產圖模型（不送看圖請求）；看圖失敗也一樣；看圖模型回空白時只有一種文字規則", async () => {
      const fa = makeFigureAi(access({ imageModel: "seedream", agentModel: "tutor" }) as never, "x")!;
      modelCapabilities.mockResolvedValue({ images: false });
      expect(await fa.refineFromImage(PNG, "照片", "背景改成白色", "生物", true)).toContain("Edit the reference image: 背景改成白色.");
      expect(chatCompletion).not.toHaveBeenCalled();
      modelCapabilities.mockResolvedValue({ images: true });
      chatCompletion.mockRejectedValueOnce(new Error("model does not support images"));
      expect(await fa.refineFromImage(PNG, "照片", "背景改成白色", "生物", true)).toContain("Edit the reference image");
      chatCompletion.mockResolvedValueOnce({ message: { content: "" } });
      const blank = await fa.refineFromImage(PNG, "照片", "背景改成白色", "生物", true);
      expect(blank).toContain(textRule(true));
      expect(blank).not.toContain("no letters");
    });
  });
});

describe("[P2] 等 AI 回覆的時候停用產圖（第 2 次複查）", () => {
  const llm = { apiKey: "k", baseUrl: "https://example.test", signal: new AbortController().signal, guard: () => undefined } as never;
  function agentBoard(currentImageModel: () => string) {
    // 這一組測試只改值（沒有改回原本的），rev 跟著值算就好
    const first = currentImageModel();
    const board = { text: "說明\n![骨髓](figures/img-lec.svg)\n" };
    const figures: Record<string, string> = {
      "figures/img-lec.svg": photoFigure(PNG, { width: 300, height: 200 }, { origin: "lecture", caption: "骨髓", source: "ch01/a.png", crop: { x: 0, y: 0, width: 150, height: 100 }, createdBy: "student" }),
    };
    const host = {
      getMarkdown: () => board.text,
      applyAgentEdit: (md: string) => void (board.text = md),
      saveFigure: (p: string, svg: string) => void (figures[p] = svg),
      getFigure: (p: string) => figures[p],
      svgToPng: async () => "data:image/png;base64,VISIBLE",
      // SessionView 給家教的 host 用的就是它：送圖之前照當下的設定讀產圖模型
      generateImage: agentImageGenerator(llm, () => ({ model: currentImageModel(), rev: currentImageModel() === first ? 0 : 1 })),
    };
    return { board, figures, host };
  }
  const turn = () => ({ mode: "chat" as const, boardEdits: 0, lectureImages: true });

  it("檢查者的例子：家教這一輪開始時有產圖模型，等回覆時到設定清空；回覆裡的 edit_image：不送圖、白板原圖不變、工具回報原因", async () => {
    const settings = { imageModel: "seedream" };
    const a = agentBoard(() => settings.imageModel);
    settings.imageModel = ""; // 模型回覆前：打開設定、清空「產圖模型」、儲存
    const before = { text: a.board.text, files: Object.keys(a.figures) };
    const out = await executeTool("edit_image", { path: "figures/img-lec.svg", prompt: "bone marrow, white background. Keep all existing text, labels and numbers exactly as they are." }, a.host as never, turn());
    expect(out.ok).toBe(false);
    expect(out.content).toContain("產圖模型已經在設定裡停用");
    expect(generateImage).not.toHaveBeenCalled();
    expect(a.board.text).toBe(before.text);
    expect(Object.keys(a.figures)).toEqual(before.files);
  });

  it("等回覆時換成別的產圖模型：用當下的那個", async () => {
    const settings = { imageModel: "seedream" };
    const a = agentBoard(() => settings.imageModel);
    settings.imageModel = "another-image-model";
    generateImage.mockResolvedValue("data:image/png;base64,NEW");
    const out = await executeTool("edit_image", { path: "figures/img-lec.svg", prompt: "bone marrow, brighter" }, a.host as never, turn());
    expect(out.ok).toBe(true);
    // 連線是加上「產圖模型還在嗎」檢查的那一份（重試也會檢查：refineInserted-retry.test.ts）
    expect(generateImage).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "k", baseUrl: "https://example.test" }), "another-image-model", "bone marrow, brighter", ["data:image/png;base64,VISIBLE"], undefined);
  });

  it("SessionView 給家教的 host：產圖模型照當下的設定讀，不再用這一輪開始時記下的", () => {
    const src = readFileSync("src/app/SessionView.tsx", "utf8");
    expect(src).toContain("generateImage: agentImageGenerator(llm, currentImage),");
    expect(src).toContain("const host = makeHost(conn.llm);");
    expect(src).not.toMatch(/generateImage\(llm, imageModel/);
  });

  it("白板的微調：查模型能力的時候停用產圖，查完不送出看圖請求", async () => {
    const settings = { imageModel: "seedream", agentModel: "tutor" };
    const fa = makeFigureAi({ hasKey: true, settings: { ...settings }, connect: vi.fn(async () => ({ settings, llm: {} })), openSettings: () => undefined } as never, "x")!;
    modelCapabilities.mockImplementation(async () => {
      settings.imageModel = ""; // 等查詢結果的時候到設定清空
      return { images: true };
    });
    await expect(fa.refineFromImage(PNG, "照片", "背景改成白色", "生物", true)).rejects.toThrow(NO_IMAGE_MODEL_MESSAGE);
    expect(modelCapabilities).toHaveBeenCalled();
    expect(chatCompletion).not.toHaveBeenCalled();
  });
});

describe("[P2] 圖案視窗：刪圖後才收到 AI 的回覆，結果不放上去", () => {
  /** 圖案視窗的畫布（getObjects、remove、insertAt），物件用真的 Fabric 物件 */
  function canvasWith(...objs: FabricObject[]) {
    const list = [...objs];
    return {
      list,
      getObjects: () => list,
      remove: (...o: FabricObject[]) => o.forEach((x) => list.includes(x) && list.splice(list.indexOf(x), 1)),
      insertAt: (i: number, ...o: FabricObject[]) => void list.splice(i, 0, ...o),
    };
  }
  const img = () => new FabricImage(Object.assign(document.createElement("canvas"), { width: 10, height: 10 }));

  it("檢查者的例子：微調途中按 Delete 刪掉原圖；回覆來了不插到最底層，畫布不變", () => {
    const below = img();
    const target = img();
    const above = img();
    const canvas = canvasWith(below, target, above);
    expect(stillOnCanvas(canvas, target)).toBe(true);
    canvas.remove(target); // 焦點移出文字欄位、按 Delete
    expect(stillOnCanvas(canvas, target)).toBe(false);
    const batch = vi.fn((run: () => void) => run());
    const result = img();
    expect(swapInPlace(canvas, target, result, batch)).toBe(false);
    expect(canvas.list).toEqual([below, above]);
    expect(batch).not.toHaveBeenCalled(); // 沒有多一個復原步驟
  });

  it("原圖還在：換在原本的圖層位置，算一個復原步驟", () => {
    const below = img();
    const target = img();
    const above = img();
    const canvas = canvasWith(below, target, above);
    const batch = vi.fn((run: () => void) => run());
    const result = img();
    expect(swapInPlace(canvas, target, result, batch)).toBe(true);
    expect(canvas.list).toEqual([below, result, above]);
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it("圖案視窗：送出產圖前、換上去前都看原圖還在不在；不在就說明原因、不放", () => {
    const src = readFileSync("src/figure/FigureEditor.tsx", "utf8");
    const run = src.match(/const runRefineNow = async[\s\S]*?\n  \};/)![0];
    // 被復原換掉的說明按了復原（子 agent 第三輪複查）
    expect(run).toMatch(/if \(!stillOnCanvas\(canvas, target\)\) \{\s+setError\(historyGen\.current !== genAtStart \? UNDO_DROPPED : REFINE_TARGET_GONE\);[\s\S]*?const img = await props\.ai\.generate\(prompt, reference, signal\);/);
    // 只關微調開始時的那一次面板（第 4、5 次複查；行為測試在 figureEditorPanels.test.ts）
    expect(run).toMatch(/if \(placed\.result !== "placed"\) \{[\s\S]*?if \(placed\.result === "gone"\) \{[\s\S]*?setError\(historyGen\.current !== genAtStart \? UNDO_DROPPED : REFINE_TARGET_GONE\);\s+closeAiPanel\(myPanel\);\s+\}\s+return;\s+\}/);
    // closePanel() 只在開始前（還沒等任何東西、開著的就是這個面板）；等過 AI 之後只關自己那一次
    const afterFirstAwait = run.slice(run.indexOf("await "));
    expect(afterFirstAwait).not.toContain("closePanel()");
    expect(run).not.toContain("Math.max(0, idx)");
  });
});

describe("[P3] 圖案視窗：按取消之後，載入比較慢的結果不換掉原圖（第 3 次複查）", () => {
  const img = () => new FabricImage(Object.assign(document.createElement("canvas"), { width: 10, height: 10 }));
  function canvasWith(...objs: FabricObject[]) {
    const list = [...objs];
    return {
      list,
      getObjects: () => list,
      remove: (...o: FabricObject[]) => o.forEach((x) => list.includes(x) && list.splice(list.indexOf(x), 1)),
      insertAt: (i: number, ...o: FabricObject[]) => void list.splice(i, 0, ...o),
    };
  }

  it("檢查者的例子：模型已回覆、結果圖還在載入時按「取消」；放行載入後：原圖還在、結果沒放上去、沒有多一個復原步驟", async () => {
    const target = img();
    const canvas = canvasWith(img(), target);
    const result = img();
    let finishLoad = (_: FabricImage) => undefined as void;
    const controller = new AbortController();
    const batch = vi.fn((run: () => void) => run());
    const prepare = vi.fn();
    const placing = placeRefinedImage({
      canvas,
      target,
      load: () => new Promise<FabricImage>((r) => (finishLoad = r)), // 暫停載入
      stillValid: () => !controller.signal.aborted,
      prepare,
      batch,
    });
    controller.abort(); // 按「取消」
    finishLoad(result); // 放行載入
    expect((await placing).result).toBe("cancelled");
    expect(canvas.list).toContain(target);
    expect(canvas.list).not.toContain(result);
    expect(prepare).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
  });

  it("載入完畫布已經換了（視窗關掉重開）：一樣不放", async () => {
    const target = img();
    const canvas = canvasWith(target);
    let current: unknown = canvas;
    const placing = placeRefinedImage({ canvas, target, load: async () => img(), stillValid: () => current === canvas, prepare: () => undefined, batch: (run) => run() });
    current = canvasWith();
    expect((await placing).result).toBe("cancelled");
    expect(canvas.list).toEqual([target]);
  });

  it("沒有取消：載入完套上原本的位置、換在原本的圖層", async () => {
    const below = img();
    const target = img();
    const canvas = canvasWith(below, target);
    const result = img();
    const placed = await placeRefinedImage({ canvas, target, load: async () => result, stillValid: () => true, prepare: (n) => n.set({ left: 7 }), batch: (run) => run() });
    expect(placed).toEqual({ result: "placed", next: result });
    expect(canvas.list).toEqual([below, result]);
    expect(result.left).toBe(7);
  });

  it("圖案視窗：載入完才看取消、畫布；AI 產圖、AI 美化的結果也一樣（addImageUrl 載入完再看）", () => {
    const src = readFileSync("src/figure/FigureEditor.tsx", "utf8");
    // 載入也帶著停止訊號（2026-11-30 另一個 AI 第 17 次複查）
    // 換上去之前先等畫布準備好（SPEC §11.2.6）
    expect(src).toMatch(/const placed = await placeRefinedImage\(\{\s+canvas,\s+target,\s+(\/\/[^\n]*\n\s+)*load: async \(\) => \{\s+const next = await FabricImage\.fromURL\(img\.dataUrl, \{ signal \}\);\s+await whenReady\(\);\s+return next;\s+\},\s+stillValid: \(\) => !signal\.aborted && canvasRef\.current === canvas,/);
    // 載入完再看一次（2026-11-30 另一個 AI 第 7 次複查：也看載入的時候有沒有按過復原、重做）
    // 停止訊號也交給載入、取消之後的錯誤不算失敗（2026-11-30 另一個 AI 第 16 次複查）
    // 先等畫布準備好，再看還算不算數：視窗沒關、沒按過復原重做（settleEdit）、沒按取消（SPEC §11.2.6）
    expect(src).toMatch(/img = await FabricImage\.fromURL\(url, \{ signal: opts\.signal \}\);\s+\} catch \(e\) \{\s+if \(opts\.signal\?\.aborted\) return false;\s+throw e;\s+\}\s+if \(!\(await settleEdit\(ticket, opts\.keepAfterUndo\)\) \|\| opts\.signal\?\.aborted\) \{[\s\S]*?return false;\s+\}/);
    // ✨ AI 產圖、🪄 AI 美化的結果按了復原也照樣放上去（keepAfterUndo；2026-11-30 使用者同意）
    expect(src).toMatch(/const settleEdit = async \(t: EditTicket, keepAfterUndo = false\): Promise<boolean> => \{\s+await whenReady\(\);\s+return canvasRef\.current === t\.canvas && \(keepAfterUndo \|\| t\.gen === historyGen\.current\);\s+\};/);
    // 美化的新圖一放上去就在最底層（2026-11-30 另一個 AI 第 12 次複查）
    expect(src).toContain('if (!(await addImageUrl(img.dataUrl, { kind: "ai", prompt }, { signal, back: mode === "beautify", keepAfterUndo: true, beforePlace }))) return;');
  });
});

describe("[P3] 沒有金鑰時，圖案視窗的微調說明原因", () => {
  it("和 ✨ AI 產圖一樣提示先設定金鑰；沒有產圖模型也說明（結構檢查：圖案視窗要真的畫布）", () => {
    const src = readFileSync("src/figure/FigureEditor.tsx", "utf8");
    const run = src.match(/const runRefineNow = async[\s\S]*?\n  \};/)![0];
    expect(run).toMatch(/if \(!props\.ai\) \{\s+setError\("請先在「設定」輸入 API 金鑰，才能使用 AI 微調。"\);\s+return;\s+\}/);
    // 原因照 FigureAi 給的說（產圖服務還沒同意、沒有產圖模型；複查 P3）
    expect(run).toMatch(/if \(!props\.ai\.canGenerate\) \{\s+setError\(`不能 AI 微調。\$\{props\.ai\.cannotGenerate \?\? NO_IMAGE_TEXT\}`\);/);
    // 原本沒有金鑰時直接 return，沒有任何說明
    expect(run).not.toContain("if (!props.ai || !canvas");
    // AI 產圖類按鈕停用時的提示也照 FigureAi 給的原因（複查 P3）
    expect(src).toContain("const noGenTip = noGen ? (props.ai?.cannotGenerate ?? NO_IMAGE_TEXT) : undefined;");
  });
});

describe("[P3] 內容審查看得到圖案視窗裡哪張圖經過 AI", () => {
  it("讀個別圖片的標記（群組裡的也算）；整張圖照舊是圖案視窗的圖", () => {
    FabricObject.customProperties = ["wbData"];
    const canvasOf = (w: number, h: number) => Object.assign(document.createElement("canvas"), { width: w, height: h });
    const generated = new FabricImage(canvasOf(10, 10));
    (generated as unknown as { wbData: unknown }).wbData = { kind: "ai", prompt: "a plant cell" };
    const refined = new FabricImage(canvasOf(10, 10));
    (refined as unknown as { wbData: unknown }).wbData = { kind: "ai", prompt: "bone marrow, white background", photo: true };
    const inserted = new FabricImage(canvasOf(10, 10));
    // 圖案視窗存檔時 canvas.toObject(["wbData"])（自訂欄位；Fabric 的型別不知道它）
    const keep = ["wbData"] as never;
    const fabric = { objects: [generated.toObject(keep), new Group([refined, inserted]).toObject(keep)] };
    const meta = { format: "wb-figure", version: 1, origin: "editor", caption: "圖", fabric, createdBy: "student", createdAt: "t" } as const;
    expect(aiImagesInDrawing(meta)).toEqual([
      { prompt: "a plant cell", photo: false },
      { prompt: "bone marrow, white background", photo: true },
    ]);
    expect(figureKind(meta)).toBe("圖案視窗畫的圖（裡面有 2 張 AI 產的圖片）");
    const d = describeFigure(meta);
    expect(d).toContain("1. 產圖 prompt：a plant cell");
    expect(d).toContain("2. （插入的圖片經過 AI 微調）產圖 prompt：bone marrow, white background");
    expect(meta.origin).toBe("editor");
  });

  it("沒有 AI 圖片的圖案視窗：照舊；白板上從插入的圖片微調來的：標成「AI 微調過的插入圖片」", () => {
    const plain = { format: "wb-figure", version: 1, origin: "editor", fabric: { objects: [{ type: "Rect" }] }, createdBy: "student", createdAt: "t" } as const;
    expect(figureKind(plain)).toBe("圖案視窗畫的圖");
    expect(describeFigure(plain)).toBe("");
    const derived = { format: "wb-figure", version: 1, origin: "ai-image", refineAs: "photo", prompt: "p", createdBy: "student", createdAt: "t" } as const;
    expect(figureKind(derived)).toBe("AI 微調過的插入圖片");
  });

  it("SessionView 的內容審查用 figureSummary", () => {
    const src = readFileSync("src/app/SessionView.tsx", "utf8");
    expect(src).toContain('import { describeFigure, figureKind } from "../figure/figureSummary";');
    expect(src).toContain("kind: figureKind(meta), description: describeFigure(meta)");
  });
});
