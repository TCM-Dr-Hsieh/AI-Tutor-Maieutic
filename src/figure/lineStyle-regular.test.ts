// @vitest-environment jsdom
/**
 * 線型與一鍵變正（SPEC §11.2.4，2026-11-29 定案）：
 * - 線型：實線、短虛線、長虛線；長度跟著線寬（圓的線頭扣掉多出來的長度）；線寬也改選到的圖形
 * - 一鍵變正：正方形、正圓、正三角形、直角、等腰、正多邊形、兩點的線擺正
 * - 畫的時候按住 Shift：正方形、正圓、正三角形、正多邊形、水平／垂直／45° 的線
 * - AI：style.dashed 的 "short"、"long"；正多邊形 regular（names 替頂點命名）
 * - 圖案視窗、手寫草稿實際操作
 */
import { ActiveSelection, Ellipse, FabricImage, Point, Rect, type Canvas, type FabricObject } from "fabric";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { canvasPointOf, WbPoly } from "./shapes";
import { makePolyActions } from "./polyEdit";
import { applyDash, applyWidth, dashArray, dashKindOf, isStrokeShape, strokeState, type DashKind } from "./lineStyle";
import { fitRegular, isosceles, regularActions, regularize, rightAngle, snapAngle, straighten } from "./regularize";
import { constrainPoint } from "./shapePreview";
import { isoTriangle, regularPolygon, type P } from "./curves";
import { FIGURE_DSL_GUIDE, project3, renderFigure, type FigureSpec } from "./dsl";
import { specAt } from "./animate";
import { WbText } from "./textBox";
import SelectionBar from "./SelectionBar";
import LineStyleControls from "./LineStyleControls";
import FigureEditor, { type FigureAi } from "./FigureEditor";
import SketchPad from "../components/SketchPad";
import { readFileSync } from "node:fs";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const dist = (a: P, b: P) => Math.hypot(b.x - a.x, b.y - a.y);
const mean = (ps: P[]) => ({ x: ps.reduce((s, p) => s + p.x, 0) / ps.length, y: ps.reduce((s, p) => s + p.y, 0) / ps.length });
const sides = (ps: P[]) => ps.map((p, i) => dist(p, ps[(i + 1) % ps.length]));
/** 頂點 i 的角度（度）：和前後兩個頂點 */
function angleAt(ps: P[], i: number): number {
  const v = ps[i];
  const a = ps[(i + 1) % ps.length];
  const b = ps[(i + ps.length - 1) % ps.length];
  const u = { x: a.x - v.x, y: a.y - v.y };
  const w = { x: b.x - v.x, y: b.y - v.y };
  return (Math.acos((u.x * w.x + u.y * w.y) / (Math.hypot(u.x, u.y) * Math.hypot(w.x, w.y))) * 180) / Math.PI;
}
/** 每一邊和水平最接近的角度（度，0～90） */
const tilt = (ps: P[]) =>
  Math.min(
    ...ps.map((p, i) => {
      const q = ps[(i + 1) % ps.length];
      const d = Math.abs(((Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI) % 180);
      return Math.min(d, 180 - d);
    }),
  );
const rot = (ps: P[], deg: number, c: P = mean(ps)) => {
  const r = (deg * Math.PI) / 180;
  return ps.map((p) => ({ x: c.x + (p.x - c.x) * Math.cos(r) - (p.y - c.y) * Math.sin(r), y: c.y + (p.x - c.x) * Math.sin(r) + (p.y - c.y) * Math.cos(r) }));
};
const canvasPts = (o: WbPoly) => o.points.map((_, i) => canvasPointOf(o, i)).map((p) => ({ x: p.x, y: p.y }));
const close = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe("線型：虛線的長度跟著線寬", () => {
  it("短虛線每段 4 倍、間隔 3 倍線寬，長虛線每段 8 倍、間隔 3 倍（Office 的 dash、lgDash）；線頭是方的照原樣", () => {
    expect(dashArray("short", 3, false)).toEqual([12, 9]);
    expect(dashArray("long", 3, false)).toEqual([24, 9]);
    expect(dashArray("short", 8, false)).toEqual([32, 24]);
    expect(dashArray("solid", 3, false)).toBeNull();
  });
  it("線頭是圓的：每段扣掉一個線寬、間隔加上一個線寬（兩邊各多出半個線寬），看到的長度和方頭一樣", () => {
    expect(dashArray("short", 3, true)).toEqual([9, 12]);
    expect(dashArray("long", 3, true)).toEqual([21, 12]);
  });
  it("很細的線：單位最小 2（線寬 1 的短虛線每段 8、間隔 6），不會密到像點線", () => {
    expect(dashArray("short", 1, false)).toEqual([8, 6]);
    expect(dashArray("long", 1, false)).toEqual([16, 6]);
    expect(dashArray("short", 1, true)).toEqual([7, 7]);
  });
  it("從每段和間隔的比例認出線型：各種線寬、方頭圓頭都認得回來；沒有虛線、間隔是 0 的是實線", () => {
    for (const w of [1, 1.8, 2, 3, 5, 8, 12]) {
      for (const round of [false, true]) {
        for (const k of ["short", "long"] as DashKind[]) expect(dashKindOf(dashArray(k, w, round)), `${k} ${w} ${round}`).toBe(k);
      }
    }
    expect(dashKindOf(null)).toBe("solid");
    expect(dashKindOf(undefined)).toBe("solid");
    expect(dashKindOf([])).toBe("solid");
    expect(dashKindOf([5, 0])).toBe("solid");
    expect(dashKindOf([0, 0])).toBe("solid");
  });
});

describe("線型、線寬：改選到的圖形", () => {
  const line = () => new WbPoly([{ x: 0, y: 0 }, { x: 100, y: 0 }], { stroke: "#000", strokeWidth: 3, fill: "", shapeKind: "line" });
  it("可以改線型的：線、曲線、三角形、多邊形、曲環（WbPoly）、矩形、圓；文字、圖片不行", () => {
    expect(isStrokeShape(line())).toBe(true);
    expect(isStrokeShape(new Rect({ width: 10, height: 10 }))).toBe(true);
    expect(isStrokeShape(new Ellipse({ rx: 5, ry: 5 }))).toBe(true);
    expect(isStrokeShape(new WbText("字"))).toBe(false);
    expect(isStrokeShape(new FabricImage(document.createElement("canvas")))).toBe(false);
  });
  it("applyDash：WbPoly 是圓頭、矩形是方頭，各自算；文字不動；同樣的線型不算修改", () => {
    const l = line();
    const r = new Rect({ width: 10, height: 10, stroke: "#000", strokeWidth: 3 });
    const t = new WbText("字");
    expect(applyDash([l, r, t], "short")).toBe(true);
    expect(l.strokeDashArray).toEqual([9, 12]);
    expect(r.strokeDashArray).toEqual([12, 9]);
    expect(t.strokeDashArray).toBeFalsy();
    expect(applyDash([l, r], "short")).toBe(false);
    expect(applyDash([l, r], "solid")).toBe(true);
    expect(l.strokeDashArray).toBeNull();
  });
  it("applyWidth：改線寬，虛線跟著重算；只改圖形（文字不動）；同樣的線寬不算修改", () => {
    const l = line();
    applyDash([l], "long");
    const t = new WbText("字");
    expect(applyWidth([l, t], 8)).toBe(true);
    expect(l.strokeWidth).toBe(8);
    expect(l.strokeDashArray).toEqual(dashArray("long", 8, true));
    expect(t.strokeWidth).not.toBe(8);
    expect(applyWidth([l], 8)).toBe(false);
  });
  it("strokeState：選到的第一個圖形的線寬、線型；沒有圖形時是 null", () => {
    const l = line();
    applyDash([l], "long");
    expect(strokeState([new WbText("字"), l])).toEqual({ count: 1, width: 3, dash: "long" });
    expect(strokeState([new WbText("字")])).toBeNull();
  });
});

describe("變正的幾何", () => {
  const tri = [
    { x: 0, y: 100 },
    { x: 110, y: 104 },
    { x: 50, y: 6 },
  ];
  it("正三角形：三邊等長，中心是原本頂點的平均；底邊差一點水平時擺正", () => {
    const t = fitRegular(tri);
    const s = sides(t);
    close(s[0], s[1]);
    close(s[1], s[2]);
    close(mean(t).x, mean(tri).x);
    close(mean(t).y, mean(tri).y);
    close(tilt(t), 0);
  });
  it("斜放 30° 的三角形照原本的方向，不擺正；頂點的順序不變（第 0 點還是最靠近原本第 0 點的）", () => {
    const tilted = rot(tri, 30);
    const t = fitRegular(tilted);
    close(sides(t)[0], sides(t)[2]);
    expect(tilt(t)).toBeGreaterThan(15);
    for (let i = 0; i < 3; i++) {
      const nearest = t.map((p) => dist(p, tilted[i])).indexOf(Math.min(...t.map((p) => dist(p, tilted[i]))));
      expect(nearest).toBe(i);
    }
  });
  it("最接近原本的頂點：大小照原本的（正三角形旋轉、放大後再歪一點點，變回差不多的那一個）", () => {
    const ideal = rot(regularPolygon(3, { left: 0, top: 0, width: 200, height: 100 * Math.sqrt(3) }), 40);
    const messy = ideal.map((p, i) => ({ x: p.x + [3, -2, 1][i], y: p.y + [-1, 2, -3][i] }));
    const t = fitRegular(messy);
    for (let i = 0; i < 3; i++) expect(dist(t[i], ideal[i])).toBeLessThan(4);
    // 最小平方：比原本的正三角形更接近歪掉的頂點
    const sq = (a: P[]) => a.reduce((s2, p, i) => s2 + dist(p, messy[i]) ** 2, 0);
    expect(sq(t)).toBeLessThan(sq(ideal));
  });
  it("正多邊形：順時針、逆時針排的都保持原本的順序；五邊形每一邊等長", () => {
    const pent = regularPolygon(5, { left: 0, top: 0, width: 160, height: 120 }); // 被拉扁的五邊形
    for (const pts of [pent, [...pent].reverse()]) {
      const t = fitRegular(pts);
      const s = sides(t);
      for (const x of s) close(x, s[0]);
      // 順序：每個新頂點最靠近原本同一個序號的頂點
      t.forEach((_, i) => expect(t.map((q) => dist(q, pts[i])).indexOf(Math.min(...t.map((q) => dist(q, pts[i]))))).toBe(i));
    }
  });
  it("四邊形變成正方形；歪 5° 的擺正、歪 30° 的保留", () => {
    const quad = [
      { x: 0, y: 0 },
      { x: 120, y: 3 },
      { x: 118, y: 90 },
      { x: -2, y: 95 },
    ];
    const t = fitRegular(rot(quad, 4));
    for (const x of sides(t)) close(x, sides(t)[0]);
    close(angleAt(t, 0), 90);
    close(tilt(t), 0);
    expect(tilt(fitRegular(rot(quad, 30)))).toBeGreaterThan(15);
  });
  it("直角：最接近 90° 的角變成剛好 90°，只移動那個頂點（移到以對邊為直徑的圓上最近的位置）", () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 6, y: 80 },
    ];
    const t = rightAngle(pts);
    close(angleAt(t, 0), 90, 1e-9);
    expect(t[1]).toEqual(pts[1]);
    expect(t[2]).toEqual(pts[2]);
    // 最近的位置：新頂點在對邊中點往原本頂點的方向上
    const m = { x: 53, y: 40 };
    const r = dist(pts[1], pts[2]) / 2;
    close(dist(t[0], m), r, 1e-9);
    close(Math.atan2(t[0].y - m.y, t[0].x - m.x), Math.atan2(pts[0].y - m.y, pts[0].x - m.x), 1e-9);
    // 最接近 90° 的角不在第 0 個頂點：改的是那個角
    const turned = [pts[1], pts[2], pts[0]];
    const t2 = rightAngle(turned);
    close(angleAt(t2, 2), 90, 1e-9);
    expect([t2[0], t2[1]]).toEqual([turned[0], turned[1]]);
  });
  it("等腰：兩邊長度最接近的那個頂點移到對邊的垂直平分線上（最近的位置），其他頂點不動", () => {
    const pts = [
      { x: 0, y: 100 },
      { x: 100, y: 100 },
      { x: 58, y: 0 },
    ];
    const t = isosceles(pts);
    close(dist(t[2], t[0]), dist(t[2], t[1]), 1e-9);
    expect(t[0]).toEqual(pts[0]);
    expect(t[1]).toEqual(pts[1]);
    expect(t[2]).toEqual({ x: 50, y: 0 });
  });
  it("擺正兩點的線：轉到最接近的 0°、45°、90°，中點和長度不變，方向（起點到終點）不變", () => {
    for (const [b, deg] of [
      [{ x: 100, y: 8 }, 0],
      [{ x: 70, y: 64 }, 45],
      [{ x: -5, y: 100 }, 90],
      [{ x: -100, y: -9 }, 180],
    ] as Array<[P, number]>) {
      const a = { x: 0, y: 0 };
      const [a2, b2] = straighten(a, b);
      close(dist(a2, b2), dist(a, b));
      close((a2.x + b2.x) / 2, b.x / 2);
      close((a2.y + b2.y) / 2, b.y / 2);
      const got = (Math.atan2(b2.y - a2.y, b2.x - a2.x) * 180) / Math.PI;
      close(((got - deg + 540) % 360) - 180, 0);
    }
  });
  it("snapAngle：差 step 的倍數 10° 以內擺正，其他照原本", () => {
    expect(snapAngle(7, 90, 10)).toBe(0);
    expect(snapAngle(-8, 90, 10)).toBe(0);
    expect(snapAngle(83, 90, 10)).toBe(90);
    expect(snapAngle(30, 90, 10)).toBe(30);
    expect(snapAngle(355, 90, 10)).toBe(360);
  });
});

