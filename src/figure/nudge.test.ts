// @vitest-environment jsdom
/**
 * 方向鍵微調（SPEC §11.2.5，2026-11-30 定案）：
 * - 方向鍵移 1 個畫布單位、按住 Shift 移 10；Ctrl／⌘／Alt 加方向鍵不處理；和畫面放大幾倍無關
 * - 選到的東西都可以移；打字中、焦點在輸入框或下拉選單時不移
 * - 選了節點時只移那個點
 * - 連續按（按住不放，或 2 秒內連點）的算一個復原步驟（2026-11-30 使用者：2 秒內連點合成一步）
 * - 圖案視窗、手寫草稿實際操作
 */
import { ActiveSelection, Canvas, FabricImage, FabricObject, Group, Point, Rect } from "fabric";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { canvasPointOf, selectNode, WbPoly } from "./shapes";
import { nudgeDelta, nudgeSelection, typingTarget } from "./nudge";
import { WbText } from "./textBox";
import FigureEditor, { type FigureAi } from "./FigureEditor";
import { DecodedImages, sceneLoader } from "./sceneLoad";
import { readFigureMeta } from "./svgFile";
import SketchPad from "../components/SketchPad";

// 貼上、插入圖片：jsdom 不讀檔、不載入圖片，讀檔和壓縮用很快就好的替身
vi.mock("./browser", async (orig) => ({
  ...(await orig<typeof import("./browser")>()),
  readFileAsDataUrl: vi.fn(async () => "data:image/png;base64,PHOTO"),
  compressImage: vi.fn(async () => ({ dataUrl: "data:image/png;base64,PHOTO", width: 120, height: 60 })),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (cb: BlobCallback) {
    cb(new Blob(["png"], { type: "image/png" }));
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLCanvasElement) {
    return { left: 0, top: 0, right: this.width, bottom: this.height, width: this.width, height: this.height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
});

const LT = { originX: "left" as const, originY: "top" as const };
const close = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);
const canvasPts = (o: WbPoly) => o.points.map((_, i) => canvasPointOf(o, i)).map((p) => ({ x: p.x, y: p.y }));
const key = (k: string, init: KeyboardEventInit = {}) => ({ key: k, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...init }) as KeyboardEvent;

describe("方向鍵：移多少", () => {
  it("方向鍵移 1，按住 Shift 移 10（畫面的上是 y 變小）", () => {
    expect(nudgeDelta(key("ArrowLeft"))).toEqual({ dx: -1, dy: 0 });
    expect(nudgeDelta(key("ArrowRight"))).toEqual({ dx: 1, dy: 0 });
    expect(nudgeDelta(key("ArrowUp"))).toEqual({ dx: 0, dy: -1 });
    expect(nudgeDelta(key("ArrowDown"))).toEqual({ dx: 0, dy: 1 });
    expect(nudgeDelta(key("ArrowDown", { shiftKey: true }))).toEqual({ dx: 0, dy: 10 });
    expect(nudgeDelta(key("ArrowLeft", { shiftKey: true }))).toEqual({ dx: -10, dy: 0 });
  });
  it("Ctrl、⌘、Alt 加方向鍵、其他鍵不處理", () => {
    expect(nudgeDelta(key("ArrowLeft", { ctrlKey: true }))).toBeNull();
    expect(nudgeDelta(key("ArrowLeft", { metaKey: true }))).toBeNull();
    expect(nudgeDelta(key("ArrowLeft", { altKey: true }))).toBeNull();
    expect(nudgeDelta(key("a"))).toBeNull();
    expect(nudgeDelta(key("Shift", { shiftKey: true }))).toBeNull();
  });
  it("輸入的地方（輸入框、文字框、下拉選單、公式編輯器、可以編輯的區塊）不處理；按鈕、畫布照常", () => {
    const make = (html: string) => {
      const host = document.createElement("div");
      host.innerHTML = html;
      document.body.appendChild(host);
      return host.firstElementChild!;
    };
    for (const html of ["<input>", "<textarea></textarea>", "<select><option>1</option></select>", "<math-field></math-field>", '<div contenteditable="true"></div>'])
      expect(typingTarget(make(html)), html).toBe(true);
    expect(typingTarget(make("<button>x</button>"))).toBe(false);
    expect(typingTarget(document.createElement("canvas"))).toBe(false);
    expect(typingTarget(null)).toBe(false);
    document.body.innerHTML = "";
  });
});

describe("方向鍵：移選到的東西", () => {
  const canvas = () => new Canvas(document.createElement("canvas"), { width: 860, height: 560 });
  it("照畫布單位移：畫面放大兩倍時也是移 1", () => {
    const c = canvas();
    const r = new Rect({ ...LT, left: 10, top: 20, width: 50, height: 30 });
    c.add(r);
    c.setActiveObject(r);
    expect(nudgeSelection(c, 1, 0)).toBe(true);
    expect([r.left, r.top]).toEqual([11, 20]);
    c.setZoom(2);
    nudgeSelection(c, 0, -10);
    expect([r.left, r.top]).toEqual([11, 10]);
  });
  it("多選：每一個都移", () => {
    const c = canvas();
    const a = new Rect({ ...LT, left: 10, top: 10, width: 50, height: 30 });
    const b = new Rect({ ...LT, left: 200, top: 100, width: 40, height: 40 });
    c.add(a, b);
    const before = [a.getCenterPoint(), b.getCenterPoint()];
    c.setActiveObject(new ActiveSelection([a, b], { canvas: c }));
    nudgeSelection(c, 5, -3);
    c.discardActiveObject();
    [a, b].forEach((o, i) => {
      close(o.getCenterPoint().x, before[i].x + 5);
      close(o.getCenterPoint().y, before[i].y - 3);
    });
  });
  it("選了節點：只移那個點（照畫布上看到的方向，圖形轉過也一樣），其他點不動", () => {
    const c = canvas();
    const o = new WbPoly(
      [
        { x: 100, y: 100 },
        { x: 200, y: 110 },
        { x: 150, y: 30 },
      ],
      { closed: true, shapeKind: "triangle", angle: 30 },
    );
    c.add(o);
    c.setActiveObject(o);
    selectNode(o, 1);
    const before = canvasPts(o);
    expect(nudgeSelection(c, 0, 10)).toBe(true);
    const after = canvasPts(o);
    close(after[1].x, before[1].x);
    close(after[1].y, before[1].y + 10);
    for (const i of [0, 2]) {
      close(after[i].x, before[i].x);
      close(after[i].y, before[i].y);
    }
    expect(o.activeNode).toBe(1);
  });
  it("節點 0 也一樣（圖形不會整個跟著動）", () => {
    const c = canvas();
    const o = new WbPoly([{ x: 0, y: 0 }, { x: 100, y: 0 }], { shapeKind: "line" });
    c.add(o);
    c.setActiveObject(o);
    selectNode(o, 0);
    nudgeSelection(c, -1, 0);
    const p = canvasPts(o);
    close(p[0].x, -1);
    close(p[1].x, 100);
  });
  it("滑鼠拖曳到一半（Fabric 的拖曳還在進行）：不移（放開後 Fabric 照指標的位置重設，這一下會不見；子 agent 複查）", () => {
    const c = canvas();
    const r = new Rect({ ...LT, left: 10, top: 20, width: 50, height: 30 });
    c.add(r);
    c.setActiveObject(r);
    (c as unknown as { _currentTransform: unknown })._currentTransform = { target: r, action: "drag" };
    expect(nudgeSelection(c, 1, 0)).toBe(false);
    expect(r.left).toBe(10);
  });
  it("沒有選到東西、正在打字的文字：不移", () => {
    const c = canvas();
    expect(nudgeSelection(c, 1, 0)).toBe(false);
    const t = new WbText("字", { ...LT, left: 10, top: 10 });
    c.add(t);
    c.setActiveObject(t);
    (t as unknown as { isEditing: boolean }).isEditing = true;
    expect(nudgeSelection(c, 1, 0)).toBe(false);
    expect(t.left).toBe(10);
  });
});

describe("圖案視窗、手寫草稿實際操作", () => {
  let root: Root | null = null;
  /** 假的時鐘（毫秒）：連點合成一步看的是兩次按之間隔多久 */
  let clock = 1_000_000;
  let nowSpy: MockInstance<() => number>;
  const wait = (ms: number) => void (clock += ms);
  beforeEach(() => {
    nowSpy = vi.spyOn(Date, "now").mockImplementation(() => clock);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    nowSpy.mockRestore();
  });
  const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
  const dev = () => (window as unknown as { __aiTutorDev: { figureCanvas: Canvas; sketchCanvas: Canvas } }).__aiTutorDev;
  const ai = { canGenerate: false, expandPrompt: vi.fn(), refinePrompt: vi.fn(), refineFromImage: vi.fn(), generate: vi.fn(), relabel: vi.fn() } as unknown as FigureAi;
  async function mount(which: "figure" | "sketch") {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        which === "figure" ? createElement(FigureEditor, { ai, subjectHint: "數學", onSave: vi.fn(), onCancel: vi.fn() }) : createElement(SketchPad, { onDone: vi.fn(), onCancel: vi.fn() }),
      ),
    );
    await flush();
  }
  async function select(c: Canvas, o: FabricObject) {
    await act(async () => {
      c.add(o);
      c.setActiveObject(o);
      c.fire("selection:created", { selected: [o] } as never);
    });
    await flush();
  }
  /** 按下方向鍵（repeat：按住不放的自動重複）；回傳事件（看有沒有擋掉捲動） */
  async function press(k: string, init: KeyboardEventInit = {}, target: EventTarget = window) {
    const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
    await act(async () => void target.dispatchEvent(e));
    return e;
  }
  const release = (k: string) => act(async () => void window.dispatchEvent(new KeyboardEvent("keyup", { key: k, bubbles: true })));

  it("圖案視窗：→ 按住移 3 次，畫面不捲動；放開後按一次 ↶ 回到原本的位置（按住不放的算一步）", async () => {
    await mount("figure");
    const c = dev().figureCanvas;
    const r = new Rect({ ...LT, left: 50, top: 60, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" });
    await select(c, r);
    const e = await press("ArrowRight");
    await press("ArrowRight", { repeat: true });
    await press("ArrowRight", { repeat: true });
    expect(e.defaultPrevented).toBe(true);
    expect(r.left).toBe(53);
    await release("ArrowRight");
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect((c.getObjects()[0] as Rect).left).toBe(50);
    // 重做：回到按住移完的位置（按住不放的每一下都更新了這一步；子 agent 複查）
    await act(async () => button("↷ 重做")!.click());
    await flush();
    expect((c.getObjects()[0] as Rect).left).toBe(53);
  });
  it("圖案視窗：Shift＋↓ 移 10；還沒放開就按 ↶：照樣回到移動之前", async () => {
    await mount("figure");
    const c = dev().figureCanvas;
    const r = new Rect({ ...LT, left: 50, top: 60, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" });
    await select(c, r);
    await press("ArrowDown", { shiftKey: true });
    expect(r.top).toBe(70);
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect((c.getObjects()[0] as Rect).top).toBe(60);
  });
  it("圖案視窗：移完又改了別的（線型），↶ 先回到改線型之前、再一次回到移動之前（不會多一個一樣的步驟）", async () => {
    await mount("figure");
    const c = dev().figureCanvas;
    const r = new Rect({ ...LT, left: 50, top: 60, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" });
    await select(c, r);
    await press("ArrowLeft");
    await act(async () => button("┄ 短虛線")!.click());
    await release("ArrowLeft");
    await act(async () => button("↶ 復原")!.click());
    await flush();
    const once = c.getObjects()[0] as Rect;
    expect([once.left, once.strokeDashArray ?? null]).toEqual([49, null]);
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect((c.getObjects()[0] as Rect).left).toBe(50);
  });
  /** 放一個選起來的矩形（left 50） */
  async function rectAt50() {
    await mount("figure");
    const c = dev().figureCanvas;
    const r = new Rect({ ...LT, left: 50, top: 60, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" });
    await select(c, r);
    return c;
  }
  const undoOnce = async () => {
    await act(async () => button("↶ 復原")!.click());
    await flush();
  };
  const leftNow = (c: Canvas) => (c.getObjects()[0] as Rect | undefined)?.left;
  it("2 秒內連點（每一下都放開）：合成一步，按一次 ↶ 回到連點之前；隔超過 2 秒再按是新的一步", async () => {
    const c = await rectAt50();
    for (const gap of [0, 500, 1900, 2000]) {
      wait(gap);
      await press("ArrowRight");
      await release("ArrowRight");
    }
    expect(leftNow(c)).toBe(54);
    wait(2001);
    await press("ArrowDown");
    await release("ArrowDown");
    await undoOnce();
    expect([leftNow(c), (c.getObjects()[0] as Rect).top]).toEqual([54, 60]); // 只退回隔了 2 秒以上的那一下
    await undoOnce();
    expect(leftNow(c)).toBe(50); // 2 秒內的四下是一步
  });
  it("連續移動在這些時候結束（之後再按是新的一步）：隔超過 2 秒、視窗失去焦點、點畫布、按別的鍵", async () => {
    for (const end of ["later", "blur", "mousedown", "otherkey"] as const) {
      const c = await rectAt50();
      await press("ArrowRight");
      await release("ArrowRight");
      if (end === "later") wait(2100);
      else if (end === "blur") await act(async () => void window.dispatchEvent(new Event("blur")));
      else if (end === "mousedown") await act(async () => void c.fire("mouse:down", { e: new MouseEvent("mousedown"), scenePoint: c.getActiveObject()!.getCenterPoint() } as never));
      else await press("Shift", { shiftKey: true });
      await press("ArrowRight");
      expect(leftNow(c), end).toBe(52);
      await undoOnce();
      expect(leftNow(c), end).toBe(51); // 只退回第二段
      act(() => root?.unmount());
      root = null;
      document.body.innerHTML = "";
    }
  });
  it("連續移動中記下別的步驟（改線型）之後再按：是新的一步，不會蓋掉改線型那一步", async () => {
    const c = await rectAt50();
    await press("ArrowLeft");
    await act(async () => button("┄ 短虛線")!.click());
    await press("ArrowLeft", { repeat: true });
    await undoOnce();
    const r = c.getObjects()[0] as Rect;
    expect(r.left).toBe(49);
    expect(r.strokeDashArray).toBeTruthy();
  });
  it("按 ↶ 之後再按方向鍵：是新的一步（不會改到更早的步驟）", async () => {
    const c = await rectAt50();
    await press("ArrowRight");
    await undoOnce();
    expect(leftNow(c)).toBe(50);
    // 復原後畫布重新載入、選取清掉：重新選起來再按（按住不放的自動重複也一樣是新的一步）
    const again = c.getObjects()[0];
    await act(async () => {
      c.setActiveObject(again);
      c.fire("selection:created", { selected: [again] } as never);
    });
    await press("ArrowRight", { repeat: true });
    expect(leftNow(c)).toBe(51);
    await undoOnce();
    expect(leftNow(c)).toBe(50);
  });
  it("按 ↶ 之後畫布還在載入（有圖片時要等）時方向鍵自動重複：不移、不改到別的步驟（子 agent 複查：原本 A 那一步被改成 54）", async () => {
    const c = await rectAt50();
    await press("ArrowRight"); // A：51
    await release("ArrowRight");
    wait(2100); // 隔超過 2 秒：B 是另一步
    await press("ArrowRight"); // B：52
    await release("ArrowRight");
    // 載入要一點時間（備用路徑要重新讀圖片時；SPEC §11.2.6）：這段時間舊的東西、選取都還在
    const spy = slowLoads(c, 30);
    const old = c.getActiveObject() as Rect;
    await act(async () => button("↶ 復原")!.click());
    const during = await press("ArrowRight", { repeat: true });
    await press("ArrowRight", { repeat: true });
    expect(old.left).toBe(52); // 載入中不移（畫面也不捲動）
    expect(during.defaultPrevented).toBe(true);
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    spy.mockRestore();
    await flush();
    expect(leftNow(c)).toBe(51);
    await act(async () => button("↷ 重做")!.click());
    await flush();
    expect(leftNow(c)).toBe(52);
    await undoOnce();
    expect(leftNow(c)).toBe(51);
  });
  it("[P2] 連按兩次 ↶、第一次載入比較慢：依序載入，中間按方向鍵不移，最後停在第二次復原的位置（另一個 AI 複查）", async () => {
    const c = await rectAt50();
    await press("ArrowRight"); // A：51
    wait(2100);
    await press("ArrowRight"); // B：52
    const load = sceneLoader.load;
    let calls = 0;
    const spy = vi.spyOn(sceneLoader, "load").mockImplementation(async (...args: Parameters<typeof sceneLoader.load>) => {
      await new Promise((r) => setTimeout(r, calls++ === 0 ? 60 : 10)); // 第一次慢、第二次快（備用路徑要重新讀圖片時）
      return load.apply(sceneLoader, args);
    });
    await act(async () => {
      button("↶ 復原")!.click();
      button("↶ 復原")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 25))));
    // 原本：第二次先載完、放開保護，這一下移到 49，之後第一次載完又蓋成 51
    const sel = c.getActiveObject();
    if (sel) await press("ArrowLeft");
    await act(async () => void (await new Promise((r) => setTimeout(r, 120))));
    spy.mockRestore();
    await flush();
    expect(leftNow(c)).toBe(50);
    await act(async () => button("↷ 重做")!.click());
    await flush();
    expect(leftNow(c)).toBe(51);
  });
  it("[P3] 按住不放時重複事件隔超過 2 秒（程式卡住）：照樣是同一步", async () => {
    const c = await rectAt50();
    await press("ArrowRight");
    wait(2100);
    await press("ArrowRight", { repeat: true });
    await release("ArrowRight");
    expect(leftNow(c)).toBe(52);
    await undoOnce();
    expect(leftNow(c)).toBe(50);
  });
  it("[P3] 在輸入欄按別的鍵（例如 Home）：結束上一段移動，之後再按是新的一步", async () => {
    const c = await rectAt50();
    await press("ArrowRight");
    const caption = document.querySelector<HTMLInputElement>('input[placeholder^="例如：圖 1"]')!;
    await press("Home", {}, caption);
    await press("ArrowRight");
    expect(leftNow(c)).toBe(52);
    await undoOnce();
    expect(leftNow(c)).toBe(51);
    // 在輸入欄裡按方向鍵（移游標）也算做了別的事
    const sel = c.getObjects()[0];
    await act(async () => {
      c.setActiveObject(sel);
      c.fire("selection:created", { selected: [sel] } as never);
    });
    await press("ArrowRight"); // 52（新的一步）
    await press("ArrowLeft", {}, caption);
    await press("ArrowRight"); // 53（又是新的一步）
    expect(leftNow(c)).toBe(53);
    await undoOnce();
    expect(leftNow(c)).toBe(52);
  });
  /**
   * 之後畫布 c 的載入（復原、重做）延遲 ms 毫秒：平常復原不用等（圖片用讀進來過的），
   * 這是備用路徑要重新讀圖片的時候（SPEC §11.2.6）
   */
  function slowLoads(c: Canvas, ms: number) {
    const load = sceneLoader.load;
    return vi.spyOn(sceneLoader, "load").mockImplementation(async (...args: Parameters<typeof sceneLoader.load>) => {
      if (args[0] === c) await new Promise((r) => setTimeout(r, ms));
      return load.apply(sceneLoader, args);
    });
  }
  it("[P2] 復原還在載入時按「完成並存檔」：等載入完才存，存的是復原之後的樣子（另一個 AI 複查，原本存成復原之前的）", async () => {
    const onSave = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai, subjectHint: "數學", onSave, onCancel: vi.fn() })));
    await flush();
    const c = dev().figureCanvas;
    await select(c, new Rect({ ...LT, left: 50, top: 60, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" }));
    await press("ArrowRight"); // 51
    const spy = slowLoads(c, 40);
    await act(async () => {
      button("↶ 復原")!.click();
      button("完成並存檔")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 120))));
    spy.mockRestore();
    expect(onSave).toHaveBeenCalledTimes(1);
    const objects = (readFigureMeta(onSave.mock.calls[0][0] as string)!.fabric as { objects: Array<{ left: number }> }).objects;
    expect(objects.map((o) => o.left)).toEqual([50]);
  });
  it("[P2] 復原還在載入時按 Delete：不刪（原本先消失、載完又出現）", async () => {
    const c = await rectAt50();
    await press("ArrowRight"); // 51
    const spy = slowLoads(c, 40);
    await act(async () => button("↶ 復原")!.click());
    const del = await press("Delete");
    expect(c.getObjects()).toHaveLength(1);
    expect(del.defaultPrevented).toBe(true);
    await act(async () => void (await new Promise((r) => setTimeout(r, 100))));
    spy.mockRestore();
    await flush();
    expect(leftNow(c)).toBe(50);
  });
  it("[P2] 等載入時連按兩次「完成並存檔」：只存一次（另一個 AI 第 3 次複查：原本載完存兩次，新增兩張圖、或用舊的範圍刪掉圖後的文字）", async () => {
    const onSave = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai, subjectHint: "數學", onSave, onCancel: vi.fn() })));
    await flush();
    const c = dev().figureCanvas;
    await select(c, new Rect({ ...LT, left: 50, top: 60, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" }));
    await press("ArrowRight");
    const spy = slowLoads(c, 40);
    await act(async () => {
      button("↶ 復原")!.click();
      button("完成並存檔")!.click();
      button("完成並存檔")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 120))));
    spy.mockRestore();
    expect(onSave).toHaveBeenCalledTimes(1);
  });
  it("[P2] 載入中貼上（Ctrl＋V）、按工具列的 🗑：不處理；改線型這類修改不記步驟；都不會清掉重做紀錄（↷ 照樣有作用）", async () => {
    for (const act2 of ["paste", "pasteButton", "trash", "dash", "draw"] as const) {
      const c = await rectAt50();
      await press("ArrowRight"); // 51
      await act(async () => button("⧉")!.click()); // 複製到 App 的剪貼簿（貼上用）
      await flush();
      const spy = slowLoads(c, 40);
      await act(async () => button("↶ 復原")!.click());
      if (act2 === "paste") await act(async () => void window.dispatchEvent(new Event("paste", { bubbles: true, cancelable: true })));
      else if (act2 === "pasteButton") await act(async () => button("📋 貼上")!.click());
      else if (act2 === "trash") await act(async () => button("🗑")!.click());
      else if (act2 === "dash") await act(async () => button("┄ 短虛線")!.click()); // 會記一步的修改：載入中不記
      else {
        // 畫一條線：拉的時候會放開舊的保護（restoring），做出來的線照樣不記步驟
        await act(async () => button("╱ 線")!.click());
        const e = new MouseEvent("mousemove");
        await act(async () => {
          c.fire("mouse:down", { e, scenePoint: new Point(300, 300) } as never);
          c.fire("mouse:move", { e, scenePoint: new Point(400, 320) } as never);
          c.fire("mouse:up", { e, scenePoint: new Point(400, 320) } as never);
        });
      }
      if (act2 !== "dash" && act2 !== "draw") expect(c.getObjects(), act2).toHaveLength(1); // 當下就不貼、不刪（不會先出現、消失）
      await act(async () => void (await new Promise((r) => setTimeout(r, 100))));
      spy.mockRestore();
      await flush();
      expect(c.getObjects().map((o) => o.left), act2).toEqual([50]);
      await act(async () => button("↷ 重做")!.click());
      await flush();
      expect(c.getObjects().map((o) => o.left), act2).toEqual([51]);
      act(() => root?.unmount());
      root = null;
      document.body.innerHTML = "";
    }
  });
  /** 之後的複製（clone）延遲 ms 毫秒：圖形很大、有圖片時複製要時間 */
  function slowClones(ms: number | ((o: FabricObject) => number), only: (o: FabricObject) => boolean = () => true) {
    const clone = FabricObject.prototype.clone;
    return vi.spyOn(FabricObject.prototype, "clone").mockImplementation(async function (this: FabricObject, ...args: Parameters<FabricObject["clone"]>) {
      if (only(this)) await new Promise((r) => setTimeout(r, typeof ms === "number" ? ms : ms(this)));
      return clone.apply(this, args) as never;
    });
  }
  it("[P2] 再製、貼上還在複製時按 ↶：復原之後不放上副本，也不清掉重做（另一個 AI 第 4 次複查：原本副本出現在 71、↷ 停用）", async () => {
    for (const how of ["duplicate", "paste"] as const) {
      const c = await rectAt50();
      await press("ArrowRight"); // 51
      if (how === "paste") {
        await act(async () => button("⧉")!.click()); // 先複製到 App 的剪貼簿
        await flush();
      }
      const spy = slowClones(30);
      await act(async () => {
        button(how === "duplicate" ? "⿻" : "📋 貼上")!.click();
        button("↶ 復原")!.click();
      });
      await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
      spy.mockRestore();
      await flush();
      expect(c.getObjects().map((o) => o.left), how).toEqual([50]);
      await act(async () => button("↷ 重做")!.click());
      await flush();
      expect(c.getObjects().map((o) => o.left), how).toEqual([51]);
      act(() => root?.unmount());
      root = null;
      document.body.innerHTML = "";
    }
  });
  it("[P2] 剪下 A 還在複製時改選 B：刪掉的是 A，不是 B（另一個 AI 第 4 次複查，原本就有）", async () => {
    const c = await rectAt50(); // A（選起來了）
    const a = c.getObjects()[0];
    const b = new Rect({ ...LT, left: 300, top: 200, width: 60, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" });
    await act(async () => void c.add(b));
    const spy = slowClones(30);
    await act(async () => button("✂")!.click());
    await act(async () => {
      c.setActiveObject(b);
      c.fire("selection:created", { selected: [b] } as never);
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    spy.mockRestore();
    await flush();
    expect(c.getObjects()).toEqual([b]);
    expect(c.getObjects()).not.toContain(a);
  });
  it("[P2] 復原還在載入時按 ⿻：不再製（另一個 AI 第 5 次複查：原本複製晚回來，副本照樣放上去、清掉重做）", async () => {
    const c = await rectAt50();
    await press("ArrowRight"); // 51
    const loads = slowLoads(c, 30);
    const clones = slowClones(60);
    await act(async () => {
      button("↶ 復原")!.click();
      button("⿻")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))));
    loads.mockRestore();
    clones.mockRestore();
    await flush();
    expect(c.getObjects().map((o) => o.left)).toEqual([50]);
    await act(async () => button("↷ 重做")!.click());
    await flush();
    expect(c.getObjects().map((o) => o.left)).toEqual([51]);
  });
  it("[P2] 剪下 A 還在複製時按 ↶ 作廢、接著剪下 B：A 晚回來不會蓋掉剪貼簿，貼上的是 B（另一個 AI 第 5 次複查）", async () => {
    const c = await rectAt50(); // A（選起來了）
    await act(async () => void c.add(new Rect({ ...LT, left: 300, top: 200, width: 60, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" })));
    await press("ArrowRight"); // A：51
    const clones = slowClones(60, (o) => o.left === 51); // 只有 A 複製得慢
    await act(async () => button("✂")!.click());
    await undoOnce(); // A 回到 50，這次剪下作廢
    const b = c.getObjects().find((o) => o.left === 300)!;
    await act(async () => {
      c.setActiveObject(b);
      c.fire("selection:created", { selected: [b] } as never);
    });
    await act(async () => button("✂")!.click()); // 剪下 B（很快）
    await flush();
    await act(async () => void (await new Promise((r) => setTimeout(r, 100)))); // A 的複製晚回來
    clones.mockRestore();
    await act(async () => button("📋 貼上")!.click());
    await flush();
    expect(c.getObjects().map((o) => o.left).sort((x, y) => (x ?? 0) - (y ?? 0))).toEqual([50, 320]); // A 還在，貼上的是 B（300＋20）
  });
  it("[P2] 剪下 A 還在複製時又剪下 B（沒有復原）：A 作廢（不刪、不寫剪貼簿），貼上的是 B", async () => {
    const c = await rectAt50(); // A（選起來了）
    await act(async () => void c.add(new Rect({ ...LT, left: 300, top: 200, width: 60, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" })));
    const clones = slowClones(60, (o) => o.left === 50); // 只有 A 複製得慢
    await act(async () => button("✂")!.click());
    const b = c.getObjects().find((o) => o.left === 300)!;
    await act(async () => {
      c.setActiveObject(b);
      c.fire("selection:created", { selected: [b] } as never);
    });
    await act(async () => button("✂")!.click()); // 剪下 B（很快）
    await act(async () => void (await new Promise((r) => setTimeout(r, 100)))); // A 的複製晚回來
    clones.mockRestore();
    expect(c.getObjects().map((o) => o.left)).toEqual([50]); // A 沒有被刪（作廢了）
    await act(async () => button("📋 貼上")!.click());
    await flush();
    expect(c.getObjects().map((o) => o.left)).toEqual([50, 320]);
  });
  it("再製 A 還在複製時又複製 B：再製出來的是 A 的副本（再製不碰剪貼簿），不會把 B 貼上來", async () => {
    const c = await rectAt50(); // A（選起來了）
    await act(async () => void c.add(new Rect({ ...LT, left: 300, top: 200, width: 60, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" })));
    const clones = slowClones(60, (o) => o.left === 50); // 只有 A 複製得慢
    await act(async () => button("⿻")!.click());
    const b = c.getObjects().find((o) => o.left === 300)!;
    await act(async () => {
      c.setActiveObject(b);
      c.fire("selection:created", { selected: [b] } as never);
    });
    await act(async () => button("⧉")!.click()); // 複製 B（很快）
    await act(async () => void (await new Promise((r) => setTimeout(r, 100))));
    clones.mockRestore();
    await flush();
    expect(c.getObjects().map((o) => o.left)).toEqual([50, 300, 70]); // A 的副本（往右下 20），不是 B
    // 剪貼簿裡是 B（再製不改剪貼簿）
    await act(async () => button("📋 貼上")!.click());
    await flush();
    expect(c.getObjects().map((o) => o.left)).toEqual([50, 300, 70, 320]);
  });
  it("[P2] 再製還沒完成時剪下 B：再製完成後剪貼簿還是 B，貼得回來（另一個 AI 第 6 次複查：原本再製最後把剪貼簿還原成舊的 C）", async () => {
    const c = await rectAt50(); // A（選起來了）
    const add = (left: number) => new Rect({ ...LT, left, top: 200, width: 60, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" });
    await act(async () => void c.add(add(300), add(500))); // B、C
    const pick = async (left: number) => {
      const o = c.getObjects().find((x) => x.left === left)!;
      await act(async () => {
        c.discardActiveObject();
        c.setActiveObject(o);
        c.fire("selection:created", { selected: [o] } as never);
      });
    };
    await pick(500);
    await act(async () => button("⧉")!.click()); // 剪貼簿：C
    await flush();
    await pick(50);
    const clones = slowClones(60, (o) => o.left === 50); // A 的複製都慢
    await act(async () => button("⿻")!.click());
    await act(async () => void (await new Promise((r) => setTimeout(r, 90)))); // 原本這時候在第二次複製
    await pick(300);
    await act(async () => button("✂")!.click()); // 剪下 B（很快）
    await act(async () => void (await new Promise((r) => setTimeout(r, 120))));
    clones.mockRestore();
    await flush();
    expect(c.getObjects().some((o) => o.left === 300)).toBe(false); // B 剪掉了
    await act(async () => button("📋 貼上")!.click());
    await flush();
    expect(c.getObjects().some((o) => o.left === 320)).toBe(true); // 貼回來的是 B
  });
  it("[P2] 第一個圖案視窗的複製還沒完成就關掉；第二個視窗剪下 B 之後，晚回來的 A 不會蓋掉剪貼簿（另一個 AI 第 6 次複查）", async () => {
    const c1 = await rectAt50(); // 第一個視窗：A（選起來了）
    const clones = slowClones(60, (o) => o.left === 50);
    await act(async () => button("⧉")!.click()); // 複製 A（慢）
    act(() => root?.unmount()); // 關掉第一個視窗
    root = null;
    document.body.innerHTML = "";
    void c1;
    await mount("figure"); // 第二個視窗
    const c2 = dev().figureCanvas;
    await select(c2, new Rect({ ...LT, left: 300, top: 200, width: 60, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" }));
    await act(async () => button("✂")!.click()); // 剪下 B（很快）
    await act(async () => void (await new Promise((r) => setTimeout(r, 100)))); // A 晚回來
    clones.mockRestore();
    await act(async () => button("📋 貼上")!.click());
    await flush();
    expect(c2.getObjects().map((o) => o.left)).toEqual([320]); // 貼上的是 B
  });
  it("[P2] 多選貼上後 ↶ 再 ↷：副本回到貼上時的位置（另一個 AI 第 5 次複查，原本就有：記到的是群組裡的座標）", async () => {
    const c = await rectAt50(); // A：50
    const b = new Rect({ ...LT, left: 160, top: 60, width: 60, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" });
    await act(async () => void c.add(b));
    const a = c.getObjects()[0];
    await act(async () => {
      c.discardActiveObject();
      c.setActiveObject(new ActiveSelection([a, b], { canvas: c }));
      c.fire("selection:created", { selected: [a, b] } as never);
    });
    await act(async () => button("⧉")!.click());
    await flush();
    await act(async () => button("📋 貼上")!.click());
    await flush();
    await undoOnce();
    expect(c.getObjects()).toHaveLength(2);
    await act(async () => button("↷ 重做")!.click());
    await flush();
    const lefts = c.getObjects().map((o) => Math.round((o.left ?? 0) * 10) / 10);
    expect(lefts).toEqual([50, 160, 70, 180]);
  });
  it("[P2] 從系統剪貼簿貼圖片、還在讀取時按 ↶：讀完不放上去，也不清掉重做（另一個 AI 第 7 次複查）", async () => {
    const c = await rectAt50();
    await press("ArrowRight"); // 51
    const load = vi.spyOn(FabricImage, "fromURL").mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 40)); // 圖片載入要時間
      return new FabricImage(Object.assign(document.createElement("canvas"), { width: 120, height: 60 }));
    });
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { items: [{ type: "image/png", getAsFile: () => new File(["x"], "a.png", { type: "image/png" }) }] } });
    await act(async () => {
      window.dispatchEvent(paste);
      button("↶ 復原")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 100))));
    load.mockRestore();
    await flush();
    expect(c.getObjects().map((o) => o.left)).toEqual([50]); // 圖片沒有放上去
    await act(async () => button("↷ 重做")!.click());
    await flush();
    expect(c.getObjects().map((o) => o.left)).toEqual([51]); // 重做紀錄還在
  });
  it("[P2] 剪下還在複製時按「完成並存檔」：等剪下完成才存（另一個 AI 第 7 次複查：原本存成剪下之前的圖）", async () => {
    const onSave = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai, subjectHint: "數學", onSave, onCancel: vi.fn() })));
    await flush();
    const c = dev().figureCanvas;
    await act(async () => void c.add(new Rect({ ...LT, left: 300, top: 200, width: 60, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" })));
    await select(c, new Rect({ ...LT, left: 50, top: 60, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" }));
    const clones = slowClones(60);
    await act(async () => {
      button("✂")!.click();
      button("完成並存檔")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))));
    clones.mockRestore();
    expect(onSave).toHaveBeenCalledTimes(1);
    const objects = (readFigureMeta(onSave.mock.calls[0][0] as string)!.fabric as { objects: Array<{ left: number }> }).objects;
    expect(objects.map((o) => o.left)).toEqual([300]); // 剪下的 A 不在存的圖裡
  });
  /** 開一個圖案視窗，回傳存檔的 mock */
  async function openWithSave() {
    const onSave = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai, subjectHint: "數學", onSave, onCancel: vi.fn() })));
    await flush();
    return onSave;
  }
  it("[P2] 按存檔時剛插入的圖片讀不進來：不存檔、留在視窗、說明原因（另一個 AI 第 8 次複查：原本存成少了那張圖、沒有提示）", async () => {
    const onSave = await openWithSave();
    const c = dev().figureCanvas;
    await select(c, new Rect({ ...LT, left: 50, top: 60, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" }));
    const load = vi.spyOn(FabricImage, "fromURL").mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20));
      throw new Error("無法解碼");
    });
    const input = document.querySelector<HTMLInputElement>("label.fe-tool.file input[type=file]")!;
    Object.defineProperty(input, "files", { value: { 0: new File(["x"], "photo.png", { type: "image/png" }), length: 1, item: () => null }, configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      button("完成並存檔")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    load.mockRestore();
    expect(onSave).not.toHaveBeenCalled();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toMatch(/圖片|讀不進來/);
  });
  it("插入圖片讀不進來（沒有按存檔）：也說明原因", async () => {
    await openWithSave();
    const load = vi.spyOn(FabricImage, "fromURL").mockImplementation(async () => {
      throw new Error("無法解碼");
    });
    const input = document.querySelector<HTMLInputElement>("label.fe-tool.file input[type=file]")!;
    Object.defineProperty(input, "files", { value: { 0: new File(["x"], "photo.png", { type: "image/png" }), length: 1, item: () => null }, configurable: true });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
    await flush();
    load.mockRestore();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toMatch(/圖片/);
  });
  it("[P3] 按了存檔、還在等的時候又剪下別的：等這次剪下也完成才存（另一個 AI 第 8 次複查：原本存檔等完再製就關，後來的剪下作廢）", async () => {
    const onSave = await openWithSave();
    const c = dev().figureCanvas;
    await act(async () => void c.add(new Rect({ ...LT, left: 300, top: 200, width: 60, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" })));
    await select(c, new Rect({ ...LT, left: 50, top: 60, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" }));
    const clones = slowClones((o) => (o.left === 300 ? 100 : 40)); // 再製 A 40 毫秒、剪下 B 100 毫秒
    await act(async () => {
      button("⿻")!.click();
      button("完成並存檔")!.click();
    });
    const b = c.getObjects().find((o) => o.left === 300)!;
    await act(async () => {
      c.discardActiveObject();
      c.setActiveObject(b);
      c.fire("selection:created", { selected: [b] } as never);
    });
    await act(async () => button("✂")!.click());
    await act(async () => void (await new Promise((r) => setTimeout(r, 200))));
    clones.mockRestore();
    expect(onSave).toHaveBeenCalledTimes(1);
    const objects = (readFigureMeta(onSave.mock.calls[0][0] as string)!.fabric as { objects: Array<{ left: number }> }).objects;
    expect(objects.map((o) => o.left).sort((x, y) => x - y)).toEqual([50, 70]); // A、A 的副本；B 剪掉了
  });
  it("[P2] 按了存檔、等待中才插入的圖片先失敗：照樣不存（另一個 AI 第 9 次複查：失敗的已經從清單拿掉，原本存檔看不到）", async () => {
    const onSave = await openWithSave();
    const c = dev().figureCanvas;
    await select(c, new Rect({ ...LT, left: 50, top: 60, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" }));
    const clones = slowClones(60);
    const load = vi.spyOn(FabricImage, "fromURL").mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 10));
      throw new Error("無法解碼");
    });
    await act(async () => {
      button("⿻")!.click();
      button("完成並存檔")!.click();
    });
    const input = document.querySelector<HTMLInputElement>("label.fe-tool.file input[type=file]")!;
    Object.defineProperty(input, "files", { value: { 0: new File(["x"], "photo.png", { type: "image/png" }), length: 1, item: () => null }, configurable: true });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))));
    clones.mockRestore();
    load.mockRestore();
    expect(onSave).not.toHaveBeenCalled();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("還沒存檔");
  });
  it("[P2] 復原載入失敗：說明原因、畫面和復原紀錄都還是原本的；按了存檔也不存（另一個 AI 第 9 次複查：原本存成復原之前的圖、沒有提示）", async () => {
    const onSave = await openWithSave();
    const c = dev().figureCanvas;
    await select(c, new Rect({ ...LT, left: 50, top: 60, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" }));
    await press("ArrowRight"); // 51
    // 備用路徑要重新讀圖片、讀不進來（SPEC §11.2.6）
    const spy = vi.spyOn(sceneLoader, "load").mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20));
      throw new Error("圖片讀不進來");
    });
    await act(async () => {
      button("↶ 復原")!.click();
      button("完成並存檔")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    spy.mockRestore();
    await flush();
    expect(onSave).not.toHaveBeenCalled();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toMatch(/復原|還沒存檔/);
    expect(leftNow(c)).toBe(51);
    // 復原紀錄放回原樣：再按一次 ↶ 回到 50
    await undoOnce();
    expect(leftNow(c)).toBe(50);
  });
  it("復原載入失敗（沒有按存檔）：說明復原沒有完成", async () => {
    const c = await rectAt50();
    await press("ArrowRight"); // 51
    const spy = vi.spyOn(sceneLoader, "load").mockRejectedValue(new Error("圖片讀不進來")); // 備用路徑讀不進來
    await undoOnce();
    spy.mockRestore();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("復原（或重做）沒有完成");
    expect(leftNow(c)).toBe(51);
  });
  it("[P3] 存檔等待中改了圖說：存的是改過的圖說（另一個 AI 第 9 次複查）", async () => {
    const onSave = await openWithSave();
    const c = dev().figureCanvas;
    await select(c, new Rect({ ...LT, left: 50, top: 60, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" }));
    const clones = slowClones(60);
    await act(async () => {
      button("⿻")!.click();
      button("完成並存檔")!.click();
    });
    const caption = document.querySelector<HTMLInputElement>('input[placeholder^="例如：圖 1"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(caption, "新的圖說");
      caption.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 120))));
    clones.mockRestore();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][1]).toBe("新的圖說");
    expect(readFigureMeta(onSave.mock.calls[0][0] as string)!.caption).toBe("新的圖說");
  });
  /** 畫布上的一張圖片（jsdom 不載入圖片：用記憶體裡的畫布） */
  const photo = (left: number) => new FabricImage(Object.assign(document.createElement("canvas"), { width: 120, height: 60 }), { ...LT, left, top: 200 });
  const rect50 = () => new Rect({ ...LT, left: 50, top: 60, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" });
  it("[P2] 復原時其中一張圖片讀不進來：不算載入成功，畫面和復原紀錄不變；按了存檔也不存（另一個 AI 第 10 次複查：Fabric 略過那張圖、照樣回報成功，原本存成少了圖片的圖）", async () => {
    const onSave = await openWithSave();
    const c = dev().figureCanvas;
    await act(async () => void c.add(rect50()));
    // 移的是照片：復原要把照片換回原位（沒有變的物件照樣用原本的，不會重新讀；SPEC §11.2.6）
    await select(c, photo(300));
    await press("ArrowRight"); // 301
    // 記憶體裡沒有那張圖、要重新讀（備用路徑；SPEC §11.2.6），又讀不進來
    const miss = vi.spyOn(DecodedImages.prototype, "get").mockReturnValue(undefined);
    const broken = vi.spyOn(FabricImage, "fromObject").mockRejectedValue(new Error("無法解碼"));
    await act(async () => {
      button("↶ 復原")!.click();
      button("完成並存檔")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    broken.mockRestore();
    miss.mockRestore();
    expect(onSave).not.toHaveBeenCalled();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("還沒存檔");
    expect(c.getObjects().map((o) => o.left)).toEqual([50, 301]); // 照片還在、還在復原之前的位置
    expect(c.renderOnAddRemove).toBe(true); // Fabric 載入失敗時沒有放回來
  });
  it("[P2] 多選裡有一張圖片複製不出來：剪下、再製、貼上都不做，說明原因（第 10 次複查同一個原因：Fabric 略過那張圖，原本剪下把原圖刪了、剪貼簿裡卻沒有它）", async () => {
    for (const how of ["cut", "duplicate", "paste"] as const) {
      await openWithSave();
      const c = dev().figureCanvas;
      const r = rect50();
      // 群組裡的圖片：照 Fabric 原本的方式複製（備用路徑；一般的圖片直接用讀進來的那一份，不會讀不進來。SPEC §11.2.6）
      const p = photoGroup();
      await act(async () => {
        c.add(r, p);
        c.setActiveObject(new ActiveSelection([r, p], { canvas: c }));
        c.fire("selection:created", { selected: [r, p] } as never);
      });
      await flush();
      const fromObject = vi.spyOn(FabricImage, "fromObject");
      if (how === "paste") {
        fromObject.mockImplementation((async () => photo(300)) as never);
        await act(async () => button("⧉")!.click());
        await flush();
      }
      fromObject.mockRejectedValue(new Error("無法解碼"));
      await act(async () => button(how === "cut" ? "✂" : how === "duplicate" ? "⿻" : "📋 貼上")!.click());
      await flush();
      fromObject.mockRestore();
      expect(c.getObjects(), how).toHaveLength(2);
      expect(document.querySelector(".fe-error")?.textContent ?? "", how).toContain("讀不進來");
      act(() => root?.unmount());
      root = null;
      document.body.innerHTML = "";
    }
  });
  it("[P2] 打開舊圖時有一張圖片讀不進來：說明少了幾個、存檔會少了它們（第 10 次複查同一個原因：原本什麼都沒說，一存檔圖片就不見了）", async () => {
    const onSave = await openWithSave();
    const c = dev().figureCanvas;
    await act(async () => void c.add(photo(300)));
    await select(c, rect50());
    await act(async () => button("完成並存檔")!.click());
    await flush();
    const svg = onSave.mock.calls[0][0] as string;
    act(() => root!.unmount());
    document.body.innerHTML = "";
    const broken = vi.spyOn(FabricImage, "fromObject").mockRejectedValue(new Error("無法解碼"));
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai, subjectHint: "數學", initialSvg: svg, onSave: vi.fn(), onCancel: vi.fn() })));
    await flush();
    await flush();
    broken.mockRestore();
    expect(dev().figureCanvas.getObjects()).toHaveLength(1);
    expect(document.querySelector(".fe-error")?.textContent ?? "").toMatch(/1 個.*讀不進來/);
  });
  /** 存一張圖案視窗的圖（objs 放上畫布後存檔），回傳圖檔 */
  async function savedFigure(objs: FabricObject[]) {
    const onSave = await openWithSave();
    const c = dev().figureCanvas;
    await act(async () => void c.add(...objs));
    await flush();
    await act(async () => button("完成並存檔")!.click());
    await flush();
    act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
    return onSave.mock.calls[0][0] as string;
  }
  /** 用 initialSvg 打開圖案視窗（不等載入），回傳存檔的 mock */
  function reopen(initialSvg: string) {
    const onSave = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai, subjectHint: "數學", initialSvg, onSave, onCancel: vi.fn() })));
    return onSave;
  }
  /** 之後的畫布載入（打開舊圖；備用路徑的復原）延遲 ms 毫秒 */
  function slowSceneLoads(ms: number) {
    const load = sceneLoader.load;
    return vi.spyOn(sceneLoader, "load").mockImplementation(async (...args: Parameters<typeof sceneLoader.load>) => {
      await new Promise((r) => setTimeout(r, ms));
      return load.apply(sceneLoader, args);
    });
  }
  const savedLefts = (onSave: ReturnType<typeof vi.fn>) => (readFigureMeta(onSave.mock.calls[0][0] as string)!.fabric as { objects: Array<{ left: number }> }).objects.map((o) => o.left);
  it("[P2] 舊圖還在載入時按「完成並存檔」：等載完才存，存的圖裡有原本的東西（另一個 AI 第 18 次複查：原本存成只有新加的東西）", async () => {
    const svg = await savedFigure([rect50()]);
    const slow = slowSceneLoads(60);
    const onSave = reopen(svg);
    await act(async () => button("完成並存檔")!.click());
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))));
    slow.mockRestore();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(savedLefts(onSave)).toEqual([50]);
  });
  it("[P2] agent 畫的圖還在載入時加了東西、按存檔，結果底圖讀不進來：不存，說明讀不進來、還沒存檔（另一個 AI 第 18 次複查）", async () => {
    const load = vi.spyOn(FabricImage, "fromURL").mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 40));
      throw new Error("無法解碼");
    });
    const onSave = reopen('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect width="100" height="50"/></svg>');
    await act(async () => void dev().figureCanvas.add(rect50())); // 載入的時候加的
    await act(async () => button("完成並存檔")!.click());
    await act(async () => void (await new Promise((r) => setTimeout(r, 100))));
    load.mockRestore();
    expect(onSave).not.toHaveBeenCalled();
    const text = document.querySelector(".fe-error")?.textContent ?? "";
    expect(text).toContain("載入圖檔失敗：無法解碼。所以還沒存檔。"); // 自己的說明留著，後面接著說還沒存檔
  });
  it("[P2] 舊圖還在載入時按存檔，載完少了一張圖片：不存，說明少了幾個、還沒存檔；再按一次才存（另一個 AI 第 18 次複查）", async () => {
    const svg = await savedFigure([photo(300), rect50()]);
    const slow = slowSceneLoads(40);
    const broken = vi.spyOn(FabricImage, "fromObject").mockRejectedValue(new Error("無法解碼"));
    const onSave = reopen(svg);
    await act(async () => button("完成並存檔")!.click());
    await act(async () => void (await new Promise((r) => setTimeout(r, 100))));
    slow.mockRestore();
    broken.mockRestore();
    expect(onSave).not.toHaveBeenCalled();
    const text = document.querySelector(".fe-error")?.textContent ?? "";
    expect(text).toMatch(/1 個.*讀不進來/);
    expect(text).toContain("還沒存檔");
    await act(async () => button("完成並存檔")!.click()); // 看過說明、決定照樣存
    await flush();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(savedLefts(onSave)).toEqual([50]);
  });
  it("[P2] 舊圖還在載入時：畫布蓋著「載入中」、畫不出形狀；載完才能畫（另一個 AI 第 19 次複查：原本畫得出來，載完被 Fabric 清掉，存檔也沒有提示）", async () => {
    const svg = await savedFigure([rect50()]);
    const slow = slowSceneLoads(300);
    const onSave = reopen(svg);
    const c = dev().figureCanvas;
    await act(async () => void (await new Promise((r) => setTimeout(r, 150)))); // 載入超過 0.1 秒才蓋「載入中」
    const drag = (x0: number, y0: number, x1: number, y1: number) =>
      act(async () => {
        const e = new MouseEvent("mousemove");
        c.fire("mouse:down", { e, scenePoint: new Point(x0, y0) } as never);
        c.fire("mouse:move", { e, scenePoint: new Point(x1, y1) } as never);
        c.fire("mouse:up", { e, scenePoint: new Point(x1, y1) } as never);
      });
    expect(document.querySelector(".fe-stage .fe-loading")).not.toBeNull();
    await act(async () => button("▭ 矩形")!.click());
    await drag(300, 300, 400, 360);
    expect(c.getObjects()).toHaveLength(0); // 沒有畫出來（不會先出現、載完又不見）
    await act(async () => void (await new Promise((r) => setTimeout(r, 250))));
    slow.mockRestore();
    expect(document.querySelector(".fe-loading")).toBeNull();
    expect(c.getObjects().map((o) => o.left)).toEqual([50]);
    await act(async () => button("▭ 矩形")!.click());
    await drag(300, 300, 400, 360); // 載完：照常畫
    expect(c.getObjects()).toHaveLength(2);
    await act(async () => button("完成並存檔")!.click());
    await flush();
    expect(savedLefts(onSave).sort((a, b) => a - b)).toEqual([50, 300]);
  });
  // ---- SPEC §11.2.6（2026-11-30 重構）：復原、複製不重新解碼圖片；畫布準備好了沒；晚一點才完成的動作 ----
  /** 按鈕（文字開頭是 text）有沒有停用（工具列用 fieldset 一起停用：看 :disabled） */
  const isOff = (el: Element | null | undefined) => !!el?.matches(":disabled");
  const buttonStarting = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text));
  it("復原、重做：圖片不重新解碼，按了就好（SPEC §11.2.6）", async () => {
    await openWithSave();
    const c = dev().figureCanvas;
    await act(async () => void c.add(photo(300)));
    await select(c, rect50());
    await press("ArrowRight"); // 51
    const decode = vi.spyOn(FabricImage, "fromObject").mockRejectedValue(new Error("不應該重新解碼"));
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(c.getObjects().map((o) => o.left)).toEqual([300, 50]);
    await act(async () => button("↷ 重做")!.click());
    await flush();
    expect(c.getObjects().map((o) => o.left)).toEqual([300, 51]);
    const calls = decode.mock.calls.length;
    decode.mockRestore();
    expect(calls).toBe(0);
    expect(document.querySelector(".fe-error")).toBeNull();
  });
  it("再製、複製、貼上圖片：不重新解碼，用的是同一份讀進來的圖片（SPEC §11.2.6）", async () => {
    await openWithSave();
    const c = dev().figureCanvas;
    await select(c, photo(300));
    const decode = vi.spyOn(FabricImage, "fromObject").mockRejectedValue(new Error("不應該重新解碼"));
    await act(async () => button("⿻")!.click());
    await flush();
    await act(async () => button("⧉")!.click()); // 複製再製出來的那一張（選著的）
    await flush();
    await act(async () => button("📋 貼上")!.click());
    await flush();
    const calls = decode.mock.calls.length;
    decode.mockRestore();
    expect(calls).toBe(0);
    const imgs = c.getObjects().filter((o): o is FabricImage => o instanceof FabricImage);
    expect(imgs.map((o) => o.left)).toEqual([300, 320, 340]);
    expect(new Set(imgs.map((o) => o.getElement())).size).toBe(1);
  });
  it("多選（矩形＋圖片）複製、貼上：照畫布上的位置往右下偏移，不重新解碼（SPEC §11.2.6）", async () => {
    await openWithSave();
    const c = dev().figureCanvas;
    const r = rect50();
    const p = photo(300);
    await act(async () => {
      c.add(r, p);
      c.setActiveObject(new ActiveSelection([r, p], { canvas: c }));
      c.fire("selection:created", { selected: [r, p] } as never);
    });
    await flush();
    const decode = vi.spyOn(FabricImage, "fromObject").mockRejectedValue(new Error("不應該重新解碼"));
    await act(async () => button("⧉")!.click());
    await flush();
    await act(async () => button("📋 貼上")!.click());
    await flush();
    const calls = decode.mock.calls.length;
    decode.mockRestore();
    expect(calls).toBe(0);
    c.discardActiveObject();
    expect(c.getObjects().map((o) => [Math.round(o.left), Math.round(o.top)])).toEqual([
      [50, 60],
      [300, 200],
      [70, 80],
      [320, 220],
    ]);
  });
  it("剪貼簿裡的圖片到另一個圖案視窗貼上：不重新解碼（SPEC §11.2.6）", async () => {
    await openWithSave();
    await select(dev().figureCanvas, photo(300));
    await act(async () => button("⧉")!.click());
    await flush();
    act(() => root!.unmount());
    document.body.innerHTML = "";
    await openWithSave();
    const c2 = dev().figureCanvas;
    const decode = vi.spyOn(FabricImage, "fromObject").mockRejectedValue(new Error("不應該重新解碼"));
    await act(async () => button("📋 貼上")!.click());
    await flush();
    const calls = decode.mock.calls.length;
    decode.mockRestore();
    expect(calls).toBe(0);
    expect(c2.getObjects().filter((o) => o instanceof FabricImage)).toHaveLength(1);
  });
  it("打開舊圖要比較久：蓋著「載入中」，改畫布、讀畫布的入口都停用；縮放、方格、圖說、取消、存檔照常（SPEC §11.2.6）", async () => {
    const svg = await savedFigure([rect50()]);
    const load = sceneLoader.load;
    const slow = vi.spyOn(sceneLoader, "load").mockImplementation(async (...args: Parameters<typeof sceneLoader.load>) => {
      await new Promise((r) => setTimeout(r, 300));
      return load.apply(sceneLoader, args);
    });
    const onSave = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const aiOk = { ...ai, canGenerate: true } as FigureAi;
    act(() => root!.render(createElement(FigureEditor, { ai: aiOk, subjectHint: "數學", initialSvg: svg, onSave, onCancel: vi.fn() })));
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    // 一開始就擋住畫布（Fabric 自己的筆、拖曳也擋得住；子 agent 複查），只是還不顯示
    expect(document.querySelector(".fe-stage .fe-loading")).not.toBeNull();
    expect(document.querySelector(".fe-loading.shown")).toBeNull();
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))));
    expect(document.querySelector(".fe-stage .fe-loading.shown")).not.toBeNull();
    for (const t of ["↖ 選取", "▭ 矩形", "✎ 筆", "∑ 公式", "⊥ 坐標軸", "📈 科學繪圖", "✨ AI 產圖", "🪄 AI 美化", "↶ 復原", "↷ 重做", "☐ 全選", "📋 貼上", "📐"]) expect(isOff(buttonStarting(t)), t).toBe(true);
    expect(isOff(document.querySelector("label.fe-tool.file input"))).toBe(true);
    expect(isOff(document.querySelector('select[aria-label="線寬"]'))).toBe(true);
    expect(isOff([...document.querySelectorAll("label")].find((l) => l.textContent?.includes("保留整張畫布"))?.querySelector("input"))).toBe(true);
    for (const t of ["＋", "符合視窗", "▦ 方格", "取消", "完成並存檔"]) expect(isOff(buttonStarting(t)), t).toBe(false);
    expect(isOff(document.querySelector('input[placeholder^="例如：圖 1"]'))).toBe(false);
    await act(async () => void (await new Promise((r) => setTimeout(r, 250))));
    slow.mockRestore();
    expect(document.querySelector(".fe-loading")).toBeNull();
    for (const t of ["▭ 矩形", "∑ 公式", "✨ AI 產圖", "🪄 AI 美化", "📐"]) expect(isOff(buttonStarting(t)), t).toBe(false);
    expect(isOff(document.querySelector("label.fe-tool.file input"))).toBe(false);
  });
  it("復原：沒有變的物件還是同一個（只換有變的；子 agent 第二輪複查）", async () => {
    await openWithSave();
    const c = dev().figureCanvas;
    const p = photo(300);
    await act(async () => void c.add(p));
    await select(c, rect50());
    await press("ArrowRight"); // 矩形 51
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(c.getObjects()[0]).toBe(p);
    expect(c.getObjects()[1].left).toBe(50);
  });
  it("復原：兩個一模一樣的物件各對各的（不會變成同一個放兩次）", async () => {
    await openWithSave();
    const c = dev().figureCanvas;
    const a1 = rect50();
    const a2 = rect50();
    await act(async () => void c.add(a1, a2));
    await select(c, new Rect({ ...LT, left: 300, top: 300, width: 40, height: 40, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" }));
    await press("ArrowRight");
    await act(async () => button("↶ 復原")!.click());
    await flush();
    const objs = c.getObjects();
    expect(objs).toHaveLength(3);
    expect(new Set(objs).size).toBe(3);
    expect(objs.slice(0, 2)).toEqual([a1, a2]);
  });
  it("[P2] 復原：兩張一模一樣的圖片，A 移到和 B 完全重疊再復原：B 還是原本那一個，A 換回原位（另一個 AI 第 21 次複查：原本只比內容，把 A 當成 B）", async () => {
    await openWithSave();
    const c = dev().figureCanvas;
    const a = photo(300);
    const b = photo(400);
    await act(async () => void c.add(a, b));
    await act(async () => {
      a.set({ left: 400 }); // 和 B 完全重疊（內容一模一樣）
      a.setCoords();
      c.fire("object:modified", { target: a } as never);
    });
    await act(async () => button("↶ 復原")!.click());
    await flush();
    const objs = c.getObjects();
    expect(objs.map((o) => o.left)).toEqual([300, 400]);
    expect(objs[1]).toBe(b);
    expect(objs[0]).not.toBe(b);
  });
  it("再製出來的副本有自己的編號：A 移到和副本 C 完全重疊再復原，C 還是原本那一個", async () => {
    await openWithSave();
    const c = dev().figureCanvas;
    const a = photo(300);
    await select(c, a);
    await act(async () => button("⿻")!.click());
    await flush();
    const copy = c.getObjects()[1];
    expect(copy.left).toBe(320);
    await act(async () => {
      a.set({ left: 320, top: copy.top }); // A 和副本完全重疊（內容一模一樣）
      a.setCoords();
      c.fire("object:modified", { target: a } as never);
    });
    await act(async () => button("↶ 復原")!.click());
    await flush();
    const objs = c.getObjects();
    expect(objs.map((o) => o.left)).toEqual([300, 320]);
    expect(objs[1]).toBe(copy);
  });
  it("[P2] 方向鍵連按 70 下（合成一步）：每一步用到哪些圖片的紀錄不會一直變多（另一個 AI 第 22 次複查：原本每一下都留一份完整的快照）", async () => {
    await openWithSave();
    const c = dev().figureCanvas;
    await act(async () => void c.add(photo(300)));
    await select(c, rect50());
    const srcs = (window as unknown as { __aiTutorDev: { figureHistorySrcs: Map<string, string[]> } }).__aiTutorDev.figureHistorySrcs;
    await press("ArrowRight");
    for (let i = 0; i < 69; i++) await press("ArrowRight", { repeat: true });
    expect(leftNow(c)).toBe(300); // 照片不動
    expect(c.getObjects()[1].left).toBe(120);
    expect(srcs.size).toBeLessThanOrEqual(4);
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(c.getObjects()[1].left).toBe(50); // 一次 ↶ 回到原位
    expect(srcs.size).toBeLessThanOrEqual(4);
  });
  it("圖片快取只留畫布上和復原紀錄裡用得到的（另一個 AI 第 21 次複查：原本一直留到關窗）", async () => {
    await openWithSave();
    const c = dev().figureCanvas;
    const images = (window as unknown as { __aiTutorDev: { figureImages: { size: number } } }).__aiTutorDev.figureImages;
    let prev: FabricObject | null = null;
    for (let i = 0; i < 70; i++) {
      const el = document.createElement("img");
      el.src = `data:image/png;base64,P${i}`;
      const img = new FabricImage(el, { ...LT, left: 10, top: 10, width: 40, height: 30 });
      await act(async () => {
        if (prev) c.remove(prev);
        c.add(img);
      });
      prev = img;
    }
    // 復原紀錄最多 60 步：每一張圖片佔兩步（拿掉、放上），用得到的大約 30 張
    expect(images.size).toBeLessThanOrEqual(31);
    // 還在復原紀錄裡的照樣不重新解碼
    const decode = vi.spyOn(FabricImage, "fromObject").mockRejectedValue(new Error("不應該重新解碼"));
    await act(async () => button("↶ 復原")!.click());
    await flush();
    const calls = decode.mock.calls.length;
    decode.mockRestore();
    expect(calls).toBe(0);
  });
  it("再製還在複製（群組裡的圖片要重新讀，比較慢）時按 ↶：不放上去、說明按了復原", async () => {
    const c = await rectAt50();
    await press("ArrowRight"); // 51
    const clones = slowClones(40);
    await act(async () => {
      button("⿻")!.click();
      button("↶ 復原")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    clones.mockRestore();
    expect(c.getObjects()).toHaveLength(1);
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("按了復原");
  });
  it("一瞬間就載完的（復原）：不蓋「載入中」、工具列不停用，不會閃（SPEC §11.2.6）", async () => {
    const c = await rectAt50();
    await press("ArrowRight"); // 51
    let flashes = 0;
    const mo = new MutationObserver((records) => {
      for (const r of records) {
        if (document.querySelector(".fe-loading.shown")) flashes++;
        if (r.type === "attributes" && r.attributeName === "disabled" && (r.target as Element).tagName === "FIELDSET") flashes++;
      }
    });
    mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled", "class"] });
    await act(async () => button("↶ 復原")!.click());
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))));
    mo.disconnect();
    expect(flashes).toBe(0);
    expect(leftNow(c)).toBe(50);
  });
  it("開發模式（StrictMode 會掛兩次）打開要比較久的舊圖：不會跳出假的「載入圖檔失敗」（子 agent 複查）", async () => {
    const svg = await savedFigure([rect50()]);
    const slow = slowSceneLoads(60);
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(StrictMode, null, createElement(FigureEditor, { ai, subjectHint: "數學", initialSvg: svg, onSave: vi.fn(), onCancel: vi.fn() }))));
    await act(async () => void (await new Promise((r) => setTimeout(r, 250))));
    slow.mockRestore();
    expect(document.querySelector(".fe-error")).toBeNull();
    expect(dev().figureCanvas.getObjects().map((o) => o.left)).toEqual([50]);
  });
  it("打開舊圖還在載入時關掉視窗：載完不動已經關掉的畫布（子 agent 複查）", async () => {
    const svg = await savedFigure([rect50()]);
    const slow = slowSceneLoads(60);
    reopen(svg);
    await act(async () => void (await new Promise((r) => setTimeout(r, 0)))); // 開始載入
    const c = dev().figureCanvas;
    const clear = vi.spyOn(c, "clear");
    act(() => root!.unmount());
    root = null;
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))));
    slow.mockRestore();
    expect(clear).not.toHaveBeenCalled();
  });
  it("多選拉寬（還選著）就再製：副本的文字換算回字級，不會被拉長（子 agent 複查）", async () => {
    await openWithSave();
    const c = dev().figureCanvas;
    const t = new WbText("文字", { ...LT, left: 50, top: 60, fontSize: 20 });
    const r = new Rect({ ...LT, left: 200, top: 60, width: 60, height: 40, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" });
    await act(async () => {
      c.add(t, r);
      const sel = new ActiveSelection([t, r], { canvas: c });
      sel.set({ scaleX: 2 });
      sel.setCoords();
      c.setActiveObject(sel);
      c.fire("selection:created", { selected: [t, r] } as never);
    });
    await flush();
    await act(async () => button("⿻")!.click());
    await flush();
    c.discardActiveObject();
    const texts = c.getObjects().filter((o): o is WbText => o instanceof WbText);
    expect(texts).toHaveLength(2);
    for (const x of texts) {
      expect(x.scaleX).toBeCloseTo(1);
      expect(x.scaleY).toBeCloseTo(1);
    }
    expect(texts[1].fontSize).toBe(texts[0].fontSize);
  });
  it("對照組：單獨一段拉扁過的舊文字再製：副本和原本一樣（不換算）", async () => {
    await openWithSave();
    const c = dev().figureCanvas;
    const t = new WbText("文字", { ...LT, left: 50, top: 60, fontSize: 20, scaleX: 2 });
    await select(c, t);
    await act(async () => button("⿻")!.click());
    await flush();
    const texts = c.getObjects().filter((o): o is WbText => o instanceof WbText);
    expect(texts.map((x) => [x.scaleX, x.scaleY, x.fontSize])).toEqual([
      [2, 1, 20],
      [2, 1, 20],
    ]);
  });
  /** 群組：圖片和矩形（Fabric 載入群組時會略過讀不進來的成員，照樣回傳只剩矩形的群組） */
  const photoGroup = () => new Group([photo(300), new Rect({ ...LT, left: 440, top: 200, width: 40, height: 40, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" })]);
  it("[P2] 群組裡的圖片讀不進來：復原照樣算失敗、不存；打開舊圖照樣說明（另一個 AI 第 11 次複查：原本只看最外層，群組少了圖片照樣算成功）", async () => {
    const onSave = await openWithSave();
    const c = dev().figureCanvas;
    await act(async () => void c.add(rect50()));
    // 移的是群組：復原要把群組換回原位、重新讀它（沒有變的照樣用原本的；SPEC §11.2.6）
    const g = photoGroup();
    await select(c, g);
    const gLeft = g.left;
    await press("ArrowRight");
    const broken = vi.spyOn(FabricImage, "fromObject").mockRejectedValue(new Error("無法解碼"));
    await act(async () => {
      button("↶ 復原")!.click();
      button("完成並存檔")!.click();
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    broken.mockRestore();
    expect(onSave).not.toHaveBeenCalled();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("還沒存檔");
    expect((c.getObjects()[1] as Group).getObjects()).toHaveLength(2); // 群組裡的圖片還在
    expect(c.getObjects()[1].left).toBe(gLeft + 1); // 還在復原之前的位置
    // 存下來（圖片讀得進來時），再在圖片讀不進來時打開：說明少了 1 個
    await act(async () => button("完成並存檔")!.click());
    await flush();
    const svg = onSave.mock.calls[0][0] as string;
    act(() => root!.unmount());
    document.body.innerHTML = "";
    const broken2 = vi.spyOn(FabricImage, "fromObject").mockRejectedValue(new Error("無法解碼"));
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai, subjectHint: "數學", initialSvg: svg, onSave: vi.fn(), onCancel: vi.fn() })));
    await flush();
    await flush();
    broken2.mockRestore();
    expect(document.querySelector(".fe-error")?.textContent ?? "").toMatch(/1 個.*讀不進來/);
  });
  it("[P2] 多選剪下、還在複製時把圖片移出選取，圖片又複製不出來：照樣不剪（另一個 AI 第 11 次複查：原本拿複製完的選取比，數量對得上，三個都刪了、剪貼簿只有兩個）", async () => {
    await openWithSave();
    const c = dev().figureCanvas;
    const a = rect50();
    const b = new Rect({ ...LT, left: 200, top: 60, width: 60, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" });
    const p = photoGroup(); // 群組裡的圖片：照 Fabric 原本的方式複製（備用路徑；SPEC §11.2.6）
    const sel = new ActiveSelection([a, b, p], { canvas: c });
    await act(async () => {
      c.add(a, b, p);
      c.setActiveObject(sel);
      c.fire("selection:created", { selected: [a, b, p] } as never);
    });
    await flush();
    const broken = vi.spyOn(FabricImage, "fromObject").mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 30));
      throw new Error("無法解碼");
    });
    await act(async () => button("✂")!.click());
    await act(async () => void sel.remove(p)); // Shift＋點群組：移出選取
    await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
    broken.mockRestore();
    expect(c.getObjects()).toHaveLength(3);
    expect(document.querySelector(".fe-error")?.textContent ?? "").toContain("讀不進來");
  });
  it("圖案視窗：焦點在「線寬」下拉選單時方向鍵不移（是選單自己的）", async () => {
    await mount("figure");
    const c = dev().figureCanvas;
    const r = new Rect({ ...LT, left: 50, top: 60, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" });
    await select(c, r);
    const sel = document.querySelector<HTMLSelectElement>('select[aria-label="線寬"]')!;
    const e = await press("ArrowDown", {}, sel);
    expect(r.top).toBe(60);
    expect(e.defaultPrevented).toBe(false);
  });
  it("圖案視窗：選了節點時只移那個點", async () => {
    await mount("figure");
    const c = dev().figureCanvas;
    const o = new WbPoly(
      [
        { x: 100, y: 100 },
        { x: 200, y: 110 },
        { x: 150, y: 30 },
      ],
      { closed: true, shapeKind: "triangle", stroke: "#1f2937", strokeWidth: 3, fill: "transparent" },
    );
    await select(c, o);
    await act(async () => selectNode(o, 2));
    const before = canvasPts(o);
    await press("ArrowUp", { shiftKey: true });
    const after = canvasPts(o);
    close(after[2].y, before[2].y - 10);
    close(after[0].x, before[0].x);
    close(after[1].y, before[1].y);
  });
  it("手寫草稿：剛畫的矩形按 → 移 1、Shift＋↑ 移 10", async () => {
    await mount("sketch");
    await act(async () => button("▭ 矩形")!.click());
    const el = dev().sketchCanvas.upperCanvasEl;
    const ev = (type: string, x: number, y: number) => new MouseEvent(type, { clientX: x, clientY: y, button: 0, buttons: 1, bubbles: true, cancelable: true });
    await act(async () => void el.dispatchEvent(ev("mousedown", 100, 100)));
    await act(async () => void document.dispatchEvent(ev("mousemove", 200, 160)));
    await act(async () => void document.dispatchEvent(ev("mouseup", 200, 160)));
    await flush();
    const r = dev().sketchCanvas.getActiveObject() as Rect;
    const [x0, y0] = [r.left, r.top];
    const e = await press("ArrowRight");
    await press("ArrowUp", { shiftKey: true });
    expect([r.left, r.top]).toEqual([x0 + 1, y0 - 10]);
    expect(e.defaultPrevented).toBe(true);
  });
});
