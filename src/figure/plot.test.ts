import { describe, expect, it } from "vitest";
import { compileFn, contourSegments, equationToZero, joinSegments, makeProjector, parseInequality, regionCells, sampleCurve, surfaceQuads } from "./plot";
import { renderFigure } from "./dsl";

const view = { xMin: -5, xMax: 5, yMin: -5, yMax: 5 };

describe("方程式與不等式", () => {
  it("等號移項；不等式轉成「g > 0 在區域內」，連續不等式拆成兩條", () => {
    expect(equationToZero("x^2+y^2=9")).toBe("(x^2+y^2) - (9)");
    expect(equationToZero("x^2-y")).toBe("x^2-y");
    expect(parseInequality("y > x^2")).toEqual([{ g: "(y) - (x^2)", strict: true, text: "y > x^2" }]);
    expect(parseInequality("x + y ≤ 4")).toEqual([{ g: "(4) - (x + y)", strict: false, text: "x + y <= 4" }]);
    expect(parseInequality("0 < x < 3").map((c) => c.g)).toEqual(["(x) - (0)", "(3) - (x)"]);
    expect(() => parseInequality("x + y")).toThrow("不是不等式");
  });
  it("圓 x^2 + y^2 = 9：曲線上的點到原點的距離都接近 3，而且接成封閉的一條", () => {
    const F = compileFn(equationToZero("x^2+y^2=9"));
    const segs = contourSegments((x, y) => F({ x, y }), view, 80);
    expect(segs.length).toBeGreaterThan(40);
    for (const [a] of segs) expect(Math.abs(Math.hypot(a[0], a[1]) - 3)).toBeLessThan(0.05);
    const lines = joinSegments(segs);
    expect(lines).toHaveLength(1);
  });
  it("不等式區域的面積：x + y <= 4、x >= 0、y >= 0 是面積 8 的三角形", () => {
    const gs = parseInequality("x + y <= 4").concat(parseInequality("x >= 0"), parseInequality("y >= 0")).map((c) => {
      const g = compileFn(c.g);
      return (x: number, y: number) => g({ x, y });
    });
    const { rects, polys } = regionCells(gs, view, 100);
    const area =
      rects.reduce((a, [x0, y0, x1, y1]) => a + (x1 - x0) * (y1 - y0), 0) +
      polys.reduce((a, pg) => a + Math.abs(pg.reduce((s, p, i) => s + p[0] * pg[(i + 1) % pg.length][1] - pg[(i + 1) % pg.length][0] * p[1], 0)) / 2, 0);
    expect(Math.abs(area - 8)).toBeLessThan(0.2);
  });
});

describe("參數式與 3D", () => {
  it("參數式：算不出來的地方斷開", () => {
    const f = compileFn("1/t");
    const pieces = sampleCurve([(t) => t, (t) => f({ t })], -1, 1, 20, 100);
    expect(pieces.length).toBe(2);
  });
  it("投影：預設角度下 x 軸朝左下、y 軸朝右、z 軸朝上；深度越大越靠近", () => {
    const p = makeProjector({ azimuth: 30, elevation: 25 });
    const [xu, xv] = p.project([1, 0, 0]);
    const [yu] = p.project([0, 1, 0]);
    const [zu, zv] = p.project([0, 0, 1]);
    expect(xu).toBeLessThan(0);
    expect(xv).toBeLessThan(0);
    expect(yu).toBeGreaterThan(0);
    expect(Math.abs(zu)).toBeLessThan(1e-9);
    expect(zv).toBeGreaterThan(0);
    expect(p.depth([1, 1, 1])).toBeGreaterThan(p.depth([-1, -1, -1]));
  });
  it("曲面網格：格數、z 的範圍；算不出來的格子略過", () => {
    const f = compileFn("x^2 - y^2");
    const r = surfaceQuads((x, y) => f({ x, y }), [-2, 2], [-2, 2], 10);
    expect(r.quads).toHaveLength(100);
    expect(r.zMin).toBe(-4);
    expect(r.zMax).toBe(4);
    const g = compileFn("sqrt(x)");
    expect(surfaceQuads((x, y) => g({ x, y }), [-1, 1], [0, 1], 4).quads.length).toBe(8);
  });
});

describe("繪圖 DSL 的科學繪圖", () => {
  it("2D：隱函數、不等式（虛線邊界）、參數式、x = g(y)", () => {
    const r = renderFigure({
      view: { xMin: -5, xMax: 5, yMin: -5, yMax: 5 },
      axes: { x: {}, y: {} },
      elements: [
        { type: "implicit", expr: "x^2/4 - y^2 = 1" },
        { type: "inequality", exprs: ["y > x/2", "x + y <= 4"] },
        { type: "parametric", x: "cos(t)", y: "sin(t)", t: [0, 6.28] },
        { type: "xfunction", expr: "y^2 - 3" },
      ],
    });
    expect(r.warnings).toEqual([]);
    // 短虛線的長度跟著線寬（SPEC §11.2.4：線寬 1.8、圓的線頭）
    expect(r.svg).toContain('stroke-dasharray="6.2 7.8"');
    expect(r.svg).toMatch(/<g opacity="0.28"/);
  });
  it("寫錯的式子給清楚的警告，不會整張壞掉", () => {
    const r = renderFigure({ view: { xMin: -1, xMax: 1, yMin: -1, yMax: 1 }, elements: [{ type: "inequality", exprs: ["x + y"] }, { type: "implicit", expr: "x^2 + y^2 = 100" }] });
    expect(r.warnings.join("；")).toContain("不是不等式");
    expect(r.warnings.join("；")).toContain("沒有可畫的部分");
    expect(r.svg).toContain("<svg");
  });
  it("3D：曲面與空間曲線用可旋轉的投影，軸畫在最上面；z 太大時自動壓扁", () => {
    const r = renderFigure({ axes3d: true, view3d: { azimuth: 40, elevation: 20 }, elements: [{ type: "surface", expr: "x^2 + y^2", x: [-3, 3], y: [-3, 3], grid: 8 }, { type: "curve3d", x: "cos(t)", y: "sin(t)", z: "t", t: [0, 6] }] });
    expect(r.warnings).toEqual([]);
    const surfaceAt = r.svg.indexOf("fill-opacity");
    const axisAt = r.svg.lastIndexOf('stroke-width="1.6"');
    expect(surfaceAt).toBeGreaterThan(0);
    expect(axisAt).toBeGreaterThan(surfaceAt);
  });
  it("沒有 view3d 的舊 3D 圖照舊用斜投影", () => {
    const old = renderFigure({ axes3d: { length: 4 }, elements: [{ type: "segment3d", from: [0, 0, 0], to: [4, 0, 0] }] });
    expect(old.warnings).toEqual([]);
    expect(old.svg).toContain("<line");
  });
});
