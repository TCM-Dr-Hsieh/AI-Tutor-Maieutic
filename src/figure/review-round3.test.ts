// @vitest-environment jsdom
/**
 * 混合圖形與 SVG 動畫：第 3 輪審查（docs/review/mixed-shapes.md §12）
 * 1. 點數變了之後（加點、刪點、兩點的線改成曲線），把手的位置跟著新的一組把手重算（重畫、找把手不會報錯）
 * 2. 按兩下的第一下點到小方塊（切換之後小方塊移走了），第二下也不加點
 * 3. style.opacity 是整個元素一組：線身和箭頭重疊的地方不會比較深，標籤也一起淡出
 */
import { describe, expect, it } from "vitest";
import { Canvas } from "fabric";
import { justClickedSegHandle, segHandleAt, setPath, toggleSegment, WbPoly } from "./shapes";
import { deleteActiveNode, editPointAt, makePolyActions } from "./polyEdit";
import { segMidpoint } from "./curves";
import { renderFigure } from "./dsl";
import { renderAnimatedFigure } from "./animate";

const SQ = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 100 },
  { x: 0, y: 100 },
];

/** 放到畫布上、選取（Fabric 只在有畫布時算把手的位置） */
function onCanvas(o: WbPoly): WbPoly {
  const c = new Canvas(document.createElement("canvas"), { width: 400, height: 300 });
  c.add(o);
  c.setActiveObject(o);
  return o;
}

/** 把手的位置（oCoords）和目前這一組把手一一對應；畫把手、找把手不會出錯 */
function expectHandlesInSync(o: WbPoly) {
  expect(Object.keys(o.oCoords).sort()).toEqual(Object.keys(o.controls).sort());
  for (const k of Object.keys(o.controls)) {
    expect(Number.isFinite(o.oCoords[k].x)).toBe(true);
    expect(Number.isFinite(o.oCoords[k].y)).toBe(true);
  }
  const noop = () => {};
  const ctx = new Proxy({}, { get: () => noop, set: () => true }) as unknown as CanvasRenderingContext2D;
  expect(() => o.drawControls(ctx)).not.toThrow();
  // 找把手：最後一個把手的位置（Fabric 從後面找，重疊時是它）
  const key = Object.keys(o.controls).at(-1)!;
  expect(() => o.findControl(o.oCoords[key])).not.toThrow();
  expect(o.findControl(o.oCoords[key])?.key).toBe(key);
}

/** points 座標 → 畫布座標（沒有移動、縮放時） */
const sceneOf = (o: WbPoly, p: { x: number; y: number }) => {
  const c = o.getCenterPoint();
  return { x: p.x - o.pathOffset.x + c.x, y: p.y - o.pathOffset.y + c.y };
};

describe("1. 點數變了之後把手和位置一致", () => {
  it("按兩下加點、Delete 刪點、＋點、－點之後", () => {
    const o = onCanvas(new WbPoly(SQ, { closed: true }));
    expectHandlesInSync(o);
    editPointAt(o, sceneOf(o, { x: 100, y: 25 })); // 在右邊那一段上加點
    expect(o.points).toHaveLength(5);
    expectHandlesInSync(o);
    o.activeNode = 4;
    deleteActiveNode(o);
    expect(o.points).toHaveLength(4);
    expectHandlesInSync(o);
    const actions = makePolyActions((fn) => fn(o));
    actions.addPoint();
    expectHandlesInSync(o);
    o.activeNode = -1;
    actions.removePoint();
    expectHandlesInSync(o);
  });

  it("兩點的線點小方塊改成曲線（中間自動加點）之後", () => {
    const line = onCanvas(new WbPoly([{ x: 0, y: 0 }, { x: 200, y: 0 }]));
    toggleSegment(line, 0);
    expect(line.points).toHaveLength(3);
    expectHandlesInSync(line);
    // 直接換路徑（點變少）也一樣
    setPath(line, { ...line.pathModel(), points: line.points.slice(0, 2), segs: ["line"], joins: ["auto", "auto"] });
    expectHandlesInSync(line);
    // 切換「旋轉／縮放」也一樣
    makePolyActions((fn) => fn(line)).toggleBox();
    expectHandlesInSync(line);
  });
});

