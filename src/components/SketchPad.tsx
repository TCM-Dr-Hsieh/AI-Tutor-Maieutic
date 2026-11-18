/**
 * ✏️ 手寫視窗（SPEC §12.6）：快速手繪草稿，存成 PNG 放進對話框，請 AI 在白板上完善它。
 *
 * - 下層是點陣畫布：筆（觸控筆的壓力決定粗細）、橡皮擦。
 * - 上層是 Fabric：形狀工具（線、箭頭、曲線、矩形、圓、三角形、多邊形）畫的當下是向量，可以拖曳頂點、調整大小；
 *   點到畫布其他地方、換工具或按「完成」時，就畫進點陣圖（之後不能再拖頂點，但可以復原）。
 */
import { useEffect, useRef, useState } from "react";
import { Canvas, Ellipse, FabricObject, Line, Rect, type TPointerEventInfo } from "fabric";
import Modal from "./Modal";
import { WbPoly } from "../figure/shapes";
import { initialCurve, isoTriangle, regularPolygon } from "../figure/curves";

/** 畫布大小（像素）：輸出就是這個大小 */
const W = 1000;
const H = 680;
const GRID = 40;
const MAX_UNDO = 20;

type Tool = "pen" | "eraser" | "line" | "arrow" | "curve" | "rect" | "ellipse" | "triangle" | "polygon";

const COLORS = ["#1f2937", "#2563eb", "#dc2626", "#16a34a"];
const COLOR_NAMES = ["黑", "藍", "紅", "綠"];
const WIDTHS = [2, 4, 8];
const WIDTH_NAMES = ["細", "中", "粗"];

const TOOLS: Array<{ id: Tool; label: string; title: string }> = [
  { id: "pen", label: "✒ 筆", title: "手寫（觸控筆的壓力決定粗細）" },
  { id: "eraser", label: "▱ 橡皮擦", title: "擦掉（只擦已經畫好的部分）" },
  { id: "line", label: "╱ 線", title: "直線：畫完可以拖曳兩端" },
  { id: "arrow", label: "→ 箭頭", title: "箭頭" },
  { id: "curve", label: "〰 曲線", title: "曲線：畫完可以拖曳中間的點" },
  { id: "rect", label: "▭ 矩形", title: "矩形" },
  { id: "ellipse", label: "◯ 圓", title: "圓、橢圓" },
  { id: "triangle", label: "△ 三角形", title: "三角形：畫完可以拖曳三個頂點" },
  { id: "polygon", label: "⬠ 多邊形", title: "多邊形：畫完可以拖曳每個頂點" },
];

const SHAPES: Tool[] = ["line", "arrow", "curve", "rect", "ellipse", "triangle", "polygon"];

