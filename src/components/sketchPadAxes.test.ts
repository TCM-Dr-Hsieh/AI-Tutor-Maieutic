// @vitest-environment jsdom
/**
 * ✏️ 手寫視窗的 ⊥ 坐標軸、⟂ 3D 軸（2026-11-23 加入，SPEC §12.6）：和圖案視窗同一個面板（figure/DslPanel.tsx），
 * 預設不勾格線；放上去後和形狀一樣可以拖曳、縮放，點到其他地方、換工具就畫進點陣圖
 * → 真的畫出手寫視窗操作（jsdom 沒有畫布：2D context 用不做事的替身，圖片載入用記憶體裡的畫布）
 */
import { FabricImage, Polyline, Rect, type Canvas, type FabricObject } from "fabric";
import { WbPoly } from "../figure/shapes";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import SketchPad from "./SketchPad";
import FigureEditor from "../figure/FigureEditor";
import { renderFigure, type FigureSpec } from "../figure/dsl";
import DslPanel from "../figure/DslPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** 放到畫布的圖片網址（解出來是 SVG） */
const loaded: string[] = [];
/** 依序記下：畫進點陣圖（commit 把上層畫進下層）、送出 PNG */
const log: string[] = [];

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
        if (k === "drawImage") return () => void (canvas.classList.contains("sketch-raster") && log.push("畫進點陣圖"));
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
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (cb: BlobCallback) {
    cb(new Blob(["png"], { type: "image/png" }));
  });
  // 畫布在畫面上的位置和大小（jsdom 不排版）：上層 Fabric 才算得出滑鼠點到哪裡
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLCanvasElement) {
    return { left: 0, top: 0, right: this.width, bottom: this.height, width: this.width, height: this.height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
  vi.spyOn(FabricImage, "fromURL").mockImplementation(async (url: string) => {
    loaded.push(url);
    return Object.assign(new FabricImage(Object.assign(document.createElement("canvas"), { width: 480, height: 360 })), { __url: url });
  });
});

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  loaded.length = 0;
  log.length = 0;
});

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const sketchCanvas = () => (window as unknown as { __aiTutorDev: { sketchCanvas: Canvas } }).__aiTutorDev.sketchCanvas;
function setValue(el: HTMLInputElement, v: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
const svgOf = (url: string) => decodeURIComponent(url.slice(url.indexOf(",") + 1));
const key = (k: string, opts: KeyboardEventInit = {}, target: EventTarget = document) =>
  act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...opts })));

async function openPad() {
  const onCancel = vi.fn();
  const onDone = vi.fn(() => void log.push("送出"));
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(SketchPad, { onDone, onCancel })));
  await flush();
  return { onCancel, onDone };
}

/** 下一次載入的圖片等 release() 才好（之後的照常馬上好） */
function deferredLoad() {
  let release!: () => void;
  vi.mocked(FabricImage.fromURL).mockImplementationOnce(
    (url: string) =>
      new Promise((r) => {
        loaded.push(url);
        release = () => r(Object.assign(new FabricImage(Object.assign(document.createElement("canvas"), { width: 480, height: 360 })), { __url: url }));
      }),
  );
  return { release: () => release() };
}

/** 在上層（Fabric）按下、拖曳、放開（Fabric 用滑鼠事件：按下在上層，移動、放開在 document） */
async function mouseDrag(from: { x: number; y: number }, to: { x: number; y: number }, mods: MouseEventInit = {}) {
  const el = sketchCanvas().upperCanvasEl;
  const ev = (type: string, p: { x: number; y: number }) => new MouseEvent(type, { clientX: p.x, clientY: p.y, button: 0, buttons: 1, bubbles: true, cancelable: true, ...mods });
  await act(async () => void el.dispatchEvent(ev("mousedown", from)));
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  await act(async () => void document.dispatchEvent(ev("mousemove", mid)));
  await act(async () => void document.dispatchEvent(ev("mousemove", to)));
  await act(async () => void document.dispatchEvent(ev("mouseup", to)));
  await flush();
}

/** 2D 坐標軸的面板預設（和圖案視窗一樣，只有格線不勾） */
const AXES2D: FigureSpec = { width: 480, height: 360, view: { xMin: -5, xMax: 5, yMin: -5, yMax: 5, aspect: "equal" }, axes: { x: { label: "x" }, y: { label: "y" }, grid: false }, elements: [] };