describe("2. 按兩下的第一下點到小方塊", () => {
  it("100×100 的多邊形：第一下把直段改成曲線、小方塊移走，第二下落在曲線旁邊也不加點", () => {
    const o = new WbPoly(SQ, { closed: true });
    const at = sceneOf(o, segMidpoint(o.pathModel(), 0)!); // 上邊的小方塊
    // 第一下：點小方塊（Fabric 放開時呼叫小方塊的 mouseUpHandler）
    o.controls.s0.mouseUpHandler!({} as never, { target: o, ex: at.x, ey: at.y } as never, at.x, at.y);
    expect(o.segs[0]).toBe("curve");
    expect(segHandleAt(o, at)).toBe(-1); // 小方塊已經移到曲線中間
    // 這個位置確實在曲線加點的範圍內（不是剛點過小方塊的話會加點）
    const probe = new WbPoly(SQ, { closed: true, segs: ["curve"] });
    editPointAt(probe, sceneOf(probe, { x: 50, y: 0 }));
    expect(probe.points).toHaveLength(5);
    // 第二下（系統的按兩下事件）
    expect(editPointAt(o, at)).toBe(true);
    expect(o.points).toHaveLength(4);
  });

  it("只有剛點過、而且位置差不多時才算：過了一會兒或點在別的地方照常加點", () => {
    const o = new WbPoly(SQ, { closed: true });
    o.segClick = { x: 10, y: 10, t: 1000 };
    expect(justClickedSegHandle(o, { x: 12, y: 13 }, 1400)).toBe(true);
    expect(justClickedSegHandle(o, { x: 12, y: 13 }, 1700)).toBe(false); // 超過 600 毫秒
    expect(justClickedSegHandle(o, { x: 30, y: 10 }, 1400)).toBe(false); // 離太遠
    expect(justClickedSegHandle(new WbPoly(SQ, { closed: true }), { x: 10, y: 10 })).toBe(false);
    // 過了一會兒在線上按兩下：照常加點
    const p = new WbPoly(SQ, { closed: true });
    const q = sceneOf(p, { x: 100, y: 25 });
    p.segClick = { x: q.x, y: q.y, t: Date.now() - 2000 };
    editPointAt(p, q);
    expect(p.points).toHaveLength(5);
    // 拖動過的不算點小方塊
    const r = new WbPoly(SQ, { closed: true });
    r.controls.s0.mouseUpHandler!({} as never, { target: r, ex: 0, ey: 0 } as never, 30, 0);
    expect(r.segClick).toBeUndefined();
    expect(r.segs[0]).toBe("line");
  });
});

describe("3. 整個元素一起透明", () => {
  const view = { xMin: -5, xMax: 5, yMin: -5, yMax: 5 };

  it("混合線：線身、箭頭在同一個 opacity 群組（各自沒有 opacity），標籤也在 opacity 群組裡", () => {
    const svg = renderFigure({ view, elements: [{ type: "polyline", points: [[-3, 0], [0, 2], [3, 0]], curve: true, arrow: "end", label: "水流", style: { opacity: 0.5 } }] }).svg;
    const groups = [...svg.matchAll(/<g opacity="0.5">([\s\S]*?)<\/g>/g)].map((m) => m[1]);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatch(/<path d="M [^"]+" stroke=/);
    expect(groups[0]).toMatch(/stroke="none"\/>/);
    expect(groups[0]).not.toContain("opacity=");
    expect(groups[1]).toContain("水流");
    // 透明度 0：標籤也看不到
    const gone = renderFigure({ view, elements: [{ type: "segment", from: [-3, 0], to: [3, 0], label: "5", style: { opacity: 0 } }] }).svg;
    expect(gone).toMatch(/<g opacity="0">\s*<text [^>]*>5<\/text>\s*<\/g>/);
  });

  it("其他元素（點、圓、文字）也一樣；不等式區域、曲面的 opacity 是填色的透明度，不另外包", () => {
    const svg = renderFigure({
      view,
      elements: [
        { type: "point", at: [1, 1], label: "A", style: { opacity: 0.4 } },
        { type: "circle", center: [0, 0], radius: 1, style: { fill: "blue-2", opacity: 0.4 } },
        { type: "text", at: [0, 3], text: "說明", style: { opacity: 0.4 } },
        { type: "inequality", exprs: ["y<x"], style: { opacity: 0.4 } },
      ],
    }).svg;
    // 只包有內容的部分（第 4 輪）：點有圖形和標籤兩組、圓只有圖形、文字只有標籤
    expect((svg.match(/<g opacity="0.4">/g) ?? []).length).toBe(4);
    expect(svg).not.toMatch(/<g opacity="0.4">\s*<\/g>/);
    expect(svg).toMatch(/<g opacity="0.4">\s*<circle /);
    expect(svg).toMatch(/<g opacity="0.4">\s*<ellipse [^>]*fill="#bfdbfe"\/>\s*<\/g>/);
    expect(svg).toMatch(/<g opacity="0.4" clip-path="url\(#plot-clip\)">/); // 不等式區域照舊
  });

  it("動畫：opacity 寫成 t 的式子時，那一組的 opacity 跟著補間（不會整張逐格播放）", () => {
    const r = renderAnimatedFigure({
      animation: { duration: 2 },
      view,
      elements: [{ type: "polyline", points: [[-3, 0], [0, 2], [3, 0]], arrow: "end", label: "淡出", style: { opacity: "1-t/2" as unknown as number } }],
    });
    expect(r.wholeFlipbook).toBe(false);
    expect(r.svg).toMatch(/<g opacity="1">\s*<animate attributeName="opacity" values="1;[^"]*0"/);
  });
});
