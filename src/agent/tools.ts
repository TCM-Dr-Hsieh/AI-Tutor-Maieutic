// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板 agent 的工具。執行環境由 WhiteboardHost 提供（瀏覽器的白板元件，或 Node 測試用的記憶體版本）。
 */
import { compile, format as mathFormat, evaluate, parse, simplify } from "mathjs";
import katex from "katex";
import "katex/contrib/mhchem";
import { applyLineOps, parseLineNumber, splitLines, type LineEditPlan } from "../lib/lineOps";
import { FIGURE_DSL_GUIDE, renderFigure, type FigureSpec } from "../figure/dsl";
import { DEFAULT_ROUND_LIMITS, fillLimits, LIMIT_TOKENS, type RoundLimits } from "./roundLimits";
import { FIGURE_LINE_RE, figureMarkdown, newFigurePath, readFigureMeta, stripFigureMeta, wrapFigure, type FigureFrom, type FigureMeta } from "../figure/svgFile";
import type { PythonAccess } from "../python/types";
import { markdownTable } from "../python/table";
import { clampBox } from "../pdf/transcribe";
import { formatPages, MANY_PAGES, parsePages, PDF_MODE_TITLE, PDF_MODES, type PdfMode } from "../pdf/pageList";
import { parseBlocks } from "../lib/markdown";
import { RESULT_ID_RE } from "../python/types";
import { animationSettings, animationStrip, isAnimatedSpec, renderAnimatedFigure, stillFigureSvg } from "../figure/animate";
import { hasNarration, liftNarration, parseNarration } from "../narration/spec";
import { narrationReport, systemNarration, type NarrationAudioMeta } from "../narration/synth";
import type { NarrationAccess } from "../narration/host";
import { GUIDES, guideLoaded, guidesForTools, guideText, requiredGuides } from "./guides";
import { advancedFeatures } from "../figure/advanced";
import { fragmentSpecErrors } from "../figure/svgFragment";
import type { ToolDef } from "./openrouter";
import type { CompoundHit } from "../chem/pubchem";
import type { AttachmentAccess } from "../attach/agent";
import type { Vfs } from "./vfs";
import { boardFigurePath } from "./boardImages";
import type { VideoViewRequest, VideoViewResult } from "../session/videoView";
import { CHEM_TOOL_DEFS, chemCheck, drawChem, lookupTool } from "./chemTools";
import { startLineArg } from "./paging";
import { structuredPatch } from "diff";
import { SCRATCHPAD_SOFT_CHARS } from "../session/scratchpad";
import { baseImageOf, canRefine, cleanLabels, derivedMeta, imageFigureSvg, photoFigure, refinedPhotoMeta, refinesAsPhoto, type Label } from "../figure/imageFigure";
import { clock, isOnlineVideoUrl, parseClock, rangeText, videoLine, type VideoRef } from "../figure/video";
import { explicitRange } from "../pack/onlineVideo";
import { cleanCaption, interactiveMarkdown, parseInteractiveLine, parseInteractiveRef } from "../interactive/paths";
import { checkReport, type InteractiveCheck } from "../interactive/check";
import { decodeHtml } from "../interactive/encoding";
import { parseSteps, probeReport, type ProbeRun, type ProbeStep } from "../interactive/probe";
export { imageFigureSvg } from "../figure/imageFigure";

/**
 * 家教的模式。經典題目：hint、step、reveal、chat；教學筆記（SPEC §8.1）：teach、feynman、hint、chat。
 */
export type AgentMode = "chat" | "hint" | "step" | "reveal" | "teach" | "feynman";

/** 只能看、不能改白板的模式（給提示、費曼法追問） */
export const READ_ONLY_MODES: readonly AgentMode[] = ["hint", "feynman"];
/** 一輪只推進一步的模式（一個解題步驟、一個概念） */
export const STEPWISE_MODES: readonly AgentMode[] = ["step", "teach"];
/** 不能刪改學生寫的行的模式（自由對話時學生要求才可以改） */
export const PROTECT_STUDENT_MODES: readonly AgentMode[] = ["step", "reveal", "teach"];

export interface GeneratedImage {
  dataUrl: string;
  width: number;
  height: number;
}

export interface WhiteboardHost {
  getMarkdown(): string;
  /**
   * 以 agent 身分寫入白板：一個 undo 步驟、一個 diff 點（來源 agent）。plan：照行號改的修改留下了哪幾行
   * （白板照這個換，不另外比對：一樣的兩張圖刪了哪一張照修改本身；第 39 輪審查）
   */
  applyAgentEdit(markdown: string, note: string, plan?: LineEditPlan): void;
  saveFigure(path: string, svg: string): void;
  getFigure(path: string): string | undefined;
  /** SVG → PNG data URL（給多模態模型看）。做不到時回傳 null。 */
  svgToPng(svg: string): Promise<string | null>;
  /** 呼叫產圖模型；回傳壓縮過的圖片。 */
  generateImage(prompt: string, referencePng?: string): Promise<GeneratedImage>;
  /** 目前白板每一行是誰寫的（agent / 學生…）；提供時，「一步」模式不准改學生寫的行。 */
  getLineSources?(): string[];
  /** 化合物名稱查詢（PubChem）；設定中關閉時不提供 */
  lookupCompound?(name: string): Promise<CompoundHit>;
  /** 呼叫紅筆批改員批改整份白板（SPEC §10）；回傳給 agent 看的結果 */
  redPenReview?(focus: string): Promise<string>;
  /** 開始口試（SPEC §12.4）：這一輪結束後由口試官出第一題；回傳給 agent 看的說明 */
  startQuiz?(): string;
  /**
   * 嚴格模式（SPEC §12.4）：家教要寫上白板的內容（新版白板與這次新增的圖檔）先送內容審查員；
   * 回傳是否通過與審查意見。審查員出錯時丟出錯誤（不寫入）。
   */
  reviewWrite?(change: { mode: AgentMode; before: string; after: string; figures: Record<string, string> }): Promise<{ pass: boolean; feedback: string }>;
  /** 本專案講義的圖片（SPEC §11）：講義裡寫的路徑或學習包內的路徑 → 圖片；找不到回傳 null */
  lectureImage?(ref: string): Promise<{ path: string; caption: string; dataUrl: string; width: number; height: number } | null>;
  /**
   * 白板影片（SPEC §9.2）：App 裡的一支影片（App 的檔案路徑）→ 白板上的路徑。這個資料夾裡的直接引用，
   * 別處的（學習包、別刷的附件）複製進 media/。沒有時不提供 insert_video。
   */
  videoFile?(storePath: string): Promise<string>;
  /** 看影片的某一段（view_video）：截圖、語音辨識，或直接看影片（整支或錄下的一段，一次最多 60 秒） */
  viewVideo?(req: VideoViewRequest): Promise<VideoViewResult>;
  /** 白板上的本機影片路徑（相對於這一刷資料夾，例如 media/x.mp4）→ App 的檔案路徑；不合法時 null */
  boardVideoPath?(rel: string): string | null;
  /**
   * 額外的工具（學習總導師的唯讀資料工具，SPEC §12.5）。提供時，白板工具只留 edit_whiteboard、draw_figure、
   * view_figure、calculate，再加上這些工具。
   */
  extraTools?: { defs: ToolDef[]; run(name: string, args: Record<string, unknown>): Promise<ToolOutcome> };
  /** 對話裡的附件（SPEC §12.6）：把對話裡的圖片放上白板（讀、看附件用虛擬檔案系統） */
  attachments?: AttachmentAccess;
  /** 唯讀的虛擬檔案系統（SPEC §12.8）：list、read、search、view */
  vfs?: Vfs;
  /** 語意搜尋（設定中開啟、學習包索引已建立時，SPEC §12.8） */
  semanticSearch?(args: Record<string, unknown>): Promise<ToolOutcome>;
  /** AI 塗鴉牆（SPEC §12.8）：只給 AI 看 */
  scratchpad?: { update(mode: string, text: string): Promise<ToolOutcome> };
  /** Python 資料分析（SPEC §12.9）：run_python、insert_result */
  python?: PythonAccess;
  /** 裁切圖片（SPEC §11.5）：insert_image_region、view 的格線（瀏覽器畫圖） */
  imageRegion?: ImageRegionAccess;
  /** 一次放好幾頁 PDF（SPEC §11.5）：insert_pdf_pages，和人用的「📄 插入 PDF」同一套 */
  pdfPages?: PdfPagesAccess;
  /** 動畫的旁白（SPEC §11.6）：合成、對齊、存進這一刷的 voice/。沒有時旁白照系統語音估時間（播放時現唸） */
  narration?: NarrationAccess;
  /** 白板裡的互動網頁（SPEC §9.3）：make_interactive、try_interactive。check 在看不見的隔離 iframe 先載入一次、自動試玩 */
  interactive?: InteractiveAccess;
}

/** make_interactive、try_interactive 用到的（SPEC §9.3） */
export interface InteractiveAccess {
  /** 載入一次＋自動試玩（看不見的另一份） */
  check(html: string, params: Record<string, string>): Promise<InteractiveCheck>;
  /** 存進 interactive/（先存預覽圖再存網頁），回傳白板上的路徑 */
  write(title: string, html: string, previewSvg?: string): Promise<string>;
  /** 試玩（SPEC §9.3「AI 試玩與截圖」）：另開一份（看不見）跑 AI 給的步驟 */
  probe(html: string, steps: ProbeStep[], opt: { params: Record<string, string>; saved: unknown; title: string; images: boolean }): Promise<ProbeRun>;
  /** try_interactive：這一刷的網頁（interactive/… 或其他 .html）與那個嵌入存的進度（fresh 時不讀進度） */
  open(path: string, fresh: boolean): Promise<{ path: string; html: string; params: Record<string, string>; saved: unknown; interactive: boolean } | null>;
}

/** 一張圖（data URL 與像素尺寸） */
export interface RegionImage {
  dataUrl: string;
  width: number;
  height: number;
}

/** 裁切圖片用到的畫圖（瀏覽器的 canvas；src/pdf/imageRegion.ts） */
export interface ImageRegionAccess {
  size(dataUrl: string): Promise<{ width: number; height: number }>;
  /** box：[x, y, 寬, 高]，0～1 */
  crop(dataUrl: string, size: { width: number; height: number }, box: [number, number, number, number]): Promise<RegionImage>;
  /** 畫上 0.1 一格的格線與刻度（AI 對照座標用） */
  grid(dataUrl: string): Promise<string>;
  /** PDF 的一頁畫成圖片（長邊 2000） */
  pdfPage(bytes: Uint8Array, page: number): Promise<RegionImage>;
  /** 影片（App 的檔案路徑）某個時間點的截圖；截不到回傳 null */
  frame(storePath: string, time: number): Promise<RegionImage | null>;
}

/** insert_pdf_pages 的 PDF 存取（src/pdf/agentPdf.ts） */
export interface PdfPagesAccess {
  /** 打開 AI 讀得到的 PDF（虛擬檔案系統的路徑）；找不到、不是 PDF 時丟出錯誤（訊息給 AI 看） */
  open(source: string): Promise<PdfPagesDoc>;
}

export interface PdfPagesDoc {
  /** 原本的檔名 */
  name: string;
  pages: number;
  /** 只放原檔連結時白板上的那一行 */
  link: string;
  /** 選好的頁做成白板的內容；停止時丟出 AbortError */
  build(pages: number[], mode: Exclude<PdfMode, "link">, clean: boolean): Promise<{ figures: Array<{ path: string; svg: string }>; blocks: string[]; notes: string[] }>;
  close(): Promise<void>;
}

export interface ToolOutcome {
  /** 回給模型的文字 */
  content: string;
  /** 額外附給模型看的圖片 */
  images?: Array<{ label: string; dataUrl: string }>;
  /** 額外附給模型看的影片（設定選了直接看影片時，view_video 送整支或錄下的一段） */
  videos?: Array<{ label: string; dataUrl: string }>;
  /** reply：結束本輪 */
  reply?: string;
  /** 給玩家看的簡短紀錄 */
  summary: string;
  ok: boolean;
  /** 是否改了白板 */
  modified?: boolean;
  /** 塗鴉牆的新內容（update_scratchpad；只給 agent 迴圈附在最後，不進步驟紀錄） */
  scratchpad?: string;
  /** 附了指引全文：送給模型一次之前不修剪（SPEC §12.10；另一個 AI 第三次審查 P2） */
  guideAttached?: boolean;
}

/** 依學習包與設定提供的工具 */
export interface ToolOptions {
  /** 化學工具（自然科學的學習包） */
  chem?: boolean;
  /** 紅筆批改工具（自由對話時） */
  redPen?: boolean;
  /** 開始口試的工具（教學筆記的自由對話） */
  quiz?: boolean;
  /** 從講義插入圖片的工具 */
  lectureImages?: boolean;
  /** 能產圖（有產圖模型，另外的產圖服務也同意了；免費模式用上面的 AI 服務時沒有）；false 時不提供 generate_image、edit_image */
  imageGen?: boolean;
  /** 學習總導師的額外工具（見 WhiteboardHost.extraTools） */
  extra?: ToolDef[];
  /** 這個對話有附件：寫入模式提供 insert_chat_image */
  attachments?: boolean;
  /** 白板可以插入影片（insert_video，SPEC §9.2） */
  video?: boolean;
  /** 可以看影片（view_video） */
  viewVideo?: boolean;
  /** 虛擬檔案系統：list、read、search、view（SPEC §12.8） */
  vfs?: boolean;
  /** 語意搜尋（semantic_search） */
  semantic?: boolean;
  /** AI 塗鴉牆（update_scratchpad） */
  scratchpad?: boolean;
  /** Python 資料分析（run_python；寫入模式另有 insert_result） */
  python?: boolean;
  /** 從檔案裁出一塊放上白板（insert_image_region，寫入模式；SPEC §11.5） */
  imageRegion?: boolean;
  /** 一次放好幾頁 PDF（insert_pdf_pages，寫入模式；SPEC §11.5） */
  pdfPages?: boolean;
  /** 白板裡的互動網頁（make_interactive，寫入模式；SPEC §9.3） */
  interactive?: boolean;
  /** 每一輪畫圖、AI 產圖、動畫的次數上限（設定「🖼 圖片與動畫」；沒給時用預設 4、4、10） */
  limits?: RoundLimits;
}

export interface TurnState extends ToolOptions {
  mode: AgentMode;
  boardEdits: number;
  /** 這一輪畫了幾次圖（draw_figure 靜態圖、draw_chem、annotate_image） */
  drawCalls?: number;
  /** 這一輪 AI 產圖幾次（generate_image、edit_image） */
  imageCalls?: number;
  /** 這一輪做了幾次動畫（draw_figure 有 animation，含重畫） */
  animCalls?: number;
  redPenCalls?: number;
  /** 嚴格模式：這一輪沒通過審查的次數 */
  reviewRejects?: number;
  /** 這一輪的模型能直接看影片 */
  modelVideo?: boolean;
  /** 這一輪的模型能看圖（試玩的截圖；看不到時不截） */
  modelImages?: boolean;
  /** 這一輪執行了幾次 Python（SPEC §12.9） */
  pythonRuns?: number;
  /** insert_image_region 這一輪放上的圖 → 重裁了幾次（同一張最多重裁 MAX_RECROPS 次；SPEC §11.5） */
  regionCrops?: Record<string, number>;
  /**
   * 這一輪的上下文裡找不找得到這段文字（工具指引載入了沒有；被修剪掉的工具結果找不到，SPEC §12.10）。
   * 沒有提供時（開發入口、測試直接呼叫工具）當成已經載入
   */
  hasInContext?: (text: string) => boolean;
  /** 這一輪工具送過哪些指引（read_tool_guide、被擋時附上的）；配合 hasInContext 判斷指引在不在（SPEC §12.10） */
  guidesDelivered?: Set<string>;
  /**
   * 這一步（同一個回應裡的工具呼叫）已經改過白板了：後面改白板的呼叫不執行（行號是舊的）。
   * 每一步開始時由 loop 清掉（SPEC §16.1「選用參數被拒時」，v1.0.2 子 agent 複查 P2）
   */
  boardChangedInStep?: boolean;
  /**
   * 這一步已經附上全文的指引（read_tool_guide、被擋時附上的）。這一步才拿到的指引從下一步起才算（SPEC §12.10），
   * 同一步後面再被擋或再讀時不再附一次全文。每一步開始時由 loop 清掉（v1.0.2 另一個 AI 第二次審查 P3）
   */
  guidesInStep?: Set<string>;
}

/** 嚴格模式審查的模式與工具（從講義插入的圖是原始教材，不審查） */
const REVIEW_MODES: readonly AgentMode[] = ["teach", "step", "reveal", "chat"];
const REVIEW_TOOLS = new Set(["edit_whiteboard", "draw_figure", "draw_chem", "generate_image", "annotate_image", "edit_image", "insert_result", "insert_image_region"]);
/** 看圖時畫上格線（insert_image_region 讀座標用） */
const GRID_PARAM = { type: "boolean", description: "畫上 0.1 一格的格線與刻度（要用 insert_image_region 裁切時讀座標用；預設 false）" };

/** insert_image_region：同一張這一輪最多重裁幾次（第一次之後） */
export const MAX_RECROPS = 2;
/** 第一次＋重寫 2 次，還是不通過就不寫入 */
const MAX_REVIEW_REJECTS = 3;

const MAX_STEP_EDITS = 2;
/** 同一步前面已經改了白板、這個呼叫沒有執行時的摘要（loop 靠它知道這一步有呼叫被擋；SPEC §16.1） */
export const STALE_BOARD_SUMMARY = "未執行：白板剛被這一步改過";
/**
 * 每一輪畫圖、AI 產圖、動畫的次數上限在 turn.limits（設定「🖼 圖片與動畫」，roundLimits.ts）：
 * 避免 agent 為了完美一直重畫、學生等太久；AI 產圖要花錢，和本機畫的圖形分開算（2026-11-26 使用者定案）
 */
// 互動網頁也算一次畫圖（每一輪有上限，免得一直重做）
/** 試玩的一步（make_interactive 的 test、try_interactive 的 steps；SPEC §9.3「AI 試玩與截圖」） */
const PROBE_STEP_SCHEMA = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: ["set", "click", "pointer", "key", "wait", "read", "js", "screenshot"],
      description: "set 設值、click 按、pointer 在元件上點或拖曳、key 按鍵、wait 等、read 讀值或文字、js 在網頁裡執行程式讀內部變數、screenshot 截圖",
    },
    target: { type: "string", description: "畫面上的字：wb 元件的標籤、按鈕上的字、aria-label、title、placeholder（和 selector 擇一）" },
    selector: { type: "string", description: "CSS 選擇器，例如 #scene（和 target 擇一）" },
    value: { description: "set 的值（數字、文字；勾選框 true/false；下拉選單填選項的字）" },
    points: { type: "array", items: { type: "array", items: { type: "number" } }, description: "pointer：元件裡 0～1 的比例 [[x, y], …]；一點是點一下，多點是拖曳" },
    key: { type: "string", description: "key：例如 ArrowLeft、Space、Enter、a" },
    hold_ms: { type: "number", description: "key：按住多久（毫秒，選填）" },
    ms: { type: "number", description: "wait：毫秒（最多 5000）" },
    code: { type: "string", description: "js：在網頁裡執行的程式（運算式或有 return 的程式），回傳值轉成文字" },
    real: { type: "boolean", description: "screenshot：true 時真的截螢幕（桌面版；截學生看得到的那一段），預設是網頁裡自己畫" },
  },
  required: ["action"],
} as const;

