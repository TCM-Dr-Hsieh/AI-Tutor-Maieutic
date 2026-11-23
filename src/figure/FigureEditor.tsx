/**
 * 圖案編輯視窗（Fabric.js）：類似小畫家，但支援科學繪圖。
 * - 手繪筆、直線、箭頭、矩形、圓、三角形、文字
 * - 公式標籤（LaTeX，MathJax 轉成向量）
 * - 2D / 3D 坐標軸、函數圖形（用繪圖 DSL 產生精確向量圖，雙擊可重新設定）
 * - 貼上 / 上傳圖片
 * - AI 產圖（描述 → LLM 改寫成完整產圖 prompt → 產圖模型）、AI 美化（把目前畫面交給產圖模型重畫）
 * - 視窗內 undo / redo；按「完成並存檔」才算一個 diff 點
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ActiveSelection, Canvas, Ellipse, FabricImage, FabricObject, Group, IText, Line, PencilBrush, Point, Rect, Triangle, util, type TPointerEventInfo } from "fabric";
import ImageDialog from "../components/ImageDialog";
import { contentBox } from "./trim";
import { addSlantControl, NODE_EVENT, prepareObject, WbPoly } from "./shapes";
import { ellipsePoints, initialCurve, isoTriangle, regularPolygon } from "./curves";
import SelectionBar, { type SelectionInfo } from "./SelectionBar";
import { clearActiveNode, deleteActiveNode, editPointAt, makePolyActions, polyInfo } from "./polyEdit";
import { applyFill, applyFillAlpha, applyOutline, DEFAULT_FILL_ALPHA, fillState, shapeStyle } from "./fill";
import FillControls from "./FillControls";
import SciencePanel from "./SciencePanel";
import { renderFigure, type FigureSpec } from "./dsl";
import { texToSvg } from "./tex";
import { readFigureMeta, stripFigureMeta, wrapFigure, type FigureMeta } from "./svgFile";
import { compressImage, readFileAsDataUrl, svgToPngDataUrl, type CropRect } from "./browser";
import { coverFit } from "./imageFigure";
import { placeRefinedImage, selectionAfterSwap, stillOnCanvas } from "./swapImage";

/** 微調等 AI 的時候原圖刪掉了 */
const REFINE_TARGET_GONE = "原本的圖在等 AI 的時候刪掉了，微調的結果沒有放上去。";
/** 裁切視窗開著的時候，那張圖被換掉了 */
const CROP_TARGET_GONE = "這次的裁切沒有套用：要裁切的那張圖在裁切的時候已經換成 AI 微調的結果（或不在畫布上了）。請選新的圖，再按一次「⬚ 裁切」。";

FabricObject.customProperties = ["wbData"];

type Tool = "select" | "pen" | "line" | "arrow" | "curve" | "rect" | "ellipse" | "triangle" | "polygon" | "loop" | "text";

/** 拉框畫出的曲環有幾個點 */
const LOOP_POINTS = 6;

/** App 自己的剪貼簿（SPEC §11.2）：App 開著時有效，可以從一張圖複製、貼到另一張圖 */
let clipboard: { obj: FabricObject; pastes: number } | null = null;

/** ai 的 photo：從插入的圖片微調來的，再微調時照插入的圖片處理（SPEC §11.4） */
type WbData = { kind: "latex"; tex: string } | { kind: "dsl"; spec: FigureSpec; preset: "axes2d" | "axes3d" | "function" | "science" } | { kind: "ai"; prompt: string; photo?: true };

export interface FigureAi {
  /** 把玩家的簡短描述改寫成完整的英文產圖 prompt */
  expandPrompt(description: string, subjectHint: string, signal?: AbortSignal): Promise<string>;
  /** 產圖（可附參考圖），回傳壓縮後的 data URL 與尺寸。關閉視窗時 signal 會中止，草圖不會再送出 */
  generate(prompt: string, referencePng?: string, signal?: AbortSignal): Promise<{ dataUrl: string; width: number; height: number }>;
  /** AI 微調（SPEC §11）：把「原始 prompt＋圖說＋要改的地方」改寫成完整的英文產圖 prompt */
  refinePrompt(original: string, caption: string, request: string, subjectHint: string, signal?: AbortSignal): Promise<string>;
  /**
   * 微調插入的圖片、講義的圖（SPEC §11.4，沒有原始 prompt）：看得懂圖的模型先看原圖（PNG）寫產圖 prompt，
   * 看不到圖時直接把要改的地方交給產圖模型。keepText：圖上原本的文字保留
   */
  refineFromImage(imagePng: string, caption: string, request: string, subjectHint: string, keepText: boolean, signal?: AbortSignal): Promise<string>;
  /** 有產圖模型（免費模式沒有：AI 產圖、AI 美化、AI 微調停用） */
  canGenerate: boolean;
  /** 🏷 請 AI 重新標註：標籤文字不變，重新放到圖上正確的位置 */
  relabel(imageDataUrl: string, labels: Array<{ text: string; at: number[]; pointTo?: number[] }>, signal?: AbortSignal): Promise<Array<{ text: string; at: number[]; pointTo?: number[] }>>;
}

export interface FigureEditorProps {
  /** 既有圖檔（SVG 文字）；新圖則為 undefined */
  initialSvg?: string;
  initialCaption?: string;
  ai: FigureAi | null;
  subjectHint: string;
  onSave(svg: string, caption: string): void;
  onCancel(): void;
}

const W = 860;
const H = 560;

/**
 * 編輯時的輔助方格（SPEC §11.2）：關／疏／中／密，間距（畫布像素）約是畫布寬的 1/10、1/20、1/40。
 * 只畫在編輯畫面上（Fabric 外框裡、兩層畫布之間的一層），存到白板的圖檔不會有；選擇記在這台裝置。
 */
export type GridMode = "off" | "sparse" | "medium" | "dense";
export const GRID_STEP: Record<Exclude<GridMode, "off">, number> = { sparse: 80, medium: 40, dense: 20 };
const GRID_ORDER: GridMode[] = ["off", "sparse", "medium", "dense"];
const GRID_LABEL: Record<GridMode, string> = { off: "關", sparse: "疏", medium: "中", dense: "密" };
const GRID_KEY = "wb.figureGrid.v1";

export function loadGridMode(): GridMode {
  try {
    const v = localStorage.getItem(GRID_KEY);
    return GRID_ORDER.includes(v as GridMode) ? (v as GridMode) : "off";
  } catch {
    return "off";
  }
}

/** 方格層的背景大小（百分比，跟著畫布縮放）；關閉時回傳 null */
export function gridBackgroundSize(mode: GridMode): string | null {
  if (mode === "off") return null;
  const s = GRID_STEP[mode];
  return `${(s / W) * 100}% ${(s / H) * 100}%`;
}

function paintGrid(el: HTMLDivElement | null, mode: GridMode): void {
  if (!el) return;
  const size = gridBackgroundSize(mode);
  el.style.display = size ? "block" : "none";
  if (size) el.style.backgroundSize = size;
}
const COLORS = ["#1f2937", "#dc2626", "#2563eb", "#059669", "#d97706", "#7c3aed", "#ffffff"];

/** 選取中的物件 → 選取工具列要顯示的按鈕 */
/** 可以在圖案視窗裡裁切的圖片：插入的圖片、AI 產圖與美化的結果（公式、坐標軸、科學繪圖不行） */
function croppable(o: FabricObject | null | undefined): o is FabricImage {
  if (!(o instanceof FabricImage)) return false;
  const kind = (o as FabricImage & { wbData?: WbData }).wbData?.kind;
  return kind === undefined || kind === "ai";
}

/** 微調時照插入的圖片處理：插入的圖片，或從它微調來的（AI 產的圖本來就沒有字，不問要不要去掉） */
function refinesAsPhotoObject(o: FabricImage): boolean {
  const d = (o as FabricImage & { wbData?: WbData }).wbData;
  return !d || (d.kind === "ai" && d.photo === true);
}

/** 圖片看得到的範圍（裁切過的就是裁切後的）轉成 PNG：插入的圖片微調時的參考圖（SPEC §11.4） */
function visibleImagePng(img: FabricImage): string {
  const el = img.getElement() as CanvasImageSource;
  const w = Math.max(1, Math.round(img.width));
  const h = Math.max(1, Math.round(img.height));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d")!.drawImage(el, img.cropX ?? 0, img.cropY ?? 0, w, h, 0, 0, w, h);
  return c.toDataURL("image/png");
}

