// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 圖案視窗、手寫草稿的可編輯圖形（SPEC §11.2、§12.6）：線、曲線、三角形、多邊形、曲環都用同一個類別 WbPoly。
 *
 * - 混合線（開放）與混合環（封閉）：每一段各自是直線或曲線，每個節點各自是尖角或圓順（幾何在 curves.ts）。
 *   工具列的「線／曲線」「多邊形／曲環」只是起始的樣子（全部直、全部曲），畫好後每一段都可以改。
 *   三角形固定 3 個點，但每一邊也可以改直或曲、每個角也可以設尖角或圓順。
 * - 選取時顯示每個節點的把手（拖曳改形狀；點一下、沒有拖動是選取這個節點，變成橘色）
 *   和每一段中間的小方塊（點一下在直線、曲線之間切換；那一段太短時不顯示）。
 *   「⤢ 旋轉／縮放」切換回一般外框（boxMode）。
 * - 兩端箭頭分開設定；匯出 SVG 時線與箭頭包在同一個 <g>，圖檔與白板看到的一樣。
 * - 長方形用 Fabric 的 Rect，多一個「斜度」把手（skewX）變成平行四邊形，拖回中間自動對齊。
 */
import { Control, Point, Polyline, Rect, classRegistry, controlsUtils, util, type FabricObject, type TPointerEvent, type Transform } from "fabric";
import {
  activeArc,
  arrowHead,
  endDirections,
  normalizePath,
  pathD,
  pieces,
  samplePiece,
  segCount,
  segMidpoint,
  setSeg,
  trimForArrows,
  tracePath,
  type JoinKind,
  type MixedPath,
  type P,
  type SegKind,
} from "./curves";

/** line：混合線（開放）；loop：混合環（封閉，多邊形、曲環）；triangle：三角形（固定 3 點） */
export type ShapeKind = "line" | "loop" | "triangle";

/** 每種圖形最少、最多幾個點 */
export const POINT_LIMITS: Record<ShapeKind, [number, number]> = { line: [2, 50], loop: [3, 50], triangle: [3, 3] };

const BLUE = "#2f5bd3";
/** 選取中的節點 */
export const NODE_ACTIVE_COLOR = "#f97316";
const CONTROL_STYLE = { cornerColor: BLUE, cornerStrokeColor: "#ffffff", cornerStyle: "circle" as const, cornerSize: 12, touchCornerSize: 28, transparentCorners: false };
/** 按下到放開移動不超過這個距離（畫布單位）算「點一下」 */
const CLICK_SLOP = 3;
/** 一段在畫布上短於這個長度時，不顯示中間的小方塊（不會和節點擠在一起） */
const SEG_HANDLE_MIN = 40;
/** 小方塊的範圍（畫面單位，方塊 14×14 再寬一點）：在這裡按兩下不加點 */
const SEG_HANDLE_HIT = 9;

export class WbPoly extends Polyline {
  static type = "WbPoly";
  static customProperties = ["closed", "segs", "joins", "arc", "arrowStart", "arrowEnd", "shapeKind", "boxMode"];

  declare closed: boolean;
  declare segs: SegKind[];
  declare joins: JoinKind[];
  declare arc: boolean;
  declare arrowStart: boolean;
  declare arrowEnd: boolean;
  declare shapeKind: ShapeKind;
  declare boxMode: boolean;
  /** 選取中的節點（-1：沒有）。只在編輯時用，不存檔 */
  declare activeNode: number;
  /** 最近一次點小方塊切換段的位置與時間（畫布座標、毫秒）：按兩下的第一下點到小方塊時，第二下不加點。不存檔 */
  declare segClick?: { x: number; y: number; t: number };

  constructor(points: P[] = [], options: Record<string, unknown> = {}) {
    super(points, { objectCaching: false, strokeLineCap: "round", strokeLineJoin: "round", ...options });
    this.closed ??= false;
    this.arc ??= false;
    this.arrowStart ??= false;
    this.arrowEnd ??= false;
    this.shapeKind ??= this.closed ? "loop" : "line";
    this.boxMode ??= false;
    this.activeNode = -1;
    // 段、節點陣列和點數對齊（新陣列：Fabric 複製圖形時會共用傳進來的陣列）
    const p = normalizePath({ points: this.points, closed: this.closed, segs: this.segs ?? [], joins: this.joins ?? [], arc: this.arc });
    this.segs = p.segs;
    this.joins = p.joins;
    this.objectCaching = false; // 曲線、圓弧可能超出點的外框，不要被快取裁掉
    applyEditMode(this);
  }