const DRAW_TOOLS = new Set(["draw_figure", "draw_chem", "annotate_image", "make_interactive", "try_interactive"]);
const IMAGE_TOOLS = new Set(["generate_image", "edit_image"]);

// ---------------------------------------------------------------------------
// 工具定義
// ---------------------------------------------------------------------------

const lineOpSchema = {
  type: "object",
  properties: {
    op: { type: "string", enum: ["insert", "delete", "replace"] },
    line: { type: "integer", description: "原始行號（1-based）。insert 插在該行之前；文末追加用 總行數+1。" },
    content: { type: "string", description: "insert / replace 的新內容，可含換行（代表多行）。delete 不需要。" },
  },
  required: ["op", "line"],
};

export const TOOL_DEFS: Record<string, ToolDef> = {
  edit_whiteboard: {
    type: "function",
    function: {
      name: "edit_whiteboard",
      description:
        "以行為單位修改白板（Markdown）。所有 line 一律用最後面【目前的白板（附行號）】顯示的行號，系統一次整批套用，不需要自己計算同一次操作裡的位移。insert 插在原始第 N 行之前；文末追加用 總行數+1；同一行多個 insert 依順序出現；同一行不可重複 delete/replace。",
      parameters: {
        type: "object",
        properties: {
          operations: { type: "array", items: lineOpSchema },
          summary: { type: "string", description: "一句話說明這次改了什麼（會記在版本歷史裡）" },
        },
        required: ["operations", "summary"],
      },
    },
  },
  draw_figure: {
    type: "function",
    function: {
      name: "draw_figure",
      description:
        "用繪圖 spec（JSON）畫出精確的向量圖（幾何圖、坐標圖、函數圖形、數據圖、3D 坐標、化學式標示），存成白板圖檔。數學、物理、化學結構類的圖一律用這個工具，不要用產圖模型。完成後你會收到渲染結果圖片，請檢查是否正確。\n" +
        FIGURE_DSL_GUIDE,
      parameters: {
        type: "object",
        properties: {
          spec: {
            type: "object",
            description: "繪圖 spec：{width?, height?, view?, axes?, axes3d?, animation?, elements:[...]}",
            properties: {
              width: { type: "number" },
              height: { type: "number" },
              view: { type: "object" },
              axes: { type: "object" },
              axes3d: { type: "object" },
              animation: {
                type: "object",
                description: "動畫（只在學生明確要求「動畫／動態演示」時才加）：{duration: 秒數, loop?: true, params?: {名稱: 數字}}",
                properties: {
                  duration: { type: "number" },
                  loop: { type: "boolean" },
                  params: { type: "object" },
                },
              },
              elements: { type: "array", items: { type: "object" } },
            },
            required: ["elements"],
          },
          caption: { type: "string", description: "簡短圖說（15 字以內，例如「圖 1：△CDE 與垂足 K」），不要放長句或 LaTeX" },
          insert_before_line: { type: "integer", description: "要把圖插在白板第幾行之前（原始行號；文末用 總行數+1）。不填就只建立圖檔、不插入。" },
          replace_path: { type: "string", description: "要取代白板上既有的某張圖（填它的路徑，如 figures/fig-xxx.svg）。" },
        },
        required: ["spec", "caption"],
      },
    },
  },
  generate_image: {
    type: "function",
    function: {
      name: "generate_image",
      description:
        "呼叫產圖模型畫插圖，適合生物構造（細胞、器官、心臟）、生態、實驗器材、分子立體外觀等「不需要精確尺寸」的圖。prompt 請用英文寫完整的產圖描述，並要求 'no text, no letters, no labels'（產圖模型寫字常出錯）。建議先不要給 labels：看過回傳的圖片、確認各構造的實際位置後，再用 annotate_image 加上中文標籤與指引線。數學與物理的精確圖不要用這個工具。",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "完整的英文產圖描述（主體、視角、風格：clean educational textbook illustration, white background, no text）" },
          caption: { type: "string" },
          labels: {
            type: "array",
            description: "疊加在圖上的向量標籤。座標是相對位置：x、y 介於 0~1，原點在左上角。pointTo 可畫一條指引線到構造位置。",
            items: {
              type: "object",
              properties: {
                text: { type: "string" },
                at: { type: "array", items: { type: "number" } },
                pointTo: { type: "array", items: { type: "number" } },
              },
              required: ["text", "at"],
            },
          },
          reference_path: { type: "string", description: "（選填）以白板上某張圖為參考來重畫／美化。" },
          insert_before_line: { type: "integer" },
        },
        required: ["prompt", "caption"],
      },
    },
  },
  annotate_image: {
    type: "function",
    function: {
      name: "annotate_image",
      description:
        "替 generate_image 產生的圖加上（或整批替換）向量標籤與指引線。座標是相對位置：x、y 介於 0~1，原點在圖片左上角；at 是文字位置（放在構造旁邊的空白處），pointTo 是指引線要指到的構造位置。請先看過圖片再決定座標。會建立新版本圖檔並取代白板上的舊圖。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "generate_image 產生的圖檔路徑" },
          labels: {
            type: "array",
            items: {
              type: "object",
              properties: {
                text: { type: "string" },
                at: { type: "array", items: { type: "number" } },
                pointTo: { type: "array", items: { type: "number" } },
              },
              required: ["text", "at"],
            },
          },
          caption: { type: "string" },
        },
        required: ["path", "labels"],
      },
    },
  },
  view_figure: {
    type: "function",
    function: {
      name: "view_figure",
      description: "查看白板上的某張圖：回傳圖片，若是用繪圖 spec 畫的，也回傳 spec（可修改後用 draw_figure 的 replace_path 取代）。",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "圖檔路徑，例如 figures/fig-xxx.svg" }, grid: GRID_PARAM },
        required: ["path"],
      },
    },
  },
  calculate: {
    type: "function",
    function: {
      name: "calculate",
      description:
        "驗算工具。寫到白板或告訴學生任何數值之前，先用這個工具驗算。expression：計算或化簡算式（mathjs 語法，如 '2.45*98.7-(-0.55)*98.7'、'(180+15*sqrt(3))*2/sqrt(3)'）；equations + variables：解方程式或聯立方程式（如 ['x^2-5x+6=0']、['x+y=3','x-y=1']）。",
      parameters: {
        type: "object",
        properties: {
          expression: { type: "string" },
          equations: { type: "array", items: { type: "string" } },
          variables: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
  insert_lecture_image: {
    type: "function",
    function: {
      name: "insert_lecture_image",
      description:
        "從本專案的講義插入一張圖（講義裡 ![圖說](images/x.png) 引用的圖）。講義已經有合適的圖時直接用它，不要重畫。path 用講義裡寫的路徑（例如 images/x.svg），或學習包內的路徑（例如 ch01/s01/images/x.svg）。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          caption: { type: "string", description: "圖說（15 字以內）；省略時用講義的圖說" },
          insert_before_line: { type: "integer", description: "插在原始第幾行之前（文末用 總行數+1）" },
        },
        required: ["path", "insert_before_line"],
      },
    },
  },
  edit_image: {
    type: "function",
    function: {
      name: "edit_image",
      description:
        "AI 微調：以白板上一張圖為參考圖重畫新版本，取代原圖。可以用在 AI 產圖（generate_image 產生的）、插入的圖片、講義的圖；學生自己插入的圖，只有學生要求時才微調。prompt 是完整的英文產圖 prompt。AI 產圖：保留原圖不需要改的部分（view_figure 看得到原本的 prompt），寫清楚要改的地方，最後加上 no text, no labels；原本的中文標籤會保留，但位置可能要用 annotate_image 重新調整。插入的圖片、講義的圖（以及從它們微調來的版本）：先用 view_figure 看圖，描述圖的內容（主體、各個部分、構圖、顏色、風格）再寫要改的地方；圖上原本的文字預設保留（寫上 Keep all existing text, labels and numbers exactly as they are），學生要求去掉文字時才寫 no text, no labels。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "要微調的圖檔路徑（figures/img-xxx.svg）" },
          prompt: { type: "string" },
          caption: { type: "string", description: "新的圖說（省略時沿用）" },
        },
        required: ["path", "prompt"],
      },
    },
  },
  red_pen_review: {
    type: "function",
    function: {
      name: "red_pen_review",
      description:
        "請紅筆批改員批改整份白板上學生寫的內容（AI 寫的行不批改），標記會直接顯示在白板上。只有學生在這一輪明確要求批改（例如「幫我批改」「看看我哪裡寫錯」）時才呼叫，一輪最多一次。回傳標記清單，你再用 reply 引導學生先處理最重要的一個，不要直接給正確答案。",
      parameters: {
        type: "object",
        properties: { focus: { type: "string", description: "學生特別在意的地方（選填，例如「第 3 段的推導」）；仍會批改整份白板" } },
      },
    },
  },
  start_quiz: {
    type: "function",
    function: {
      name: "start_quiz",
      description:
        "開始口試：這一輪結束後，由口試官一次問一題（3～5 題）。只有學生在這一輪明確要求「考考我」「口試」「測驗我」時才呼叫。呼叫後用 reply 簡短告訴學生口試要開始了；不要自己出題，題目由口試官負責。",
      parameters: { type: "object", properties: {} },
    },
  },
  make_interactive: {
    type: "function",
    function: {
      name: "make_interactive",
      description:
        "在白板放一個互動網頁（SPEC §9.3）：學生自己拉滑桿改參數、按按鈕、拖東西、轉 3D 場景、先畫預測再對答案、玩物理小遊戲；有教學意義的操作會回報給你（跟著學生下一則訊息）。" +
        "只看示範用 draw_figure 的動畫就好。用之前先讀指引（interactive）。html 是整份單一檔案的網頁（Three.js 等由 App 提供，照指引 import）；Python 產生的 .html 用 source。" +
        "放上前 App 會先在背景載入一次、自動試玩一遍（滑桿拉到最小中間最大、按鈕都按一下…）：有執行錯誤時不放上、把錯誤回給你修。" +
        "有計算的模擬（物理公式、對答案的判斷）用 test 驗證至少一組已知答案；要看畫面就在 test 裡截圖。學生要改時用 replace_path 換成新版（舊版留著，學生按 ↶ 回得去）。",
      parameters: {
        type: "object",
        properties: {
          caption: { type: "string", description: "圖說（15 字以內，例如「簡諧運動：振幅與週期」）" },
          html: { type: "string", description: "整份網頁（單一檔案：<style>、<script> 寫在裡面；圖片用程式畫或 data: 網址）" },
          source: { type: "string", description: "和 html 擇一：虛擬檔案系統裡的 .html（例如 Python 產生的 /this/outputs/run-…/x.html）" },
          preview_svg: { type: "string", description: "靜態預覽圖（<svg …>，選填）：還沒開始跑、匯出時顯示" },
          params: { type: "object", description: "起始值（選填），例如 {\"k\": \"8\"}；網頁用 wb.params 讀。同一份網頁在不同段落用不同的起始值" },
          insert_before_line: { type: "integer", description: "插在原始第幾行之前（文末用 總行數+1）" },
          replace_path: { type: "string", description: "換掉白板上的互動網頁（填 interactive/… 的路徑）：同一個網頁的每一個嵌入都換成新版（圖說都換成這次的 caption），各自保留起始值；給了 params 時每一個換掉的都用這組起始值，只想換一個就帶 #起始值。不用 insert_before_line" },
          test: { type: "array", items: PROBE_STEP_SCHEMA, description: "試玩的步驟（選填，寫法同 try_interactive 的 steps）：放上前另開一份照做，回報每一步的結果；步驟期間網頁有執行錯誤時不放上" },
        },
        required: ["caption"],
      },
    },
  },
  try_interactive: {
    type: "function",
    function: {
      name: "try_interactive",
      description:
        "試玩這一刷裡的互動網頁（SPEC §9.3）：另開一份看不見的（不動學生正在用的那一份），照 steps 操作，回報每一步的結果、網頁的錯誤與回報，需要時截圖給你看。" +
        "學生說「按了沒反應、怪怪的」時先用它重現；驗證算出來的值對不對（讀值、js 讀內部變數）；看排版、3D 有沒有出現（screenshot）。" +
        "預設接著那個嵌入存的進度（看到的就是學生看到的狀態），fresh: true 從頭開始。不存進度、不改白板。用之前先讀指引（interactive）。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "白板上互動網頁的路徑（interactive/….html，可以帶 #起始值，照白板上那一行寫），或這一刷其他的 .html（例如 outputs/run-…/x.html、attachments/x.html）" },
          steps: { type: "array", items: PROBE_STEP_SCHEMA, description: "操作的步驟（最多 60 步、40 秒）" },
          fresh: { type: "boolean", description: "true：從頭開始（不接著存的進度）" },
        },
        required: ["path", "steps"],
      },
    },
  },
  insert_video: {
    type: "function",
    function: {
      name: "insert_video",
      description:
        "在白板插入一段影片（播放器只播這一段，到結束時間自動暫停；線上影片顯示成卡片，用瀏覽器打開）。學生需要看某個示範、某段講解時用；先用 search 找字幕或旁白，把找到的時間當成 start（結束抓到那段話講完）。source 是影片的位置：學習包的影片用 videos 資料夾裡的 <n>.txt（例如 /course/<節點>/videos/1.txt；list、search 看得到），對話附件的影片用 /this/attachments/<檔名>，線上影片直接給網址（YouTube、Vimeo、Bilibili 或 .mp4 網址）。旁白投影片不是影片檔，不能插入。",
      parameters: {
        type: "object",
        properties: {
          source: { type: "string", description: "影片的位置（虛擬檔案系統的路徑）或線上影片網址" },
          start: { type: "string", description: "開始時間：秒數（例如 90）或 分:秒（例如 1:30）；省略時從頭" },
          end: { type: "string", description: "結束時間；省略時看到最後" },
          caption: { type: "string", description: "這一段在講什麼（15 字以內）" },
          insert_before_line: { type: "integer", description: "插在原始第幾行之前（文末用 總行數+1）" },
        },
        required: ["source", "caption", "insert_before_line"],
      },
    },
  },
  view_video: {
    type: "function",
    function: {
      name: "view_video",
      description:
        "看影片的某一段：回傳這一段的畫面（截圖，最多 12 張，時間寫在每張圖的說明）與字幕；沒有字幕時附上語音辨識的文字。學生問影片裡的畫面、動作、示範，或附上影片請你看時用。source：學習包的影片用 videos 資料夾裡的 <n>.txt，對話附件的影片用 /this/attachments/<檔名>，白板上的影片用白板裡寫的路徑（例如 media/xxx.mp4）。一次看一小段（沒給 end 時看 60 秒）；要找某段內容先 search 字幕。線上影片看不到畫面，只有學習包裡的標題與字幕。",
      parameters: {
        type: "object",
        properties: {
          source: { type: "string", description: "影片的位置：虛擬檔案系統的路徑、白板上的影片路徑，或線上影片網址" },
          start: { type: "string", description: "開始時間：秒數或 分:秒（預設 0）" },
          end: { type: "string", description: "結束時間（預設開始後 60 秒）" },
          frames: { type: "integer", description: "要幾張畫面（1～12，預設 8）" },
          grid: GRID_PARAM,
        },
        required: ["source"],
      },
    },
  },
  insert_image_region: {
    type: "function",
    function: {
      name: "insert_image_region",
      description:
        "從檔案裁出一塊放上白板：附件或講義的圖片、PDF 的某一頁（page）、Word 的內嵌圖片（image）、影片的某個時間點（time）、白板上的圖。" +
        "先用 view、view_video、view_figure 看過（加 grid: true 會畫上 0.1 一格的格線，方便讀座標）再決定範圍。" +
        "box 是 [x, y, 寬, 高]，0～1 的比例，原點在左上角；範圍寧可稍微大一點，不要切到圖的邊。" +
        `裁好的圖會附給你檢查：切到了、多帶到不要的部分就用 replace_path 換成新的範圍（同一張這一輪最多重裁 ${MAX_RECROPS} 次）。` +
        "學生自己附上的檔案（/this/attachments/）只有學生要求時才放上白板；講義、學習包的內容可以主動裁來講解。",
      parameters: {
        type: "object",
        properties: {
          source: {
            type: "string",
            description: "來源：虛擬檔案系統的路徑（/this/attachments/x.pdf、/this/documents/講義.pdf、/course/…/images/x.png、學習包影片的 videos/<n>.txt），或白板上的圖檔（figures/x.svg）、影片（media/x.mp4）",
          },
          page: { type: "integer", description: "PDF 的頁碼（1 起算）" },
          image: { type: "integer", description: "Word 的第幾張內嵌圖片" },
          time: { type: "string", description: "影片的時間點：秒數或 分:秒（例如 1:30.5）" },
          box: { type: "array", items: { type: "number" }, description: "裁切範圍 [x, y, 寬, 高]，0～1 的比例（寬、高至少 0.02）" },
          caption: { type: "string", description: "圖說（15 字以內）" },
          insert_before_line: { type: "integer", description: "插在原始第幾行之前（文末用 總行數+1）" },
          replace_path: { type: "string", description: "重裁：取代白板上這張圖（例如上一次裁的結果）" },
        },
        required: ["source", "box"],
      },
    },
  },
  insert_pdf_pages: {
    type: "function",
    function: {
      name: "insert_pdf_pages",
      description:
        "把 PDF 的好幾頁一次放上白板，和學生按「📄 插入 PDF」一樣：page＝頁面圖片（學生可以在上面手寫、✂ 裁切）；page-text＝頁面圖片下面接著轉好的文字；" +
        "text＝只轉成可以編輯的文字（公式、表格照原樣，頁面裡的圖裁下來放在對應的位置）；link＝只放原檔連結。" +
        `只有學生要求把 PDF（或其中幾頁）放上白板時才用；自己講解時用 insert_image_region 裁一小塊。一次最多 ${MANY_PAGES} 頁（更多就分幾次），整批算一次白板修改。` +
        "轉成文字（page-text、text）時每一頁要另外請 AI 轉寫，一頁約十幾秒。回報只寫放了哪幾頁、在白板第幾行，不附頁面圖片；要講解時再用 view 看某一頁或讀白板。",
      parameters: {
        type: "object",
        properties: {
          source: { type: "string", description: "PDF 的路徑（虛擬檔案系統）：/this/attachments/x.pdf、/this/documents/講義.pdf、/chapter/resources/x.pdf 等" },
          pages: { type: "string", description: `哪幾頁，例如 "3-8, 12"（1 起算）；整份寫 "all"（${MANY_PAGES} 頁以內）。link 不用給` },
          mode: { type: "string", enum: [...PDF_MODES], description: "放進白板的方式（預設 page）" },
          insert_before_line: { type: "integer", description: "插在原始第幾行之前（文末用 總行數+1）" },
          clean: { type: "boolean", description: "整理掃描頁：拉直、背景變白（只處理沒有文字層的頁；預設 false）" },
        },
        required: ["source", "insert_before_line"],
      },
    },
  },
  insert_chat_image: {
    type: "function",
    function: {
      name: "insert_chat_image",
      description:
        "把學生在對話裡附上的圖片（或手寫草稿）原樣放上白板。只有學生要求放上白板時才用；要完善手寫草稿時，請改用 draw_figure、Mermaid 或化學工具畫出正式的版本。",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "附件的檔名" },
          caption: { type: "string", description: "圖說（15 字以內）" },
          insert_before_line: { type: "integer", description: "插在原始第幾行之前（文末用 總行數+1）" },
        },
        required: ["name", "insert_before_line"],
      },
    },
  },
  list: {
    type: "function",
    function: {
      name: "list",
      description:
        "列出虛擬檔案系統的目錄（縮排的樹，每個檔案附標題與行數）。預設列 path 底下 2 層（depth 1～3）；最深一層的資料夾只寫有幾個檔案，要看裡面就對那個資料夾再 list；太多時會自動少展開一層。pattern 用檔名篩選（例如 \"*.pdf\"、\"**/problems/*/question.md\"），給了 pattern 就搜整棵子樹、只列符合的檔案。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "資料夾，例如 /course/ch01/s01（預設 /）" },
          depth: { type: "integer", description: "列幾層（1～3，預設 2）" },
          pattern: { type: "string", description: "選填：檔名篩選；* 不跨資料夾、** 跨資料夾" },
        },
      },
    },
  },
  read: {
    type: "function",
    function: {
      name: "read",
      description: "讀一個文字檔。太長時分段回傳，照結尾的說明用 start_line 接著讀；search 的結果直接給了行號。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "檔案路徑，例如 /course/ch01/s01/lecture.md" },
          start_line: { type: "integer", description: "選填：從第幾行開始讀（1 起算）" },
        },
        required: ["path"],
      },
    },
  },
  search: {
    type: "function",
    function: {
      name: "search",
      description:
        "在虛擬檔案系統的文字檔裡找關鍵字（不分大小寫與全形半形；參考答案不在裡面）。符合越多關鍵字的排越前面，每批 30 處，用 page 看下一批；每處附檔案路徑、行號與前後一行，直接交給 read 的 start_line。找不到時換個說法或同義詞再試。",
      parameters: {
        type: "object",
        properties: {
          keywords: { type: "array", items: { type: "string" }, description: "關鍵字，一個或多個（同義詞可以一起給）" },
          match: { type: "string", enum: ["any", "all"], description: "any：任一個出現（預設）；all：全部出現在同一行" },
          regex: { type: "string", description: "選填：改用正規表示式（不分大小寫；給了就不看 keywords）" },
          path: { type: "string", description: "選填：只搜這個資料夾或檔案（預設全部）" },
          page: { type: "integer", description: "選填：第幾批結果（預設 1）" },
        },
      },
    },
  },
  view: {
    type: "function",
    function: {
      name: "view",
      description: "看一張圖：講義或題目的圖、附件的圖片、PDF 附件的某一頁（page）、Word 附件的內嵌圖片（image）、白板上的圖（白板寫的路徑 figures/x.svg，和 view_figure 一樣）。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          page: { type: "integer", description: "PDF 的頁碼（1 起算）" },
          image: { type: "integer", description: "Word 的第幾張內嵌圖片（1 起算，文字中標成 [圖 n]）" },
          grid: GRID_PARAM,
        },
        required: ["path"],
      },
    },
  },
  semantic_search: {
    type: "function",
    function: {
      name: "semantic_search",
      description:
        "用意思找（字面不同也找得到，例如問「為什麼血球會變少」找到寫「造血功能低下」的段落）。query 用一句完整的話描述要找的內容，而且要自己看得懂：把對話裡指的東西寫出來，不要用「它」「這個」（例如寫「為什麼骨髓抑制會讓白血球下降」，不要寫「它為什麼會這樣」）。回傳最相近的幾段，每段附檔案路徑、行號與相似度（開了 LLM Rerank 時另有 Rerank 分數），要讀更多用 read 加上 start_line。找特定的詞、名稱、數字時用 search 比較準。",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "要找的內容（一句完整、自己看得懂的話，不要用代名詞）" },
          path: { type: "string", description: "選填：只找這個資料夾或檔案（預設全部）" },
        },
        required: ["query"],
      },
    },
  },
  update_scratchpad: {
    type: "function",
    function: {
      name: "update_scratchpad",
      description: `寫你自己的塗鴉牆：只有你看得到，學生看不到，每一輪都會附在訊息裡。用來記教學計畫（接下來要問什麼、哪些學習目標還沒確認）、學生的誤解、還待驗證的點，舊對話被省略時也不會忘。append：追加幾行；rewrite：整理成精簡的新版全文（取代舊版）。超過 ${SCRATCHPAD_SOFT_CHARS} 字時請 rewrite，刪掉已經處理完的項目。不要在回覆裡提到塗鴉牆的內容。`,
      parameters: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["append", "rewrite"] },
          text: { type: "string", description: "append：要追加的幾行（Markdown 條列）；rewrite：整理後的全文" },
        },
        required: ["mode", "text"],
      },
    },
  },
  run_python: {
    type: "function",
    function: {
      name: "run_python",
      description:
        "在 App 內建的 Python（Pyodide）裡執行程式：分析表格（統計、迴歸、檢定）、整理文件（Excel、Word、PDF）、進階數學（SymPy）、畫圖表（matplotlib），結果用 insert_result 放上白板。不能連網。用之前先呼叫 read_tool_guide([\"python\"]) 讀「Python 資料分析指引」（可以用的套件、檔案路徑、把表格與圖放上白板的方法；沒讀過時會先回傳指引、這次不執行）。",
      parameters: {
        type: "object",
        properties: {
          code: { type: "string", description: "Python 程式" },
          files: { type: "array", items: { type: "string" }, description: "這次要用的檔案（虛擬檔案系統的路徑）" },
          reset: { type: "boolean", description: "先清空變數（預設 false）" },
        },
        required: ["code"],
      },
    },
  },
  insert_result: {
    type: "function",
    function: {
      name: "insert_result",
      description:
        "把 run_python 產生的結果（表格、圖，依編號 #3-k7q2m9 這種樣子）放上白板：表格是 Markdown 表格，圖存成白板圖檔。數字由程式直接寫入，不要自己抄表格裡的數字。表格前後的說明另外用 edit_whiteboard 寫。",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "結果編號：run_python 回傳的 # 後面那一串（例如 3-k7q2m9），整串照抄" },
          insert_before_line: { type: "integer", description: "插在原始第幾行之前（文末用 總行數+1）" },
          caption: { type: "string", description: "圖說（圖；省略時用結果的標題）；表格：寫在表格上方的粗體標題（省略時不加）" },
          replace_path: { type: "string", description: "圖：取代白板上這張圖（figures/xxx.svg），例如重畫圖表時；不用 insert_before_line" },
        },
        required: ["id"],
      },
    },
  },
  reply: {
    type: "function",
    function: {
      name: "reply",
      description: "結束本輪，把回覆傳給學生（支援 Markdown 與 $LaTeX$）。每一輪都必須以 reply 結束。",
      parameters: {
        type: "object",
        properties: { message: { type: "string" } },
        required: ["message"],
      },
    },
  },
};