/** 存檔時內容外面留的空白（畫布單位） */
const TRIM_MARGIN = 16;

/** 畫布上內容的範圍（加上留白）；空白的畫布回傳 null */
function trimmedBox(canvas: Canvas) {
  const el = canvas.toCanvasElement(1);
  const ctx = el.getContext("2d");
  if (!ctx || !el.width || !el.height) return null;
  const { data } = ctx.getImageData(0, 0, el.width, el.height);
  return contentBox(data, el.width, el.height, { scale: el.width / W, margin: TRIM_MARGIN });
}

function selectionInfo(canvas: Canvas): SelectionInfo | null {
  const objs = canvas.getActiveObjects();
  if (!objs.length) return null;
  const o = objs.length === 1 ? objs[0] : null;
  const fill = fillState(objs) ?? undefined;
  if (croppable(o)) return { count: 1, image: true };
  if (o instanceof WbPoly) return { count: 1, poly: polyInfo(o), fill };
  return { count: objs.length, fill };
}

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** LaTeX → 帶像素尺寸的 SVG（給 Fabric 當圖片） */
function texImageSvg(tex: string, fontPx = 22, color = "#1f2937"): { svg: string; w: number; h: number } {
  const t = texToSvg(tex);
  const ex = fontPx / 2;
  const w = Math.max(4, t.widthEx * ex);
  const h = Math.max(4, t.heightEx * ex);
  const svg = t.svg
    .replace(/width="[\d.]+ex"/, `width="${w}"`)
    .replace(/height="[\d.]+ex"/, `height="${h}"`)
    .replace(/style="[^"]*"/, `style="color:${color}"`)
    .replace(/currentColor/g, color);
  return { svg, w, h };
}