describe("變正：畫布上的圖形", () => {
  const tri = () =>
    new WbPoly(
      [
        { x: 100, y: 200 },
        { x: 210, y: 204 },
        { x: 150, y: 106 },
      ],
      { stroke: "#000", strokeWidth: 3, fill: "transparent", closed: true, shapeKind: "triangle" },
    );
  it("每種圖形有哪些按鈕：矩形、圓、三角形（正三角形、直角、等腰）、多邊形與曲環、兩點的直線；三點的線、圓弧、文字沒有", () => {
    expect(regularActions(new Rect({ width: 10, height: 20 }))).toEqual(["square"]);
    expect(regularActions(new Ellipse({ rx: 10, ry: 20 }))).toEqual(["circle"]);
    expect(regularActions(tri())).toEqual(["equilateral", "right", "isosceles"]);
    const loop = new WbPoly(regularPolygon(5, { left: 0, top: 0, width: 100, height: 60 }), { closed: true, shapeKind: "loop" });
    expect(regularActions(loop)).toEqual(["polygon"]);
    expect(regularActions(new WbPoly([{ x: 0, y: 0 }, { x: 10, y: 3 }], { shapeKind: "line" }))).toEqual(["straighten"]);
    expect(regularActions(new WbPoly([{ x: 0, y: 0 }, { x: 10, y: 3 }, { x: 20, y: 0 }], { shapeKind: "line" }))).toEqual([]);
    expect(regularActions(new WbPoly([{ x: 0, y: 0 }, { x: 10, y: 3 }, { x: 20, y: 0 }], { shapeKind: "line", arc: true }))).toEqual([]);
    expect(regularActions(new WbText("字"))).toEqual([]);
    expect(regularActions(null)).toEqual([]);
  });
  it("矩形（平行四邊形、歪 5°）變正方形：斜度歸零、邊長取寬和高的平均、擺正，中心不動", () => {
    const r = new Rect({ originX: "left", originY: "top", left: 40, top: 30, width: 100, height: 60, skewX: 20, angle: 5 });
    const c = r.getCenterPoint();
    expect(regularize(r, "square")).toBe(true);
    expect([r.width * r.scaleX, r.height * r.scaleY, r.skewX, r.angle]).toEqual([80, 80, 0, 0]);
    close(r.getCenterPoint().x, c.x);
    close(r.getCenterPoint().y, c.y);
    expect(regularize(r, "square")).toBe(false); // 本來就是正方形：不算修改
  });
  it("矩形斜放 30°：方向照原本；拉長過（scaleX 2）的照看到的大小算", () => {
    const r = new Rect({ originX: "left", originY: "top", left: 0, top: 0, width: 100, height: 60, angle: 30, scaleX: 2 });
    const c = r.getCenterPoint();
    regularize(r, "square");
    expect(r.angle).toBe(30);
    close(r.getCenterPoint().x, c.x);
    close(r.getCenterPoint().y, c.y);
    close(r.width * r.scaleX, 130);
    close(r.height * r.scaleY, 130);
  });
  it("橢圓變正圓：直徑取寬和高的平均（看到的大小），中心不動", () => {
    const e = new Ellipse({ originX: "left", originY: "top", left: 10, top: 10, rx: 50, ry: 30, scaleY: 2 });
    const c = e.getCenterPoint();
    expect(regularize(e, "circle")).toBe(true);
    close(e.rx * e.scaleX, 55);
    close(e.ry * e.scaleY, 55);
    close(e.getCenterPoint().x, c.x);
    close(e.getCenterPoint().y, c.y);
  });
  it("三角形變正三角形：畫布上看到的三邊等長、中心不動；旋轉、拉長過的也一樣", () => {
    for (const opts of [{}, { angle: 25 }, { scaleX: 1.7, angle: -12 }]) {
      const o = tri();
      o.set(opts);
      o.setCoords();
      const before = canvasPts(o);
      expect(regularize(o, "equilateral")).toBe(true);
      const after = canvasPts(o);
      const s = sides(after);
      close(s[0], s[1], 1e-6);
      close(s[1], s[2], 1e-6);
      close(mean(after).x, mean(before).x, 1e-6);
      close(mean(after).y, mean(before).y, 1e-6);
      expect(o.shapeKind).toBe("triangle");
    }
  });
  it("三角形的直角、等腰：照畫布上看到的算", () => {
    const o = tri();
    regularize(o, "right");
    const after = canvasPts(o);
    expect(Math.min(...[0, 1, 2].map((i) => Math.abs(angleAt(after, i) - 90)))).toBeLessThan(1e-6);
    const o2 = tri();
    regularize(o2, "isosceles");
    const p = canvasPts(o2);
    const diffs = [0, 1, 2].map((i) => Math.abs(dist(p[i], p[(i + 1) % 3]) - dist(p[i], p[(i + 2) % 3])));
    expect(Math.min(...diffs)).toBeLessThan(1e-6);
  });
  it("曲環變正多邊形：點排成正多邊形，每一段的直線／曲線、尖角／圓順不變", () => {
    const o = new WbPoly(
      [
        { x: 0, y: 0 },
        { x: 100, y: 10 },
        { x: 90, y: 80 },
        { x: 20, y: 120 },
        { x: -30, y: 60 },
      ],
      { closed: true, shapeKind: "loop", segs: ["curve", "line", "curve", "curve", "line"], joins: ["corner", "auto", "smooth", "auto", "auto"] },
    );
    const [segs0, joins0] = [[...o.segs], [...o.joins]];
    expect(segs0).toEqual(["curve", "line", "curve", "curve", "line"]);
    regularize(o, "polygon");
    const s = sides(canvasPts(o));
    for (const x of s) close(x, s[0], 1e-6);
    expect(o.segs).toEqual(segs0);
    expect(o.joins).toEqual(joins0);
  });
  it("兩點的線擺正：中點、長度、箭頭不變", () => {
    const o = new WbPoly([{ x: 10, y: 10 }, { x: 110, y: 18 }], { shapeKind: "line", arrowEnd: true, strokeWidth: 3 });
    const before = canvasPts(o);
    expect(regularize(o, "straighten")).toBe(true);
    const after = canvasPts(o);
    close(after[0].y, after[1].y, 1e-6);
    close(dist(after[0], after[1]), dist(before[0], before[1]), 1e-6);
    close(mean(after).x, mean(before).x, 1e-6);
    expect(o.arrowEnd).toBe(true);
    expect(regularize(o, "straighten")).toBe(false);
  });
});