/** 學習總導師可以用的白板工具 */
const MENTOR_BOARD_TOOLS = ["edit_whiteboard", "draw_figure", "view_figure", "calculate"];
/** 虛擬檔案系統的工具 */
const VFS_TOOLS = ["list", "read", "search", "view"];

/**
 * 這個模式能用的工具。說明裡的上限佔位符（{{畫圖上限}} 等）換成設定的數字（沒給時用預設；2026-11-26）
 */
export function toolsForMode(mode: AgentMode, opts: ToolOptions = {}): ToolDef[] {
  return toolDefsForMode(mode, opts).map((d) =>
    Object.keys(LIMIT_TOKENS).some((t) => d.function.description.includes(t)) ? { ...d, function: { ...d.function, description: fillLimits(d.function.description, opts.limits) } } : d,
  );
}

function toolDefsForMode(mode: AgentMode, opts: ToolOptions): ToolDef[] {
  const readOnly = READ_ONLY_MODES.includes(mode);
  const attach = [
    ...(opts.attachments && !readOnly ? [TOOL_DEFS.insert_chat_image] : []),
    ...(opts.imageRegion && !readOnly ? [TOOL_DEFS.insert_image_region] : []),
    ...(opts.pdfPages && !readOnly ? [TOOL_DEFS.insert_pdf_pages] : []),
    ...(opts.video && !readOnly ? [TOOL_DEFS.insert_video] : []),
    ...(opts.interactive && !readOnly ? [TOOL_DEFS.make_interactive] : []),
    // 試玩不改白板：只能讀資料的模式也能用
    ...(opts.interactive ? [TOOL_DEFS.try_interactive] : []),
    // Python：分析資料所有模式都能用；把結果放上白板要能寫白板（SPEC §12.9）
    ...(opts.python ? [TOOL_DEFS.run_python, ...(readOnly ? [] : [TOOL_DEFS.insert_result])] : []),
  ];
  // 讀資料的工具（虛擬檔案系統）與塗鴉牆：不改白板，所有模式都能用（SPEC §12.8）
  const info = [
    ...(opts.vfs ? VFS_TOOLS.map((n) => TOOL_DEFS[n]) : []),
    ...(opts.semantic ? [TOOL_DEFS.semantic_search] : []),
    ...(opts.viewVideo ? [TOOL_DEFS.view_video] : []),
    ...(opts.scratchpad ? [TOOL_DEFS.update_scratchpad] : []),
  ];
  if (opts.extra) return withGuideTool([...MENTOR_BOARD_TOOLS.map((n) => TOOL_DEFS[n]), ...opts.extra, ...attach, ...info, TOOL_DEFS.reply]);
  const { chem = false, redPen = false, quiz = false, lectureImages = false, imageGen = true } = opts;
  const chatOnly = mode === "chat" ? [...(redPen ? ["red_pen_review"] : []), ...(quiz ? ["start_quiz"] : [])] : [];
  const names = readOnly
    ? ["calculate", "view_figure", "reply"]
    : [
        "edit_whiteboard",
        "draw_figure",
        ...(imageGen ? ["generate_image"] : []),
        "annotate_image",
        ...(imageGen ? ["edit_image"] : []),
        ...(lectureImages ? ["insert_lecture_image"] : []),
        "view_figure",
        "calculate",
        ...chatOnly,
        "reply",
      ];
  const chemNames = !chem ? [] : readOnly ? ["chem_check", "lookup_compound"] : ["draw_chem", "chem_check", "lookup_compound"];
  // reply 放在最後
  return withGuideTool([...names.slice(0, -1).map((n) => TOOL_DEFS[n]), ...chemNames.map((n) => CHEM_TOOL_DEFS[n]), ...attach, ...info, TOOL_DEFS.reply]);
}

/** read_tool_guide 的定義：只列這一輪用得到的指引（SPEC §12.10） */
function readToolGuideDef(names: string[]): ToolDef {
  return {
    type: "function",
    function: {
      name: "read_tool_guide",
      description: `讀工具指引（需要時才讀；一輪讀一次就好，已經在上面就不用再讀；一次可以讀好幾篇）：${names.map((n) => `${n}＝${GUIDES[n].title}（${GUIDES[n].when}）`).join("；")}。`,
      parameters: {
        type: "object",
        properties: { names: { type: "array", items: { type: "string", enum: names }, description: '指引名稱，可以一次讀好幾篇，例如 ["figure", "animation"]' } },
        required: ["names"],
      },
    },
  };
}

/** 這一輪有用得到指引的工具時，在 reply 前面加上 read_tool_guide */
function withGuideTool(tools: ToolDef[]): ToolDef[] {
  const names = guidesForTools(tools.map((t) => t.function.name));
  if (!names.length) return tools;
  return [...tools.slice(0, -1), readToolGuideDef(names), tools[tools.length - 1]];
}

// ---------------------------------------------------------------------------
// 執行
// ---------------------------------------------------------------------------

/**
 * 模型在 JSON 字串裡寫 LaTeX 時常忘了把反斜線寫成 \\，於是 \frac、\times、\beta、\right
 * 會被 JSON 解成控制字元（form feed、tab、backspace、CR）+ 後面的字母。這些控制字元不會出現在正常筆記裡，
 * 所以後面接英文字母時，直接還原成反斜線。（\n 開頭的指令如 \neq 無法和換行區分，交給 KaTeX 檢查提醒 agent。）
 */
