/**
 * 圖案視窗的可編輯圖形（SPEC §11.2）：線、曲線、三角形、多邊形都用同一個類別 WbPoly。
 *
 * - 點存在 points（Fabric Polyline 的座標），選取時直接顯示每個頂點的把手（Fabric 的 poly controls）；
 *   「⤢ 旋轉／縮放」切換回一般外框（boxMode）。
 * - 畫法：直線（折線）、曲線（平滑通過每個點）、圓弧（3 點）；封閉的是三角形、多邊形。
 * - 兩端箭頭分開設定；匯出 SVG 時線與箭頭包在同一個 <g>，圖檔與白板看到的一樣。
 * - 長方形用 Fabric 的 Rect，多一個「斜度」把手（skewX）變成平行四邊形，拖回中間自動對齊。
 */
import { Control, Point, Polyline, Rect, classRegistry, controlsUtils, util, type FabricObject, type TPointerEvent, type Transform } from "fabric";
import { arrowHead, endDirections, pathD, trimForArrows, tracePath, type CurveMode, type P } from "./curves";

export type ShapeKind = "line" | "curve" | "triangle" | "polygon";

/** 每種圖形最少、最多幾個點 */
export const POINT_LIMITS: Record<ShapeKind, [number, number]> = { line: [2, 20], curve: [2, 20], triangle: [3, 3], polygon: [4, 20] };

const CONTROL_STYLE = { cornerColor: "#2f5bd3", cornerStrokeColor: "#ffffff", cornerStyle: "circle" as const, cornerSize: 12, touchCornerSize: 28, transparentCorners: false };

export class WbPoly extends Polyline {
  static type = "WbPoly";
  static customProperties = ["closed", "curve", "arrowStart", "arrowEnd", "shapeKind", "boxMode"];

  declare closed: boolean;
  declare curve: CurveMode;
  declare arrowStart: boolean;
  declare arrowEnd: boolean;
  declare shapeKind: ShapeKind;
  declare boxMode: boolean;

  constructor(points: P[] = [], options: Record<string, unknown> = {}) {
    super(points, { objectCaching: false, strokeLineCap: "round", strokeLineJoin: "round", ...options });
    this.closed ??= false;
    this.curve ??= "straight";
    this.arrowStart ??= false;
    this.arrowEnd ??= false;
    this.shapeKind ??= "line";
    this.boxMode ??= false;
    this.objectCaching = false; // 曲線、圓弧可能超出點的外框，不要被快取裁掉
    applyEditMode(this);
  }

  protected isOpen(): boolean {
    return !this.closed;
  }

  /** 相對於中心的點（繪製與匯出用的座標） */
  localPoints(): P[] {
    const { x, y } = this.pathOffset;
    return this.points.map((p) => ({ x: p.x - x, y: p.y - y }));
  }

  /** 實際畫出的模式：圓弧只在 3 點、開放時有效 */
  mode(): CurveMode {
    if (this.curve === "arc" && (this.closed || this.points.length !== 3)) return "smooth";
    return this.curve;
  }

  _render(ctx: CanvasRenderingContext2D): void {
    const pts = this.localPoints();
    if (pts.length < 2) return;
    const sw = this.strokeWidth ?? 2;
    const open = !this.closed;
    const line = open ? trimForArrows(pts, this.mode(), sw, this.arrowStart, this.arrowEnd) : pts;
    ctx.beginPath();
    tracePath(ctx, line, this.mode(), this.closed);
    this._renderPaintInOrder(ctx);
    if (open && (this.arrowStart || this.arrowEnd)) {
      const dirs = endDirections(pts, this.mode());
      ctx.save();
      ctx.fillStyle = (this.stroke as string) || "#1f2937";
      for (const [on, tip, dir] of [
        [this.arrowStart, pts[0], dirs.start],
        [this.arrowEnd, pts[pts.length - 1], dirs.end],
      ] as const) {
        if (!on) continue;
        const tri = arrowHead(tip, dir, sw);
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

  _toSVG(): string[] {
    const pts = this.localPoints();
    const sw = this.strokeWidth ?? 2;
    const open = !this.closed;
    const line = open ? trimForArrows(pts, this.mode(), sw, this.arrowStart, this.arrowEnd) : pts;
    const out = [`<g `, "COMMON_PARTS", `>\n<path d="${pathD(line, this.mode(), this.closed)}" />\n`];
    if (open && (this.arrowStart || this.arrowEnd)) {
      const dirs = endDirections(pts, this.mode());
      const color = (this.stroke as string) || "#1f2937";
      for (const [on, tip, dir] of [
        [this.arrowStart, pts[0], dirs.start],
        [this.arrowEnd, pts[pts.length - 1], dirs.end],
      ] as const) {
        if (!on) continue;
        const tri = arrowHead(tip, dir, sw).map((p) => `${Math.round(p.x * 100) / 100},${Math.round(p.y * 100) / 100}`);
        out.push(`<polygon points="${tri.join(" ")}" fill="${color}" stroke="none" />\n`);
      }
    }
    out.push("</g>\n");
    return out;
  }
}
classRegistry.setClass(WbPoly);

/** 依模式設定把手：頂點把手，或一般外框（旋轉／縮放） */
export function applyEditMode(o: WbPoly): void {
  if (o.boxMode || o.points.length < 2) o.controls = controlsUtils.createObjectDefaultControls();
  else o.controls = controlsUtils.createPolyControls(o, { cursorStyle: "pointer", sizeX: 14, sizeY: 14, touchSizeX: 30, touchSizeY: 30 });
  o.set({ ...CONTROL_STYLE, hasBorders: o.boxMode, padding: 6 });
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

/** 換掉點之後重新計算外框，並讓第一個點留在原本的位置（圖形不會跳動） */
export function setPoints(o: WbPoly, points: P[]): void {
  const before = o.points.length ? canvasPointOf(o, 0) : null;
  o.points = points.map((p) => ({ x: p.x, y: p.y }));
  o.setDimensions();
  if (before) {
    const after = canvasPointOf(o, 0);
    o.set({ left: (o.left ?? 0) + before.x - after.x, top: (o.top ?? 0) + before.y - after.y });
  }
  o.setCoords();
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
  ctx.strokeStyle = "#2f5bd3";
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

/** 載入舊圖或貼上之後，把圖形的把手設定好 */
export function prepareObject(o: FabricObject): void {
  if (o instanceof WbPoly) applyEditMode(o);
  else if (o instanceof Rect) addSlantControl(o);
}
