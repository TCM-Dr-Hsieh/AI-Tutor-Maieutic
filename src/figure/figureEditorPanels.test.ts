// @vitest-environment jsdom
/**
 * 圖案視窗：AI 做完時只關它自己的面板（第 66 輪後第 4 次複查）。
 * [P2] 開始微調一張圖，等的時候點「∑ 公式」、打公式；微調一回來就把公式面板關掉，草稿不見
 * → 真的畫出圖案視窗操作（jsdom 沒有畫布：2D context 用不做事的替身，圖片載入用記憶體裡的畫布）
 */
import { FabricImage } from "fabric";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("./browser", async (orig) => ({
  ...(await orig<typeof import("./browser")>()),
  readFileAsDataUrl: vi.fn(async () => "data:image/png;base64,PHOTO"),
  compressImage: vi.fn(async () => ({ dataUrl: "data:image/png;base64,PHOTO", width: 120, height: 60 })),
}));

const { default: FigureEditor } = await import("./FigureEditor");
const { readFigureMeta } = await import("./svgFile");
const { sceneLoader } = await import("./sceneLoad");
type FigureAi = import("./FigureEditor").FigureAi;

beforeAll(() => {
  // jsdom 沒有 ResizeObserver（圖案視窗用它跟著視窗大小縮放畫布）
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // 不做事的 2D context：Fabric 畫圖、量字都不會出錯
  const ctx = (canvas: HTMLCanvasElement) =>
    new Proxy({ canvas } as Record<string | symbol, unknown>, {
      get: (t, k) => {
        if (k in t) return t[k];
        if (k === "measureText") return () => ({ width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
        if (k === "getImageData") return (_x: number, _y: number, w = 1, h = 1) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4), width: w, height: h });
        if (k === "createLinearGradient" || k === "createRadialGradient" || k === "createPattern") return () => ({ addColorStop: () => undefined });
        if (k === "getTransform") return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
        if (k === "getLineDash") return () => [];
        return () => undefined;
      },
      set: (t, k, v) => {
        t[k] = v;
        return true;
      },
    });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return ctx(this) as never;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(() => "data:image/png;base64,VISIBLE");
  // jsdom 不載入圖片：用記憶體裡的畫布當圖片
  vi.spyOn(FabricImage, "fromURL").mockImplementation(async (url: string) => {
    const el = Object.assign(document.createElement("canvas"), url.includes("RESULT") ? { width: 512, height: 512 } : { width: 120, height: 60 });
    return new FabricImage(el);
  });
});

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

/** 可以控制什麼時候回來的 AI */
function deferredAi() {
  const pending: Array<() => void> = [];
  const later = <T>(value: T) => new Promise<T>((r) => pending.push(() => r(value)));
  const ai: FigureAi = {
    canGenerate: true,
    expandPrompt: vi.fn(async () => later("a heart")),
    refinePrompt: vi.fn(async () => later("a heart, white background")),
    refineFromImage: vi.fn(async () => later("a photo, white background")),
    generate: vi.fn(async () => later({ dataUrl: "data:image/png;base64,RESULT", width: 512, height: 512 })),
    relabel: vi.fn(),
  };
  return { ai, release: () => pending.splice(0).forEach((r) => r()) };
}

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
function setValue(el: HTMLInputElement | HTMLTextAreaElement, v: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function insertPhoto() {
  // 🖼 圖片：插入一張照片（放在畫布中間、會被選起來）
  const input = document.querySelector<HTMLInputElement>("label.fe-tool.file input[type=file]")!;
  const dt = { 0: new File(["x"], "photo.png", { type: "image/png" }), length: 1, item: () => null };
  Object.defineProperty(input, "files", { value: dt, configurable: true });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await flush();
  await flush();
}

async function openEditorWithPhoto(ai: FigureAi, onSave = vi.fn()) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(FigureEditor, { ai, subjectHint: "生物", onSave, onCancel: vi.fn() })));
  await flush();
  await insertPhoto();
}

describe("[P2] 等待微調時全選，結果還是在原圖的位置（第 5 次複查）", () => {
  it("檢查者的例子：畫布上有兩樣東西，開始微調後按「☐ 全選」；回覆後結果在原圖的位置（畫布中間），存檔也是", async () => {
    const { ai, release } = deferredAi();
    const onSave = vi.fn();
    await openEditorWithPhoto(ai, onSave);
    await insertPhoto(); // 第二樣東西（也放在中間；這一張被選起來）
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    await act(async () => button("開始微調")!.click());
    await flush();
    await act(async () => button("☐ 全選")!.click()); // Ctrl+A
    for (let i = 0; i < 3; i++) {
      await act(async () => release());
      await flush();
    }
    expect(ai.generate).toHaveBeenCalled();
    await act(async () => button("完成並存檔")!.click());
    expect(onSave).toHaveBeenCalled();
    const meta = readFigureMeta(onSave.mock.calls[0][0] as string)!;
    const objects = (meta.fabric as { objects: Array<{ left: number; top: number; originX: string; originY: string; wbData?: { kind: string } }> }).objects;
    const result = objects.find((o) => o.wbData?.kind === "ai")!;
    // 原圖插在畫布中間（860 × 560 的中心，origin 是 center）
    expect([result.left, result.top, result.originX, result.originY]).toEqual([430, 280, "center", "center"]);
  });
});

/** 存檔下來的畫布：AI 產的圖幾張、沒動過的插入圖片幾張 */
function savedImages(onSave: ReturnType<typeof vi.fn>) {
  const meta = readFigureMeta(onSave.mock.calls.at(-1)![0] as string)!;
  const objects = (meta.fabric as { objects: Array<{ type: string; wbData?: { kind: string } }> }).objects.filter((o) => /image/i.test(o.type));
  return { ai: objects.filter((o) => o.wbData?.kind === "ai").length, plain: objects.filter((o) => !o.wbData).length };
}