export function repairLatexEscapes<T>(value: T): T {
  const CTRL: Record<string, string> = { "\f": "\\f", "\t": "\\t", "\b": "\\b", "\r": "\\r", "\v": "\\v" };
  const fix = (s: string) => s.replace(/[\f\t\b\r\v](?=[A-Za-z])/g, (c) => CTRL[c] ?? c);
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return fix(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

/** 檢查新增/修改的行裡的公式能不能被 KaTeX 解析，回傳警告（不阻擋寫入）。 */
export function latexWarnings(before: string, after: string): string[] {
  const old = new Set(splitLines(before));
  const warnings: string[] = [];
  const lines = splitLines(after);
  const check = (tex: string, lineNo: number, display: boolean) => {
    try {
      katex.renderToString(tex, { throwOnError: true, strict: "ignore", displayMode: display });
    } catch (e) {
      warnings.push(`第 ${lineNo} 行的公式無法顯示：${String((e as Error).message).replace(/^KaTeX parse error:\s*/, "").slice(0, 120)}（請檢查反斜線是否寫成 \\\\）`);
    }
  };
  // 程式碼區塊（```、~~~、縮排四格，清單、引文裡的也算）、$$ 公式區塊的範圍照閱讀模式的解析器（和白板顯示、結構檢查同一套）：
  // 公式區塊有改到就檢查整段（開頭那一行 $$ 後面、結尾那一行 $$ 前面的內容也在裡面），程式碼裡的 $ 不檢查
  // （2026-11-28 子 agent 第四次複查 P2：原本只認整行剛好是 $$；另一個 AI 第 2 次複查：清單裡的程式碼範例被當成公式檢查）
  const inBlock = new Uint8Array(lines.length);
  for (const t of parseBlocks(after)) {
    if (!t.map || (t.type !== "fence" && t.type !== "code_block" && t.type !== "math_block")) continue;
    inBlock.fill(1, t.map[0], t.map[1]);
    if (t.type === "math_block" && lines.slice(t.map[0], t.map[1]).some((l) => !old.has(l))) check(t.content, t.map[0] + 1, true);
  }
  lines.forEach((line, i) => {
    if (inBlock[i] || old.has(line)) return;
    for (const m of line.matchAll(/(?<![\\$])\$(?!\$)([^$]+?)(?<!\\)\$(?!\$)/g)) check(m[1], i + 1, false);
  });
  // 照行號排（公式區塊先檢查）
  return warnings
    .map((w, k) => ({ w, k, line: Number(/第 (\d+) 行/.exec(w)?.[1] ?? 0) }))
    .sort((a, b) => a.line - b.line || a.k - b.k)
    .map((x) => x.w)
    .slice(0, 4);
}

export async function executeTool(name: string, rawArgs: Record<string, unknown>, host: WhiteboardHost, turn: TurnState): Promise<ToolOutcome> {
  const args = repairLatexEscapes(rawArgs);
  const allowed = toolsForMode(turn.mode, turn).some((t) => t.function.name === name);
  if (!allowed) {
    const why =
      turn.mode === "hint"
        ? "學生這一輪只要提示，不能修改白板。請直接 reply 給提示。"
        : turn.mode === "feynman"
          ? "費曼法模式下白板是學生自己的講解，你不能修改。請用 reply 追問與指出問題。"
          : name === "red_pen_review"
            ? "只有學生在自由對話中要求批改時才能用紅筆批改；學生可以自己按「🖍 批改」。"
            : name === "start_quiz"
              ? "只有教學筆記的自由對話中、學生要求時才能開始口試；學生可以自己按「🙋 考考我」。"
              : name === "insert_chat_image" && READ_ONLY_MODES.includes(turn.mode)
                ? "這個模式不能修改白板，不能把圖片放上白板。"
                : name === "insert_pdf_pages" && READ_ONLY_MODES.includes(turn.mode)
                ? "這個模式不能修改白板，不能把 PDF 放上白板。"
                : name === "insert_video" && READ_ONLY_MODES.includes(turn.mode)
                ? "這個模式不能修改白板，不能插入影片；可以在 reply 裡告訴學生影片的哪一講、第幾支、幾分幾秒。"
                : name === "make_interactive" && READ_ONLY_MODES.includes(turn.mode)
                ? "這個模式不能修改白板，不能放互動網頁；可以在 reply 裡說明。"
                : name === "insert_result" && READ_ONLY_MODES.includes(turn.mode)
                ? "這個模式不能修改白板，不能把結果放上白板；可以在 reply 裡說明分析的結果。"
                : name === "run_python" || name === "insert_result"
                ? "這裡不能使用 Python。"
                : name === "generate_image" || name === "edit_image"
                ? "目前不能產圖（沒有設定產圖模型、產圖服務還沒同意，或是免費模式）。請改用 draw_figure 畫精確的示意圖，或用文字說明。"
                : `沒有這個工具：${name}`;
    return { ok: false, content: `錯誤：${why}`, summary: `拒絕 ${name}` };
  }
  // 有指引的工具：這一輪的上下文裡缺指引就擋下、一次回傳所有缺的指引（不算次數；SPEC §12.10）
  const missing = requiredGuides(name, name === "draw_figure" ? specArg(args.spec) : undefined).filter((g) => !guideLoaded(g, turn.hasInContext, turn.guidesDelivered));
  if (missing.length) return guidesFirst(name, missing, host, args, turn);
  // 動畫的旁白格式不對：不畫、不算次數，請 AI 改（SPEC §11.6）
  if (name === "draw_figure") {
    const spec = specArg(args.spec);
    if (spec && hasNarration(spec)) {
      const { errors } = parseNarration(spec, isAnimatedSpec(spec) ? animationSettings(spec, []).duration : 0);
      if (errors.length) return { ok: false, content: `錯誤：旁白（narration）的格式不對，這次沒有畫、不算次數：\n- ${errors.join("\n- ")}`, summary: "畫圖失敗：旁白格式" };
    }
    // SVG 片段寫錯：不畫、不算次數，寫明哪裡不行（SPEC §11.7）
    const fragErrors = spec ? fragmentSpecErrors(spec) : [];
    if (fragErrors.length) return { ok: false, content: `錯誤：SVG 片段（type:"svg"）的寫法不對，這次沒有畫、不算次數：\n- ${fragErrors.join("\n- ")}`, summary: "畫圖失敗：SVG 片段" };
  }
  const modifies =
    !recropThisTurn(name, args, turn) &&
    (name === "edit_whiteboard" ||
    name === "insert_result" ||
    name === "annotate_image" || // 會用新版本取代白板上的圖
    name === "edit_image" ||
    name === "insert_lecture_image" ||
    name === "insert_chat_image" ||
    name === "insert_video" ||
    name === "make_interactive" ||
    name === "insert_image_region" || // 2026-11-25 程式複查：原本漏了，「一步一步」「教我下一段」第三次裁圖照樣插入
    name === "insert_pdf_pages" || // 整批算一次
    ((name === "draw_figure" || name === "draw_chem" || name === "generate_image") && (args.insert_before_line != null || args.replace_path != null)));
  // 下面兩個擋下的都沒有執行，放在算每輪次數之前：不扣次數（v1.0.2 子 agent 第二輪 P3：原本被擋下的照樣扣一次）
  if (modifies && STEPWISE_MODES.includes(turn.mode) && turn.boardEdits >= MAX_STEP_EDITS) {
    return {
      ok: false,
      content:
        turn.mode === "teach"
          ? "錯誤：這一輪已經教完一個概念了。不要再往下教，請用 reply 說明重點，並問學生一個確認理解的問題。"
          : "錯誤：「一步一步」模式下，這一輪已經寫好一個步驟了。不要再往下解，請用 reply 說明這一步的思路，並請學生試著寫下一步。",
      summary: turn.mode === "teach" ? "拒絕：本輪已教完一個概念" : "拒絕：本輪已寫完一步",
    };
  }
  // 同一步前面的工具已經改了白板：模型在同一個回應裡看不到新的行號，照舊的行號改會改錯行（SPEC §16.1；
  // v1.0.2 拿掉 parallel_tool_calls 的服務、本來就不理它的服務，一個回應可能有好幾個改白板的呼叫）
  if (modifies && turn.boardChangedInStep) {
    return {
      ok: false,
      content: "錯誤：這一步前面的工具已經改了白板，行號變了，這個呼叫沒有執行。請看最新的白板（附行號）再改一次。",
      summary: STALE_BOARD_SUMMARY,
    };
  }
  // 三個上限分開算：動畫只算動畫、AI 產圖只算產圖、其他畫圖類算畫圖（2026-11-26 使用者定案）
  const limits = turn.limits ?? DEFAULT_ROUND_LIMITS;
  const animated = name === "draw_figure" && isAnimatedSpec(specArg(args.spec));
  if (animated) {
    turn.animCalls = (turn.animCalls ?? 0) + 1;
    if (turn.animCalls > limits.anim) {
      return {
        ok: false,
        content: `錯誤：這一輪已經做了 ${limits.anim} 次動畫（含重畫）。請直接使用目前的版本，或改用靜態圖（不要加 animation）說明，然後 reply。`,
        summary: "拒絕：本輪動畫次數已達上限",
      };
    }
  } else if (IMAGE_TOOLS.has(name)) {
    turn.imageCalls = (turn.imageCalls ?? 0) + 1;
    if (turn.imageCalls > limits.image) {
      return {
        ok: false,
        content: `錯誤：這一輪已經 AI 產圖 ${limits.image} 次（generate_image、edit_image 合計）。請直接使用目前最好的版本（還沒插入白板的話用 edit_whiteboard 插入），或改用 draw_figure 畫示意圖，然後 reply；需要的話告訴學生哪裡可以再改。`,
        summary: "拒絕：本輪 AI 產圖次數已達上限",
      };
    }
  } else if (DRAW_TOOLS.has(name)) {
    turn.drawCalls = (turn.drawCalls ?? 0) + 1;
    if (turn.drawCalls > limits.draw) {
      return {
        ok: false,
        content:
          name === "make_interactive"
            ? `錯誤：這一輪已經畫了 ${limits.draw} 次（畫圖類工具合計，互動網頁也算，沒通過檢查的也算）。請直接使用白板上目前的版本，然後 reply；需要的話告訴學生下一輪可以再改。`
            : name === "try_interactive"
            ? `錯誤：這一輪已經畫了 ${limits.draw} 次（畫圖類工具合計，試玩也算）。請用目前知道的結果 reply；需要的話告訴學生下一輪可以再試。`
            : `錯誤：這一輪已經畫了 ${limits.draw} 次。請直接使用目前最好的版本（還沒插入白板的話用 edit_whiteboard 插入），然後 reply；需要的話告訴學生哪裡可以再改。`,
        summary: "拒絕：本輪畫圖次數已達上限",
      };
    }
  }
  if (name === "run_python") {
    turn.pythonRuns = (turn.pythonRuns ?? 0) + 1;
    const max = host.python?.maxRuns() ?? 0;
    if (turn.pythonRuns > max) {
      return {
        ok: false,
        content: `錯誤：這一輪已經執行了 ${max} 次 Python（設定的上限）。請用目前的結果回答，或告訴使用者還差哪些步驟、下一輪再繼續；使用者也可以到設定調高「每輪最多執行次數」。`,
        summary: "拒絕：本輪 Python 次數已達上限",
      };
    }
  }
  if (turn.extra?.some((t) => t.function.name === name) && host.extraTools) return host.extraTools.run(name, args);
  // 嚴格模式：寫上白板前先審查（SPEC §12.4）
  if (host.reviewWrite && REVIEW_MODES.includes(turn.mode) && REVIEW_TOOLS.has(name)) return reviewedWrite(name, args, host, turn);
  return runTool(name, args, host, turn);
}

/**
 * 暫存的白板上改了好幾次時，把每一次留下了哪幾行（LineEditPlan）合成「相對於一開始的白板」的：
 * 第二次的第 k 行是第一次結果的第 k 行，再對回一開始的那一行。對不上（沒有記、改的不是上一次的結果）時不給，
 * 白板改用比對（board.replaceAll）
 */
export function composePlans(before: string, prev: { md: string; plan?: LineEditPlan } | null, plan: LineEditPlan | undefined): LineEditPlan | undefined {
  if (!plan) return undefined;
  if (!prev) return plan.base === before ? plan : undefined;
  if (!prev.plan || plan.base !== prev.md) return undefined;
  const first = prev.plan.kept;
  return { base: before, kept: plan.kept.map((k) => (k === null ? null : (first[k] ?? null))) };
}

/**
 * 嚴格模式的寫入：先在「暫存的白板」上執行工具，把要寫的內容（新版白板與新圖檔）交給內容審查員；
 * 通過才真的寫入，沒通過就退回審查意見讓家教重寫（最多重寫 2 次）。
 */
async function reviewedWrite(name: string, args: Record<string, unknown>, host: WhiteboardHost, turn: TurnState): Promise<ToolOutcome> {
  if ((turn.reviewRejects ?? 0) >= MAX_REVIEW_REJECTS) {
    return {
      ok: false,
      content: "錯誤：這一輪的內容已經 3 次沒有通過審查，不能再寫入白板。請用 reply 告訴學生這段內容沒有通過審查、所以沒有寫上白板，並簡單說明原因。",
      summary: "拒絕：本輪審查未通過",
    };
  }
  const before = host.getMarkdown();
  let proposed: { md: string; note: string; plan?: LineEditPlan } | null = null;
  const staged: Record<string, string> = {};
  const draft: WhiteboardHost = {
    ...host,
    getMarkdown: () => proposed?.md ?? before,
    applyAgentEdit: (md, note, plan) => {
      proposed = { md, note, plan: composePlans(before, proposed, plan) };
    },
    saveFigure: (p, svg) => {
      staged[p] = svg;
    },
    getFigure: (p) => staged[p] ?? host.getFigure(p),
  };
  const edits = turn.boardEdits;
  const out = await runTool(name, args, draft, turn);
  const change = proposed as { md: string; note: string; plan?: LineEditPlan } | null;
  const saveStaged = () => Object.entries(staged).forEach(([p, svg]) => host.saveFigure(p, svg));
  if (!out.ok || !change || change.md === before) {
    // 沒有改白板（例如只畫好圖、還沒插入）：圖檔先存起來，之後插入白板時再審
    saveStaged();
    return out;
  }
  let verdict: { pass: boolean; feedback: string };
  try {
    verdict = await host.reviewWrite!({ mode: turn.mode, before, after: change.md, figures: staged });
  } catch (e) {
    turn.boardEdits = edits;
    return {
      ok: false,
      content: `🛡 內容審查員沒有回應（${(e as Error).message}），這次沒有寫入白板。請用 reply 告訴學生這次沒辦法審查，所以沒有寫上白板，請他再試一次。`,
      summary: "審查失敗，未寫入",
    };
  }
  if (verdict.pass) {
    saveStaged();
    host.applyAgentEdit(change.md, change.note, change.plan);
    return { ...out, content: `${out.content}

🛡 內容審查通過。${verdict.feedback && verdict.feedback !== "（沒有問題）" ? `\n審查員的建議（不必修改）：\n${verdict.feedback}` : ""}`, summary: `${out.summary}（已審查）` };
  }
  // 沒通過：白板與圖檔都不變
  turn.boardEdits = edits;
  turn.reviewRejects = (turn.reviewRejects ?? 0) + 1;
  const left = MAX_REVIEW_REJECTS - turn.reviewRejects;
  return {
    ok: false,
    content:
      left > 0
        ? `🛡 內容審查沒有通過，白板沒有改變。審查意見：\n${verdict.feedback}\n\n請依意見修正後再寫一次（還可以再試 ${left} 次）。和詳解不同但正確的做法是可以的，請針對「要改」的地方修正。\n\n${LATEST_BOARD_NOTE}`
        : `🛡 內容審查第 3 次沒有通過，這次不寫入白板。審查意見：\n${verdict.feedback}\n\n請用 reply 告訴學生這段內容沒有通過審查、所以沒有寫上白板，並簡單說明原因；這一輪不要再寫白板。`,
    summary: left > 0 ? "審查未通過" : "審查未通過，未寫入",
  };
}

async function runTool(name: string, args: Record<string, unknown>, host: WhiteboardHost, turn: TurnState): Promise<ToolOutcome> {
  try {
    switch (name) {
      case "edit_whiteboard":
        return countEdit(editWhiteboard(args, host, turn), turn);
      case "draw_figure":
        return countEdit(await drawFigure(args, host, turn.mode), turn);
      case "read_tool_guide":
        return readToolGuide(args, host, turn);
      case "generate_image":
        return countEdit(await genImage(args, host, turn.mode), turn);
      case "annotate_image":
        return countEdit(await annotateImage(args, host, turn.mode), turn);
      case "view_figure":
        return await withGrid(await viewFigure(args, host), args, host);
      case "edit_image":
        return countEdit(await editImage(args, host, turn.mode), turn);
      case "insert_lecture_image":
        return countEdit(await insertLectureImage(args, host, turn.mode), turn);
      case "insert_chat_image":
        return countEdit(await insertChatImage(args, host, turn.mode), turn);
      case "insert_video":
        return countEdit(await insertVideo(args, host), turn);
      case "make_interactive":
        return countEdit(await makeInteractive(args, host, turn.mode, turn.modelImages !== false), turn);
      case "try_interactive":
        return await tryInteractive(args, host, turn.modelImages !== false);
      case "view_video":
        return await withGrid(await viewVideo(args, host, turn), args, host);
      case "insert_image_region": {
        // 重裁這一輪裁的那一張：修正自己剛裁的圖，不另外算一次白板修改（本來就有 MAX_RECROPS 的上限）
        const recrop = recropThisTurn(name, args, turn);
        const out = await insertImageRegion(args, host, turn);
        return recrop ? out : countEdit(out, turn);
      }
      case "insert_pdf_pages":
        return countEdit(await insertPdfPages(args, host), turn);
      case "list":
      case "read":
      case "search":
      case "view": {
        // 這一刷白板的圖檔（figures/x.svg）不在虛擬檔案系統：view 照 view_figure 看，read 請它用 view_figure（SPEC §12.6）
        const board = name === "view" || name === "read" ? boardFigurePath(String(args.path ?? "")) : null;
        if (board && name === "view") return await withGrid(await viewFigure({ ...args, path: board }, host), args, host);
        if (board) return { ok: false, content: `錯誤：${board} 是白板上的圖，請用 view_figure 看（回傳圖片；用繪圖工具畫的也附上它的繪圖資料）。`, summary: "讀檔失敗" };
        if (!host.vfs) return { ok: false, content: "錯誤：目前不能讀資料", summary: `${name} 失敗` };
        if (name === "list") return await host.vfs.list(args);
        if (name === "read") return await host.vfs.read(args, startLineArg(args.start_line));
        if (name === "search") return await host.vfs.search(args);
        return await withGrid(await host.vfs.view(args), args, host);
      }
      case "semantic_search": {
        if (!host.semanticSearch) return { ok: false, content: "錯誤：語意搜尋沒有開啟，請改用 search。", summary: "語意搜尋無法使用" };
        return await host.semanticSearch(args);
      }
      case "update_scratchpad": {
        if (!host.scratchpad) return { ok: false, content: "錯誤：目前不能寫塗鴉牆", summary: "塗鴉牆無法使用" };
        return await host.scratchpad.update(String(args.mode ?? ""), String(args.text ?? ""));
      }
      case "draw_chem":
        return countEdit(await drawChem(args, host, turn.mode), turn);
      case "chem_check":
        return await chemCheck(args, host);
      case "lookup_compound":
        return await lookupTool(args, host);
      case "calculate":
        return await calculate(args);
      case "run_python": {
        if (!host.python) return { ok: false, content: "錯誤：目前不能使用 Python", summary: "Python 無法使用" };
        return await host.python.run(args);
      }
      case "insert_result":
        return countEdit(await insertResult(args, host, turn.mode), turn);
      case "red_pen_review": {
        if (!host.redPenReview) return { ok: false, content: "錯誤：目前不能使用紅筆批改", summary: "紅筆批改無法使用" };
        turn.redPenCalls = (turn.redPenCalls ?? 0) + 1;
        if (turn.redPenCalls > 1) return { ok: false, content: "錯誤：這一輪已經批改過了，請直接 reply。", summary: "拒絕：本輪已批改" };
        const content = await host.redPenReview(String(args.focus ?? ""));
        return { ok: true, content, summary: "紅筆批改" };
      }
      case "start_quiz": {
        if (!host.startQuiz) return { ok: false, content: "錯誤：目前不能開始口試", summary: "口試無法使用" };
        return { ok: true, content: host.startQuiz(), summary: "安排口試" };
      }
      case "reply": {
        const message = String(args.message ?? "").trim();
        if (!message) return { ok: false, content: "錯誤：reply 的 message 不可為空", summary: "空白回覆" };
        return { ok: true, content: "已回覆學生", reply: message, summary: "回覆學生" };
      }
      default:
        return { ok: false, content: `錯誤：沒有這個工具：${name}`, summary: `未知工具 ${name}` };
    }
  } catch (e) {
    return { ok: false, content: `錯誤：${(e as Error).message}`, summary: `${name} 失敗` };
  }
}

/** insert_image_region 取代的是這一輪裁的那一張（重裁） */
function recropThisTurn(name: string, args: Record<string, unknown>, turn: TurnState): boolean {
  return name === "insert_image_region" && typeof args.replace_path === "string" && turn.regionCrops?.[args.replace_path.trim()] !== undefined;
}

function countEdit(o: ToolOutcome, turn: TurnState): ToolOutcome {
  if (o.ok && o.modified) turn.boardEdits++;
  return o;
}

/**
 * 改白板的工具只回傳修改過程；最新的白板每一步都重新附在所有訊息的最後面（SPEC §12.8），
 * 前面的工具結果不用再改，快取不會中斷。
 */
export const LATEST_BOARD_NOTE = "（最新的白板附在所有訊息的最後面：【目前的白板（附行號）】；之後的修改以那裡的行號為準。）";

/** 這次改了哪些行（+ 新增或改寫後的行，行號是修改後的；- 刪除的行），最多列 60 行 */
export function editDiff(before: string, after: string, max = 60): string {
  const nl = (s: string) => (s === "" || s.endsWith("\n") ? s : `${s}\n`);
  const out: string[] = [];
  for (const h of structuredPatch("before", "after", nl(before), nl(after), undefined, undefined, { context: 0 }).hunks) {
    let n = h.newStart;
    for (const l of h.lines) {
      if (l.startsWith("+")) out.push(`+ ${n++}: ${l.slice(1)}`);
      else if (l.startsWith("-")) out.push(`- （刪除）${l.slice(1)}`);
    }
  }
  if (!out.length) return "（沒有變化）";
  return out.length > max ? `${out.slice(0, max).join("\n")}\n…（還有 ${out.length - max} 行修改，見下面的白板）` : out.join("\n");
}

/** 「一步」與「詳解」模式只能新增內容或改 AI 自己寫的行；學生寫的行要由學生自己改（自由對話時學生要求才可以改）。 */
function studentLineViolations(ops: unknown[], host: WhiteboardHost, mode: AgentMode): string[] {
  if (!PROTECT_STUDENT_MODES.includes(mode)) return [];
  const sources = host.getLineSources?.();
  if (!sources) return [];
  const lines = splitLines(host.getMarkdown());
  const bad: string[] = [];
  for (const raw of ops) {
    const o = raw as { op?: string; line?: unknown };
    const op = String(o?.op ?? "").toLowerCase();
    if (op !== "delete" && op !== "replace") continue;
    const n = parseLineNumber(o?.line); // 和套用時同一套規則；不合法的行號會在套用時整批拒絕
    if (n === null) continue;
    const text = lines[n - 1];
    if (text === undefined || !text.trim()) continue;
    if (sources[n - 1] !== "agent") bad.push(`第 ${n} 行是學生寫的（${text.slice(0, 30)}）`);
  }
  return bad;
}

/** 「一步」與「詳解」模式下，白板第 idx 行（0-based）是不是學生的內容（不能取代） */
function isStudentLine(host: WhiteboardHost, mode: AgentMode, idx: number): boolean {
  if (!PROTECT_STUDENT_MODES.includes(mode)) return false;
  const sources = host.getLineSources?.();
  return !!sources && sources[idx] !== undefined && sources[idx] !== "agent";
}

function editWhiteboard(args: Record<string, unknown>, host: WhiteboardHost, turn: TurnState): ToolOutcome {
  const ops = args.operations;
  if (!Array.isArray(ops)) return { ok: false, content: "錯誤：operations 必須是陣列", summary: "修改白板失敗" };
  const violations = studentLineViolations(ops, host, turn.mode);
  if (violations.length) {
    return {
      ok: false,
      content: `白板沒有被修改：這個模式不能刪除或改寫學生寫的行。\n- ${violations.join("\n- ")}\n請只用 insert 新增你的步驟；學生寫錯的地方用 reply 告訴他，讓他自己改。\n\n${LATEST_BOARD_NOTE}`,
      summary: "拒絕：不能改學生寫的行",
    };
  }
  const before = host.getMarkdown();
  const result = applyLineOps(before, ops);
  if (!result.ok) {
    return { ok: false, content: `白板沒有被修改，原因：\n- ${result.errors.join("\n- ")}\n\n${LATEST_BOARD_NOTE}`, summary: "修改白板失敗" };
  }
  if (result.text === before) return { ok: true, content: `內容沒有變化。\n\n${LATEST_BOARD_NOTE}`, summary: "白板無變化" };
  const note = String(args.summary ?? "AI 更新白板").slice(0, 120);
  host.applyAgentEdit(result.text, note, { base: before, kept: result.kept });
  const warn = latexWarnings(before, result.text);
  const warnText = warn.length ? `\n\n⚠ 注意（白板已寫入，但下列公式需要修正，請用 replace 修好）：\n- ${warn.join("\n- ")}` : "";
  return {
    ok: true,
    modified: true,
    content: `白板已更新（新增 ${result.addedLines} 行、移除/取代 ${result.removedLines} 行）。${warnText}\n\n這次的修改（行號是修改後的）：\n${editDiff(before, result.text)}\n\n${LATEST_BOARD_NOTE}`,
    summary: `更新白板：${note}`,
  };
}

export function placeFigure(
  host: WhiteboardHost,
  path: string,
  caption: string,
  insertBefore: unknown,
  replacePath: unknown,
  noteVerb: string,
  mode: AgentMode,
): { placed: string; modified: boolean } {
  const mdLine = figureMarkdown(path, caption);
  const board = host.getMarkdown();
  if (typeof replacePath === "string" && replacePath) {
    const lines = splitLines(board);
    const idx = lines.findIndex((l) => {
      const m = FIGURE_LINE_RE.exec(l);
      return m && m[2] === replacePath;
    });
    if (idx < 0) return { placed: `找不到要取代的圖 ${replacePath}，新圖未插入；可用 edit_whiteboard 插入：${mdLine}`, modified: false };
    if (isStudentLine(host, mode, idx)) {
      return {
        placed: `第 ${idx + 1} 行的圖是學生放的，這個模式不能取代它，新圖未插入。需要的話用 edit_whiteboard 的 insert 把新圖放在旁邊：${mdLine}`,
        modified: false,
      };
    }
    const kept = lines.map((_, i) => (i === idx ? null : i));
    lines[idx] = mdLine;
    host.applyAgentEdit(lines.join("\n"), `${noteVerb}（取代 ${replacePath}）`, { base: board, kept });
    return { placed: `已取代白板第 ${idx + 1} 行的圖。`, modified: true };
  }
  if (insertBefore != null) {
    const r = insertBlockLine(host, mdLine, insertBefore, noteVerb);
    return r.ok ? { placed: r.placed, modified: true } : { placed: `圖檔已建立但插入失敗：${r.error}。可用 edit_whiteboard 插入這一行：${mdLine}`, modified: false };
  }
  return { placed: `圖檔已建立，尚未插入白板。要插入時用 edit_whiteboard 加入這一行：${mdLine}`, modified: false };
}

/**
 * 指引附上的即時狀態：動畫附這一輪最多幾次（設定可以調）與朗讀服務（有旁白的地方照目前的設定；沒有時是系統語音）、
 * Python 附這一輪最多執行幾次。次數寫在這裡、不寫在指引原文裡：指引有沒有載入是拿原文比對的
 */
function guideStatus(name: string, host: WhiteboardHost, turn: TurnState): string | undefined {
  if (name === "animation") {
    const limits = turn.limits ?? DEFAULT_ROUND_LIMITS;
    const voice = host.narration?.status() ?? "- 朗讀：系統語音（播放時現唸；時間照每秒約 4.5 字估）。";
    return `- 這一輪最多 ${limits.anim} 次動畫（含重畫；不算進畫圖的 ${limits.draw} 次；設定可以調）。\n${voice}`;
  }
  if (name === "python" && host.python) return `- 這一輪最多執行 ${host.python.maxRuns()} 次（設定可以調）。`;
  return undefined;
}

/** 缺指引：這次不畫（不執行）、不算次數，附上所有缺的指引 */
function guidesFirst(tool: string, missing: string[], host: WhiteboardHost, args: Record<string, unknown>, turn: TurnState): ToolOutcome {
  // 這一步已經附上全文的不再附（同一個回應裡讀指引、又連續呼叫好幾次；另一個 AI 第二次審查 P3）
  const shown = missing.filter((g) => turn.guidesInStep?.has(g));
  const attach = missing.filter((g) => !turn.guidesInStep?.has(g));
  for (const g of attach) {
    (turn.guidesDelivered ??= new Set()).add(g);
    (turn.guidesInStep ??= new Set()).add(g);
  }
  const titlesOf = (gs: string[]) => gs.map((g) => `「${GUIDES[g].title}」`).join("");
  const verb = tool === "run_python" ? "執行" : "畫";
  const features = tool === "draw_figure" && missing.includes("figure") ? `（用到的進階功能：${advancedFeatures(specArg(args.spec)).join("、")}）` : "";
  const parts: string[] = [];
  if (attach.length) parts.push(`這一輪還沒有讀${titlesOf(attach)}，這次沒有${verb}、不算次數${features}。指引在下面，請照著寫好再呼叫 ${tool}。\n\n${attach.map((g) => guideText(g, guideStatus(g, host, turn))).join("\n\n")}`);
  if (shown.length) parts.push(`${titlesOf(shown)}這一步上面已經附上，寫這次呼叫時還沒看到：這次沒有${verb}、不算次數${attach.length ? "" : features}。請看過指引、照著寫好再呼叫 ${tool}。`);
  return {
    ok: false,
    content: parts.join("\n\n"),
    summary: attach.length ? `載入指引：${attach.map((g) => GUIDES[g].title).join("、")}` : `等看過指引：${shown.map((g) => GUIDES[g].title).join("、")}`,
    guideAttached: attach.length > 0,
  };
}

/** 讀工具指引（SPEC §12.10）：一次可以讀好幾篇；這一輪的上下文裡已經有的不再送 */
function readToolGuide(args: Record<string, unknown>, host: WhiteboardHost, turn: TurnState): ToolOutcome {
  const raw = Array.isArray(args.names) ? args.names : args.names != null ? [args.names] : args.name != null ? [args.name] : [];
  const names = [...new Set(raw.map((n) => String(n)))];
  const unknown = names.filter((n) => !GUIDES[n]);
  const known = names.filter((n) => GUIDES[n]);
  if (!known.length) return { ok: false, content: `錯誤：沒有這個指引${unknown.length ? `「${unknown.join("」「")}」` : ""}。可以讀的：${Object.keys(GUIDES).join("、")}`, summary: "讀指引失敗" };
  let attached = false;
  const parts = known.map((n) => {
    if (turn.hasInContext && guideLoaded(n, turn.hasInContext, turn.guidesDelivered)) return `「${GUIDES[n].title}」已經在上面（這一輪的上下文裡），不用再讀。`;
    if (turn.guidesInStep?.has(n)) return `「${GUIDES[n].title}」這一步上面已經附上，不用再讀。`;
    (turn.guidesDelivered ??= new Set()).add(n);
    (turn.guidesInStep ??= new Set()).add(n);
    attached = true;
    return guideText(n, guideStatus(n, host, turn));
  });
  if (unknown.length) parts.push(`沒有這個指引：「${unknown.join("」「")}」。`);
  return { ok: true, content: parts.join("\n\n"), summary: `讀指引：${known.map((n) => GUIDES[n].title).join("、")}`, guideAttached: attached };
}

/** draw_figure 的 spec 參數（可能是 JSON 字串）；不是物件回傳 undefined */
function specArg(raw: unknown): FigureSpec | undefined {
  let spec = raw;
  if (typeof spec === "string") {
    try {
      spec = JSON.parse(spec);
    } catch {
      return undefined;
    }
  }
  // 旁白寫在 animation 裡面的，搬到最上層（實測 AI 會這樣寫；存圖、檢查、合成都照搬好的）
  return spec && typeof spec === "object" && !Array.isArray(spec) ? liftNarration(spec as FigureSpec) : undefined;
}

async function drawFigure(args: Record<string, unknown>, host: WhiteboardHost, mode: AgentMode): Promise<ToolOutcome> {
  if (typeof args.spec === "string" && !specArg(args.spec)) return { ok: false, content: "錯誤：spec 不是合法的 JSON 物件", summary: "畫圖失敗" };
  const spec = specArg(args.spec);
  if (!spec || !Array.isArray(spec.elements)) {
    return { ok: false, content: "錯誤：spec 必須是物件，且包含 elements 陣列", summary: "畫圖失敗" };
  }
  const caption = String(args.caption ?? "圖").slice(0, 80);
  const animated = isAnimatedSpec(spec);
  const r = animated ? renderAnimatedFigure(spec) : renderFigure(spec);
  // 依實際有沒有畫出東西判斷（坐標軸或至少一個元素），不數 SVG 的行數：
  // 空的群組也會多出幾行，重畫失敗時會被當成有圖、把原圖換成空白（第 4 輪審查）
  if (!r.drawn) {
    const why = animated ? "整輪播放都看不到任何東西（元素沒畫出來、show 的出現時間不在一輪之內，或透明度是 0）" : "元素都沒畫出來，或透明度是 0";
    return { ok: false, content: `錯誤：沒有畫出任何東西（${why}），白板上的圖沒有改。\n${r.warnings.join("\n")}`, summary: "畫圖失敗" };
  }
  // 旁白（SPEC §11.6）：合成、對齊、存檔，算出時間表回報給 AI；沒有存聲音的地方時照系統語音估時間
  let narration: NarrationAudioMeta | undefined;
  let narrationText = "";
  let releaseVoices: (() => void) | undefined;
  if (animated && hasNarration(spec)) {
    const duration = animationSettings(spec, []).duration;
    const { lines, cast } = parseNarration(spec, duration);
    const n = host.narration ? await host.narration.prepare(lines, cast) : await systemNarration(lines);
    narration = n.meta;
    narrationText = `\n\n${narrationReport(lines, n, duration)}`;
    releaseVoices = n.release;
  }
  const path = newFigurePath("fig");
  const svg = wrapFigure(r.svg, { format: "wb-figure", version: 1, origin: "dsl", caption, spec, ...(narration ? { narration } : {}), createdBy: "agent", createdAt: new Date().toISOString() });
  // 存圖失敗、停止也解除這次聲音的「準備中」（第三次複查 P3）
  try {
    host.saveFigure(path, svg);
  } finally {
    releaseVoices?.();
  }
  const { placed, modified } = placeFigure(host, path, caption, args.insert_before_line, args.replace_path, `AI ${animated ? "動畫" : "畫圖"}：${caption}`, mode);
  // 四格並排照剛剛畫好、存下來的那一份取樣（第 22 輪：不重新畫）
  const strip = animated ? animationStrip(r.svg) : null;
  // 動畫：給 AI 看四個時間點並排的靜態圖（轉成點陣圖時抓到動畫的哪一格說不準）
  const png = await host.svgToPng(strip ? strip.svg : r.svg);
  const warn = r.warnings.length ? `\n注意：\n- ${r.warnings.join("\n- ")}` : "";
  const board = modified ? `\n\n${LATEST_BOARD_NOTE}` : "";
  if (strip) {
    const s = animationSettings(spec, []);
    const at = strip.times.map((t) => `${Math.round(t * 100) / 100}`).join("、");
    return {
      ok: true,
      modified,
      content:
        `動畫圖檔 ${path} 已建立（一輪 ${s.duration} 秒，${s.loop ? "重複播放" : "播完停在最後"}）。${placed}${warn}\n` +
        `附上的是 t = ${at} 秒四個時間點的靜態圖（白板上會自動播放，學生可以暫停、重播${narration ? "；按「🔊 有旁白播放」從頭播一次旁白" : ""}）。` +
        // 沒有旁白要明講：AI 以為有、跟學生說「按 🔊」（實測 2026-11-26）
        `${narration ? "" : "這張動畫沒有旁白（不需要旁白就不用加；要加的話 narration 放在 spec 最上層），圖下面不會有「🔊 有旁白播放」，不要叫學生按它。"}請檢查每一格的位置、標籤是否正確；若有錯，用 draw_figure 並填 replace_path: "${path}" 重畫（重畫也算一次動畫）。${narrationText}${board}`,
      images: png ? [{ label: `draw_figure 動畫的四個時間點（${path}）`, dataUrl: png }] : undefined,
      summary: `動畫：${caption}`,
    };
  }
  return {
    ok: true,
    modified,
    content: `圖檔 ${path} 已建立。${placed}${warn}\n請檢查附上的渲染結果是否正確；若有錯，用 draw_figure 並填 replace_path: "${path}" 重畫。${board}`,
    images: png ? [{ label: `draw_figure 渲染結果（${path}）`, dataUrl: png }] : undefined,
    summary: `畫圖：${caption}`,
  };
}

async function genImage(args: Record<string, unknown>, host: WhiteboardHost, mode: AgentMode): Promise<ToolOutcome> {
  const prompt = String(args.prompt ?? "").trim();
  if (!prompt) return { ok: false, content: "錯誤：prompt 不可為空", summary: "產圖失敗" };
  const caption = String(args.caption ?? "AI 插圖").slice(0, 80);
  let reference: string | undefined;
  if (typeof args.reference_path === "string" && args.reference_path) {
    const svg = host.getFigure(args.reference_path);
    if (svg) reference = (await host.svgToPng(stripFigureMeta(svg))) ?? undefined;
  }
  const img = await host.generateImage(prompt, reference);
  const labels = cleanLabels(args.labels);
  const svg = imageFigureSvg(img, labels);
  const path = newFigurePath("img");
  host.saveFigure(
    path,
    wrapFigure(svg, {
      format: "wb-figure",
      version: 1,
      origin: "ai-image",
      caption,
      prompt,
      image: { width: img.width, height: img.height },
      labels,
      createdBy: "agent",
      createdAt: new Date().toISOString(),
    }),
  );
  const { placed, modified } = placeFigure(host, path, caption, args.insert_before_line, args.replace_path, `AI 產圖：${caption}`, mode);
  const png = await host.svgToPng(svg);
  return {
    ok: true,
    modified,
    content: `產圖完成，圖檔 ${path}。${placed}\n請檢查附上的圖片。需要標註構造名稱時，依圖中實際位置用 annotate_image（path: "${path}"）加上標籤；圖不理想可以改寫 prompt 重新產圖（replace_path: "${path}"）。${modified ? `\n\n${LATEST_BOARD_NOTE}` : ""}`,
    images: png ? [{ label: `generate_image 結果（${path}）`, dataUrl: png }] : undefined,
    summary: `AI 產圖：${caption}`,
  };
}

async function annotateImage(args: Record<string, unknown>, host: WhiteboardHost, mode: AgentMode): Promise<ToolOutcome> {
  const oldPath = String(args.path ?? "");
  const svg = host.getFigure(oldPath);
  const meta = svg ? readFigureMeta(svg) : null;
  if (!svg || !meta) return { ok: false, content: `錯誤：找不到圖檔 ${oldPath}`, summary: "加標籤失敗" };
  if (meta.origin !== "ai-image") return { ok: false, content: "錯誤：annotate_image 只能用在 generate_image 產生的圖；繪圖 spec 的圖請用 draw_figure 修改。", summary: "加標籤失敗" };
  const href = /<image href="(data:[^"]+)"/.exec(svg)?.[1];
  if (!href) return { ok: false, content: "錯誤：圖檔裡找不到底圖", summary: "加標籤失敗" };
  const labels = cleanLabels(args.labels);
  const caption = String(args.caption ?? meta.caption ?? "AI 插圖").slice(0, 80);
  const size = meta.image ?? { width: 560, height: 560 };
  const newSvg = imageFigureSvg({ dataUrl: href, ...size }, labels);
  const path = newFigurePath("img");
  host.saveFigure(path, wrapFigure(newSvg, { ...meta, caption, labels, createdAt: new Date().toISOString() }));
  const { placed, modified } = placeFigure(host, path, caption, undefined, oldPath, `AI 標註：${caption}`, mode);
  const png = await host.svgToPng(newSvg);
  return {
    ok: true,
    modified,
    content: `已加上 ${labels.length} 個標籤，新圖檔 ${path}。${placed}\n請檢查附上的圖片：每條指引線是否指到正確的構造、文字有沒有蓋住重點；不對就再呼叫一次 annotate_image（path: "${path}"）。`,
    images: png ? [{ label: `annotate_image 結果（${path}）`, dataUrl: png }] : undefined,
    summary: `加標籤：${caption}`,
  };
}