  protected isOpen(): boolean {
    return !this.closed;
  }

  /**
   * 外框（width、height、pathOffset）包含畫出來的曲線，不只節點：曲線鼓出去的地方也點得到（按兩下加點、選取），
   * 選取框也框得到（第 4 輪審查）。Fabric 建立圖形時（setOptions 之後）、改點之後（setDimensions）都會呼叫這裡
   */
  _calcDimensions(options?: Parameters<Polyline["_calcDimensions"]>[0]): ReturnType<Polyline["_calcDimensions"]> {
    const dim = super._calcDimensions(options);
    if (!this.points || this.points.length < 2) return dim;
    const pcs = pieces({ points: this.points, closed: !!this.closed, segs: this.segs ?? [], joins: this.joins ?? [], arc: !!this.arc });
    let [left, top, right, bottom] = [dim.left, dim.top, dim.left + dim.width, dim.top + dim.height];
    for (const pc of pcs) {
      if (pc.kind === "line") continue;
      for (const q of samplePiece(pc, 32)) {
        left = Math.min(left, q.x);
        top = Math.min(top, q.y);
        right = Math.max(right, q.x);
        bottom = Math.max(bottom, q.y);
      }
    }
    if (left === dim.left && top === dim.top && right === dim.left + dim.width && bottom === dim.top + dim.height) return dim;
    const width = right - left;
    const height = bottom - top;
    return { ...dim, left, top, width, height, pathOffset: new Point(left + width / 2, top + height / 2) };
  }

  /** 路徑（points 的座標：Fabric Polyline 存的座標） */
  pathModel(): MixedPath {
    return { points: this.points, closed: this.closed, segs: this.segs, joins: this.joins, arc: this.arc };
  }

  /** 路徑（相對於中心：繪製與匯出用的座標） */
  localPath(): MixedPath {
    const { x, y } = this.pathOffset;
    return { ...this.pathModel(), points: this.points.map((p) => ({ x: p.x - x, y: p.y - y })) };
  }