describe("手寫視窗：⊥ 坐標軸、⟂ 3D 軸", () => {
  it("⊥ 坐標軸：面板和圖案視窗一樣，格線預設不勾；放到畫布的是同一張繪圖 DSL 的圖（背景透明），放在中間、選起來", async () => {
    await openPad();
    await act(async () => button("⊥ 坐標軸")!.click());
    const panel = document.querySelector(".fe-panel")!;
    expect(panel.querySelector("h4")?.textContent).toBe("2D 坐標軸");
    const gridBox = [...panel.querySelectorAll("label")].find((l) => l.textContent?.includes("格線"))!.querySelector("input")!;
    expect(gridBox.checked).toBe(false);
    await act(async () => button("放到畫布")!.click());
    await flush();
    expect(document.querySelector(".fe-panel")).toBeNull();
    expect(loaded).toHaveLength(1);
    expect(svgOf(loaded[0])).toBe(renderFigure({ ...AXES2D, background: "none" }).svg);
    expect(svgOf(loaded[0])).not.toContain('stroke="#d6dae1"'); // 沒有格線
    const fc = sketchCanvas();
    const img = fc.getActiveObject()!;
    expect(img).toBeInstanceOf(FabricImage);
    expect([img.left, img.top, img.originX, img.originY]).toEqual([500, 340, "center", "center"]);
    // 只留四個角：等比例縮放，軸上的字不變形
    expect(["ml", "mr", "mt", "mb"].map((c) => img.isControlVisible(c))).toEqual([false, false, false, false]);
    expect(img.isControlVisible("br")).toBe(true);
    expect(document.querySelector(".fe-selbar")?.textContent).toContain("已選取");
  });

  it("勾了格線就有格線；⟂ 3D 軸放上去的是 3D 坐標軸（軸名稱預設 x、y、z）", async () => {
    await openPad();
    await act(async () => button("⊥ 坐標軸")!.click());
    const gridBox = [...document.querySelectorAll(".fe-panel label")].find((l) => l.textContent?.includes("格線"))!.querySelector("input")!;
    await act(async () => gridBox.click());
    await act(async () => button("放到畫布")!.click());
    await flush();
    expect(svgOf(loaded[0])).toContain('stroke="#d6dae1"');
    await act(async () => button("⟂ 3D 軸")!.click());
    expect(document.querySelector(".fe-panel h4")?.textContent).toBe("3D 坐標軸");
    await act(async () => button("放到畫布")!.click());
    await flush();
    expect(svgOf(loaded[1])).toBe(renderFigure({ width: 360, height: 300, axes3d: { length: 4, labels: ["x", "y", "z"] }, elements: [], background: "none" }).svg);
    // 一次只有一個可以編輯的：放 3D 軸之前，2D 軸已經畫進點陣圖
    expect(sketchCanvas().getObjects()).toHaveLength(1);
  });

  it("用筆的時候放上坐標軸：上層暫時接收滑鼠（可以拖曳、縮放）；換工具就畫進點陣圖，上層又不接收", async () => {
    await openPad(); // 預設是筆
    const vector = () => document.querySelector(".sketch-vector")!;
    expect(vector().classList.contains("passive")).toBe(true);
    await act(async () => button("⊥ 坐標軸")!.click());
    await act(async () => button("放到畫布")!.click());
    await flush();
    expect(vector().classList.contains("passive")).toBe(false);
    await act(async () => button("▱ 橡皮擦")!.click());
    await flush();
    expect(sketchCanvas().getObjects()).toHaveLength(0); // 畫進點陣圖了
    expect(vector().classList.contains("passive")).toBe(true);
    expect(button("↷ 重做")!.disabled).toBe(true);
  });

  it("還沒定下來的坐標軸：Delete 刪掉、↶ 復原拿掉（不畫進點陣圖）", async () => {
    await openPad();
    await act(async () => button("⊥ 坐標軸")!.click());
    await act(async () => button("放到畫布")!.click());
    await flush();
    await key("Delete");
    expect(sketchCanvas().getObjects()).toHaveLength(0);
    await act(async () => button("⊥ 坐標軸")!.click());
    await act(async () => button("放到畫布")!.click());
    await flush();
    await act(async () => button("↶ 復原")!.click());
    expect(sketchCanvas().getObjects()).toHaveLength(0);
  });

  it("面板開著時按 Esc：只關面板，手寫視窗和草稿都還在", async () => {
    const { onCancel } = await openPad();
    await act(async () => button("⊥ 坐標軸")!.click());
    await key("Escape");
    expect(document.querySelector(".fe-panel")).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    expect(button("完成")).toBeTruthy();
  });

  it("在面板的欄位裡按 Ctrl+Z、Delete：是欄位自己的，畫布上剛放的坐標軸不會被復原、刪掉", async () => {
    await openPad();
    await act(async () => button("⊥ 坐標軸")!.click());
    await act(async () => button("放到畫布")!.click());
    await flush();
    await act(async () => button("⟂ 3D 軸")!.click());
    const input = document.querySelector<HTMLInputElement>(".fe-panel input")!;
    input.focus();
    await key("z", { ctrlKey: true }, input);
    await key("Delete", {}, input);
    expect(sketchCanvas().getObjects()).toHaveLength(1);
  });

  it("放好坐標軸、換成「╱ 線」：坐標軸先定下來，從原點拖曳畫的是線（不會拖走坐標軸）", async () => {
    await openPad();
    await act(async () => button("⊥ 坐標軸")!.click());
    await act(async () => button("放到畫布")!.click());
    await flush();
    await act(async () => button("╱ 線")!.click());
    await flush();
    expect(sketchCanvas().getObjects()).toHaveLength(0);
    expect(log).toEqual(["畫進點陣圖"]);
    // 從原點（畫布中間）往右上拖：畫出一條線，選起來
    await mouseDrag({ x: 500, y: 340 }, { x: 640, y: 240 });
    const objs = sketchCanvas().getObjects();
    expect(objs).toHaveLength(1);
    expect(objs[0]).not.toBeInstanceOf(FabricImage);
  });

  it("形狀工具之間換工具也定下來：畫好矩形、換成「◯ 圓」，矩形畫進點陣圖", async () => {
    await openPad();
    await act(async () => button("▭ 矩形")!.click());
    await mouseDrag({ x: 100, y: 100 }, { x: 260, y: 200 });
    expect(sketchCanvas().getObjects()).toHaveLength(1);
    await act(async () => button("◯ 圓")!.click());
    await flush();
    expect(sketchCanvas().getObjects()).toHaveLength(0);
    expect(log).toEqual(["畫進點陣圖"]);
  });

  it("按住 Shift 拉右下角：坐標軸照樣等比例（橫向、縱向一樣大），左上角不動", async () => {
    await openPad();
    await act(async () => button("⊥ 坐標軸")!.click());
    await act(async () => button("放到畫布")!.click());
    await flush();
    const img = sketchCanvas().getActiveObject()!;
    const tl = img.getCoords()[0];
    // 480 × 360 放在中間：右下角在 (740, 520)；往右拉很多、往下拉一點
    await mouseDrag({ x: 740, y: 520 }, { x: 900, y: 540 }, { shiftKey: true });
    expect(img.scaleX).toBeGreaterThan(1.05);
    expect(img.scaleY).toBeCloseTo(img.scaleX, 6);
    const tl2 = img.getCoords()[0];
    expect([tl2.x, tl2.y].map((v) => Math.round(v))).toEqual([tl.x, tl.y].map((v) => Math.round(v)));
  });

  it("對照組：形狀照舊可以按住 Shift 自由縮放（只有坐標軸鎖住等比例）", async () => {
    await openPad();
    await act(async () => button("▭ 矩形")!.click());
    await mouseDrag({ x: 100, y: 100 }, { x: 300, y: 200 });
    const rect = sketchCanvas().getActiveObject()!;
    const br = rect.getCoords()[2];
    await mouseDrag({ x: br.x, y: br.y }, { x: br.x + 160, y: br.y + 10 }, { shiftKey: true });
    expect(Math.abs(rect.scaleX - rect.scaleY)).toBeGreaterThan(0.2);
  });

  it("坐標軸還在載入就按「完成」：等它放上去、畫進點陣圖之後才送出", async () => {
    let release!: () => void;
    vi.mocked(FabricImage.fromURL).mockImplementationOnce(
      (url: string) =>
        new Promise((r) => {
          loaded.push(url);
          release = () => r(new FabricImage(Object.assign(document.createElement("canvas"), { width: 480, height: 360 })));
        }),
    );
    const { onDone } = await openPad();
    await act(async () => button("⊥ 坐標軸")!.click());
    await act(async () => button("放到畫布")!.click());
    await act(async () => button("完成")!.click());
    await flush();
    expect(onDone).not.toHaveBeenCalled();
    await act(async () => release());
    await flush();
    await flush();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(log).toEqual(["畫進點陣圖", "送出"]);
  });

  it("⟂ 3D 軸：沒有「軸長」（只有坐標軸時畫出來都一樣），改成三個軸名稱；z 改成 t，畫出來的 z 軸標 t", async () => {
    await openPad();
    await act(async () => button("⟂ 3D 軸")!.click());
    const panel = document.querySelector(".fe-panel")!;
    expect(panel.textContent).not.toContain("軸長");
    const names = [...panel.querySelectorAll("label")].filter((l) => /^[xyz] 軸名稱/.test(l.textContent ?? "")).map((l) => l.querySelector("input")!);
    expect(names.map((i) => i.value)).toEqual(["x", "y", "z"]);
    await act(async () => setValue(names[2], "t"));
    await act(async () => button("放到畫布")!.click());
    await flush();
    const svg = svgOf(loaded[0]);
    expect(svg).toBe(renderFigure({ width: 360, height: 300, axes3d: { length: 4, labels: ["x", "y", "t"] }, elements: [], background: "none" }).svg);
    expect(svg).not.toBe(renderFigure({ width: 360, height: 300, axes3d: { length: 4 }, elements: [], background: "none" }).svg);
  });

  it("圖案視窗重新編輯舊的 3D 軸：顯示原本的軸名稱，按「放到畫布」保留原本的軸長", async () => {
    const onOk = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const initial: FigureSpec = { width: 360, height: 300, axes3d: { length: 8, labels: ["a", "b", "c"] }, elements: [] };
    act(() => root!.render(createElement(DslPanel, { preset: "axes3d", initial, onOk, onCancel: vi.fn() })));
    await flush();
    const inputs = [...document.querySelectorAll<HTMLInputElement>(".fe-panel input")];
    expect(inputs.map((i) => i.value)).toEqual(["a", "b", "c"]);
    await act(async () => button("放到畫布")!.click());
    expect(onOk).toHaveBeenCalledWith({ width: 360, height: 300, axes3d: { length: 8, labels: ["a", "b", "c"] }, elements: [] });
  });

  it("檢查者的例子：連續放 xy 軸（載入慢）和 xyz 軸，按「完成」：兩組都畫進點陣圖才送出", async () => {
    const later = deferredLoad();
    const { onDone } = await openPad();
    await act(async () => button("⊥ 坐標軸")!.click());
    await act(async () => button("放到畫布")!.click()); // xy：載入慢
    await act(async () => button("⟂ 3D 軸")!.click());
    await act(async () => button("放到畫布")!.click()); // xyz：馬上載好
    await flush();
    expect(sketchCanvas().getObjects()).toHaveLength(0); // xyz 等 xy 先放
    await act(async () => button("完成")!.click());
    await flush();
    expect(onDone).not.toHaveBeenCalled();
    await act(async () => later.release());
    await flush();
    await flush();
    expect(onDone).toHaveBeenCalledTimes(1);
    // xy 放上去 → 放 xyz 時 xy 定下來 → 完成時 xyz 定下來 → 送出
    expect(log).toEqual(["畫進點陣圖", "畫進點陣圖", "送出"]);
  });

  it("依序放：xy 先放、xyz 後放，最後選著的是 xyz（3D）", async () => {
    const later = deferredLoad();
    await openPad();
    await act(async () => button("⊥ 坐標軸")!.click());
    await act(async () => button("放到畫布")!.click());
    await act(async () => button("⟂ 3D 軸")!.click());
    await act(async () => button("放到畫布")!.click());
    await act(async () => later.release());
    await flush();
    await flush();
    const objs = sketchCanvas().getObjects();
    expect(objs).toHaveLength(1);
    expect(objs[0]).toBe(sketchCanvas().getActiveObject());
    expect(log).toEqual(["畫進點陣圖"]); // xy 已經定下來
    expect(svgOf(loaded[1])).toContain(">z<");
    expect((objs[0] as FabricImage & { __url?: string }).__url).toBe(loaded[1]);
  });

  it("檢查者的例子：xy 軸還在載入時換成「╱ 線」：載好後直接定下來（不選起來），從原點拖曳畫的是線", async () => {
    const later = deferredLoad();
    await openPad();
    await act(async () => button("⊥ 坐標軸")!.click());
    await act(async () => button("放到畫布")!.click());
    await act(async () => button("╱ 線")!.click());
    await act(async () => later.release());
    await flush();
    expect(sketchCanvas().getObjects()).toHaveLength(0);
    expect(log).toEqual(["畫進點陣圖"]);
    await mouseDrag({ x: 500, y: 340 }, { x: 640, y: 240 });
    const objs = sketchCanvas().getObjects();
    expect(objs).toHaveLength(1);
    expect(objs[0]).not.toBeInstanceOf(FabricImage);
  });

  it("圖案視窗的坐標軸照舊：格線預設勾選", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai: null, subjectHint: "", onSave: vi.fn(), onCancel: vi.fn() })));
    await flush();
    await act(async () => button("⊥ 坐標軸")!.click());
    const gridBox = [...document.querySelectorAll(".fe-panel label")].find((l) => l.textContent?.includes("格線"))!.querySelector("input")!;
    expect(gridBox.checked).toBe(true);
  });
});