export default function FigureEditor(props: FigureEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const gridElRef = useRef<HTMLDivElement | null>(null);
  const [grid, setGrid] = useState<GridMode>(loadGridMode);
  const gridRef = useRef(grid);
  gridRef.current = grid;
  // 輔助方格：關閉時隱藏，其他依間距設定背景大小（畫布建立時也套用一次，見初始化）
  useEffect(() => paintGrid(gridElRef.current, grid), [grid]);
  const canvasElRef = useRef<HTMLCanvasElement>(null);
  const canvasRef = useRef<Canvas | null>(null);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState("#1f2937");
  const [width, setWidth] = useState(3);
  /** 之後畫的封閉圖形的填色（null：不填色）、濃淡、框線 */
  const [fillColor, setFillColor] = useState<string | null>(null);
  const [fillAlpha, setFillAlpha] = useState(DEFAULT_FILL_ALPHA);
  const [outline, setOutline] = useState(true);
  const [caption, setCaption] = useState(props.initialCaption ?? "");
  /** 存檔時保留整張畫布（預設裁掉空白邊） */
  const [keepFull, setKeepFull] = useState(() => !!(props.initialSvg && readFigureMeta(props.initialSvg)?.fullCanvas));
  /** 正在裁切的圖片 */
  const [cropping, setCropping] = useState<{ img: FabricImage; src: string; size: { width: number; height: number }; initial?: CropRect } | null>(null);
  const [sides, setSides] = useState(5);
  const sidesRef = useRef(5);
  sidesRef.current = sides;
  const [sel, setSel] = useState<SelectionInfo | null>(null);
  const [canPaste, setCanPaste] = useState(!!clipboard);
  const [panel, setPanel] = useState<null | "latex" | "axes2d" | "axes3d" | "function" | "science" | "ai" | "beautify" | "refine">(null);
  /** 選取中的圖片（插入的、AI 產的；可以「🪄 微調這張圖」，SPEC §11、§11.4） */
  const [selectedImage, setSelectedImage] = useState<FabricImage | null>(null);
  /**
   * 微調面板是替哪一張圖開的（開面板時記下）：之後選了別的圖、舊的微調做完換了選取，開始時都還是這一張
   * （第 66 輪後第 6 次複查：開始時讀當下選取的圖，把 A 的結果送出去、又換掉 A，B 沒有改到）
   */
  const [refineTarget, setRefineTarget] = useState<FabricImage | null>(null);
  /** 「🪄 微調這張圖」每按一次就是一次新的開啟（替另一張圖開，面板從空白開始） */
  const [refineOpening, setRefineOpening] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [historyInfo, setHistoryInfo] = useState({ canUndo: false, canRedo: false });
  const editingRef = useRef<FabricObject | null>(null);
  const undoStack = useRef<string[]>([]);
  const redoStack = useRef<string[]>([]);
  const restoring = useRef(false);
  const aiAbort = useRef<AbortController | null>(null);
  const toolRef = useRef<Tool>(tool);
  const styleRef = useRef({ color, width, fillColor, fillAlpha, outline });
  toolRef.current = tool;
  styleRef.current = { color, width, fillColor, fillAlpha, outline };

  // ---- 初始化 ----
  useEffect(() => {
    const el = canvasElRef.current!;
    const canvas = new Canvas(el, { width: W, height: H, backgroundColor: "#ffffff", preserveObjectStacking: true, enableRetinaScaling: true });
    canvasRef.current = canvas;
    // 輔助方格：放在 Fabric 外框裡、下層畫布（圖形）與上層畫布（選取框、把手）之間，不接收滑鼠；匯出只用下層畫布，不會有方格
    const gridEl = document.createElement("div");
    gridEl.className = "fe-grid";
    canvas.wrapperEl.insertBefore(gridEl, canvas.upperCanvasEl);
    gridElRef.current = gridEl;
    paintGrid(gridEl, gridRef.current);
    // 開發模式的測試入口：自動化測試可以檢查畫布上的物件
    if (import.meta.env.DEV) {
      const dev = ((window as unknown as { __aiTutorDev?: Record<string, unknown> }).__aiTutorDev ??= {});
      dev.figureCanvas = canvas;
    }
    const fit = () => {
      const avail = hostRef.current?.clientWidth ?? W;
      const scale = Math.min(1, avail / W);
      canvas.setDimensions({ width: `${W * scale}px`, height: `${H * scale}px` }, { cssOnly: true });
    };
    fit();
    const ro = new ResizeObserver(fit);
    if (hostRef.current) ro.observe(hostRef.current);

    const snapshot = () => {
      if (restoring.current) return;
      undoStack.current.push(JSON.stringify(canvas.toObject(["wbData"])));
      if (undoStack.current.length > 60) undoStack.current.shift();
      redoStack.current = [];
      setHistoryInfo({ canUndo: undoStack.current.length > 1, canRedo: false });
    };
    canvas.on("object:added", snapshot);
    canvas.on("object:modified", snapshot);
    canvas.on("object:removed", snapshot);

    // 載入既有圖
    (async () => {
      restoring.current = true;
      try {
        const meta = props.initialSvg ? readFigureMeta(props.initialSvg) : null;
        if (meta?.origin === "editor" && meta.fabric) {
          await canvas.loadFromJSON(meta.fabric as Record<string, unknown>);
          canvas.forEachObject(prepareObject);
        } else if (props.initialSvg) {
          // agent 畫的圖或 AI 產圖：整張當成一個可移動、縮放的底圖
          const svg = stripFigureMeta(props.initialSvg);
          const img = await FabricImage.fromURL(svgDataUrl(svg));
          const scale = Math.min(1, (W - 40) / (img.width || W), (H - 40) / (img.height || H));
          img.set({ left: W / 2, top: H / 2, originX: "center", originY: "center", scaleX: scale, scaleY: scale });
          canvas.add(img);
        }
        canvas.backgroundColor = "#ffffff";
        canvas.requestRenderAll();
      } catch (e) {
        setError(`載入圖檔失敗：${(e as Error).message}`);
      } finally {
        restoring.current = false;
        undoStack.current = [JSON.stringify(canvas.toObject(["wbData"]))];
        setHistoryInfo({ canUndo: false, canRedo: false });
      }
    })();

    // ---- 畫形狀 ----
    let drawing: { obj: FabricObject; x0: number; y0: number } | null = null;
    const pt = (opt: TPointerEventInfo) => opt.scenePoint ?? canvas.getScenePoint(opt.e);
    canvas.on("mouse:down", (opt) => {
      // 點到圖形本身（不是節點、小方塊）：取消選取節點
      if (opt.target instanceof WbPoly && !opt.transform?.corner && clearActiveNode(opt.target)) setSel(selectionInfo(canvas));
      const t = toolRef.current;
      if (t === "select" || t === "pen") return;
      if (opt.target && t === "text") return;
      const p = pt(opt);
      const { color: c, width: w } = styleRef.current;
      let obj: FabricObject | null = null;
      // Fabric 7 預設以中心為原點；拖曳畫形狀時用左上角比較直觀
      const origin = { originX: "left" as const, originY: "top" as const };
      if (t === "line" || t === "arrow" || t === "curve") obj = new Line([p.x, p.y, p.x, p.y], { stroke: c, strokeWidth: w, strokeLineCap: "round", selectable: false });
      if (t === "polygon") obj = new Rect({ ...origin, left: p.x, top: p.y, width: 1, height: 1, fill: "transparent", stroke: c, strokeWidth: 1, strokeDashArray: [5, 4], selectable: false });
      if (t === "loop") obj = new Ellipse({ ...origin, left: p.x, top: p.y, rx: 1, ry: 1, fill: "transparent", stroke: c, strokeWidth: 1, strokeDashArray: [5, 4], selectable: false });
      if (t === "rect") obj = new Rect({ ...origin, left: p.x, top: p.y, width: 1, height: 1, fill: "transparent", stroke: c, strokeWidth: w, selectable: false });
      if (t === "ellipse") obj = new Ellipse({ ...origin, left: p.x, top: p.y, rx: 1, ry: 1, fill: "transparent", stroke: c, strokeWidth: w, selectable: false });
      if (t === "triangle") obj = new Triangle({ ...origin, left: p.x, top: p.y, width: 1, height: 1, fill: "transparent", stroke: c, strokeWidth: w, selectable: false });
      if (t === "text") {
        const text = new IText("文字", { ...origin, left: p.x, top: p.y, fontSize: 24, fill: c, fontFamily: "'Noto Sans TC','PingFang TC','Microsoft JhengHei',sans-serif" });
        canvas.add(text);
        canvas.setActiveObject(text);
        text.enterEditing();
        text.selectAll();
        setTool("select");
        return;
      }
      if (!obj) return;
      restoring.current = true; // 拖曳過程不要記 undo
      canvas.add(obj);
      restoring.current = false;
      drawing = { obj, x0: p.x, y0: p.y };
    });
    canvas.on("mouse:move", (opt) => {
      if (!drawing) return;
      const p = pt(opt);
      const { obj, x0, y0 } = drawing;
      const t = toolRef.current;
      if (obj instanceof Line) obj.set({ x2: p.x, y2: p.y });
      else if (obj instanceof Ellipse) obj.set({ left: Math.min(x0, p.x), top: Math.min(y0, p.y), rx: Math.abs(p.x - x0) / 2, ry: Math.abs(p.y - y0) / 2 });
      else obj.set({ left: Math.min(x0, p.x), top: Math.min(y0, p.y), width: Math.abs(p.x - x0), height: Math.abs(p.y - y0) });
      void t;
      obj.setCoords();
      canvas.requestRenderAll();
    });
    canvas.on("mouse:up", () => {
      if (!drawing) return;
      const { obj } = drawing;
      drawing = null;
      restoring.current = true;
      canvas.remove(obj);
      restoring.current = false;
      const tiny = obj instanceof Line ? Math.hypot((obj.x2 ?? 0) - (obj.x1 ?? 0), (obj.y2 ?? 0) - (obj.y1 ?? 0)) < 4 : (obj.width ?? 0) < 3 && (obj.height ?? 0) < 3;
      if (tiny) return;
      obj.set({ selectable: true, evented: true });
      let created: FabricObject = obj;
      const t = toolRef.current;
      const s = styleRef.current;
      const style = { stroke: s.color, strokeWidth: s.width };
      // 封閉圖形：目前的填色、框線（沒有填色時一定有框線）
      const closedStyle = { ...style, ...shapeStyle(s.fillColor ? { color: s.fillColor, alpha: s.fillAlpha } : null, s.outline, s.color) };
      const box = { left: obj.left ?? 0, top: obj.top ?? 0, width: obj.width ?? 0, height: obj.height ?? 0 };
      // 線、曲線、三角形、多邊形、曲環：可以拖曳頂點、每一段改直／曲的圖形（SPEC §11.2）
      if (obj instanceof Line && (t === "line" || t === "arrow" || t === "curve")) {
        const a = { x: obj.x1 ?? 0, y: obj.y1 ?? 0 };
        const b = { x: obj.x2 ?? 0, y: obj.y2 ?? 0 };
        created =
          t === "curve"
            ? new WbPoly(initialCurve(a, b), { ...style, fill: "", segs: ["curve", "curve"], shapeKind: "line" })
            : new WbPoly([a, b], { ...style, fill: "", shapeKind: "line", arrowEnd: t === "arrow" });
      } else if (t === "triangle") created = new WbPoly(isoTriangle(box), { ...closedStyle, closed: true, shapeKind: "triangle" });
      else if (t === "polygon") created = new WbPoly(regularPolygon(sidesRef.current, box), { ...closedStyle, closed: true, shapeKind: "loop" });
      else if (t === "loop") created = new WbPoly(ellipsePoints(LOOP_POINTS, box), { ...closedStyle, closed: true, shapeKind: "loop", segs: Array(LOOP_POINTS).fill("curve") });
      else {
        obj.set(closedStyle);
        if (obj instanceof Rect) addSlantControl(obj);
      }
      canvas.add(created);
      // 畫完一個形狀就回到「選取」並選中它（同 Excalidraw / PowerPoint），
      // 這樣接著按住它是移動，而不是又畫出一個新的形狀。
      canvas.setActiveObject(created);
      canvas.requestRenderAll();
      setTool("select");
    });
    canvas.on("path:created", () => {
      /* object:added 已記錄 */
    });
    // 雙擊公式 / 坐標軸 / 函數：重新編輯
    // 選到一張圖片（插入的、AI 產的；公式、坐標軸、科學繪圖不算）時，工具列顯示「🪄 微調這張圖」
    const onSelect = () => {
      setSel(selectionInfo(canvas));
      const objs = canvas.getActiveObjects();
      const o = objs.length === 1 ? objs[0] : null;
      setSelectedImage(croppable(o) ? o : null);
    };
    canvas.on("selection:created", onSelect);
    canvas.on("selection:updated", (opt) => {
      opt.deselected?.forEach((o) => o instanceof WbPoly && (o.activeNode = -1));
      onSelect();
    });
    canvas.on("selection:cleared", (opt) => {
      opt.deselected?.forEach((o) => o instanceof WbPoly && (o.activeNode = -1));
      onSelect();
    });
    // 點一下節點：選取工具列換成那個節點的按鈕
    canvas.on(NODE_EVENT as never, () => setSel(selectionInfo(canvas)));
    canvas.on("object:modified", () => setSel(selectionInfo(canvas)));
    canvas.on("mouse:dblclick", (opt) => {
      // 線、多邊形（頂點模式）：在點上按兩下刪點，在線上按兩下加點（polyEdit.ts，手寫草稿共用）
      if (opt.target instanceof WbPoly && editPointAt(opt.target, pt(opt))) {
        const o = opt.target;
        canvas.fire("object:modified", { target: o } as never);
        canvas.requestRenderAll();
        setSel(selectionInfo(canvas));
        return;
      }
      const target = opt.target as (FabricObject & { wbData?: WbData }) | undefined;
      const data = target?.wbData;
      if (!target || !data) return;
      editingRef.current = target;
      if (data.kind === "latex") setPanel("latex");
      // 舊的「函數圖」也用科學繪圖開啟
      if (data.kind === "dsl") setPanel(data.preset === "function" || data.preset === "science" ? "science" : data.preset);
    });

    // 貼上圖片
    const onPaste = async (e: ClipboardEvent) => {
      const active = canvas.getActiveObject() as (FabricObject & { isEditing?: boolean }) | undefined;
      if (active?.isEditing || (e.target as HTMLElement)?.closest?.("input,textarea,math-field")) return;
      const item = Array.from(e.clipboardData?.items ?? []).find((i) => i.type.startsWith("image/"));
      if (item) {
        e.preventDefault();
        const file = item.getAsFile();
        if (file) await addImageFile(file);
      } else if (clipboard) {
        e.preventDefault();
        await pasteShapes();
      }
    };
    window.addEventListener("paste", onPaste);
    const onKey = (e: KeyboardEvent) => {
      const active = canvas.getActiveObject() as (FabricObject & { isEditing?: boolean }) | undefined;
      if (active?.isEditing || (e.target as HTMLElement)?.closest?.("input,textarea,math-field")) return;
      if ((e.key === "Delete" || e.key === "Backspace") && active) {
        e.preventDefault();
        // 選了一個節點：刪掉那個點（不是整個圖形）
        if (active instanceof WbPoly && deleteActiveNode(active)) {
          active.setCoords();
          canvas.requestRenderAll();
          canvas.fire("object:modified", { target: active } as never);
          return;
        }
        deleteSelected();
        return;
      }
      if (e.key === "Escape" && clearActiveNode(active)) {
        e.preventDefault();
        setSel(selectionInfo(canvas));
        return;
      }
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "c" && active) void copyShapes();
      else if (k === "x" && active) void copyShapes(true);
      else if (k === "d" && active) {
        e.preventDefault();
        void duplicateShapes();
      } else if (k === "a" && toolRef.current === "select") {
        e.preventDefault();
        selectAll();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      ro.disconnect();
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("keydown", onKey);
      aiAbort.current?.abort(); // 關掉視窗：還沒完成的 AI 產圖／美化一併取消
      void canvas.dispose();
      canvasRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- 工具切換 ----
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.isDrawingMode = tool === "pen";
    if (tool === "pen") {
      const brush = new PencilBrush(canvas);
      brush.color = color;
      brush.width = width;
      brush.decimate = 1.5;
      canvas.freeDrawingBrush = brush;
    }
    const selectable = tool === "select";
    canvas.selection = selectable;
    canvas.forEachObject((o) => o.set({ selectable, evented: selectable || tool === "text" }));
    if (!selectable) canvas.discardActiveObject();
    canvas.defaultCursor = tool === "select" ? "default" : "crosshair";
    canvas.requestRenderAll();
  }, [tool, color, width]);

  // 選取中的物件跟著改顏色
  const applyColor = (c: string) => {
    setColor(c);
    const canvas = canvasRef.current;
    if (!canvas) return;
    const objs = canvas.getActiveObjects();
    if (!objs.length) return;
    for (const o of objs) {
      if (o instanceof IText) o.set({ fill: c });
      else if (o instanceof Group) o.getObjects().forEach((x) => x.set(x instanceof Triangle ? { fill: c } : { stroke: c }));
      else o.set({ stroke: c });
    }
    canvas.requestRenderAll();
    canvas.fire("object:modified", {} as never);
  };

  // ---- 填色、濃淡、框線：有選到可以填色的圖形就改它們，也記成之後畫的圖形的設定 ----
  const shownFill = sel?.fill ? sel.fill.fill : fillColor ? { color: fillColor, alpha: fillAlpha } : null;
  const shownAlpha = sel?.fill?.fill?.alpha ?? fillAlpha;
  const shownOutline = sel?.fill ? sel.fill.outline : outline;
  const changedStyle = (canvas: Canvas) => {
    canvas.requestRenderAll();
    canvas.fire("object:modified", {} as never); // 一個復原步驟；選取工具列、填色按鈕跟著更新
  };
  const pickFill = (c: string | null) => {
    setFillColor(c);
    if (!c) setOutline(true);
    const canvas = canvasRef.current;
    if (canvas && applyFill(canvas.getActiveObjects(), c ? { color: c, alpha: shownAlpha } : null, color)) changedStyle(canvas);
  };
  const pickAlpha = (a: number) => {
    setFillAlpha(a);
    const canvas = canvasRef.current;
    if (canvas && applyFillAlpha(canvas.getActiveObjects(), a)) changedStyle(canvas);
  };
  const pickOutline = (on: boolean) => {
    setOutline(on);
    const canvas = canvasRef.current;
    if (canvas && applyOutline(canvas.getActiveObjects(), on, color)) changedStyle(canvas);
  };

  const undo = async () => {
    const canvas = canvasRef.current;
    if (!canvas || undoStack.current.length < 2) return;
    redoStack.current.push(undoStack.current.pop()!);
    restoring.current = true;
    await canvas.loadFromJSON(JSON.parse(undoStack.current[undoStack.current.length - 1]));
    canvas.forEachObject(prepareObject);
    canvas.requestRenderAll();
    restoring.current = false;
    setSel(null);
    setHistoryInfo({ canUndo: undoStack.current.length > 1, canRedo: true });
    setTool((t) => t);
  };
  const redo = async () => {
    const canvas = canvasRef.current;
    if (!canvas || !redoStack.current.length) return;
    const next = redoStack.current.pop()!;
    undoStack.current.push(next);
    restoring.current = true;
    await canvas.loadFromJSON(JSON.parse(next));
    canvas.forEachObject(prepareObject);
    canvas.requestRenderAll();
    restoring.current = false;
    setSel(null);
    setHistoryInfo({ canUndo: true, canRedo: redoStack.current.length > 0 });
  };

  /** 一次加入或移除好幾個圖形時只算一個 undo 步驟 */
  function batch(canvas: Canvas, fn: () => void) {
    restoring.current = true;
    try {
      fn();
    } finally {
      restoring.current = false;
    }
    canvas.fire("object:modified", {} as never);
  }
  function deleteSelected() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const objs = canvas.getActiveObjects();
    if (!objs.length) return;
    canvas.discardActiveObject();
    batch(canvas, () => objs.forEach((o) => canvas.remove(o)));
    canvas.requestRenderAll();
    setSel(null);
  }
  /** 移到最上層／最下層（多選時整組一起移） */
  const reorder = (dir: "front" | "back") => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const objs = canvas.getActiveObjects();
    if (!objs.length) return;
    const ordered = [...objs].sort((a, b) => canvas.getObjects().indexOf(a) - canvas.getObjects().indexOf(b));
    if (dir === "front") ordered.forEach((o) => canvas.bringObjectToFront(o));
    else [...ordered].reverse().forEach((o) => canvas.sendObjectToBack(o));
    canvas.requestRenderAll();
    canvas.fire("object:modified", { target: objs[0] } as never);
  };
  /** 複製到 App 的剪貼簿；cut 時一併刪除 */
  async function copyShapes(cut = false) {
    const canvas = canvasRef.current;
    const active = canvas?.getActiveObject();
    if (!canvas || !active) return;
    clipboard = { obj: await active.clone(["wbData"]), pastes: 0 };
    setCanPaste(true);
    if (cut) deleteSelected();
  }
  /** 貼上（每次往右下多偏移一點），並選取貼上的圖形 */
  async function pasteShapes() {
    const canvas = canvasRef.current;
    if (!canvas || !clipboard) return;
    clipboard.pastes++;
    const offset = 20 * clipboard.pastes;
    const copy = await clipboard.obj.clone(["wbData"]);
    canvas.discardActiveObject();
    copy.set({ left: (copy.left ?? 0) + offset, top: (copy.top ?? 0) + offset, evented: true, selectable: true });
    const added: FabricObject[] = [];
    batch(canvas, () => {
      if (copy instanceof ActiveSelection) {
        copy.canvas = canvas;
        copy.forEachObject((o) => {
          prepareObject(o);
          canvas.add(o);
          added.push(o);
        });
        copy.setCoords();
      } else {
        prepareObject(copy);
        canvas.add(copy);
        added.push(copy);
      }
    });
    setTool("select");
    canvas.setActiveObject(added.length > 1 ? new ActiveSelection(added, { canvas }) : added[0]);
    canvas.requestRenderAll();
    setSel(selectionInfo(canvas));
  }
  /** 再製：複製並貼上 */
  async function duplicateShapes() {
    const saved = clipboard;
    await copyShapes();
    await pasteShapes();
    // 再製不改變剪貼簿裡原本的東西
    if (saved) clipboard = saved;
  }
  function selectAll() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setTool("select");
    const objs = canvas.getObjects();
    if (!objs.length) return;
    canvas.discardActiveObject();
    canvas.setActiveObject(objs.length > 1 ? new ActiveSelection(objs, { canvas }) : objs[0]);
    canvas.requestRenderAll();
    setSel(selectionInfo(canvas));
  }
  /** 選取的線或多邊形：增減點、箭頭、畫法、旋轉／縮放 */
  const editPoly = (fn: (o: WbPoly) => void) => {
    const canvas = canvasRef.current;
    const o = canvas?.getActiveObject();
    if (!canvas || !(o instanceof WbPoly)) return;
    fn(o);
    o.setCoords();
    canvas.requestRenderAll();
    canvas.fire("object:modified", { target: o } as never);
    setSel(selectionInfo(canvas));
  };
  const polyActions = makePolyActions(editPoly);

  async function addImageFile(file: Blob) {
    const raw = await readFileAsDataUrl(file);
    const { dataUrl } = await compressImage(raw, 1400, 0.88);
    await addImageUrl(dataUrl);
  }

  /** 回傳有沒有放上去：signal 停止了（按了取消）、畫布換了就不放（載入圖片要時間，載入完再看一次） */
  async function addImageUrl(url: string, data?: WbData, opts: { replace?: FabricObject | null; maxFrac?: number; signal?: AbortSignal } = {}): Promise<boolean> {
    const canvas = canvasRef.current;
    if (!canvas) return false;
    const img = await FabricImage.fromURL(url);
    if (opts.signal?.aborted || canvasRef.current !== canvas) return false;
    const frac = opts.maxFrac ?? 0.9;
    const scale = Math.min(1, (W * frac) / (img.width || W), (H * frac) / (img.height || H));
    const prev = opts.replace;
    img.set({
      left: prev ? prev.left : W / 2,
      top: prev ? prev.top : H / 2,
      originX: prev ? prev.originX : "center",
      originY: prev ? prev.originY : "center",
      scaleX: scale,
      scaleY: scale,
    });
    if (data) (img as FabricObject & { wbData?: WbData }).wbData = data;
    if (prev) canvas.remove(prev);
    canvas.add(img);
    setTool("select");
    canvas.setActiveObject(img);
    canvas.requestRenderAll();
    return true;
  }

  // ---- 完成並存檔 ----
  const save = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.discardActiveObject();
    canvas.requestRenderAll();
    if (canvas.getObjects().length === 0) {
      setError("畫布是空的，沒有東西可以存。");
      return;
    }
    // 預設裁掉空白邊：只存內容的範圍（加一點留白）；畫布本身照舊，按兩下重新編輯時內容不變
    const box = (keepFull ? null : trimmedBox(canvas)) ?? { x: 0, y: 0, width: W, height: H };
    const svg = canvas.toSVG({ suppressPreamble: true, width: String(box.width), height: String(box.height), viewBox: box } as never);
    const meta: FigureMeta = {
      format: "wb-figure",
      version: 1,
      origin: "editor",
      caption: caption.trim() || "圖",
      ...(keepFull ? { fullCanvas: true } : {}),
      fabric: canvas.toObject(["wbData"]),
      createdBy: "student",
      createdAt: new Date().toISOString(),
    };
    props.onSave(wrapFigure(svg, meta), meta.caption!);
  };

  // ---- 裁切圖片（原圖保留在圖片物件裡，之後可以再調整）----
  const startCrop = () => {
    const o = canvasRef.current?.getActiveObject();
    if (!croppable(o)) return;
    const size = o.getOriginalSize();
    const cropped = (o.cropX ?? 0) > 0 || (o.cropY ?? 0) > 0 || o.width < size.width || o.height < size.height;
    setCropping({ img: o, src: o.getSrc(), size, initial: cropped ? { x: o.cropX ?? 0, y: o.cropY ?? 0, width: o.width, height: o.height } : undefined });
  };

  const applyCrop = (c: CropRect | undefined) => {
    const canvas = canvasRef.current;
    const t = cropping;
    setCropping(null);
    if (!canvas || !t) return;
    const img = t.img;
    // 裁切視窗開著的時候，這張圖被 AI 微調換成新圖了（或已經不在畫布上）：不套用，說明原因
    // （第 66 輪後第 7 次複查：套用到換下來的舊圖，視窗關掉、沒有提示，還把舊圖設成選取、多記一個復原步驟）
    if (!stillOnCanvas(canvas, img)) {
      setError(CROP_TARGET_GONE);
      return;
    }
    const r = c ?? { x: 0, y: 0, width: t.size.width, height: t.size.height };
    // 保留下來的那一塊留在畫布上原來的位置：算出新範圍的中心目前在畫布上的哪裡
    const x0 = img.cropX ?? 0;
    const y0 = img.cropY ?? 0;
    const local = new Point(r.x + r.width / 2 - (x0 + img.width / 2), r.y + r.height / 2 - (y0 + img.height / 2));
    const at = util.transformPoint(local, img.calcTransformMatrix());
    img.set({ cropX: r.x, cropY: r.y, width: r.width, height: r.height });
    img.setPositionByOrigin(at, "center", "center");
    img.setCoords();
    canvas.setActiveObject(img);
    canvas.requestRenderAll();
    canvas.fire("object:modified", { target: img }); // 一個復原步驟
    setSel(selectionInfo(canvas));
  };

  // ---- 面板：公式、坐標軸、函數、AI ----
  const editing = editingRef.current as (FabricObject & { wbData?: WbData }) | null;
  const closePanel = () => {
    setPanel(null);
    editingRef.current = null;
  };
  /**
   * AI 做完時只關它自己開始時的那一次面板：等的時候開了別的面板（例如 ∑ 公式、正在改的坐標軸），或關掉之後又開了同一種面板
   * 寫下一次的需求，面板和草稿都留著（第 66 輪後第 4、5 次複查）。正在改的物件（editingRef）是那些面板的，不動。
   * panelOpening：面板每換一次（開、關、換成別的）就加一；在畫面更新的同一步加（layout effect），之後回來的 AI 不會看到舊的號碼
   */
  const panelOpening = useRef(0);
  useLayoutEffect(() => {
    panelOpening.current += 1;
  }, [panel, refineOpening]);
  const closeAiPanel = (opening: number) => {
    if (panelOpening.current === opening) setPanel(null);
  };

  const insertLatex = async (tex: string, size: number) => {
    const { svg } = texImageSvg(tex, size, color);
    await addImageUrl(svgDataUrl(svg), { kind: "latex", tex }, { replace: editingRef.current, maxFrac: 1 });
    closePanel();
  };

  const insertDsl = async (spec: FigureSpec, preset: "axes2d" | "axes3d" | "function" | "science") => {
    const r = renderFigure({ ...spec, background: "none" });
    if (r.warnings.length) setError(r.warnings.join("；"));
    await addImageUrl(svgDataUrl(r.svg), { kind: "dsl", spec, preset }, { replace: editingRef.current, maxFrac: 0.8 });
    closePanel();
  };

  const runAi = async (description: string, mode: "ai" | "beautify") => {
    if (!props.ai) {
      setError("請先在「設定」輸入 API 金鑰，才能使用 AI 產圖。");
      return;
    }
    /** 這次開始時的那一次面板（做完只關它） */
    const myPanel = panelOpening.current;
    setError(null);
    aiAbort.current?.abort();
    const controller = new AbortController();
    aiAbort.current = controller;
    const { signal } = controller;
    try {
      let reference: string | undefined;
      if (mode === "beautify") {
        const canvas = canvasRef.current!;
        canvas.discardActiveObject();
        const svg = canvas.toSVG();
        reference = (await svgToPngDataUrl(svg, 1)) ?? undefined;
      }
      if (signal.aborted) return;
      setBusy("AI 正在改寫產圖描述…");
      const base =
        mode === "beautify"
          ? `請把附上的草圖重新畫成乾淨、正確的教科書插圖，保持相同的構圖與物件位置。${description ? `額外需求：${description}` : ""}`
          : description;
      const prompt = await props.ai.expandPrompt(base, props.subjectHint, signal);
      if (signal.aborted) return; // 視窗已關閉：不再把草圖送出去
      setBusy("AI 產圖中（約 10～60 秒）…");
      const img = await props.ai.generate(prompt, reference, signal);
      if (signal.aborted || !canvasRef.current) return;
      // 結果圖載入完之前按了取消：不放上去（第 66 輪後第 3 次複查，和微調同一個問題）
      if (!(await addImageUrl(img.dataUrl, { kind: "ai", prompt }, { signal }))) return;
      if (mode === "beautify") {
        const canvas = canvasRef.current!;
        const top = canvas.getActiveObject();
        if (top) canvas.sendObjectToBack(top);
      }
      closeAiPanel(myPanel);
    } catch (e) {
      if (!signal.aborted) setError(`AI 產圖失敗：${(e as Error).message}`);
    } finally {
      if (aiAbort.current === controller) aiAbort.current = null;
      setBusy(null);
    }
  };

  /**
   * 🪄 微調這張圖：原圖當參考圖重畫，只換掉這張圖（位置、大小、圖層順序不變），其他畫的東西保留。
   * 插入的圖片（SPEC §11.4）沒有原始 prompt：送出看得到的範圍（裁切過的就是裁切後的），先讓模型看圖寫描述；
   * keepText：圖上原本的文字保留
   */
  const runRefine = async (request: string, keepText: boolean) => {
    const canvas = canvasRef.current;
    const target = refineTarget as (FabricImage & { wbData?: WbData }) | null;
    if (!canvas || !target || !croppable(target)) return;
    // 和 ✨ AI 產圖一樣說明原因（沒有金鑰時原本按了沒反應）；開始時再看一次能不能產圖（設定可能在視窗開著時改了）
    if (!props.ai) {
      setError("請先在「設定」輸入 API 金鑰，才能使用 AI 微調。");
      return;
    }
    if (!props.ai.canGenerate) {
      setError("目前沒有產圖模型（免費模式不能產圖），不能 AI 微調；到「設定」換成付費的產圖模型就能用。");
      return;
    }
    // 開面板之後那張圖刪掉了：不開始
    if (!stillOnCanvas(canvas, target)) {
      setError("要微調的那張圖已經不在畫布上了，請重新選一張圖再微調。");
      closePanel();
      return;
    }
    /** 這次開始時的那一次面板（做完只關它） */
    const myPanel = panelOpening.current;
    setError(null);
    aiAbort.current?.abort();
    const controller = new AbortController();
    aiAbort.current = controller;
    const { signal } = controller;
    try {
      // 從插入的圖片微調來的（photo）照插入的圖片處理：看圖寫 prompt、預設保留圖上的字（SPEC §11.4）
      const ai = target.wbData?.kind === "ai" && !target.wbData.photo ? target.wbData : null;
      const reference = ai ? target.getSrc() : visibleImagePng(target);
      setBusy(ai ? "AI 正在改寫產圖描述…" : "AI 正在看圖、寫產圖描述…");
      const prompt = ai
        ? await props.ai.refinePrompt(ai.prompt, caption.trim(), request, props.subjectHint, signal)
        : await props.ai.refineFromImage(reference, caption.trim(), request, props.subjectHint, keepText, signal);
      if (signal.aborted) return;
      // 寫描述的時候原圖刪掉了：不送出產圖請求（第 66 輪後的審查）
      if (!stillOnCanvas(canvas, target)) {
        setError(REFINE_TARGET_GONE);
        closeAiPanel(myPanel);
        return;
      }
      setBusy("AI 微調中（約 10～60 秒）…");
      const img = await props.ai.generate(prompt, reference, signal);
      if (signal.aborted || canvasRef.current !== canvas) return;
      // 載入結果圖要時間：載入完再看一次沒按取消、畫布還是原本那張，原圖也還在才換（swapImage.ts）
      /** 放開多選之前選了什麼（換好之後照它決定要不要選新圖） */
      let selectedBefore: FabricObject[] = [];
      const placed = await placeRefinedImage({
        canvas,
        target,
        load: () => FabricImage.fromURL(img.dataUrl),
        stillValid: () => !signal.aborted && canvasRef.current === canvas,
        // 等的時候全選了（原圖在多選裡）：先放開，原圖的位置、大小、角度回到畫布上的實際值
        release: () => {
          selectedBefore = canvas.getActiveObjects();
          if (target.group instanceof ActiveSelection) canvas.discardActiveObject();
        },
        prepare: (next) => {
          // 維持原本的顯示寬高：產圖的長寬比不一樣時從中間裁成原本的比例（不變形、不蓋到旁邊的東西；裁切不破壞新圖，之後還能調整）
          const fit = coverFit({ width: next.width, height: next.height }, { width: target.getScaledWidth(), height: target.getScaledHeight() });
          next.set({ left: target.left, top: target.top, originX: target.originX, originY: target.originY, angle: target.angle, ...fit });
          (next as FabricImage & { wbData?: WbData }).wbData = ai ? { kind: "ai", prompt } : { kind: "ai", prompt, photo: true };
        },
        // 換圖算一個復原步驟、圖層順序不變
        batch: (run) => {
          restoring.current = true;
          try {
            run();
          } finally {
            restoring.current = false;
          }
        },
      });
      if (placed.result !== "placed") {
        // 按了取消（面板已經關了）：什麼都不做；原圖在等的時候刪掉了：說明原因
        if (placed.result === "gone") {
          setError(REFINE_TARGET_GONE);
          closeAiPanel(myPanel);
        }
        return;
      }
      const next = placed.next;
      // 選取：使用者後來選了別的就留著；選的是原圖（或包含原圖的多選）、什麼都沒選就換成新圖
      const reselect = selectionAfterSwap(selectedBefore, target, next);
      if (reselect) canvas.setActiveObject(reselect.length > 1 ? new ActiveSelection(reselect, { canvas }) : reselect[0]);
      // 開著的微調面板是替原圖開的：跟著換成新圖
      setRefineTarget((t) => (t === target ? next : t));
      canvas.fire("object:modified", { target: next } as never);
      canvas.requestRenderAll();
      closeAiPanel(myPanel);
    } catch (e) {
      if (!signal.aborted) setError(`AI 微調失敗：${(e as Error).message}`);
    } finally {
      if (aiAbort.current === controller) aiAbort.current = null;
      setBusy(null);
    }
  };

  // 沒有產圖模型（免費模式）：AI 產圖類的按鈕停用並說明原因
  const noGen = !!props.ai && !props.ai.canGenerate;
  const noGenTip = noGen ? "目前沒有產圖模型（免費模式不能產圖）；到「設定」換成付費的產圖模型就能用" : undefined;
  const nextGrid = () => {
    const next = GRID_ORDER[(GRID_ORDER.indexOf(grid) + 1) % GRID_ORDER.length];
    setGrid(next);
    try {
      localStorage.setItem(GRID_KEY, next);
    } catch {
      /* 存不了：這次有效 */
    }
  };
  const toolBtn = (t: Tool, label: string, title: string) => (
    <button type="button" className={`fe-tool ${tool === t ? "on" : ""}`} onClick={() => setTool(t)} title={title}>
      {label}
    </button>
  );

  return (
    <div className="fe">
      <div className="fe-toolbar">
        <div className="fe-group">
          {toolBtn("select", "↖ 選取", "選取、移動；在空白處拖曳可以拉框多選")}
          {toolBtn("pen", "✎ 筆", "手繪")}
          {toolBtn("line", "╱ 線", "線：畫好後可以加點變成折線、加箭頭、改成曲線")}
          {toolBtn("arrow", "➝ 箭頭", "箭頭（線＋終點箭頭）")}
          {toolBtn("curve", "〰 曲線", "曲線：平滑通過每一個點；3 個點時可以改成正圓弧")}
          {toolBtn("rect", "▭ 矩形", "矩形：上邊的小菱形左右拖曳可以變成平行四邊形")}
          {toolBtn("ellipse", "◯ 圓", "圓／橢圓")}
          {toolBtn("triangle", "△ 三角形", "三角形：三個頂點都可以拖曳")}
          {toolBtn("polygon", "⬠ 多邊形", "多邊形：先選邊數，拉框畫出正多邊形，再拖曳頂點；每一邊都可以改成曲線")}
          {tool === "polygon" && (
            <select value={sides} onChange={(e) => setSides(Number(e.target.value))} aria-label="多邊形的邊數" title="多邊形的邊數">
              {Array.from({ length: 9 }, (_, i) => i + 4).map((n) => (
                <option key={n} value={n}>
                  {n} 邊
                </option>
              ))}
            </select>
          )}
          {toolBtn("loop", "⬭ 曲環", "曲環：拉框畫出平滑的封閉曲線；可以增減點、每一段改直線或曲線")}
          {toolBtn("text", "T 文字", "點一下放文字")}
        </div>
        <div className="fe-group">
          <button type="button" className="fe-tool" onClick={() => setPanel("latex")}>∑ 公式</button>
          <button type="button" className="fe-tool" onClick={() => setPanel("axes2d")}>⊥ 坐標軸</button>
          <button type="button" className="fe-tool" onClick={() => setPanel("axes3d")}>⟂ 3D 軸</button>
          <button type="button" className="fe-tool" onClick={() => setPanel("science")} title="函數、方程式、不等式區域、參數式、3D 曲面與空間曲線">📈 科學繪圖</button>
          <label className="fe-tool file">
            🖼 圖片
            <input type="file" accept="image/*" onChange={(e) => e.target.files?.[0] && void addImageFile(e.target.files[0])} hidden />
          </label>
          <button type="button" className="fe-tool ai" disabled={noGen} title={noGenTip} onClick={() => setPanel("ai")}>✨ AI 產圖</button>
          <button type="button" className="fe-tool ai" disabled={noGen} title={noGenTip} onClick={() => setPanel("beautify")}>🪄 AI 美化</button>
          {selectedImage && (
            <button
              type="button"
              className="fe-tool ai"
              disabled={noGen}
              onClick={() => {
                setRefineTarget(selectedImage);
                setRefineOpening((n) => n + 1);
                setPanel("refine");
              }}
              title={noGenTip ?? "說出要改的地方，以這張圖為參考重畫；你畫的其他東西都保留"}
            >
              🪄 微調這張圖
            </button>
          )}
        </div>
        <div className="fe-group">
          {COLORS.map((c) => (
            <button key={c} type="button" className={`fe-swatch ${color === c ? "on" : ""}`} style={{ background: c }} onClick={() => applyColor(c)} aria-label={`顏色 ${c}`} />
          ))}
          <select value={width} onChange={(e) => setWidth(Number(e.target.value))} aria-label="線寬">
            {[1, 2, 3, 5, 8, 12].map((w) => (
              <option key={w} value={w}>
                線寬 {w}
              </option>
            ))}
          </select>
        </div>
        <FillControls className="fe-group" colors={COLORS} fill={shownFill} alpha={shownAlpha} outline={shownOutline} onFill={pickFill} onAlpha={pickAlpha} onOutline={pickOutline} />
        <div className="fe-group">
          <button type="button" className="fe-tool" onClick={() => void undo()} disabled={!historyInfo.canUndo}>↶ 復原</button>
          <button type="button" className="fe-tool" onClick={() => void redo()} disabled={!historyInfo.canRedo}>↷ 重做</button>
          <button type="button" className="fe-tool" onClick={selectAll} title="全選（Ctrl+A）">☐ 全選</button>
          <button type="button" className="fe-tool" onClick={() => void pasteShapes()} disabled={!canPaste} title="貼上（Ctrl+V）">📋 貼上</button>
          <button
            type="button"
            className={`fe-tool ${grid !== "off" ? "on" : ""}`}
            onClick={nextGrid}
            title={`輔助方格：${GRID_LABEL[grid]}（按一下切換：關 → 疏 → 中 → 密；只在編輯時顯示，存到白板的圖不會有）`}
          >
            ▦ 方格：{GRID_LABEL[grid]}
          </button>
        </div>
      </div>

      <SelectionBar
        info={sel}
        canPaste={canPaste}
        onDelete={deleteSelected}
        onCopy={() => void copyShapes()}
        onCut={() => void copyShapes(true)}
        onPaste={() => void pasteShapes()}
        onDuplicate={() => void duplicateShapes()}
        onFront={() => reorder("front")}
        onBack={() => reorder("back")}
        onCrop={startCrop}
        poly={polyActions}
      />
      <div className="fe-canvas-host" ref={hostRef}>
        <canvas ref={canvasElRef} />
        {busy && <div className="fe-busy">{busy}</div>}
      </div>
      <p className="fe-hint">提示：雙擊公式、坐標軸、科學繪圖可以重新設定；線與多邊形在線上按兩下加點、在點上按兩下刪點，每一段中間的小方塊點一下切換直線／曲線，點一下節點可以設尖角／圓順；可以直接貼上（Ctrl/⌘+V）圖片。</p>

      {error && (
        <div className="fe-error" role="alert">
          {error} <button type="button" onClick={() => setError(null)}>✕</button>
        </div>
      )}

      {panel === "latex" && (
        <LatexPanel initial={editing?.wbData?.kind === "latex" ? editing.wbData.tex : ""} onCancel={closePanel} onOk={(tex, size) => void insertLatex(tex, size)} />
      )}
      {(panel === "axes2d" || panel === "axes3d" || panel === "function") && (
        <DslPanel
          preset={panel}
          initial={editing?.wbData?.kind === "dsl" ? editing.wbData.spec : undefined}
          onCancel={closePanel}
          onOk={(spec) => void insertDsl(spec, panel)}
        />
      )}
      {panel === "science" && (
        <SciencePanel
          initial={editing?.wbData?.kind === "dsl" ? editing.wbData.spec : undefined}
          onCancel={closePanel}
          onOk={(spec) => void insertDsl(spec, "science")}
        />
      )}
      {(panel === "ai" || panel === "beautify" || panel === "refine") && (
        <AiPanel
          // 每一次開啟是新的面板（替另一張圖開時不帶著上一張的需求）
          key={panel === "refine" ? `refine-${refineOpening}` : panel}
          mode={panel}
          busy={!!busy}
          // 插入的圖片：可以選要不要保留圖上的文字（AI 產的圖本來就沒有字）；看的是面板替它開的那一張
          photo={panel === "refine" && !!refineTarget && refinesAsPhotoObject(refineTarget)}
          onCancel={() => {
            aiAbort.current?.abort(); // 產圖途中按取消：中止請求
            closePanel();
          }}
          onOk={(desc, keepText) => void (panel === "refine" ? runRefine(desc, keepText) : runAi(desc, panel))}
        />
      )}

      {cropping && (
        <ImageDialog
          title="⬚ 裁切圖片"
          src={cropping.src}
          size={cropping.size}
          initialCrop={cropping.initial}
          caption=""
          hideCaption
          confirmLabel="套用"
          note="原圖會保留，之後可以再選這張圖重新調整範圍。"
          onConfirm={({ crop }) => applyCrop(crop)}
          onClose={() => setCropping(null)}
        />
      )}

      <div className="fe-footer">
        <label className="fe-caption">
          圖說
          <input value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="例如：圖 1 正六邊形與輔助線" />
        </label>
        <label className="inline-check small" title="不勾：存檔時自動裁掉內容外面的空白邊。勾選：照整張畫布存（例如要固定大小對齊）">
          <input type="checkbox" checked={keepFull} onChange={(e) => setKeepFull(e.target.checked)} /> 保留整張畫布
        </label>
        <div className="spacer" />
        <button type="button" className="btn" onClick={props.onCancel}>
          取消
        </button>
        <button type="button" className="btn primary" onClick={() => void save()} disabled={!!busy}>
          完成並存檔
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function LatexPanel(props: { initial: string; onOk(tex: string, size: number): void; onCancel(): void }) {
  const [tex, setTex] = useState(props.initial || "");
  const [size, setSize] = useState(24);
  const [preview, setPreview] = useState("");
  useEffect(() => {
    try {
      setPreview(tex.trim() ? texImageSvg(tex, size).svg : "");
    } catch {
      setPreview("");
    }
  }, [tex, size]);
  return (
    <div className="fe-panel">
      <h4>公式標籤（LaTeX）</h4>
      <div className="fe-row">
        <input className="mono grow" value={tex} onChange={(e) => setTex(e.target.value)} placeholder="例如 \angle ABC = 60^\circ 或 \ce{H2O}" autoFocus />
        <select value={size} onChange={(e) => setSize(Number(e.target.value))}>
          {[16, 20, 24, 32, 40].map((s) => (
            <option key={s} value={s}>
              {s}px
            </option>
          ))}
        </select>
      </div>
      <div className="fe-row chips">
        {["\\angle ABC", "60^\\circ", "\\overline{AB}", "\\triangle ABC", "\\frac{a}{b}", "\\sqrt{3}", "x^2", "\\ce{CO2}", "\\Delta T", "\\perp", "\\parallel"].map((s) => (
          <button key={s} type="button" className="chip" onClick={() => setTex((t) => t + s)}>
            {s}
          </button>
        ))}
      </div>
      <div className="fe-preview" dangerouslySetInnerHTML={{ __html: preview }} />
      <div className="fe-row end">
        <button type="button" className="btn" onClick={props.onCancel}>取消</button>
        <button type="button" className="btn primary" disabled={!tex.trim()} onClick={() => props.onOk(tex.trim(), size)}>放到畫布</button>
      </div>
    </div>
  );
}

function num(v: string, d: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function DslPanel(props: { preset: "axes2d" | "axes3d" | "function"; initial?: FigureSpec; onOk(spec: FigureSpec): void; onCancel(): void }) {
  const init = props.initial;
  const v = init?.view;
  const fn = init?.elements.find((e) => e.type === "function") as { expr?: string } | undefined;
  const ax = init?.axes;
  const [xMin, setXMin] = useState(String(v?.xMin ?? -5));
  const [xMax, setXMax] = useState(String(v?.xMax ?? 5));
  const [yMin, setYMin] = useState(String(v?.yMin ?? -5));
  const [yMax, setYMax] = useState(String(v?.yMax ?? 5));
  const [xLabel, setXLabel] = useState(typeof ax?.x === "object" ? ax.x.label ?? "x" : "x");
  const [yLabel, setYLabel] = useState(typeof ax?.y === "object" ? ax.y.label ?? "y" : "y");
  const [grid, setGrid] = useState(Boolean(ax?.grid ?? true));
  const [equal, setEqual] = useState((v?.aspect ?? "equal") === "equal");
  const [expr, setExpr] = useState(fn?.expr ?? "x^2 - 2*x - 3");
  const [len3, setLen3] = useState(String(typeof init?.axes3d === "object" ? init.axes3d.length ?? 4 : 4));
  const [preview, setPreview] = useState("");
  const [warn, setWarn] = useState("");

  const build = (): FigureSpec => {
    if (props.preset === "axes3d") return { width: 360, height: 300, axes3d: { length: num(len3, 4) }, elements: [] };
    const view = { xMin: num(xMin, -5), xMax: num(xMax, 5), yMin: num(yMin, -5), yMax: num(yMax, 5), aspect: equal ? ("equal" as const) : ("fit" as const) };
    const spec: FigureSpec = { width: 480, height: 360, view, axes: { x: { label: xLabel }, y: { label: yLabel }, grid }, elements: [] };
    if (props.preset === "function") spec.elements.push({ type: "function", expr, label: `$y=${expr.replace(/\*/g, "")}$` });
    return spec;
  };
  useEffect(() => {
    try {
      const r = renderFigure(build());
      setPreview(r.svg);
      setWarn(r.warnings.join("；"));
    } catch (e) {
      setWarn((e as Error).message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [xMin, xMax, yMin, yMax, xLabel, yLabel, grid, equal, expr, len3]);

  const title = props.preset === "axes2d" ? "2D 坐標軸" : props.preset === "axes3d" ? "3D 坐標軸" : "函數圖形";
  return (
    <div className="fe-panel">
      <h4>{title}</h4>
      {props.preset === "axes3d" ? (
        <div className="fe-row">
          <label>
            軸長 <input className="short" value={len3} onChange={(e) => setLen3(e.target.value)} />
          </label>
        </div>
      ) : (
        <>
          {props.preset === "function" && (
            <div className="fe-row">
              <label className="grow">
                y = <input className="mono grow" value={expr} onChange={(e) => setExpr(e.target.value)} placeholder="例如 2*x+1、-(x+5)^2-20、sqrt(x)" />
              </label>
            </div>
          )}
          <div className="fe-row">
            <label>x 從 <input className="short" value={xMin} onChange={(e) => setXMin(e.target.value)} /></label>
            <label>到 <input className="short" value={xMax} onChange={(e) => setXMax(e.target.value)} /></label>
            <label>y 從 <input className="short" value={yMin} onChange={(e) => setYMin(e.target.value)} /></label>
            <label>到 <input className="short" value={yMax} onChange={(e) => setYMax(e.target.value)} /></label>
          </div>
          <div className="fe-row">
            <label>x 軸名稱 <input className="short" value={xLabel} onChange={(e) => setXLabel(e.target.value)} /></label>
            <label>y 軸名稱 <input className="short" value={yLabel} onChange={(e) => setYLabel(e.target.value)} /></label>
            <label><input type="checkbox" checked={grid} onChange={(e) => setGrid(e.target.checked)} /> 格線</label>
            <label><input type="checkbox" checked={equal} onChange={(e) => setEqual(e.target.checked)} /> x、y 等比例</label>
          </div>
        </>
      )}
      <div className="fe-preview" dangerouslySetInnerHTML={{ __html: preview }} />
      {warn && <div className="fe-warn">{warn}</div>}
      <div className="fe-row end">
        <button type="button" className="btn" onClick={props.onCancel}>取消</button>
        <button type="button" className="btn primary" onClick={() => props.onOk(build())}>放到畫布</button>
      </div>
    </div>
  );
}

function AiPanel(props: { mode: "ai" | "beautify" | "refine"; busy: boolean; photo?: boolean; onOk(desc: string, keepText: boolean): void; onCancel(): void }) {
  const [desc, setDesc] = useState("");
  const [keepText, setKeepText] = useState(true);
  const { mode, photo } = props;
  const needText = mode !== "beautify";
  const title = mode === "ai" ? "✨ AI 產圖" : mode === "refine" ? "🪄 微調這張圖" : "🪄 AI 美化目前的畫面";
  const help =
    mode === "ai"
      ? "用中文簡單描述想要的圖，AI 會先把它改寫成完整的產圖描述，再交給產圖模型。圖中不會放文字，名稱請之後用「文字」或「公式」自己標上。"
      : mode === "refine"
        ? `說出要改的地方。這張圖會當成參考圖重畫，只換掉這張圖（位置、大小不變），你畫的其他東西都保留。${photo ? "這張圖會送給 AI 看，按 ↶ 可以拿回原本的圖。" : ""}`
        : "會把目前畫布上的內容當成草圖，交給產圖模型重新畫成乾淨的插圖（新圖會放在最底層，原本的筆跡保留，可以自行刪除）。";
  const placeholder = mode === "ai" ? "例如：植物細胞的剖面圖，要看得到細胞壁、葉綠體、液胞" : mode === "refine" ? "例如：背景改成白色、細胞核畫大一點" : "（選填）例如：畫成立體的燒杯與酒精燈";
  return (
    <div className="fe-panel">
      <h4>{title}</h4>
      <p className="muted small">{help}</p>
      <textarea rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder={placeholder} autoFocus />
      {photo && (
        <>
          <label className="inline-check">
            <input type="checkbox" checked={!keepText} disabled={props.busy} onChange={(e) => setKeepText(!e.target.checked)} /> 去掉圖上的文字
          </label>
          <p className="muted small">{keepText ? "圖上原本的字會盡量保留，但可能被改錯，完成後請檢查。" : "圖上的字會全部拿掉，之後可以用「文字」工具自己加。"}</p>
        </>
      )}
      <div className="fe-row end">
        <button type="button" className="btn" onClick={props.onCancel}>取消</button>
        <button type="button" className="btn primary" disabled={props.busy || (needText && !desc.trim())} onClick={() => props.onOk(desc.trim(), keepText)}>
          {props.busy ? "產生中…" : mode === "refine" ? "開始微調" : "產生"}
        </button>
      </div>
    </div>
  );
}
