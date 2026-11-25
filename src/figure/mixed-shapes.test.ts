// @vitest-environment jsdom
/**
 * 混合環、混合線、填色（mixed-shapes.md）：
 * - 圖案視窗、手寫草稿：每一段直線／曲線、每個點尖角／圓順、選取節點、填色（濃淡）、無框線
 * - AI 的繪圖 spec：polygon／polyline 的 curve、corners、smooth，ellipse，色票，漸層，fillOpacity，color:"none"
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Ellipse, Rect } from "fabric";
import { POINT_LIMITS, segHandleAt, segHandleVisible, setPath, toggleSegment, WbPoly } from "./shapes";
import { clearActiveNode, deleteActiveNode, editPointAt, makePolyActions, polyInfo } from "./polyEdit";
import { applyFill, applyFillAlpha, applyOutline, fillState, fillString, isFillable, nearestLevel, parseFill, shapeStyle } from "./fill";
import SelectionBar, { type SelectionInfo } from "./SelectionBar";
import FillControls from "./FillControls";
import { ellipsePoints, pieceAt, pieces } from "./curves";
import { paletteColor, PALETTE, resolveColor } from "./palette";
import { FIGURE_DSL_GUIDE, renderFigure, type FigureSpec } from "./dsl";
import { GUIDES } from "../agent/guides";
import { specAt } from "./animate";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const src = (p: string) => readFileSync(p, "utf8");
const SQ = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 100 },
  { x: 0, y: 100 },
];

describe("WbPoly：混合線、混合環", () => {
  it("段、節點陣列跟著點數補齊；預設：開放的是混合線、封閉的是混合環", () => {
    const loop = new WbPoly(SQ, { closed: true, segs: ["curve"] });
    expect(loop.shapeKind).toBe("loop");
    expect(loop.segs).toEqual(["curve", "line", "line", "line"]);
    expect(loop.joins).toEqual(["auto", "auto", "auto", "auto"]);
    expect(loop.activeNode).toBe(-1);
    const line = new WbPoly([SQ[0], SQ[1]]);
    expect(line.shapeKind).toBe("line");
    expect(line.segs).toEqual(["line"]);
    expect(POINT_LIMITS).toEqual({ line: [2, 50], loop: [3, 50], triangle: [3, 3] });
  });

  it("存檔（toObject）有段、節點、圓弧；複製出來的圖形不共用陣列（改一個不會改到另一個）", async () => {
    const o = new WbPoly(SQ, { closed: true, segs: ["curve", "line", "curve", "line"], joins: ["corner"] });
    const obj = o.toObject() as unknown as Record<string, unknown>;
    expect(obj.segs).toEqual(["curve", "line", "curve", "line"]);
    expect(obj.joins).toEqual(["corner", "auto", "auto", "auto"]);
    expect(obj).toHaveProperty("arc", false);
    expect(obj).not.toHaveProperty("activeNode");
    const copy = (await o.clone()) as WbPoly;
    expect(copy.segs).toEqual(o.segs);
    expect(copy.segs).not.toBe(o.segs);
    toggleSegment(copy, 1);
    expect(copy.segs[1]).toBe("curve");
    expect(o.segs[1]).toBe("line");
  });

  it("小方塊切換一段；換路徑時第一個點留在原位（圖形不會跳）", () => {
    const o = new WbPoly(SQ, { closed: true });
    const before = o.getCenterPoint();
    const firstBefore = { ...o.points[0] };
    toggleSegment(o, 0);
    expect(o.segs).toEqual(["curve", "line", "line", "line"]);
    toggleSegment(o, 0);
    expect(o.segs[0]).toBe("line");
    // 只有兩點的線改成曲線：中間自動加一個彎的點
    const two = new WbPoly([SQ[0], SQ[1]]);
    toggleSegment(two, 0);
    expect(two.points).toHaveLength(3);
    expect(two.segs).toEqual(["curve", "curve"]);
    expect(o.points[0]).toEqual(firstBefore);
    expect(o.getCenterPoint().x).toBeCloseTo(before.x);
  });

  it("小方塊：圓弧模式、那一段太短時不顯示", () => {
    const o = new WbPoly(SQ, { closed: true });
    expect(segHandleVisible(o, 0)).toBe(true);
    const short = new WbPoly([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 200, y: 0 }]);
    expect(segHandleVisible(short, 0)).toBe(false);
    expect(segHandleVisible(short, 1)).toBe(true);
    const arc = new WbPoly([{ x: 0, y: 0 }, { x: 100, y: -100 }, { x: 200, y: 0 }], { arc: true });
    expect(segHandleVisible(arc, 0)).toBe(false);
    // 把手：段的小方塊在前、節點在後（重疊時點到的是節點）
    expect(Object.keys(o.controls)).toEqual(["s0", "s1", "s2", "s3", "p0", "p1", "p2", "p3"]);
  });

  it("把手：節點點一下（沒有拖動）是選取、拖動過的不算；段的小方塊點一下切換", () => {
    const o = new WbPoly(SQ, { closed: true });
    const up = (key: string, from: [number, number], to: [number, number]) =>
      o.controls[key].mouseUpHandler!({} as never, { target: o, ex: from[0], ey: from[1] } as never, to[0], to[1]);
    up("p2", [50, 50], [51, 51]);
    expect(o.activeNode).toBe(2);
    up("p1", [50, 50], [90, 50]); // 拖動過：只是改形狀
    expect(o.activeNode).toBe(2);
    up("s1", [10, 10], [10, 10]);
    expect(o.segs[1]).toBe("curve");
    up("s1", [10, 10], [40, 10]);
    expect(o.segs[1]).toBe("curve");
    // 選取中的節點畫成橘色
    const noopFn = () => {};
    const ctx = new Proxy(
      { set fillStyle(v: string) { colors.push(v); } },
      { get: (t, k) => (k in t ? Reflect.get(t, k) : noopFn), set: (t, k, v) => (k === "fillStyle" ? Reflect.set(t, k, v) : true) },
    ) as unknown as CanvasRenderingContext2D;
    const colors: string[] = [];
    o.controls.p2.render(ctx, 0, 0, {}, o);
    o.controls.p1.render(ctx, 0, 0, {}, o);
    expect(colors[0]).toBe("#f97316");
    expect(colors[1]).not.toBe("#f97316");
  });

  it("選取工具列的資訊：段的畫法（直、曲、混合）、圓弧、選取的節點能不能設、能不能刪", () => {
    const o = new WbPoly(SQ, { closed: true, segs: ["curve", "curve", "line", "line"] });
    expect(polyInfo(o)).toMatchObject({ kind: "loop", segs: "mixed", arc: false, arcAvailable: false, points: 4 });
    expect(polyInfo(o).node).toBeUndefined();
    o.activeNode = 1;
    expect(polyInfo(o).node).toEqual({ index: 1, settable: true, join: "smooth", removable: true });
    o.activeNode = 3; // 直接直
    expect(polyInfo(o).node).toMatchObject({ settable: false, join: "corner" });
    const tri = new WbPoly(SQ.slice(0, 3), { closed: true, shapeKind: "triangle" });
    tri.activeNode = 0;
    expect(polyInfo(tri).node?.removable).toBe(false);
    const line3 = new WbPoly(SQ.slice(0, 3));
    expect(polyInfo(line3).arcAvailable).toBe(true);
  });

  it("工具列：尖角／圓順只改選取的點、而且要能設；全部直線／曲線；圓弧打開時每一段也改成曲線", () => {
    const o = new WbPoly(SQ, { closed: true, segs: ["curve", "curve", "line", "line"] });
    const actions = makePolyActions((fn) => fn(o));
    actions.setJoin("corner"); // 沒有選取節點：不動
    expect(o.joins).toEqual(["auto", "auto", "auto", "auto"]);
    o.activeNode = 1;
    actions.setJoin("corner");
    expect(o.joins[1]).toBe("corner");
    o.activeNode = 3; // 直接直：不能設
    actions.setJoin("smooth");
    expect(o.joins[3]).toBe("auto");
    actions.setAllSegs("curve");
    expect(o.segs).toEqual(["curve", "curve", "curve", "curve"]);
    expect(o.joins[1]).toBe("corner"); // 設過的接法保留
    const line = new WbPoly([{ x: 0, y: 0 }, { x: 100, y: -100 }, { x: 200, y: 0 }]);
    const la = makePolyActions((fn) => fn(line));
    la.toggleArc();
    expect(line.arc).toBe(true);
    expect(line.segs).toEqual(["curve", "curve"]);
    la.toggleArc();
    expect(line.arc).toBe(false);
  });

  it("＋點：有選取的點時加在它後面那一段的中間（新點變成選取的點）；沒有時加在最長的一段", () => {
    const o = new WbPoly(SQ, { closed: true });
    const actions = makePolyActions((fn) => fn(o));
    o.activeNode = 2;
    actions.addPoint();
    expect(o.points).toHaveLength(5);
    expect(o.activeNode).toBe(3);
    expect(o.points[3]).toEqual({ x: 50, y: 100 });
    o.activeNode = -1;
    actions.addPoint();
    expect(o.points).toHaveLength(6);
  });

  it("Delete／－點：刪掉選取的點、改選前一個點，連按不會刪到整個圖形；三角形不刪點；Esc 取消選取", () => {
    const o = new WbPoly([...SQ, { x: -20, y: 50 }], { closed: true });
    o.activeNode = 0;
    expect(deleteActiveNode(o)).toBe(true);
    expect(o.points).toHaveLength(4);
    expect(o.activeNode).toBe(3); // 封閉：前一個點（繞回最後）
    expect(deleteActiveNode(o)).toBe(true);
    expect(o.points).toHaveLength(3);
    // 到最少點數：刪不掉，但還是「處理過」（不會刪掉整個圖形）
    expect(deleteActiveNode(o)).toBe(true);
    expect(o.points).toHaveLength(3);
    expect(clearActiveNode(o)).toBe(true);
    expect(o.activeNode).toBe(-1);
    expect(deleteActiveNode(o)).toBe(false); // 沒有選取節點：交給呼叫端刪整個圖形
    const tri = new WbPoly(SQ.slice(0, 3), { closed: true, shapeKind: "triangle" });
    tri.activeNode = 1;
    expect(deleteActiveNode(tri)).toBe(true);
    expect(tri.points).toHaveLength(3);
    // 開放線：刪掉第一點之後選第 0 點
    const line = new WbPoly(SQ);
    line.activeNode = 0;
    deleteActiveNode(line);
    expect(line.points).toHaveLength(3);
    expect(line.activeNode).toBe(0);
    expect(line.segs).toHaveLength(2);
  });

  it("按兩下加點：點在曲線鼓出去的地方也加得到，加在那一段（不是兩點連線）", () => {
    const o = new WbPoly(SQ, { closed: true });
    toggleSegment(o, 0);
    // 曲線上 30% 的位置（正中間是小方塊）；points 座標 → 畫布座標（沒有移動、縮放時差 pathOffset 和 left/top）
    const q = pieceAt(pieces(o.pathModel())[0], 0.3);
    const c = o.getCenterPoint();
    const scene = { x: q.x - o.pathOffset.x + c.x, y: q.y - o.pathOffset.y + c.y };
    expect(q.y).toBeLessThan(-5); // 真的在鼓出去的地方，不在原本的直線上
    expect(editPointAt(o, scene)).toBe(true);
    expect(o.points).toHaveLength(5);
    expect(o.segs.slice(0, 2)).toEqual(["curve", "curve"]);
    expect(o.activeNode).toBe(1);
  });

  it("在段中間的小方塊上按兩下不加點（小方塊只用來切換直線／曲線）", () => {
    const o = new WbPoly(SQ, { closed: true });
    const c = o.getCenterPoint();
    const toScene = (p: { x: number; y: number }) => ({ x: p.x - o.pathOffset.x + c.x, y: p.y - o.pathOffset.y + c.y });
    expect(segHandleAt(o, toScene({ x: 50, y: 0 }))).toBe(0);
    expect(segHandleAt(o, toScene({ x: 50, y: 6 }))).toBe(0);
    expect(segHandleAt(o, toScene({ x: 50, y: 12 }))).toBe(-1);
    expect(editPointAt(o, toScene({ x: 50, y: 0 }))).toBe(true);
    expect(o.points).toHaveLength(4);
    // 小方塊以外的地方照舊加點
    editPointAt(o, toScene({ x: 20, y: 0 }));
    expect(o.points).toHaveLength(5);
  });

  it("setPath 換掉整條路徑：選取的點超出點數時取消", () => {
    const o = new WbPoly(ellipsePoints(6, { left: 0, top: 0, width: 200, height: 100 }), { closed: true, segs: Array(6).fill("curve") });
    o.activeNode = 5;
    setPath(o, { ...o.pathModel(), points: o.points.slice(0, 4), segs: o.segs.slice(0, 4), joins: o.joins.slice(0, 4) });
    expect(o.activeNode).toBe(-1);
    expect(o.segs).toHaveLength(4);
  });

  it("無框線（stroke: null）存檔、讀回（復原、重新編輯、複製貼上都走這條）之後還是沒有框線", async () => {
    const o = new WbPoly(SQ, { closed: true, fill: "rgba(37,99,235,0.25)", stroke: null });
    const back = (await WbPoly.fromObject(JSON.parse(JSON.stringify(o.toObject())))) as WbPoly;
    expect(back.stroke).toBeNull();
    expect(back.fill).toBe("rgba(37,99,235,0.25)");
    const r = new Rect({ width: 10, height: 10, fill: "rgba(5,150,105,0.75)", stroke: null });
    const rBack = (await Rect.fromObject(JSON.parse(JSON.stringify(r.toObject())))) as Rect;
    expect(rBack.stroke).toBeNull();
    expect(fillState([rBack])).toEqual({ count: 1, fill: { color: "#059669", alpha: 0.75 }, outline: false });
  });

  it("SVG 輸出：曲線段是 C、填色和框線照設定（存到白板的圖檔）", () => {
    const o = new WbPoly(SQ, { closed: true, segs: ["curve", "line", "line", "line"], fill: fillString({ color: "#2563eb", alpha: 0.25 }), stroke: null, strokeWidth: 3 });
    const svg = o.toSVG();
    expect(svg).toMatch(/<path d="M [-\d. ]+ C /);
    expect(svg).toContain("fill: rgb(37,99,235)");
    expect(svg).toContain("fill-opacity: 0.25");
    expect(svg).toContain("stroke: none");
  });
});

describe("填色與框線（fill.ts）", () => {
  it("rgba 與填色互轉；濃淡取最接近的一階", () => {
    expect(fillString({ color: "#2563eb", alpha: 0.75 })).toBe("rgba(37,99,235,0.75)");
    expect(parseFill("rgba(37,99,235,0.75)")).toEqual({ color: "#2563eb", alpha: 0.75 });
    expect(parseFill("#FFF")).toEqual({ color: "#ffffff", alpha: 1 });
    expect(parseFill("rgb(5,150,105)")).toEqual({ color: "#059669", alpha: 1 });
    for (const none of ["transparent", "", "none", null, undefined, "rgba(1,2,3,0)"]) expect(parseFill(none)).toBeNull();
    expect(nearestLevel(0.3)).toBe(0.25);
    expect(nearestLevel(0.7)).toBe(0.75);
    expect(nearestLevel(1)).toBe(1);
  });

  it("可以填色的：封閉的 WbPoly、矩形、圓；開放的線不行", () => {
    expect(isFillable(new WbPoly(SQ, { closed: true }))).toBe(true);
    expect(isFillable(new WbPoly(SQ))).toBe(false);
    expect(isFillable(new Rect({ width: 10, height: 10 }))).toBe(true);
    expect(isFillable(new Ellipse({ rx: 5, ry: 5 }))).toBe(true);
  });

  it("新畫的封閉圖形：沒有填色時一定有框線", () => {
    expect(shapeStyle(null, false, "#111")).toEqual({ fill: "transparent", stroke: "#111" });
    expect(shapeStyle({ color: "#dc2626", alpha: 0.5 }, false, "#111")).toEqual({ fill: "rgba(220,38,38,0.5)", stroke: null });
    expect(shapeStyle({ color: "#dc2626", alpha: 0.5 }, true, "#111").stroke).toBe("#111");
  });

  it("套用：拿掉填色時沒有框線的圖形框線回來；濃淡只改有填色的；無框線只對有填色的有作用", () => {
    const filled = new Rect({ width: 10, height: 10, fill: "rgba(37,99,235,0.25)", stroke: null });
    const empty = new Rect({ width: 10, height: 10, fill: "transparent", stroke: "#111" });
    const openLine = new WbPoly(SQ, { stroke: "#111", fill: "" });
    expect(applyFillAlpha([filled, empty, openLine], 0.5)).toBe(true);
    expect(filled.fill).toBe("rgba(37,99,235,0.5)");
    expect(empty.fill).toBe("transparent");
    expect(applyOutline([filled, empty], false, "#222")).toBe(false); // filled 本來就沒有框線、empty 沒有填色不能拿掉
    expect(empty.stroke).toBe("#111");
    expect(applyFill([filled, openLine], null, "#222")).toBe(true);
    expect(filled.fill).toBe("transparent");
    expect(filled.stroke).toBe("#222");
    expect(openLine.fill).toBe(""); // 開放的線不填色
    expect(fillState([openLine])).toBeNull();
    applyFill([empty], { color: "#059669", alpha: 1 }, "#222");
    expect(applyOutline([empty], false, "#222")).toBe(true);
    expect(fillState([openLine, empty])).toEqual({ count: 1, fill: { color: "#059669", alpha: 1 }, outline: false });
  });
});

describe("選取工具列、填色按鈕", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });
  const noop = () => {};
  const poly = { addPoint: noop, removePoint: noop, toggleArrow: noop, setAllSegs: noop, toggleArc: noop, setJoin: noop, toggleBox: noop };

  it("選了節點：顯示「點 n」和尖角／圓順（不能設時停用）；封閉圖形沒有箭頭、圓弧", () => {
    const info: SelectionInfo = {
      count: 1,
      poly: { kind: "loop", closed: true, segs: "mixed", arc: false, arcAvailable: false, arrowStart: false, arrowEnd: false, boxMode: false, points: 5, node: { index: 2, settable: true, join: "smooth", removable: true } },
    };
    act(() => root.render(createElement(SelectionBar, { info, onDelete: noop, poly })));
    const text = host.textContent ?? "";
    expect(text).toContain("點 3");
    const btn = (t: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(t))!;
    expect(btn("圓順").getAttribute("aria-pressed")).toBe("true");
    expect(btn("尖角").getAttribute("aria-pressed")).toBe("false");
    expect(host.querySelector('button[aria-label="起點箭頭"]')).toBeNull();
    expect(text).not.toContain("◠");
    // 混合：全部直線、全部曲線都不亮
    expect(btn("╱").getAttribute("aria-pressed")).toBe("false");
    expect(btn("〰").getAttribute("aria-pressed")).toBe("false");
    act(() => root.render(createElement(SelectionBar, { info: { ...info, poly: { ...info.poly!, node: { index: 0, settable: false, join: "corner", removable: true } } }, onDelete: noop, poly })));
    expect([...host.querySelectorAll("button")].find((b) => b.textContent?.includes("圓順"))!.disabled).toBe(true);
  });

  it("填色按鈕：「無」＋每個顏色、濃淡四階；沒有填色時「無框線」停用", () => {
    const calls: unknown[] = [];
    const props = { colors: ["#1f2937", "#2563eb"], fill: null, alpha: 0.25, outline: true, onFill: (c: string | null) => calls.push(c), onAlpha: noop, onOutline: noop };
    act(() => root.render(createElement(FillControls, props)));
    expect(host.querySelector('button[aria-label="不填色"]')!.className).toContain("on");
    expect([...host.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["淡 25%", "中 50%", "深 75%", "實 100%"]);
    const outlineBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("無框線"))!;
    expect(outlineBtn.disabled).toBe(true);
    act(() => (host.querySelector('button[aria-label="填色 #2563eb"]') as HTMLButtonElement).click());
    expect(calls).toEqual(["#2563eb"]);
    act(() => root.render(createElement(FillControls, { ...props, fill: { color: "#2563eb", alpha: 0.75 }, outline: false })));
    expect(host.querySelector('button[aria-label="填色 #2563eb"]')!.className).toContain("on");
    expect((host.querySelector("select") as HTMLSelectElement).value).toBe("0.75");
    const ob = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("無框線"))!;
    expect(ob.disabled).toBe(false);
    expect(ob.getAttribute("aria-pressed")).toBe("true");
  });

  it("圖案視窗、手寫草稿都有曲環、填色、刪選取的點、Esc（兩邊共用同一份程式）", () => {
    for (const file of ["src/figure/FigureEditor.tsx", "src/components/SketchPad.tsx"]) {
      const s = src(file);
      expect(s).toContain("ellipsePoints(LOOP_POINTS, box)");
      expect(s).toContain("<FillControls");
      expect(s).toContain("deleteActiveNode(active)");
      expect(s).toContain("clearActiveNode(");
      expect(s).toContain("NODE_EVENT as never");
      expect(s).toContain("shapeStyle(");
    }
    // 手寫草稿在對話框（Modal）裡：Esc 要在捕獲階段先處理，選了節點時只取消選取節點，不會關掉視窗
    const pad = src("src/components/SketchPad.tsx");
    expect(pad).toContain('window.addEventListener("keydown", onKey, true);');
    expect(pad).toContain('window.removeEventListener("keydown", onKey, true);');
    expect(pad).toMatch(/clearActiveNode\(fc\.getActiveObject\(\)\)\) \{\s+e\.preventDefault\(\);\s+e\.stopPropagation\(\);/);
  });

  it("捕獲階段的 stopPropagation 會擋住 window 上一般（冒泡）的 Esc（手寫草稿和對話框的關係）", () => {
    let closed = 0;
    const modal = (e: KeyboardEvent) => e.key === "Escape" && closed++;
    const pad = (e: KeyboardEvent) => e.key === "Escape" && e.stopPropagation();
    window.addEventListener("keydown", modal); // 對話框比較早登記也一樣
    window.addEventListener("keydown", pad, true);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    window.removeEventListener("keydown", modal);
    window.removeEventListener("keydown", pad, true);
    expect(closed).toBe(0);
  });
});

describe("AI 的繪圖 spec：混合環、混合線、橢圓、色票、漸層", () => {
  const svgOf = (spec: FigureSpec) => renderFigure({ view: { xMin: -5, xMax: 5, yMin: -5, yMax: 5 }, ...spec });

  it("色票：10 個色系 × 7 階；英文、中文名稱都可以；其他顏色照原樣", () => {
    expect(PALETTE).toHaveLength(10);
    expect(PALETTE.every((f) => f.shades.length === 7)).toBe(true);
    expect(paletteColor("blue-6")).toBe("#2563eb");
    expect(paletteColor("Blue6")).toBe("#2563eb");
    expect(paletteColor("藍6")).toBe("#2563eb");
    expect(paletteColor("藍-1")).toBe("#dbeafe");
    expect(paletteColor("grey-7")).toBe(paletteColor("灰7"));
    expect(paletteColor("black")).toBe("#111827");
    expect(paletteColor("白")).toBe("#ffffff");
    expect(paletteColor("blue-8")).toBeNull();
    expect(resolveColor("#123456")).toBe("#123456");
    expect(resolveColor("tomato")).toBe("tomato");
    const r = svgOf({ background: "yellow-1", elements: [{ type: "segment", from: [0, 0], to: [1, 1], style: { color: "red-6" } }] });
    expect(r.svg).toContain('stroke="#dc2626"');
    expect(r.svg).toContain('fill="#fef3c7"');
  });

  it("polygon：curve:true 是平滑的封閉曲線；curve 陣列指定每一段；corners、smooth 改變接法", () => {
    const pts: [number, number][] = [
      [0, 0],
      [3, 0],
      [3, 3],
      [0, 3],
    ];
    const plain = svgOf({ elements: [{ type: "polygon", points: pts }] }).svg;
    expect(plain).not.toMatch(/ C /);
    const smooth = svgOf({ elements: [{ type: "polygon", points: pts, curve: true }] }).svg;
    expect((smooth.match(/ C /g) ?? []).length).toBe(4);
    const one = svgOf({ elements: [{ type: "polygon", points: pts, curve: [false, true, false, false] }] }).svg;
    expect((one.match(/ C /g) ?? []).length).toBe(1);
    const cornered = svgOf({ elements: [{ type: "polygon", points: pts, curve: true, corners: [0] }] }).svg;
    expect(cornered).not.toBe(smooth);
    const track = svgOf({ elements: [{ type: "polygon", points: pts, curve: [false, true, false, false], smooth: [1] }] }).svg;
    expect(track).not.toBe(one);
  });

  it("polyline：開放、不填色；箭頭沿著曲線的切線；arc:true 3 點是圓弧；標籤在終點", () => {
    const r = svgOf({ elements: [{ type: "polyline", points: [[-3, 0], [0, 2], [3, 0]], curve: true, arrow: "end", label: "流向", style: { fill: "blue-2" } }] });
    const path = /<path d="([^"]+)"[^>]*\/>/.exec(r.svg)!;
    expect(path[1]).not.toContain("Z");
    expect(path[0]).toContain('fill="none"');
    expect((r.svg.match(/stroke="none"\/>/g) ?? []).length).toBe(1); // 一個箭頭
    expect(r.svg).toContain("流向");
    const arc = svgOf({ elements: [{ type: "polyline", points: [[-3, 0], [0, 3], [3, 0]], arc: true }] }).svg;
    expect(arc).toMatch(/ A [\d.]+ [\d.]+ 0 /);
  });

  it("ellipse：沒有旋轉是 <ellipse>；旋轉時是路徑；自動範圍包含整個橢圓", () => {
    const r = renderFigure({ elements: [{ type: "ellipse", center: [0, 0], rx: 4, ry: 1 }] });
    expect(r.svg).toMatch(/<ellipse [^>]*rx="[\d.]+" ry="[\d.]+"/);
    expect(r.view.xMax).toBeGreaterThanOrEqual(4);
    expect(r.view.xMin).toBeLessThanOrEqual(-4);
    const rot = svgOf({ elements: [{ type: "ellipse", center: [0, 0], rx: 4, ry: 1, rotate: 90 }] }).svg;
    expect(rot).not.toContain("<ellipse");
    expect((rot.match(/ L/g) ?? []).length).toBe(95);
    // rotate:0 也是路徑：動畫從 0 度開始轉時，每一格的結構一樣（不會變成一格一格的翻頁）
    expect(svgOf({ elements: [{ type: "ellipse", center: [0, 0], rx: 4, ry: 1, rotate: 0 }] }).svg).not.toContain("<ellipse");
    expect(svgOf({ elements: [{ type: "ellipse", center: [0, 0], rx: 0, ry: 1 }] }).warnings.join()).toContain("rx、ry 要是正數");
  });

  it("fillOpacity 只讓填色透明；color:\"none\" 不畫框線", () => {
    const r = svgOf({ elements: [{ type: "circle", center: [0, 0], radius: 2, style: { fill: "green-3", fillOpacity: 0.4, color: "none" } }] }).svg;
    expect(r).toContain('fill="#86efac" fill-opacity="0.4"');
    expect(r).toContain('stroke="none"');
    expect(r).not.toMatch(/<ellipse[^>]* opacity=/);
  });

  it("漸層：linear、radial 放進 defs，顏色可以用色票；不是封閉圖形改用第一個顏色並提醒", () => {
    const r = svgOf({
      elements: [
        { type: "rect", from: [-3, -3], to: [3, 0], style: { fill: { type: "linear", angle: 90, colors: ["blue-1", "blue-6"] } } },
        { type: "circle", center: [0, 2], radius: 1, style: { fill: { type: "radial", colors: ["yellow-1", "orange-5", "red-6"] } } },
      ],
    });
    expect(r.svg).toMatch(/<defs><clipPath id="plot-clip">.*<\/clipPath><linearGradient id="wb-grad-0" x1="0.5" y1="1" x2="0.5" y2="0"><stop offset="0%" stop-color="#dbeafe"\/><stop offset="100%" stop-color="#2563eb"\/><\/linearGradient><radialGradient id="wb-grad-1"/);
    expect(r.svg).toContain('fill="url(#wb-grad-0)"');
    expect(r.svg).toContain('fill="url(#wb-grad-1)"');
    expect(r.svg).toContain('<stop offset="50%" stop-color="#f97316"/>');
    const bad = svgOf({ elements: [{ type: "inequality", exprs: ["y<x"], style: { fill: { type: "linear", colors: ["red-2", "red-6"] } } }] });
    expect(bad.warnings.join()).toContain("漸層只能用在封閉圖形");
    expect(bad.svg).toContain('fill="#fecaca"');
    expect(bad.svg).not.toContain("linearGradient");
  });

  it("動畫：橢圓的 rx、ry、rotate 和 fillOpacity 也可以寫成 t 的式子", () => {
    const spec: FigureSpec = { animation: { duration: 2 }, elements: [{ type: "ellipse", center: [0, 0], rx: "1+t" as unknown as number, ry: 1, rotate: "45*t" as unknown as number, style: { fillOpacity: "t/2" as unknown as number } }] };
    const at = specAt(spec, 1, { duration: 2, loop: true, params: {}, fps: 24 } as never).elements[0] as { rx: number; rotate: number; style: { fillOpacity: number } };
    expect(at.rx).toBe(2);
    expect(at.rotate).toBe(45);
    expect(at.style.fillOpacity).toBe(0.5);
  });

  it("工具說明寫了折線、橢圓、色票（7 階）、fillOpacity、無框線；混合曲線、配色、漸層在「進階繪圖指引」（SPEC §12.10）", () => {
    for (const s of ['type:"polyline"', 'type:"ellipse"', '"blue-1"（最淡）～"blue-7"（最深）', "fillOpacity", 'color:"none"', "curve、corners、smooth、arc", 'read_tool_guide(["figure"])']) expect(FIGURE_DSL_GUIDE).toContain(s);
    for (const s of ["corners:[", "smooth:[", "2～5 個色系", 'type:"radial"']) {
      expect(GUIDES.figure.text).toContain(s);
      expect(FIGURE_DSL_GUIDE).not.toContain(s);
    }
  });
});