describe("圖案視窗：換編另一個物件、換成別種坐標軸時是新的面板（2026-11-23 複查）", () => {
  type Dsl = FabricImage & { wbData?: { kind: "dsl"; preset: string; spec: FigureSpec } };
  const figureCanvas = () => (window as unknown as { __aiTutorDev: { figureCanvas: Canvas } }).__aiTutorDev.figureCanvas;
  const axes3d = (length: number, labels: [string, string, string]): FigureSpec => ({ width: 360, height: 300, axes3d: { length, labels }, elements: [] });
  const panelInputs = () => [...document.querySelectorAll<HTMLInputElement>(".fe-panel input")];
  const dblclickAt = (x: number, y: number) =>
    act(async () => void figureCanvas().upperCanvasEl.dispatchEvent(new MouseEvent("dblclick", { clientX: x, clientY: y, detail: 2, bubbles: true, cancelable: true })));

  /** 圖案視窗裡有兩組舊的 3D 軸：甲（軸長 8、a b c）在左上，乙（軸長 3、u v w）在右下 */
  async function editorWithTwoAxes() {
    const onSave = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai: null, subjectHint: "", onSave, onCancel: vi.fn() })));
    await flush();
    for (let i = 0; i < 2; i++) {
      await act(async () => button("⟂ 3D 軸")!.click());
      await act(async () => button("放到畫布")!.click());
      await flush();
    }
    const [a, b] = figureCanvas().getObjects() as Dsl[];
    a.set({ left: 200, top: 200, scaleX: 0.4, scaleY: 0.4 });
    a.wbData = { kind: "dsl", preset: "axes3d", spec: axes3d(8, ["a", "b", "c"]) };
    b.set({ left: 650, top: 380, scaleX: 0.4, scaleY: 0.4 });
    b.wbData = { kind: "dsl", preset: "axes3d", spec: axes3d(3, ["u", "v", "w"]) };
    a.setCoords();
    b.setCoords();
    figureCanvas().discardActiveObject();
    return { a, b, onSave };
  }
  const specs = () => (figureCanvas().getObjects() as Dsl[]).map((o) => o.wbData?.spec.axes3d);

  it("檢查者的例子：雙擊甲、再直接雙擊乙：面板是乙的名稱；第三欄改成 t 存檔，乙是軸長 3、u v t，甲不變", async () => {
    await editorWithTwoAxes();
    await dblclickAt(200, 200);
    expect(panelInputs().map((i) => i.value)).toEqual(["a", "b", "c"]);
    await dblclickAt(650, 380);
    expect(panelInputs().map((i) => i.value)).toEqual(["u", "v", "w"]);
    await act(async () => setValue(panelInputs()[2], "t"));
    await act(async () => button("放到畫布")!.click());
    await flush();
    expect(specs()).toEqual([
      { length: 8, labels: ["a", "b", "c"] },
      { length: 3, labels: ["u", "v", "t"] },
    ]);
  });

  it("編輯甲的時候按工具列的「⟂ 3D 軸」：是新增的面板（預設 x y z），放到畫布是多一組，甲不變", async () => {
    await editorWithTwoAxes();
    await dblclickAt(200, 200);
    expect(panelInputs().map((i) => i.value)).toEqual(["a", "b", "c"]);
    await act(async () => button("⟂ 3D 軸")!.click());
    expect(panelInputs().map((i) => i.value)).toEqual(["x", "y", "z"]);
    await act(async () => button("放到畫布")!.click());
    await flush();
    expect(specs()).toEqual([
      { length: 8, labels: ["a", "b", "c"] },
      { length: 3, labels: ["u", "v", "w"] },
      { length: 4, labels: ["x", "y", "z"] },
    ]);
  });

  it("2D 坐標軸的面板開著，直接按「⟂ 3D 軸」：預覽換成 3D 軸", async () => {
    await editorWithTwoAxes();
    await act(async () => button("⊥ 坐標軸")!.click());
    const texts = () => [...document.querySelectorAll(".fe-panel .fe-preview svg text")].map((t) => t.textContent);
    expect(texts()).toContain("-5");
    await act(async () => button("⟂ 3D 軸")!.click());
    expect(document.querySelector(".fe-panel h4")?.textContent).toBe("3D 坐標軸");
    expect(texts()).toEqual(["x", "y", "z"]);
  });
});