describe("[P2] 第一張圖微調完成後，第二次微調送對圖片（第 6 次複查）", () => {
  it("檢查者的例子：微調 A，等的時候開關 ∑ 公式、插入 B、替 B 開微調面板寫需求；A 做完後才按開始：改的是 B，A 不會再被換一次", async () => {
    const { ai, release } = deferredAi();
    const onSave = vi.fn();
    await openEditorWithPhoto(ai, onSave); // A
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "A：背景改成白色"));
    await act(async () => button("開始微調")!.click());
    await flush();
    await act(async () => button("∑ 公式")!.click());
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>(".fe-panel button")].find((b) => b.textContent?.trim() === "取消")!.click());
    await insertPhoto(); // B（自動被選取）
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "B：改成彩色"));
    for (let i = 0; i < 3; i++) {
      await act(async () => release()); // A 做完
      await flush();
    }
    expect(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")?.value).toBe("B：改成彩色");
    await act(async () => button("開始微調")!.click());
    await flush();
    for (let i = 0; i < 3; i++) {
      await act(async () => release()); // B 做完
      await flush();
    }
    expect(ai.generate).toHaveBeenCalledTimes(2);
    await act(async () => button("完成並存檔")!.click());
    // A、B 各換成一張 AI 的結果；不會留下沒改到的 B
    expect(savedImages(onSave)).toEqual({ ai: 2, plain: 0 });
  });

  it("替 B 開了面板之後選取換了（按「☐ 全選」）：開始時改的還是面板替它開的 B", async () => {
    const { ai, release } = deferredAi();
    const onSave = vi.fn();
    await openEditorWithPhoto(ai, onSave); // A
    await insertPhoto(); // B（自動被選取）
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "B：改成彩色"));
    await act(async () => button("☐ 全選")!.click());
    await act(async () => button("開始微調")!.click());
    await flush();
    for (let i = 0; i < 3; i++) {
      await act(async () => release());
      await flush();
    }
    expect(ai.generate).toHaveBeenCalledTimes(1);
    await act(async () => button("完成並存檔")!.click());
    expect(savedImages(onSave)).toEqual({ ai: 1, plain: 1 });
  });

  it("等 A 的時候又替 A 開了面板：A 換成結果之後，面板跟著換成結果，按開始改的是結果（不會說圖不在了）", async () => {
    const { ai, release } = deferredAi();
    const onSave = vi.fn();
    await openEditorWithPhoto(ai, onSave);
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    await act(async () => button("開始微調")!.click());
    await flush();
    await act(async () => button("🪄 微調這張圖")!.click()); // 等的時候又開一次（A 還選著）
    for (let i = 0; i < 3; i++) {
      await act(async () => release());
      await flush();
    }
    expect(ai.generate).toHaveBeenCalledTimes(1);
    // 第二次的面板還開著：寫需求、開始
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "再加一點陰影"));
    await act(async () => button("開始微調")!.click());
    await flush();
    for (let i = 0; i < 3; i++) {
      await act(async () => release());
      await flush();
    }
    expect(document.body.textContent).not.toContain("不在畫布上了");
    expect(ai.generate).toHaveBeenCalledTimes(2);
    await act(async () => button("完成並存檔")!.click());
    expect(savedImages(onSave)).toEqual({ ai: 1, plain: 0 });
  });

  it("面板替它開的那張圖在開始前刪掉了：不開始，說明原因", async () => {
    const { ai } = deferredAi();
    await openEditorWithPhoto(ai);
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    // 焦點離開文字欄位、按 Delete 刪掉選取的圖
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })));
    await flush();
    await act(async () => button("開始微調")?.click());
    await flush();
    expect(ai.refineFromImage).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("要微調的那張圖已經不在畫布上了");
  });

  it("A 做完時不搶走使用者後來的選取：之後從工具列再開「微調這張圖」，改的是 B", async () => {
    const { ai, release } = deferredAi();
    const onSave = vi.fn();
    await openEditorWithPhoto(ai, onSave); // A
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "A：背景改成白色"));
    await act(async () => button("開始微調")!.click());
    await flush();
    await insertPhoto(); // B（自動被選取）
    for (let i = 0; i < 3; i++) {
      await act(async () => release()); // A 做完
      await flush();
    }
    // 這時候按工具列的「微調這張圖」：替當下選取的圖開（應該還是 B）
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "B：改成彩色"));
    await act(async () => button("開始微調")!.click());
    await flush();
    for (let i = 0; i < 3; i++) {
      await act(async () => release());
      await flush();
    }
    await act(async () => button("完成並存檔")!.click());
    expect(savedImages(onSave)).toEqual({ ai: 2, plain: 0 });
  });
});

describe("selectionAfterSwap：換圖之後要選什麼", () => {
  const img = () => new FabricImage(Object.assign(document.createElement("canvas"), { width: 10, height: 10 }));
  it("原本選原圖、什麼都沒選：選新圖；包含原圖的多選：照樣多選（原圖換成新圖）；選的是別的：不動", async () => {
    const { selectionAfterSwap } = await import("./swapImage");
    const [target, next, other] = [img(), img(), img()];
    expect(selectionAfterSwap([target], target, next)).toEqual([next]);
    expect(selectionAfterSwap([], target, next)).toEqual([next]);
    expect(selectionAfterSwap([other, target], target, next)).toEqual([other, next]);
    expect(selectionAfterSwap([other], target, next)).toBeNull();
  });
});

describe("[P2] 圖案視窗：AI 做完時只關它自己的面板", () => {
  it("檢查者的例子：開始微調，等的時候點「∑ 公式」打公式；微調回來後公式面板和草稿都還在，結果照樣換上去", async () => {
    const { ai, release } = deferredAi();
    await openEditorWithPhoto(ai);
    expect(button("🪄 微調這張圖")).toBeTruthy();
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    await act(async () => button("開始微調")!.click());
    await flush();
    expect(ai.refineFromImage).toHaveBeenCalled();

    // 等的時候：∑ 公式、打公式
    await act(async () => button("∑ 公式")!.click());
    const tex = () => document.querySelector<HTMLInputElement>(".fe-panel input.mono");
    await act(async () => setValue(tex()!, "E = mc^2"));
    expect(tex()!.value).toBe("E = mc^2");

    // 微調回來（描述、產圖、載入結果圖）
    for (let i = 0; i < 3; i++) {
      await act(async () => release());
      await flush();
    }
    expect(ai.generate).toHaveBeenCalled();
    expect(document.querySelector(".fe-panel h4")?.textContent).toBe("公式標籤（LaTeX）");
    expect(tex()?.value).toBe("E = mc^2");
  });

  it("✨ AI 產圖也一樣：產圖的時候開了公式面板，回來後不關它", async () => {
    const { ai, release } = deferredAi();
    await openEditorWithPhoto(ai);
    await act(async () => button("✨ AI 產圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "心臟的剖面圖"));
    await act(async () => button("產生")!.click());
    await flush();
    await act(async () => button("∑ 公式")!.click());
    await act(async () => setValue(document.querySelector<HTMLInputElement>(".fe-panel input.mono")!, "\\frac{1}{2}"));
    for (let i = 0; i < 3; i++) {
      await act(async () => release());
      await flush();
    }
    expect(ai.generate).toHaveBeenCalled();
    expect(document.querySelector<HTMLInputElement>(".fe-panel input.mono")?.value).toBe("\\frac{1}{2}");
  });

  it("第 5 次複查的例子：開始微調，等的時候開「∑ 公式」再關掉、重開「微調這張圖」寫下一次的需求；舊結果回來不關新面板、草稿還在", async () => {
    const { ai, release } = deferredAi();
    await openEditorWithPhoto(ai);
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    await act(async () => button("開始微調")!.click());
    await flush();
    await act(async () => button("∑ 公式")!.click());
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>(".fe-panel button")].find((b) => b.textContent?.trim() === "取消")!.click());
    expect(document.querySelector(".fe-panel")).toBeNull();
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "下一次：細胞核畫大一點"));
    for (let i = 0; i < 3; i++) {
      await act(async () => release());
      await flush();
    }
    expect(ai.generate).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".fe-panel h4")?.textContent).toBe("🪄 微調這張圖");
    expect(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")?.value).toBe("下一次：細胞核畫大一點");
  });

  it("對照：沒有開別的面板時，微調做完照常關掉微調面板", async () => {
    const { ai, release } = deferredAi();
    await openEditorWithPhoto(ai);
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    await act(async () => button("開始微調")!.click());
    for (let i = 0; i < 3; i++) {
      await act(async () => release());
      await flush();
    }
    expect(ai.generate).toHaveBeenCalled();
    expect(document.querySelector(".fe-panel")).toBeNull();
  });
});

/** 存檔下來的 AI 圖（裁切範圍） */
function savedAiCrop(onSave: ReturnType<typeof vi.fn>) {
  const meta = readFigureMeta(onSave.mock.calls.at(-1)![0] as string)!;
  const objects = (meta.fabric as { objects: Array<{ cropX?: number; cropY?: number; width: number; height: number; wbData?: { kind: string } }> }).objects;
  const o = objects.find((x) => x.wbData?.kind === "ai")!;
  return { cropX: o.cropX ?? 0, cropY: o.cropY ?? 0, width: o.width, height: o.height };
}