describe("Shift：畫的時候直接畫正的", () => {
  it("矩形、圓、曲環：框變成正方形，取寬、高之中較大的，往拉的方向長", () => {
    for (const t of ["rect", "ellipse", "loop"] as const) {
      expect(constrainPoint(t, 5, 0, 0, { x: 100, y: 40 })).toEqual({ x: 100, y: 100 });
      expect(constrainPoint(t, 5, 0, 0, { x: -30, y: -80 })).toEqual({ x: -80, y: -80 });
    }
  });
  it("三角形：拉出來是正三角形（底邊水平）", () => {
    const p = constrainPoint("triangle", 5, 10, 10, { x: 130, y: 40 });
    const t = isoTriangle({ left: 10, top: 10, width: p.x - 10, height: p.y - 10 });
    close(sides(t)[0], sides(t)[1]);
    close(sides(t)[1], sides(t)[2]);
    close(p.x, 130); // 寬比較大：照寬
  });
  it("多邊形：拉出來是正多邊形（每一邊等長）", () => {
    for (const n of [4, 5, 6, 7, 12]) {
      const p = constrainPoint("polygon", n, 0, 0, { x: 50, y: 200 });
      const s = sides(regularPolygon(n, { left: 0, top: 0, width: p.x, height: p.y }));
      for (const x of s) close(x, s[0], 1e-6);
      close(p.y, 200); // 高比較大：照高
    }
  });
  it("線、箭頭、曲線：只能水平、垂直或 45°，終點是指標在那個方向上最近的位置", () => {
    for (const t of ["line", "arrow", "curve"] as const) {
      expect(constrainPoint(t, 5, 0, 0, { x: 100, y: 10 })).toEqual({ x: 100, y: 0 });
      const d = constrainPoint(t, 5, 0, 0, { x: 100, y: 90 });
      close(d.x, 95);
      close(d.y, 95);
      const v = constrainPoint(t, 5, 0, 0, { x: -8, y: -100 });
      close(v.x, 0);
      close(v.y, -100);
    }
  });
});