export default function SketchPad(props: { onDone(png: Blob): void; onCancel(): void }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const rasterRef = useRef<HTMLCanvasElement>(null);
  const fabricElRef = useRef<HTMLCanvasElement>(null);
  const fabricRef = useRef<Canvas | null>(null);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(WIDTHS[1]);
  const [sides, setSides] = useState(5);
  const [grid, setGrid] = useState(false);
  const [history, setHistory] = useState({ undo: 0, redo: 0 });
  const [busy, setBusy] = useState(false);
  const undo = useRef<ImageData[]>([]);
  const redo = useRef<ImageData[]>([]);
  const st = useRef({ tool, color, width, sides });
  st.current = { tool, color, width, sides };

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
    } finally {
      committing.current = false;
    }
  };

  // ---- 上層 Fabric：形狀工具 ----
  useEffect(() => {
    const fc = new Canvas(fabricElRef.current!, { width: W, height: H, enableRetinaScaling: false, preserveObjectStacking: true, selection: false });
    fabricRef.current = fc;
    const fit = () => {
      const avail = stageRef.current?.clientWidth ?? W;
      const scale = Math.min(1, avail / W);
      fc.setDimensions({ width: `${W * scale}px`, height: `${H * scale}px` }, { cssOnly: true });
    };
    fit();
    const ro = new ResizeObserver(fit);
    if (stageRef.current) ro.observe(stageRef.current);

    let drawing: { obj: FabricObject; x0: number; y0: number } | null = null;
    const pt = (opt: TPointerEventInfo) => opt.scenePoint ?? fc.getScenePoint(opt.e);
    fc.on("mouse:down", (opt) => {
      const { tool: t, color: c, width: w } = st.current;
      if (!SHAPES.includes(t)) return;
      if (opt.target) return; // 點到剛畫的形狀：拖曳頂點、移動
      commit(); // 點到其他地方：剛畫的形狀畫進點陣圖
      const p = pt(opt);
      const origin = { originX: "left" as const, originY: "top" as const };
      const obj: FabricObject =
        t === "line" || t === "arrow" || t === "curve"
          ? new Line([p.x, p.y, p.x, p.y], { stroke: c, strokeWidth: w, strokeLineCap: "round", selectable: false, evented: false })
          : t === "ellipse"
            ? new Ellipse({ ...origin, left: p.x, top: p.y, rx: 1, ry: 1, fill: "transparent", stroke: c, strokeWidth: w, selectable: false, evented: false })
            : new Rect({ ...origin, left: p.x, top: p.y, width: 1, height: 1, fill: "transparent", stroke: c, strokeWidth: t === "rect" ? w : 1, strokeDashArray: t === "rect" ? undefined : [5, 4], selectable: false, evented: false });
      fc.add(obj);
      drawing = { obj, x0: p.x, y0: p.y };
    });
    fc.on("mouse:move", (opt) => {
      if (!drawing) return;
      const p = pt(opt);
      const { obj, x0, y0 } = drawing;
      if (obj instanceof Line) obj.set({ x2: p.x, y2: p.y });
      else if (obj instanceof Ellipse) obj.set({ left: Math.min(x0, p.x), top: Math.min(y0, p.y), rx: Math.abs(p.x - x0) / 2, ry: Math.abs(p.y - y0) / 2 });
      else obj.set({ left: Math.min(x0, p.x), top: Math.min(y0, p.y), width: Math.abs(p.x - x0), height: Math.abs(p.y - y0) });
      obj.setCoords();
      fc.requestRenderAll();
    });
    fc.on("mouse:up", () => {
      if (!drawing) return;
      const { obj } = drawing;
      drawing = null;
      fc.remove(obj);
      const tiny = obj instanceof Line ? Math.hypot((obj.x2 ?? 0) - (obj.x1 ?? 0), (obj.y2 ?? 0) - (obj.y1 ?? 0)) < 4 : (obj.width ?? 0) < 3 && (obj.height ?? 0) < 3;
      if (tiny) return;
      const { tool: t, color: c, width: w, sides: n } = st.current;
      const style = { stroke: c, strokeWidth: w };
      const box = { left: obj.left ?? 0, top: obj.top ?? 0, width: obj.width ?? 0, height: obj.height ?? 0 };
      let created: FabricObject;
      if (obj instanceof Line) {
        const a = { x: obj.x1 ?? 0, y: obj.y1 ?? 0 };
        const b = { x: obj.x2 ?? 0, y: obj.y2 ?? 0 };
        created = t === "curve" ? new WbPoly(initialCurve(a, b), { ...style, fill: "", curve: "smooth", shapeKind: "curve" }) : new WbPoly([a, b], { ...style, fill: "", shapeKind: "line", arrowEnd: t === "arrow" });
      } else if (t === "triangle") created = new WbPoly(isoTriangle(box), { ...style, fill: "transparent", closed: true, shapeKind: "triangle" });
      else if (t === "polygon") created = new WbPoly(regularPolygon(n, box), { ...style, fill: "transparent", closed: true, shapeKind: "polygon" });
      else {
        obj.set({ selectable: true, evented: true, strokeDashArray: undefined, stroke: c, strokeWidth: w });
        created = obj;
      }
      fc.add(created);
      fc.setActiveObject(created);
      fc.requestRenderAll();
    });
    // 點到空白處：剛畫的形狀畫進點陣圖
    fc.on("selection:cleared", () => commit());
    return () => {
      ro.disconnect();
      void fc.dispose();
      fabricRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 換到筆、橡皮擦：剛畫的形狀畫進點陣圖；上層不接收觸控（讓下層的點陣畫布接收）
  useEffect(() => {
    if (!SHAPES.includes(tool)) commit();
    const wrapper = fabricElRef.current?.parentElement;
    if (wrapper) wrapper.style.pointerEvents = SHAPES.includes(tool) ? "auto" : "none";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool]);

  // ---- 下層點陣畫布：筆、橡皮擦 ----
  const stroke = useRef<{ x: number; y: number; id: number } | null>(null);
  const toCanvas = (e: { clientX: number; clientY: number }) => {
    const r = rasterRef.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height };
  };
  const lineWidth = (e: PointerEvent | React.PointerEvent) => {
    const { tool: t, width: w } = st.current;
    if (t === "eraser") return w * 5;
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
  const clearAll = () => {
    fabricRef.current?.clear();
    snapshot();
    raster().clearRect(0, 0, W, H);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) doRedo();
        else doUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        doRedo();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        const fc = fabricRef.current;
        const o = fc?.getActiveObject();
        if (fc && o && !(e.target instanceof HTMLInputElement)) {
          fc.remove(o);
          fc.requestRenderAll();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- 完成：白底（＋方格）＋手寫 → PNG ----
  const finish = async () => {
    commit();
    setBusy(true);
    try {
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
            {WIDTHS.map((w, i) => (
              <button key={w} type="button" className={`fe-tool ${width === w ? "on" : ""}`} onClick={() => setWidth(w)} title={`${WIDTH_NAMES[i]}的筆畫`}>
                {WIDTH_NAMES[i]}
              </button>
            ))}
          </div>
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
        <div className={`sketch-stage ${grid ? "grid" : ""}`} ref={stageRef} style={{ aspectRatio: `${W} / ${H}` }}>
          <canvas
            ref={rasterRef}
            className={`sketch-raster ${tool === "eraser" ? "erasing" : ""}`}
            width={W}
            height={H}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          />
          <div className="sketch-vector">
            <canvas ref={fabricElRef} />
          </div>
        </div>
        <p className="muted small">形狀畫好後可以拖曳頂點、調整大小；點到其他地方、換工具或按「完成」就定下來。</p>
      </div>
    </Modal>
  );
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