describe("[P3] 裁切視窗開著時微調先完成：不套到換下來的舊圖，說明原因（第 7 次複查）", () => {
  it("檢查者的例子：開始微調，等的時候開關 ∑ 公式、對同一張圖開「⬚ 裁切」；微調先完成，再按「套用」：提示重新裁切，AI 結果的裁切不變", async () => {
    const { ai, release } = deferredAi();
    const onSave = vi.fn();
    await openEditorWithPhoto(ai, onSave); // 120 × 60 的照片
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    await act(async () => button("開始微調")!.click());
    await flush();
    await act(async () => button("∑ 公式")!.click());
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>(".fe-panel button")].find((b) => b.textContent?.trim() === "取消")!.click());
    await act(async () => button("⬚ 裁切")!.click());
    expect(button("套用")).toBeTruthy();
    for (let i = 0; i < 3; i++) {
      await act(async () => release()); // 微調先完成（512 × 512 的結果從中間裁成 2:1）
      await flush();
    }
    expect(ai.generate).toHaveBeenCalledTimes(1);
    await act(async () => button("套用")!.click());
    expect(document.body.textContent).toContain("這次的裁切沒有套用");
    expect(button("套用")).toBeUndefined();
    await act(async () => button("完成並存檔")!.click());
    expect(savedImages(onSave)).toEqual({ ai: 1, plain: 0 });
    expect(savedAiCrop(onSave)).toEqual({ cropX: 0, cropY: 128, width: 512, height: 256 });
  });

  it("套用之後按 Delete：刪掉的是畫布上的新圖（選取沒有變成換下來的舊圖）", async () => {
    const { ai, release } = deferredAi();
    const onSave = vi.fn();
    await openEditorWithPhoto(ai, onSave);
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    await act(async () => button("開始微調")!.click());
    await flush();
    await act(async () => button("∑ 公式")!.click());
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>(".fe-panel button")].find((b) => b.textContent?.trim() === "取消")!.click());
    await act(async () => button("⬚ 裁切")!.click());
    for (let i = 0; i < 3; i++) {
      await act(async () => release());
      await flush();
    }
    await act(async () => button("套用")!.click());
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })));
    await flush();
    await act(async () => button("完成並存檔")!.click());
    expect(onSave).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("畫布是空的");
  });

  it("對照組：沒有微調時照常裁切，不出現提示", async () => {
    const { ai } = deferredAi();
    const onSave = vi.fn();
    await openEditorWithPhoto(ai, onSave);
    await act(async () => button("⬚ 裁切")!.click());
    await act(async () => button("套用")!.click());
    expect(document.body.textContent).not.toContain("這次的裁切沒有套用");
    expect(button("套用")).toBeUndefined();
  });
});