describe("AI：虛線與正多邊形", () => {
  const VIEW = { xMin: -3, xMax: 3, yMin: -3, yMax: 3 };
  const dashOf = (spec: FigureSpec) => /stroke-dasharray="([^"]+)"/.exec(renderFigure(spec).svg)?.[1];
  const seg = (style: Record<string, unknown>): FigureSpec => ({ view: VIEW, elements: [{ type: "segment", from: [-2, 0], to: [2, 0], style } as never] });
  it("dashed: true 與 \"short\" 是短虛線，\"long\" 是長虛線；跟著線寬算，線頭是圓的照樣扣掉", () => {
    expect(dashOf(seg({ dashed: true }))).toBe(dashArray("short", 1.8, true)!.join(" "));
    expect(dashOf(seg({ dashed: "short" }))).toBe(dashArray("short", 1.8, true)!.join(" "));
    expect(dashOf(seg({ dashed: "long" }))).toBe(dashArray("long", 1.8, true)!.join(" "));
    expect(dashOf(seg({ dashed: "long", width: 4 }))).toBe("28 16");
    expect(dashOf(seg({}))).toBeUndefined();
    expect(dashOf(seg({ dashed: false }))).toBeUndefined();
  });
  it("圖形畫在線頭是圓的那一組裡（扣掉線頭的前提）", () => {
    expect(renderFigure(seg({ dashed: true })).svg).toMatch(/<g[^>]*stroke-linecap="round"[^>]*>[\s\S]*stroke-dasharray/);
  });
  it("不認得的 dashed：提醒 AI，改用短虛線", () => {
    const r = renderFigure(seg({ dashed: "dotted" }));
    expect(/stroke-dasharray="([^"]+)"/.exec(r.svg)?.[1]).toBe(dashArray("short", 1.8, true)!.join(" "));
    expect(r.warnings.join("\n")).toMatch(/dashed/);
  });
  it("不等式 < > 的邊界也是短虛線", () => {
    const r = renderFigure({ view: VIEW, elements: [{ type: "inequality", exprs: ["x+y<1"] }] });
    expect(r.svg).toContain(`stroke-dasharray="${dashArray("short", 1.8, true)!.join(" ")}"`);
  });
  const h = 1 / Math.sqrt(3);
  it("regular：沒有 rotate 時底邊水平，頂點從底邊左端逆時針排；和同樣頂點的 polygon 畫出來一模一樣", () => {
    const reg = renderFigure({ view: VIEW, elements: [{ type: "regular", sides: 3, center: [0, 0], side: 2, style: { fill: "blue-2" } } as never] });
    const poly = renderFigure({ view: VIEW, elements: [{ type: "polygon", points: [[-1, -h], [1, -h], [0, 2 * h]], style: { fill: "blue-2" } }] });
    expect(reg.warnings).toEqual([]);
    expect(reg.svg).toBe(poly.svg);
    const sq = renderFigure({ view: VIEW, elements: [{ type: "regular", sides: 4, center: [0.5, 0], radius: Math.SQRT2 } as never] });
    expect(sq.svg).toBe(renderFigure({ view: VIEW, elements: [{ type: "polygon", points: [[-0.5, -1], [1.5, -1], [1.5, 1], [-0.5, 1]] }] }).svg);
  });
  it("regular 的 rotate 是逆時針的度數；names 替頂點命名，之後的元素可以引用", () => {
    const r = Math.SQRT2;
    const dia = renderFigure({ view: VIEW, elements: [{ type: "regular", sides: 4, center: [0, 0], side: 2, rotate: 45 } as never] });
    expect(dia.svg).toBe(renderFigure({ view: VIEW, elements: [{ type: "polygon", points: [[0, -r], [r, 0], [0, r], [-r, 0]] }] }).svg);
    const named = renderFigure({
      view: VIEW,
      elements: [
        { type: "regular", sides: 3, center: [0, 0], side: 2, names: ["A", "B", "C"] } as never,
        { type: "point", at: "C", label: "C" },
        { type: "segment", from: "C", to: [0, -h] },
      ],
    });
    expect(named.warnings).toEqual([]);
    const plain = renderFigure({
      view: VIEW,
      elements: [
        { type: "polygon", points: [[-1, -h], [1, -h], [0, 2 * h]] },
        { type: "point", at: [0, 2 * h], label: "C" },
        { type: "segment", from: [0, 2 * h], to: [0, -h] },
      ],
    });
    expect(named.svg).toBe(plain.svg);
  });
  it("regular 的 center 可以是命名的點；也可以加 curve、label", () => {
    const a = renderFigure({ view: VIEW, elements: [{ type: "point", at: [1, 1], name: "O", hidden: true }, { type: "regular", sides: 6, center: "O", radius: 1, curve: true, label: "細胞" } as never] });
    expect(a.warnings).toEqual([]);
    expect(a.svg).toContain("細胞");
  });
  it("regular 寫錯：sides 不是 3～12 的整數、沒有 radius 或 side 時不畫並提醒；兩個都給時用 side 並提醒", () => {
    for (const bad of [{ sides: 2, radius: 1 }, { sides: 13, radius: 1 }, { sides: 3.5, radius: 1 }, { sides: 5 }, { sides: 5, radius: -1 }]) {
      const r = renderFigure({ view: VIEW, elements: [{ type: "regular", center: [0, 0], ...bad } as never] });
      expect(r.warnings.length, JSON.stringify(bad)).toBeGreaterThan(0);
      expect(r.visibleBodies).toEqual([]);
    }
    const both = renderFigure({ view: VIEW, elements: [{ type: "regular", sides: 4, center: [0, 0], side: 2, radius: 5 } as never] });
    expect(both.warnings.join("\n")).toMatch(/side/);
    expect(both.svg).toBe(renderFigure({ view: VIEW, elements: [{ type: "polygon", points: [[-1, -1], [1, -1], [1, 1], [-1, 1]] }] }).svg);
  });
  it("沒給 view 時自動範圍包含正多邊形", () => {
    const r = renderFigure({ elements: [{ type: "regular", sides: 3, center: [10, 10], radius: 2 } as never] });
    expect(r.view.xMin).toBeLessThan(9);
    expect(r.view.xMax).toBeGreaterThan(11);
    expect(r.view.yMax).toBeGreaterThan(11.9);
  });
  it("動畫：center、radius、side、rotate 可以寫成 t 的式子", () => {
    const at = specAt(
      { animation: { duration: 2 }, elements: [{ type: "regular", sides: 4, center: ["t", 0], side: "1+t", rotate: "10*t" } as never] },
      1,
      { duration: 2, loop: true, params: {}, fps: 24 } as never,
    ).elements[0] as unknown as { center: number[]; side: number; rotate: number };
    expect([at.center, at.side, at.rotate]).toEqual([[1, 0], 2, 10]);
  });
  it("給 AI 的說明寫了 \"long\" 與 regular（names）", () => {
    expect(FIGURE_DSL_GUIDE).toMatch(/dashed[^\n]*"long"/);
    expect(FIGURE_DSL_GUIDE).toMatch(/type:"regular"[^\n]*sides[^\n]*names/);
  });
});

