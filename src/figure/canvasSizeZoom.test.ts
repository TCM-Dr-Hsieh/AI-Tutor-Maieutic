// @vitest-environment jsdom
/**
 * 圖案視窗的畫布大小、縮放（2026-11-23 定案，SPEC §11.2）
 * - 📐 畫布大小：常用大小、自訂寬高（200～2000）；已經畫好的東西不動；自動勾選「保留整張畫布」；記在圖檔裡；可以復原
 * - 縮放：－、＋、100%、符合視窗；Ctrl＋滾輪；觸控螢幕兩指縮放。只影響編輯畫面，存檔的圖和 100% 時一樣
 * → 真的畫出圖案視窗操作（jsdom 沒有畫布：2D context 用不做事的替身，圖片載入用記憶體裡的畫布）
 */
import { FabricImage, type Canvas } from "fabric";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const svgToPng = vi.fn(async (_svg: string, _scale?: number) => "data:image/png;base64,REF");
vi.mock("./browser", async (orig) => ({
  ...(await orig<typeof import("./browser")>()),
  readFileAsDataUrl: vi.fn(async () => "data:image/png;base64,PHOTO"),
  compressImage: vi.fn(async () => ({ dataUrl: "data:image/png;base64,PHOTO", width: 120, height: 60 })),
  svgToPngDataUrl: (svg: string, scale?: number) => svgToPng(svg, scale),
}));

const { default: FigureEditor, clampZoom, gridBackgroundSize, stepZoom, zoomLimit, DEFAULT_CANVAS } = await import("./FigureEditor");
const { readFigureMeta, stripFigureMeta } = await import("./svgFile");
const { DecodedImages, sceneLoader } = await import("./sceneLoad");
type FigureAi = import("./FigureEditor").FigureAi;

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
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
  vi.spyOn(FabricImage, "fromURL").mockImplementation(async () => {
    const el = Object.assign(document.createElement("canvas"), { width: 120, height: 60 });
    return new FabricImage(el);
  });
});

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
/** 等縮放排好（連續的滾輪、手指移動一個畫面排一次） */
const frame = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))));
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const buttonStarting = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text)) as HTMLButtonElement | undefined;
function setValue(el: HTMLInputElement, v: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
const fabricCanvas = () => (window as unknown as { __aiTutorDev: { figureCanvas: Canvas } }).__aiTutorDev.figureCanvas;
const keepFullBox = () => [...document.querySelectorAll<HTMLLabelElement>("label")].find((l) => l.textContent?.includes("保留整張畫布"))!.querySelector("input")!;
const sizeLabel = () => buttonStarting("📐")!.textContent!.trim();
const zoomLabel = () => document.querySelector(".fe-zoom-value")!.textContent!.trim();

async function openEditor(props: { initialSvg?: string; ai?: FigureAi | null } = {}, onSave = vi.fn()) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(FigureEditor, { ai: props.ai ?? null, initialSvg: props.initialSvg, subjectHint: "數學", onSave, onCancel: vi.fn() })));
  await flush();
  await flush();
  return onSave;
}

async function insertPhoto() {
  const input = document.querySelector<HTMLInputElement>("label.fe-tool.file input[type=file]")!;
  const dt = { 0: new File(["x"], "photo.png", { type: "image/png" }), length: 1, item: () => null };
  Object.defineProperty(input, "files", { value: dt, configurable: true });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await flush();
  await flush();
}

async function setCanvasSize(choose: { preset?: string; width?: string; height?: string }) {
  await act(async () => buttonStarting("📐")!.click());
  if (choose.preset) await act(async () => buttonStarting(choose.preset!)!.click());
  if (choose.width) await act(async () => setValue(document.querySelector<HTMLInputElement>("input[aria-label=寬]")!, choose.width!));
  if (choose.height) await act(async () => setValue(document.querySelector<HTMLInputElement>("input[aria-label=高]")!, choose.height!));
  await act(async () => button("套用")!.click());
  await flush();
}

async function save(onSave: ReturnType<typeof vi.fn>): Promise<string> {
  await act(async () => button("完成並存檔")!.click());
  return onSave.mock.calls.at(-1)![0] as string;
}

/** 觸控事件（jsdom 沒有 Touch）：touches 是還在畫面上的手指，changedTouches 是這次動的 */
function touch(type: string, touches: Array<[number, number, number]>, changed: Array<[number, number, number]>) {
  const toTouch = ([identifier, clientX, clientY]: [number, number, number]) => ({ identifier, clientX, clientY, pageX: clientX, pageY: clientY });
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, "touches", { value: touches.map(toTouch) });
  Object.defineProperty(e, "changedTouches", { value: changed.map(toTouch) });
  fabricCanvas().upperCanvasEl.dispatchEvent(e);
}
/** 一根手指畫一筆 */
async function stroke(id: number, x: number, y: number) {
  touch("touchstart", [[id, x, y]], [[id, x, y]]);
  touch("touchmove", [[id, x + 30, y + 20]], [[id, x + 30, y + 20]]);
  touch("touchend", [], [[id, x + 30, y + 20]]);
  await flush();
}