describe("[P2] 存檔等待中開始 AI 產圖、微調：等它們做完才存（另一個 AI 第 10 次複查：原本等完別的就存、關窗，產圖被中止）", () => {
  /** 插入一張要載入 ms 毫秒的照片，同時按「完成並存檔」（存檔要等它） */
  async function slowPhotoThenSave(ms: number) {
    vi.mocked(FabricImage.fromURL).mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, ms));
      return new FabricImage(Object.assign(document.createElement("canvas"), { width: 120, height: 60 }));
    });
    const input = document.querySelector<HTMLInputElement>("label.fe-tool.file input[type=file]")!;
    Object.defineProperty(input, "files", { value: { 0: new File(["x"], "photo.png", { type: "image/png" }), length: 1, item: () => null }, configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      button("完成並存檔")!.click();
    });
  }
  const sleep = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
  const savedObjects = (onSave: ReturnType<typeof vi.fn>) =>
    (readFigureMeta(onSave.mock.calls[0][0] as string)!.fabric as { objects: Array<{ wbData?: { kind?: string } }> }).objects;
  async function releaseAll(release: () => void) {
    for (let i = 0; i < 3; i++) {
      await act(async () => release());
      await flush();
    }
    await flush();
  }

  it("✨ AI 產圖：照片載完時還不存，等產圖放上畫布才存，存的圖裡有產圖的結果", async () => {
    const { ai, release } = deferredAi();
    const onSave = vi.fn();
    await openEditorWithPhoto(ai, onSave);
    await slowPhotoThenSave(40);
    await act(async () => button("✨ AI 產圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "植物細胞"));
    await act(async () => button("產生")!.click());
    await sleep(80); // 照片載完了：原本這時就存檔、關窗（產圖被中止）
    expect(onSave).not.toHaveBeenCalled();
    await releaseAll(release);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(savedObjects(onSave)).toHaveLength(3);
    expect(savedObjects(onSave).filter((o) => o.wbData?.kind === "ai")).toHaveLength(1);
    expect(savedObjects(onSave).at(-1)?.wbData?.kind).toBe("ai"); // ✨ 產圖的新圖在最上面（🪄 美化才放最底層）
  });
  it("✨ AI 產圖失敗：不存，說明還沒存檔", async () => {
    const { ai, release } = deferredAi();
    ai.generate = vi.fn(async () => {
      throw new Error("額度用完了");
    });
    const onSave = vi.fn();
    await openEditorWithPhoto(ai, onSave);
    await slowPhotoThenSave(40);
    await act(async () => button("✨ AI 產圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "植物細胞"));
    await act(async () => button("產生")!.click());
    await sleep(80);
    await releaseAll(release);
    expect(onSave).not.toHaveBeenCalled();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("還沒存檔");
  });
  it("🪄 微調：等換好圖才存，存的是換過的圖", async () => {
    const { ai, release } = deferredAi();
    const onSave = vi.fn();
    await openEditorWithPhoto(ai, onSave);
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    await slowPhotoThenSave(40);
    await act(async () => button("開始微調")!.click());
    await sleep(80);
    expect(onSave).not.toHaveBeenCalled();
    await releaseAll(release);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(savedObjects(onSave)).toHaveLength(2);
    expect(savedObjects(onSave).filter((o) => o.wbData?.kind === "ai")).toHaveLength(1);
  });
  it("🪄 微調失敗：不存，說明還沒存檔", async () => {
    const { ai, release } = deferredAi();
    ai.generate = vi.fn(async () => {
      throw new Error("額度用完了");
    });
    const onSave = vi.fn();
    await openEditorWithPhoto(ai, onSave);
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    await slowPhotoThenSave(40);
    await act(async () => button("開始微調")!.click());
    await sleep(80);
    await releaseAll(release);
    expect(onSave).not.toHaveBeenCalled();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("還沒存檔");
  });
});

describe("[P3] 重新編輯公式：算一個復原步驟，圖層順序不變（另一個 AI 第 13 次複查：原本拿掉舊的、放上新的各記一步，要按兩次 ↶）", () => {
  const texOf = (o: unknown) => (o as { wbData?: { kind?: string; tex?: string } }).wbData;
  async function putFormula(tex: string) {
    await act(async () => setValue(document.querySelector<HTMLInputElement>(".fe-panel input.mono")!, tex));
    await act(async () => button("放到畫布")!.click());
    await flush();
    await flush();
  }
  it("x 改成 y：按一次 ↶ 回到 x；公式照樣在照片下面；↷ 回到 y", async () => {
    const onSave = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai: null, subjectHint: "數學", onSave, onCancel: vi.fn() })));
    await flush();
    await act(async () => button("∑ 公式")!.click());
    await putFormula("x");
    await insertPhoto(); // 照片在公式上面
    const c = (window as unknown as { __aiTutorDev: { figureCanvas: import("fabric").Canvas } }).__aiTutorDev.figureCanvas;
    const formula = c.getObjects()[0];
    expect(texOf(formula)?.tex).toBe("x");
    await act(async () => void c.fire("mouse:dblclick", { target: formula, e: new MouseEvent("dblclick") } as never));
    await putFormula("y");
    const kinds = () => c.getObjects().map((o) => texOf(o)?.tex ?? "photo");
    expect(kinds()).toEqual(["y", "photo"]); // 換掉的公式照樣在照片下面
    // jsdom 不載入圖片：復原、重做讀回的圖片用記憶體裡的畫布
    const revive = vi.spyOn(FabricImage, "fromObject").mockImplementation((async (o: Record<string, unknown>) => {
      const { type: _t, src: _s, filters: _f, resizeFilter: _r, crossOrigin: _c, ...rest } = o;
      return new FabricImage(Object.assign(document.createElement("canvas"), { width: 40, height: 20 }), rest);
    }) as never);
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(kinds()).toEqual(["x", "photo"]);
    await act(async () => button("↷ 重做")!.click());
    await flush();
    revive.mockRestore();
    expect(kinds()).toEqual(["y", "photo"]);
  });
  /** 開一個圖案視窗，放公式 x（畫布中間）、再插入一張照片（也在中間）；雙擊 x 打開編輯面板、改成 y（還沒放到畫布） */
  async function editFormulaToY() {
    const onSave = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai: null, subjectHint: "數學", onSave, onCancel: vi.fn() })));
    await flush();
    await act(async () => button("∑ 公式")!.click());
    await putFormula("x");
    await insertPhoto();
    const c = (window as unknown as { __aiTutorDev: { figureCanvas: import("fabric").Canvas } }).__aiTutorDev.figureCanvas;
    const formula = c.getObjects()[0];
    await act(async () => void c.fire("mouse:dblclick", { target: formula, e: new MouseEvent("dblclick") } as never));
    await act(async () => setValue(document.querySelector<HTMLInputElement>(".fe-panel input.mono")!, "y"));
    return { c, formula, onSave };
  }
  /** 載入途中重新載入畫布：同樣的 x，但是另一個物件（兩指縮放的撤回） */
  const reloadWithTwin = (c: import("fabric").Canvas, formula: import("fabric").FabricObject) =>
    act(async () => {
      c.remove(formula);
      c.insertAt(0, new FabricImage(Object.assign(document.createElement("canvas"), { width: 120, height: 60 }), { wbData: { kind: "latex", tex: "x" } } as never));
    });
  const formulasIn = (c: import("fabric").Canvas) => c.getObjects().flatMap((o) => (texOf(o)?.kind === "latex" ? [texOf(o)!.tex] : []));
  /** 之後的圖片載入都要 30 毫秒（公式圖載入要時間）；回傳還原的函式 */
  function slowImages() {
    const fromURL = vi.mocked(FabricImage.fromURL);
    const normal = fromURL.getMockImplementation()!;
    fromURL.mockImplementation(async (...args) => {
      await new Promise((r) => setTimeout(r, 30));
      return normal(...args);
    });
    return () => fromURL.mockImplementation(normal);
  }
  it("[P2] 編輯面板開著時按「☐ 全選」再放到畫布：新的公式在原本的位置（另一個 AI 第 14 次複查：原本拿多選群組裡的座標當畫布座標，公式跑掉）", async () => {
    const { c, formula } = await editFormulaToY();
    const at = formula.getCenterPoint();
    await act(async () => button("☐ 全選")!.click());
    await act(async () => button("放到畫布")!.click());
    await flush();
    await flush();
    expect(formulasIn(c)).toEqual(["y"]);
    c.discardActiveObject();
    const now = c.getObjects()[0].getCenterPoint();
    expect(Math.abs(now.x - at.x)).toBeLessThan(0.5);
    expect(Math.abs(now.y - at.y)).toBeLessThan(0.5);
  });
  it("[P2] 載入中連按兩次「放到畫布」：只換一次，畫布上只有一個 y（另一個 AI 第 14 次複查：原本第二次找不到舊的，又放一個 y）", async () => {
    const { c } = await editFormulaToY();
    const restore = slowImages();
    await act(async () => {
      button("放到畫布")!.click();
      button("放到畫布")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 100))));
    restore();
    expect(formulasIn(c)).toEqual(["y"]);
    expect(c.getObjects()).toHaveLength(2);
    expect(document.querySelector(".fe-error")).toBeNull(); // 第二下不處理，不會說「不在畫布上」
  });
  it("[P2] 換的時候舊的公式已經不在畫布上（兩指縮放的撤回重新載入了畫布，裡面是另一個 x）：不放 y、說明原因（另一個 AI 第 14 次複查：原本當成新的再放一個，x、y 重疊）", async () => {
    const { c, formula } = await editFormulaToY();
    const restore = slowImages();
    await act(async () => button("放到畫布")!.click());
    await act(async () => {
      // 重新載入的畫布：同樣的 x，但是另一個物件
      c.remove(formula);
      c.insertAt(0, new FabricImage(Object.assign(document.createElement("canvas"), { width: 120, height: 60 }), { wbData: { kind: "latex", tex: "x" } } as never));
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 100))));
    restore();
    expect(formulasIn(c)).toEqual(["x"]);
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("不在畫布上");
    expect(button("放到畫布")).toBeUndefined(); // 面板關了（要再按兩下重新編輯）
  });
  it("[P2] 存檔等待中替換失敗（舊的公式不在畫布上了）：不存、留在視窗說明（另一個 AI 第 15 次複查：原本存成舊的 x、關窗，看不到提示）", async () => {
    const { c, formula, onSave } = await editFormulaToY();
    const restore = slowImages();
    await act(async () => {
      button("放到畫布")!.click();
      button("完成並存檔")!.click();
    });
    await reloadWithTwin(c, formula);
    await act(async () => void (await new Promise((r) => setTimeout(r, 100))));
    restore();
    expect(onSave).not.toHaveBeenCalled();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("還沒存檔");
  });
  it("[P2] 按了「放到畫布」、還在載入時按面板的「取消」：不換，照樣是 x（另一個 AI 第 15 次複查：原本只關面板，晚到的 y 照樣換上去）", async () => {
    const { c, onSave } = await editFormulaToY();
    const restore = slowImages();
    await act(async () => button("放到畫布")!.click());
    const cancel = [...document.querySelectorAll<HTMLButtonElement>(".fe-panel button")].find((b) => b.textContent?.trim() === "取消")!;
    await act(async () => cancel.click());
    await act(async () => void (await new Promise((r) => setTimeout(r, 100))));
    restore();
    expect(formulasIn(c)).toEqual(["x"]);
    expect(document.querySelector(".fe-error")).toBeNull(); // 自己按的取消：不說明
    await act(async () => button("完成並存檔")!.click());
    await flush();
    const saved = (readFigureMeta(onSave.mock.calls[0][0] as string)!.fabric as { objects: unknown[] }).objects;
    expect(saved.flatMap((o) => (texOf(o)?.kind === "latex" ? [texOf(o)!.tex] : []))).toEqual(["x"]);
  });
  /**
   * 之後的圖片載入：ms 毫秒後回傳圖片（fail：丟出解碼錯誤）。honorSignal：照停止訊號馬上停下（真的 Fabric 載入圖片會這樣）
   * 回傳還原的函式
   */
  function controlledImages(ms: number, opts: { fail?: boolean; honorSignal?: boolean }) {
    const fromURL = vi.mocked(FabricImage.fromURL);
    const normal = fromURL.getMockImplementation()!;
    fromURL.mockImplementation((async (url: string, load?: { signal?: AbortSignal }) => {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        if (opts.honorSignal)
          load?.signal?.addEventListener("abort", () => {
            clearTimeout(t);
            reject(new Error("aborted"));
          });
      });
      if (opts.fail) throw new Error("無法解碼");
      return normal(url);
    }) as never);
    return () => fromURL.mockImplementation(normal);
  }
  /** 按「放到畫布」、馬上按面板的「取消」、再按「完成並存檔」 */
  async function placeCancelSave() {
    await act(async () => button("放到畫布")!.click());
    const cancel = [...document.querySelectorAll<HTMLButtonElement>(".fe-panel button")].find((b) => b.textContent?.trim() === "取消")!;
    await act(async () => cancel.click());
    await act(async () => button("完成並存檔")!.click());
  }
  const savedFormulas = (onSave: ReturnType<typeof vi.fn>) =>
    ((readFigureMeta(onSave.mock.calls[0][0] as string)!.fabric as { objects: unknown[] }).objects).flatMap((o) => (texOf(o)?.kind === "latex" ? [texOf(o)!.tex] : []));
  it("[P2] 載入中按「取消」再存檔：載入跟著停下，存檔不用等它（另一個 AI 第 16 次複查：停止訊號沒有交給載入，存檔要等解碼完）", async () => {
    const { onSave } = await editFormulaToY();
    const restore = controlledImages(300, { honorSignal: true });
    await placeCancelSave();
    await act(async () => void (await new Promise((r) => setTimeout(r, 40)))); // 遠比載入的 300 毫秒短
    restore();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(savedFormulas(onSave)).toEqual(["x"]);
  });
  it("[P2] 按了「取消」之後才回來的解碼錯誤：不算失敗，存檔照樣存 x（另一個 AI 第 16 次複查：原本說「還沒存檔」）", async () => {
    const { onSave } = await editFormulaToY();
    const restore = controlledImages(30, { fail: true });
    await placeCancelSave();
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    restore();
    expect(document.querySelector(".fe-error")?.textContent ?? "").not.toContain("還沒存檔");
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(savedFormulas(onSave)).toEqual(["x"]);
  });
  it("沒有取消、產生的圖讀不進來：說明原因，面板留著可以再試（另一個 AI 第 16 次複查順便修：原本沒有說明，錯誤也沒有接住）", async () => {
    const { c } = await editFormulaToY();
    const restore = controlledImages(10, { fail: true });
    await act(async () => button("放到畫布")!.click());
    await act(async () => void (await new Promise((r) => setTimeout(r, 40))));
    restore();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("沒有放上畫布");
    expect(button("放到畫布")).toBeDefined(); // 面板還開著
    expect(formulasIn(c)).toEqual(["x"]);
    await act(async () => button("放到畫布")!.click()); // 再試一次：這次讀得進來
    await flush();
    await flush();
    expect(formulasIn(c)).toEqual(["y"]);
  });
  it("[P3] 讀不進來、重試又遇到同樣的錯誤，這時按存檔：說明照樣是「沒有放上畫布」、後面接著還沒存檔（另一個 AI 第 19 次複查：原本兩次說明一樣，就換成通用的）", async () => {
    const { onSave } = await editFormulaToY();
    const restore = controlledImages(30, { fail: true });
    await act(async () => button("放到畫布")!.click());
    await act(async () => void (await new Promise((r) => setTimeout(r, 60))));
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("沒有放上畫布"); // 第一次
    await act(async () => {
      button("放到畫布")!.click(); // 重試：同樣讀不進來
      button("完成並存檔")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    restore();
    expect(onSave).not.toHaveBeenCalled();
    const text = document.querySelector(".fe-error")?.textContent ?? "";
    expect(text).toContain("沒有放上畫布");
    expect(text).toContain("還沒存檔");
  });
  it("對照組：別的面板的「取消」不會停下正在放的那一個", async () => {
    const { c } = await editFormulaToY();
    const restore = slowImages();
    await act(async () => button("放到畫布")!.click());
    await act(async () => button("∑ 公式")!.click()); // 開了新的公式面板
    const cancel = [...document.querySelectorAll<HTMLButtonElement>(".fe-panel button")].find((b) => b.textContent?.trim() === "取消")!;
    await act(async () => cancel.click()); // 取消的是新的這一個
    await act(async () => void (await new Promise((r) => setTimeout(r, 100))));
    restore();
    expect(formulasIn(c)).toEqual(["y"]);
  });
});