describe("選取工具列與線型按鈕", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });
  const mount = (el: ReturnType<typeof createElement>) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(el));
    return host;
  };
  const noPoly = { addPoint() {}, removePoint() {}, toggleArrow() {}, setAllSegs() {}, toggleArc() {}, setJoin() {}, toggleBox() {} };
  it("線型：三個按鈕，目前的是按下的；按了回報線型", () => {
    const onDash = vi.fn();
    const host = mount(createElement(LineStyleControls, { dash: "long", onDash }));
    const btns = [...host.querySelectorAll("button")];
    expect(btns.map((b) => b.textContent?.trim())).toEqual(["─ 實線", "┄ 短虛線", "╌ 長虛線"]);
    expect(btns.map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"]);
    act(() => btns[1].click());
    expect(onDash).toHaveBeenCalledWith("short");
  });
  it("選到三角形：「△ 正三角形」「⊿ 直角」「等腰」，按了回報動作；沒有 regular 時不顯示", () => {
    const onRegular = vi.fn();
    const host = mount(createElement(SelectionBar, { info: { count: 1, regular: ["equilateral", "right", "isosceles"] }, onDelete() {}, poly: noPoly, onRegular }));
    const labels = [...host.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(labels).toEqual(expect.arrayContaining(["△ 正三角形", "⊿ 直角", "等腰"]));
    act(() => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "⊿ 直角")!.click());
    expect(onRegular).toHaveBeenCalledWith("right");
    act(() => root!.render(createElement(SelectionBar, { info: { count: 2 }, onDelete() {}, poly: noPoly, onRegular })));
    expect([...host.querySelectorAll("button")].some((b) => /正三角形|直角|等腰/.test(b.textContent ?? ""))).toBe(false);
  });
  it("其他圖形的按鈕名稱", () => {
    const onRegular = vi.fn();
    const host = mount(createElement(SelectionBar, { info: { count: 1, regular: ["square"] }, onDelete() {}, poly: noPoly, onRegular }));
    const has = (t: string) => [...host.querySelectorAll("button")].some((b) => b.textContent?.trim() === t);
    expect(has("□ 變正方形")).toBe(true);
    for (const [a, t] of [
      ["circle", "○ 變正圓"],
      ["polygon", "⬠ 變正多邊形"],
      ["straighten", "↔ 擺正"],
    ] as const) {
      act(() => root!.render(createElement(SelectionBar, { info: { count: 1, regular: [a] }, onDelete() {}, poly: noPoly, onRegular })));
      expect(has(t), t).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 圖案視窗、手寫草稿實際操作（jsdom 沒有畫布：2D context 用不做事的替身）
// ---------------------------------------------------------------------------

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

describe("圖案視窗：線型、線寬、變正、Shift", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });
  const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
  const figureCanvas = () => (window as unknown as { __aiTutorDev: { figureCanvas: Canvas } }).__aiTutorDev.figureCanvas;
  const ai: FigureAi = {
    canGenerate: false,
    expandPrompt: vi.fn(),
    refinePrompt: vi.fn(),
    refineFromImage: vi.fn(),
    generate: vi.fn(),
    relabel: vi.fn(),
  } as unknown as FigureAi;
  async function open() {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(FigureEditor, { ai, subjectHint: "數學", onSave: vi.fn(), onCancel: vi.fn() })));
    await flush();
  }
  async function addAndSelect(o: FabricObject) {
    const c = figureCanvas();
    await act(async () => {
      c.add(o);
      c.setActiveObject(o);
      c.fire("selection:created", { selected: [o] } as never);
    });
    await flush();
  }
  const widthSelect = () => document.querySelector<HTMLSelectElement>('select[aria-label="線寬"]')!;
  function pickWidth(w: number) {
    const s = widthSelect();
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(s, String(w));
    s.dispatchEvent(new Event("change", { bubbles: true }));
  }

  it("選到線按「┄ 短虛線」：線變成短虛線、按鈕顯示它的線型；↶ 復原回到實線", async () => {
    await open();
    const l = new WbPoly([{ x: 100, y: 100 }, { x: 300, y: 100 }], { stroke: "#1f2937", strokeWidth: 3, fill: "", shapeKind: "line" });
    await addAndSelect(l);
    await act(async () => button("┄ 短虛線")!.click());
    expect(l.strokeDashArray).toEqual(dashArray("short", 3, true));
    expect(button("┄ 短虛線")!.getAttribute("aria-pressed")).toBe("true");
    await act(async () => button("↶ 復原")!.click());
    await flush();
    expect(figureCanvas().getObjects()[0].strokeDashArray ?? null).toBeNull();
  });
  it("線寬改選到的圖形，虛線跟著重算；選單顯示選到的圖形的線寬", async () => {
    await open();
    const r = new Rect({ originX: "left", originY: "top", left: 50, top: 50, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" });
    applyDash([r], "long");
    await addAndSelect(r);
    expect(button("╌ 長虛線")!.getAttribute("aria-pressed")).toBe("true");
    await act(async () => pickWidth(8));
    expect(r.strokeWidth).toBe(8);
    expect(r.strokeDashArray).toEqual(dashArray("long", 8, false));
    expect(widthSelect().value).toBe("8");
  });
  it("沒選到圖形時選線型：之後畫的形狀用這個線型", async () => {
    await open();
    await act(async () => button("╌ 長虛線")!.click());
    await act(async () => button("▭ 矩形")!.click());
    const c = figureCanvas();
    const e = new MouseEvent("mousemove");
    await act(async () => {
      c.fire("mouse:down", { e, scenePoint: new Point(100, 100) } as never);
      c.fire("mouse:move", { e, scenePoint: new Point(220, 160) } as never);
      c.fire("mouse:up", { e, scenePoint: new Point(220, 160) } as never);
    });
    const made = c.getObjects().at(-1)!;
    expect(made).toBeInstanceOf(Rect);
    expect(made.strokeDashArray).toEqual(dashArray("long", 3, false));
  });
  it("選到矩形按「□ 變正方形」：變成正方形（一個復原步驟）", async () => {
    await open();
    const r = new Rect({ originX: "left", originY: "top", left: 50, top: 50, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" });
    await addAndSelect(r);
    await act(async () => button("□ 變正方形")!.click());
    expect([r.width * r.scaleX, r.height * r.scaleY]).toEqual([80, 80]);
    await act(async () => button("↶ 復原")!.click());
    await flush();
    const back = figureCanvas().getObjects()[0] as Rect;
    expect([back.width, back.height]).toEqual([100, 60]);
  });
  it("按住 Shift 拉矩形、三角形：畫出正方形、正三角形；拉到一半才按 Shift 也立刻變正", async () => {
    await open();
    const c = figureCanvas();
    const shift = new MouseEvent("mousemove", { shiftKey: true });
    await act(async () => button("▭ 矩形")!.click());
    await act(async () => {
      c.fire("mouse:down", { e: shift, scenePoint: new Point(100, 100) } as never);
      c.fire("mouse:move", { e: shift, scenePoint: new Point(220, 140) } as never);
      c.fire("mouse:up", { e: shift, scenePoint: new Point(220, 140) } as never);
    });
    const sq = c.getObjects().at(-1) as Rect;
    expect([sq.width, sq.height]).toEqual([120, 120]);
    await act(async () => button("△ 三角形")!.click());
    const plain = new MouseEvent("mousemove");
    await act(async () => {
      c.fire("mouse:down", { e: plain, scenePoint: new Point(300, 300) } as never);
      c.fire("mouse:move", { e: plain, scenePoint: new Point(420, 330) } as never);
    });
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true, bubbles: true })));
    await act(async () => void c.fire("mouse:up", { e: shift, scenePoint: new Point(420, 330) } as never));
    const t = c.getObjects().at(-1) as WbPoly;
    expect(t.shapeKind).toBe("triangle");
    const s = sides(canvasPts(t));
    close(s[0], s[1], 1e-6);
    close(s[1], s[2], 1e-6);
  });
});