describe("拉三角形、多邊形的時候就看得到形狀（2026-11-29 手動測試 11.7）", () => {
  const figureCanvas = () => (window as unknown as { __aiTutorDev: { figureCanvas: Canvas } }).__aiTutorDev.figureCanvas;
  const pts = (o: FabricObject) => (o as Polyline).points.map((q) => ({ x: Math.round(q.x * 10) / 10, y: Math.round(q.y * 10) / 10 }));

  /** 按下、拖到終點但還沒放開：回傳畫布上的預覽（頂點先記下來），再放開，回傳畫好的形狀 */
  async function dragWithPreview(canvas: () => Canvas, from: { x: number; y: number }, to: { x: number; y: number }) {
    const el = canvas().upperCanvasEl;
    const ev = (type: string, p: { x: number; y: number }) => new MouseEvent(type, { clientX: p.x, clientY: p.y, button: 0, buttons: 1, bubbles: true, cancelable: true });
    await act(async () => void el.dispatchEvent(ev("mousedown", from)));
    await act(async () => void document.dispatchEvent(ev("mousemove", { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 })));
    await act(async () => void document.dispatchEvent(ev("mousemove", to)));
    const preview = canvas().getObjects().at(-1)!;
    const previewPts = preview instanceof Polyline ? pts(preview) : null;
    await act(async () => void document.dispatchEvent(ev("mouseup", to)));
    await flush();
    return { preview, previewPts, done: canvas().getActiveObject()! };
  }

  it("手寫草稿的三角形：拉的時候就是三角形（不是虛線方框），頂點和放開後的一樣", async () => {
    await openPad();
    await act(async () => button("△ 三角形")!.click());
    const { preview, previewPts, done } = await dragWithPreview(sketchCanvas, { x: 100, y: 100 }, { x: 220, y: 190 });
    expect(preview).not.toBeInstanceOf(Rect);
    expect(preview).toBeInstanceOf(Polyline);
    expect(previewPts).toHaveLength(3);
    expect(done).toBeInstanceOf(WbPoly);
    expect(pts(done)).toEqual(previewPts);
  });

  it("手寫草稿的多邊形：拉的時候就是 5 邊形，頂點和放開後的一樣", async () => {
    await openPad();
    await act(async () => button("⬠ 多邊形")!.click());
    const { preview, previewPts, done } = await dragWithPreview(sketchCanvas, { x: 80, y: 60 }, { x: 260, y: 230 });
    expect(preview).not.toBeInstanceOf(Rect);
    expect(previewPts).toHaveLength(5);
    expect(done).toBeInstanceOf(WbPoly);
    expect(pts(done)).toEqual(previewPts);
  });

  it("圖案視窗的多邊形也一樣（三角形本來就有預覽）", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai: null, subjectHint: "", onSave: vi.fn(), onCancel: vi.fn() })));
    await flush();
    await act(async () => button("⬠ 多邊形")!.click());
    const { preview, previewPts, done } = await dragWithPreview(figureCanvas, { x: 80, y: 60 }, { x: 260, y: 230 });
    expect(preview).not.toBeInstanceOf(Rect);
    expect(previewPts).toHaveLength(5);
    expect(done).toBeInstanceOf(WbPoly);
    expect(pts(done)).toEqual(previewPts);
  });
});
