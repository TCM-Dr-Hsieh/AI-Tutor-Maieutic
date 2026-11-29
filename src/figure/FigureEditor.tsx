// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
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
import { ActiveSelection, Canvas, Ellipse, FabricImage, FabricObject, Group, IText, Line, Point, Polygon, Rect, Triangle, util, type TPointerEventInfo } from "fabric";
import ImageDialog from "../components/ImageDialog";
import { contentBox } from "./trim";
import { addSlantControl, NODE_EVENT, prepareObject, WbPoly } from "./shapes";
import { ellipsePoints, initialCurve, isoTriangle, type Box } from "./curves";
import { constrainPoint, dragBox, dragShapePoints, polyPreview, updatePolyPreview, type DragTool } from "./shapePreview";
import SelectionBar, { type SelectionInfo } from "./SelectionBar";
import { clearActiveNode, deleteActiveNode, editPointAt, makePolyActions, polyInfo } from "./polyEdit";
import { applyFill, applyFillAlpha, applyOutline, DEFAULT_FILL_ALPHA, fillState, shapeStyle } from "./fill";
import FillControls from "./FillControls";
import { applyDash, applyWidth, dashArray, strokeState, type DashKind } from "./lineStyle";
import LineStyleControls from "./LineStyleControls";
import { regularActions, regularize, type RegularAction } from "./regularize";
import { bakeTextScaleOnResize, BOX_FILLS, clampTextSize, isText, setTextSize, sharedTextBox, sharedTextSize, TEXT_FONT, TEXT_SIZE_RANGE, TEXT_SIZES, upgradeTextObjects, WbText } from "./textBox";
import SciencePanel from "./SciencePanel";
import DslPanel from "./DslPanel";
import { renderFigure, type FigureSpec } from "./dsl";
import { texToSvg } from "./tex";
import { readFigureMeta, stripFigureMeta, wrapFigure, type FigureMeta } from "./svgFile";
import { compressImage, readFileAsDataUrl, svgToPngDataUrl, type CropRect } from "./browser";
import { baseImageOf, coverFit } from "./imageFigure";
import { PressureBrush, type PenProbe } from "./pressureBrush";
import { pageFigure } from "../pdf/pageFigure";
import { placeRefinedImage, selectionAfterSwap, stillOnCanvas } from "./swapImage";
import type { TranscribeContext } from "../pdf/transcribe";

/** 微調等 AI 的時候原圖刪掉了 */
const REFINE_TARGET_GONE = "原本的圖在等 AI 的時候刪掉了，微調的結果沒有放上去。";
/** 裁切視窗開著的時候，那張圖被換掉了 */
const CROP_TARGET_GONE = "這次的裁切沒有套用：要裁切的那張圖在裁切的時候已經換成 AI 微調的結果（或不在畫布上了）。請選新的圖，再按一次「⬚ 裁切」。";

FabricObject.customProperties = ["wbData"];

type Tool = "select" | "pen" | "eraser" | "line" | "arrow" | "curve" | "rect" | "ellipse" | "triangle" | "polygon" | "loop" | "text";

/** 拉框畫出的曲環有幾個點 */
const LOOP_POINTS = 6;

/** App 自己的剪貼簿（SPEC §11.2）：App 開著時有效，可以從一張圖複製、貼到另一張圖 */
let clipboard: { obj: FabricObject; pastes: number } | null = null;

/** ai 的 photo：從插入的圖片微調來的，再微調時照插入的圖片處理（SPEC §11.4） */
type WbData = { kind: "latex"; tex: string } | { kind: "dsl"; spec: FigureSpec; preset: "axes2d" | "axes3d" | "function" | "science" } | { kind: "ai"; prompt: string; photo?: true };

/** 不能產圖、FigureAi 沒有給原因時的說明 */
export const NO_IMAGE_TEXT = "目前沒有產圖模型；到「設定」的「🖼 圖片與動畫」填產圖模型就能用（免費模式不能用上面 AI 服務的產圖）。";

export interface FigureAi {
  /** 不能產圖時的原因（canGenerate 為 false 時；例如產圖服務還沒同意、沒有產圖模型）。沒有給時用一般的說明 */
  cannotGenerate?: string;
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
  /**
   * PDF 的一頁轉成 Markdown（SPEC §11.5）：用家教的模型看頁面；有可以用的文字層時一起給模型參考。
   * 模型看不到圖時丟出 NoVisionError（呼叫端改用文字層）
   */
  transcribe?(pageImage: string, ctx: TranscribeContext, signal?: AbortSignal): Promise<string>;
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

/** 畫布大小（畫布單位）：存成圖檔的大小（SPEC §11.2） */
export interface CanvasSize {
  width: number;
  height: number;
}
/** 預設的畫布大小 */
export const DEFAULT_CANVAS: CanvasSize = { width: 860, height: 560 };
/** 📐 畫布大小的常用選項 */
export const CANVAS_PRESETS: Array<{ label: string } & CanvasSize> = [
  { label: "橫式", width: 860, height: 560 },
  { label: "直式", width: 560, height: 860 },
  { label: "正方形", width: 700, height: 700 },
  { label: "16:9", width: 960, height: 540 },
];
/** 自訂的寬、高範圍 */
export const CANVAS_MIN = 200;
export const CANVAS_MAX = 2000;

/** 自訂的寬或高：取整數、限制在 200～2000（不是數字時用預設值） */
export function clampSide(n: number, fallback: number): number {
  return Number.isFinite(n) ? Math.round(Math.min(CANVAS_MAX, Math.max(CANVAS_MIN, n))) : fallback;
}

/** 圖檔記下的畫布大小（舊圖、不是圖案視窗畫的：預設大小） */
export function canvasSizeOf(meta: FigureMeta | null): CanvasSize {
  // PDF 的頁（SPEC §11.5）：畫布就是整頁（插入時長邊 2000 px）。不套最小 200：很扁的頁拉高了，筆跡會和頁面錯開
  if (meta?.origin === "page" && meta.image) {
    const side = (n: number, fallback: number) => (Number.isFinite(n) && n > 0 ? Math.max(1, Math.min(CANVAS_MAX, Math.round(n))) : fallback);
    return { width: side(meta.image.width, DEFAULT_CANVAS.width), height: side(meta.image.height, DEFAULT_CANVAS.height) };
  }
  const c = meta?.origin === "editor" ? meta.canvas : undefined;
  return c ? { width: clampSide(c.width, DEFAULT_CANVAS.width), height: clampSide(c.height, DEFAULT_CANVAS.height) } : DEFAULT_CANVAS;
}

/** 縮放：－、＋ 依序跳這幾段；Ctrl+滾輪、兩指縮放可以停在中間 */
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2, 2.5, 3, 4];
export const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
/** 放大後畫布元素最長的一邊（螢幕像素）：太大會吃光記憶體，大畫布能放大的倍數跟著變小 */
const MAX_VIEW_SIDE = 4000;
/** 畫布元素超過這麼多實際像素時不用高解析度（retina），照螢幕像素畫 */
const RETINA_MAX_PIXELS = 8_000_000;
/** 🧽 擦掉：離筆跡多近算碰到（螢幕像素）；拖動時沿路每隔幾個像素看一次（比容差的兩倍小，中間不會漏掉） */
const ERASER_TOLERANCE = 6;
const ERASER_STEP = 4;

/** 這個畫布大小最多能放大幾倍 */
export function zoomLimit(size: CanvasSize): number {
  return Math.min(MAX_ZOOM, MAX_VIEW_SIDE / Math.max(size.width, size.height));
}

export function clampZoom(z: number, size: CanvasSize): number {
  return Math.min(zoomLimit(size), Math.max(MIN_ZOOM, z));
}

/** ＋（dir = 1）、－（dir = -1）：下一段（現在停在兩段中間時，跳到那個方向最近的一段） */
export function stepZoom(z: number, dir: 1 | -1, size: CanvasSize): number {
  const next = dir > 0 ? ZOOM_STEPS.find((s) => s > z + 1e-3) : [...ZOOM_STEPS].reverse().find((s) => s < z - 1e-3);
  return clampZoom(next ?? z, size);
}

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
export function gridBackgroundSize(mode: GridMode, canvas: CanvasSize = DEFAULT_CANVAS): string | null {
  if (mode === "off") return null;
  const s = GRID_STEP[mode];
  return `${(s / canvas.width) * 100}% ${(s / canvas.height) * 100}%`;
}