describe("手寫草稿：線型、線寬、變正、Shift", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });
  const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
  const sketchCanvas = () => (window as unknown as { __aiTutorDev: { sketchCanvas: Canvas } }).__aiTutorDev.sketchCanvas;
  async function open() {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(SketchPad, { onDone: vi.fn(), onCancel: vi.fn() })));
    await flush();
  }
  async function mouseDrag(from: P, to: P, mods: MouseEventInit = {}) {
    const el = sketchCanvas().upperCanvasEl;
    const ev = (type: string, p: P) => new MouseEvent(type, { clientX: p.x, clientY: p.y, button: 0, buttons: 1, bubbles: true, cancelable: true, ...mods });
    await act(async () => void el.dispatchEvent(ev("mousedown", from)));
    await act(async () => void document.dispatchEvent(ev("mousemove", { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 })));
    await act(async () => void document.dispatchEvent(ev("mousemove", to)));
    await act(async () => void document.dispatchEvent(ev("mouseup", to)));
    await flush();
  }

  it("選長虛線後畫線：線是長虛線；改粗細時剛畫的線跟著變粗、虛線重算", async () => {
    await open();
    await act(async () => button("╌ 長虛線")!.click());
    await act(async () => button("╱ 線")!.click());
    await mouseDrag({ x: 100, y: 100 }, { x: 300, y: 120 });
    const l = sketchCanvas().getActiveObject() as WbPoly;
    expect(l).toBeInstanceOf(WbPoly);
    expect(l.strokeDashArray).toEqual(dashArray("long", 4, true));
    await act(async () => button("粗")!.click());
    expect(l.strokeWidth).toBe(8);
    expect(l.strokeDashArray).toEqual(dashArray("long", 8, true));
  });
  it("按住 Shift 拉圓：正圓；選到橢圓按「○ 變正圓」", async () => {
    await open();
    await act(async () => button("◯ 圓")!.click());
    await mouseDrag({ x: 100, y: 100 }, { x: 220, y: 150 }, { shiftKey: true });
    const e = sketchCanvas().getActiveObject() as Ellipse;
    expect(e).toBeInstanceOf(Ellipse);
    expect(e.rx).toBe(e.ry);
    await mouseDrag({ x: 400, y: 100 }, { x: 520, y: 150 });
    const e2 = sketchCanvas().getActiveObject() as Ellipse;
    expect(e2.rx).not.toBe(e2.ry);
    await act(async () => button("○ 變正圓")!.click());
    expect(e2.rx * e2.scaleX).toBe(e2.ry * e2.scaleY);
  });
});

describe("兩邊共用同一份程式", () => {
  const src = (p: string) => readFileSync(p, "utf8");
  it("圖案視窗、手寫草稿都用 LineStyleControls、applyWidth、regularize、constrainPoint", () => {
    for (const f of ["src/figure/FigureEditor.tsx", "src/components/SketchPad.tsx"]) {
      const s = src(f);
      for (const k of ["LineStyleControls", "applyWidth", "applyDash", "regularize", "constrainPoint"]) expect(s, `${f} ${k}`).toContain(k);
    }
  });
});

