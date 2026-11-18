import { describe, expect, it } from "vitest";
import {
  arcThrough,
  arrowHead,
  endDirections,
  initialCurve,
  insertAt,
  insertOnLongest,
  isoTriangle,
  nearestSegment,
  nearestVertex,
  pathD,
  regularPolygon,
  removeLeastImportant,
  smoothSegments,
  trimForArrows,
} from "./curves";

const close = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

describe("曲線與圓弧", () => {
  it("平滑曲線通過每一個點（貝茲曲線段的終點就是下一個點）", () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 50, y: 40 },
      { x: 100, y: 0 },
      { x: 150, y: 30 },
    ];
    const segs = smoothSegments(pts, false);
    expect(segs.map((s) => s.to)).toEqual(pts.slice(1));
    expect(smoothSegments(pts, true)).toHaveLength(4);
  });
  it("通過三點的圓弧：圓心到三點距離相同；三點共線時沒有圓弧", () => {
    const a = { x: 0, y: 0 };
    const b = { x: 50, y: -50 };
    const c = { x: 100, y: 0 };
    const arc = arcThrough(a, b, c)!;
    expect(close(arc.cx, 50)).toBe(true);
    expect(close(arc.cy, 0)).toBe(true);
    expect(close(arc.r, 50)).toBe(true);
    // 從左邊經過上方（y 為負）到右邊：y 向下的畫布上是順時針（角度遞增）
    expect(arc.ccw).toBe(false);
    expect(arcThrough(a, { x: 50, y: 0 }, c)).toBeNull();
    expect(pathD([a, b, c], "arc", false)).toBe("M 0 0 A 50 50 0 0 1 100 0");
    // 經過下方：另一個方向
    expect(pathD([a, { x: 50, y: 50 }, c], "arc", false)).toBe("M 0 0 A 50 50 0 0 0 100 0");
    // 大於半圓的弧
    expect(pathD([{ x: 0, y: 0 }, { x: 50, y: -90 }, { x: 60, y: 10 }], "arc", false)).toMatch(/ A [\d.]+ [\d.]+ 0 1 /);
  });
  it("直線與封閉多邊形的 path", () => {
    expect(pathD([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], "straight", true)).toBe("M 0 0 L 10 0 L 10 10 Z");
    // 圓弧只在 3 點時有效，其他退回直線
    expect(pathD([{ x: 0, y: 0 }, { x: 10, y: 0 }], "arc", false)).toBe("M 0 0 L 10 0");
  });
});

describe("箭頭", () => {
  it("端點方向：直線沿著第一段、最後一段；圓弧沿著切線", () => {
    const d = endDirections([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], "straight");
    expect(d.start).toEqual({ x: -1, y: 0 });
    expect(d.end).toEqual({ x: 0, y: 1 });
    // 上半圓（從左經過上方到右）：終點的切線朝下
    const arc = endDirections([{ x: 0, y: 0 }, { x: 50, y: -50 }, { x: 100, y: 0 }], "arc");
    expect(close(arc.end.x, 0) && close(arc.end.y, 1)).toBe(true);
    expect(close(arc.start.x, 0) && close(arc.start.y, 1)).toBe(true);
  });
  it("箭頭尖端在端點；線縮回一點不從尖端露出", () => {
    const tri = arrowHead({ x: 100, y: 0 }, { x: 1, y: 0 }, 2);
    expect(tri[0]).toEqual({ x: 100, y: 0 });
    expect(tri[1].x).toBeLessThan(100);
    const trimmed = trimForArrows([{ x: 0, y: 0 }, { x: 100, y: 0 }], "straight", 2, false, true);
    expect(trimmed[1].x).toBeLessThan(100);
    expect(trimmed[0]).toEqual({ x: 0, y: 0 });
  });
});

describe("增減點", () => {
  const sq = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 10 },
  ];
  it("在最長的一段中間加點", () => {
    const r = insertOnLongest(sq, false);
    expect(r.index).toBe(1);
    expect(r.points[1]).toEqual({ x: 50, y: 0 });
    // 封閉時也考慮最後一段（回到起點）
    const closed = insertOnLongest([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 100 }], true);
    expect(closed.points[3]).toEqual({ x: 5, y: 50 });
  });
  it("移除影響最小的點；開放的線不移除兩端；不少於最小數量", () => {
    const line = [
      { x: 0, y: 0 },
      { x: 50, y: 1 },
      { x: 100, y: 0 },
      { x: 150, y: 80 },
    ];
    expect(removeLeastImportant(line, false, 2)).toEqual([line[0], line[2], line[3]]);
    expect(removeLeastImportant(line.slice(0, 2), false, 2)).toHaveLength(2);
    expect(removeLeastImportant([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], true, 4)).toHaveLength(4);
  });
  it("找最近的點與線段；在線段上加點", () => {
    expect(nearestVertex(sq, { x: 98, y: 3 }, 10)).toBe(1);
    expect(nearestVertex(sq, { x: 50, y: 50 }, 10)).toBe(-1);
    expect(nearestSegment(sq, { x: 40, y: 4 }, false, 10)).toBe(0);
    expect(nearestSegment(sq, { x: 50, y: 5 }, true, 2)).toBe(2); // 剛好在回到起點的那一段上
    expect(nearestSegment(sq, { x: 50, y: 8.5 }, true, 2)).toBe(-1);
    expect(insertAt(sq, 0, { x: 40, y: 0 })[1]).toEqual({ x: 40, y: 0 });
  });
});

describe("新圖形", () => {
  const box = { left: 10, top: 20, width: 100, height: 80 };
  it("等腰三角形：頂點在上邊中間", () => {
    expect(isoTriangle(box)).toEqual([
      { x: 60, y: 20 },
      { x: 110, y: 100 },
      { x: 10, y: 100 },
    ]);
  });
  it("正多邊形撐滿框，第一個頂點朝上", () => {
    const pent = regularPolygon(5, box);
    expect(pent).toHaveLength(5);
    expect(close(pent[0].x, 60) && close(pent[0].y, 20)).toBe(true);
    const xs = pent.map((p) => p.x);
    const ys = pent.map((p) => p.y);
    expect(close(Math.min(...xs), 10) && close(Math.max(...xs), 110)).toBe(true);
    expect(close(Math.max(...ys), 100)).toBe(true);
  });
  it("拉出來的曲線：中間點往側邊彎", () => {
    const c = initialCurve({ x: 0, y: 0 }, { x: 100, y: 0 });
    expect(c).toHaveLength(3);
    expect(c[1].y).not.toBe(0);
  });
});