describe("📐 畫布大小", () => {
  it("選「直式」：畫布換成 560×860、自動勾選「保留整張畫布」；存成 560×860 的圖，圖檔記下大小，重新打開照樣是 560×860", async () => {
    const onSave = await openEditor();
    expect(sizeLabel()).toBe("📐 860×560");
    expect(keepFullBox().checked).toBe(false);
    await insertPhoto();
    await setCanvasSize({ preset: "直式" });
    expect(sizeLabel()).toBe("📐 560×860");
    expect([fabricCanvas().getWidth(), fabricCanvas().getHeight()]).toEqual([560, 860]);
    expect(keepFullBox().checked).toBe(true);

    const svg = await save(onSave);
    expect(svg).toMatch(/<svg [^>]*width="560" height="860" viewBox="0 0 560 860"/);
    const meta = readFigureMeta(svg)!;
    expect(meta.canvas).toEqual({ width: 560, height: 860 });
    expect(meta.fullCanvas).toBe(true);

    act(() => root!.unmount());
    root = null;
    await openEditor({ initialSvg: svg });
    expect(sizeLabel()).toBe("📐 560×860");
    expect([fabricCanvas().getWidth(), fabricCanvas().getHeight()]).toEqual([560, 860]);
    expect(keepFullBox().checked).toBe(true);
  });

  it("自訂寬高限制在 200～2000：輸入 100 × 5000 → 200 × 2000", async () => {
    await openEditor();
    await setCanvasSize({ width: "100", height: "5000" });
    expect(sizeLabel()).toBe("📐 200×2000");
  });

  it("縮小畫布：已經畫好的東西不動、照樣留著，提示有幾個超出畫布", async () => {
    await openEditor();
    await insertPhoto(); // 120×60，放在 (430, 280)
    const before = fabricCanvas().getObjects()[0];
    const at = [before.left, before.top, before.scaleX];
    await setCanvasSize({ width: "300", height: "300" });
    expect(fabricCanvas().getObjects()).toHaveLength(1);
    expect([before.left, before.top, before.scaleX]).toEqual(at);
    expect(document.querySelector(".fe-error")?.textContent).toContain("有 1 個物件超出畫布");
  });

  it("改畫布大小可以復原、重做", async () => {
    // 空白的畫布（jsdom 不載入圖片：復原時重新載入圖片物件不會完成）
    await openEditor();
    await setCanvasSize({ preset: "直式" });
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(sizeLabel()).toBe("📐 860×560");
    expect(fabricCanvas().getWidth()).toBe(860);
    await act(async () => button("↷ 重做")!.click());
    await flush();
    expect(sizeLabel()).toBe("📐 560×860");
    expect(fabricCanvas().getHeight()).toBe(860);
  });

  it("方格跟著畫布大小（間距照畫布單位）", () => {
    expect(gridBackgroundSize("sparse", { width: 560, height: 860 })).toBe(`${(80 / 560) * 100}% ${(80 / 860) * 100}%`);
    expect(gridBackgroundSize("dense")).toBe(`${(20 / 860) * 100}% ${(20 / 560) * 100}%`);
  });
});

