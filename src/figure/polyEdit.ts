// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 線、曲線、三角形、多邊形、曲環（WbPoly）的編輯：圖案視窗（FigureEditor）與手寫草稿（SketchPad）共用，兩邊的操作一樣（SPEC §11.2、§12.6）。
 * - 在線上按兩下加點、在點上按兩下刪點（開放線的兩端不刪）
 * - 點一下節點選取（橘色）：選取工具列可以設尖角／圓順、「＋點」加在它後面、「－點」或 Delete 刪掉它、Esc 取消
 * - 選取工具列：增減點、兩端箭頭、全部直線／全部曲線、圓弧、旋轉／縮放
 * - 每一段中間的小方塊點一下切換直線／曲線（shapes.ts 的把手）
 */
import {
  activeArc,
  insertAfterNode,
  insertNode,
  insertOnLongest,
  joinSettable,
  nearestSegment,
  nearestVertex,
  normalizePath,
  removeLeastImportant,
  removeNode,
  resolvedJoin,
  setAllSegs,
  setJoin,
  type P,
} from "./curves";
import { justClickedSegHandle, POINT_LIMITS, prepareObject, segHandleAt, selectNode, setPath, toPolyPlane, WbPoly } from "./shapes";
import type { PolyActions, PolyInfo } from "./SelectionBar";

/** 選取工具列要顯示的圖形資訊 */
export function polyInfo(o: WbPoly): PolyInfo {
  const path = normalizePath(o.pathModel());
  const n = path.points.length;
  const segs = path.segs.every((s) => s === "line") ? "line" : path.segs.every((s) => s === "curve") ? "curve" : "mixed";
  const i = o.activeNode;
  const node =
    i >= 0 && i < n
      ? { index: i, settable: joinSettable(path, i), join: resolvedJoin(path, i), removable: o.shapeKind !== "triangle" && n > POINT_LIMITS[o.shapeKind][0] }
      : undefined;
  return {
    kind: o.shapeKind,
    closed: o.closed,
    segs,
    arc: !!activeArc(path),
    arcAvailable: !o.closed && n === 3,
    arrowStart: o.arrowStart,
    arrowEnd: o.arrowEnd,
    boxMode: o.boxMode,
    points: n,
    node,
  };
}

/**
 * 按兩下（畫布座標）：在點上刪點、在線上加點（加的點變成選取的點）。開放的線兩端不刪；點數不超出 POINT_LIMITS。
 * 三角形、「旋轉／縮放」模式不處理，回傳 false（呼叫端照原本的雙擊處理）。
 */
export function editPointAt(o: WbPoly, scenePoint: P): boolean {
  if (o.boxMode || o.shapeKind === "triangle") return false;
  // 段中間的小方塊只用來切換直線／曲線：在小方塊上按兩下不加點（第 2 輪審查：按兩下加點留給線上其他位置）
  // 按兩下的第一下點到小方塊（已經切換了那一段，小方塊可能移走了）：第二下也不加點（第 3 輪審查）
  if (segHandleAt(o, scenePoint) >= 0 || justClickedSegHandle(o, scenePoint)) return true;
  const local = toPolyPlane(o, scenePoint);
  const tol = 14 / Math.max(0.2, Math.abs(o.scaleX ?? 1));
  const [min, max] = POINT_LIMITS[o.shapeKind];
  const path = o.pathModel();
  const v = nearestVertex(o.points, local, tol);
  const endpoint = !o.closed && (v === 0 || v === o.points.length - 1);
  if (v >= 0 && !endpoint && o.points.length > min) {
    setPath(o, removeNode(path, v, min));
    o.activeNode = -1;
  } else if (v < 0 && o.points.length < max) {
    const seg = nearestSegment(path, local, tol);
    if (seg >= 0) {
      const r = insertNode(path, seg, local);
      setPath(o, r.path);
      o.activeNode = r.index;
    }
  }
  return true;
}

/**
 * 刪掉選取的節點（Delete 鍵、選取工具列的「－點」）：改選前一個點，連按 Delete 是一個一個刪點，
 * 不會刪到整個圖形（要刪圖形：Esc 取消選取節點，或按 🗑）。
 * 有選取節點時回傳 true（點數不夠刪不掉也算處理過）
 */
export function deleteActiveNode(o: WbPoly): boolean {
  const i = o.activeNode;
  if (i < 0 || i >= o.points.length) return false;
  // 三角形最少、最多都是 3 點：刪不掉
  const before = o.points.length;
  setPath(o, removeNode(o.pathModel(), i, POINT_LIMITS[o.shapeKind][0]));
  const n = o.points.length;
  if (n < before) o.activeNode = o.closed ? (i - 1 + n) % n : Math.max(0, i - 1);
  return true;
}

/** 選取工具列的動作；edit 負責拿到目前選取的 WbPoly、改完後重畫與更新工具列 */
export function makePolyActions(edit: (fn: (o: WbPoly) => void) => void): PolyActions {
  return {
    addPoint: () =>
      edit((o) => {
        if (o.points.length >= POINT_LIMITS[o.shapeKind][1]) return;
        const path = o.pathModel();
        const r = o.activeNode >= 0 ? insertAfterNode(path, o.activeNode) : insertOnLongest(path);
        setPath(o, r.path);
        o.activeNode = r.index;
      }),
    removePoint: () =>
      edit((o) => {
        if (o.activeNode >= 0) deleteActiveNode(o);
        else setPath(o, removeLeastImportant(o.pathModel(), POINT_LIMITS[o.shapeKind][0]));
      }),
    toggleArrow: (end: "start" | "end") => edit((o) => o.set(end === "start" ? { arrowStart: !o.arrowStart } : { arrowEnd: !o.arrowEnd })),
    setAllSegs: (kind) => edit((o) => setPath(o, setAllSegs(o.pathModel(), kind))),
    // 圓弧：打開時每一段也改成曲線（之後加點、不是 3 點時是平滑的曲線，不會突然變成折線）
    toggleArc: () => edit((o) => setPath(o, o.arc ? { ...o.pathModel(), arc: false } : { ...setAllSegs(o.pathModel(), "curve"), arc: true })),
    setJoin: (kind) =>
      edit((o) => {
        if (o.activeNode >= 0 && joinSettable(normalizePath(o.pathModel()), o.activeNode)) setPath(o, setJoin(o.pathModel(), o.activeNode, kind));
      }),
    toggleBox: () =>
      edit((o) => {
        o.boxMode = !o.boxMode;
        o.activeNode = -1;
        prepareObject(o);
      }),
  };
}

/** 取消選取節點（Esc、點到圖形本身、取消選取圖形）；原本有選取時回傳 true */
export function clearActiveNode(o: unknown): boolean {
  if (!(o instanceof WbPoly) || o.activeNode < 0) return false;
  selectNode(o, -1);
  return true;
}
