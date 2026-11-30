// @vitest-environment jsdom
/**
 * 圖案視窗的 🧽 擦掉、拉形狀：系統取消了這次觸控、筆的動作（pointercancel、touchcancel，例如手掌碰到、系統手勢）。
 * Fabric 不處理取消、收不到放開（2026-11-24 另一個 AI 的複查：擦到 A 時取消，A 不見了卻沒記成復原步驟，
 * 按 ↶ 反而拿掉留下的 B、退到更早的一步）。
 * → 擦到一半被取消：擦掉的放回原本的順序（當成沒擦）；拉到一半的形狀：拿掉預覽
 * 第二輪複查：取消之後替 Fabric 收尾（下一次滑鼠點擊送得到畫布；畫到一半的筆跡丟掉）
 * 第四輪複查：擦到一半變成兩指縮放、縮放時有圖片放上畫布：手指擦掉的也放回去
 * 第五輪複查：照像素找時取樣用的小畫布照容差調整（原本停在 1×1，預設粗細的筆跡擦不掉）
 */
import { config, FabricImage, FabricObject, Rect, type Canvas } from "fabric";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("./browser", async (orig) => ({
  ...(await orig<typeof import("./browser")>()),
  svgToPngDataUrl: async () => "data:image/png;base64,REF",
}));

const { default: FigureEditor } = await import("./FigureEditor");
const { readFigureMeta } = await import("./svgFile");
const { sceneLoader } = await import("./sceneLoad");

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // jsdom 沒有畫布：2D context 用不做事的替身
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
  vi.spyOn(FabricImage, "fromURL").mockImplementation(async () => new FabricImage(Object.assign(document.createElement("canvas"), { width: 120, height: 60 })));
});

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const fabricCanvas = () => (window as unknown as { __aiTutorDev: { figureCanvas: Canvas } }).__aiTutorDev.figureCanvas;

/** 觸控事件（jsdom 沒有 Touch）：touches 是還在畫面上的手指，changedTouches 是這次動的 */
function touch(type: string, touches: Array<[number, number, number]>, changed: Array<[number, number, number]>) {
  const toTouch = ([identifier, clientX, clientY]: [number, number, number]) => ({ identifier, clientX, clientY, pageX: clientX, pageY: clientY });
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, "touches", { value: touches.map(toTouch) });
  Object.defineProperty(e, "changedTouches", { value: changed.map(toTouch) });
  fabricCanvas().upperCanvasEl.dispatchEvent(e);
}
async function stroke(x: number, y: number) {
  touch("touchstart", [[1, x, y]], [[1, x, y]]);
  touch("touchmove", [[1, x + 30, y + 20]], [[1, x + 30, y + 20]]);
  touch("touchend", [], [[1, x + 30, y + 20]]);
  await flush();
}
/** Fabric 收到按下（碰到 target）：擦掉、開始拉形狀走的就是這個事件 */
function fabricDown(target: FabricObject | undefined, x = 50, y = 50) {
  const e = new MouseEvent("mousedown", { clientX: x, clientY: y });
  act(() => void fabricCanvas().fire("mouse:down", { e, target, scenePoint: { x, y } as never, viewportPoint: { x, y } as never } as never));
}
function fabricMove(target: FabricObject | undefined, x: number, y: number) {
  const e = new MouseEvent("mousemove", { clientX: x, clientY: y });
  act(() => void fabricCanvas().fire("mouse:move", { e, target, scenePoint: { x, y } as never, viewportPoint: { x, y } as never } as never));
}
function fabricUp() {
  act(() => void fabricCanvas().fire("mouse:up", { e: new MouseEvent("mouseup"), target: undefined } as never));
}
/** 系統取消：觸控的 touchcancel 帶著手指清單（都離開了） */
const cancel = (type: "pointercancel" | "touchcancel") =>
  act(() => (type === "touchcancel" ? touch("touchcancel", [], [[1, 40, 40]]) : void fabricCanvas().upperCanvasEl.dispatchEvent(new Event(type, { bubbles: true }))));

async function openEditor() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(FigureEditor, { ai: null, subjectHint: "數學", onSave: vi.fn(), onCancel: vi.fn() })));
  await flush();
  await flush();
}