// ---------------------------------------------------------------------------
// 第 1 輪複查（子 agent，2026-11-29）
// ---------------------------------------------------------------------------

describe("第 1 輪複查：線寬、AI 的寫法、三點共線", () => {
  const LT = { originX: "left" as const, originY: "top" as const };
  const VIEW = { xMin: -3, xMax: 3, yMin: -3, yMax: 3 };
  it("[P2] 改線寬時矩形、橢圓不跑位（App 的矩形、橢圓用左上角當原點：Fabric 固定的是含線寬的外框左上角）；線也一樣", () => {
    const r = new Rect({ ...LT, left: 50, top: 50, width: 100, height: 60, stroke: "#000", strokeWidth: 3 });
    const e = new Ellipse({ ...LT, left: 50, top: 50, rx: 40, ry: 20, stroke: "#000", strokeWidth: 3 });
    const l = new WbPoly([{ x: 0, y: 0 }, { x: 100, y: 30 }], { stroke: "#000", strokeWidth: 3, shapeKind: "line" });
    for (const o of [r, e, l]) {
      const c = o.getCenterPoint();
      applyWidth([o], 12);
      close(o.getCenterPoint().x, c.x);
      close(o.getCenterPoint().y, c.y);
    }
  });
  it("[P3] AI 寫 dashed: false、null、0、\"\"、\"solid\"、\"none\" 是實線，不提醒；\"Long\" 大小寫不拘；其他不認得的才提醒、改用短虛線", () => {
    const seg = (dashed: unknown): FigureSpec => ({ view: VIEW, elements: [{ type: "segment", from: [-2, 0], to: [2, 0], style: { dashed } } as never] });
    // 字串的 "false"、"true" 照字面（第 2 輪複查：原本 "false" 畫成短虛線）
    expect(renderFigure(seg("true")).svg).toContain(`stroke-dasharray="${dashArray("short", 1.8, true)!.join(" ")}"`);
    expect(renderFigure(seg("true")).warnings).toEqual([]);
    for (const off of [false, null, 0, "", "solid", "none", "Solid", "false"]) {
      const r = renderFigure(seg(off));
      expect(r.svg, String(off)).not.toContain("stroke-dasharray");
      expect(r.warnings, String(off)).toEqual([]);
    }
    expect(renderFigure(seg("Long")).svg).toContain(`stroke-dasharray="${dashArray("long", 1.8, true)!.join(" ")}"`);
    expect(renderFigure(seg("Long")).warnings).toEqual([]);
    const bad = renderFigure(seg("dotted"));
    expect(bad.svg).toContain(`stroke-dasharray="${dashArray("short", 1.8, true)!.join(" ")}"`);
    expect(bad.warnings).toHaveLength(1);
  });
  it("[P3] regular 的提醒寫 regular（AI 對得回自己寫的元素）；漸層填色可以用", () => {
    const r = renderFigure({ view: VIEW, elements: [{ type: "regular", sides: 4, center: [0, 0], side: 2, style: { color: "bluee-6", dashed: "dotted" } } as never] });
    expect(r.warnings).toHaveLength(2);
    for (const w of r.warnings) expect(w).toContain("（regular）");
    const g = renderFigure({ view: VIEW, elements: [{ type: "regular", sides: 6, center: [0, 0], radius: 1, style: { fill: { type: "linear", colors: ["blue-1", "blue-5"] } } } as never] });
    expect(g.warnings).toEqual([]);
    expect(g.svg).toContain("linearGradient");
  });
  it("[P3] 頂點名稱和點、3D 點重複時提醒（不用這個名稱）；center 找不到時提醒", () => {
    const dup = renderFigure({ view: VIEW, elements: [{ type: "point", at: [2, 2], name: "A" }, { type: "regular", sides: 3, center: [0, 0], radius: 1, names: ["A", "B", "C"] } as never] });
    expect(dup.warnings.join("\n")).toMatch(/「A」已經用過/);
    const dup3 = renderFigure({ elements: [{ type: "point3d", at: [1, 1, 1], name: "A" }, { type: "regular", sides: 3, center: [0, 0], radius: 1, names: ["A"] } as never] });
    expect(dup3.warnings.join("\n")).toMatch(/「A」已經用過/);
    const lost = renderFigure({ view: VIEW, elements: [{ type: "regular", sides: 3, center: "O", radius: 1 } as never] });
    expect(lost.warnings.join("\n")).toMatch(/找不到中心/);
  });
  it("[P3] 三點共線的三角形：直角、等腰不改（原本會讓兩個頂點重疊）", () => {
    const flat = [
      { x: 0, y: 0 },
      { x: 30, y: 0 },
      { x: 100, y: 0 },
    ];
    expect(rightAngle(flat)).toEqual(flat);
    expect(isosceles(flat)).toEqual(flat);
    const o = new WbPoly(flat, { closed: true, shapeKind: "triangle" });
    expect(regularize(o, "right")).toBe(false);
    expect(regularize(o, "isosceles")).toBe(false);
  });
});