describe("[P3] 🪄 微調按「取消」：結果圖的載入跟著停下（另一個 AI 第 17 次複查：原本還顯示「AI 微調中」，要等解碼完）", () => {
  it("結果圖解碼要很久時按「取消」：馬上不再忙碌，可以存檔，原圖留著", async () => {
    const { ai, release } = deferredAi();
    const onSave = vi.fn();
    await openEditorWithPhoto(ai, onSave);
    const fromURL = vi.mocked(FabricImage.fromURL);
    const normal = fromURL.getMockImplementation()!;
    // 結果圖解碼 300 毫秒；照停止訊號馬上停下（真的 Fabric 載入圖片會這樣）
    fromURL.mockImplementation((async (url: string, load?: { signal?: AbortSignal }) => {
      if (url.includes("RESULT"))
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 300);
          load?.signal?.addEventListener("abort", () => {
            clearTimeout(t);
            reject(new Error("aborted"));
          });
        });
      return normal(url);
    }) as never);
    try {
      await act(async () => button("🪄 微調這張圖")!.click());
      await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
      await act(async () => button("開始微調")!.click());
      for (let i = 0; i < 2; i++) {
        await act(async () => release());
        await flush();
      }
      expect(fromURL.mock.calls.some(([u]) => String(u).includes("RESULT"))).toBe(true); // 結果圖開始解碼了
      const cancel = [...document.querySelectorAll<HTMLButtonElement>(".fe-panel button")].find((b) => b.textContent?.trim() === "取消")!;
      await act(async () => cancel.click());
      await act(async () => void (await new Promise((r) => setTimeout(r, 40)))); // 遠比解碼的 300 毫秒短
      expect(document.querySelector(".fe-busy")).toBeNull();
      await act(async () => button("完成並存檔")!.click());
      await flush();
      expect(onSave).toHaveBeenCalledTimes(1);
      const objects = (readFigureMeta(onSave.mock.calls[0][0] as string)!.fabric as { objects: Array<{ wbData?: { kind?: string } }> }).objects;
      expect(objects.filter((o) => o.wbData?.kind === "ai")).toHaveLength(0); // 原圖留著，沒有換
      expect(objects).toHaveLength(1);
    } finally {
      fromURL.mockImplementation(normal);
    }
  });
});

describe("🪄 微調：換上去之前先等畫布準備好（SPEC §11.2.6）", () => {
  it("結果回來時復原還在載入（備用路徑要重新讀圖片）：等載完再看；原圖已經被復原拿掉 → 不換、說明", async () => {
    const { ai, release } = deferredAi();
    const onSave = vi.fn();
    await openEditorWithPhoto(ai, onSave);
    const c = (window as unknown as { __aiTutorDev: { figureCanvas: import("fabric").Canvas } }).__aiTutorDev.figureCanvas;
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    await act(async () => button("開始微調")!.click());
    await act(async () => release()); // 寫好產圖描述
    await flush();
    const load = sceneLoader.load;
    const slow = vi.spyOn(sceneLoader, "load").mockImplementation(async (...args: Parameters<typeof sceneLoader.load>) => {
      await new Promise((r) => setTimeout(r, 100));
      return load.apply(sceneLoader, args);
    });
    await act(async () => button("↶ 復原")!.click()); // 拿掉照片（原圖）：載入要 0.1 秒
    await act(async () => release()); // 產圖回來了：這時復原還在載入
    await act(async () => void (await new Promise((r) => setTimeout(r, 200))));
    slow.mockRestore();
    expect(c.getObjects()).toHaveLength(0); // 復原之後：沒有照片，也沒有換上去的結果
    // 原圖是被復原拿掉的：說明按了復原（子 agent 第二輪複查：原本說「刪掉了」）
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("按了復原");
  });
});