async function editorWithTwoStrokes() {
  await openEditor();
  await stroke(40, 40); // A
  await stroke(200, 120); // B
  const [a, b] = fabricCanvas().getObjects();
  expect(fabricCanvas().getObjects()).toHaveLength(2);
  return { a, b };
}

describe("🧽 擦掉被系統取消", () => {
  for (const type of ["pointercancel", "touchcancel"] as const) {
    it(`擦到 A 時 ${type}：A 放回原本的位置（順序也一樣），沒有多出復原步驟`, async () => {
      const { a, b } = await editorWithTwoStrokes();
      act(() => button("🧽 擦掉")!.click());
      fabricDown(a);
      expect(fabricCanvas().getObjects()).toEqual([b]);
      cancel(type);
      expect(fabricCanvas().getObjects()).toEqual([a, b]);
      // 按 ↶：拿掉最後畫的 B（回到只有 A），不是退到更早
      await act(async () => button("↶ 復原")!.click());
      await flush();
      expect(fabricCanvas().getObjects()).toHaveLength(1);
    });
  }

  it("擦到一半時有圖片放上畫布、再取消：放回去的筆跡在復原、重做之後都還在（第三輪複查）", async () => {
    const { a, b } = await editorWithTwoStrokes();
    act(() => button("🧽 擦掉")!.click());
    fabricDown(a);
    const photo = new Rect({ left: 300, top: 50, width: 40, height: 30 });
    act(() => void fabricCanvas().add(photo)); // 擦的時候圖片載入完
    cancel("pointercancel");
    expect(fabricCanvas().getObjects()).toEqual([a, b, photo]);
    // 復原、重做會從紀錄重建物件（不是同一個物件）：數筆跡（不是 Rect 的）和圖片
    const count = () => {
      const objs = fabricCanvas().getObjects();
      return { strokes: objs.filter((o) => !(o instanceof Rect)).length, photos: objs.filter((o) => o instanceof Rect).length };
    };
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(count()).toEqual({ strokes: 2, photos: 0 }); // 圖片拿掉，A、B 都在
    await act(async () => button("↷ 重做")!.click());
    await flush();
    expect(count()).toEqual({ strokes: 2, photos: 1 }); // A、B、圖片（原本重做之後 A 又不見）
  });

  it("擦到一半時有圖片放上畫布、正常放開：擦掉和圖片算同一個復原步驟", async () => {
    const { a, b } = await editorWithTwoStrokes();
    act(() => button("🧽 擦掉")!.click());
    fabricDown(a);
    act(() => void fabricCanvas().add(new Rect({ left: 300, top: 50, width: 40, height: 30 })));
    fabricUp();
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(2);
    expect(fabricCanvas().getObjects()).toContain(b);
    // 按一次復原：擦掉的 A 回來、圖片也拿掉（同一步）
    await act(async () => button("↶ 復原")!.click());
    await flush();
    const objs = fabricCanvas().getObjects();
    expect(objs).toHaveLength(2);
    expect(objs.some((o) => o instanceof Rect)).toBe(false);
  });

  it("橡皮擦按著、沒擦到東西時圖片放上畫布：放開時照樣記成一個復原步驟", async () => {
    await editorWithTwoStrokes();
    act(() => button("🧽 擦掉")!.click());
    fabricDown(undefined);
    act(() => void fabricCanvas().add(new Rect({ left: 300, top: 50, width: 40, height: 30 })));
    fabricUp();
    await flush();
    await act(async () => button("↶ 復原")!.click());
    await flush();
    const objs = fabricCanvas().getObjects();
    // 退回圖片放上去之前：兩筆筆跡都在（沒記的話會多退一步，只剩一筆）
    expect(objs).toHaveLength(2);
    expect(objs.some((o) => o instanceof Rect)).toBe(false);
  });

  it("一筆擦掉好幾個再取消：全部照原本的順序放回去", async () => {
    const { a, b } = await editorWithTwoStrokes();
    act(() => button("🧽 擦掉")!.click());
    fabricDown(a);
    fabricMove(b, 210, 130);
    expect(fabricCanvas().getObjects()).toHaveLength(0);
    cancel("pointercancel");
    expect(fabricCanvas().getObjects()).toEqual([a, b]);
  });

  it("對照組：沒有取消、正常放開時，擦掉的算一個復原步驟", async () => {
    const { a, b } = await editorWithTwoStrokes();
    act(() => button("🧽 擦掉")!.click());
    fabricDown(a);
    fabricUp();
    await flush();
    expect(fabricCanvas().getObjects()).toEqual([b]);
    // 取消在放開之後才來：不影響已經擦好的
    cancel("pointercancel");
    expect(fabricCanvas().getObjects()).toEqual([b]);
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(2);
  });
});