  _render(ctx: CanvasRenderingContext2D): void {
    const path = this.localPath();
    if (path.points.length < 2) return;
    const sw = this.strokeWidth ?? 2;
    const open = !this.closed;
    ctx.beginPath();
    tracePath(ctx, open ? trimForArrows(path, sw, this.arrowStart, this.arrowEnd) : path);
    this._renderPaintInOrder(ctx);
    if (open && (this.arrowStart || this.arrowEnd)) {
      ctx.save();
      ctx.fillStyle = (this.stroke as string) || "#1f2937";
      for (const tri of this.arrowHeads(path, sw)) {
        ctx.beginPath();
        ctx.moveTo(tri[0].x, tri[0].y);
        ctx.lineTo(tri[1].x, tri[1].y);
        ctx.lineTo(tri[2].x, tri[2].y);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
  }

  private arrowHeads(path: MixedPath, sw: number): P[][] {
    const dirs = endDirections(path);
    const pts = path.points;
    const out: P[][] = [];
    if (this.arrowStart) out.push(arrowHead(pts[0], dirs.start, sw));
    if (this.arrowEnd) out.push(arrowHead(pts[pts.length - 1], dirs.end, sw));
    return out;
  }

  _toSVG(): string[] {
    const path = this.localPath();
    const sw = this.strokeWidth ?? 2;
    const open = !this.closed;
    const drawn = open ? trimForArrows(path, sw, this.arrowStart, this.arrowEnd) : path;
    const out = [`<g `, "COMMON_PARTS", `>\n<path d="${pathD(drawn)}" />\n`];
    if (open && (this.arrowStart || this.arrowEnd)) {
      const color = (this.stroke as string) || "#1f2937";
      for (const tri of this.arrowHeads(path, sw)) {
        const pts = tri.map((p) => `${Math.round(p.x * 100) / 100},${Math.round(p.y * 100) / 100}`);
        out.push(`<polygon points="${pts.join(" ")}" fill="${color}" stroke="none" />\n`);
      }
    }
    out.push("</g>\n");
    return out;
  }
}
classRegistry.setClass(WbPoly);

// ---------------------------------------------------------------------------
// 把手：節點（拖曳、點一下選取）與每一段中間的小方塊（點一下切換直線／曲線）
// ---------------------------------------------------------------------------

/** Fabric 的拖曳狀態，加上「已經開始拖曳節點」（移動超過門檻之後） */
type DragTransform = Transform & { wbDragging?: boolean };

/** 點一下（按下到放開幾乎沒有移動）：拖曳過的不算 */
function isClick(transform: Transform | null | undefined, x: number, y: number): boolean {
  return !!transform && Math.hypot(x - transform.ex, y - transform.ey) <= CLICK_SLOP;
}

/** 通知畫面：選取的節點變了（選取工具列要換按鈕）。不是修改，不記復原 */
export const NODE_EVENT = "wb:node";

/** 選取（或取消選取，i = -1）節點 */
export function selectNode(o: WbPoly, i: number): void {
  o.activeNode = i;
  o.canvas?.fire(NODE_EVENT as never, { target: o } as never);
  o.canvas?.requestRenderAll();
}

/** points 座標上的一點 → 畫面（viewport）座標 */
function toViewport(o: WbPoly, p: P): Point {
  return new Point(p.x - o.pathOffset.x, p.y - o.pathOffset.y).transform(util.multiplyTransformMatrices(o.getViewportTransform(), o.calcTransformMatrix()));
}

function vertexControls(o: WbPoly): Record<string, Control> {
  const controls = controlsUtils.createPolyControls(o, { cursorStyle: "pointer", sizeX: 14, sizeY: 14, touchSizeX: 30, touchSizeY: 30 });
  for (const [key, c] of Object.entries(controls)) {
    const i = Number(key.slice(1));
    // 移動超過 3 單位才開始拖曳：點一下（手會微微動）只選取節點，不改形狀、不記復原（第 2 輪審查）。
    // 開始拖曳後照 Fabric 原本的做法，節點跟著指標
    const move = c.actionHandler;
    c.actionHandler = (e, transform, x, y) => {
      const t = transform as DragTransform;
      if (!t.wbDragging) {
        if (isClick(t, x, y)) return false;
        t.wbDragging = true;
      }
      return move(e, transform, x, y);
    };
    c.mouseUpHandler = (_e, transform, x, y) => {
      const target = transform?.target;
      if (!(target instanceof WbPoly) || (transform as DragTransform).wbDragging || !isClick(transform, x, y)) return false;
      selectNode(target, i);
      return true;
    };
    c.render = function (this: Control, ctx, left, top, styleOverride, obj) {
      const on = obj instanceof WbPoly && obj.activeNode === i;
      controlsUtils.renderCircleControl.call(this, ctx, left, top, on ? { ...styleOverride, cornerColor: NODE_ACTIVE_COLOR, cornerSize: 16 } : (styleOverride ?? {}), obj);
    };
  }
  return controls;
}

/** 這一段的小方塊要不要顯示：圓弧模式不顯示、那一段在畫布上太短不顯示 */
export function segHandleVisible(o: WbPoly, i: number): boolean {
  const path = o.pathModel();
  if (activeArc(path) || i >= segCount(path.points.length, path.closed)) return false;
  const a = toViewport(o, path.points[i]);
  const b = toViewport(o, path.points[(i + 1) % path.points.length]);
  return Math.hypot(b.x - a.x, b.y - a.y) >= SEG_HANDLE_MIN;
}

/** 畫布座標上的 p 在哪一段的小方塊上（只算看得到的）；不在任何小方塊上回傳 -1 */
export function segHandleAt(o: WbPoly, p: P): number {
  const path = o.pathModel();
  const q = util.transformPoint(new Point(p.x, p.y), o.getViewportTransform());
  for (let i = 0; i < segCount(path.points.length, path.closed); i++) {
    if (!segHandleVisible(o, i)) continue;
    const m = toViewport(o, segMidpoint(path, i) ?? path.points[0]);
    if (Math.hypot(m.x - q.x, m.y - q.y) <= SEG_HANDLE_HIT) return i;
  }
  return -1;
}

/** 系統按兩下的間隔大約 500 毫秒，多留一點 */
const DOUBLE_CLICK_MS = 600;

/**
 * 這次按兩下的第一下是不是點在小方塊上（剛切換過段，位置差不多）：第一下把直線改成曲線時小方塊會跟著移到曲線中間，
 * 第二下已經點不到小方塊、卻落在曲線旁邊，不能因此加點（第 3 輪審查）
 */
export function justClickedSegHandle(o: WbPoly, p: P, now = Date.now()): boolean {
  const c = o.segClick;
  return !!c && now - c.t <= DOUBLE_CLICK_MS && Math.hypot(c.x - p.x, c.y - p.y) <= 8;
}

/** 把第 i 段在直線、曲線之間切換（只有兩點的線改成曲線時，中間會自動加一個彎的點） */
export function toggleSegment(o: WbPoly, i: number): void {
  const path = o.pathModel();
  setPath(o, setSeg(path, i, path.segs[i] === "curve" ? "line" : "curve"));
}

function renderSegHandle(ctx: CanvasRenderingContext2D, left: number, top: number, kind: SegKind | undefined): void {
  const s = 6;
  ctx.save();
  ctx.translate(left, top);
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = BLUE;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.rect(-s, -s, 2 * s, 2 * s);
  ctx.fill();
  ctx.stroke();
  // 小方塊裡畫出目前的畫法：斜線（直線）或弧線（曲線）
  ctx.lineWidth = 1.6;
  ctx.lineCap = "round";
  ctx.beginPath();
  if (kind === "curve") {
    ctx.moveTo(-3.5, 2);
    ctx.quadraticCurveTo(0, -5, 3.5, 2);
  } else {
    ctx.moveTo(-3.5, 3);
    ctx.lineTo(3.5, -3);
  }
  ctx.stroke();
  ctx.restore();
}

function segmentControls(o: WbPoly): Record<string, Control> {
  const out: Record<string, Control> = {};
  const count = segCount(o.points.length, o.closed);
  for (let i = 0; i < count; i++) {
    const c = new Control({
      actionName: "wbSegment",
      cursorStyle: "pointer",
      sizeX: 14,
      sizeY: 14,
      touchSizeX: 26,
      touchSizeY: 26,
      positionHandler: (_dim, _matrix, obj) => {
        const poly = obj as WbPoly;
        return toViewport(poly, segMidpoint(poly.pathModel(), i) ?? poly.points[0]);
      },
      mouseUpHandler: (_e, transform, x, y) => {
        const target = transform?.target;
        if (!(target instanceof WbPoly) || !isClick(transform, x, y)) return false;
        toggleSegment(target, i);
        target.segClick = { x, y, t: Date.now() };
        target.canvas?.fire("object:modified", { target } as never); // 一個復原步驟、更新選取工具列
        target.canvas?.requestRenderAll();
        return true;
      },
      render: (ctx, left, top, _style, obj) => renderSegHandle(ctx, left, top, (obj as WbPoly).segs[i]),
    });
    c.getVisibility = (obj) => obj instanceof WbPoly && segHandleVisible(obj, i);
    out[`s${i}`] = c;
  }
  return out;
}

/** 依模式設定把手：節點與段的把手，或一般外框（旋轉／縮放） */
export function applyEditMode(o: WbPoly): void {
  if (o.boxMode || o.points.length < 2) o.controls = controlsUtils.createObjectDefaultControls();
  else o.controls = { ...segmentControls(o), ...vertexControls(o) };
  o.set({ ...CONTROL_STYLE, hasBorders: o.boxMode, padding: 6 });
  // 把手換了：位置（oCoords）要跟著這一組把手重算，不然重畫、找把手時會用到舊的一組
  o.setCoords();
}

/** 白板座標上的第 i 個點 */
export function canvasPointOf(o: WbPoly, i: number): Point {
  const p = o.points[i];
  return util.transformPoint(new Point(p.x - o.pathOffset.x, p.y - o.pathOffset.y), o.calcTransformMatrix());
}

/** 畫布座標 → 這個圖形的 points 座標 */
export function toPolyPlane(o: WbPoly, p: P): P {
  const local = util.transformPoint(new Point(p.x, p.y), util.invertTransform(o.calcTransformMatrix()));
  return { x: local.x + o.pathOffset.x, y: local.y + o.pathOffset.y };
}

/**
 * 換掉整條路徑（點、段、節點、圓弧）之後重新計算外框，並讓第一個點留在原本的位置（圖形不會跳動）。
 * 一律放新的陣列（Fabric 複製圖形時會共用陣列，原地修改會改到另一個圖形）
 */
export function setPath(o: WbPoly, next: MixedPath): void {
  const p = normalizePath({ ...next, closed: o.closed });
  const before = o.points.length ? canvasPointOf(o, 0) : null;
  o.points = p.points.map((q) => ({ x: q.x, y: q.y }));
  o.segs = [...p.segs];
  o.joins = [...p.joins];
  o.arc = !!p.arc;
  o.setDimensions();
  if (before) {
    const after = canvasPointOf(o, 0);
    o.set({ left: (o.left ?? 0) + before.x - after.x, top: (o.top ?? 0) + before.y - after.y });
  }
  if (o.activeNode >= o.points.length) o.activeNode = -1;
  o.dirty = true;
  // 點數變了：先換成新的一組把手，再算把手的位置（applyEditMode 最後會 setCoords）。
  // 順序反過來時，加點後新的把手沒有位置（重畫時報錯）、刪點後舊的最後一個把手找不到點（第 3 輪審查）
  applyEditMode(o);
}

// ---------------------------------------------------------------------------
// 長方形 → 平行四邊形
// ---------------------------------------------------------------------------

const SNAP_DEG = 3;

/** 拖曳「斜度」把手：上邊左右移動（對邊保持平行且等長），接近 0 度時對齊回長方形 */
const slantHandler = (_e: TPointerEvent, transform: Transform, x: number, y: number): boolean => {
  const t = transform.target as Rect;
  const angle = ((t.angle ?? 0) * Math.PI) / 180;
  // 沿著圖形自己的 x 軸量位移
  const dx = (x - transform.ex) * Math.cos(angle) + (y - transform.ey) * Math.sin(angle);
  const h = (t.height ?? 1) * (t.scaleY ?? 1);
  const tan0 = Math.tan((((transform.original as { skewX?: number }).skewX ?? 0) * Math.PI) / 180);
  let deg = (Math.atan(tan0 - (2 * dx) / h) * 180) / Math.PI;
  deg = Math.max(-70, Math.min(70, deg));
  if (Math.abs(deg) < SNAP_DEG) deg = 0;
  t.set("skewX", deg);
  t.setCoords();
  return true;
};

function renderDiamond(ctx: CanvasRenderingContext2D, left: number, top: number): void {
  const s = 7;
  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = BLUE;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(left, top - s);
  ctx.lineTo(left + s, top);
  ctx.lineTo(left, top + s);
  ctx.lineTo(left - s, top);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/** 長方形加上「斜度」把手（上邊靠右的小菱形） */
export function addSlantControl(r: Rect): void {
  r.controls = {
    ...controlsUtils.createObjectDefaultControls(),
    slant: new Control({
      x: 0.25,
      y: -0.5,
      actionName: "skewX",
      cursorStyle: "ew-resize",
      sizeX: 16,
      sizeY: 16,
      touchSizeX: 30,
      touchSizeY: 30,
      actionHandler: slantHandler,
      render: (ctx, left, top) => renderDiamond(ctx, left, top),
    }),
  };
}

/** 載入圖或貼上之後，把圖形的把手設定好 */
export function prepareObject(o: FabricObject): void {
  if (o instanceof WbPoly) applyEditMode(o);
  else if (o instanceof Rect) addSlantControl(o);
}
