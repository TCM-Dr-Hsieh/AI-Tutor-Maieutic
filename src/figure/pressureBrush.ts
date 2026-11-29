// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 圖案視窗的筆跟著觸控筆的壓力變粗細（SPEC §11.5；手寫視窗本來就有）：用力寫比較粗、輕輕寫比較細。
 *
 * Fabric 預設用滑鼠事件（沒有壓力），而且兩指縮放的處理靠的是觸控事件，所以不改 Fabric 的事件模式：
 * 圖案視窗另外聽畫布的 pointer 事件記下「最新的壓力」（同一筆輸入的 pointer 事件比相容的滑鼠事件先到），
 * 這支筆每加一個點時讀它。滑鼠、手指沒有壓力：照原本固定粗細的筆畫。
 * 觸控筆畫的線存成填滿的外框（兩側跟著每一點的寬度偏移、兩端圓頭）。
 */
import { Path, PencilBrush, type Canvas, type Point, type TBrushEventData } from "fabric";
import { decimateWidthPoints, pressureFactor, strokeOutline, type WidthPoint } from "./strokeOutline";

export { pressureFactor, strokeOutline };

export interface PenProbe {
  /** 這一筆是不是觸控筆 */
  pen: boolean;
  /** 最新的壓力（0～1） */
  pressure: number;
}

export class PressureBrush extends PencilBrush {
  private pressures: number[] = [];
  private penStroke = false;

  constructor(
    canvas: Canvas,
    private probe: () => PenProbe,
  ) {
    super(canvas);
  }

  private widthPoints(): WidthPoint[] {
    return this._points.map((pt, i) => ({ x: pt.x, y: pt.y, w: this.width * pressureFactor(this.pressures[i] ?? 0.5) }));
  }

  onMouseDown(pointer: Point, ev: TBrushEventData): void {
    this.penStroke = this.probe().pen;
    this.pressures = [];
    super.onMouseDown(pointer, ev);
  }

  _addPoint(point: Point): boolean {
    const added = super._addPoint(point);
    // 直線模式（按住 Shift）會換掉最後一點：壓力跟著點的數目對齊
    this.pressures.length = Math.max(0, this._points.length - 1);
    if (this._points.length) this.pressures.push(this.probe().pressure);
    return added;
  }

  needsFullRender(): boolean {
    return this.penStroke || super.needsFullRender();
  }

  _render(ctx: CanvasRenderingContext2D = this.canvas.contextTop): void {
    if (!this.penStroke) return super._render(ctx);
    const d = strokeOutline(this.widthPoints());
    if (!d) return;
    this._saveAndTransform(ctx);
    ctx.fillStyle = this.color;
    ctx.fill(new Path2D(d));
    ctx.restore();
  }

  _finalizeAndAddPath(): void {
    if (!this.penStroke) return super._finalizeAndAddPath();
    const canvas = this.canvas;
    canvas.contextTop.closePath();
    const d = strokeOutline(decimateWidthPoints(this.widthPoints(), this.decimate || 0));
    if (!d) {
      canvas.requestRenderAll();
      return;
    }
    const path = new Path(d, { fill: this.color, stroke: null, strokeWidth: 0, strokeLineCap: "round", strokeLineJoin: "round" });
    canvas.clearContext(canvas.contextTop);
    canvas.fire("before:path:created", { path });
    canvas.add(path);
    canvas.requestRenderAll();
    path.setCoords();
    this._resetShadow();
    canvas.fire("path:created", { path });
  }
}