describe("🧽 擦掉照像素找：取樣用的小畫布（2026-11-24 第五輪複查）", () => {
  /** Fabric 照像素找碰到哪一個時用的小畫布：要能放下點下去的位置前後各 6 像素（乘上高解析度的倍數） */
  const pixelFind = () => {
    const el = (fabricCanvas() as unknown as { pixelFindCanvasEl: HTMLCanvasElement }).pixelFindCanvasEl;
    return [el.width, el.height];
  };
  /** 螢幕的倍數：圖案視窗看 window 的，Fabric 看匯入時記下的 config */
  const setDpr = (value: number) => {
    Object.defineProperty(window, "devicePixelRatio", { value, configurable: true, writable: true });
    config.configure({ devicePixelRatio: value });
  };
  const dpr = window.devicePixelRatio;
  afterEach(() => setDpr(dpr));

  it("切到擦掉：容差 6、小畫布 13×13（原本停在 1×1，預設粗細的筆跡擦不掉）；切回筆時回到 1×1", async () => {
    await editorWithTwoStrokes();
    expect(pixelFind()).toEqual([1, 1]);
    act(() => button("🧽 擦掉")!.click());
    expect(fabricCanvas().perPixelTargetFind).toBe(true);
    expect(fabricCanvas().targetFindTolerance).toBe(6);
    expect(pixelFind()).toEqual([13, 13]);
    act(() => button("✎ 筆")!.click());
    expect(pixelFind()).toEqual([1, 1]);
  });

  it("高解析度螢幕：小畫布乘上倍數；放得很大、不用高解析度時跟著改回來", async () => {
    setDpr(2);
    await editorWithTwoStrokes();
    act(() => button("🧽 擦掉")!.click());
    expect(fabricCanvas().getRetinaScaling()).toBe(2);
    expect(pixelFind()).toEqual([26, 26]);
    for (let i = 0; i < 4; i++) await act(async () => button("＋")!.click()); // 100% → 250%
    expect(fabricCanvas().getRetinaScaling()).toBe(1);
    expect(pixelFind()).toEqual([13, 13]);
  });
});