describe("載入中按了確定的視窗、被復原作廢的動作（子 agent 複查）", () => {
  /** 之後的復原、重做要 ms 毫秒（備用路徑要重新讀圖片時；SPEC §11.2.6） */
  function slowUndo(ms: number) {
    const load = sceneLoader.load;
    return vi.spyOn(sceneLoader, "load").mockImplementation(async (...args: Parameters<typeof sceneLoader.load>) => {
      await new Promise((r) => setTimeout(r, ms));
      return load.apply(sceneLoader, args);
    });
  }
  it("裁切視窗開著時按 ↶（比較慢），載入中按「套用」：等載完再看，圖已經換過 → 不套用、說明", async () => {
    const { ai } = deferredAi();
    await openEditorWithPhoto(ai, vi.fn());
    await insertPhoto(); // 第二張（選著）：↶ 會拿掉它
    await act(async () => button("⬚ 裁切")!.click());
    const slow = slowUndo(100);
    await act(async () => button("↶ 復原")!.click());
    await act(async () => button("套用")!.click());
    await act(async () => void (await new Promise((r) => setTimeout(r, 200))));
    slow.mockRestore();
    expect(document.body.textContent).toContain("這次的裁切沒有套用");
  });
  it("新的公式按「放到畫布」、圖還在載入時按 ↶：不放上去、說明按了復原，面板留著，再按一次就放上去", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai: null, subjectHint: "數學", onSave: vi.fn(), onCancel: vi.fn() })));
    await flush();
    await insertPhoto(); // 一個復原步驟
    const c = (window as unknown as { __aiTutorDev: { figureCanvas: import("fabric").Canvas } }).__aiTutorDev.figureCanvas;
    await act(async () => button("∑ 公式")!.click());
    await act(async () => setValue(document.querySelector<HTMLInputElement>(".fe-panel input.mono")!, "z"));
    const fromURL = vi.mocked(FabricImage.fromURL);
    const normal = fromURL.getMockImplementation()!;
    fromURL.mockImplementationOnce(async (...args) => {
      await new Promise((r) => setTimeout(r, 40));
      return normal(...args);
    });
    await act(async () => {
      button("放到畫布")!.click();
      button("↶ 復原")!.click(); // 拿掉照片
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    expect(c.getObjects()).toHaveLength(0);
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("按了復原");
    expect(button("放到畫布")).toBeDefined(); // 面板還開著，打好的式子還在
    await act(async () => button("放到畫布")!.click());
    await flush();
    await flush();
    expect(c.getObjects()).toHaveLength(1);
  });
});

describe("復原只換有變的物件：進行中的微調、換公式找得到原本那一個（子 agent 第二輪複查）", () => {
  const canvasNow = () => (window as unknown as { __aiTutorDev: { figureCanvas: import("fabric").Canvas } }).__aiTutorDev.figureCanvas;
  const kindOf = (o: unknown) => (o as { wbData?: { kind?: string } }).wbData?.kind ?? "photo";
  it("[P2] 🪄 微調等 AI 的時候按 ↶ 復原別的（剛畫的矩形）：結果照樣換上去（原本被當成原圖刪掉了、付費的結果丟掉）", async () => {
    const { ai, release } = deferredAi();
    await openEditorWithPhoto(ai, vi.fn());
    const c = canvasNow();
    const photo = c.getObjects()[0];
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    await act(async () => void c.add(new (await import("fabric")).Rect({ left: 10, top: 10, width: 30, height: 20 }))); // 一個不相干的步驟
    await act(async () => button("開始微調")!.click());
    await act(async () => release()); // 寫好產圖描述
    await flush();
    await act(async () => button("↶ 復原")!.click()); // 拿掉矩形：照片沒有變
    await flush();
    expect(c.getObjects()).toEqual([photo]); // 沒有變的照片還是同一個
    for (let i = 0; i < 2; i++) {
      await act(async () => release());
      await flush();
    }
    expect(c.getObjects().map(kindOf)).toEqual(["ai"]);
    expect(document.querySelector(".fe-error")).toBeNull();
  });
  it("🪄 微調等 AI 的時候按 ↶ 復原的正好是這張圖的變更：不換、說明按了復原（不是「刪掉了」）", async () => {
    const { ai, release } = deferredAi();
    await openEditorWithPhoto(ai, vi.fn());
    const c = canvasNow();
    const photo = c.getObjects()[0];
    await act(async () => {
      photo.set({ left: (photo.left ?? 0) + 30 });
      photo.setCoords();
      c.fire("object:modified", { target: photo } as never); // 移動照片：一個步驟
    });
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    await act(async () => button("開始微調")!.click());
    await act(async () => release());
    await flush();
    await act(async () => button("↶ 復原")!.click()); // 照片回到原位：換成另一個物件
    await flush();
    for (let i = 0; i < 2; i++) {
      await act(async () => release());
      await flush();
    }
    expect(c.getObjects().map(kindOf)).toEqual(["photo"]);
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("按了復原");
  });
  it("🪄 微調還在寫描述時按 ↶ 復原的正好是這張圖的變更：不送出產圖，說明按了復原（子 agent 第三輪複查：原本說「刪掉了」）", async () => {
    const { ai, release } = deferredAi();
    await openEditorWithPhoto(ai, vi.fn());
    const c = canvasNow();
    const photo = c.getObjects()[0];
    await act(async () => {
      photo.set({ left: (photo.left ?? 0) + 30 });
      photo.setCoords();
      c.fire("object:modified", { target: photo } as never); // 移動照片：一個步驟
    });
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    await act(async () => button("開始微調")!.click());
    await flush();
    await act(async () => button("↶ 復原")!.click()); // 還在寫描述：照片回到原位、換成另一個物件
    await flush();
    await act(async () => release()); // 描述寫好了
    await flush();
    expect(ai.generate).not.toHaveBeenCalled();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("按了復原");
  });
});

describe("換公式被復原作廢之後（子 agent 第二輪複查）", () => {
  const texOf = (o: unknown) => (o as { wbData?: { kind?: string; tex?: string } }).wbData;
  const canvasNow = () => (window as unknown as { __aiTutorDev: { figureCanvas: import("fabric").Canvas } }).__aiTutorDev.figureCanvas;
  const formulasIn = (c: import("fabric").Canvas) => c.getObjects().flatMap((o) => (texOf(o)?.kind === "latex" ? [texOf(o)!.tex] : []));
  async function putFormula(tex: string) {
    await act(async () => setValue(document.querySelector<HTMLInputElement>(".fe-panel input.mono")!, tex));
    await act(async () => button("放到畫布")!.click());
    await flush();
    await flush();
  }
  async function openWithFormulaThenPhoto() {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai: null, subjectHint: "數學", onSave: vi.fn(), onCancel: vi.fn() })));
    await flush();
    await act(async () => button("∑ 公式")!.click());
    await putFormula("x");
    await insertPhoto(); // ↶ 會拿掉它（公式 x 沒有變）
    const c = canvasNow();
    const formula = c.getObjects()[0];
    await act(async () => void c.fire("mouse:dblclick", { target: formula, e: new MouseEvent("dblclick") } as never));
    await act(async () => setValue(document.querySelector<HTMLInputElement>(".fe-panel input.mono")!, "y"));
    return c;
  }
  function slowNextImage(ms: number) {
    const fromURL = vi.mocked(FabricImage.fromURL);
    const normal = fromURL.getMockImplementation()!;
    fromURL.mockImplementationOnce(async (...args) => {
      await new Promise((r) => setTimeout(r, ms));
      return normal(...args);
    });
  }
  it("x 改成 y、解碼中按 ↶（拿掉照片，x 沒有變）：說明按了復原、面板留著；再按一次「放到畫布」就換成 y", async () => {
    const c = await openWithFormulaThenPhoto();
    slowNextImage(40);
    await act(async () => {
      button("放到畫布")!.click();
      button("↶ 復原")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    expect(formulasIn(c)).toEqual(["x"]);
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("按了復原");
    await act(async () => button("放到畫布")!.click());
    await flush();
    await flush();
    expect(formulasIn(c)).toEqual(["y"]);
  });
  it("x 改成 y、解碼中按 ↶ 復原的正好是 x 的變更（x 被換過）：關掉面板、說明要再按兩下", async () => {
    const c = await openWithFormulaThenPhoto();
    const x = c.getObjects()[0];
    await act(async () => {
      x.set({ left: (x.left ?? 0) + 30 });
      x.setCoords();
      c.fire("object:modified", { target: x } as never); // 移動 x：一個步驟
    });
    slowNextImage(40);
    await act(async () => {
      button("放到畫布")!.click();
      button("↶ 復原")!.click(); // x 回到原位：換成另一個物件
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    expect(formulasIn(c)).toEqual(["x"]);
    expect(button("放到畫布")).toBeUndefined();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("請再按兩下它重新編輯");
  });
  it("備用路徑的復原失敗時，進行中的插入被作廢：說明的是「復原沒有完成」，不被「按了復原」蓋掉", async () => {
    const c = await openWithFormulaThenPhoto();
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>(".fe-panel button")].find((b) => b.textContent?.trim() === "取消")!.click());
    slowNextImage(60);
    const input = document.querySelector<HTMLInputElement>("label.fe-tool.file input[type=file]")!;
    Object.defineProperty(input, "files", { value: { 0: new File(["x"], "photo.png", { type: "image/png" }), length: 1, item: () => null }, configurable: true });
    const broken = vi.spyOn(sceneLoader, "load").mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20));
      throw new Error("圖片讀不進來");
    });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      button("↶ 復原")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 120))));
    broken.mockRestore();
    expect(c.getObjects()).toHaveLength(2);
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("復原（或重做）沒有完成");
  });
});

