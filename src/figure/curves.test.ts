import { describe, expect, it } from "vitest";
import {
  arcThrough,
  arrowHead,
  ellipsePoints,
  endDirections,
  initialCurve,
  insertAfterNode,
  insertNode,
  insertOnLongest,
  isoTriangle,
  joinSettable,
  nearestSegment,
  nearestVertex,
  normalizePath,
  pathD,
  pieceAt,
  pieces,
  regularPolygon,
  removeLeastImportant,
  removeNode,
  resolvedJoin,
  segMidpoint,
  setAllSegs,
  setJoin,
  setSeg,
  trimForArrows,
  type JoinKind,
  type MixedPath,
  type P,
  type Piece,
  type SegKind,
} from "./curves";

const close = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
const path = (points: P[], closed: boolean, segs: SegKind[] = [], joins: JoinKind[] = [], arc = false): MixedPath => normalizePath({ points, closed, segs, joins, arc });
const cubic = (pc: Piece) => {
  if (pc.kind !== "cubic") throw new Error(`不是曲線：${pc.kind}`);
  return pc;
};
const cross = (a: P, b: P) => a.x * b.y - a.y * b.x;
const dot = (a: P, b: P) => a.x * b.x + a.y * b.y;
const vec = (from: P, to: P): P => ({ x: to.x - from.x, y: to.y - from.y });

// 正方形（畫布座標，y 向下）：左上、右上、右下、左下
const SQ: P[] = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 100 },
  { x: 0, y: 100 },
];