describe("🧽 拖過、點在細線旁邊（第五輪複查之後實測）", () => {
  /** jsdom 的畫布沒有像素：照像素看改成看物件的外框（細線的外框就是線本身），容差照 Fabric 設的 */
  function pixelsAreBoxes() {
    const c = fabricCanvas();
    vi.spyOn(c, "isTargetTransparent").mockImplementation((o: FabricObject, x: number, y: number) => {
      const t = c.targetFindTolerance;
      const b = o.getBoundingRect();
      const [a, , , d, e, f] = c.viewportTransform;
      return !(x >= b.left * a + e - t && x <= (b.left + b.width) * a + e + t && y >= b.top * d + f - t && y <= (b.top + b.height) * d + f + t);
    });
  }
  /** 2 像素粗的水平線（外框也只有 2 像素高） */
  const thinLine = (y: number) => new Rect({ left: 50, top: y - 1, width: 200, height: 2, strokeWidth: 0, originX: "left", originY: "top", fill: "#000" });
  async function eraserOn(objs: FabricObject[]) {
    await openEditor();
    act(() => objs.forEach((o) => void fabricCanvas().add(o)));
    act(() => button("🧽 擦掉")!.click());
    pixelsAreBoxes();
  }

  it("一次移動跨過兩條細橫線（Fabric 在落下的兩點都找不到）：沿路看，兩條都擦掉，放開時算一個復原步驟", async () => {
    await eraserOn([thinLine(150), thinLine(250)]);
    fabricDown(undefined, 140, 100);
    fabricMove(undefined, 140, 300);
    fabricUp();
    await flush();
    expect(fabricCanvas().getObjects()).toEqual([]);
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(2);
  });

  it("點在線旁邊：容差 6 像素內擦掉，再遠就不擦", async () => {
    const near = thinLine(150);
    const far = thinLine(250);
    await eraserOn([near, far]);
    fabricDown(undefined, 140, 155); // 線的下緣 151，差 4
    fabricUp();
    fabricDown(undefined, 140, 260); // 線的下緣 251，差 9
    fabricUp();
    await flush();
    expect(fabricCanvas().getObjects()).toEqual([far]);
  });

  const rectAt = (left: number, top: number, width: number, height: number) => new Rect({ left, top, width, height, strokeWidth: 0, originX: "left", originY: "top" });

  it("按著的時候放大（100% → 200%）再移動一個像素：不把放大前、後的位置接成一段，遠處的方塊留著；之後照樣沿路擦，整筆算一個復原步驟（第六輪複查）", async () => {
    const under = rectAt(295, 195, 10, 10); // 按下的地方
    const far = rectAt(200, 130, 30, 40); // 放大前、後的畫布座標接成一段時會經過這裡
    const later = rectAt(250, 224, 100, 2); // 放大之後往下拖會經過
    await eraserOn([under, far, later]);
    fabricDown(undefined, 300, 200); // 100%：畫布座標就是圖上的座標
    expect(fabricCanvas().getObjects()).not.toContain(under);
    for (let i = 0; i < 3; i++) await act(async () => button("＋")!.click()); // 125%、150%、200%
    expect(fabricCanvas().getZoom()).toBe(2);
    fabricMove(undefined, 601, 400); // 圖上的 (300.5, 200)：游標只動了一點
    expect(fabricCanvas().getObjects()).toContain(far);
    fabricMove(undefined, 601, 500); // 往下拖過圖上 y = 225 的細線
    fabricUp();
    await flush();
    expect(fabricCanvas().getObjects()).toEqual([far]);
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(3);
  });

  /** 畫布在螢幕上的位置（jsdom 沒有版面：直接指定） */
  const canvasAt = (left: number, top: number) =>
    vi.spyOn(fabricCanvas().upperCanvasEl, "getBoundingClientRect").mockReturnValue({ left, top, width: 860, height: 560, right: left + 860, bottom: top + 560, x: left, y: top, toJSON: () => ({}) } as DOMRect);

  for (const [what, dx, dy] of [
    ["捲動（畫布裡面或外層）：畫布往上移 100", 0, -100],
    ["視窗重新排版：畫布往左移 100", -100, 0],
  ] as const) {
    it(`按著的時候${what}，縮放不變：從新的位置重新看（第六、七輪複查）`, async () => {
      const far = dy ? rectAt(290, 230, 20, 40) : rectAt(330, 190, 40, 20); // 舊、新的畫布座標接成一段時會經過這裡
      await eraserOn([far]);
      canvasAt(0, 0);
      fabricDown(undefined, 300, 200);
      canvasAt(dx, dy);
      fabricMove(undefined, 300 - dx + (dy ? 0 : 1), 200 - dy + (dy ? 1 : 0)); // 同一個螢幕位置，再動一個像素
      fabricUp();
      await flush();
      expect(fabricCanvas().getObjects()).toEqual([far]);
    });
  }

  it("每一點只擦最上面碰到的：細線疊在方塊上，點在線上只擦掉線", async () => {
    const box = new Rect({ left: 100, top: 100, width: 100, height: 100, strokeWidth: 0, originX: "left", originY: "top" });
    const line = thinLine(150);
    await eraserOn([box, line]);
    fabricDown(undefined, 140, 150);
    fabricUp();
    await flush();
    expect(fabricCanvas().getObjects()).toEqual([box]);
  });
});

