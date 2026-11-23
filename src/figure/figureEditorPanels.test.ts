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