describe("混合線、混合環：段與節點", () => {
  it("段、節點陣列補齊長度：少的段是直線、少的節點是預設接法，多的截掉", () => {
    const p = path(SQ, true, ["curve"], ["smooth", "corner", "x" as JoinKind]);
    expect(p.segs).toEqual(["curve", "line", "line", "line"]);
    expect(p.joins).toEqual(["smooth", "corner", "auto", "auto"]);
    const open = path(SQ, false, ["curve", "curve", "curve", "curve", "curve"]);
    expect(open.segs).toHaveLength(3);
  });

  it("預設接法：曲接曲是圓順、直接曲是尖角；兩邊都是直線、開放線的兩端一定是尖角", () => {
    const p = path(SQ, true, ["curve", "curve", "line", "line"]);
    expect(resolvedJoin(p, 1)).toBe("smooth"); // 曲 → 曲
    expect(resolvedJoin(p, 2)).toBe("corner"); // 曲 → 直
    expect(resolvedJoin(p, 0)).toBe("corner"); // 直（最後一段）→ 曲
    expect(joinSettable(p, 3)).toBe(false); // 直 → 直
    expect(resolvedJoin(setJoin(p, 3, "smooth"), 3)).toBe("corner"); // 設了也沒有用
    // 設定過的照設定
    expect(resolvedJoin(setJoin(p, 1, "corner"), 1)).toBe("corner");
    expect(resolvedJoin(setJoin(p, 2, "smooth"), 2)).toBe("smooth");
    const open = path(SQ, false, ["curve", "curve", "curve"], ["smooth", "auto", "auto", "smooth"]);
    expect(joinSettable(open, 0)).toBe(false);
    expect(resolvedJoin(open, 0)).toBe("corner");
    expect(resolvedJoin(open, 3)).toBe("corner");
  });

  it("全部是曲線的環：Catmull-Rom，通過每一個點，每個點都平順相接", () => {
    const p = path(SQ, true, ["curve", "curve", "curve", "curve"]);
    const pcs = pieces(p).map(cubic);
    expect(pcs.map((pc) => pc.to)).toEqual([SQ[1], SQ[2], SQ[3], SQ[0]]);
    // 第 0 段的第一個控制點：p1 + (p2 - p0) / 6（p0 是前一個點：左下）
    expect(pcs[0].c1.x).toBeCloseTo(0 + (100 - 0) / 6);
    expect(pcs[0].c1.y).toBeCloseTo(0 + (0 - 100) / 6);
    for (let i = 0; i < 4; i++) {
      const inTan = vec(pcs[i].c2, pcs[i].to);
      const outTan = vec(pcs[(i + 1) % 4].from, pcs[(i + 1) % 4].c1);
      expect(Math.abs(cross(inTan, outTan))).toBeLessThan(1e-6);
      expect(dot(inTan, outTan)).toBeGreaterThan(0);
    }
  });

  it("圓順的直線接曲線：曲線沿著直線的方向出發（跑道）", () => {
    // 跑道的右半：上邊直線 → 右邊半圓（兩段曲線）→ 下邊直線 → 左邊直線
    const pts = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 150, y: 50 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    const p = setJoin(setJoin(path(pts, true, ["line", "curve", "curve", "line", "line"]), 1, "smooth"), 3, "smooth");
    const pcs = pieces(p);
    const out = vec(pts[1], cubic(pcs[1]).c1);
    expect(out.y).toBeCloseTo(0); // 和上邊的直線同方向（往右）
    expect(out.x).toBeGreaterThan(0);
    const arrive = vec(cubic(pcs[2]).c2, pts[3]);
    expect(arrive.y).toBeCloseTo(0); // 進到下邊直線的方向（往左）
    expect(arrive.x).toBeLessThan(0);
    // 預設（尖角）時不會沿著直線
    const corner = cubic(pieces(path(pts, true, ["line", "curve", "curve", "line", "line"]))[1]);
    expect(Math.abs(vec(pts[1], corner.c1).y)).toBeGreaterThan(1);
  });

  it("兩段曲線之間設成尖角：兩邊各自彎（愛心的尖端）", () => {
    const heart = [
      { x: 50, y: 30 }, // 上面凹進去的點
      { x: 90, y: 10 },
      { x: 50, y: 100 }, // 下面的尖端
      { x: 10, y: 10 },
    ];
    const smooth = pieces(path(heart, true, ["curve", "curve", "curve", "curve"])).map(cubic);
    const p = setJoin(setJoin(path(heart, true, ["curve", "curve", "curve", "curve"]), 2, "corner"), 0, "corner");
    const pcs = pieces(p).map(cubic);
    const inTan = vec(pcs[1].c2, pcs[1].to);
    const outTan = vec(pcs[2].from, pcs[2].c1);
    expect(Math.abs(cross(inTan, outTan))).toBeGreaterThan(1); // 有折角
    // 圓順的時候沒有折角
    expect(Math.abs(cross(vec(smooth[1].c2, smooth[1].to), vec(smooth[2].from, smooth[2].c1)))).toBeLessThan(1e-6);
  });

  it("多邊形把一邊改成曲線：兩端都是尖角，會往外鼓（不是看起來還是直的）", () => {
    const p = setSeg(path(SQ, true), 0, "curve");
    const mid = segMidpoint(p, 0)!;
    expect(mid.y).toBeLessThan(-5); // 上邊往上（外面）鼓
    expect(mid.x).toBeCloseTo(50);
    // 其他邊還是直的
    expect(pieces(p).slice(1).every((pc) => pc.kind === "line")).toBe(true);
    // 三角形改一邊也一樣往外鼓
    const tri = setSeg(path(isoTriangle({ left: 0, top: 0, width: 100, height: 80 }), true), 0, "curve");
    const m = segMidpoint(tri, 0)!;
    // 右邊（從頂點到右下）往右外側鼓：在原本那條邊的右邊
    expect(cross(vec({ x: 50, y: 0 }, { x: 100, y: 80 }), vec({ x: 50, y: 0 }, m))).toBeLessThan(0);
  });

  it("D 字：直線接曲線的角是尖角，曲線從角往右彎出去", () => {
    const d = [
      { x: 0, y: 0 },
      { x: 60, y: 50 },
      { x: 0, y: 100 },
    ];
    const p = path(d, true, ["curve", "curve", "line"]);
    expect(resolvedJoin(p, 0)).toBe("corner");
    const first = cubic(pieces(p)[0]);
    expect(first.c1.x).toBeGreaterThan(20); // 往右出發
    expect(first.c1.y).toBeGreaterThan(0); // 沒有先往上翹
  });

  it("開放的曲線：兩端自然地彎、中間的點平順；只有兩點的線改成曲線會自動加一個彎的點", () => {
    const c = path(initialCurve({ x: 0, y: 0 }, { x: 100, y: 0 }), false, ["curve", "curve"]);
    const pcs = pieces(c).map(cubic);
    expect(pcs).toHaveLength(2);
    expect(Math.abs(cross(vec(pcs[0].c2, pcs[0].to), vec(pcs[1].from, pcs[1].c1)))).toBeLessThan(1e-6);
    const two = path([{ x: 0, y: 0 }, { x: 100, y: 0 }], false);
    const bent = setSeg(two, 0, "curve");
    expect(bent.points).toHaveLength(3);
    expect(bent.points[1].y).not.toBe(0);
    expect(bent.segs).toEqual(["curve", "curve"]);
    expect(setAllSegs(two, "curve").points).toHaveLength(3);
    // 改回直線不加點
    expect(setAllSegs(two, "line").points).toHaveLength(2);
  });

  it("編輯動作不改到原本的陣列（Fabric 複製的圖形會共用陣列）", () => {
    const p = path(SQ, true);
    const segs = p.segs;
    const joins = p.joins;
    setSeg(p, 0, "curve");
    setJoin(p, 0, "smooth");
    insertNode(p, 0, { x: 50, y: 0 });
    removeNode(p, 0, 3);
    expect(segs).toEqual(["line", "line", "line", "line"]);
    expect(joins).toEqual(["auto", "auto", "auto", "auto"]);
  });
});