describe("擦到一半變成兩指縮放（2026-11-24 第四輪複查）", () => {
  /** 第一根手指在 A 上按下（擦掉 A；also：再移到這些物件上擦掉），第二根手指放上去縮放；縮放時 duringPinch()，再結束 */
  async function eraseThenPinch(a: FabricObject, duringPinch: () => void, end: "touchend" | "touchcancel" = "touchend", also: FabricObject[] = []) {
    act(() => button("🧽 擦掉")!.click());
    fabricCanvas().perPixelTargetFind = false; // jsdom 的畫布沒有像素：照外框找碰到的物件
    let c = a.getCenterPoint();
    touch("touchstart", [[1, c.x, c.y]], [[1, c.x, c.y]]);
    for (const o of also) {
      c = o.getCenterPoint();
      touch("touchmove", [[1, c.x, c.y]], [[1, c.x, c.y]]);
    }
    for (const o of [a, ...also]) expect(fabricCanvas().getObjects()).not.toContain(o);
    touch("touchstart", [[1, c.x, c.y], [2, c.x + 100, c.y]], [[2, c.x + 100, c.y]]);
    touch("touchmove", [[1, c.x - 20, c.y], [2, c.x + 120, c.y]], [[1, c.x - 20, c.y], [2, c.x + 120, c.y]]);
    act(duringPinch);
    if (end === "touchend") {
      touch("touchend", [[1, c.x - 20, c.y]], [[2, c.x + 120, c.y]]);
      touch("touchend", [], [[1, c.x - 20, c.y]]);
    } else touch("touchcancel", [], [[1, c.x - 20, c.y], [2, c.x + 120, c.y]]);
    await flush();
    await flush();
  }
  const count = () => {
    const objs = fabricCanvas().getObjects();
    return { strokes: objs.filter((o) => !(o instanceof Rect)).length, photos: objs.filter((o) => o instanceof Rect).length };
  };

  it("縮放時圖片放上畫布：擦掉的 A 放回原本的順序、圖片留著；復原、重做之後 A 都在", async () => {
    const { a, b } = await editorWithTwoStrokes();
    const photo = new Rect({ left: 300, top: 50, width: 40, height: 30 });
    await eraseThenPinch(a, () => void fabricCanvas().add(photo));
    expect(fabricCanvas().getObjects()).toEqual([a, b, photo]);
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(count()).toEqual({ strokes: 2, photos: 0 }); // 回到縮放之前（原本 A 回來、圖片拿掉）
    await act(async () => button("↷ 重做")!.click());
    await flush();
    expect(count()).toEqual({ strokes: 2, photos: 1 }); // 原本重做之後 A 又被擦掉
  });

  it("一筆擦掉 A、B 之後縮放，縮放時圖片放上畫布：A、B 照原本的順序放回去", async () => {
    const { a, b } = await editorWithTwoStrokes();
    const photo = new Rect({ left: 300, top: 50, width: 40, height: 30 });
    await eraseThenPinch(a, () => void fabricCanvas().add(photo), "touchend", [b]);
    expect(fabricCanvas().getObjects()).toEqual([a, b, photo]);
  });

  it("縮放時圖片放上畫布、最後被系統取消：A 只放回一次", async () => {
    const { a, b } = await editorWithTwoStrokes();
    const photo = new Rect({ left: 300, top: 50, width: 40, height: 30 });
    await eraseThenPinch(a, () => void fabricCanvas().add(photo), "touchcancel");
    expect(fabricCanvas().getObjects()).toEqual([a, b, photo]);
  });

  /** 第一根手指擦掉 A、第二根手指縮放，再都放開；放開的同時 then()（撤回還沒做完） */
  async function eraseAThenPinchAnd(a: FabricObject, then: () => void) {
    act(() => button("🧽 擦掉")!.click());
    fabricCanvas().perPixelTargetFind = false; // jsdom 的畫布沒有像素：照外框找碰到的物件
    const c = a.getCenterPoint();
    touch("touchstart", [[1, c.x, c.y]], [[1, c.x, c.y]]);
    expect(fabricCanvas().getObjects()).not.toContain(a);
    touch("touchstart", [[1, c.x, c.y], [2, c.x + 100, c.y]], [[2, c.x + 100, c.y]]);
    touch("touchmove", [[1, c.x - 20, c.y], [2, c.x + 120, c.y]], [[1, c.x - 20, c.y], [2, c.x + 120, c.y]]);
    await act(async () => {
      touch("touchend", [[1, c.x - 20, c.y]], [[2, c.x + 120, c.y]]);
      touch("touchend", [], [[1, c.x - 20, c.y]]);
      then();
    });
    await flush();
    await flush();
  }
  it("[P2] 兩指放開、撤回還沒做完時按 ↶：撤回做完才復原，拿掉的是最後畫的 B（另一個 AI 第 13 次複查：原本兩個同時載入，晚完成的撤回蓋掉復原）", async () => {
    const { a } = await editorWithTwoStrokes();
    await eraseAThenPinchAnd(a, () => button("↶ 復原")!.click());
    expect(fabricCanvas().getObjects()).toHaveLength(1); // A 放回去之後，復原拿掉 B
    await act(async () => button("↷ 重做")!.click());
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(2);
  });
  it("[P2] 兩指放開、撤回還沒做完時貼上：不貼（和復原、重做載入中一樣；另一個 AI 第 13 次複查：原本先出現、撤回做完又被蓋掉）", async () => {
    const { a, b } = await editorWithTwoStrokes();
    await act(async () => {
      fabricCanvas().setActiveObject(b);
      fabricCanvas().fire("selection:created", { selected: [b] } as never);
    });
    await act(async () => button("⧉")!.click()); // B 複製到剪貼簿
    await flush();
    const clone = vi.spyOn(FabricObject.prototype, "clone");
    await eraseAThenPinchAnd(a, () => button("📋 貼上")!.click());
    const pasted = clone.mock.calls.length;
    clone.mockRestore();
    expect(pasted).toBe(0);
    expect(fabricCanvas().getObjects()).toHaveLength(2); // A 放回去、沒有多出副本
  });
  it("縮放之前開始的貼上，在撤回還在載入時複製好：等撤回做完再貼上（SPEC §11.2.6：原本不貼、也沒有說明）", async () => {
    const { a, b } = await editorWithTwoStrokes();
    await act(async () => {
      fabricCanvas().setActiveObject(b);
      fabricCanvas().fire("selection:created", { selected: [b] } as never);
    });
    await act(async () => button("⧉")!.click());
    await flush();
    const original = FabricObject.prototype.clone;
    const slowClone = vi.spyOn(FabricObject.prototype, "clone").mockImplementation(async function (this: FabricObject, ...args: Parameters<FabricObject["clone"]>) {
      await new Promise((r) => setTimeout(r, 40));
      return original.apply(this, args) as never;
    });
    const load = sceneLoader.load;
    const slowLoad = vi.spyOn(sceneLoader, "load").mockImplementation(async (...args: Parameters<typeof sceneLoader.load>) => {
      await new Promise((r) => setTimeout(r, 100)); // 撤回要重新讀（備用路徑）：複製在這段時間做完
      return load.apply(sceneLoader, args);
    });
    await act(async () => button("📋 貼上")!.click());
    await eraseAThenPinchAnd(a, () => undefined);
    await act(async () => void (await new Promise((r) => setTimeout(r, 200))));
    slowClone.mockRestore();
    slowLoad.mockRestore();
    expect(fabricCanvas().getObjects()).toHaveLength(3); // A 放回去、B、貼上的 B
  });
  it("對照組：縮放之前開始的貼上，撤回做完之後才複製好：照樣貼上（撤回不作廢它）", async () => {
    const { a, b } = await editorWithTwoStrokes();
    await act(async () => {
      fabricCanvas().setActiveObject(b);
      fabricCanvas().fire("selection:created", { selected: [b] } as never);
    });
    await act(async () => button("⧉")!.click());
    await flush();
    const original = FabricObject.prototype.clone;
    const slow = vi.spyOn(FabricObject.prototype, "clone").mockImplementation(async function (this: FabricObject, ...args: Parameters<FabricObject["clone"]>) {
      await new Promise((r) => setTimeout(r, 60));
      return original.apply(this, args) as never;
    });
    await act(async () => button("📋 貼上")!.click());
    await eraseAThenPinchAnd(a, () => undefined);
    await act(async () => void (await new Promise((r) => setTimeout(r, 120))));
    slow.mockRestore();
    expect(fabricCanvas().getObjects()).toHaveLength(3); // A 放回去、B、貼上的 B
  });
  it("[P2] 兩指放開後、撤回還沒完成就按「完成並存檔」：等撤回完才存，擦掉的 A 照樣在（另一個 AI 第 12 次複查：原本存成 A 被擦掉的樣子）", async () => {
    const onSave = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai: null, subjectHint: "數學", onSave, onCancel: vi.fn() })));
    await flush();
    await flush();
    await stroke(40, 40); // A
    await stroke(200, 120); // B
    const [a] = fabricCanvas().getObjects();
    act(() => button("🧽 擦掉")!.click());
    fabricCanvas().perPixelTargetFind = false; // jsdom 的畫布沒有像素：照外框找碰到的物件
    const c = a.getCenterPoint();
    touch("touchstart", [[1, c.x, c.y]], [[1, c.x, c.y]]);
    expect(fabricCanvas().getObjects()).not.toContain(a);
    touch("touchstart", [[1, c.x, c.y], [2, c.x + 100, c.y]], [[2, c.x + 100, c.y]]);
    touch("touchmove", [[1, c.x - 20, c.y], [2, c.x + 120, c.y]], [[1, c.x - 20, c.y], [2, c.x + 120, c.y]]);
    await act(async () => {
      touch("touchend", [[1, c.x - 20, c.y]], [[2, c.x + 120, c.y]]);
      touch("touchend", [], [[1, c.x - 20, c.y]]);
      button("完成並存檔")!.click(); // 撤回還沒做（要等 Fabric 收尾、載入）
    });
    await flush();
    await flush();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect((readFigureMeta(onSave.mock.calls[0][0] as string)!.fabric as { objects: unknown[] }).objects).toHaveLength(2);
  });
  it("對照組：縮放時沒有別的變更，A 放回去、沒有多出復原步驟", async () => {
    const { a } = await editorWithTwoStrokes();
    await eraseThenPinch(a, () => undefined);
    expect(count()).toEqual({ strokes: 2, photos: 0 }); // 整個畫布換回縮放之前（從紀錄重建，不是同一個物件）
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(count()).toEqual({ strokes: 1, photos: 0 }); // 拿掉最後畫的 B
  });
});

