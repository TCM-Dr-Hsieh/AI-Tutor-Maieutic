// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * ✏️ 手寫視窗（SPEC §12.6）：快速手繪草稿，存成 PNG 放進對話框，請 AI 在白板上完善它。
 *
 * - 下層是點陣畫布：筆（觸控筆的壓力決定粗細）、橡皮擦。
 * - 上層是 Fabric：形狀工具（線、箭頭、曲線、矩形、圓、三角形、多邊形、曲環）畫的當下是向量，可以拖曳頂點、調整大小；
 *   點到畫布其他地方、換工具或按「完成」時，就畫進點陣圖（之後不能再拖頂點，但可以復原）。
 * - 形狀的編輯和圖案視窗一樣（figure/polyEdit.ts）：在線上按兩下加點、在點上按兩下刪點；每一段中間的小方塊切換直線／曲線；
 *   點一下節點設尖角／圓順；選取工具列可以增減點、加箭頭、全部直線／曲線、圓弧、旋轉縮放；矩形上邊的小菱形左右拖曳變成平行四邊形。
 * - 封閉圖形可以填色（顏色和線的顏色一樣，淡／中／深／實）、拿掉框線（figure/fill.ts，和圖案視窗一樣）。
 * - 橡皮擦有自己的大小（小／中／大），游標是實際大小的圓圈。
 * - ⊥ 坐標軸、⟂ 3D 軸：和圖案視窗同一個面板（figure/DslPanel.tsx），預設不勾格線（這裡有方格背景）；
 *   放上去後和形狀一樣可以拖曳、等比例縮放，點到其他地方、換工具或按「完成」就畫進點陣圖（2026-11-23 加入）。
 */
import { useEffect, useRef, useState } from "react";
import { Canvas, controlsUtils, Ellipse, FabricImage, FabricObject, Line, Polygon, Rect, type TPointerEventInfo } from "fabric";
import Modal from "./Modal";
import { addSlantControl, NODE_EVENT, WbPoly } from "../figure/shapes";
import { ellipsePoints, initialCurve, type Box } from "../figure/curves";
import { constrainPoint, dragBox, dragShapePoints, polyPreview, updatePolyPreview, type DragTool } from "../figure/shapePreview";
import { clearActiveNode, deleteActiveNode, editPointAt, makePolyActions, polyInfo } from "../figure/polyEdit";
import SelectionBar, { type SelectionInfo } from "../figure/SelectionBar";
import { applyFill, applyFillAlpha, applyOutline, DEFAULT_FILL_ALPHA, fillState, shapeStyle } from "../figure/fill";
import FillControls from "../figure/FillControls";
import { applyDash, applyWidth, dashArray, strokeState, type DashKind } from "../figure/lineStyle";
import LineStyleControls from "../figure/LineStyleControls";
import { regularActions, regularize, type RegularAction } from "../figure/regularize";
import { nudgeDelta, nudgeSelection, typingTarget } from "../figure/nudge";
import DslPanel from "../figure/DslPanel";
import { renderFigure, type FigureSpec } from "../figure/dsl";

/** 畫布大小（像素）：輸出就是這個大小 */
const W = 1000;
const H = 680;
const GRID = 40;
const MAX_UNDO = 20;

type Tool = "pen" | "eraser" | "line" | "arrow" | "curve" | "rect" | "ellipse" | "triangle" | "polygon" | "loop";

/** 拉框畫出的曲環有幾個點（和圖案視窗一樣） */
const LOOP_POINTS = 6;

const COLORS = ["#1f2937", "#2563eb", "#dc2626", "#16a34a"];
const COLOR_NAMES = ["黑", "藍", "紅", "綠"];
const WIDTHS = [2, 4, 8];
const WIDTH_NAMES = ["細", "中", "粗"];
/** 橡皮擦的直徑（畫布像素） */
export const ERASER_SIZES = [12, 28, 56];
const ERASER_NAMES = ["小", "中", "大"];