describe("⬚ 裁切等載完的這段時間也算進行中的動作（子 agent 第二輪複查）", () => {
  it("裁切視窗開著時按 ↶（比較慢、復原的是別的），載入中按「套用」再按「完成並存檔」：存的是裁切之後的", async () => {
    const { ai } = deferredAi();
    const onSave = vi.fn();
    await openEditorWithPhoto(ai, onSave); // 120 × 60 的照片（選著）
    const c = (window as unknown as { __aiTutorDev: { figureCanvas: import("fabric").Canvas } }).__aiTutorDev.figureCanvas;
    const img = c.getObjects()[0] as FabricImage;
    await act(async () => {
      img.set({ cropX: 10, width: 100 }); // 先裁過
      img.setCoords();
      c.fire("object:modified", { target: img } as never);
    });
    const { Rect } = await import("fabric");
    await act(async () => void c.add(new Rect({ left: 5, top: 5, width: 20, height: 20 }))); // 不相干的一步：↶ 拿掉它
    await act(async () => button("⬚ 裁切")!.click());
    await act(async () => button("重設裁切")!.click()); // 改回整張
    const load = sceneLoader.load;
    const slow = vi.spyOn(sceneLoader, "load").mockImplementation(async (...args: Parameters<typeof sceneLoader.load>) => {
      await new Promise((r) => setTimeout(r, 100));
      return load.apply(sceneLoader, args);
    });
    await act(async () => {
      button("↶ 復原")!.click();
      button("套用")!.click();
      button("完成並存檔")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 200))));
    slow.mockRestore();
    expect(onSave).toHaveBeenCalledTimes(1);
    const objects = (readFigureMeta(onSave.mock.calls[0][0] as string)!.fabric as { objects: Array<{ type: string; width: number; cropX?: number }> }).objects;
    expect(objects.filter((o) => o.type === "Image").map((o) => [o.width, o.cropX ?? 0])).toEqual([[120, 0]]);
  });
});

describe("微調：穩定的物件對應、載入中送出（另一個 AI 第 21 次複查）", () => {
  const canvasNow = () => (window as unknown as { __aiTutorDev: { figureCanvas: import("fabric").Canvas } }).__aiTutorDev.figureCanvas;
  const kindOf = (o: unknown) => (o as { wbData?: { kind?: string } }).wbData?.kind ?? "photo";
  /** 移動 o（一個步驟） */
  const move = (c: import("fabric").Canvas, o: import("fabric").FabricObject, dx: number) =>
    act(async () => {
      o.set({ left: (o.left ?? 0) + dx });
      o.setCoords();
      c.fire("object:modified", { target: o } as never);
    });
  it("[P2] A、B 兩張一模一樣的照片，A 移開再移回和 B 重疊；微調 B 時按 ↶（A 回到移開的位置）：結果換掉的是 B，A 不動", async () => {
    const { ai, release } = deferredAi();
    await openEditorWithPhoto(ai, vi.fn()); // A（中間）
    await insertPhoto(); // B（中間，和 A 一模一樣；選著）
    const c = canvasNow();
    const [a, b] = c.getObjects();
    await move(c, a, 50);
    await move(c, a, -50); // A 又和 B 完全重疊
    await act(async () => {
      c.setActiveObject(b);
      c.fire("selection:created", { selected: [b] } as never);
    });
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    await act(async () => button("開始微調")!.click());
    await act(async () => release());
    await flush();
    await act(async () => button("↶ 復原")!.click()); // A 回到移開的位置；B 沒有變
    await flush();
    for (let i = 0; i < 2; i++) {
      await act(async () => release());
      await flush();
    }
    const objs = c.getObjects();
    expect(objs.map(kindOf)).toEqual(["photo", "ai"]); // A 還是照片，B 換成結果
    expect(objs[0].left).toBeCloseTo((b.left ?? 0) + 50);
    expect(document.querySelector(".fe-error")).toBeNull();
  });
  it("[P2] 微調面板開著時按 ↶（要重新讀、比較慢，復原的是這張圖的變更），載入中按「開始微調」：等載完，原圖換過了就不送出、說明；載入中按鈕停用", async () => {
    const { ai } = deferredAi();
    await openEditorWithPhoto(ai, vi.fn());
    const c = canvasNow();
    await move(c, c.getObjects()[0], 30);
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    const load = sceneLoader.load;
    const slow = vi.spyOn(sceneLoader, "load").mockImplementation(async (...args: Parameters<typeof sceneLoader.load>) => {
      await new Promise((r) => setTimeout(r, 300));
      return load.apply(sceneLoader, args);
    });
    await act(async () => button("↶ 復原")!.click());
    await act(async () => button("開始微調")!.click()); // 還不到 0.1 秒：按鈕還能按
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))));
    expect(ai.refineFromImage).not.toHaveBeenCalled(); // 載入中不送出（不會用復原之前的圖）
    expect(button("開始微調")?.matches(":disabled")).toBe(true); // 超過 0.1 秒：停用
    await act(async () => void (await new Promise((r) => setTimeout(r, 250))));
    slow.mockRestore();
    expect(ai.refineFromImage).not.toHaveBeenCalled(); // 原圖被復原換過：不送出
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("按了復原");
  });
});