describe("取消之後替 Fabric 收尾（2026-11-24 第二輪複查）", () => {
  /** 滑鼠拖一個矩形：按下送到畫布，移動、放開送到 document（Fabric 按下之後聽 document） */
  function mouseRect(x0: number, y0: number, x1: number, y1: number) {
    const el = fabricCanvas().upperCanvasEl;
    act(() => {
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: x0, clientY: y0, button: 0 }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: x1, clientY: y1 }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: x1, clientY: y1, button: 0 }));
    });
  }

  it("觸控被取消之後，下一次滑鼠點擊照樣送到畫布（原本 Fabric 一直沒把滑鼠的監聽加回來）", async () => {
    await editorWithTwoStrokes();
    act(() => button("▭ 矩形")!.click());
    // 先等前一筆放開排下的「加回滑鼠監聽」做完（不然它會剛好蓋掉這次取消的問題）
    await act(async () => void (await new Promise((r) => setTimeout(r, 450))));
    touch("touchstart", [[1, 300, 200]], [[1, 300, 200]]);
    cancel("touchcancel");
    expect(fabricCanvas().getObjects()).toHaveLength(2);
    // Fabric 在手指放開後等 400 毫秒才加回滑鼠的監聽（不理觸控模擬出來的滑鼠事件），平常放開也一樣
    await act(async () => void (await new Promise((r) => setTimeout(r, 450))));
    mouseRect(300, 200, 380, 270);
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(3);
  });

  it("✎ 筆畫到一半被取消：筆跡丟掉、不算還在畫（觸控筆懸空移動不會接著畫），之後照常畫得出來", async () => {
    await editorWithTwoStrokes();
    touch("touchstart", [[1, 300, 200]], [[1, 300, 200]]);
    touch("touchmove", [[1, 340, 230]], [[1, 340, 230]]);
    const fabric = fabricCanvas() as unknown as { _isCurrentlyDrawing: boolean };
    expect(fabric._isCurrentlyDrawing).toBe(true);
    cancel("touchcancel");
    await flush();
    expect(fabric._isCurrentlyDrawing).toBe(false);
    expect(fabricCanvas().getObjects()).toHaveLength(2);
    await stroke(100, 300);
    expect(fabricCanvas().getObjects()).toHaveLength(3);
  });
});

describe("拉形狀被系統取消", () => {
  it("拉到一半取消：預覽拿掉，畫布照舊", async () => {
    await editorWithTwoStrokes();
    act(() => button("▭ 矩形")!.click());
    fabricDown(undefined, 300, 200);
    fabricMove(undefined, 360, 260);
    expect(fabricCanvas().getObjects()).toHaveLength(3); // 預覽
    cancel("pointercancel");
    expect(fabricCanvas().getObjects()).toHaveLength(2);
    // 之後的放開不會再把預覽變成形狀
    fabricUp();
    await flush();
    expect(fabricCanvas().getObjects()).toHaveLength(2);
  });
});