/** AI 微調（SPEC §11）：原圖（不含中文標籤的底圖）當參考圖重畫，標籤保留，新圖檔取代原圖 */
async function editImage(args: Record<string, unknown>, host: WhiteboardHost, mode: AgentMode): Promise<ToolOutcome> {
  const oldPath = String(args.path ?? "");
  const svg = host.getFigure(oldPath);
  const meta = svg ? readFigureMeta(svg) : null;
  if (!svg || !meta) return { ok: false, content: `錯誤：找不到圖檔 ${oldPath}`, summary: "AI 微調失敗" };
  if (!canRefine(meta)) return { ok: false, content: "錯誤：edit_image 只能用在 AI 產圖、插入的圖片、講義的圖（繪圖、化學圖、圖案視窗的圖請用原本的工具修改）。", summary: "AI 微調失敗" };
  const prompt = String(args.prompt ?? "").trim();
  if (!prompt) return { ok: false, content: "錯誤：prompt 不可為空", summary: "AI 微調失敗" };
  // 插入的、講義的圖，以及從它們微調來的版本：照插入的圖片處理（參考圖、不留標籤、圖上的字預設保留）
  const photo = refinesAsPhoto(meta);
  // AI 產圖用不含中文標籤的底圖；插入的圖片、講義的圖用白板上看到的範圍（裁切過的就是裁切後的，SPEC §11.4）
  const reference = photo ? await host.svgToPng(stripFigureMeta(svg)) : baseImageOf(svg, meta)?.href;
  if (!reference) return { ok: false, content: "錯誤：圖檔裡找不到底圖", summary: "AI 微調失敗" };
  const img = await host.generateImage(prompt, reference);
  const labels = photo ? [] : ((meta.labels ?? []) as Label[]);
  const caption = String(args.caption ?? meta.caption ?? "AI 插圖").slice(0, 80);
  const newSvg = imageFigureSvg(img, labels);
  const path = newFigurePath("img");
  const image = { width: img.width, height: img.height };
  host.saveFigure(path, wrapFigure(newSvg, photo ? { ...refinedPhotoMeta(meta, oldPath, prompt, image), caption, createdBy: "agent" } : derivedMeta(meta, oldPath, { prompt, caption, image, labels, createdBy: "agent" })));
  const { placed, modified } = placeFigure(host, path, caption, undefined, oldPath, `AI 微調：${caption}`, mode);
  const png = await host.svgToPng(newSvg);
  return {
    ok: true,
    modified,
    content: `已產生新版本 ${path}（取代 ${oldPath}）。${placed}${labels.length ? `\n原本的 ${labels.length} 個標籤保留了，但位置可能不對：請看附上的圖，必要時用 annotate_image（path: "${path}"）重新放置。` : ""}${photo ? "\n請看附上的圖，檢查圖上的字有沒有被改錯。" : ""}`,
    images: png ? [{ label: `edit_image 結果（${path}）`, dataUrl: png }] : undefined,
    summary: `AI 微調：${caption}`,
  };
}