describe("第 1 輪複查：圖案視窗、手寫草稿", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });
  const LT = { originX: "left" as const, originY: "top" as const };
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
  function pickWidth(w: number) {
    const s = document.querySelector<HTMLSelectElement>('select[aria-label="線寬"]')!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(s, String(w));
    s.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const shiftKey = (type: "keydown" | "keyup", held: boolean) => act(async () => void window.dispatchEvent(new KeyboardEvent(type, { key: "Shift", shiftKey: held, bubbles: true })));

  it("[P2] 多選兩個矩形改線寬：每一個的中心都不動", async () => {
    await mount("figure");
    const c = dev().figureCanvas;
    const a = new Rect({ ...LT, left: 50, top: 50, width: 100, height: 60, stroke: "#000", strokeWidth: 3, fill: "transparent" });
    const b = new Rect({ ...LT, left: 300, top: 200, width: 80, height: 80, stroke: "#000", strokeWidth: 3, fill: "transparent" });
    const before = [a.getCenterPoint(), b.getCenterPoint()];
    await act(async () => {
      c.add(a, b);
      const sel = new ActiveSelection([a, b], { canvas: c });
      c.setActiveObject(sel);
      c.fire("selection:created", { selected: [a, b] } as never);
    });
    await flush();
    await act(async () => pickWidth(12));
    expect([a.strokeWidth, b.strokeWidth]).toEqual([12, 12]);
    await act(async () => void c.discardActiveObject());
    [a, b].forEach((o, i) => {
      close(o.getCenterPoint().x, before[i].x);
      close(o.getCenterPoint().y, before[i].y);
    });
  });
  it("[P3] 兩個 Shift 都按著、放開一個：還是畫正的；放開最後一個才不受限", async () => {
    await mount("figure");
    const c = dev().figureCanvas;
    const plain = new MouseEvent("mousemove");
    const drag = async (release: boolean) => {
      await act(async () => button("▭ 矩形")!.click());
      await act(async () => {
        c.fire("mouse:down", { e: plain, scenePoint: new Point(100, 100) } as never);
        c.fire("mouse:move", { e: plain, scenePoint: new Point(220, 140) } as never);
      });
      await shiftKey("keydown", true);
      await shiftKey("keyup", !release); // release：放開的是最後一個 Shift
      await act(async () => void c.fire("mouse:up", { e: plain, scenePoint: new Point(220, 140) } as never));
      const r = c.getObjects().at(-1) as Rect;
      return [r.width, r.height];
    };
    expect(await drag(false)).toEqual([120, 120]);
    expect(await drag(true)).toEqual([120, 40]);
  });
  it("手寫草稿：拉到一半按下 Shift → 立刻變正（不用再動滑鼠）", async () => {
    await mount("sketch");
    await act(async () => button("◯ 圓")!.click());
    const el = dev().sketchCanvas.upperCanvasEl;
    const ev = (type: string, x: number, y: number, shift = false) => new MouseEvent(type, { clientX: x, clientY: y, button: 0, buttons: 1, bubbles: true, cancelable: true, shiftKey: shift });
    await act(async () => void el.dispatchEvent(ev("mousedown", 100, 100)));
    await act(async () => void document.dispatchEvent(ev("mousemove", 220, 150)));
    await shiftKey("keydown", true);
    await shiftKey("keyup", true); // 兩個 Shift 都按著、放開一個：還是按著
    await act(async () => void document.dispatchEvent(ev("mouseup", 220, 150, true)));
    await flush();
    const e = dev().sketchCanvas.getActiveObject() as Ellipse;
    expect(e).toBeInstanceOf(Ellipse);
    expect(e.rx).toBe(e.ry);
  });
  it("本來就是正方形再按「□ 變正方形」：不多記一個復原步驟（按一次 ↶ 就回到長方形）", async () => {
    await mount("figure");
    const c = dev().figureCanvas;
    const r = new Rect({ ...LT, left: 50, top: 50, width: 100, height: 60, stroke: "#1f2937", strokeWidth: 3, fill: "transparent" });
    await act(async () => {
      c.add(r);
      c.setActiveObject(r);
      c.fire("selection:created", { selected: [r] } as never);
    });
    await flush();
    await act(async () => button("□ 變正方形")!.click());
    await act(async () => button("□ 變正方形")!.click());
    await act(async () => button("↶ 復原")!.click());
    await flush();
    const back = c.getObjects()[0] as Rect;
    expect([back.width, back.height]).toEqual([100, 60]);
  });
  it("關掉視窗時 Shift 的鍵盤監聽都拿掉（圖案視窗、手寫草稿）", async () => {
    for (const which of ["figure", "sketch"] as const) {
      const add = vi.spyOn(window, "addEventListener");
      const rem = vi.spyOn(window, "removeEventListener");
      await mount(which);
      act(() => root!.unmount());
      root = null;
      const calls = (m: { mock: { calls: unknown[][] } }) => m.mock.calls as Array<[string, unknown]>;
      const keyups = calls(add).filter((k) => k[0] === "keyup").map((k) => k[1]);
      expect(keyups.length, which).toBeGreaterThan(0);
      for (const fn of keyups) expect(calls(rem).some((k) => k[0] === "keyup" && k[1] === fn), which).toBe(true);
      add.mockRestore();
      rem.mockRestore();
    }
  });
});

describe("另一個 AI 複查（2026-11-29）", () => {
  it("[P3] 多邊形刪到剩三個頂點：和三角形一樣有「正三角形」「直角」「等腰」（照頂點數，不照當初用哪個工具畫）", () => {
    const o = new WbPoly(
      [
        { x: 0, y: 0 },
        { x: 100, y: 10 },
        { x: 90, y: 80 },
        { x: -10, y: 70 },
      ],
      { closed: true, shapeKind: "loop" },
    );
    makePolyActions((fn) => fn(o)).removePoint(); // 實際的刪點：剩三個頂點
    expect(o.points).toHaveLength(3);
    expect(regularActions(o)).toEqual(["equilateral", "right", "isosceles"]);
    expect(regularize(o, "right")).toBe(true);
    const p = canvasPts(o);
    expect(Math.min(...[0, 1, 2].map((i) => Math.abs(angleAt(p, i) - 90)))).toBeLessThan(1e-6);
  });
  it("[P3] AI 的正多邊形可以用 3D 點的名稱當中心（和圓一樣用投影的位置）", () => {
    const named = renderFigure({ elements: [{ type: "point3d", at: [1, 2, 1], name: "O" }, { type: "regular", sides: 4, center: "O", radius: 1 } as never] });
    expect(named.warnings).toEqual([]);
    expect(named.visibleBodies).toContain(1);
    const plain = renderFigure({ elements: [{ type: "point3d", at: [1, 2, 1], name: "O" }, { type: "regular", sides: 4, center: project3([1, 2, 1]), radius: 1 } as never] });
    expect(named.svg).toBe(plain.svg);
  });
});

describe("另一個 AI 第 2 次複查（2026-11-29）", () => {
  const tri3 = [
    { x: 0, y: 0 },
    { x: 100, y: 10 },
    { x: 40, y: 80 },
  ];
  it("[P3] 三個點但有曲線邊（三點的曲環、把一邊改成曲線的三角形）：沒有直角、等腰（輪廓看不出直角），照多邊形「變正多邊形」", () => {
    const loop = new WbPoly(tri3, { closed: true, shapeKind: "loop", segs: ["curve", "curve", "curve"] });
    expect(regularActions(loop)).toEqual(["polygon"]);
    const bent = new WbPoly(tri3, { closed: true, shapeKind: "triangle", segs: ["line", "curve", "line"] });
    expect(regularActions(bent)).toEqual(["polygon"]);
    expect(regularize(bent, "right")).toBe(false);
    expect(regularize(bent, "polygon")).toBe(true);
    const s = sides(canvasPts(bent));
    close(s[0], s[1], 1e-6);
    close(s[1], s[2], 1e-6);
    expect(bent.segs).toEqual(["line", "curve", "line"]);
  });
  it("三邊都是直線的三角形（三角形工具、刪到三個點的多邊形）照舊有正三角形、直角、等腰", () => {
    expect(regularActions(new WbPoly(tri3, { closed: true, shapeKind: "triangle" }))).toEqual(["equilateral", "right", "isosceles"]);
    expect(regularActions(new WbPoly(tri3, { closed: true, shapeKind: "loop" }))).toEqual(["equilateral", "right", "isosceles"]);
  });
});