describe("微調：等載入的時候按取消（另一個 AI 第 22 次複查）", () => {
  it("[P2] 面板開著時按 ↶（復原另一張圖、比較慢），按「開始微調」後馬上按「取消」：載完也不送出", async () => {
    const { ai } = deferredAi();
    await openEditorWithPhoto(ai, vi.fn()); // A
    await insertPhoto(); // B（選著）
    const c = (window as unknown as { __aiTutorDev: { figureCanvas: import("fabric").Canvas } }).__aiTutorDev.figureCanvas;
    const [a, b] = c.getObjects();
    await act(async () => {
      a.set({ left: (a.left ?? 0) - 100 });
      a.setCoords();
      c.fire("object:modified", { target: a } as never); // 移動 A：一個步驟
    });
    await act(async () => {
      c.setActiveObject(b);
      c.fire("selection:created", { selected: [b] } as never);
    });
    await act(async () => button("🪄 微調這張圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "背景改成白色"));
    const load = sceneLoader.load;
    const slow = vi.spyOn(sceneLoader, "load").mockImplementation(async (...args: Parameters<typeof sceneLoader.load>) => {
      await new Promise((r) => setTimeout(r, 100));
      return load.apply(sceneLoader, args);
    });
    await act(async () => button("↶ 復原")!.click()); // 復原的是 A：B 沒有變
    await act(async () => button("開始微調")!.click());
    const cancel = [...document.querySelectorAll<HTMLButtonElement>(".fe-panel button")].find((x) => x.textContent?.trim() === "取消")!;
    await act(async () => cancel.click());
    await act(async () => void (await new Promise((r) => setTimeout(r, 200))));
    slow.mockRestore();
    expect(ai.refineFromImage).not.toHaveBeenCalled();
    expect(ai.refinePrompt).not.toHaveBeenCalled();
    expect(ai.generate).not.toHaveBeenCalled();
  });
});

describe("✨ AI 產圖：等的時候按了復原，結果照樣放上去並說明（SPEC §11.2.6，2026-11-30 使用者同意）", () => {
  const canvasNow = () => (window as unknown as { __aiTutorDev: { figureCanvas: import("fabric").Canvas } }).__aiTutorDev.figureCanvas;
  const kindOf = (o: unknown) => (o as { wbData?: { kind?: string } }).wbData?.kind ?? "photo";
  async function startAi() {
    await act(async () => button("✨ AI 產圖")!.click());
    await act(async () => setValue(document.querySelector<HTMLTextAreaElement>(".fe-panel textarea")!, "植物細胞"));
    await act(async () => button("產生")!.click());
  }
  it("等 AI 回覆時按 ↶：結果照樣放上去，說明算新的一步、剛剛復原的不能再重做", async () => {
    const { ai, release } = deferredAi();
    await openEditorWithPhoto(ai, vi.fn());
    const c = canvasNow();
    await startAi();
    await act(async () => release()); // 寫好產圖描述
    await flush();
    await act(async () => button("↶ 復原")!.click()); // 拿掉照片
    await flush();
    await act(async () => release()); // 產圖回來了
    await flush();
    await flush();
    expect(c.getObjects().map(kindOf)).toEqual(["ai"]);
    const text = document.querySelector(".fe-error")?.textContent ?? "";
    expect(text).toContain("照樣放上去");
    expect(text).toContain("不能再按 ↷ 重做");
  });
  it("結果圖還在讀的時候按 ↶：照樣放上去、說明（原本不放）", async () => {
    const { ai, release } = deferredAi();
    await openEditorWithPhoto(ai, vi.fn());
    const c = canvasNow();
    await startAi();
    await act(async () => release());
    await flush();
    const fromURL = vi.mocked(FabricImage.fromURL);
    const normal = fromURL.getMockImplementation()!;
    fromURL.mockImplementationOnce(async (...args) => {
      await new Promise((r) => setTimeout(r, 40)); // 讀結果圖要時間
      return normal(...args);
    });
    await act(async () => release()); // 產圖回來，開始讀結果圖
    await act(async () => button("↶ 復原")!.click());
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    expect(c.getObjects().map(kindOf)).toEqual(["ai"]);
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("照樣放上去");
  });
  it("等 AI 回覆時按 ↶ 再按 ↷（重做完了）：照樣放上去，不說明（沒有不能重做的步驟；另一個 AI 第 23 次複查）", async () => {
    const { ai, release } = deferredAi();
    await openEditorWithPhoto(ai, vi.fn());
    const c = canvasNow();
    await startAi();
    await act(async () => release());
    await flush();
    await act(async () => button("↶ 復原")!.click());
    await flush();
    await act(async () => button("↷ 重做")!.click());
    await flush();
    await act(async () => release());
    await flush();
    await flush();
    expect(c.getObjects().map(kindOf)).toEqual(["photo", "ai"]);
    expect(document.querySelector(".fe-error")).toBeNull();
  });
  it("等 AI 回覆時按 ↶ 但復原沒有完成（要重新讀、讀不進來）：結果照樣放上去，說明的是復原沒有完成（不被蓋掉；另一個 AI 第 23 次複查）", async () => {
    const { ai, release } = deferredAi();
    await openEditorWithPhoto(ai, vi.fn());
    await startAi();
    await act(async () => release());
    await flush();
    const broken = vi.spyOn(sceneLoader, "load").mockRejectedValue(new Error("圖片讀不進來"));
    await act(async () => button("↶ 復原")!.click());
    await flush();
    broken.mockRestore();
    await act(async () => release());
    await flush();
    await flush();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("復原（或重做）沒有完成");
  });
  it("[P3] 有待重做的步驟時又按 ↶ 但復原沒有完成，AI 結果回來：保留復原沒有完成的說明，再說新圖放上去了、不能再重做（另一個 AI 第 24 次複查）", async () => {
    const { ai, release } = deferredAi();
    await openEditorWithPhoto(ai, vi.fn());
    await insertPhoto(); // 第二張
    await act(async () => button("↶ 復原")!.click()); // 拿掉第二張：重做紀錄裡有它
    await flush();
    await startAi();
    await act(async () => release());
    await flush();
    const broken = vi.spyOn(sceneLoader, "load").mockRejectedValue(new Error("圖片讀不進來"));
    await act(async () => button("↶ 復原")!.click()); // 這次沒有完成
    await flush();
    broken.mockRestore();
    await act(async () => release());
    await flush();
    await flush();
    const text = document.querySelector(".fe-error")?.textContent ?? "";
    expect(text).toContain("復原（或重做）沒有完成");
    expect(text).toContain("照樣放上去");
    expect(text).toContain("不能再按 ↷ 重做");
  });
  it("[P3] 合併的說明（復原沒有完成＋AI 結果放上去了）不被之後才作廢的公式蓋掉（另一個 AI 第 25 次複查）", async () => {
    const { ai, release } = deferredAi();
    await openEditorWithPhoto(ai, vi.fn());
    await insertPhoto();
    await act(async () => button("↶ 復原")!.click()); // 留下可以重做的步驟
    await flush();
    await startAi();
    await act(async () => release()); // 寫好產圖描述，等產圖
    await flush();
    // 等的時候放一個公式：讀公式的圖要比較久
    const fromURL = vi.mocked(FabricImage.fromURL);
    const normal = fromURL.getMockImplementation()!;
    fromURL.mockImplementationOnce(async (...args) => {
      await new Promise((r) => setTimeout(r, 80));
      return normal(...args);
    });
    await act(async () => button("∑ 公式")!.click());
    await act(async () => setValue(document.querySelector<HTMLInputElement>(".fe-panel input.mono")!, "z"));
    await act(async () => button("放到畫布")!.click());
    const broken = vi.spyOn(sceneLoader, "load").mockRejectedValue(new Error("圖片讀不進來"));
    await act(async () => button("↶ 復原")!.click()); // 沒有完成
    await flush();
    broken.mockRestore();
    await act(async () => release()); // AI 結果先放上去
    await flush();
    await flush();
    await act(async () => void (await new Promise((r) => setTimeout(r, 120)))); // 公式讀完、因為按了復原作廢
    const text = document.querySelector(".fe-error")?.textContent ?? "";
    expect(text).toContain("復原（或重做）沒有完成");
    expect(text).toContain("照樣放上去");
  });
  it("對照組：沒有按復原：照常放上去，不說明", async () => {
    const { ai, release } = deferredAi();
    await openEditorWithPhoto(ai, vi.fn());
    const c = canvasNow();
    await startAi();
    for (let i = 0; i < 2; i++) {
      await act(async () => release());
      await flush();
    }
    await flush();
    expect(c.getObjects().map(kindOf)).toEqual(["photo", "ai"]);
    expect(document.querySelector(".fe-error")).toBeNull();
  });
});
