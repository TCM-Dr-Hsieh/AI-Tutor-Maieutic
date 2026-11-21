/**
 * 線、曲線、多邊形（WbPoly）的編輯：圖案視窗（FigureEditor）與手寫草稿（SketchPad）共用，兩邊的操作一樣（SPEC §11.2、§12.6）。
 * - 在線上按兩下加點、在點上按兩下刪點
 * - 選取工具列：增減點、兩端箭頭、直線／曲線／圓弧、旋轉／縮放
 */
import { insertAt, insertOnLongest, nearestSegment, nearestVertex, removeLeastImportant, type CurveMode, type P } from "./curves";
import { POINT_LIMITS, prepareObject, setPoints, toPolyPlane, WbPoly } from "./shapes";
import type { PolyActions, SelectionInfo } from "./SelectionBar";

/** 選取工具列要顯示的圖形資訊 */
export function polyInfo(o: WbPoly): NonNullable<SelectionInfo["poly"]> {
  return { kind: o.shapeKind, closed: o.closed, curve: o.curve, arrowStart: o.arrowStart, arrowEnd: o.arrowEnd, boxMode: o.boxMode, points: o.points.length };
}

/**
 * 按兩下（畫布座標）：在點上刪點、在線上加點。開放的線兩端不刪；點數不超出 POINT_LIMITS。
 * 三角形、「旋轉／縮放」模式不處理，回傳 false（呼叫端照原本的雙擊處理）。
 */
export function editPointAt(o: WbPoly, scenePoint: P): boolean {
  if (o.boxMode || o.shapeKind === "triangle") return false;
  const local = toPolyPlane(o, scenePoint);
  const tol = 14 / Math.max(0.2, Math.abs(o.scaleX ?? 1));
  const [min, max] = POINT_LIMITS[o.shapeKind];
  const v = nearestVertex(o.points, local, tol);
  const endpoint = !o.closed && (v === 0 || v === o.points.length - 1);
  if (v >= 0 && !endpoint && o.points.length > min) setPoints(o, o.points.filter((_, i) => i !== v));
  else if (v < 0 && o.points.length < max) {
    const seg = nearestSegment(o.points, local, o.closed, tol);
    if (seg >= 0) setPoints(o, insertAt(o.points, seg, local));
  }
  return true;
}

/** 選取工具列的動作；edit 負責拿到目前選取的 WbPoly、改完後重畫與更新工具列 */
export function makePolyActions(edit: (fn: (o: WbPoly) => void) => void): PolyActions {
  return {
    addPoint: () => edit((o) => o.points.length < POINT_LIMITS[o.shapeKind][1] && setPoints(o, insertOnLongest(o.points, o.closed).points)),
    removePoint: () => edit((o) => setPoints(o, removeLeastImportant(o.points, o.closed, POINT_LIMITS[o.shapeKind][0]))),
    toggleArrow: (end: "start" | "end") => edit((o) => o.set(end === "start" ? { arrowStart: !o.arrowStart } : { arrowEnd: !o.arrowEnd })),
    setCurve: (c: CurveMode) => edit((o) => o.set({ curve: c })),
    toggleBox: () =>
      edit((o) => {
        o.boxMode = !o.boxMode;
        prepareObject(o);
      }),
  };
}