function paintGrid(el: HTMLDivElement | null, mode: GridMode, canvas: CanvasSize): void {
  if (!el) return;
  const size = gridBackgroundSize(mode, canvas);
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

/**
 * 照 100% 畫出整張畫布（畫布單位一個單位一個像素）：存檔、裁空白邊用，和目前放大幾倍無關
 * （放大時畫布元素是放大後的大小，直接畫會變成放大後的圖、也很吃記憶體）
 */
export function sceneCanvasElement(canvas: Canvas, size: CanvasSize): HTMLCanvasElement {
  const z = canvas.getZoom();
  // 多要半個像素：放大倍數不是整數時，（畫布寬 × 倍數）÷ 倍數 會算成 859.9999，畫布元素的寬只取整數部分，
  // 最右邊（最下面）一排像素就沒了，貼邊的東西裁空白邊時被當成空白（2026-11-23 複查）。取整數後剛好是畫布的大小
  return canvas.toCanvasElement(1 / z, { width: (size.width + 0.5) * z, height: (size.height + 0.5) * z });
}

/** 畫布上內容的範圍（加上留白）；空白的畫布回傳 null */
function trimmedBox(canvas: Canvas, size: CanvasSize) {
  const el = sceneCanvasElement(canvas, size);
  const ctx = el.getContext("2d");
  if (!ctx || !el.width || !el.height) return null;
  const { data } = ctx.getImageData(0, 0, el.width, el.height);
  return contentBox(data, el.width, el.height, { scale: el.width / size.width, margin: TRIM_MARGIN });
}

/** 整張畫布的 SVG 選項（寬高、範圍都是畫布單位，和目前放大幾倍無關） */
function fullSvgOptions(size: CanvasSize) {
  return { width: String(size.width), height: String(size.height), viewBox: { x: 0, y: 0, width: size.width, height: size.height } };
}

/** 有多少物件超出畫布（整個或一部分；存檔時看不到超出的部分） */
export function objectsOutside(canvas: Canvas, size: CanvasSize): number {
  return canvas.getObjects().filter((o) => {
    const r = o.getBoundingRect();
    return r.left < -0.5 || r.top < -0.5 || r.left + r.width > size.width + 0.5 || r.top + r.height > size.height + 0.5;
  }).length;
}

function selectionInfo(canvas: Canvas): SelectionInfo | null {
  const objs = canvas.getActiveObjects();
  if (!objs.length) return null;
  const o = objs.length === 1 ? objs[0] : null;
  const fill = fillState(objs) ?? undefined;
  if (croppable(o)) return { count: 1, image: true };
  // 線型、線寬（看第一個圖形）；只選一個圖形時的變正按鈕（SPEC §11.2.4）
  const stroke = strokeState(objs) ?? undefined;
  const regular = regularActions(o);
  if (o instanceof WbPoly) return { count: 1, poly: polyInfo(o), fill, stroke, regular };
  return { count: objs.length, fill, stroke, regular: regular.length ? regular : undefined };
}

/** 文字的字級與方框（新放的文字用；SPEC §11） */
interface TextStyle {
  size: number;
  box: boolean;
  fill: string | null;
}
const TEXT_STYLE_KEY = "wb.figureText.v1";
function loadTextStyle(): TextStyle {
  try {
    const v = JSON.parse(localStorage.getItem(TEXT_STYLE_KEY) ?? "{}") as Partial<TextStyle>;
    return { size: clampTextSize(Number(v.size ?? 24)), box: v.box === true, fill: typeof v.fill === "string" && (BOX_FILLS as readonly string[]).includes(v.fill) ? v.fill : null };
  } catch {
    return { size: 24, box: false, fill: null };
  }
}
function saveTextStyle(t: TextStyle): void {
  try {
    localStorage.setItem(TEXT_STYLE_KEY, JSON.stringify(t));
  } catch {
    /* 存不了（私密視窗等）：這次開著的期間照樣有效 */
  }
}

/** 字級的數字框：打字時先不套用，按 Enter 或離開時才套用（不然打「3」就先變成 3） */
function TextSizeInput(props: { value: number | null; onCommit(n: number): void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft.trim() !== "" && Number.isFinite(Number(draft))) props.onCommit(Number(draft));
    setDraft(null);
  };
  return (
    <input
      type="number"
      className="fe-size-input"
      min={TEXT_SIZE_RANGE.min}
      max={TEXT_SIZE_RANGE.max}
      value={draft ?? (props.value ?? "")}
      placeholder="—"
      aria-label="字級"
      title={`字級（${TEXT_SIZE_RANGE.min}～${TEXT_SIZE_RANGE.max}）`}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && commit()}
    />
  );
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
  /** 打開時的圖檔資料（畫布大小、保留整張畫布） */
  const [initialMeta] = useState(() => (props.initialSvg ? readFigureMeta(props.initialSvg) : null));
  /**
   * PDF 的一頁（SPEC §11.5）：頁面是鎖住的底（下層畫布的背景，不是可以選、可以拖的物件），
   * 畫的東西（筆跡、形狀、文字）疊在上面；存檔時頁面＋筆跡，原頁不變
   */
  const [page] = useState(() => (initialMeta?.origin === "page" && props.initialSvg ? baseImageOf(props.initialSvg, initialMeta) : null));
  // PDF 的頁預設不開方格（會蓋在頁面上）
  const [grid, setGrid] = useState<GridMode>(() => (page ? "off" : loadGridMode()));
  const gridRef = useRef(grid);
  gridRef.current = grid;
  /** 觸控筆的最新壓力（畫布的 pointer 事件記下；筆跟著壓力變粗細） */
  const penRef = useRef<PenProbe>({ pen: false, pressure: 0.5 });
  /** 畫布大小（畫布單位）：存成圖檔的大小。sizeRef 是現在的值（事件處理時馬上要用），size 給畫面顯示 */
  const [size, setSize] = useState<CanvasSize>(() => canvasSizeOf(initialMeta));
  const sizeRef = useRef<CanvasSize>(size);
  // 輔助方格：關閉時隱藏，其他依間距設定背景大小（畫布建立時也套用一次，見初始化）
  useEffect(() => paintGrid(gridElRef.current, grid, size), [grid, size]);
  /** 縮放："fit" 是符合視窗（整張畫布放得下、最大 100%），數字是固定的倍數；zoomShown 是實際的倍數（顯示用） */
  const zoomModeRef = useRef<"fit" | number>("fit");
  const [zoomFit, setZoomFit] = useState(true);
  const [zoomShown, setZoomShown] = useState(1);
  const canvasElRef = useRef<HTMLCanvasElement>(null);
  const canvasRef = useRef<Canvas | null>(null);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState("#1f2937");
  const [width, setWidth] = useState(3);
  /** 之後畫的圖形的線型（SPEC §11.2.4） */
  const [dash, setDash] = useState<DashKind>("solid");
  /** 文字的字級與方框：新放的文字沿用上一次的設定（記在這台裝置；SPEC §11） */
  const [textStyle, setTextStyle] = useState<TextStyle>(loadTextStyle);
  const textStyleRef = useRef(textStyle);
  textStyleRef.current = textStyle;
  const updateTextStyle = (patch: Partial<TextStyle>) => {
    const next = { ...textStyleRef.current, ...patch };
    textStyleRef.current = next;
    setTextStyle(next);
    saveTextStyle(next);
  };
  /** 之後畫的封閉圖形的填色（null：不填色）、濃淡、框線 */
  const [fillColor, setFillColor] = useState<string | null>(null);
  const [fillAlpha, setFillAlpha] = useState(DEFAULT_FILL_ALPHA);
  const [outline, setOutline] = useState(true);
  const [caption, setCaption] = useState(props.initialCaption ?? "");
  /** 存檔時保留整張畫布（預設裁掉空白邊） */
  const [keepFull, setKeepFull] = useState(() => !!initialMeta?.fullCanvas);
  /** 現在的「保留整張畫布」（記復原步驟時馬上要用） */
  const keepFullRef = useRef(keepFull);
  keepFullRef.current = keepFull;
  /** 改大小那一步之前的「保留整張畫布」（記在那一步裡：復原那一步時回到它） */
  const keepFullBeforeResize = useRef<boolean | null>(null);
  /** 正在裁切的圖片 */
  const [cropping, setCropping] = useState<{ img: FabricImage; src: string; size: { width: number; height: number }; initial?: CropRect } | null>(null);
  const [sides, setSides] = useState(5);
  const sidesRef = useRef(5);
  sidesRef.current = sides;
  const [sel, setSel] = useState<SelectionInfo | null>(null);
  const [canPaste, setCanPaste] = useState(!!clipboard);
  const [panel, setPanel] = useState<null | "latex" | "axes2d" | "axes3d" | "function" | "science" | "ai" | "beautify" | "refine" | "size">(null);
  /** 選取中的圖片（插入的、AI 產的；可以「🪄 微調這張圖」，SPEC §11、§11.4） */
  const [selectedImage, setSelectedImage] = useState<FabricImage | null>(null);
  /**
   * 微調面板是替哪一張圖開的（開面板時記下）：之後選了別的圖、舊的微調做完換了選取，開始時都還是這一張
   * （第 66 輪後第 6 次複查：開始時讀當下選取的圖，把 A 的結果送出去、又換掉 A，B 沒有改到）
   */
  const [refineTarget, setRefineTarget] = useState<FabricImage | null>(null);
  /** 「🪄 微調這張圖」每按一次就是一次新的開啟（替另一張圖開，面板從空白開始） */
  const [refineOpening, setRefineOpening] = useState(0);
  /**
   * ∑ 公式、坐標軸、科學繪圖的面板每開一次加一，當面板的 key：換編另一個物件、換成別種坐標軸時是新的面板
   * （2026-11-23 複查：雙擊甲再直接雙擊乙，面板留著甲的設定，存檔把甲的軸長、名稱蓋到乙上；2D 換 3D 預覽留在 2D）
   */
  const [panelSeq, setPanelSeq] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [historyInfo, setHistoryInfo] = useState({ canUndo: false, canRedo: false });
  const editingRef = useRef<FabricObject | null>(null);
  const undoStack = useRef<string[]>([]);
  const redoStack = useRef<string[]>([]);
  const restoring = useRef(false);
  const aiAbort = useRef<AbortController | null>(null);
  const toolRef = useRef<Tool>(tool);
  const styleRef = useRef({ color, width, dash, fillColor, fillAlpha, outline });
  toolRef.current = tool;
  styleRef.current = { color, width, dash, fillColor, fillAlpha, outline };

  // ---- 畫布大小、縮放（SPEC §11.2）----
  /** 符合視窗的倍數：整張畫布放得下，最大 100%（不放大）；還沒排版（量不到大小）時 100% */
  const fitZoom = (s: CanvasSize): number => {
    const host = hostRef.current;
    if (!host) return 1;
    const cs = getComputedStyle(host);
    const availW = host.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    const availH = host.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
    if (!(availW > 0) || !(availH > 0)) return 1;
    return Math.max(0.1, Math.min(1, availW / s.width, availH / s.height));
  };
  /**
   * 照現在的畫布大小、縮放設定排好畫布：畫布元素是放大後的大小（Fabric 的縮放：放大後線條照樣清楚），超出視窗時用捲軸移動。
   * anchor：縮放後這個畫布上的點仍在螢幕的同一個位置（Ctrl+滾輪、兩指縮放以手指為中心，按鈕以畫面中間為中心）
   */
  const applyView = (anchor?: { clientX: number; clientY: number; scene: { x: number; y: number } }) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const s = sizeRef.current;
    const mode = zoomModeRef.current;
    const z = mode === "fit" ? fitZoom(s) : clampZoom(mode, s);
    const cssW = s.width * z;
    const cssH = s.height * z;
    const dpr = window.devicePixelRatio || 1;
    canvas.enableRetinaScaling = cssW * cssH * dpr * dpr <= RETINA_MAX_PIXELS;
    canvas.setDimensions({ width: cssW, height: cssH });
    canvas.setZoom(z);
    // 擦掉照像素找：取樣用的小畫布照高解析度的倍數調整，倍數變了（放得很大時不用高解析度）要重新調整
    canvas.setTargetFindTolerance(canvas.targetFindTolerance);
    setZoomShown(z);
    const host = hostRef.current;
    if (anchor && host) {
      const r = canvas.upperCanvasEl.getBoundingClientRect();
      host.scrollLeft += r.left + anchor.scene.x * z - anchor.clientX;
      host.scrollTop += r.top + anchor.scene.y * z - anchor.clientY;
    }
  };
  /** 螢幕上這一點對到畫布上的哪一點 */
  const sceneAt = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current!;
    const r = canvas.upperCanvasEl.getBoundingClientRect();
    const z = canvas.getZoom();
    return { clientX, clientY, scene: { x: (clientX - r.left) / z, y: (clientY - r.top) / z } };
  };
  /** 畫面中間（縮放按鈕的中心） */
  const viewCenterAnchor = () => {
    const r = hostRef.current?.getBoundingClientRect();
    return r && r.width ? sceneAt(r.left + r.width / 2, r.top + r.height / 2) : undefined;
  };
  const zoomTo = (z: "fit" | number, anchor?: ReturnType<typeof sceneAt>) => {
    zoomModeRef.current = z === "fit" ? "fit" : clampZoom(z, sizeRef.current);
    setZoomFit(z === "fit");
    applyView(anchor);
  };
  const zoomStep = (dir: 1 | -1) => {
    const canvas = canvasRef.current;
    if (canvas) zoomTo(stepZoom(canvas.getZoom(), dir, sizeRef.current), viewCenterAnchor());
  };
  /** 新放上去的東西放在看得到的地方：畫面中間（限制在畫布裡） */
  const placeCenter = (): { x: number; y: number } => {
    const s = sizeRef.current;
    const a = viewCenterAnchor();
    if (!a) return { x: s.width / 2, y: s.height / 2 };
    return { x: Math.min(s.width, Math.max(0, a.scene.x)), y: Math.min(s.height, Math.max(0, a.scene.y)) };
  };
  /** 換畫布大小（復原、重做、📐 畫布大小）：畫布、方格、縮放跟著換 */
  const applySize = (next: CanvasSize) => {
    sizeRef.current = next;
    setSize(next);
    applyView();
  };
  /**
   * 復原步驟記下的內容：圖形加上畫布大小、那時候的「保留整張畫布」；改大小那一步另外記下改之前的勾選
   */
  const historyJson = (canvas: Canvas) =>
    JSON.stringify({
      ...canvas.toObject(["wbData"]),
      wbSize: sizeRef.current,
      wbKeepFull: keepFullRef.current,
      ...(keepFullBeforeResize.current === null ? {} : { wbKeepFullBefore: keepFullBeforeResize.current }),
    });
  /** 復原步驟裡記的勾選 */
  const keepFullIn = (json: string, key: "wbKeepFull" | "wbKeepFullBefore"): boolean | undefined => {
    const v = (JSON.parse(json) as Record<string, unknown>)[key];
    return typeof v === "boolean" ? v : undefined;
  };
  /**
   * 載入一個復原步驟（不記成新的步驟）。畫布大小變了（復原、重做改大小那一步）：「保留整張畫布」換成 keepFull
   * （復原：改大小之前的勾選；重做：改大小之後的。2026-11-23 複查：改大小時自動勾選的復原後要回去，手動先勾、先取消的也要回到那時候）。
   * 其他步驟不動它：手動勾選不算復原步驟
   */
  const loadHistory = async (canvas: Canvas, json: string, keepFull?: boolean) => {
    const { wbSize, ...scene } = JSON.parse(json) as Record<string, unknown> & { wbSize?: CanvasSize };
    delete scene.wbKeepFull;
    delete scene.wbKeepFullBefore;
    await canvas.loadFromJSON(scene);
    canvas.forEachObject(prepareObject);
    const s = wbSize ?? DEFAULT_CANVAS;
    if (s.width !== sizeRef.current.width || s.height !== sizeRef.current.height) {
      applySize(s);
      if (keepFull !== undefined) {
        keepFullRef.current = keepFull;
        setKeepFull(keepFull);
      }
    }
    canvas.requestRenderAll();
  };

  // ---- 初始化 ----
  useEffect(() => {
    const el = canvasElRef.current!;
    const s0 = sizeRef.current;
    const canvas = new Canvas(el, { width: s0.width, height: s0.height, backgroundColor: page ? "" : "#ffffff", preserveObjectStacking: true, enableRetinaScaling: true });
    canvasRef.current = canvas;
    if (page) {
      const low = canvas.lowerCanvasEl.style;
      low.backgroundColor = "#ffffff";
      low.backgroundImage = `url("${page.href}")`;
      low.backgroundSize = "100% 100%";
      low.backgroundRepeat = "no-repeat";
    }
    // 觸控筆的壓力：Fabric 用滑鼠事件（沒有壓力），另外聽 pointer 事件記下（同一筆輸入的 pointer 事件先到）
    const onPointer = (e: PointerEvent) => {
      const pen = e.pointerType === "pen";
      penRef.current = { pen, pressure: pen && e.pressure > 0 ? e.pressure : 0.5 };
    };
    canvas.upperCanvasEl.addEventListener("pointerdown", onPointer, true);
    canvas.upperCanvasEl.addEventListener("pointermove", onPointer, true);
    // 輔助方格：放在 Fabric 外框裡、下層畫布（圖形）與上層畫布（選取框、把手）之間，不接收滑鼠；匯出只用下層畫布，不會有方格
    const gridEl = document.createElement("div");
    gridEl.className = "fe-grid";
    canvas.wrapperEl.insertBefore(gridEl, canvas.upperCanvasEl);
    gridElRef.current = gridEl;
    paintGrid(gridEl, gridRef.current, s0);
    // 開發模式的測試入口：自動化測試可以檢查畫布上的物件
    if (import.meta.env.DEV) {
      const dev = ((window as unknown as { __aiTutorDev?: Record<string, unknown> }).__aiTutorDev ??= {});
      dev.figureCanvas = canvas;
    }
    applyView();
    // 視窗大小變了：符合視窗時重新排（固定倍數時不變）
    const ro = new ResizeObserver(() => zoomModeRef.current === "fit" && applyView());
    if (hostRef.current) ro.observe(hostRef.current);

    // ---- 縮放：Ctrl+滾輪（觸控板兩指縮放也是）、觸控螢幕兩指縮放 ----
    const host = hostRef.current!;
    /** 連續的滾輪、手指移動一個畫面只排一次（每次排都要重配畫布的記憶體） */
    let pending: { z: number; anchor: ReturnType<typeof sceneAt> } | null = null;
    const schedule = (z: number, anchor: ReturnType<typeof sceneAt>) => {
      const first = !pending;
      pending = { z, anchor };
      if (!first) return;
      const run = () => {
        const p = pending;
        pending = null;
        if (p && canvasRef.current === canvas) zoomTo(p.z, p.anchor);
      };
      if (window.requestAnimationFrame) window.requestAnimationFrame(run);
      else setTimeout(run, 16);
    };
    /** 還沒排的縮放算進去之後的倍數（連續的滾輪事件接著上一次的結果算） */
    const currentZoom = () => pending?.z ?? canvas.getZoom();
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return; // 一般的滾輪：捲動畫面
      e.preventDefault(); // 不要整個 App 縮放
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
      const anchor = pending?.anchor.clientX === e.clientX && pending.anchor.clientY === e.clientY ? pending.anchor : sceneAt(e.clientX, e.clientY);
      schedule(clampZoom(currentZoom() * Math.exp(-dy * 0.002), sizeRef.current), anchor);
    };
    host.addEventListener("wheel", onWheel, { passive: false });

    /**
     * 兩指縮放（觸控螢幕）：第二根手指放上去就是縮放、移動畫面，之後的手指移動不交給 Fabric；
     * 第一根手指先開始畫的東西（筆跡、形狀、文字、移動）在手指都放開後撤回，不留復原步驟。
     * 只撤回手指做的：Fabric 處理交給它的手指事件時記下的變更（新增的物件、移動前的樣子、擦掉的物件、記下的復原步驟）。
     * 縮放時別的地方放上去的東西（載入完的圖片、AI 的結果）照樣留著
     * （2026-11-23 複查：原本整個回到放下手指之前，縮放時載入完的圖片也被拿掉、重做也找不回）
     */
    type Gesture = {
      tool: Tool;
      /** 放下第一根手指時的復原、重做紀錄：只有手指改了東西時整個換回去（重做紀錄、滿 60 筆時被擠掉的那一筆都照舊） */
      undo: string[];
      redo: string[];
      /** 手指記下的復原步驟、新增的物件、移動（每個物件移動前在畫布上的位置；多選時是每一個成員） */
      fingerEntries: Set<string>;
      fingerAdded: FabricObject[];
      fingerMoves: Array<{ target: FabricObject; matrix: ReturnType<FabricObject["calcTransformMatrix"]> }>;
      /** 手指擦掉的物件與原本的順序（2026-11-24 第四輪複查：原本沒記，縮放時有圖片載入就放不回去） */
      fingerErased: Array<{ obj: FabricObject; index: number }>;
      /** 這段時間別的地方記下的復原步驟（圖片載入完放上去等） */
      otherChanges: number;
    };
    let gesture: Gesture | null = null;
    /** Fabric 正在處理交給它的手指事件：這時候的變更是手指做的（事件傳到 window 時 Fabric 已經處理完） */
    let fingerDispatch = false;
    const afterDispatch = (e: TouchEvent) => {
      fingerDispatch = false;
      // 沒有變成兩指縮放、手指都放開了：這次的手勢結束
      if (!pinch && e.touches.length === 0) gesture = null;
    };
    let pinch: { dist: number; zoom: number; anchor: ReturnType<typeof sceneAt> } | null = null;
    const touchPair = (t: TouchList) => {
      const a = t[0];
      const b = t[1];
      return { dist: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
    };
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        if (!pinch) {
          gesture = { tool: toolRef.current, undo: undoStack.current.slice(), redo: redoStack.current.slice(), fingerEntries: new Set(), fingerAdded: [], fingerMoves: [], fingerErased: [], otherChanges: 0 };
          fingerDispatch = true;
        }
        return;
      }
      e.stopPropagation();
      e.preventDefault();
      const p = touchPair(e.touches);
      pinch = { dist: p.dist, zoom: currentZoom(), anchor: sceneAt(p.x, p.y) };
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!pinch) {
        fingerDispatch = true;
        return;
      }
      e.stopPropagation();
      e.preventDefault();
      if (e.touches.length < 2) return;
      const p = touchPair(e.touches);
      // 兩指中間的那一點跟著手指走：縮放和移動一起
      schedule(clampZoom((pinch.zoom * p.dist) / pinch.dist, sizeRef.current), { clientX: p.x, clientY: p.y, scene: pinch.anchor.scene });
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (!pinch) {
        fingerDispatch = true;
        return;
      }
      if (e.touches.length > 0) {
        // 還有手指在畫面上：繼續是縮放（剩一根手指時也不交給 Fabric）
        e.stopPropagation();
        if (e.touches.length >= 2) {
          const p = touchPair(e.touches);
          pinch = { dist: p.dist, zoom: currentZoom(), anchor: sceneAt(p.x, p.y) };
        }
        return;
      }
      // 手指都放開：讓 Fabric 收到放開（結束它那邊的狀態，這時候記下的也算手指的），再撤回第一根手指做的
      pinch = null;
      fingerDispatch = true;
      const g = gesture;
      setTimeout(() => void revertGesture(g), 0);
    };
    const revertGesture = async (g: Gesture | null) => {
      if (!g || canvasRef.current !== canvas) return;
      setTool(g.tool);
      if (!g.fingerEntries.size && !g.fingerAdded.length && !g.fingerMoves.length && !g.fingerErased.length) return; // 手指沒有改到東西
      if (!g.otherChanges) {
        // 只有手指改了東西：復原、重做紀錄整個換回放下手指之前，畫布回到那時候
        undoStack.current = g.undo;
        redoStack.current = g.redo;
        restoring.current = true;
        try {
          await loadHistory(canvas, g.undo[g.undo.length - 1]);
        } finally {
          restoring.current = false;
        }
      } else {
        // 縮放時別的地方也放了東西：只拿掉手指加的、把手指移動的放回原位、手指擦掉的照原本的順序放回去，其他的留著。
        // 先拆開多選（圖片載入完改選新圖時多選已經拆開，成員停在拖曳後的位置），再把每一個物件放回原本在畫布上的位置
        restoring.current = true;
        try {
          canvas.discardActiveObject();
          for (const m of g.fingerMoves) {
            util.applyTransformToObject(m.target, m.matrix);
            m.target.setCoords();
          }
          for (const o of g.fingerAdded) canvas.remove(o);
          // 已經在畫布上的不再放（被系統取消時 onCancel 已經放回去了）
          const onCanvas = new Set(canvas.getObjects());
          for (let k = g.fingerErased.length - 1; k >= 0; k--) {
            const { obj, index } = g.fingerErased[k];
            if (!onCanvas.has(obj)) canvas.insertAt(index, obj);
          }
        } finally {
          restoring.current = false;
        }
        // 復原紀錄：這段時間記下的步驟（裡面可能有手指還沒畫完的形狀、拖到一半的位置）合成一步，就是現在的樣子；
        // 按一次復原回到放下手指之前（縮放時放上去的東西一起拿掉）。重做紀錄照新的動作清掉（2026-11-23 複查）
        undoStack.current = [...g.undo, historyJson(canvas)];
        if (undoStack.current.length > 60) undoStack.current.shift();
        redoStack.current = [];
        canvas.requestRenderAll();
      }
      setSel(null);
      setHistoryInfo({ canUndo: undoStack.current.length > 1, canRedo: redoStack.current.length > 0 });
    };
    host.addEventListener("touchstart", onTouchStart, { capture: true, passive: false });
    host.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    host.addEventListener("touchend", onTouchEnd, { capture: true });
    host.addEventListener("touchcancel", onTouchEnd, { capture: true });
    for (const t of ["touchstart", "touchmove", "touchend", "touchcancel"] as const) window.addEventListener(t, afterDispatch);
    // 手指新增的物件、開始移動的物件（移動前的樣子）
    canvas.on("object:added", (opt) => {
      if (gesture && fingerDispatch && !restoring.current) gesture.fingerAdded.push(opt.target);
    });
    canvas.on("before:transform", (opt) => {
      if (!gesture || !fingerDispatch) return;
      // 多選：記下每一個成員在畫布上的位置（之後多選可能被拆開，只記多選本身會放不回去；2026-11-23 複查）
      const t = opt.transform.target;
      for (const o of t instanceof ActiveSelection ? t.getObjects() : [t]) gesture.fingerMoves.push({ target: o, matrix: o.calcTransformMatrix() });
    });

    const snapshot = () => {
      if (restoring.current) return;
      // 擦到一半（還沒放開）時有東西放上畫布（圖片載入完）：先不記，擦完或被取消時再記
      // （2026-11-24 第三輪複查：原本這時記下的步驟少了還沒確認的擦除，取消後復原、重做，放回去的筆跡又不見）
      if (erasing) {
        erasing.deferred = true;
        if (gesture && !fingerDispatch) gesture.otherChanges++;
        return;
      }
      const json = historyJson(canvas);
      undoStack.current.push(json);
      if (gesture) {
        if (fingerDispatch) gesture.fingerEntries.add(json);
        else gesture.otherChanges++;
      }
      if (undoStack.current.length > 60) undoStack.current.shift();
      redoStack.current = [];
      setHistoryInfo({ canUndo: undoStack.current.length > 1, canRedo: false });
    };
    canvas.on("object:added", snapshot);
    // 拖拉縮放文字放開時、多選一起縮放後取消選取時：縮放換算回字級（在記下復原步驟之前；SPEC §11）
    bakeTextScaleOnResize(canvas, () => canvas.requestRenderAll());
    canvas.on("object:modified", snapshot);
    canvas.on("object:removed", snapshot);

    // 載入既有圖
    (async () => {
      restoring.current = true;
      try {
        const meta = props.initialSvg ? readFigureMeta(props.initialSvg) : null;
        if (page) {
          if (meta?.fabric) {
            await canvas.loadFromJSON(upgradeTextObjects(meta.fabric as Record<string, unknown>));
            canvas.forEachObject(prepareObject);
          }
        } else if (meta?.origin === "editor" && meta.fabric) {
          // 舊圖的文字換成 WbText（才能加方框；SPEC §11）
          await canvas.loadFromJSON(upgradeTextObjects(meta.fabric as Record<string, unknown>));
          canvas.forEachObject(prepareObject);
        } else if (props.initialSvg) {
          // agent 畫的圖或 AI 產圖：整張當成一個可移動、縮放的底圖
          const svg = stripFigureMeta(props.initialSvg);
          const img = await FabricImage.fromURL(svgDataUrl(svg));
          const { width: w, height: h } = sizeRef.current;
          const scale = Math.min(1, (w - 40) / (img.width || w), (h - 40) / (img.height || h));
          img.set({ left: w / 2, top: h / 2, originX: "center", originY: "center", scaleX: scale, scaleY: scale });
          canvas.add(img);
        }
        canvas.backgroundColor = page ? "" : "#ffffff";
        canvas.requestRenderAll();
      } catch (e) {
        setError(`載入圖檔失敗：${(e as Error).message}`);
      } finally {
        restoring.current = false;
        undoStack.current = [historyJson(canvas)];
        setHistoryInfo({ canUndo: false, canRedo: false });
      }
    })();

    // ---- 畫形狀 ----
    // box：拉的框（多邊形的預覽撐滿這個框；放開時用它做出圖形）
    // last：指標最後的位置（沒有照 Shift 改過；拉到一半按下、放開 Shift 時重算）
    let drawing: { obj: FabricObject; x0: number; y0: number; box: Box; last: { x: number; y: number } } | null = null;
    const pt = (opt: TPointerEventInfo) => opt.scenePoint ?? canvas.getScenePoint(opt.e);
    /**
     * 這一筆擦掉的物件與原本的順序（被系統取消時放回去）；deferred：擦的時候有別的變更，還沒記復原步驟；
     * last：上一次看過的位置（螢幕上的畫布座標）和那時的畫面（view：縮放、捲動）
     */
    let erasing: { removed: Array<{ obj: FabricObject; index: number }>; deferred?: boolean; last?: { x: number; y: number; view: string } } | null = null;
    /**
     * 現在的畫面：縮放（Fabric 的轉換）和畫布在螢幕上的位置、大小（Fabric 照這個把螢幕位置換成畫布座標）。
     * 變了的話，同一個螢幕位置對到圖上的另一個地方。看實際位置，畫布裡面捲動、外層捲動、視窗重新排版都算
     * （第七輪複查：原本只看畫布裡面的捲動，縮小視窗、捲動外層時畫布移了位置卻沒發現）
     */
    const viewNow = () => {
      const r = canvas.upperCanvasEl.getBoundingClientRect();
      return `${canvas.viewportTransform.join(",")}|${r.left},${r.top},${r.width},${r.height}`;
    };
    /**
     * 這一點碰到的最上面一個物件：外框加上容差先篩，再照像素看（容差內有畫到就算）。
     * 不用 Fabric 找的：Fabric 只看外框裡面，水平、垂直的細線外框只有線那麼粗，容差用不上
     */
    const eraserHit = (vx: number, vy: number): FabricObject | undefined => {
      const scene = new Point(vx, vy).transform(util.invertTransform(canvas.viewportTransform));
      const pad = ERASER_TOLERANCE / canvas.getZoom();
      const objs = canvas.getObjects();
      for (let i = objs.length - 1; i >= 0; i--) {
        const o = objs[i];
        if (!o.visible || !o.evented) continue;
        const b = o.getBoundingRect();
        if (scene.x < b.left - pad || scene.x > b.left + b.width + pad || scene.y < b.top - pad || scene.y > b.top + b.height + pad) continue;
        if (!canvas.isTargetTransparent(o, vx, vy)) return o;
      }
      return undefined;
    };
    /**
     * 擦掉碰到的：從上一次的位置到這裡，每隔幾個像素看一次（2026-11-24 第五輪複查之後實測：拖得快時一次移動好幾個像素，
     * 只看事件落下的那一點，橫線、直線常被跳過）。每一點擦最上面碰到的一個
     */
    const eraseAt = (opt: TPointerEventInfo) => {
      if (!erasing) return;
      const p = opt.viewportPoint ?? canvas.getViewportPoint(opt.e);
      const view = viewNow();
      // 按著的時候縮放、捲動過：上一個位置是舊畫面的座標，從這一點重新看（2026-11-24 第六輪複查：
      // 原本把縮放前、後的座標接成一段，Ctrl＋滾輪放大後移動一個像素，擦掉畫布另一處的東西）。已經擦掉的照樣算在這一步
      const from = erasing.last?.view === view ? erasing.last : p;
      const n = Math.max(1, Math.ceil(Math.hypot(p.x - from.x, p.y - from.y) / ERASER_STEP));
      const targets: FabricObject[] = [];
      // 上一個位置已經看過，從下一點開始（剛按下時 from 就是這裡，只看這一點）
      for (let k = 1; k <= n; k++) {
        const hit = eraserHit(from.x + ((p.x - from.x) * k) / n, from.y + ((p.y - from.y) * k) / n);
        if (hit && !targets.includes(hit)) targets.push(hit);
      }
      erasing.last = { x: p.x, y: p.y, view };
      // 沒找到時用 Fabric 找到的（照像素找不了的時候，例如測試環境）
      if (!targets.length && opt.target) targets.push(opt.target);
      for (const target of targets) {
        const index = canvas.getObjects().indexOf(target);
        if (index < 0) continue;
        restoring.current = true;
        canvas.remove(target);
        restoring.current = false;
        erasing.removed.push({ obj: target, index });
        // 手指擦的：之後變成兩指縮放時要放回去
        if (gesture && fingerDispatch) gesture.fingerErased.push({ obj: target, index });
      }
      if (targets.length) canvas.requestRenderAll();
    };
    /**
     * 系統取消了這次觸控、筆的動作（pointercancel、touchcancel，例如手掌碰到、系統手勢）：Fabric 不處理取消，收不到放開。
     * 擦到一半：擦掉的放回原本的順序，當成沒擦（2026-11-24 複查：原本刪除留著、卻沒記成復原步驟，按 ↶ 退到更早的一步）；
     * 拉到一半的形狀：拿掉預覽；畫到一半的筆跡丟掉。
     * 最後替 Fabric 收尾（第二輪複查）：Fabric 觸控開始時拿掉畫布的滑鼠監聽、放開時才加回來，
     * 被取消就一直沒加回來，下一次滑鼠點擊送不到畫布；筆跡也還算「畫到一半」，觸控筆懸空移動時會接著畫
     */
    const onCancel = (e: Event) => {
      if (erasing) {
        const { removed, deferred } = erasing;
        erasing = null;
        restoring.current = true;
        try {
          for (let k = removed.length - 1; k >= 0; k--) canvas.insertAt(removed[k].index, removed[k].obj);
        } finally {
          restoring.current = false;
        }
        // 擦的時候有東西放上畫布：現在（擦掉的已經放回去）才記成一個復原步驟
        if (deferred) snapshot();
        canvas.requestRenderAll();
      }
      if (drawing) {
        const { obj } = drawing;
        drawing = null;
        restoring.current = true;
        canvas.remove(obj);
        restoring.current = false;
        canvas.requestRenderAll();
      }
      const fabric = canvas as unknown as { _isCurrentlyDrawing?: boolean; _onTouchEnd?(e: Event): void; _onMouseUp?(e: Event): void };
      if (fabric._isCurrentlyDrawing) {
        fabric._isCurrentlyDrawing = false;
        canvas.clearContext(canvas.contextTop);
      }
      // 手指都離開了才收尾（還有手指在畫面上時 Fabric 自己會等最後一根放開）；滑鼠、筆的取消照放開收尾
      if (e.type === "touchcancel") {
        if (!(e as TouchEvent).touches?.length) fabric._onTouchEnd?.(e);
      } else fabric._onMouseUp?.(e);
    };
    host.addEventListener("pointercancel", onCancel, true);
    host.addEventListener("touchcancel", onCancel, true);
    canvas.on("mouse:down", (opt) => {
      if (toolRef.current === "eraser") {
        erasing = { removed: [] };
        eraseAt(opt);
        return;
      }
      // 點到圖形本身（不是節點、小方塊）：取消選取節點
      if (opt.target instanceof WbPoly && !opt.transform?.corner && clearActiveNode(opt.target)) setSel(selectionInfo(canvas));
      const t = toolRef.current;
      if (t === "select" || t === "pen") return;
      if (opt.target && t === "text") return;
      const p = pt(opt);
      const { color: c, width: w, dash: d } = styleRef.current;
      let obj: FabricObject | null = null;
      // Fabric 7 預設以中心為原點；拖曳畫形狀時用左上角比較直觀
      const origin = { originX: "left" as const, originY: "top" as const };
      if (t === "line" || t === "arrow" || t === "curve") obj = new Line([p.x, p.y, p.x, p.y], { stroke: c, strokeWidth: w, strokeLineCap: "round", selectable: false });
      // 拉的時候就畫出多邊形（原本只有虛線外框，2026-11-29 手動測試 11.7；三角形本來就用 Triangle 預覽）
      if (t === "polygon") obj = polyPreview("polygon", sidesRef.current, p, { stroke: c, strokeWidth: w });
      if (t === "loop") obj = new Ellipse({ ...origin, left: p.x, top: p.y, rx: 1, ry: 1, fill: "transparent", stroke: c, strokeWidth: 1, strokeDashArray: [5, 4], selectable: false });
      if (t === "rect") obj = new Rect({ ...origin, left: p.x, top: p.y, width: 1, height: 1, fill: "transparent", stroke: c, strokeWidth: w, selectable: false });
      if (t === "ellipse") obj = new Ellipse({ ...origin, left: p.x, top: p.y, rx: 1, ry: 1, fill: "transparent", stroke: c, strokeWidth: w, selectable: false });
      if (t === "triangle") obj = new Triangle({ ...origin, left: p.x, top: p.y, width: 1, height: 1, fill: "transparent", stroke: c, strokeWidth: w, selectable: false });
      if (t === "text") {
        // 字級與方框沿用上一次的設定（SPEC §11：同一張圖的文字大小一致）
        const ts = textStyleRef.current;
        const text = new WbText("文字", { ...origin, left: p.x, top: p.y, fontSize: ts.size, fill: c, fontFamily: TEXT_FONT, box: ts.box, boxFill: ts.fill });
        canvas.add(text);
        canvas.setActiveObject(text);
        text.enterEditing();
        text.selectAll();
        setTool("select");
        return;
      }
      if (!obj) return;
      // 拉的時候就看得到線型（曲環的預覽本來就是細虛線，照舊）
      if (t !== "loop" && d !== "solid") obj.set({ strokeDashArray: dashArray(d, w, obj.strokeLineCap === "round") });
      // 拉形狀時的預覽：不記進復原步驟、不存進圖檔（拉的時候剛好有圖片放上畫布，那一步不會帶著預覽；
      // 復原再重做也不會多出一個 1×1 的形狀。2026-11-23 複查）。拉完時才變成真的形狀
      obj.excludeFromExport = true;
      restoring.current = true; // 拖曳過程不要記 undo
      canvas.add(obj);
      restoring.current = false;
      drawing = { obj, x0: p.x, y0: p.y, box: dragBox(p.x, p.y, p), last: p };
    });
    /** 拉到 p：按住 Shift 時畫正的（正方形、正圓、正三角形、正多邊形、水平／垂直／45° 的線；SPEC §11.2.4） */
    const dragTo = (p: { x: number; y: number }, shift: boolean) => {
      if (!drawing) return;
      drawing.last = p;
      const { obj, x0, y0 } = drawing;
      const q = shift ? constrainPoint(toolRef.current as DragTool, sidesRef.current, x0, y0, p) : p;
      const box = (drawing.box = dragBox(x0, y0, q));
      if (obj instanceof Line) obj.set({ x2: q.x, y2: q.y });
      else if (obj instanceof Ellipse) obj.set({ left: box.left, top: box.top, rx: box.width / 2, ry: box.height / 2 });
      else if (obj instanceof Polygon) updatePolyPreview(obj, "polygon", sidesRef.current, box);
      else obj.set(box);
      obj.setCoords();
      canvas.requestRenderAll();
    };
    canvas.on("mouse:move", (opt) => {
      if (erasing) return eraseAt(opt);
      if (!drawing) return;
      dragTo(pt(opt), !!(opt.e as MouseEvent).shiftKey);
    });
    // 拉到一半按下或放開 Shift：立刻照新的樣子重畫（不用等滑鼠動）。照 shiftKey：兩個 Shift 都按著、放開一個時還算按著
    const onShiftKey = (e: KeyboardEvent) => {
      if (e.key === "Shift" && drawing) dragTo(drawing.last, e.shiftKey);
    };
    window.addEventListener("keydown", onShiftKey);
    window.addEventListener("keyup", onShiftKey);
    canvas.on("mouse:up", () => {
      if (erasing) {
        const { removed, deferred } = erasing;
        erasing = null;
        // 這次擦掉的一起算一個復原步驟（擦的時候放上畫布的東西也在這一步裡）
        if (removed.length || deferred) canvas.fire("object:modified", {} as never);
        return;
      }
      if (!drawing) return;
      const { obj, box: dragged } = drawing;
      drawing = null;
      restoring.current = true;
      canvas.remove(obj);
      restoring.current = false;
      const tiny = obj instanceof Line ? Math.hypot((obj.x2 ?? 0) - (obj.x1 ?? 0), (obj.y2 ?? 0) - (obj.y1 ?? 0)) < 4 : dragged.width < 3 && dragged.height < 3;
      if (tiny) return;
      // 矩形、圓直接用預覽當成畫好的形狀：從這裡開始要存進圖檔
      obj.set({ selectable: true, evented: true, excludeFromExport: false });
      let created: FabricObject = obj;
      const t = toolRef.current;
      const s = styleRef.current;
      const style = { stroke: s.color, strokeWidth: s.width };
      // 封閉圖形：目前的填色、框線（沒有填色時一定有框線）
      const closedStyle = { ...style, ...shapeStyle(s.fillColor ? { color: s.fillColor, alpha: s.fillAlpha } : null, s.outline, s.color) };
      const box = dragged;
      // 線、曲線、三角形、多邊形、曲環：可以拖曳頂點、每一段改直／曲的圖形（SPEC §11.2）
      if (obj instanceof Line && (t === "line" || t === "arrow" || t === "curve")) {
        const a = { x: obj.x1 ?? 0, y: obj.y1 ?? 0 };
        const b = { x: obj.x2 ?? 0, y: obj.y2 ?? 0 };
        created =
          t === "curve"
            ? new WbPoly(initialCurve(a, b), { ...style, fill: "", segs: ["curve", "curve"], shapeKind: "line" })
            : new WbPoly([a, b], { ...style, fill: "", shapeKind: "line", arrowEnd: t === "arrow" });
      } else if (t === "triangle") created = new WbPoly(isoTriangle(box), { ...closedStyle, closed: true, shapeKind: "triangle" });
      else if (t === "polygon") created = new WbPoly(dragShapePoints("polygon", sidesRef.current, box), { ...closedStyle, closed: true, shapeKind: "loop" });
      else if (t === "loop") created = new WbPoly(ellipsePoints(LOOP_POINTS, box), { ...closedStyle, closed: true, shapeKind: "loop", segs: Array(LOOP_POINTS).fill("curve") });
      else {
        obj.set(closedStyle);
        if (obj instanceof Rect) addSlantControl(obj);
      }
      // 目前的線型（曲環的預覽是細虛線，做出來的圖形照目前的線型）
      created.set({ strokeDashArray: null });
      applyDash([created], s.dash);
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
      if (data.kind === "latex") openPanel("latex", target);
      // 舊的「函數圖」也用科學繪圖開啟
      if (data.kind === "dsl") openPanel(data.preset === "function" || data.preset === "science" ? "science" : data.preset, target);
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
      host.removeEventListener("wheel", onWheel);
      host.removeEventListener("touchstart", onTouchStart, { capture: true });
      host.removeEventListener("touchmove", onTouchMove, { capture: true });
      host.removeEventListener("touchend", onTouchEnd, { capture: true });
      host.removeEventListener("touchcancel", onTouchEnd, { capture: true });
      host.removeEventListener("pointercancel", onCancel, true);
      host.removeEventListener("touchcancel", onCancel, true);
      for (const t of ["touchstart", "touchmove", "touchend", "touchcancel"] as const) window.removeEventListener(t, afterDispatch);
      canvas.upperCanvasEl.removeEventListener("pointerdown", onPointer, true);
      canvas.upperCanvasEl.removeEventListener("pointermove", onPointer, true);
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", onShiftKey);
      window.removeEventListener("keyup", onShiftKey);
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
      const brush = new PressureBrush(canvas, () => penRef.current);
      brush.color = color;
      brush.width = width;
      brush.decimate = 1.5;
      canvas.freeDrawingBrush = brush;
    }
    const selectable = tool === "select";
    canvas.selection = selectable;
    canvas.forEachObject((o) => o.set({ selectable, evented: selectable || tool === "text" || tool === "eraser" }));
    // 擦掉：照實際畫到的地方判斷碰到哪一個（不是外框），手寫的長筆跡才不會隔空被擦掉
    canvas.perPixelTargetFind = tool === "eraser";
    // 容差要用 setTargetFindTolerance 設：Fabric 在這裡照容差調整取樣用的小畫布（2026-11-24 第五輪複查：
    // 原本直接改 targetFindTolerance，小畫布停在 1×1，只看得到點下去左上方 6 像素那一點，預設粗細的筆跡擦不掉）
    canvas.setTargetFindTolerance(tool === "eraser" ? ERASER_TOLERANCE : 0);
    canvas.hoverCursor = tool === "eraser" ? "cell" : "move";
    if (!selectable) canvas.discardActiveObject();
    canvas.defaultCursor = tool === "select" ? "default" : tool === "eraser" ? "cell" : "crosshair";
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

  // ---- 線型、線寬（SPEC §11.2.4）：有選到圖形就改它們（虛線照新的線寬重算），也記成之後畫的圖形的設定 ----
  const shownDash = sel?.stroke?.dash ?? dash;
  const shownWidth = sel?.stroke?.width ?? width;
  const widthOptions = [1, 2, 3, 5, 8, 12].includes(shownWidth) ? [1, 2, 3, 5, 8, 12] : [...[1, 2, 3, 5, 8, 12], shownWidth].sort((a, b) => a - b);
  const pickDash = (k: DashKind) => {
    setDash(k);
    const canvas = canvasRef.current;
    if (canvas && applyDash(canvas.getActiveObjects(), k)) changedStyle(canvas);
  };
  const pickWidth = (w: number) => {
    setWidth(w);
    const canvas = canvasRef.current;
    if (!canvas || !applyWidth(canvas.getActiveObjects(), w)) return;
    const active = canvas.getActiveObject();
    if (active instanceof ActiveSelection) active.triggerLayout(); // 多選的外框跟著線寬
    active?.setCoords();
    changedStyle(canvas);
  };
  /** 變正（選取工具列；只選一個圖形時）：一個復原步驟，本來就是正的不記 */
  const pickRegular = (a: RegularAction) => {
    const canvas = canvasRef.current;
    const o = canvas?.getActiveObject();
    if (!canvas || !o || !regularize(o, a)) return;
    changedStyle(canvas);
  };

  // ---- 文字的字級與方框（SPEC §11）：有選到文字就改它們（多選一次改全部），也記成之後放的文字的設定 ----
  const activeTexts = sel ? (canvasRef.current?.getActiveObjects().filter(isText) ?? []) : [];
  const shownTextSize = activeTexts.length ? sharedTextSize(activeTexts) : textStyle.size;
  const shownTextBox = activeTexts.length ? (sharedTextBox(activeTexts) ?? { box: false, fill: null }) : { box: textStyle.box, fill: textStyle.fill };
  /** 改了選到的文字：多選的外框跟著更新，記成一個復原步驟 */
  const changedTexts = (canvas: Canvas) => {
    const active = canvas.getActiveObject();
    if (active instanceof ActiveSelection) active.triggerLayout();
    active?.setCoords();
    changedStyle(canvas);
  };
  const pickTextSize = (n: number) => {
    const size = clampTextSize(n);
    updateTextStyle({ size });
    const canvas = canvasRef.current;
    const texts = canvas?.getActiveObjects().filter(isText) ?? [];
    if (!canvas || !texts.length) return;
    for (const t of texts) setTextSize(t, size);
    changedTexts(canvas);
  };
  const pickTextBox = (patch: { box?: boolean; fill?: string | null }) => {
    updateTextStyle({ ...(patch.box !== undefined ? { box: patch.box } : {}), ...(patch.fill !== undefined ? { fill: patch.fill } : {}) });
    const canvas = canvasRef.current;
    const texts = (canvas?.getActiveObjects() ?? []).filter((o): o is WbText => o instanceof WbText);
    if (!canvas || !texts.length) return;
    for (const t of texts) {
      t.set({ ...(patch.box !== undefined ? { box: patch.box } : {}), ...(patch.fill !== undefined ? { boxFill: patch.fill } : {}) });
      t.dirty = true;
      t.setCoords();
    }
    changedTexts(canvas);
  };

  const undo = async () => {
    const canvas = canvasRef.current;
    if (!canvas || undoStack.current.length < 2) return;
    const undone = undoStack.current.pop()!;
    redoStack.current.push(undone);
    restoring.current = true;
    // 復原改大小那一步：「保留整張畫布」回到改之前
    await loadHistory(canvas, undoStack.current[undoStack.current.length - 1], keepFullIn(undone, "wbKeepFullBefore"));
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
    // 重做改大小那一步：「保留整張畫布」照改之後
    await loadHistory(canvas, next, keepFullIn(next, "wbKeepFull"));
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
    const { width: w, height: h } = sizeRef.current;
    const scale = Math.min(1, (w * frac) / (img.width || w), (h * frac) / (img.height || h));
    const prev = opts.replace;
    // 新放的放在畫面中間（放大後捲到別處時，放在看得到的地方）
    const at = prev ? null : placeCenter();
    img.set({
      left: prev ? prev.left : at!.x,
      top: prev ? prev.top : at!.y,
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
    if (page && initialMeta) {
      // PDF 的頁：整頁＋筆跡（擦光了也可以存：就是原頁）；顯示範圍、來源照舊
      const s = sizeRef.current;
      const annotations = canvas.getObjects().length ? canvas.toSVG(fullSvgOptions(s) as never) : undefined;
      const cap = caption.trim() || initialMeta.caption || "頁面";
      props.onSave(
        pageFigure(page, { caption: cap, from: initialMeta.from ?? { kind: "pdf", path: "" }, annotations, fabric: annotations ? canvas.toObject(["wbData"]) : undefined, crop: initialMeta.crop, createdBy: initialMeta.createdBy }),
        cap,
      );
      return;
    }
    if (canvas.getObjects().length === 0) {
      setError("畫布是空的，沒有東西可以存。");
      return;
    }
    // 預設裁掉空白邊：只存內容的範圍（加一點留白）；畫布本身照舊，按兩下重新編輯時內容不變。
    // 寬高、範圍都是畫布單位：和目前放大幾倍無關
    const s = sizeRef.current;
    const box = (keepFull ? null : trimmedBox(canvas, s)) ?? { x: 0, y: 0, width: s.width, height: s.height };
    const svg = canvas.toSVG({ suppressPreamble: true, width: String(box.width), height: String(box.height), viewBox: box } as never);
    const meta: FigureMeta = {
      format: "wb-figure",
      version: 1,
      origin: "editor",
      caption: caption.trim() || "圖",
      ...(keepFull ? { fullCanvas: true } : {}),
      canvas: { width: s.width, height: s.height },
      fabric: canvas.toObject(["wbData"]),
      createdBy: "student",
      createdAt: new Date().toISOString(),
    };
    props.onSave(wrapFigure(svg, meta), meta.caption!);
  };

  /**
   * 📐 畫布大小：已經畫好的東西位置、大小都不動（從左上角算）；超出畫布的照樣留著，存檔時看不到，提示有幾個。
   * 改了就勾選「保留整張畫布」（要的是固定大小；可以再取消）。算一個復原步驟
   */
  const resizeCanvas = (next: CanvasSize) => {
    const canvas = canvasRef.current;
    setPanel(null);
    if (!canvas) return;
    const s = { width: clampSide(next.width, sizeRef.current.width), height: clampSide(next.height, sizeRef.current.height) };
    if (s.width === sizeRef.current.width && s.height === sizeRef.current.height) return;
    applySize(s);
    keepFullBeforeResize.current = keepFullRef.current; // 這一步記下改之前的勾選（復原時回到它）
    keepFullRef.current = true; // 和勾選之後
    setKeepFull(true);
    const outside = objectsOutside(canvas, s);
    setError(outside ? `有 ${outside} 個物件超出畫布，存檔時看不到超出的部分；可以把它們移回畫布裡。` : null);
    canvas.fire("object:modified", {} as never); // 一個復原步驟（記下新的大小）
    keepFullBeforeResize.current = null;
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
   * 開 ∑ 公式、坐標軸、科學繪圖的面板：target 是雙擊要重新編輯的物件；從工具列開是新增（不改正在編輯的那一個，
   * 原本編輯甲的時候按工具列的按鈕，存檔會取代甲）。每次都是新的面板（panelSeq）
   */
  const openPanel = (p: "latex" | "axes2d" | "axes3d" | "science", target: FabricObject | null = null) => {
    editingRef.current = target;
    setPanel(p);
    setPanelSeq((n) => n + 1);
  };
  /**
   * AI 做完時只關它自己開始時的那一次面板：等的時候開了別的面板（例如 ∑ 公式、正在改的坐標軸），或關掉之後又開了同一種面板
   * 寫下一次的需求，面板和草稿都留著（第 66 輪後第 4、5 次複查）。正在改的物件（editingRef）是那些面板的，不動。
   * panelOpening：面板每換一次（開、關、換成別的）就加一；在畫面更新的同一步加（layout effect），之後回來的 AI 不會看到舊的號碼
   */
  const panelOpening = useRef(0);
  useLayoutEffect(() => {
    panelOpening.current += 1;
  }, [panel, refineOpening, panelSeq]);
  const closeAiPanel = (opening: number) => {
    if (panelOpening.current === opening) setPanel(null);
  };
  /** 放到畫布之後只關按下時的那一次面板（等的時候換編了別的物件，那個面板留著） */
  const closePanelOf = (opening: number) => {
    if (panelOpening.current === opening) closePanel();
  };

  const insertLatex = async (tex: string, size: number) => {
    const { svg } = texImageSvg(tex, size, color);
    const mine = panelOpening.current;
    await addImageUrl(svgDataUrl(svg), { kind: "latex", tex }, { replace: editingRef.current, maxFrac: 1 });
    closePanelOf(mine);
  };

  const insertDsl = async (spec: FigureSpec, preset: "axes2d" | "axes3d" | "function" | "science") => {
    const r = renderFigure({ ...spec, background: "none" });
    if (r.warnings.length) setError(r.warnings.join("；"));
    const mine = panelOpening.current;
    await addImageUrl(svgDataUrl(r.svg), { kind: "dsl", spec, preset }, { replace: editingRef.current, maxFrac: 0.8 });
    closePanelOf(mine);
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
        // 整張畫布照 100% 送出（和目前放大幾倍無關）
        const svg = canvas.toSVG(fullSvgOptions(sizeRef.current) as never);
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
      setError(`不能 AI 微調。${props.ai.cannotGenerate ?? NO_IMAGE_TEXT}`);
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
  const noGenTip = noGen ? (props.ai?.cannotGenerate ?? NO_IMAGE_TEXT) : undefined;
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
          {toolBtn("pen", "✎ 筆", "手繪（觸控筆會跟著壓力變粗細）")}
          {toolBtn("eraser", "🧽 擦掉", "擦掉：碰到的筆跡、圖形、文字整個刪掉（按 ↶ 可以復原）")}
          {toolBtn("line", "╱ 線", "線：畫好後可以加點變成折線、加箭頭、改成曲線；按住 Shift 只能水平、垂直或 45°")}
          {toolBtn("arrow", "➝ 箭頭", "箭頭（線＋終點箭頭）")}
          {toolBtn("curve", "〰 曲線", "曲線：平滑通過每一個點；3 個點時可以改成正圓弧")}
          {toolBtn("rect", "▭ 矩形", "矩形：上邊的小菱形左右拖曳可以變成平行四邊形；按住 Shift 畫正方形")}
          {toolBtn("ellipse", "◯ 圓", "圓／橢圓；按住 Shift 畫正圓")}
          {toolBtn("triangle", "△ 三角形", "三角形：三個頂點都可以拖曳；按住 Shift 畫正三角形")}
          {toolBtn("polygon", "⬠ 多邊形", "多邊形：先選邊數，拉框畫出多邊形（按住 Shift 是正多邊形），再拖曳頂點；每一邊都可以改成曲線")}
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
          <button type="button" className="fe-tool" onClick={() => openPanel("latex")}>∑ 公式</button>
          <button type="button" className="fe-tool" onClick={() => openPanel("axes2d")}>⊥ 坐標軸</button>
          <button type="button" className="fe-tool" onClick={() => openPanel("axes3d")}>⟂ 3D 軸</button>
          <button type="button" className="fe-tool" onClick={() => openPanel("science")} title="函數、方程式、不等式區域、參數式、3D 曲面與空間曲線">📈 科學繪圖</button>
          <label className="fe-tool file">
            🖼 圖片
            <input type="file" accept="image/*" onChange={(e) => e.target.files?.[0] && void addImageFile(e.target.files[0])} hidden />
          </label>
          <button type="button" className="fe-tool ai" disabled={noGen} title={noGenTip} onClick={() => setPanel("ai")}>✨ AI 產圖</button>
          {!page && (
            <button type="button" className="fe-tool ai" disabled={noGen} title={noGenTip} onClick={() => setPanel("beautify")}>
              🪄 AI 美化
            </button>
          )}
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
          <select value={shownWidth} onChange={(e) => pickWidth(Number(e.target.value))} aria-label="線寬" title="線寬：有選到圖形時改它們">
            {widthOptions.map((w) => (
              <option key={w} value={w}>
                線寬 {w}
              </option>
            ))}
          </select>
          <LineStyleControls dash={shownDash} onDash={pickDash} />
        </div>
        <FillControls className="fe-group" colors={COLORS} fill={shownFill} alpha={shownAlpha} outline={shownOutline} onFill={pickFill} onAlpha={pickAlpha} onOutline={pickOutline} />
        {(tool === "text" || activeTexts.length > 0) && (
          <div className="fe-group fe-text-group" aria-label="文字的字級與方框">
            <span className="fe-fill-label">字級</span>
            {TEXT_SIZES.map((t) => (
              <button key={t.size} type="button" className={`fe-tool ${shownTextSize === t.size ? "on" : ""}`} onClick={() => pickTextSize(t.size)} title={`${t.label}（${t.size}）`}>
                {t.label}
              </button>
            ))}
            <TextSizeInput value={shownTextSize} onCommit={pickTextSize} />
            <button type="button" className={`fe-tool ${shownTextBox.box ? "on" : ""}`} onClick={() => pickTextBox({ box: !shownTextBox.box })} title="方框：字的外面圍一個矩形框（框線用文字的顏色）">
              ▭ 方框
            </button>
            <span className="fe-fill-label">底色</span>
            <button type="button" className={`fe-swatch none ${shownTextBox.fill === null ? "on" : ""}`} onClick={() => pickTextBox({ fill: null })} aria-label="不要底色" title="不要底色" />
            {BOX_FILLS.map((c) => (
              <button key={c} type="button" className={`fe-swatch ${shownTextBox.fill === c ? "on" : ""}`} style={{ background: c }} onClick={() => pickTextBox({ fill: c })} aria-label={`底色 ${c}`} title="方框的底色" />
            ))}
          </div>
        )}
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
        <div className="fe-group">
          {!page && (
            <button type="button" className="fe-tool" onClick={() => setPanel("size")} title="畫布大小：存成圖檔的大小">
              📐 {size.width}×{size.height}
            </button>
          )}
          <button type="button" className="fe-tool" onClick={() => zoomStep(-1)} disabled={zoomShown <= MIN_ZOOM + 1e-3} title="縮小（Ctrl＋滾輪；觸控螢幕兩指縮放）" aria-label="縮小">
            －
          </button>
          <button type="button" className="fe-tool fe-zoom-value" onClick={() => zoomTo(1, viewCenterAnchor())} title="目前的顯示比例（按一下回到 100%）">
            {Math.round(zoomShown * 100)}%
          </button>
          <button type="button" className="fe-tool" onClick={() => zoomStep(1)} disabled={zoomShown >= zoomLimit(size) - 1e-3} title="放大（Ctrl＋滾輪；觸控螢幕兩指縮放）" aria-label="放大">
            ＋
          </button>
          <button type="button" className={`fe-tool ${zoomFit ? "on" : ""}`} onClick={() => zoomTo("fit")} title="整張畫布放進視窗（最大 100%）">
            符合視窗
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
        onRegular={pickRegular}
        poly={polyActions}
      />
      {/* 畫布區：佔滿視窗剩下的高度；放大後在 host 裡捲動，「AI 產圖中」蓋住看得到的範圍 */}
      <div className="fe-stage">
        <div className="fe-canvas-host" ref={hostRef}>
          <canvas ref={canvasElRef} />
        </div>
        {busy && <div className="fe-busy">{busy}</div>}
      </div>
      <p className="fe-hint">提示：雙擊公式、坐標軸、科學繪圖可以重新設定；線與多邊形在線上按兩下加點、在點上按兩下刪點，每一段中間的小方塊點一下切換直線／曲線，點一下節點可以設尖角／圓順；按住 Shift 拉出正方形、正圓、正三角形、正多邊形和水平、垂直、45° 的線；可以直接貼上（Ctrl/⌘+V）圖片。</p>

      {error && (
        <div className="fe-error" role="alert">
          {error} <button type="button" onClick={() => setError(null)}>✕</button>
        </div>
      )}

      {panel === "size" && <CanvasSizePanel size={size} onCancel={closePanel} onOk={resizeCanvas} />}
      {panel === "latex" && (
        <LatexPanel key={`latex-${panelSeq}`} initial={editing?.wbData?.kind === "latex" ? editing.wbData.tex : ""} onCancel={closePanel} onOk={(tex, size) => void insertLatex(tex, size)} />
      )}
      {(panel === "axes2d" || panel === "axes3d" || panel === "function") && (
        <DslPanel
          key={`${panel}-${panelSeq}`}
          preset={panel}
          initial={editing?.wbData?.kind === "dsl" ? editing.wbData.spec : undefined}
          onCancel={closePanel}
          onOk={(spec) => void insertDsl(spec, panel)}
        />
      )}
      {panel === "science" && (
        <SciencePanel
          key={`science-${panelSeq}`}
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
        {page ? (
          <span className="muted small">頁面是鎖住的底：畫的東西疊在上面，原頁不變（🧽 擦掉、↶ 復原都只動你畫的）。</span>
        ) : (
          <label className="inline-check small" title="不勾：存檔時自動裁掉內容外面的空白邊。勾選：照整張畫布存（例如要固定大小對齊）">
            <input type="checkbox" checked={keepFull} onChange={(e) => setKeepFull(e.target.checked)} /> 保留整張畫布
          </label>
        )}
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

/** 📐 畫布大小：常用的大小，或自訂寬高（200～2000） */
function CanvasSizePanel(props: { size: CanvasSize; onOk(size: CanvasSize): void; onCancel(): void }) {
  const [w, setW] = useState(String(props.size.width));
  const [h, setH] = useState(String(props.size.height));
  const next = { width: clampSide(Number(w), props.size.width), height: clampSide(Number(h), props.size.height) };
  return (
    <div className="fe-panel" role="dialog" aria-label="畫布大小">
      <h4>📐 畫布大小</h4>
      <div className="fe-row chips">
        {CANVAS_PRESETS.map((p) => (
          <button
            key={p.label}
            type="button"
            className={`chip ${next.width === p.width && next.height === p.height ? "on" : ""}`}
            onClick={() => {
              setW(String(p.width));
              setH(String(p.height));
            }}
          >
            {p.label} {p.width}×{p.height}
          </button>
        ))}
      </div>
      <div className="fe-row">
        <label>
          寬 <input type="number" min={CANVAS_MIN} max={CANVAS_MAX} step={10} value={w} onChange={(e) => setW(e.target.value)} aria-label="寬" />
        </label>
        <span>×</span>
        <label>
          高 <input type="number" min={CANVAS_MIN} max={CANVAS_MAX} step={10} value={h} onChange={(e) => setH(e.target.value)} aria-label="高" />
        </label>
        <span className="muted small">
          （{CANVAS_MIN}～{CANVAS_MAX}）
        </span>
      </div>
      <p className="muted small">已經畫好的東西位置、大小都不動（從左上角算），超出畫布的部分存檔時看不到。改了會勾選「保留整張畫布」，存成的圖就是這個大小。</p>
      <div className="fe-row end">
        <button type="button" className="btn" onClick={props.onCancel}>取消</button>
        <button type="button" className="btn primary" onClick={() => props.onOk(next)}>套用</button>
      </div>
    </div>
  );
}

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