/** insert_result：把 Python 的結果（表格、圖）依編號放上白板（SPEC §12.9） */
async function insertResult(args: Record<string, unknown>, host: WhiteboardHost, mode: AgentMode): Promise<ToolOutcome> {
  if (!host.python) return { ok: false, content: "錯誤：目前不能使用 Python", summary: "Python 無法使用" };
  const id = String(args.id ?? "").trim().replace(/^#/, "");
  if (!RESULT_ID_RE.test(id)) return { ok: false, content: "錯誤：id 要是結果編號（run_python 回傳的 # 後面那一串，例如 3-k7q2m9）", summary: "insert_result 參數錯誤" };
  let rec: Awaited<ReturnType<typeof host.python.result>>;
  try {
    rec = await host.python.result(id);
  } catch (e) {
    return { ok: false, content: `錯誤：讀不到 Python 的結果（${(e as Error).message}），請稍後再試。`, summary: `結果 #${id} 讀不到` };
  }
  if (!rec) return { ok: false, content: `錯誤：找不到結果 #${id}。結果編號是 run_python 回傳的 #編號（用 wb.table、wb.figure 存的）；檔案不見了的話請重新執行。`, summary: `找不到結果 #${id}` };
  const caption = typeof args.caption === "string" ? args.caption.trim() : "";
  if (rec.kind === "table") {
    if (args.insert_before_line == null) return { ok: false, content: "錯誤：表格要給 insert_before_line（插在第幾行之前）", summary: "insert_result 參數錯誤" };
    // 表格由 App 依儲存格的文字產生（儲存格是純文字，不會變成圖片、連結等語法；SPEC §12.9）
    const header = rec.header ?? [];
    const cells = rec.cells ?? [];
    const md = `${caption ? `**${caption.replace(/\n/g, " ")}**\n\n` : ""}${markdownTable(header, cells)}`;
    const r = insertBlockLine(host, md, args.insert_before_line, `插入 Python 結果 #${id}（表格）`);
    if (!r.ok) return { ok: false, content: `錯誤：${r.error}`, summary: "插入表格失敗" };
    return { ok: true, content: `已把結果 #${id}（表格「${rec.title}」，${cells.length} 列 × ${header.length} 欄）放上白板。${r.placed}\n\n${LATEST_BOARD_NOTE}`, summary: `插入 Python 表格 #${id}`, modified: true };
  }
  if (!rec.svg) return { ok: false, content: `錯誤：結果 #${id} 的圖讀不到`, summary: `結果 #${id} 讀不到` };
  if (args.insert_before_line == null && !args.replace_path) return { ok: false, content: "錯誤：圖要給 insert_before_line（插在第幾行之前）或 replace_path（取代白板上的圖）", summary: "insert_result 參數錯誤" };
  const figCaption = caption || rec.title || "圖";
  const path = newFigurePath("fig");
  const meta: FigureMeta = {
    format: "wb-figure",
    version: 1,
    origin: "python",
    caption: figCaption,
    python: { code: rec.code, files: rec.files, result: rec.id, title: rec.title },
    createdBy: "agent",
    createdAt: new Date().toISOString(),
  };
  host.saveFigure(path, wrapFigure(rec.svg, meta));
  const { placed, modified } = placeFigure(host, path, figCaption, args.insert_before_line, args.replace_path, `插入 Python 結果 #${id}（圖）`, mode);
  return { ok: modified, content: `結果 #${id}（圖「${rec.title}」）存成 ${path}。${placed}${modified ? `\n\n${LATEST_BOARD_NOTE}` : ""}`, summary: modified ? `插入 Python 圖 #${id}` : "插入圖失敗", modified };
}

/** 插入獨立一行（圖、影片）：前後留空行，Markdown 才會把它當成獨立段落 */
function insertBlockLine(
  host: WhiteboardHost,
  mdLine: string,
  insertBefore: unknown,
  noteVerb: string,
  /** 確定寫得進去、寫進白板之前（例如存圖檔：寫不進去就不存） */
  beforeApply?: () => void,
): { ok: true; placed: string; first: number; last: number } | { ok: false; error: string } {
  const board = host.getMarkdown();
  const lines = splitLines(board);
  const at = Number(insertBefore);
  const prev = lines[at - 2];
  const next = lines[at - 1];
  const gapBefore = !!(prev && prev.trim());
  const content = `${gapBefore ? "\n" : ""}${mdLine}${next && next.trim() ? "\n" : ""}`;
  const r = applyLineOps(board, [{ op: "insert", line: at, content }]);
  if (!r.ok) return { ok: false, error: r.errors.join("；") };
  beforeApply?.();
  host.applyAgentEdit(r.text, noteVerb, { base: board, kept: r.kept });
  // 插入後在第幾行到第幾行（前面空的那一行不算）
  const first = at + (gapBefore ? 1 : 0);
  return { ok: true, placed: `已插入白板（原第 ${String(insertBefore)} 行之前）。`, first, last: first + splitLines(mdLine).length - 1 };
}

/** 工具參數的時間：秒數或 分:秒；省略 → undefined；寫錯 → null */
function timeArg(v: unknown): number | undefined | null {
  if (v == null || v === "") return undefined;
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? v : null;
  return parseClock(String(v));
}

/** 在白板插入一段影片（SPEC §9.2）：學習包的影片、對話附件的影片、線上影片 */
async function insertVideo(args: Record<string, unknown>, host: WhiteboardHost): Promise<ToolOutcome> {
  const fail = (content: string): ToolOutcome => ({ ok: false, content: `錯誤：${content}`, summary: "插入影片失敗" });
  const source = String(args.source ?? "").trim();
  const caption = String(args.caption ?? "").trim().slice(0, 80);
  if (!source) return fail("source 不可為空：學習包的影片用 /course/<節點>/videos/<n>.txt，對話附件的影片用 /this/attachments/<檔名>，或線上影片網址。");
  let start = timeArg(args.start);
  let end = timeArg(args.end);
  if (start === null || end === null) return fail("start、end 要寫秒數（例如 90）或 分:秒（例如 1:30、1:30.5）。");
  if (start && end && end <= start) return fail("結束時間要在開始時間之後。");
  // 線上影片：網址拿掉自己帶的時間，和給的起訖合併成明寫的範圍（白板顯示的就是打開時的範圍；Q63）
  const onlineRef = (url: string, s?: number, e?: number): VideoRef => {
    const r = explicitRange(url, s, e);
    return { caption, src: r.url, online: true, start: r.start, end: r.end };
  };
  let ref: VideoRef;
  let what: string;
  if (/^https?:\/\//i.test(source)) {
    if (!isOnlineVideoUrl(source)) return fail(`${source} 不是影片網址（支援 YouTube、Vimeo、Bilibili，或直接的 .mp4、.webm 網址）。`);
    ref = onlineRef(source, start, end);
    what = "線上影片";
  } else {
    const f = host.vfs ? await host.vfs.file(source) : undefined;
    if (!f) return fail(`找不到 ${source}。用 list 看影片在哪裡（學習包的影片在 /course/<節點>/videos/，對話附件在 /this/attachments/）。`);
    const v = f.video;
    if (!v) return fail(`${f.path} 不是影片。`);
    if (v.kind === "slides") return fail(`${f.path} 是旁白投影片（不是影片檔），不能插入白板。可以在 reply 告訴學生到影片頁看第幾頁，或用 insert_lecture_image 插入講義的圖。`);
    if (v.kind === "online") {
      // 學習包已經寫了起訖：沒給時沿用
      if (start === undefined && end === undefined) {
        start = v.start;
        end = v.end;
      }
      ref = onlineRef(v.url, start, end);
    } else {
      if (!host.videoFile) return fail("這裡不能插入本機影片。");
      if (v.duration && start && start >= v.duration) return fail(`開始時間超過影片長度（${clock(v.duration)}）。`);
      ref = { caption, src: await host.videoFile(v.store), online: false, start, end };
    }
    what = f.path;
  }
  if (ref.start && ref.end && ref.end <= ref.start) return fail("結束時間要在開始時間之後。");
  const line = videoLine(ref);
  const r = insertBlockLine(host, line, args.insert_before_line, `插入影片：${caption || what}`);
  if (!r.ok) return fail(`插入失敗：${r.error}`);
  const range = rangeText(ref.start, ref.end);
  return {
    ok: true,
    modified: true,
    content: `已插入影片（${what}${range ? `，${range}` : ""}）：${line}。${r.placed}${ref.online ? "線上影片在白板上是卡片，學生按 ↗ 用瀏覽器打開。" : ""}\n\n${LATEST_BOARD_NOTE}`,
    summary: `插入影片：${caption || what}${range ? `（${range}）` : ""}`,
  };
}

/** 起始值：只收字串、數字、布林（都轉成字串） */
function paramsArg(v: unknown): Record<string, string> | null | undefined {
  if (v == null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) return null;
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (!k || !["string", "number", "boolean"].includes(typeof x)) return null;
    out[k] = String(x);
  }
  return out;
}