const TOOLS: Array<{ id: Tool; label: string; title: string }> = [
  { id: "pen", label: "✒ 筆", title: "手寫（觸控筆的壓力決定粗細）" },
  { id: "eraser", label: "▱ 橡皮擦", title: "擦掉（只擦已經畫好的部分）" },
  { id: "line", label: "╱ 線", title: "直線：畫完可以拖曳兩端；按住 Shift 只能水平、垂直或 45°" },
  { id: "arrow", label: "→ 箭頭", title: "箭頭" },
  { id: "curve", label: "〰 曲線", title: "曲線：畫完可以拖曳中間的點" },
  { id: "rect", label: "▭ 矩形", title: "矩形；按住 Shift 畫正方形" },
  { id: "ellipse", label: "◯ 圓", title: "圓、橢圓；按住 Shift 畫正圓" },
  { id: "triangle", label: "△ 三角形", title: "三角形：畫完可以拖曳三個頂點；按住 Shift 畫正三角形" },
  { id: "polygon", label: "⬠ 多邊形", title: "多邊形：畫完可以拖曳每個頂點；每一邊都可以改成曲線；按住 Shift 畫正多邊形" },
  { id: "loop", label: "⬭ 曲環", title: "曲環：平滑的封閉曲線；畫完可以拖曳、增減點，每一段改直線或曲線" },
];

const SHAPES: Tool[] = ["line", "arrow", "curve", "rect", "ellipse", "triangle", "polygon", "loop"];