describe("增減點", () => {
  it("在一段上加點：那一段分成兩段、畫法相同，新點用預設接法", () => {
    const p = setJoin(setJoin(path(SQ, true, ["curve", "line", "line", "line"]), 1, "smooth"), 0, "corner");
    const r = insertNode(p, 0, { x: 50, y: -10 });
    expect(r.index).toBe(1);
    expect(r.path.points[1]).toEqual({ x: 50, y: -10 });
    expect(r.path.segs).toEqual(["curve", "curve", "line", "line", "line"]);
    // 新點是預設接法（不是抄前一個點的設定）
    expect(r.path.joins).toEqual(["corner", "auto", "smooth", "auto", "auto"]);
  });

  it("在最長的一段中間加點：點加在畫出來的曲線上（形狀幾乎不變）", () => {
    const p = path([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 10 }], false);
    const r = insertOnLongest(p);
    expect(r.index).toBe(1);
    expect(r.path.points[1]).toEqual({ x: 50, y: 0 });
    // 封閉時也考慮最後一段（回到起點）
    const closedR = insertOnLongest(path([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 100 }], true));
    expect(closedR.path.points[3]).toEqual({ x: 5, y: 50 });
    // 曲線：加在曲線的中間，不是兩點連線的中點
    const loop = path(ellipsePoints(6, { left: 0, top: 0, width: 200, height: 100 }), true, Array(6).fill("curve"));
    const mid = segMidpoint(loop, 0)!;
    const added = insertNode(loop, 0, mid).path;
    expect(added.points[1]).toEqual(mid);
    const chordMid = { x: (loop.points[0].x + loop.points[1].x) / 2, y: (loop.points[0].y + loop.points[1].y) / 2 };
    expect(Math.hypot(mid.x - chordMid.x, mid.y - chordMid.y)).toBeGreaterThan(1);
  });

  it("在選取的點後面加點；開放線的最後一點加在前面那一段", () => {
    const p = path([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 0 }], false);
    expect(insertAfterNode(p, 0).path.points[1]).toEqual({ x: 50, y: 0 });
    const last = insertAfterNode(p, 2);
    expect(last.index).toBe(2);
    expect(last.path.points[2]).toEqual({ x: 150, y: 0 });
  });

  it("刪點：前後兩段合成一段（有曲線就是曲線）、節點一起拿掉；開放線的一端拿掉那一段；不少於最小數量", () => {
    const p = setJoin(path(SQ, true, ["line", "curve", "line", "line"]), 2, "smooth");
    const r = removeNode(p, 1, 3);
    expect(r.points).toEqual([SQ[0], SQ[2], SQ[3]]);
    expect(r.segs).toEqual(["curve", "line", "line"]);
    expect(r.joins).toEqual(["auto", "smooth", "auto"]);
    // 封閉的第 0 點：最後一段和第 0 段合併
    const r0 = removeNode(path(SQ, true, ["curve", "line", "line", "line"]), 0, 3);
    expect(r0.points).toEqual([SQ[1], SQ[2], SQ[3]]);
    expect(r0.segs).toEqual(["line", "line", "curve"]);
    // 開放線的兩端
    const open = path(SQ, false, ["curve", "line", "curve"]);
    expect(removeNode(open, 0, 2).segs).toEqual(["line", "curve"]);
    expect(removeNode(open, 3, 2).segs).toEqual(["curve", "line"]);
    expect(removeNode(path(SQ, true), 0, 4).points).toHaveLength(4);
  });

  it("移除影響最小的點；開放的線不移除兩端；不少於最小數量", () => {
    const line = [
      { x: 0, y: 0 },
      { x: 50, y: 1 },
      { x: 100, y: 0 },
      { x: 150, y: 80 },
    ];
    expect(removeLeastImportant(path(line, false), 2).points).toEqual([line[0], line[2], line[3]]);
    expect(removeLeastImportant(path(line.slice(0, 2), false), 2).points).toHaveLength(2);
    expect(removeLeastImportant(path(SQ, true), 4).points).toHaveLength(4);
  });

  it("找最近的點與段：量到畫出來的曲線（不是兩點連線）", () => {
    const sq = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 10 },
    ];
    expect(nearestVertex(sq, { x: 98, y: 3 }, 10)).toBe(1);
    expect(nearestVertex(sq, { x: 50, y: 50 }, 10)).toBe(-1);
    expect(nearestSegment(path(sq, false), { x: 40, y: 4 }, 10)).toBe(0);
    expect(nearestSegment(path(sq, true), { x: 50, y: 5 }, 2)).toBe(2); // 剛好在回到起點的那一段上
    expect(nearestSegment(path(sq, true), { x: 50, y: 8.5 }, 2)).toBe(-1);
    // 正方形的上邊改成曲線：鼓出去的地方點得到，原本直線的位置點不到
    const bulged = setSeg(path(SQ, true), 0, "curve");
    const mid = segMidpoint(bulged, 0)!;
    expect(nearestSegment(bulged, mid, 3)).toBe(0);
    expect(nearestSegment(bulged, { x: 50, y: 0 }, 3)).toBe(-1);
  });
});