describe("縮放", () => {
  it("＋ 一段一段放大、－ 縮小、按百分比回到 100%、符合視窗；畫布元素跟著變大（Fabric 縮放，線條照樣清楚）", async () => {
    await openEditor();
    expect(zoomLabel()).toBe("100%");
    expect(button("符合視窗")!.className).toContain("on");
    await act(async () => button("＋")!.click());
    await act(async () => button("＋")!.click());
    expect(zoomLabel()).toBe("150%");
    expect(fabricCanvas().getZoom()).toBeCloseTo(1.5);
    expect([fabricCanvas().getWidth(), fabricCanvas().getHeight()]).toEqual([1290, 840]);
    expect(button("符合視窗")!.className).not.toContain("on");
    await act(async () => button("－")!.click());
    expect(zoomLabel()).toBe("125%");
    await act(async () => button("125%")!.click());
    expect(zoomLabel()).toBe("100%");
    await act(async () => button("＋")!.click());
    await act(async () => button("符合視窗")!.click());
    expect(zoomLabel()).toBe("100%");
    expect(button("符合視窗")!.className).toContain("on");
  });

  it("縮放範圍 25%～400%；大畫布最長邊不超過 4000 個螢幕像素", () => {
    expect(clampZoom(10, DEFAULT_CANVAS)).toBe(4);
    expect(clampZoom(0.01, DEFAULT_CANVAS)).toBe(0.25);
    expect(zoomLimit({ width: 2000, height: 1000 })).toBe(2);
    expect(stepZoom(1.22, 1, DEFAULT_CANVAS)).toBe(1.25);
    expect(stepZoom(1.22, -1, DEFAULT_CANVAS)).toBe(1);
    expect(stepZoom(2, 1, { width: 2000, height: 2000 })).toBe(2);
  });

  it("放大時存檔：存下的圖和 100% 時一模一樣（裁空白邊照 100% 算）", async () => {
    const onSave = await openEditor();
    await insertPhoto();
    const at100 = stripFigureMeta(await save(onSave));
    await act(async () => button("＋")!.click());
    await act(async () => button("＋")!.click());
    await act(async () => button("＋")!.click()); // 200%
    const spy = vi.spyOn(fabricCanvas(), "toCanvasElement");
    const at200 = stripFigureMeta(await save(onSave));
    expect(at200).toBe(at100);
    // 裁空白邊用的畫面是 100% 的大小（不是放大後的 1720×1120）
    expect((spy.mock.results[0].value as HTMLCanvasElement).width).toBe(860);
  });

  it("[P2] 🪄 AI 美化等畫布準備好才截圖：按了 ↶ 馬上按「產生」，送出去的是復原之後的畫面（另一個 AI 第 20 次複查：原本會截到還沒載完的畫布）", async () => {
    const ai: FigureAi = {
      canGenerate: true,
      expandPrompt: vi.fn(async () => "a clean diagram"),
      refinePrompt: vi.fn(),
      refineFromImage: vi.fn(),
      generate: vi.fn(async () => ({ dataUrl: "data:image/png;base64,RESULT", width: 512, height: 512 })),
      relabel: vi.fn(),
    };
    await openEditor({ ai });
    await insertPhoto();
    await act(async () => button("🪄 AI 美化")!.click());
    svgToPng.mockClear();
    await act(async () => {
      button("↶ 復原")!.click(); // 拿掉照片
      button("產生")!.click();
    });
    await flush();
    await flush();
    expect(svgToPng).toHaveBeenCalled();
    expect(svgToPng.mock.calls[0][0]).not.toContain("<image"); // 復原之後：沒有照片
  });
  it("🪄 AI 美化等 AI 回覆時按 ↶：結果照樣放上去（最底層），說明是照按「產生」時的畫面畫的（SPEC §11.2.6，2026-11-30 使用者同意）", async () => {
    let finish!: (v: { dataUrl: string; width: number; height: number }) => void;
    const ai: FigureAi = {
      canGenerate: true,
      expandPrompt: vi.fn(async () => "a clean diagram"),
      refinePrompt: vi.fn(),
      refineFromImage: vi.fn(),
      generate: vi.fn(() => new Promise<{ dataUrl: string; width: number; height: number }>((r) => (finish = r))),
      relabel: vi.fn(),
    };
    await openEditor({ ai });
    await stroke(1, 50, 50);
    await stroke(1, 200, 200);
    await act(async () => button("🪄 AI 美化")!.click());
    await act(async () => button("產生")!.click());
    await flush();
    await flush();
    expect(ai.generate).toHaveBeenCalled();
    await act(async () => button("↶ 復原")!.click()); // 拿掉第二筆
    await flush();
    await act(async () => finish({ dataUrl: "data:image/png;base64,RESULT", width: 512, height: 512 }));
    await flush();
    await flush();
    const objs = fabricCanvas().getObjects();
    expect(objs).toHaveLength(2);
    expect((objs[0] as { wbData?: { kind?: string } }).wbData?.kind).toBe("ai"); // 最底層
    const text = document.querySelector(".fe-error")?.textContent ?? "";
    expect(text).toContain("照按「產生」時的畫面");
    expect(text).toContain("不能再按 ↷ 重做");
  });
  /** 產圖要等 finish() 才回來的 AI */
  function waitingAi() {
    let finish!: (v: { dataUrl: string; width: number; height: number }) => void;
    const ai: FigureAi = {
      canGenerate: true,
      expandPrompt: vi.fn(async () => "a clean diagram"),
      refinePrompt: vi.fn(),
      refineFromImage: vi.fn(),
      generate: vi.fn(() => new Promise<{ dataUrl: string; width: number; height: number }>((r) => (finish = r))),
      relabel: vi.fn(),
    };
    return { ai, finish: () => finish({ dataUrl: "data:image/png;base64,RESULT", width: 512, height: 512 }) };
  }
  it("🪄 AI 美化等 AI 回覆時按 ↶ 再按 ↷：照樣放上去，說明照按「產生」時的畫面畫的，但不說不能重做（另一個 AI 第 23 次複查）", async () => {
    const { ai, finish } = waitingAi();
    await openEditor({ ai });
    await stroke(1, 50, 50);
    await stroke(1, 200, 200);
    await act(async () => button("🪄 AI 美化")!.click());
    await act(async () => button("產生")!.click());
    await flush();
    await flush();
    await act(async () => button("↶ 復原")!.click());
    await flush();
    await act(async () => button("↷ 重做")!.click());
    await flush();
    await act(async () => finish());
    await flush();
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(3);
    const text = document.querySelector(".fe-error")?.textContent ?? "";
    expect(text).toContain("照按「產生」時的畫面");
    expect(text).not.toContain("不能再按 ↷ 重做");
  });
  it("🪄 AI 美化等 AI 回覆時按 ↶ 但復原沒有完成：說明的是復原沒有完成（不被蓋掉；另一個 AI 第 23 次複查）", async () => {
    const { ai, finish } = waitingAi();
    await openEditor({ ai });
    await stroke(1, 50, 50);
    await act(async () => button("🪄 AI 美化")!.click());
    await act(async () => button("產生")!.click());
    await flush();
    await flush();
    const broken = vi.spyOn(sceneLoader, "load").mockRejectedValue(new Error("圖片讀不進來"));
    await act(async () => button("↶ 復原")!.click());
    await flush();
    broken.mockRestore();
    await act(async () => finish());
    await flush();
    await flush();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("復原（或重做）沒有完成");
  });
  it("[P3] 美化截圖時按了存檔、之後復原沒有完成：存檔被擋下時，合併的說明（復原沒有完成＋美化的結果放上去了）留著，後面接還沒存檔（另一個 AI 第 26 次複查）", async () => {
    const { ai, finish } = waitingAi();
    const onSave = await openEditor({ ai });
    await stroke(1, 50, 50);
    await stroke(1, 200, 200);
    await act(async () => button("↶ 復原")!.click()); // 留下可以重做的步驟
    await flush();
    await act(async () => button("🪄 AI 美化")!.click());
    await act(async () => {
      button("產生")!.click();
      button("完成並存檔")!.click(); // 存檔等美化做完
    });
    await flush();
    await flush();
    const broken = vi.spyOn(sceneLoader, "load").mockRejectedValue(new Error("圖片讀不進來"));
    await act(async () => button("↶ 復原")!.click()); // 沒有完成
    await flush();
    broken.mockRestore();
    await act(async () => finish());
    await flush();
    await flush();
    expect(onSave).not.toHaveBeenCalled();
    const text = document.querySelector(".fe-error")?.textContent ?? "";
    expect(text).toContain("復原（或重做）沒有完成");
    expect(text).toContain("照按「產生」時的畫面");
    expect(text).toContain("還沒存檔");
  });
  it("[P2] 只用手指畫（觸控、一筆一筆放開）：每一步用到哪些圖片的紀錄照樣清（另一個 AI 第 23 次複查：原本手指在畫面上時不清，放開後也沒補清）", async () => {
    await openEditor();
    await insertPhoto();
    await act(async () => button("✎ 筆")!.click());
    for (let i = 0; i < 66; i++) await stroke(1, 20 + (i % 20) * 30, 20 + Math.floor(i / 20) * 60);
    const srcs = (window as unknown as { __aiTutorDev: { figureHistorySrcs: Map<string, string[]> } }).__aiTutorDev.figureHistorySrcs;
    expect(srcs.size).toBeLessThanOrEqual(61);
  });
  it("放大時 🪄 AI 美化：送出去的草圖是整張畫布的 100%", async () => {
    const ai: FigureAi = {
      canGenerate: true,
      expandPrompt: vi.fn(async () => "a clean diagram"),
      refinePrompt: vi.fn(),
      refineFromImage: vi.fn(),
      generate: vi.fn(async () => ({ dataUrl: "data:image/png;base64,RESULT", width: 512, height: 512 })),
      relabel: vi.fn(),
    };
    await openEditor({ ai });
    await insertPhoto();
    await act(async () => button("＋")!.click());
    await act(async () => button("＋")!.click());
    await act(async () => button("🪄 AI 美化")!.click());
    await act(async () => button("產生")!.click());
    await flush();
    await flush();
    expect(svgToPng).toHaveBeenCalled();
    expect(svgToPng.mock.calls.at(-1)![0]).toMatch(/<svg [^>]*width="860" height="560" viewBox="0 0 860 560"/);
  });
  it("[P2] 🪄 AI 美化之後 ↶ 再 ↷：新圖照樣在最底層，存檔也是（另一個 AI 第 12 次複查：原本記下步驟之後才移到底層，↷ 之後跑到最上面、遮住筆跡）", async () => {
    const ai: FigureAi = {
      canGenerate: true,
      expandPrompt: vi.fn(async () => "a clean diagram"),
      refinePrompt: vi.fn(),
      refineFromImage: vi.fn(),
      generate: vi.fn(async () => ({ dataUrl: "data:image/png;base64,RESULT", width: 512, height: 512 })),
      relabel: vi.fn(),
    };
    const onSave = await openEditor({ ai });
    await insertPhoto();
    await act(async () => button("🪄 AI 美化")!.click());
    await act(async () => button("產生")!.click());
    await flush();
    await flush();
    const kinds = () => fabricCanvas().getObjects().map((o) => (o as { wbData?: { kind?: string } }).wbData?.kind ?? "photo");
    expect(kinds()).toEqual(["ai", "photo"]);
    // jsdom 不載入圖片：復原、重做讀回的圖片用記憶體裡的畫布
    const revive = vi.spyOn(FabricImage, "fromObject").mockImplementation((async (o: Record<string, unknown>) => {
      const { type: _t, src: _s, filters: _f, resizeFilter: _r, crossOrigin: _c, ...rest } = o;
      return new FabricImage(Object.assign(document.createElement("canvas"), { width: 120, height: 60 }), rest);
    }) as never);
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(kinds()).toEqual(["photo"]);
    await act(async () => button("↷ 重做")!.click());
    await flush();
    revive.mockRestore();
    expect(kinds()).toEqual(["ai", "photo"]);
    const svg = await save(onSave);
    expect((readFigureMeta(svg)!.fabric as { objects: Array<{ wbData?: { kind?: string } }> }).objects.map((o) => o.wbData?.kind ?? "photo")).toEqual(["ai", "photo"]);
  });

  it("打開舊圖還在載入（蓋著「載入中」）時：Ctrl＋滾輪照樣縮放（子 agent 複查：原本被蓋住的那一層擋掉）", async () => {
    const onSave = await openEditor();
    await stroke(1, 50, 50);
    const svg = await save(onSave);
    act(() => root!.unmount());
    root = null;
    const load = sceneLoader.load;
    const slow = vi.spyOn(sceneLoader, "load").mockImplementation(async (...args: Parameters<typeof sceneLoader.load>) => {
      await new Promise((r) => setTimeout(r, 300));
      return load.apply(sceneLoader, args);
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai: null, initialSvg: svg, subjectHint: "數學", onSave: vi.fn(), onCancel: vi.fn() })));
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))));
    const cover = document.querySelector<HTMLElement>(".fe-loading")!;
    expect(cover).not.toBeNull();
    const before = fabricCanvas().getZoom();
    const zoomWheel = new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true, clientX: 50, clientY: 50 });
    cover.dispatchEvent(zoomWheel);
    await frame();
    expect(zoomWheel.defaultPrevented).toBe(true);
    expect(fabricCanvas().getZoom()).toBeCloseTo(before * Math.exp(0.2));
    await act(async () => void (await new Promise((r) => setTimeout(r, 250))));
    slow.mockRestore();
  });
  it("📐 視窗開著時按 ↶（要重新讀圖片、比較慢），載入中按「套用」：等載完再改大小（子 agent 複查：原本關了視窗、沒改）", async () => {
    await openEditor();
    await stroke(1, 50, 50); // 一個復原步驟
    await act(async () => buttonStarting("📐")!.click());
    await act(async () => buttonStarting("直式")!.click());
    const load = sceneLoader.load;
    const slow = vi.spyOn(sceneLoader, "load").mockImplementation(async (...args: Parameters<typeof sceneLoader.load>) => {
      await new Promise((r) => setTimeout(r, 100));
      return load.apply(sceneLoader, args);
    });
    await act(async () => {
      button("↶ 復原")!.click();
      button("套用")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 200))));
    slow.mockRestore();
    expect(sizeLabel()).toBe("📐 560×860");
    expect(fabricCanvas().getObjects()).toHaveLength(0); // 復原也做了
  });
  it("📐 視窗開著時按 ↶（比較慢），載入中按「套用」再按「完成並存檔」：存的是新的大小（子 agent 第二輪複查：原本存檔搶先）", async () => {
    const onSave = await openEditor();
    await stroke(1, 50, 50);
    await stroke(1, 200, 200);
    await act(async () => buttonStarting("📐")!.click());
    await act(async () => buttonStarting("直式")!.click());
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
    expect(readFigureMeta(onSave.mock.calls[0][0] as string)!.canvas).toEqual({ width: 560, height: 860 });
  });
  it("Ctrl＋滾輪放大（不讓整個 App 縮放）；一般的滾輪不縮放", async () => {
    await openEditor();
    const host = document.querySelector<HTMLElement>(".fe-canvas-host")!;
    const zoomWheel = new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true, clientX: 50, clientY: 50 });
    host.dispatchEvent(zoomWheel);
    await frame();
    expect(zoomWheel.defaultPrevented).toBe(true);
    expect(fabricCanvas().getZoom()).toBeCloseTo(Math.exp(0.2));
    expect(zoomLabel()).toBe("122%");
    const scroll = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true });
    host.dispatchEvent(scroll);
    await frame();
    expect(scroll.defaultPrevented).toBe(false);
    expect(zoomLabel()).toBe("122%");
  });
});