export default function SketchPad(props: { onDone(png: Blob): void; onCancel(): void }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const rasterRef = useRef<HTMLCanvasElement>(null);
  const fabricElRef = useRef<HTMLCanvasElement>(null);
  const fabricRef = useRef<Canvas | null>(null);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(WIDTHS[1]);
  /** 之後畫的形狀的線型（SPEC §11.2.4） */
  const [dash, setDash] = useState<DashKind>("solid");
  const [eraser, setEraser] = useState(ERASER_SIZES[1]);
  /** 之後畫的封閉圖形的填色（null：不填色）、濃淡、框線 */
  const [fillColor, setFillColor] = useState<string | null>(null);
  const [fillAlpha, setFillAlpha] = useState(DEFAULT_FILL_ALPHA);
  const [outline, setOutline] = useState(true);
  /** 畫布顯示的縮放（螢幕像素 ÷ 畫布像素）：橡皮擦游標的大小 */
  const [scale, setScale] = useState(1);
  /** 選取的形狀（選取工具列） */
  const [sel, setSel] = useState<SelectionInfo | null>(null);
  const [sides, setSides] = useState(5);
  const [grid, setGrid] = useState(false);
  const [history, setHistory] = useState({ undo: 0, redo: 0 });
  const [busy, setBusy] = useState(false);
  /** 開著的坐標軸面板 */
  const [panel, setPanel] = useState<null | "axes2d" | "axes3d">(null);
  const panelOpen = useRef(false);
  panelOpen.current = panel !== null;
  /** 正在載入的坐標軸：一個接一個放（按「完成」時等全部放上去） */
  const inserting = useRef<Promise<void> | null>(null);
  /** 使用者接著做了別的事（換工具、開始畫）就加一：之後才載好的坐標軸放上去就直接定下來 */
  const movedOn = useRef(0);
  const undo = useRef<ImageData[]>([]);
  const redo = useRef<ImageData[]>([]);
  const st = useRef({ tool, color, width, dash, sides, eraser, fillColor, fillAlpha, outline });
  st.current = { tool, color, width, dash, sides, eraser, fillColor, fillAlpha, outline };

  const raster = () => rasterRef.current!.getContext("2d", { willReadFrequently: true })!;

  const syncHistory = () => setHistory({ undo: undo.current.length, redo: redo.current.length });
  /** 改點陣圖之前先存一份（復原用） */
  const snapshot = () => {
    undo.current.push(raster().getImageData(0, 0, W, H));
    if (undo.current.length > MAX_UNDO) undo.current.shift();
    redo.current = [];
    syncHistory();
  };

  /** 把上層的向量形狀畫進點陣圖（取消選取會觸發 selection:cleared，用 committing 避免重入） */
  const committing = useRef(false);
  const commit = () => {
    const fc = fabricRef.current;
    if (!fc || committing.current || !fc.getObjects().length) return;
    committing.current = true;
    try {
      fc.discardActiveObject();
      fc.renderAll();
      snapshot();
      raster().drawImage(fc.toCanvasElement(1), 0, 0, W, H);
      fc.clear();
      setSel(null);
    } finally {
      committing.current = false;
    }
  };

  // ---- 上層 Fabric：形狀工具 ----
  useEffect(() => {
    const fc = new Canvas(fabricElRef.current!, { width: W, height: H, enableRetinaScaling: false, preserveObjectStacking: true, selection: false });
    fabricRef.current = fc;
    // 開發模式的測試入口（和圖案視窗的 figureCanvas 一樣）：自動化測試可以檢查畫布上的形狀
    if (import.meta.env.DEV) {
      const dev = ((window as unknown as { __aiTutorDev?: Record<string, unknown> }).__aiTutorDev ??= {});
      dev.sketchCanvas = fc;
    }
    const fit = () => {
      const avail = stageRef.current?.clientWidth ?? W;
      const scale = Math.min(1, avail / W);
      fc.setDimensions({ width: `${W * scale}px`, height: `${H * scale}px` }, { cssOnly: true });
      setScale(scale);
    };
    fit();
    const ro = new ResizeObserver(fit);
    if (stageRef.current) ro.observe(stageRef.current);

    // box：拉的框（三角形、多邊形的預覽撐滿這個框；放開時用它做出圖形）
    // last：指標最後的位置（沒有照 Shift 改過；拉到一半按下、放開 Shift 時重算）
    let drawing: { obj: FabricObject; x0: number; y0: number; box: Box; last: { x: number; y: number } } | null = null;
    const pt = (opt: TPointerEventInfo) => opt.scenePoint ?? fc.getScenePoint(opt.e);
    fc.on("mouse:down", (opt) => {
      const { tool: t, color: c, width: w, sides: n, dash: d } = st.current;
      if (!SHAPES.includes(t)) return;
      if (opt.target) {
        // 點到剛畫的形狀：拖曳頂點、移動；點到形狀本身（不是節點、小方塊）時取消選取節點
        if (opt.target instanceof WbPoly && !opt.transform?.corner && clearActiveNode(opt.target)) setSel(infoOf(fc));
        return;
      }
      movedOn.current++;
      commit(); // 點到其他地方：剛畫的形狀畫進點陣圖
      const p = pt(opt);
      const origin = { originX: "left" as const, originY: "top" as const };
      const obj: FabricObject =
        t === "line" || t === "arrow" || t === "curve"
          ? new Line([p.x, p.y, p.x, p.y], { stroke: c, strokeWidth: w, strokeLineCap: "round", selectable: false, evented: false })
          : t === "ellipse" || t === "loop"
            ? new Ellipse({ ...origin, left: p.x, top: p.y, rx: 1, ry: 1, fill: "transparent", stroke: c, strokeWidth: t === "loop" ? 1 : w, strokeDashArray: t === "loop" ? [5, 4] : undefined, selectable: false, evented: false })
            : t === "triangle" || t === "polygon"
              ? // 拉的時候就畫出三角形、多邊形（原本只有虛線外框，2026-11-29 手動測試 11.7）
                polyPreview(t, n, p, { stroke: c, strokeWidth: w })
              : new Rect({ ...origin, left: p.x, top: p.y, width: 1, height: 1, fill: "transparent", stroke: c, strokeWidth: w, selectable: false, evented: false });
      // 拉的時候就看得到線型（曲環的預覽本來就是細虛線，照舊）
      if (t !== "loop" && d !== "solid") obj.set({ strokeDashArray: dashArray(d, w, obj.strokeLineCap === "round") });
      fc.add(obj);
      drawing = { obj, x0: p.x, y0: p.y, box: dragBox(p.x, p.y, p), last: p };
    });
    /** 拉到 p：按住 Shift 時畫正的（正方形、正圓、正三角形、正多邊形、水平／垂直／45° 的線；和圖案視窗一樣） */
    const dragTo = (p: { x: number; y: number }, shift: boolean) => {
      if (!drawing) return;
      drawing.last = p;
      const { obj, x0, y0 } = drawing;
      const t = st.current.tool;
      const q = shift ? constrainPoint(t as DragTool, st.current.sides, x0, y0, p) : p;
      const box = (drawing.box = dragBox(x0, y0, q));
      if (obj instanceof Line) obj.set({ x2: q.x, y2: q.y });
      else if (obj instanceof Ellipse) obj.set({ left: box.left, top: box.top, rx: box.width / 2, ry: box.height / 2 });
      else if (obj instanceof Polygon && (t === "triangle" || t === "polygon")) updatePolyPreview(obj, t, st.current.sides, box);
      else obj.set(box);
      obj.setCoords();
      fc.requestRenderAll();
    };
    fc.on("mouse:move", (opt) => {
      if (drawing) dragTo(pt(opt), !!(opt.e as MouseEvent).shiftKey);
    });
    // 拉到一半按下或放開 Shift：立刻照新的樣子重畫
    const onShiftKey = (e: KeyboardEvent) => {
      if (e.key === "Shift" && drawing) dragTo(drawing.last, e.shiftKey);
    };
    window.addEventListener("keydown", onShiftKey);
    window.addEventListener("keyup", onShiftKey);
    fc.on("mouse:up", () => {
      if (!drawing) return;
      const { obj, box: dragged } = drawing;
      drawing = null;
      fc.remove(obj);
      const tiny = obj instanceof Line ? Math.hypot((obj.x2 ?? 0) - (obj.x1 ?? 0), (obj.y2 ?? 0) - (obj.y1 ?? 0)) < 4 : dragged.width < 3 && dragged.height < 3;
      if (tiny) return;
      const { tool: t, color: c, width: w, sides: n, dash: d, fillColor: fc0, fillAlpha: fa, outline: ol } = st.current;
      const style = { stroke: c, strokeWidth: w };
      // 封閉圖形：目前的填色、框線（沒有填色時一定有框線）
      const closedStyle = { ...style, ...shapeStyle(fc0 ? { color: fc0, alpha: fa } : null, ol, c) };
      const box = dragged;
      let created: FabricObject;
      if (obj instanceof Line) {
        const a = { x: obj.x1 ?? 0, y: obj.y1 ?? 0 };
        const b = { x: obj.x2 ?? 0, y: obj.y2 ?? 0 };
        created = t === "curve" ? new WbPoly(initialCurve(a, b), { ...style, fill: "", segs: ["curve", "curve"], shapeKind: "line" }) : new WbPoly([a, b], { ...style, fill: "", shapeKind: "line", arrowEnd: t === "arrow" });
      } else if (t === "triangle") created = new WbPoly(dragShapePoints("triangle", n, box), { ...closedStyle, closed: true, shapeKind: "triangle" });
      else if (t === "polygon") created = new WbPoly(dragShapePoints("polygon", n, box), { ...closedStyle, closed: true, shapeKind: "loop" });
      else if (t === "loop") created = new WbPoly(ellipsePoints(LOOP_POINTS, box), { ...closedStyle, closed: true, shapeKind: "loop", segs: Array(LOOP_POINTS).fill("curve") });
      else {
        obj.set({ selectable: true, evented: true, strokeDashArray: undefined, ...closedStyle });
        // 矩形：上邊的小菱形左右拖曳變成平行四邊形（和圖案視窗一樣）
        if (obj instanceof Rect) addSlantControl(obj);
        created = obj;
      }
      // 目前的線型（曲環的預覽是細虛線，做出來的形狀照目前的線型）
      created.set({ strokeDashArray: null });
      applyDash([created], d);
      fc.add(created);
      fc.setActiveObject(created);
      fc.requestRenderAll();
      setSel(infoOf(fc));
    });
    fc.on("selection:created", () => setSel(infoOf(fc)));
    fc.on("selection:updated", () => setSel(infoOf(fc)));
    fc.on("object:modified", () => setSel(infoOf(fc)));
    // 點一下節點：選取工具列換成那個節點的按鈕
    fc.on(NODE_EVENT as never, () => setSel(infoOf(fc)));
    // 在線上按兩下加點、在點上按兩下刪點（和圖案視窗一樣）
    fc.on("mouse:dblclick", (opt) => {
      if (!(opt.target instanceof WbPoly) || !editPointAt(opt.target, pt(opt))) return;
      opt.target.setCoords();
      fc.requestRenderAll();
      setSel(infoOf(fc));
    });
    // 點到空白處：剛畫的形狀畫進點陣圖
    fc.on("selection:cleared", (opt) => {
      opt.deselected?.forEach((o) => o instanceof WbPoly && (o.activeNode = -1));
      setSel(null);
      commit();
    });
    return () => {
      ro.disconnect();
      window.removeEventListener("keydown", onShiftKey);
      window.removeEventListener("keyup", onShiftKey);
      void fc.dispose();
      fabricRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 換工具：剛畫的形狀、剛放的坐標軸畫進點陣圖（換成別的形狀工具也是：原本只有換到筆、橡皮擦才定下來，
  // 放好坐標軸、換成「╱ 線」從原點畫，第一筆拖走的是坐標軸；2026-11-23 複查）。
  // 筆、橡皮擦時上層不接收滑鼠、觸控筆、手指，讓下層的點陣畫布接收：
  // 整個上層（.sketch-vector 外框，不只是 Fabric 的 canvas-container）都要設，否則點到的是外框（見 JSX 的 passive）
  useEffect(() => {
    movedOn.current++;
    commit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool]);

  // ---- 下層點陣畫布：筆、橡皮擦 ----
  const stroke = useRef<{ x: number; y: number; id: number } | null>(null);
  const toCanvas = (e: { clientX: number; clientY: number }) => {
    const r = rasterRef.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height };
  };
  const lineWidth = (e: PointerEvent | React.PointerEvent) => {
    const { tool: t, width: w, eraser: er } = st.current;
    if (t === "eraser") return er;
    // 觸控筆：壓力決定粗細（0.4～1.6 倍）；滑鼠、手指固定
    return e.pointerType === "pen" && e.pressure > 0 ? w * (0.4 + e.pressure * 1.2) : w;
  };
  const drawSeg = (from: { x: number; y: number }, to: { x: number; y: number }, lw: number) => {
    const ctx = raster();
    ctx.save();
    ctx.globalCompositeOperation = st.current.tool === "eraser" ? "destination-out" : "source-over";
    ctx.strokeStyle = st.current.color;
    ctx.lineWidth = lw;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
  };
  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (SHAPES.includes(st.current.tool) || e.button > 0) return;
    e.preventDefault();
    movedOn.current++;
    commit();
    try {
      (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
    } catch {
      /* 沒有對應的指標（例如自動化測試）：照樣畫 */
    }
    snapshot();
    const p = toCanvas(e);
    stroke.current = { ...p, id: e.pointerId };
    drawSeg(p, { x: p.x + 0.01, y: p.y }, lineWidth(e));
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const s = stroke.current;
    if (!s || s.id !== e.pointerId) return;
    const events = (e.nativeEvent.getCoalescedEvents?.() ?? []).length ? e.nativeEvent.getCoalescedEvents() : [e.nativeEvent];
    let last = { x: s.x, y: s.y };
    for (const ev of events) {
      const p = toCanvas(ev);
      drawSeg(last, p, lineWidth(ev));
      last = p;
    }
    stroke.current = { ...last, id: s.id };
  };
  const onUp = () => {
    stroke.current = null;
  };

  // ---- 復原、重做、清除 ----
  const doUndo = () => {
    const fc = fabricRef.current;
    // 還沒畫進點陣圖的形狀：直接拿掉
    if (fc && fc.getObjects().length) {
      const objs = fc.getObjects();
      fc.remove(objs[objs.length - 1]);
      fc.discardActiveObject();
      fc.requestRenderAll();
      return;
    }
    const prev = undo.current.pop();
    if (!prev) return;
    redo.current.push(raster().getImageData(0, 0, W, H));
    raster().putImageData(prev, 0, 0);
    syncHistory();
  };
  const doRedo = () => {
    const next = redo.current.pop();
    if (!next) return;
    undo.current.push(raster().getImageData(0, 0, W, H));
    raster().putImageData(next, 0, 0);
    syncHistory();
  };
  /** 選取工具列：改選取的線或多邊形，改完重畫、更新工具列 */
  const editPoly = (fn: (o: WbPoly) => void) => {
    const fc = fabricRef.current;
    const o = fc?.getActiveObject();
    if (!fc || !(o instanceof WbPoly)) return;
    fn(o);
    o.setCoords();
    fc.requestRenderAll();
    setSel(infoOf(fc));
  };
  const polyActions = makePolyActions(editPoly);
  const deleteSelected = () => {
    const fc = fabricRef.current;
    const o = fc?.getActiveObject();
    if (!fc || !o) return;
    committing.current = true; // 刪掉的形狀不要畫進點陣圖
    try {
      fc.remove(o);
      fc.discardActiveObject();
    } finally {
      committing.current = false;
    }
    setSel(null);
    fc.requestRenderAll();
  };

  // ---- 填色、濃淡、框線：改選取中的形狀，也記成之後畫的形狀的設定（和圖案視窗一樣）----
  const shownFill = sel?.fill ? sel.fill.fill : fillColor ? { color: fillColor, alpha: fillAlpha } : null;
  const shownAlpha = sel?.fill?.fill?.alpha ?? fillAlpha;
  const shownOutline = sel?.fill ? sel.fill.outline : outline;
  const restyled = (fc: Canvas) => {
    fc.requestRenderAll();
    setSel(infoOf(fc));
  };
  const pickFill = (c: string | null) => {
    setFillColor(c);
    if (!c) setOutline(true);
    const fc = fabricRef.current;
    if (fc && applyFill(fc.getActiveObjects(), c ? { color: c, alpha: shownAlpha } : null, color)) restyled(fc);
  };
  const pickAlpha = (a: number) => {
    setFillAlpha(a);
    const fc = fabricRef.current;
    if (fc && applyFillAlpha(fc.getActiveObjects(), a)) restyled(fc);
  };
  const pickOutline = (on: boolean) => {
    setOutline(on);
    const fc = fabricRef.current;
    if (fc && applyOutline(fc.getActiveObjects(), on, color)) restyled(fc);
  };
  // ---- 線型、粗細、變正（SPEC §11.2.4）：改選取中的形狀，也記成之後畫的形狀的設定（和圖案視窗一樣）----
  const shownDash = sel?.stroke?.dash ?? dash;
  const shownWidth = sel?.stroke?.width ?? width;
  const pickDash = (k: DashKind) => {
    setDash(k);
    const fc = fabricRef.current;
    if (fc && applyDash(fc.getActiveObjects(), k)) restyled(fc);
  };
  const pickWidth = (w: number) => {
    setWidth(w);
    const fc = fabricRef.current;
    if (fc && applyWidth(fc.getActiveObjects(), w)) restyled(fc);
  };
  const pickRegular = (a: RegularAction) => {
    const fc = fabricRef.current;
    const o = fc?.getActiveObject();
    if (fc && o && regularize(o, a)) restyled(fc);
  };

  /**
   * 坐標軸放到畫布：和圖案視窗一樣用繪圖 DSL 畫成向量圖（背景透明），放在中間、原本的大小（太大才縮小）。
   * 一次只有一個可以編輯的東西：先把剛畫的形狀定下來。只能等比例縮放，軸上的字不會變形（keepProportions）。
   * moved：按下「放到畫布」之後使用者換了工具、開始畫了別的，放上去就直接定下來（不選起來，第一筆不會拖走它）
   */
  const placeAxes = (img: FabricImage, moved: boolean) => {
    const fc = fabricRef.current;
    if (!fc) return; // 載入的時候手寫視窗關掉了
    commit();
    const s = Math.min(1, (W * 0.9) / (img.width || W), (H * 0.9) / (img.height || H));
    img.set({ left: W / 2, top: H / 2, originX: "center", originY: "center", scaleX: s, scaleY: s });
    keepProportions(img);
    fc.add(img);
    if (moved) {
      commit();
      return;
    }
    fc.setActiveObject(img);
    fc.requestRenderAll();
    setSel(infoOf(fc));
  };
  /**
   * 載入要一點時間：同時開始載入，但照按下的順序一個接一個放（2026-11-23 複查：連續放兩組，後一組先載好時
   * 按「完成」只等了後一組，前一組漏掉）。按「完成」時等全部放上去；載入不了的不放
   */
  const insertAxes = (spec: FigureSpec) => {
    setPanel(null);
    const { svg } = renderFigure({ ...spec, background: "none" });
    const loading = FabricImage.fromURL(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    void loading.catch(() => undefined); // 前一組還沒放好時就載入失敗：照樣在下面的 catch 處理，不算沒處理的錯誤
    const ticket = movedOn.current;
    const job = (inserting.current ?? Promise.resolve())
      .then(() => loading)
      .then((img) => placeAxes(img, movedOn.current !== ticket))
      .catch(() => undefined);
    inserting.current = job;
    void job.then(() => {
      if (inserting.current === job) inserting.current = null;
    });
  };

  const clearAll = () => {
    fabricRef.current?.clear();
    snapshot();
    raster().clearRect(0, 0, W, H);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 坐標軸面板開著：Esc 只關面板（不關手寫視窗、草稿不見）；在面板的欄位裡打字時，復原、重做是欄位自己的
      if (panelOpen.current && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setPanel(null);
        return;
      }
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      // 方向鍵微調剛畫的形狀、剛放的坐標軸（SPEC §11.2.5；還沒定下來，沒有復原步驟）；選了節點時只移那個點
      const d = nudgeDelta(e);
      if (d) {
        const fc = fabricRef.current;
        if (!fc || panelOpen.current || typingTarget(e.target) || !nudgeSelection(fc, d.dx, d.dy)) return;
        e.preventDefault();
        fc.requestRenderAll();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) doRedo();
        else doUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        doRedo();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        const fc = fabricRef.current;
        const active = fc?.getActiveObject();
        if (!fc || !active || e.target instanceof HTMLSelectElement) return;
        // 選了一個節點：刪掉那個點（不是整個形狀）
        if (active instanceof WbPoly && deleteActiveNode(active)) {
          active.setCoords();
          fc.requestRenderAll();
          setSel(infoOf(fc));
        } else deleteSelected();
      } else if (e.key === "Escape") {
        const fc = fabricRef.current;
        if (fc && clearActiveNode(fc.getActiveObject())) {
          e.preventDefault();
          e.stopPropagation(); // 只取消選取節點，不要關掉手寫視窗
          setSel(infoOf(fc));
        }
      }
    };
    // 捕獲階段：比外框視窗（Modal）的 Esc 先處理，選了節點時 Esc 只取消選取節點，不會關掉手寫視窗（草稿不見）
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- 完成：白底（＋方格）＋手寫 → PNG ----
  const finish = async () => {
    setBusy(true);
    try {
      // 坐標軸還在載入：等它放上去再一起存（2026-11-23 複查：載入完之前按「完成」，送出的圖漏掉坐標軸）
      await inserting.current;
      if (!rasterRef.current) return; // 等的時候手寫視窗關掉了
      commit();
      const out = document.createElement("canvas");
      out.width = W;
      out.height = H;
      const ctx = out.getContext("2d")!;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, W, H);
      if (grid) drawGrid(ctx);
      ctx.drawImage(rasterRef.current!, 0, 0);
      const blob = await new Promise<Blob | null>((r) => out.toBlob(r, "image/png"));
      if (blob) props.onDone(blob);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="✏️ 手寫"
      wide
      closeOnBackdrop={false}
      onClose={props.onCancel}
      footer={
        <>
          <span className="muted small">畫好後按「完成」放進對話框，再補一句話送出（例如：請幫我把這個畫成正式的圖）。</span>
          <div className="spacer" />
          <button type="button" className="btn" onClick={props.onCancel}>
            取消
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void finish()}>
            完成
          </button>
        </>
      }
    >
      <div className="sketch">
        <div className="sketch-bar" role="toolbar" aria-label="手寫工具">
          <div className="sketch-group">
            {TOOLS.map((t) => (
              <button key={t.id} type="button" className={`fe-tool ${tool === t.id ? "on" : ""}`} title={t.title} onClick={() => setTool(t.id)}>
                {t.label}
              </button>
            ))}
            {tool === "polygon" && (
              <select value={sides} onChange={(e) => setSides(Number(e.target.value))} aria-label="多邊形邊數">
                {[4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => (
                  <option key={n} value={n}>
                    {n} 邊
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="sketch-group">
            {COLORS.map((c, i) => (
              <button key={c} type="button" className={`fe-swatch ${color === c ? "on" : ""}`} style={{ background: c }} onClick={() => setColor(c)} aria-label={`${COLOR_NAMES[i]}色`} title={`${COLOR_NAMES[i]}色`} />
            ))}
            {tool === "eraser"
              ? ERASER_SIZES.map((s, i) => (
                  <button key={s} type="button" className={`fe-tool ${eraser === s ? "on" : ""}`} onClick={() => setEraser(s)} title={`${ERASER_NAMES[i]}的橡皮擦`}>
                    {ERASER_NAMES[i]}
                  </button>
                ))
              : WIDTHS.map((w, i) => (
                  <button key={w} type="button" className={`fe-tool ${shownWidth === w ? "on" : ""}`} onClick={() => pickWidth(w)} title={`${WIDTH_NAMES[i]}的筆畫（選到形狀時改它）`}>
                    {WIDTH_NAMES[i]}
                  </button>
                ))}
            {tool !== "eraser" && <LineStyleControls dash={shownDash} onDash={pickDash} />}
          </div>
          <div className="sketch-group">
            <button type="button" className={`fe-tool ${panel === "axes2d" ? "on" : ""}`} onClick={() => setPanel("axes2d")} title="2D 坐標軸：設定範圍、軸名稱後放到畫布，可以拖曳、縮放">
              ⊥ 坐標軸
            </button>
            <button type="button" className={`fe-tool ${panel === "axes3d" ? "on" : ""}`} onClick={() => setPanel("axes3d")} title="3D 坐標軸（x、y、z）：放到畫布後可以拖曳、縮放">
              ⟂ 3D 軸
            </button>
          </div>
          <FillControls
            className="sketch-group"
            colors={COLORS}
            names={COLOR_NAMES}
            fill={shownFill}
            alpha={shownAlpha}
            outline={shownOutline}
            onFill={pickFill}
            onAlpha={pickAlpha}
            onOutline={pickOutline}
          />
          <div className="sketch-group">
            <button type="button" className="fe-tool" onClick={doUndo} title="復原（Ctrl+Z）">
              ↶ 復原
            </button>
            <button type="button" className="fe-tool" onClick={doRedo} disabled={!history.redo} title="重做（Ctrl+Y）">
              ↷ 重做
            </button>
            <button type="button" className="fe-tool" onClick={clearAll} title="全部清除（可以復原）">
              🗑 清除
            </button>
            <button type="button" className={`fe-tool ${grid ? "on" : ""}`} onClick={() => setGrid(!grid)} title="淡灰色方格背景（會一起存進圖片）">
              ▦ 方格
            </button>
          </div>
        </div>
        <div className="sketch-body">
          {/* 一直放著（沒選取時是空的一條），換工具時畫布不會上下跳 */}
          <SelectionBar info={sel} onDelete={deleteSelected} onRegular={pickRegular} poly={polyActions} />
          <div className={`sketch-stage ${grid ? "grid" : ""}`} ref={stageRef} style={{ aspectRatio: `${W} / ${H}` }}>
            <canvas
              ref={rasterRef}
              className={`sketch-raster ${tool === "eraser" ? "erasing" : ""}`}
              style={tool === "eraser" ? { cursor: eraserCursor(eraser * scale) } : undefined}
              width={W}
              height={H}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
            />
            {/* 筆、橡皮擦時上層不接收指標；剛放上去的坐標軸還選著時接收（拖曳、縮放；點到其他地方就定下來） */}
            <div className={`sketch-vector ${SHAPES.includes(tool) || sel ? "" : "passive"}`}>
              <canvas ref={fabricElRef} />
            </div>
          </div>
          {panel && <DslPanel key={panel} preset={panel} defaultGrid={false} onCancel={() => setPanel(null)} onOk={insertAxes} />}
        </div>
        <p className="muted small">形狀畫好後可以拖曳頂點、調整大小；在線上按兩下加點、在點上按兩下刪點，每一段中間的小方塊點一下切換直線／曲線，點一下節點可以設尖角／圓順；矩形上邊的小菱形左右拖曳變成平行四邊形；按住 Shift 拉出正方形、正圓、正三角形、正多邊形和水平、垂直、45° 的線；方向鍵微調剛畫的形狀、剛放的坐標軸（Shift 一次移 10）；坐標軸可以拖曳、拉四個角縮放。點到其他地方、換工具或按「完成」就定下來。</p>
      </div>
    </Modal>
  );
}

/**
 * 坐標軸只能等比例縮放：只留四個角，按住 Shift 也一樣（Fabric 拉角時按 Shift 會換成自由縮放；
 * 只藏四邊的控制點擋不住，2026-11-23 複查：橫向 1.20 倍、縱向 1.04 倍）。拉角的時候暫時不認 Shift
 */
export function keepProportions(o: FabricObject): void {
  o.setControlsVisibility({ ml: false, mr: false, mt: false, mb: false });
  for (const k of ["tl", "tr", "bl", "br"]) {
    o.controls[k].actionHandler = (...args: Parameters<typeof controlsUtils.scalingEqually>) => {
      const canvas = args[1].target.canvas;
      const key = canvas?.uniScaleKey;
      if (canvas) canvas.uniScaleKey = null;
      try {
        return controlsUtils.scalingEqually(...args);
      } finally {
        if (canvas) canvas.uniScaleKey = key;
      }
    };
  }
}

/** 選取工具列要顯示的資訊 */
function infoOf(fc: Canvas): SelectionInfo | null {
  const o = fc.getActiveObject();
  if (!o) return null;
  const fill = fillState([o]) ?? undefined;
  // 線型、粗細；變正的按鈕（SPEC §11.2.4）
  const stroke = strokeState([o]) ?? undefined;
  const regular = regularActions(o);
  return o instanceof WbPoly ? { count: 1, poly: polyInfo(o), fill, stroke, regular } : { count: 1, fill, stroke, regular: regular.length ? regular : undefined };
}

/** 橡皮擦的游標：實際大小（螢幕像素）的圓圈，白、深兩圈在深淺底上都看得到；瀏覽器的游標最大 128px */
export function eraserCursor(diameter: number): string {
  const d = Math.max(6, Math.min(120, Math.round(diameter)));
  const s = d + 4;
  const c = s / 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}"><circle cx="${c}" cy="${c}" r="${d / 2}" fill="none" stroke="#ffffff" stroke-width="3"/><circle cx="${c}" cy="${c}" r="${d / 2}" fill="none" stroke="#1f2937" stroke-width="1"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${Math.round(c)} ${Math.round(c)}, cell`;
}

function drawGrid(ctx: CanvasRenderingContext2D) {
  ctx.save();
  ctx.strokeStyle = "#e5e7eb";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = GRID; x < W; x += GRID) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, H);
  }
  for (let y = GRID; y < H; y += GRID) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(W, y + 0.5);
  }
  ctx.stroke();
  ctx.restore();
}