describe("輸出與箭頭", () => {
  it("SVG path：直線、曲線、封閉", () => {
    expect(pathD(path([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], true))).toBe("M 0 0 L 10 0 L 10 10 L 0 0 Z");
    expect(pathD(path([{ x: 0, y: 0 }, { x: 10, y: 0 }], false))).toBe("M 0 0 L 10 0");
    expect(pathD(path(SQ, true, ["curve"]))).toMatch(/^M 0 0 C [-\d. ]+ L 100 100 L 0 100 L 0 0 Z$/);
  });

  it("通過三點的圓弧：圓心到三點距離相同；三點共線時沒有圓弧；只在開放、剛好 3 點時有作用", () => {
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
    expect(pathD(path([a, b, c], false, [], [], true))).toBe("M 0 0 A 50 50 0 0 1 100 0");
    // 經過下方：另一個方向
    expect(pathD(path([a, { x: 50, y: 50 }, c], false, [], [], true))).toBe("M 0 0 A 50 50 0 0 0 100 0");
    // 大於半圓的弧
    expect(pathD(path([{ x: 0, y: 0 }, { x: 50, y: -90 }, { x: 60, y: 10 }], false, [], [], true))).toMatch(/ A [\d.]+ [\d.]+ 0 1 /);
    // 不是 3 點、封閉：照每一段的畫法
    expect(pathD(path([a, c], false, [], [], true))).toBe("M 0 0 L 100 0");
    expect(pieces(path([a, b, c], true, [], [], true)).every((pc) => pc.kind === "line")).toBe(true);
    // 圓弧上的點都在圓上
    const pc = pieces(path([a, b, c], false, [], [], true))[0];
    const q = pieceAt(pc, 0.3);
    expect(Math.hypot(q.x - 50, q.y)).toBeCloseTo(50);
    expect(q.y).toBeLessThan(0);
  });

  it("端點方向：直線沿著第一段、最後一段；曲線沿著切線；圓弧沿著切線", () => {
    const d = endDirections(path([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], false));
    expect(d.start).toEqual({ x: -1, y: 0 });
    expect(d.end).toEqual({ x: 0, y: 1 });
    // 上半圓（從左經過上方到右）：終點的切線朝下
    const arc = endDirections(path([{ x: 0, y: 0 }, { x: 50, y: -50 }, { x: 100, y: 0 }], false, [], [], true));
    expect(close(arc.end.x, 0) && close(arc.end.y, 1)).toBe(true);
    expect(close(arc.start.x, 0) && close(arc.start.y, 1)).toBe(true);
    // 曲線：往上彎出去的曲線，起點的箭頭朝左下（行進方向的反方向）
    const curve = path(initialCurve({ x: 0, y: 0 }, { x: 100, y: 0 }), false, ["curve", "curve"]);
    const cd = endDirections(curve);
    const first = cubic(pieces(curve)[0]);
    const dir = vec(first.from, first.c1);
    expect(cd.start.x * dir.x + cd.start.y * dir.y).toBeLessThan(0);
  });

  it("箭頭尖端在端點；線縮回一點不從尖端露出；圓弧不縮", () => {
    const tri = arrowHead({ x: 100, y: 0 }, { x: 1, y: 0 }, 2);
    expect(tri[0]).toEqual({ x: 100, y: 0 });
    expect(tri[1].x).toBeLessThan(100);
    const trimmed = trimForArrows(path([{ x: 0, y: 0 }, { x: 100, y: 0 }], false), 2, false, true);
    expect(trimmed.points[1].x).toBeLessThan(100);
    expect(trimmed.points[0]).toEqual({ x: 0, y: 0 });
    const arcPath = path([{ x: 0, y: 0 }, { x: 50, y: -50 }, { x: 100, y: 0 }], false, [], [], true);
    expect(trimForArrows(arcPath, 2, true, true)).toBe(arcPath);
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
  it("曲環：點排在框內的橢圓上，第一個點朝上；曲線接近橢圓", () => {
    const pts = ellipsePoints(6, box);
    expect(pts).toHaveLength(6);
    expect(close(pts[0].x, 60) && close(pts[0].y, 20)).toBe(true);
    for (const q of pts) expect(((q.x - 60) / 50) ** 2 + ((q.y - 60) / 40) ** 2).toBeCloseTo(1);
    // 每一段曲線的中間也幾乎在橢圓上（誤差 5% 以內）
    const loop = path(pts, true, Array(6).fill("curve"));
    for (let i = 0; i < 6; i++) {
      const m = segMidpoint(loop, i)!;
      expect(Math.abs(Math.sqrt(((m.x - 60) / 50) ** 2 + ((m.y - 60) / 40) ** 2) - 1)).toBeLessThan(0.05);
    }
  });
  it("拉出來的曲線：中間點往側邊彎", () => {
    const c = initialCurve({ x: 0, y: 0 }, { x: 100, y: 0 });
    expect(c).toHaveLength(3);
    expect(c[1].y).not.toBe(0);
  });
});