/** 在白板放一個互動網頁（SPEC §9.3）：先在背景檢查，有執行錯誤時不放上 */
async function makeInteractive(args: Record<string, unknown>, host: WhiteboardHost, mode: AgentMode, images = true): Promise<ToolOutcome> {
  const fail = (content: string, summary = "互動網頁失敗"): ToolOutcome => ({ ok: false, content: `錯誤：${content}`, summary });
  if (!host.interactive) return fail("這裡不能放互動網頁。");
  const caption = cleanCaption(String(args.caption ?? ""));
  if (!caption) return fail("caption（圖說）不可為空。");
  const source = typeof args.source === "string" ? args.source.trim() : "";
  let html = typeof args.html === "string" ? args.html : "";
  if (html.trim() && source) return fail("html 和 source 只能給一個。");
  if (!html.trim() && !source) return fail("要給 html（整份網頁）或 source（虛擬檔案系統裡的 .html）。");
  if (source) {
    if (!/\.html?$/i.test(source)) return fail(`${source} 不是 .html。`);
    const f = host.vfs ? await host.vfs.file(source) : undefined;
    if (!f) return fail(`找不到 ${source}。用 list 看檔案在哪裡（Python 產生的在 /this/outputs/）。`);
    html = f.bytes ? decodeHtml(await f.bytes()) : f.text ? await f.text() : "";
    if (!html.trim()) return fail(`${source} 是空的。`);
  }
  const preview = typeof args.preview_svg === "string" && args.preview_svg.trim() ? args.preview_svg.trim() : undefined;
  if (preview && !/^(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(preview)) return fail("preview_svg 要是 <svg …> 開頭的 SVG（或不給）。");
  const given = paramsArg(args.params);
  if (given === null) return fail("params 要是物件，值是字串或數字，例如 {\"k\": \"8\"}。");
  const test = args.test === undefined || args.test === null ? null : parseSteps(args.test);
  if (test && "error" in test) return fail(`test：${test.error}`);
  // 換掉白板上的：同一個網頁的每一個嵌入都換（各自保留起始值，給了 params 就用 params）；replace_path 帶 #起始值 時
  // 只換起始值一樣的（子 agent 複查 P2：原本只換第一個，同一份網頁用不同起始值嵌在兩處時，第二處還指著舊檔）。
  // 先找到（找不到、全部是學生放的就不做，不浪費檢查）
  const replace = typeof args.replace_path === "string" ? args.replace_path.trim() : "";
  const want = replace ? parseInteractiveRef(replace) : null;
  const byKey = replace.includes("#");
  const matches = (l: string) => {
    const r = parseInteractiveLine(l)?.ref;
    return !!r && !!want && r.path === want.path && (!byKey || r.paramsKey === want.paramsKey);
  };
  let firstParams: Record<string, string> = {};
  /** 換掉的每一個嵌入帶的起始值（外部審查 P3：原本只看第一個，第一個沒帶、第二個有帶時漏掉「網頁沒讀」的提醒） */
  let replacedKeys: string[] = [];
  let skipped: number[] = [];
  if (replace) {
    if (!want) return fail(`replace_path 要是白板上互動網頁的路徑（interactive/….html，可以帶 #起始值），不是 ${replace}。`);
    const lines = splitLines(host.getMarkdown());
    const hits = lines.map((l, i) => (matches(l) ? i : -1)).filter((i) => i >= 0);
    if (!hits.length) return fail(`白板上找不到互動網頁 ${replace}。`);
    skipped = hits.filter((i) => isStudentLine(host, mode, i));
    const mine = hits.filter((i) => !skipped.includes(i));
    if (!mine.length) return fail(`第 ${hits.map((i) => i + 1).join("、")} 行的互動網頁是學生放的，這個模式不能換掉。需要的話用 insert_before_line 放一個新的在旁邊。`);
    firstParams = parseInteractiveLine(lines[mine[0]])!.ref.params;
    replacedKeys = [...new Set(mine.flatMap((i) => Object.keys(parseInteractiveLine(lines[i])!.ref.params)))];
  } else if (args.insert_before_line == null) return fail("要給 insert_before_line（插在第幾行之前）或 replace_path（換掉白板上的互動網頁）。");
  const params = given ?? firstParams;
  const check = await host.interactive.check(html, params);
  // 給了起始值、網頁卻沒有讀（沒有 wb.params、滑桿的 param）：起始值沒有作用，算成要修的（SPEC §9.3；2026-12-01 使用者實測）。只看網頁的文字。
  // 沒給 params、換掉好幾個嵌入時，每一個的起始值都算
  const wantKeys = given ? Object.keys(given) : replacedKeys;
  const unread = wantKeys.length && !/wb\s*(?:\.\s*params\b|\[\s*["']params["']\s*\])|\bparam["']?\s*:/.test(html) ? wantKeys : [];
  // 網頁裡的連結（檢查找到的，加上 test 點到的；不改 check 本身）
  const links = [...check.links];
  const reportOf = () =>
    [
      checkReport({ ...check, links }),
      unread.length ? `給了起始值（${unread.join("、")}），網頁卻沒有讀：起始值不會有作用。滑桿寫 param: "${unread[0]}"（從起始值開始），或用 wb.params.${unread[0]} 讀（見指引第 4 節）` : "",
    ]
      .filter(Boolean)
      .join("\n");
  let report = reportOf();
  if (check.errors.length) {
    return fail(`網頁載入時有執行錯誤，這次沒有放上白板。請修好再呼叫一次：\n${report}`, "互動網頁有錯誤，沒有放上");
  }
  if (check.autoplay?.errors.length) {
    return fail(`自動試玩時網頁有執行錯誤（載入沒問題，一操作就壞），這次沒有放上白板。請修好再呼叫一次：\n${report}`, "互動網頁試玩時有錯誤，沒有放上");
  }
  // test：另開一份照 AI 的步驟做；步驟期間網頁有執行錯誤也不放上
  let tested: ProbeRun | null = null;
  if (test) {
    tested = await host.interactive.probe(html, test.steps, { params, saved: null, title: caption, images });
    if (tested.load.errors.length || tested.pageErrors.length) {
      return {
        ok: false,
        content: `錯誤：照 test 試玩時網頁有執行錯誤，這次沒有放上白板。請修好再呼叫一次：\n${probeReport(tested)}${shotNote(tested)}`,
        summary: "互動網頁試玩時有錯誤，沒有放上",
        images: tested.images.length ? tested.images : undefined,
      };
    }
    // test 點到的連結也算要修的（外部審查 P3：原本只在那一步說明，摘要照樣說載入正常）
    const clicked = [tested.load, ...tested.lines.map((l) => l.bucket)].flatMap((b) => b.blocked.filter((x) => x.kind === "link").map((x) => x.uri));
    for (const u of clicked) if (!links.includes(u) && links.length < 20) links.push(u);
    report = reportOf();
  }
  const path = await host.interactive.write(caption, html, preview);
  const mdLine = interactiveMarkdown(path, caption, params);
  let placed: string;
  if (replace) {
    const board = host.getMarkdown();
    const now = splitLines(board);
    const at = now.map((l, i) => (matches(l) && !isStudentLine(host, mode, i) ? i : -1)).filter((i) => i >= 0);
    if (!at.length) return fail(`白板上找不到互動網頁 ${replace}（剛剛被改掉了）。新的網頁已存成 ${path}，可以用 edit_whiteboard 插入這一行：${mdLine}`);
    for (const i of at) now[i] = interactiveMarkdown(path, caption, given ?? parseInteractiveLine(now[i])!.ref.params);
    host.applyAgentEdit(now.join("\n"), `AI 互動網頁：${caption}（取代 ${replace}）`, { base: board, kept: now.map((_, i) => (at.includes(i) ? null : i)) });
    placed = `已換掉白板第 ${at.map((i) => i + 1).join("、")} 行的互動網頁（舊版留著，學生按 ↶ 回得去）。${skipped.length ? `第 ${skipped.map((i) => i + 1).join("、")} 行是學生放的，沒有換。` : ""}`;
  } else {
    const r = insertBlockLine(host, mdLine, args.insert_before_line, `AI 互動網頁：${caption}`);
    if (!r.ok) return fail(`網頁已存成 ${path}，但插入失敗：${r.error}。可以用 edit_whiteboard 插入這一行：${mdLine}`);
    placed = r.placed;
  }
  // 網頁裡的連結也算：互動網頁裡的連結點不開，請 AI 改成白板上的連結（SPEC §9.3）
  const problems = !!check.errors.length || !check.ready || !!check.files.length || !!check.frames.length || !!check.nets.length || !!links.length || !!check.consoles.length || !!unread.length;
  const warn = problems ? `\n\n⚠ 檢查發現（已經放上白板，請修好後用 replace_path: "${path}" 換掉）：\n${report}` : `\n檢查：載入正常，沒有錯誤。\n${report}`;
  const tests = tested ? `\n\n照 test 試玩：\n${probeReport(tested)}${shotNote(tested)}` : "";
  return {
    ok: true,
    modified: true,
    content: `已建立互動網頁 ${path}：${mdLine}。${placed}${warn}${tests}\n學生操作時回報的內容會跟著他的下一則訊息給你。之後要再試玩，用 try_interactive（path: "${path}"）。\n\n${LATEST_BOARD_NOTE}`,
    summary: `互動網頁：${caption}`,
    images: tested?.images.length ? tested.images : undefined,
  };
}

/** 截圖的提醒（網頁裡畫的看不到什麼） */
function shotNote(run: ProbeRun): string {
  return run.images.some((im) => im.label.includes("網頁裡畫的")) ? "\n（網頁裡畫的截圖看不到捲軸、CSS 動畫進行到一半的樣子、滑鼠移上去的效果；要看這些用 screenshot 的 real: true）" : "";
}

/** 試玩白板上的互動網頁（SPEC §9.3「AI 試玩與截圖」）：不存進度、不改白板 */
async function tryInteractive(args: Record<string, unknown>, host: WhiteboardHost, images: boolean): Promise<ToolOutcome> {
  const fail = (content: string): ToolOutcome => ({ ok: false, content: `錯誤：${content}`, summary: "試玩失敗" });
  if (!host.interactive) return fail("這裡不能試玩互動網頁。");
  const path = typeof args.path === "string" ? args.path.trim() : "";
  if (!path) return fail("要給 path（白板上的 interactive/….html，可以帶 #起始值；或這一刷其他的 .html）。");
  const parsed = parseSteps(args.steps);
  if ("error" in parsed) return fail(`steps：${parsed.error}`);
  const fresh = args.fresh === true;
  const page = await host.interactive.open(path, fresh);
  if (!page) return fail(`找不到 ${path}（只能試玩這一刷裡的 .html；路徑照白板上那一行寫，例如 interactive/a-1x2y.html#k=8）。`);
  const line = splitLines(host.getMarkdown())
    .map((l) => parseInteractiveLine(l))
    .find((x) => x && x.ref.path === page.path);
  const title = line?.caption || page.path.split("/").pop() || page.path;
  const run = await host.interactive.probe(page.html, parsed.steps, { params: page.params, saved: page.saved, title, images });
  const from = page.interactive ? (page.saved != null ? "接著那個嵌入存的進度" : fresh ? "從頭開始" : "從頭開始（還沒有存的進度）") : "從頭開始（不是 interactive/ 的網頁，沒有進度）";
  return {
    ok: true,
    content: `試玩 ${path}（${from}；試玩不存進度、不改白板）：\n${probeReport(run)}${shotNote(run)}`,
    summary: `🧪 試玩：${title}（${parsed.steps.length} 步）`,
    images: run.images.length ? run.images : undefined,
  };
}

/** 字幕、旁白裡這一段的行（每行開頭是 [m:ss] 或 [第 n 頁 m:ss]）；沒有時間標記時回傳 null */
export function timedLines(text: string, start: number, end: number, maxChars = 3000): string[] | null {
  const rows: string[] = [];
  let timed = false;
  let size = 0;
  for (const line of text.split("\n")) {
    const m = /^\[(?:第 \d+ 頁 )?(\d+:\d{2}(?::\d{2})?)\]/.exec(line);
    if (!m) continue;
    timed = true;
    const t = parseClock(m[1]);
    // 開始前幾秒的那一句也帶上（字幕的時間是句子開頭）
    if (t == null || t < start - 5 || t > end) continue;
    if (size + line.length > maxChars) {
      rows.push("…（後面省略；用 read 讀完整的字幕）");
      break;
    }
    rows.push(line);
    size += line.length;
  }
  return timed ? rows : null;
}

/** 線上影片：App 拿不到畫面，只給學習包裡的標題與字幕 */
function onlineVideoInfo(url: string, text: string | null): ToolOutcome {
  return {
    ok: true,
    content: `${url} 是線上影片：App 拿不到畫面，也不下載。${text ? `學習包裡的資料：\n${text}` : "學習包裡沒有這支影片的字幕。"}\n需要學生自己看的話，可以用 insert_video 放上白板（學生按 ↗ 用瀏覽器打開）。`,
    summary: `看影片：線上影片（只有文字）`,
  };
}

/** 看影片的某一段（SPEC §9.2）：截圖＋字幕（或語音辨識），設定選了直接看影片時送整支或錄下的一段（一次最多 60 秒） */
async function viewVideo(args: Record<string, unknown>, host: WhiteboardHost, turn: TurnState): Promise<ToolOutcome> {
  const fail = (content: string): ToolOutcome => ({ ok: false, content: `錯誤：${content}`, summary: "看影片失敗" });
  if (!host.viewVideo) return fail("這裡不能看影片。");
  const source = String(args.source ?? "").trim();
  if (!source) return fail("source 不可為空。");
  const startArg = timeArg(args.start);
  const end = timeArg(args.end);
  // 寫錯的時間照實說，不要當成 0 秒
  if (startArg === null || end === null) return fail("start、end 要寫秒數（例如 90）或 分:秒（例如 1:30、1:30.5）。");
  const start = startArg ?? 0;
  if (end !== undefined && end <= start) return fail("結束時間要在開始時間之後。");
  const frames = Math.max(1, Math.min(12, Math.round(Number(args.frames) || 8)));
  let store: string | null = null;
  let label = source;
  let text: string | null = null;
  let duration: number | undefined;
  if (/^https?:\/\//i.test(source)) {
    if (!isOnlineVideoUrl(source)) return fail(`${source} 不是影片網址。`);
    const same = host.vfs ? (await host.vfs.files()).find((f) => f.video?.kind === "online" && f.video.url === source) : undefined;
    return onlineVideoInfo(source, same && host.vfs ? await host.vfs.text(same) : null);
  }
  if (source.startsWith("/")) {
    const f = host.vfs ? await host.vfs.file(source) : undefined;
    if (!f) return fail(`找不到 ${source}。用 list 看影片在哪裡。`);
    const v = f.video;
    if (!v) return fail(`${f.path} 不是影片。`);
    if (v.kind === "slides") return fail(`${f.path} 是旁白投影片（不是影片檔）：用 read 讀它的旁白（每行有頁碼與時間）；投影片的圖在講義資料夾裡，可以用 view 看。`);
    if (v.kind === "online") return onlineVideoInfo(v.url, f.text && host.vfs ? await host.vfs.text(f) : null);
    store = v.store;
    duration = v.duration;
    label = f.path;
    if (f.text && host.vfs) text = await host.vfs.text(f);
  } else {
    store = host.boardVideoPath?.(source) ?? null;
    if (!store) return fail(`${source} 不是白板上的影片路徑（例如 media/xxx.mp4、attachments/xxx.mp4），也不是虛擬檔案系統的路徑（要以 / 開頭）。`);
  }
  if (duration && start >= duration) return fail(`開始時間超過影片長度（${clock(duration)}）。`);
  // 這一段（讀到影片長度後的實際範圍）有沒有字幕：影片只有部分有字幕時，沒有字幕的那一段照樣轉語音
  const subtitles = text;
  const hasText = subtitles ? (s: number, e: number) => (timedLines(subtitles, s, e)?.length ?? 0) > 0 : undefined;
  let r: VideoViewResult;
  try {
    r = await host.viewVideo({ store, start, end, frames, hasText, modelVideo: !!turn.modelVideo });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    return fail(`沒辦法讀這支影片：${(e as Error).message || String(e)}`);
  }
  const range = `${clock(r.start)}–${clock(r.end)}`;
  const parts = [`影片 ${label}：看 ${range}${r.duration ? `（全長 ${clock(r.duration)}）` : ""}。`];
  if (r.video)
    parts.push(
      r.videoKind === "clip"
        ? `附上的影片是錄下來的 ${range} 這一段（直接看影片；每秒 2 格、長邊 640 像素，${r.clipAudio === false ? "只錄到畫面、沒有錄到聲音" : "原片有聲音就有錄"}）：影片裡的 0:00 是原片的 ${clock(r.start)}，下面的字幕照原片的時間。`
        : "整支影片附在後面（直接看影片）；請看這一段。",
    );
  else parts.push(`附上 ${r.frames.length} 張畫面（${r.frames.map((f) => clock(f.time)).join("、")}），見後面的圖片。`);
  const subs = text ? timedLines(text, r.start, r.end) : null;
  if (subs?.length) parts.push(`【這一段的字幕】\n${subs.join("\n")}`);
  else if (subs) parts.push("（這一段沒有字幕）");
  if (r.transcript) parts.push(`【這一段的語音辨識（AI 轉的，可能有錯字）】\n${r.transcript}`);
  if (r.notes.length) parts.push(`（${r.notes.join("；")}）`);
  return {
    ok: true,
    content: parts.join("\n"),
    images: r.frames.length ? r.frames.map((f) => ({ label: `${label} ${clock(f.time)}`, dataUrl: f.dataUrl })) : undefined,
    videos: r.video ? [{ label: `${label}（請看 ${range}）`, dataUrl: r.video }] : undefined,
    summary: `看影片 ${label}（${range}，${r.video ? (r.videoKind === "clip" ? "錄下的影片" : "整支影片") : `${r.frames.length} 張畫面`}）`,
  };
}

/** 看圖的工具加了 grid: true：附上的圖畫上格線（SPEC §11.5） */
async function withGrid<T extends { images?: Array<{ label: string; dataUrl: string }> }>(out: T, args: Record<string, unknown>, host: WhiteboardHost): Promise<T> {
  if (args.grid !== true || !host.imageRegion || !out.images?.length) return out;
  const images = await Promise.all(out.images.map(async (im) => ({ ...im, label: `${im.label}（有格線）`, dataUrl: await host.imageRegion!.grid(im.dataUrl).catch(() => im.dataUrl) })));
  return { ...out, images };
}

/**
 * insert_image_region（SPEC §11.5）：從檔案裁出一塊放上白板。記下來源與範圍（使用者之後 ✂ 裁切讀得回整張），
 * 裁好的圖附給 AI 檢查；同一張這一輪最多重裁 MAX_RECROPS 次
 */
async function insertImageRegion(args: Record<string, unknown>, host: WhiteboardHost, turn: TurnState): Promise<ToolOutcome> {
  const fail = (content: string): ToolOutcome => ({ ok: false, content: `錯誤：${content}`, summary: "裁切圖片失敗" });
  const R = host.imageRegion;
  if (!R) return fail("這裡不能裁切圖片。");
  const source = String(args.source ?? "").trim();
  if (!source) return fail("source 不可為空：虛擬檔案系統的路徑（以 / 開頭），或白板上的圖檔（figures/x.svg）、影片（media/x.mp4）。");
  const box = clampBox(Array.isArray(args.box) ? args.box.map(Number) : []);
  if (!box) return fail("box 要是 [x, y, 寬, 高]，0～1 的比例，原點在左上角（寬、高至少 0.02）。");
  const replace = typeof args.replace_path === "string" ? args.replace_path.trim() : "";
  if (args.insert_before_line == null && !replace) return fail("要給 insert_before_line（插在第幾行之前）或 replace_path（取代白板上的圖）。");
  // 重裁：取代的是這一輪裁的那一張，就算一次
  const prior = replace ? turn.regionCrops?.[replace] : undefined;
  const count = prior === undefined ? 0 : prior + 1;
  if (count > MAX_RECROPS) return fail(`這張圖這一輪已經重裁 ${MAX_RECROPS} 次了。請用 reply 說明，讓學生自己按圖上的 ✂ 裁切調整範圍。`);
  const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? undefined : Math.round(Number(v)));
  const page = num(args.page);
  const image = num(args.image);
  const time = timeArg(args.time);
  if (time === null) return fail("time 要寫秒數（例如 90）或 分:秒（例如 1:30、1:30.5）。");
  let src: RegionImage | null = null;
  let from: FigureFrom;
  let label = source;
  try {
    if (source.startsWith("/")) {
      const f = host.vfs ? await host.vfs.file(source) : undefined;
      if (!f) return fail(`找不到 ${source}。用 list 看有哪些檔案。`);
      label = f.path;
      const name = f.path.split("/").pop();
      const at = f.local ?? f.path;
      if (f.video) {
        if (f.video.kind !== "file") return fail(`${f.path} 是線上影片或旁白投影片，不能截圖。`);
        if (time === undefined) return fail("影片要給 time（第幾秒）。先用 view_video 看那一段。");
        src = await R.frame(f.video.store, time);
        from = { kind: "video", path: at, time, name };
      } else if (/\.pdf$/i.test(f.path) && f.bytes) {
        if (!page) return fail("PDF 要給 page（第幾頁）。");
        src = await R.pdfPage(await f.bytes(), page);
        from = { kind: "pdf", path: at, page, name };
      } else if (f.view) {
        const v = await f.view({ page, image });
        if (typeof v === "string") return fail(v.replace(/^錯誤：/, ""));
        src = { dataUrl: v.dataUrl, ...(await R.size(v.dataUrl)) };
        from = image ? { kind: "docx", path: at, image, name } : { kind: "image", path: at, name };
      } else return fail(`${f.path} 不是圖片、PDF 或影片。`);
    } else if (/^figures\//.test(source)) {
      const svg = host.getFigure(source);
      if (!svg) return fail(`白板上沒有 ${source} 這張圖。`);
      const png = await host.svgToPng(stillFigureSvg(svg));
      if (!png) return fail(`${source} 畫不出來。`);
      src = { dataUrl: png, ...(await R.size(png)) };
      from = { kind: "figure", path: source };
    } else {
      const store = host.boardVideoPath?.(source) ?? null;
      if (!store) return fail(`${source} 不是虛擬檔案系統的路徑（要以 / 開頭），也不是白板上的圖檔、影片。`);
      if (time === undefined) return fail("影片要給 time（第幾秒）。");
      src = await R.frame(store, time);
      from = { kind: "video", path: source, time };
    }
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    return fail(`讀不到這個畫面：${(e as Error).message || String(e)}`);
  }
  if (!src) return fail("截不到這個畫面（格式不支援或讀取逾時）。");
  const cut = await R.crop(src.dataUrl, src, box);
  const where = from.kind === "pdf" ? `第 ${from.page} 頁` : from.kind === "video" ? clock(from.time ?? 0) : "";
  const caption = (String(args.caption ?? "").trim() || `${(from.name ?? source.split("/").pop() ?? "圖").replace(/\.[^.]+$/, "")}${where ? ` ${where}` : ""}`).slice(0, 80);
  const svg = photoFigure(cut.dataUrl, { width: cut.width, height: cut.height }, { origin: "import", caption, from: { ...from, box }, createdBy: "agent" });
  const path = newFigurePath("img");
  host.saveFigure(path, svg);
  const { placed, modified } = placeFigure(host, path, caption, args.insert_before_line, replace || undefined, `裁切放上白板：${caption}`, turn.mode);
  if (modified) turn.regionCrops = { ...turn.regionCrops, [path]: count };
  const left = MAX_RECROPS - count;
  return {
    ok: modified,
    modified,
    content: `從 ${label}${where ? ` ${where}` : ""} 裁出 [${box.join(", ")}]，存成 ${path}。${placed}${
      modified
        ? `\n附上裁好的圖：請檢查有沒有切到圖的邊、多帶到不要的部分；不對就用 replace_path: "${path}" 重裁${left > 0 ? `（這一張還能重裁 ${left} 次）` : "（這一張已經不能再重裁了）"}。\n\n${LATEST_BOARD_NOTE}`
        : ""
    }`,
    images: [{ label: `裁好的圖（${path}）`, dataUrl: cut.dataUrl }],
    summary: modified ? `裁切放上白板：${caption}` : "裁切圖片失敗",
  };
}

/**
 * insert_pdf_pages（SPEC §11.5；2026-11-28 使用者定案）：PDF 的好幾頁一次放上白板，和人用的「📄 插入 PDF」同一套。
 * 先檢查參數與插入的位置（不對就不打開、不轉寫），做完整批一次寫進白板（一個復原步驟）；停止、失敗時白板不變。
 * 回報只寫放了哪幾頁、在第幾行，不附頁面圖片（20 張會塞滿上下文）
 */
async function insertPdfPages(args: Record<string, unknown>, host: WhiteboardHost): Promise<ToolOutcome> {
  const fail = (content: string): ToolOutcome => ({ ok: false, content: `錯誤：${content}`, summary: "插入 PDF 失敗" });
  const P = host.pdfPages;
  if (!P) return fail("這裡不能插入 PDF。");
  const source = String(args.source ?? "").trim();
  if (!source) return fail("source 不可為空：PDF 在虛擬檔案系統的路徑，例如 /this/attachments/講義.pdf。");
  const mode = (args.mode == null || args.mode === "" ? "page" : String(args.mode)) as PdfMode;
  if (!PDF_MODES.includes(mode)) return fail(`mode 只能是 ${PDF_MODES.join("、")}。`);
  // 插入的位置先用同樣的規則試一次：不對就不打開 PDF、不轉寫（不花 AI 的費用）
  const at = Number(args.insert_before_line);
  const probe = args.insert_before_line == null || args.insert_before_line === "" ? null : applyLineOps(host.getMarkdown(), [{ op: "insert", line: at, content: "x" }]);
  if (!probe || !probe.ok) return fail(`insert_before_line 不對${probe && !probe.ok ? `：${probe.errors.join("；")}` : "：要給插在原始第幾行之前（文末用 總行數+1）"}。`);
  let doc: PdfPagesDoc;
  try {
    doc = await P.open(source);
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    return fail((e as Error).message || String(e));
  }
  let block: string;
  let pages: number[] = [];
  let notes: string[] = [];
  let figures: Array<{ path: string; svg: string }> = [];
  try {
    if (mode === "link") block = doc.link;
    else {
      const r = parsePages(args.pages, doc.pages);
      if ("error" in r) return fail(r.error);
      if (r.pages.length > MANY_PAGES)
        return fail(`一次最多 ${MANY_PAGES} 頁（這次 ${r.pages.length} 頁，這份共 ${doc.pages} 頁）：請分成幾次，例如先放 1-${MANY_PAGES}，再放 ${MANY_PAGES + 1}-${Math.min(doc.pages, MANY_PAGES * 2)}。`);
      pages = r.pages;
      const out = await doc.build(pages, mode, args.clean === true);
      ({ figures, notes } = out);
      block = out.blocks.join("\n\n");
    }
  } finally {
    await doc.close().catch(() => undefined);
  }
  const note = mode === "link" ? `PDF 連結：${doc.name}` : `插入 PDF：${doc.name}（${pages.length} 頁）`;
  // 圖檔在確定寫得進白板之後才存（寫不進去時不留下沒有用到的圖檔；2026-11-28 子 agent 複查 P2）
  const r = insertBlockLine(host, block, at, note, () => {
    for (const f of figures) host.saveFigure(f.path, f.svg);
  });
  if (!r.ok) return fail(`沒有放上白板：${r.error}`);
  const lines = r.first === r.last ? `白板第 ${r.first} 行` : `白板第 ${r.first}～${r.last} 行`;
  const what = mode === "link" ? `已在${lines}放上「${doc.name}」的連結。` : `已把「${doc.name}」第 ${formatPages(pages)} 頁（共 ${pages.length} 頁）以「${PDF_MODE_TITLE[mode]}」放上${lines}（一個復原步驟）。`;
  return {
    ok: true,
    modified: true,
    content: `${what}${notes.length ? `\n${notes.map((n) => `- ${n}`).join("\n")}` : ""}\n\n${LATEST_BOARD_NOTE}`,
    summary: note,
  };
}

/** 從講義插入圖片（SPEC §11） */
async function insertLectureImage(args: Record<string, unknown>, host: WhiteboardHost, mode: AgentMode): Promise<ToolOutcome> {
  if (!host.lectureImage) return { ok: false, content: "錯誤：目前不能從講義插入圖片", summary: "插入講義圖片失敗" };
  const ref = String(args.path ?? "").trim();
  const img = ref ? await host.lectureImage(ref) : null;
  if (!img) return { ok: false, content: `錯誤：講義裡沒有這張圖：${ref}。請用講義裡 ![圖說](路徑) 寫的路徑。`, summary: "插入講義圖片失敗" };
  const caption = (String(args.caption ?? "").trim() || img.caption || "講義圖片").slice(0, 80);
  const svg = photoFigure(img.dataUrl, { width: img.width, height: img.height }, { origin: "lecture", caption, source: img.path, createdBy: "agent" });
  const path = newFigurePath("img");
  host.saveFigure(path, svg);
  const { placed, modified } = placeFigure(host, path, caption, args.insert_before_line, undefined, `插入講義圖片：${caption}`, mode);
  return {
    ok: true,
    modified,
    content: `已插入講義圖片 ${img.path}（圖檔 ${path}）。${placed}${modified ? `\n\n${LATEST_BOARD_NOTE}` : ""}`,
    summary: `插入講義圖片：${caption}`,
  };
}

/** 把學生在對話裡附上的圖片原樣放上白板（SPEC §12.6），之後學生可以 ✂ 裁切 */
async function insertChatImage(args: Record<string, unknown>, host: WhiteboardHost, mode: AgentMode): Promise<ToolOutcome> {
  if (!host.attachments) return { ok: false, content: "錯誤：這個對話沒有附件", summary: "插入圖片失敗" };
  const name = String(args.name ?? "").trim();
  const img = await host.attachments.image(name);
  if (!img) return { ok: false, content: `錯誤：對話裡沒有叫「${name}」的圖片附件。`, summary: "插入圖片失敗" };
  const caption = (String(args.caption ?? "").trim() || (img.sketch ? "手寫草稿" : img.name.replace(/\.[^.]+$/, ""))).slice(0, 80);
  const svg = photoFigure(img.dataUrl, { width: img.width || 800, height: img.height || 600 }, { origin: "import", caption, createdBy: "agent" });
  const path = newFigurePath("img");
  host.saveFigure(path, svg);
  const { placed, modified } = placeFigure(host, path, caption, args.insert_before_line, undefined, `插入對話裡的圖片：${caption}`, mode);
  return { ok: true, modified, content: `已把 ${img.file} 放上白板（圖檔 ${path}）。${placed}${modified ? `\n\n${LATEST_BOARD_NOTE}` : ""}`, summary: `插入對話裡的圖片：${caption}` };
}

async function viewFigure(args: Record<string, unknown>, host: WhiteboardHost): Promise<ToolOutcome> {
  const path = String(args.path ?? "");
  const svg = host.getFigure(path);
  if (!svg) return { ok: false, content: `錯誤：找不到圖檔 ${path}（題目附圖已經在題目中提供，不需要用這個工具查看）`, summary: "查看圖失敗" };
  const meta = readFigureMeta(svg);
  // 動畫：四個時間點並排的靜態圖
  const png = await host.svgToPng(stillFigureSvg(svg));
  const who = meta?.createdBy === "agent" ? "AI" : "學生";
  let info = `圖檔 ${path}，由${who}建立（${meta?.origin ?? "未知來源"}）。`;
  if (meta?.origin === "dsl" && meta.spec && isAnimatedSpec(meta.spec))
    info += `\n這是動畫（一輪 ${animationSettings(meta.spec, []).duration} 秒），附圖是 t = 0、D/4、D/2、3D/4 四個時間點。`;
  if (meta?.origin === "dsl" && meta.spec) info += `\n繪圖 spec：\n${JSON.stringify(meta.spec)}`;
  if (meta?.origin === "ai-image" && meta.prompt) info += `\n產圖 prompt：${meta.prompt}`;
  if (meta?.origin === "python" && meta.python)
    info += `\nPython 資料分析的圖（結果 #${meta.python.result}「${meta.python.title}」）。產生它的程式（要改圖時改程式重新執行，再用 insert_result 的 replace_path 取代這張圖）：\n${meta.python.code}`;
  if (meta?.origin === "chem" && meta.chem) info += `\n化學圖 JSON（修改後用 draw_chem 並填 replace_path 重畫）：\n${JSON.stringify(meta.chem)}`;
  return { ok: true, content: info, images: png ? [{ label: `圖檔 ${path}`, dataUrl: png }] : undefined, summary: `查看圖 ${path}` };
}

interface Nerdamer {
  (expr: string): { toString(): string; evaluate(): { text(mode: string): string } };
  solve(eq: string, v: string): { toString(): string };
  solveEquations(eqs: string[], vars?: string[]): unknown;
}
let nerdamerLoaded: Promise<Nerdamer> | null = null;
function loadNerdamer() {
  if (!nerdamerLoaded) {
    nerdamerLoaded = (async () => {
      const mod = await import("nerdamer");
      await import("nerdamer/Algebra.js");
      await import("nerdamer/Calculus.js");
      await import("nerdamer/Solve.js");
      return ((mod as unknown as { default?: Nerdamer }).default ?? mod) as unknown as Nerdamer;
    })();
  }
  return nerdamerLoaded;
}

async function calculate(args: Record<string, unknown>): Promise<ToolOutcome> {
  const out: string[] = [];
  if (typeof args.expression === "string" && args.expression.trim()) {
    const expr = normalizeMath(args.expression.trim());
    try {
      const value = evaluate(expr);
      out.push(`${expr} = ${mathFormat(value, { precision: 12 })}`);
    } catch {
      try {
        out.push(`化簡：${simplify(expr).toString()}`);
      } catch (e2) {
        try {
          const nerdamer = await loadNerdamer();
          out.push(`${expr} = ${nerdamer(expr).toString()}（≈ ${nerdamer(expr).evaluate().text("decimals")}）`);
        } catch {
          out.push(`無法計算 ${expr}：${(e2 as Error).message}`);
        }
      }
    }
    try {
      const nerdamer = await loadNerdamer();
      const exact = nerdamer(expr).toString();
      if (exact && !out.some((l) => l.includes(exact))) out.push(`精確形式：${exact}`);
    } catch {
      /* 有些 mathjs 語法 nerdamer 不認得，略過 */
    }
    try {
      compile(expr);
    } catch {
      /* 已處理 */
    }
  }
  if (Array.isArray(args.equations) && args.equations.length) {
    const eqs = (args.equations as unknown[]).map((e) => normalizeMath(String(e)));
    const vars = Array.isArray(args.variables) ? (args.variables as unknown[]).map(String) : [];
    try {
      const nerdamer = await loadNerdamer();
      out.push(...(eqs.length === 1 ? solveSingle(nerdamer, eqs[0], vars[0]) : solveSystem(nerdamer, eqs, vars)));
    } catch (e) {
      out.push(`解方程式失敗：${(e as Error).message}`);
    }
  }
  if (out.length === 0) return { ok: false, content: "錯誤：請提供 expression 或 equations", summary: "驗算失敗" };
  return { ok: true, content: out.join("\n"), summary: "驗算" };
}

// ---- 解方程式：求解器的結果一律代回原式檢查，不成立的不當成解 ----

/**
 * 代回檢查用「相對誤差」：殘差要遠小於算式本身的量級才算成立。
 * 用固定的絕對門檻會出錯：10⁻⁷x² = 2×10⁻⁷ 代入 x = 2，兩邊只差 2×10⁻⁷，卻完全不是解。
 */
const REL_TOLERANCE = 1e-9;

/** 模型或學生常寫的符號換成求解器看得懂的寫法（× ÷ − ² ³） */
export function normalizeMath(s: string): string {
  return s
    .replace(/[×·]/g, "*")
    .replace(/÷/g, "/")
    .replace(/[−–]/g, "-")
    .replace(/²/g, "^2")
    .replace(/³/g, "^3");
}

function splitEquation(eq: string): [string, string] {
  const parts = eq.split("=");
  return [parts[0], parts.length > 1 ? parts.slice(1).join("=") : "0"];
}

/** "lhs = rhs" 代入 scope 後的殘差 |lhs − rhs|；無法計算時回傳 NaN */
export function residual(eq: string, scope: Record<string, number>): number {
  const [lhs, rhs] = splitEquation(normalizeMath(eq));
  try {
    const v = evaluate(`(${lhs}) - (${rhs})`, { ...scope });
    return typeof v === "number" ? Math.abs(v) : NaN;
  } catch {
    return NaN;
  }
}

type ExprNode = {
  type: string;
  fn?: string | { name?: string };
  args?: ExprNode[];
  content?: ExprNode;
  compile(): { evaluate(scope?: Record<string, unknown>): unknown };
};

function evalNode(node: ExprNode, scope: Record<string, number>): number {
  const v = node.compile().evaluate({ ...scope });
  return typeof v === "number" ? v : NaN;
}

/**
 * 算式的量級：每一個加減項取絕對值再相加（乘、除、次方照算）。
 * 例如 10⁻⁷x² − 2×10⁻⁷ 在 x = 2 的量級是 6×10⁻⁷，殘差 2×10⁻⁷ 佔了三分之一，所以不成立；
 * (x²−2)(x+1) 在 x = √2 的量級約 9.7，殘差只有 10⁻¹⁵，所以成立。
 */
function magnitude(node: ExprNode, scope: Record<string, number>): number {
  const args = node.args ?? [];
  if (node.type === "ParenthesisNode" && node.content) return magnitude(node.content, scope);
  if (node.type === "OperatorNode") {
    switch (node.fn) {
      case "add":
      case "subtract":
        return args.reduce((s, a) => s + magnitude(a, scope), 0);
      case "unaryMinus":
      case "unaryPlus":
        return magnitude(args[0], scope);
      case "multiply":
        return args.reduce((p, a) => p * magnitude(a, scope), 1);
      case "divide":
        return magnitude(args[0], scope) / Math.abs(evalNode(args[1], scope));
      case "pow": {
        const e = evalNode(args[1], scope);
        if (Number.isFinite(e) && e > 0) return Math.pow(magnitude(args[0], scope), e);
        break;
      }
    }
  }
  if (node.type === "FunctionNode" && args.length === 1) {
    const name = typeof node.fn === "object" ? node.fn?.name : node.fn;
    if (name === "sqrt") return Math.sqrt(magnitude(args[0], scope));
    if (name === "cbrt") return Math.cbrt(magnitude(args[0], scope));
    if (name === "abs") return magnitude(args[0], scope);
  }
  return Math.abs(evalNode(node, scope));
}

const nodeCache = new Map<string, { original: ExprNode; simplified: ExprNode }>();

/**
 * 「左邊 − 右邊」的兩種形式：
 * - original：照原式，用來確認代入的值讓原式有意義（x²/x = 0 在 x = 0 時分母為 0，不是解）
 * - simplified：化簡後，兩邊相同的大常數會先消掉。不化簡的話，x² + 10¹⁰ = 10¹⁰ + 2 的量級被 10¹⁰ 撐大，
 *   錯解 x = 2 的殘差 2 看起來就很小
 */
function equationNodes(eq: string): { original: ExprNode; simplified: ExprNode } {
  const hit = nodeCache.get(eq);
  if (hit) return hit;
  const [lhs, rhs] = splitEquation(normalizeMath(eq));
  const expr = `(${lhs}) - (${rhs})`;
  const original = parse(expr) as unknown as ExprNode;
  let simplified: ExprNode;
  try {
    simplified = simplify(expr) as unknown as ExprNode;
  } catch {
    simplified = original;
  }
  if (nodeCache.size > 200) nodeCache.clear();
  const nodes = { original, simplified };
  nodeCache.set(eq, nodes);
  return nodes;
}

/**
 * 代回檢查：true = 成立；false = 不成立（包括代入後原式沒有意義，例如分母為 0、負數開平方）；
 * null = 無法檢查（例如還有別的未知數）
 */
export function satisfies(eq: string, scope: Record<string, number>): boolean | null {
  let nodes: { original: ExprNode; simplified: ExprNode };
  let original: number;
  try {
    nodes = equationNodes(eq);
    original = evalNode(nodes.original, scope);
  } catch {
    return null;
  }
  // 化簡可能約掉分母（x²/x 變成 x），所以先用原式確認這個值代得進去
  if (!Number.isFinite(original)) return false;
  try {
    const node = nodes.simplified;
    const total = evalNode(node, scope);
    if (!Number.isFinite(total)) return false;
    if (total === 0) return true;
    const scale = magnitude(node, scope);
    if (!Number.isFinite(scale) || scale === 0) return false;
    return Math.abs(total) <= REL_TOLERANCE * scale;
  } catch {
    return null;
  }
}

/** 排除某個解的原因（顯示用） */
function whyRejected(eq: string, scope: Record<string, number>): string {
  const r = residual(eq, scope);
  return Number.isFinite(r) ? `代回後兩邊差 ${r.toPrecision(3)}` : "代回原式沒有意義，例如分母為 0";
}

/**
 * 把方程式裡的變數 v 換成 (value)。會補上省略的乘號：2x → 2*(value)、x(x+1) → (value)*(x+1)。
 * 用 \b 判斷會漏掉 2x 這種寫法（數字和字母之間沒有字邊界）。
 */
export function substituteVar(expr: string, v: string, value: string): string {
  const esc = v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return expr.replace(new RegExp(`(?<![A-Za-z_])${esc}(?![A-Za-z_])`, "g"), (m: string, offset: number, s: string) => {
    const before = s[offset - 1] ?? "";
    const after = s[offset + m.length] ?? "";
    return `${/[0-9.)]/.test(before) ? "*" : ""}(${value})${/[0-9.(A-Za-z_]/.test(after) ? "*" : ""}`;
  });
}

/** 沒給 variables 時，從方程式找出單一字母的未知數（略過 sqrt、sin 這類函數名稱） */
function detectVars(eqs: string[]): string[] {
  const text = eqs.join(" ").replace(/(?<![A-Za-z])(sqrt|cbrt|sin|cos|tan|log|ln|exp|abs|pi)(?![A-Za-z])/g, " ");
  return [...new Set(text.match(/[A-Za-z]/g) ?? [])];
}

function realValue(expr: string): number | null {
  try {
    const v = evaluate(expr);
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/** 把 "[a,b(c,d)]" 拆成頂層的 ["a", "b(c,d)"] */
function splitVector(s: string): string[] {
  const body = s.trim().replace(/^\[/, "").replace(/\]$/, "");
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of body) {
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** 顯示用的數字：一般大小取到小數第 9 位；很小的數用有效位數（10⁻¹⁰ 不會被寫成 0） */
export function fmtNum(n: number): string {
  if (n !== 0 && Math.abs(n) < 1e-4) return String(Number(n.toPrecision(10)));
  return String(Math.round(n * 1e9) / 1e9);
}

/** 數值若接近 ±a√b（a、b 為整數、b 不是完全平方數）就回傳 a、b，否則 null */
function surdParts(n: number): { sign: number; a: number; b: number } | null {
  if (!Number.isFinite(n) || Number.isInteger(Math.round(n * 1e9) / 1e9)) return null;
  const sq = n * n;
  const k = Math.round(sq);
  if (Math.abs(sq - k) > 1e-7 * Math.max(1, k) || k <= 1) return null;
  let a = 1;
  let b = k;
  for (let f = Math.floor(Math.sqrt(k)); f >= 2; f--) {
    if (k % (f * f) === 0) {
      a = f;
      b = k / (f * f);
      break;
    }
  }
  return { sign: n < 0 ? -1 : 1, a, b };
}

/** 國中常見的根式寫法（例如 2sqrt(3)）；不像根式時回傳 null */
export function asSurd(n: number): string | null {
  const p = surdParts(n);
  return p ? `${p.sign < 0 ? "-" : ""}${p.a === 1 ? "" : p.a}sqrt(${p.b})` : null;
}

/**
 * 解的顯示（含「=」或「≈」）。
 * - 根式：只有「把根式本身代回也成立」時才寫成根式（x = 1.4142135 不能寫成 √2）
 * - 有限小數、整數：照寫
 * - 求解器的簡單分數：附近似值；超長分數只是近似值，寫「≈」
 */
function showValue(raw: string, val: number, holds: (v: number) => boolean): string {
  const p = surdParts(val);
  if (p && holds(p.sign * p.a * Math.sqrt(p.b))) return `= ${asSurd(val)}（≈ ${fmtNum(val)}）`;
  if (String(val) === fmtNum(val)) return `= ${fmtNum(val)}`;
  if (/\d{7,}/.test(raw) || raw === String(val)) return `≈ ${fmtNum(val)}`;
  return `= ${raw}（≈ ${fmtNum(val)}）`;
}

function solveSingle(nerdamer: Nerdamer, eq: string, variable?: string): string[] {
  const v = variable ?? detectVars([eq])[0] ?? "x";
  const sols = splitVector(nerdamer.solve(eq, v).toString());
  if (sols.length === 0) return [`${eq}：求解器找不到 ${v} 的解。`];
  const lines: string[] = [];
  const ok: string[] = [];
  const bad: string[] = [];
  for (const s of sols) {
    const val = realValue(s);
    if (val === null) {
      bad.push(`${v} = ${s}（不是實數）`);
      continue;
    }
    const holds = satisfies(eq, { [v]: val });
    if (holds === null) ok.push(`${v} = ${s}（無法代回檢查：方程式裡還有其他未知數）`);
    else if (holds) ok.push(`${v} ${showValue(s, val, (x) => satisfies(eq, { [v]: x }) === true)}`);
    else bad.push(`${v} = ${s}（${whyRejected(eq, { [v]: val })}）`);
  }
  if (ok.length) lines.push(`${eq} 的解（已代回驗證）：${ok.join("，")}`);
  if (bad.length) lines.push(`⚠ 求解器另外給出、但代回不成立或非實數，已排除：${bad.join("，")}`);
  if (!ok.length) lines.push("⚠ 沒有任何通過驗證的實數解；請改用手算推導，並用 expression 逐步驗算。");
  return lines;
}

function solveSystem(nerdamer: Nerdamer, eqs: string[], varsIn: string[]): string[] {
  const vars = varsIn.length ? varsIn : detectVars(eqs);
  const verified: Array<Record<string, number>> = [];
  const check = (scope: Record<string, number>) => eqs.every((e) => satisfies(e, scope) === true);
  const addUnique = (scope: Record<string, number>) => {
    const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b)); // 相對比較：10⁻¹⁰ 和 0 不是同一個解
    if (!verified.some((s) => vars.every((v) => same(s[v] ?? NaN, scope[v] ?? NaN)))) verified.push(scope);
  };

  // 1. 先用求解器
  let solverText = "";
  try {
    // 注意：solveEquations 會改寫傳進去的陣列（把字串換成物件），一定要傳副本
    const sol = nerdamer.solveEquations([...eqs], [...vars]) as unknown as Array<[string, number]>;
    const scope = Object.fromEntries(sol.map(([k, val]) => [k, Number(val)]));
    solverText = sol.map(([k, val]) => `${k} = ${val}`).join("，");
    if (vars.every((v) => Number.isFinite(scope[v])) && check(scope)) addUnique(scope);
  } catch {
    /* 交給代入法 */
  }

  // 2. 兩個未知數：代入消去（求解器對非線性聯立常常給錯，例如 x²+y²=25、y=4）
  if (eqs.length === 2 && vars.length === 2) {
    for (let i = 0; i < 2; i++) {
      for (const v of vars) {
        const u = vars.find((w) => w !== v)!;
        let exprs: string[] = [];
        try {
          exprs = splitVector(nerdamer.solve(eqs[i], v).toString());
        } catch {
          continue;
        }
        for (const e of exprs) {
          const other = substituteVar(eqs[1 - i], v, e);
          let uSols: string[] = [];
          try {
            uSols = splitVector(nerdamer.solve(other, u).toString());
          } catch {
            continue;
          }
          for (const us of uSols) {
            const uVal = realValue(us);
            if (uVal === null) continue;
            const vVal = realValue(substituteVar(e, u, String(uVal)));
            if (vVal === null) continue;
            const scope = { [v]: vVal, [u]: uVal };
            if (check(scope)) addUnique(scope);
          }
        }
      }
    }
  }

  const lines: string[] = [];
  if (verified.length) {
    const list = verified.map((s) => vars.map((v) => `${v} ${showValue(String(s[v]), s[v], (x) => check({ ...s, [v]: x }))}`).join("、")).join("；或 ");
    lines.push(`聯立 ${eqs.join("、")} 的實數解（已代回每一條方程式驗證）：${list}`);
  }
  if (solverText && !verified.some((s) => solverText === vars.map((v) => `${v} = ${s[v]}`).join("，"))) {
    const solverOk = verified.length > 0 && solverText.split("，").length === vars.length;
    if (!solverOk || !verified.length) lines.push(`（求解器原始輸出：${solverText}${verified.length ? "" : "，代回不成立，不可採用"}）`);
  }
  if (!verified.length) lines.push("⚠ 找不到通過驗證的實數解；請改用代入消去法手算，並用 expression 逐步驗算。");
  return lines;
}