describe("觸控螢幕兩指縮放", () => {

  it("對照組：一根手指畫筆跡，照常留下", async () => {
    await openEditor(); // 預設是 ✎ 筆
    touch("touchstart", [[1, 100, 100]], [[1, 100, 100]]);
    touch("touchmove", [[1, 140, 130]], [[1, 140, 130]]);
    touch("touchend", [], [[1, 140, 130]]);
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(1);
  });

  it("兩指張開放大、跟著手指移動；第一根手指先畫的筆跡撤回，不留復原步驟", async () => {
    await openEditor();
    touch("touchstart", [[1, 100, 100]], [[1, 100, 100]]);
    touch("touchmove", [[1, 140, 130]], [[1, 140, 130]]); // 第一根手指先畫了一段
    touch("touchstart", [[1, 140, 130], [2, 240, 130]], [[2, 240, 130]]); // 第二根手指：開始縮放
    touch("touchmove", [[1, 90, 130], [2, 290, 130]], [[1, 90, 130], [2, 290, 130]]); // 張開兩倍
    await frame();
    expect(fabricCanvas().getZoom()).toBeCloseTo(2);
    touch("touchend", [[1, 90, 130]], [[2, 290, 130]]);
    touch("touchend", [], [[1, 90, 130]]);
    await flush();
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(0);
    expect(button("↶ 復原")!.disabled).toBe(true);
    expect(zoomLabel()).toBe("200%");
  });

  /** 第一根手指先畫一段，第二根手指放上去縮放，再都放開 */
  async function pinchAfterStroke() {
    touch("touchstart", [[1, 100, 100]], [[1, 100, 100]]);
    touch("touchmove", [[1, 140, 130]], [[1, 140, 130]]);
    touch("touchstart", [[1, 140, 130], [2, 240, 130]], [[2, 240, 130]]);
    touch("touchmove", [[1, 90, 130], [2, 290, 130]], [[1, 90, 130], [2, 290, 130]]);
    await frame();
    touch("touchend", [[1, 90, 130]], [[2, 290, 130]]);
    touch("touchend", [], [[1, 90, 130]]);
    await flush();
    await flush();
  }

  it("[P2] 畫兩筆、復原一筆後兩指縮放：重做紀錄還在，按重做拿回第二筆（2026-11-23 複查）", async () => {
    await openEditor();
    await stroke(1, 50, 50);
    await stroke(1, 200, 200);
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(1);
    expect(button("↷ 重做")!.disabled).toBe(false);
    await pinchAfterStroke();
    expect(fabricCanvas().getObjects()).toHaveLength(1);
    expect(button("↷ 重做")!.disabled).toBe(false);
    await act(async () => button("↷ 重做")!.click());
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(2);
  });

  it("[P2] 復原紀錄滿 60 筆時兩指縮放：第一根手指的筆跡照樣撤回，不會存進圖檔（2026-11-23 複查）", async () => {
    const onSave = await openEditor();
    for (let i = 0; i < 62; i++) await stroke(1, 20 + (i % 20) * 30, 20 + Math.floor(i / 20) * 60);
    expect(fabricCanvas().getObjects()).toHaveLength(62);
    await pinchAfterStroke();
    expect(fabricCanvas().getObjects()).toHaveLength(62);
    const svg = await save(onSave);
    expect((readFigureMeta(svg)!.fabric as { objects: unknown[] }).objects).toHaveLength(62);
  });
  it("[P2] 撤回第一根手指的筆跡時有一張圖片讀不進來：照樣只撤回筆跡，圖片留著（另一個 AI 第 10 次複查同一個原因：Fabric 略過那張圖，圖片跟著不見）", async () => {
    await openEditor();
    await insertPhoto();
    await act(async () => button("✎ 筆")!.click());
    // 記憶體裡沒有那張圖、要重新讀（備用路徑；SPEC §11.2.6），又讀不進來
    const miss = vi.spyOn(DecodedImages.prototype, "get").mockReturnValue(undefined);
    const broken = vi.spyOn(FabricImage, "fromObject").mockRejectedValue(new Error("無法解碼"));
    await pinchAfterStroke();
    broken.mockRestore();
    miss.mockRestore();
    const objs = fabricCanvas().getObjects();
    expect(objs).toHaveLength(1);
    expect(objs[0]).toBeInstanceOf(FabricImage);
  });

  it("[P3] 復原拿掉照片後，第一根手指放上文字、第二根手指縮放：撤回之後按 ↷，照片不用重新解碼（另一個 AI 第 22 次複查：原本手指放的文字清掉重做時，連圖片快取一起清了）", async () => {
    await openEditor();
    await insertPhoto();
    await act(async () => button("↶ 復原")!.click()); // 拿掉照片：重做紀錄裡有它
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(0);
    await act(async () => button("T 文字")!.click());
    await pinchAfterStroke(); // 第一根手指一按就放上文字（記下一步、清掉重做）；縮放後撤回，重做紀錄回來
    expect(fabricCanvas().getObjects()).toHaveLength(0);
    const decode = vi.spyOn(FabricImage, "fromObject").mockRejectedValue(new Error("不應該重新解碼"));
    await act(async () => button("↷ 重做")!.click());
    await flush();
    const calls = decode.mock.calls.length;
    decode.mockRestore();
    expect(calls).toBe(0);
    expect(fabricCanvas().getObjects()).toHaveLength(1);
  });

  /** 圖片載入延後到 release() 才完成（縮放的時候才放上畫布） */
  async function startSlowPhoto() {
    let release!: () => void;
    const loaded = new Promise<void>((r) => (release = r));
    vi.mocked(FabricImage.fromURL).mockImplementationOnce(async () => {
      await loaded;
      return new FabricImage(Object.assign(document.createElement("canvas"), { width: 120, height: 60 }));
    });
    const input = document.querySelector<HTMLInputElement>("label.fe-tool.file input[type=file]")!;
    const dt = { 0: new File(["x"], "photo.png", { type: "image/png" }), length: 1, item: () => null };
    Object.defineProperty(input, "files", { value: dt, configurable: true });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    await flush();
    return async () => {
      await act(async () => release());
      await flush();
    };
  }

  it("[P2] 選取模式下兩指縮放時，延後載入的圖片放上畫布：手指放開後圖片照樣在（2026-11-23 複查）", async () => {
    await openEditor();
    await act(async () => button("↖ 選取")!.click());
    const photoLoaded = await startSlowPhoto();
    touch("touchstart", [[1, 300, 300]], [[1, 300, 300]]);
    touch("touchstart", [[1, 300, 300], [2, 400, 300]], [[2, 400, 300]]);
    touch("touchmove", [[1, 250, 300], [2, 450, 300]], [[1, 250, 300], [2, 450, 300]]);
    await photoLoaded(); // 縮放的時候圖片放上去
    expect(fabricCanvas().getObjects()).toHaveLength(1);
    touch("touchend", [[1, 250, 300]], [[2, 450, 300]]);
    touch("touchend", [], [[1, 250, 300]]);
    await flush();
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(1);
    expect(fabricCanvas().getObjects()[0]).toBeInstanceOf(FabricImage);
    expect(button("↶ 復原")!.disabled).toBe(false); // 插入圖片是一個復原步驟
  });

  it("[P2] 第一根手指拉了矩形、縮放時圖片放上畫布：只撤回矩形，圖片留著；按復原拿掉圖片（2026-11-23 複查）", async () => {
    await openEditor();
    await act(async () => button("▭ 矩形")!.click());
    const photoLoaded = await startSlowPhoto();
    touch("touchstart", [[1, 100, 100]], [[1, 100, 100]]);
    touch("touchmove", [[1, 180, 160]], [[1, 180, 160]]); // 拉出矩形
    touch("touchstart", [[1, 180, 160], [2, 280, 160]], [[2, 280, 160]]);
    await photoLoaded();
    touch("touchmove", [[1, 130, 160], [2, 330, 160]], [[1, 130, 160], [2, 330, 160]]);
    touch("touchend", [[1, 130, 160]], [[2, 330, 160]]);
    touch("touchend", [], [[1, 130, 160]]); // Fabric 收到放開：矩形在這時候放上去（手指做的）
    await flush();
    await flush();
    const objs = fabricCanvas().getObjects();
    expect(objs).toHaveLength(1);
    expect(objs[0]).toBeInstanceOf(FabricImage);
    expect(button("▭ 矩形")!.className).toContain("on"); // 工具不變
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(0);
  });

  /** 用手指拉一個矩形 */
  async function touchRect(x0: number, y0: number, x1: number, y1: number) {
    await act(async () => button("▭ 矩形")!.click());
    touch("touchstart", [[9, x0, y0]], [[9, x0, y0]]);
    touch("touchmove", [[9, x1, y1]], [[9, x1, y1]]);
    touch("touchend", [], [[9, x1, y1]]);
    await flush();
  }
  /** 第一根手指從 (x, y) 拖到 (x + dx, y)，第二根手指放上去縮放；縮放時 duringPinch() 放上圖片，再都放開 */
  async function dragThenPinch(x: number, y: number, dx: number, duringPinch: () => Promise<void>) {
    touch("touchstart", [[1, x, y]], [[1, x, y]]);
    touch("touchmove", [[1, x + dx, y]], [[1, x + dx, y]]);
    touch("touchstart", [[1, x + dx, y], [2, x + dx + 100, y]], [[2, x + dx + 100, y]]);
    touch("touchmove", [[1, x + dx - 50, y], [2, x + dx + 150, y]], [[1, x + dx - 50, y], [2, x + dx + 150, y]]);
    await duringPinch();
    touch("touchend", [[1, x + dx - 50, y]], [[2, x + dx + 150, y]]);
    touch("touchend", [], [[1, x + dx - 50, y]]);
    await flush();
    await flush();
  }
  const rects = () => fabricCanvas().getObjects().filter((o) => !(o instanceof FabricImage));
  const where = () => rects().map((o) => [Math.round(o.getBoundingRect().left), Math.round(o.getBoundingRect().top)]);

  it("[P2] 全選兩個矩形、第一根手指拖動後兩指縮放，縮放時圖片放上畫布：兩個矩形回到原位，存檔也是（2026-11-23 複查）", async () => {
    const onSave = await openEditor();
    await touchRect(100, 100, 160, 140);
    await touchRect(300, 100, 360, 140);
    const before = where();
    await act(async () => button("☐ 全選")!.click());
    const photoLoaded = await startSlowPhoto();
    await dragThenPinch(130, 120, 80, photoLoaded);
    expect(fabricCanvas().getObjects()).toHaveLength(3); // 兩個矩形和圖片
    expect(where()).toEqual(before);
    const meta = readFigureMeta(await save(onSave))!;
    const saved = (meta.fabric as { objects: Array<{ type: string; left: number }> }).objects.filter((o) => !/image/i.test(o.type));
    // 存下的位置就是原位（上面已經確認畫布上的矩形回到原位）
    expect(saved.map((o) => Math.round(o.left))).toEqual(rects().map((o) => Math.round(o.left)));
  });

  it("[P3] 第一根手指拉矩形、縮放時兩張圖片先後放上畫布：放開後矩形撤回；按一次復原回到放下手指之前，矩形不會跑回來（2026-11-23 複查）", async () => {
    await openEditor();
    await act(async () => button("▭ 矩形")!.click());
    const first = await startSlowPhoto();
    const second = await startSlowPhoto();
    touch("touchstart", [[1, 100, 100]], [[1, 100, 100]]);
    touch("touchmove", [[1, 180, 160]], [[1, 180, 160]]); // 拉到一半的矩形
    touch("touchstart", [[1, 180, 160], [2, 280, 160]], [[2, 280, 160]]);
    await first();
    await second();
    touch("touchend", [[1, 180, 160]], [[2, 280, 160]]);
    touch("touchend", [], [[1, 180, 160]]);
    await flush();
    await flush();
    expect(fabricCanvas().getObjects().map((o) => o instanceof FabricImage)).toEqual([true, true]);
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(0);
    expect(button("↶ 復原")!.disabled).toBe(true);
  });

  /** 復原、重做時重新載入圖片物件（jsdom 不載入圖片：用記憶體裡的畫布） */
  function restorableImages() {
    return vi.spyOn(FabricImage, "fromObject").mockImplementation((async (o: Record<string, unknown>) => {
      const img = new FabricImage(Object.assign(document.createElement("canvas"), { width: 120, height: 60 }));
      img.set({ left: o.left, top: o.top, scaleX: o.scaleX, scaleY: o.scaleY, originX: o.originX, originY: o.originY });
      return img;
    }) as never);
  }
  const kinds = () => fabricCanvas().getObjects().map((o) => (o instanceof FabricImage ? "image" : o.type));

  it("[P3] 矩形工具放下第一根手指馬上加第二根手指，縮放時圖片放上畫布：復原再重做不會多出 1×1 的矩形，存檔也沒有（2026-11-23 複查）", async () => {
    const spy = restorableImages();
    try {
      const onSave = await openEditor();
      await act(async () => button("▭ 矩形")!.click());
      const photoLoaded = await startSlowPhoto();
      touch("touchstart", [[1, 100, 100]], [[1, 100, 100]]); // 還沒拉動：預覽是 1×1 的矩形
      touch("touchstart", [[1, 100, 100], [2, 200, 100]], [[2, 200, 100]]);
      await photoLoaded();
      touch("touchend", [[1, 100, 100]], [[2, 200, 100]]);
      touch("touchend", [], [[1, 100, 100]]);
      await flush();
      await flush();
      expect(kinds()).toEqual(["image"]);
      await act(async () => button("↶ 復原")!.click());
      await flush();
      expect(kinds()).toEqual([]);
      await act(async () => button("↷ 重做")!.click());
      await flush();
      expect(kinds()).toEqual(["image"]);
      const meta = readFigureMeta(await save(onSave))!;
      expect((meta.fabric as { objects: Array<{ type: string }> }).objects.map((o) => o.type.toLowerCase())).toEqual(["image"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("[P3] 一根手指拉矩形時圖片放上畫布（沒有縮放）：拉完後按一次復原，只拿掉矩形，不會留下拉到一半的矩形（2026-11-23 複查）", async () => {
    const spy = restorableImages();
    try {
      await openEditor();
      await act(async () => button("▭ 矩形")!.click());
      const photoLoaded = await startSlowPhoto();
      touch("touchstart", [[1, 100, 100]], [[1, 100, 100]]);
      touch("touchmove", [[1, 140, 130]], [[1, 140, 130]]); // 拉到一半
      await photoLoaded(); // 這時候記下的一步不能帶著預覽
      touch("touchmove", [[1, 220, 190]], [[1, 220, 190]]);
      touch("touchend", [], [[1, 220, 190]]);
      await flush();
      expect(kinds()).toEqual(["image", "rect"]);
      await act(async () => button("↶ 復原")!.click());
      await flush();
      expect(kinds()).toEqual(["image"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("[P3] 第一根手指拖動一個矩形、縮放時圖片放上畫布：放開後矩形回到原位；按復原時圖片拿掉、矩形照樣在原位（2026-11-23 複查）", async () => {
    await openEditor();
    await touchRect(100, 100, 160, 140);
    const before = where();
    const photoLoaded = await startSlowPhoto();
    await dragThenPinch(130, 120, 80, photoLoaded);
    expect(where()).toEqual(before);
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(1); // 圖片拿掉
    expect(where()).toEqual(before);
  });
});

describe("復原畫布大小時「保留整張畫布」跟著回去（2026-11-23 複查）", () => {
  it("[P3] 切到直式（自動勾選）再復原：回到 860×560、不勾選，存檔照舊裁掉空白邊；重做再勾回來", async () => {
    await openEditor();
    expect(keepFullBox().checked).toBe(false);
    await setCanvasSize({ preset: "直式" });
    expect(keepFullBox().checked).toBe(true);
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(sizeLabel()).toBe("📐 860×560");
    expect(keepFullBox().checked).toBe(false);
    await act(async () => button("↷ 重做")!.click());
    await flush();
    expect(sizeLabel()).toBe("📐 560×860");
    expect(keepFullBox().checked).toBe(true);
  });

  it("[P3] 先手動勾選再改成直式，復原：回到 860×560、照樣勾選（改大小之前就是勾選的；2026-11-23 複查）", async () => {
    await openEditor();
    await stroke(1, 50, 50);
    await act(async () => keepFullBox().click()); // 手動勾選
    await setCanvasSize({ preset: "直式" });
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(sizeLabel()).toBe("📐 860×560");
    expect(keepFullBox().checked).toBe(true);
  });

  it("[P3] 打開時是勾選的、先手動取消再改成直式，復原：回到不勾選（2026-11-23 複查）", async () => {
    const onSave = await openEditor();
    await stroke(1, 50, 50);
    await act(async () => keepFullBox().click());
    const svg = await save(onSave); // 存成「保留整張畫布」的圖
    act(() => root!.unmount());
    root = null;
    await openEditor({ initialSvg: svg });
    expect(keepFullBox().checked).toBe(true);
    await act(async () => keepFullBox().click()); // 手動取消
    await setCanvasSize({ preset: "直式" });
    expect(keepFullBox().checked).toBe(true);
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(sizeLabel()).toBe("📐 860×560");
    expect(keepFullBox().checked).toBe(false);
  });

  it("對照組：手動勾選不算復原步驟，復原畫筆跡的步驟不會把它改回去", async () => {
    await openEditor();
    await stroke(1, 50, 50);
    await act(async () => keepFullBox().click()); // 手動勾選
    expect(keepFullBox().checked).toBe(true);
    await act(async () => button("↶ 復原")!.click()); // 復原那一筆（畫布大小沒變）
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(0);
    expect(keepFullBox().checked).toBe(true);
  });
});

describe("非整數的放大倍數：裁空白邊照完整的畫布大小（2026-11-23 複查）", () => {
  it("[P3] Ctrl＋滾輪放大到 122% 後存檔：裁空白邊用的畫面剛好 860×560（不會少最右邊、最下面一排）", async () => {
    const onSave = await openEditor();
    await insertPhoto();
    const host = document.querySelector<HTMLElement>(".fe-canvas-host")!;
    host.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
    await frame();
    expect(zoomLabel()).toBe("122%");
    const spy = vi.spyOn(fabricCanvas(), "toCanvasElement");
    await save(onSave);
    const el = spy.mock.results[0].value as HTMLCanvasElement;
    expect([el.width, el.height]).toEqual([860, 560]);
  });
});
