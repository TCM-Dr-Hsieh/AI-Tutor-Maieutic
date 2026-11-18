/**
 * 白板 agent 的工具。執行環境由 WhiteboardHost 提供（瀏覽器的白板元件，或 Node 測試用的記憶體版本）。
 */
import { compile, format as mathFormat, evaluate, parse, simplify } from "mathjs";
import katex from "katex";
import "katex/contrib/mhchem";
import { applyLineOps, numberLines, parseLineNumber, splitLines } from "../lib/lineOps";
import { FIGURE_DSL_GUIDE, renderFigure, type FigureSpec } from "../figure/dsl";
import { FIGURE_LINE_RE, figureMarkdown, newFigurePath, readFigureMeta, stripFigureMeta, wrapFigure } from "../figure/svgFile";
import type { ToolDef } from "./openrouter";
import type { CompoundHit } from "../chem/pubchem";
import type { AttachmentAccess } from "../attach/agent";
import { CHEM_TOOL_DEFS, chemCheck, drawChem, lookupTool } from "./chemTools";
import { baseImageOf, cleanLabels, derivedMeta, imageFigureSvg, photoFigure, type Label } from "../figure/imageFigure";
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
  /** 以 agent 身分寫入白板：一個 undo 步驟、一個 diff 點（來源 agent）。 */
  applyAgentEdit(markdown: string, note: string): void;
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
   * 額外的工具（學習總導師的唯讀資料工具，SPEC §12.5）。提供時，白板工具只留 edit_whiteboard、draw_figure、
   * view_figure、calculate，再加上這些工具。
   */
  extraTools?: { defs: ToolDef[]; run(name: string, args: Record<string, unknown>): Promise<ToolOutcome> };
  /** 對話裡的附件（SPEC §12.6）：讀文件、看圖片或 PDF 某一頁、把對話裡的圖片放上白板 */
  attachments?: AttachmentAccess;
}

export interface ToolOutcome {
  /** 回給模型的文字 */
  content: string;
  /** 額外附給模型看的圖片 */
  images?: Array<{ label: string; dataUrl: string }>;
  /** reply：結束本輪 */
  reply?: string;
  /** 給玩家看的簡短紀錄 */
  summary: string;
  ok: boolean;
  /** 是否改了白板 */
  modified?: boolean;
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
  /** 有產圖模型（免費模式沒有）；false 時不提供 generate_image、edit_image */
  imageGen?: boolean;
  /** 學習總導師的額外工具（見 WhiteboardHost.extraTools） */
  extra?: ToolDef[];
  /** 這個對話有附件：提供 read_attachment、view_attachment（寫入模式另有 insert_chat_image） */
  attachments?: boolean;
}

export interface TurnState extends ToolOptions {
  mode: AgentMode;
  boardEdits: number;
  drawCalls?: number;
  redPenCalls?: number;
  /** 嚴格模式：這一輪沒通過審查的次數 */
  reviewRejects?: number;
}

/** 嚴格模式審查的模式與工具（從講義插入的圖是原始教材，不審查） */
const REVIEW_MODES: readonly AgentMode[] = ["teach", "step", "reveal", "chat"];
const REVIEW_TOOLS = new Set(["edit_whiteboard", "draw_figure", "draw_chem", "generate_image", "annotate_image", "edit_image"]);
/** 第一次＋重寫 2 次，還是不通過就不寫入 */
const MAX_REVIEW_REJECTS = 3;

const MAX_STEP_EDITS = 2;
/** 每一輪最多呼叫幾次畫圖類工具（避免 agent 為了完美一直重畫，學生等太久） */
const MAX_DRAW_CALLS = 4;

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
        "以行為單位修改白板（Markdown）。所有 line 一律用【目前白板】顯示的原始行號，系統一次整批套用，不需要自己計算位移。insert 插在原始第 N 行之前；文末追加用 總行數+1；同一行多個 insert 依順序出現；同一行不可重複 delete/replace。",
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
            description: "繪圖 spec：{width?, height?, view?, axes?, axes3d?, elements:[...]}",
            properties: {
              width: { type: "number" },
              height: { type: "number" },
              view: { type: "object" },
              axes: { type: "object" },
              axes3d: { type: "object" },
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
        properties: { path: { type: "string", description: "圖檔路徑，例如 figures/fig-xxx.svg" } },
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
        "AI 微調：以白板上一張 AI 產圖（generate_image 產生的）為參考圖重畫新版本，取代原圖。prompt 是完整的英文產圖 prompt：保留原圖不需要改的部分（view_figure 看得到原本的 prompt），寫清楚要改的地方，最後加上 no text, no labels。原本的中文標籤會保留，但位置可能要用 annotate_image 重新調整。",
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
  read_attachment: {
    type: "function",
    function: {
      name: "read_attachment",
      description:
        "讀學生在對話裡附上的文件（PDF、Word、試算表、txt、md）轉好的文字。range 是要讀的段：PDF 是頁碼、試算表是第幾個工作表、Word 與文字檔是第幾段（見目錄），例如 \"3-5\" 或 \"1,4\"；不給就讀全部（太長會截斷）。",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "附件的檔名（見附件清單）" },
          range: { type: "string", description: "要讀的頁或段，例如 \"3-5\"" },
        },
        required: ["name"],
      },
    },
  },
  view_attachment: {
    type: "function",
    function: {
      name: "view_attachment",
      description:
        "看附件的圖片：學生附上的圖片或手寫草稿；PDF 的某一頁（page，轉成圖片，用在掃描頁、表格或公式讀起來怪怪的、或學生說某一頁讀錯時）；Word 的第幾張內嵌圖片（image）。",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "附件的檔名" },
          page: { type: "integer", description: "PDF 的頁碼（1 起算）" },
          image: { type: "integer", description: "Word 的第幾張內嵌圖片（1 起算，文字中標成 [圖 n]）" },
        },
        required: ["name"],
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

export function toolsForMode(mode: AgentMode, opts: ToolOptions = {}): ToolDef[] {
  const readOnly = READ_ONLY_MODES.includes(mode);
  const attach = opts.attachments ? ["read_attachment", "view_attachment", ...(readOnly ? [] : ["insert_chat_image"])].map((n) => TOOL_DEFS[n]) : [];
  if (opts.extra) return [...MENTOR_BOARD_TOOLS.map((n) => TOOL_DEFS[n]), ...opts.extra, ...attach, TOOL_DEFS.reply];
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
  return [...names.slice(0, -1).map((n) => TOOL_DEFS[n]), ...chemNames.map((n) => CHEM_TOOL_DEFS[n]), ...attach, TOOL_DEFS.reply];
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
  let inFence = false;
  let mathStart = -1;
  let mathBuf: string[] = [];
  lines.forEach((line, i) => {
    const t = line.trim();
    if (/^(`{3,}|~{3,})/.test(t)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    if (t === "$$") {
      if (mathStart < 0) {
        mathStart = i;
        mathBuf = [];
      } else {
        const changed = lines.slice(mathStart, i + 1).some((l) => !old.has(l));
        if (changed) check(mathBuf.join("\n"), mathStart + 1, true);
        mathStart = -1;
      }
      return;
    }
    if (mathStart >= 0) {
      mathBuf.push(line);
      return;
    }
    if (old.has(line)) return;
    const disp = /^\$\$(.+)\$\$$/.exec(t);
    if (disp) return check(disp[1], i + 1, true);
    for (const m of line.matchAll(/(?<![\\$])\$(?!\$)([^$]+?)(?<!\\)\$(?!\$)/g)) check(m[1], i + 1, false);
  });
  return warnings.slice(0, 4);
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
                : name === "generate_image" || name === "edit_image"
                ? "目前沒有產圖模型（免費模式），不能產圖。請改用 draw_figure 畫精確的示意圖，或用文字說明。"
                : `沒有這個工具：${name}`;
    return { ok: false, content: `錯誤：${why}`, summary: `拒絕 ${name}` };
  }
  if (name === "draw_figure" || name === "draw_chem" || name === "generate_image" || name === "annotate_image" || name === "edit_image") {
    turn.drawCalls = (turn.drawCalls ?? 0) + 1;
    if (turn.drawCalls > MAX_DRAW_CALLS) {
      return {
        ok: false,
        content: `錯誤：這一輪已經畫了 ${MAX_DRAW_CALLS} 次。請直接使用目前最好的版本（還沒插入白板的話用 edit_whiteboard 插入），然後 reply；需要的話告訴學生哪裡可以再改。`,
        summary: "拒絕：本輪畫圖次數已達上限",
      };
    }
  }
  const modifies =
    name === "edit_whiteboard" ||
    name === "annotate_image" || // 會用新版本取代白板上的圖
    name === "edit_image" ||
    name === "insert_lecture_image" ||
    name === "insert_chat_image" ||
    ((name === "draw_figure" || name === "draw_chem" || name === "generate_image") && (args.insert_before_line != null || args.replace_path != null));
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
  if (turn.extra?.some((t) => t.function.name === name) && host.extraTools) return host.extraTools.run(name, args);
  // 嚴格模式：寫上白板前先審查（SPEC §12.4）
  if (host.reviewWrite && REVIEW_MODES.includes(turn.mode) && REVIEW_TOOLS.has(name)) return reviewedWrite(name, args, host, turn);
  return runTool(name, args, host, turn);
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
  let proposed: { md: string; note: string } | null = null;
  const staged: Record<string, string> = {};
  const draft: WhiteboardHost = {
    ...host,
    getMarkdown: () => proposed?.md ?? before,
    applyAgentEdit: (md, note) => {
      proposed = { md, note };
    },
    saveFigure: (p, svg) => {
      staged[p] = svg;
    },
    getFigure: (p) => staged[p] ?? host.getFigure(p),
  };
  const edits = turn.boardEdits;
  const out = await runTool(name, args, draft, turn);
  const change = proposed as { md: string; note: string } | null;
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
    host.applyAgentEdit(change.md, change.note);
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
        ? `🛡 內容審查沒有通過，白板沒有改變。審查意見：\n${verdict.feedback}\n\n請依意見修正後再寫一次（還可以再試 ${left} 次）。和詳解不同但正確的做法是可以的，請針對「要改」的地方修正。\n\n${boardView(host)}`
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
      case "generate_image":
        return countEdit(await genImage(args, host, turn.mode), turn);
      case "annotate_image":
        return countEdit(await annotateImage(args, host, turn.mode), turn);
      case "view_figure":
        return await viewFigure(args, host);
      case "edit_image":
        return countEdit(await editImage(args, host, turn.mode), turn);
      case "insert_lecture_image":
        return countEdit(await insertLectureImage(args, host, turn.mode), turn);
      case "insert_chat_image":
        return countEdit(await insertChatImage(args, host, turn.mode), turn);
      case "read_attachment": {
        if (!host.attachments) return { ok: false, content: "錯誤：這個對話沒有附件", summary: "讀附件失敗" };
        const r = await host.attachments.read(String(args.name ?? ""), args.range != null ? String(args.range) : undefined);
        return { ok: r.ok, content: r.text, summary: r.ok ? `讀附件 ${String(args.name)}${args.range ? `（${String(args.range)}）` : ""}` : "讀附件失敗" };
      }
      case "view_attachment": {
        if (!host.attachments) return { ok: false, content: "錯誤：這個對話沒有附件", summary: "看附件失敗" };
        const page = args.page != null ? Number(args.page) : undefined;
        const image = args.image != null ? Number(args.image) : undefined;
        const r = await host.attachments.view(String(args.name ?? ""), page, image);
        return { ok: r.ok, content: r.text, images: r.image ? [r.image] : undefined, summary: r.ok ? `看附件 ${String(args.name)}${page ? ` 第 ${page} 頁` : image ? ` 圖 ${image}` : ""}` : "看附件失敗" };
      }
      case "draw_chem":
        return countEdit(await drawChem(args, host, turn.mode), turn);
      case "chem_check":
        return await chemCheck(args, host);
      case "lookup_compound":
        return await lookupTool(args, host);
      case "calculate":
        return await calculate(args);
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

function countEdit(o: ToolOutcome, turn: TurnState): ToolOutcome {
  if (o.ok && o.modified) turn.boardEdits++;
  return o;
}

export function boardView(host: WhiteboardHost): string {
  return `【更新後的白板（附行號）】\n${numberLines(host.getMarkdown())}`;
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
      content: `白板沒有被修改：這個模式不能刪除或改寫學生寫的行。\n- ${violations.join("\n- ")}\n請只用 insert 新增你的步驟；學生寫錯的地方用 reply 告訴他，讓他自己改。\n\n${boardView(host)}`,
      summary: "拒絕：不能改學生寫的行",
    };
  }
  const before = host.getMarkdown();
  const result = applyLineOps(before, ops);
  if (!result.ok) {
    return { ok: false, content: `白板沒有被修改，原因：\n- ${result.errors.join("\n- ")}\n\n${boardView(host)}`, summary: "修改白板失敗" };
  }
  if (result.text === before) return { ok: true, content: `內容沒有變化。\n\n${boardView(host)}`, summary: "白板無變化" };
  const note = String(args.summary ?? "AI 更新白板").slice(0, 120);
  host.applyAgentEdit(result.text, note);
  const warn = latexWarnings(before, result.text);
  const warnText = warn.length ? `\n\n⚠ 注意（白板已寫入，但下列公式需要修正，請用 replace 修好）：\n- ${warn.join("\n- ")}` : "";
  return {
    ok: true,
    modified: true,
    content: `白板已更新（新增 ${result.addedLines} 行、移除/取代 ${result.removedLines} 行）。${warnText}\n\n${boardView(host)}`,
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
    lines[idx] = mdLine;
    host.applyAgentEdit(lines.join("\n"), `${noteVerb}（取代 ${replacePath}）`);
    return { placed: `已取代白板第 ${idx + 1} 行的圖。`, modified: true };
  }
  if (insertBefore != null) {
    // 圖片前後留空行，Markdown 才會把它當成獨立段落
    const lines = splitLines(board);
    const at = Number(insertBefore);
    const prev = lines[at - 2];
    const next = lines[at - 1];
    const content = `${prev && prev.trim() ? "\n" : ""}${mdLine}${next && next.trim() ? "\n" : ""}`;
    const r = applyLineOps(board, [{ op: "insert", line: at, content }]);
    if (!r.ok) return { placed: `圖檔已建立但插入失敗：${r.errors.join("；")}。可用 edit_whiteboard 插入這一行：${mdLine}`, modified: false };
    host.applyAgentEdit(r.text, noteVerb);
    return { placed: `已插入白板（原第 ${insertBefore} 行之前）。`, modified: true };
  }
  return { placed: `圖檔已建立，尚未插入白板。要插入時用 edit_whiteboard 加入這一行：${mdLine}`, modified: false };
}

async function drawFigure(args: Record<string, unknown>, host: WhiteboardHost, mode: AgentMode): Promise<ToolOutcome> {
  let spec = args.spec as FigureSpec | string | undefined;
  if (typeof spec === "string") {
    try {
      spec = JSON.parse(spec) as FigureSpec;
    } catch {
      return { ok: false, content: "錯誤：spec 不是合法的 JSON 物件", summary: "畫圖失敗" };
    }
  }
  if (!spec || typeof spec !== "object" || !Array.isArray(spec.elements)) {
    return { ok: false, content: "錯誤：spec 必須是物件，且包含 elements 陣列", summary: "畫圖失敗" };
  }
  const caption = String(args.caption ?? "圖").slice(0, 80);
  const r = renderFigure(spec);
  const drawn = r.svg.split("\n").length > 6;
  if (!drawn) return { ok: false, content: `錯誤：沒有畫出任何東西。\n${r.warnings.join("\n")}`, summary: "畫圖失敗" };
  const path = newFigurePath("fig");
  const svg = wrapFigure(r.svg, { format: "wb-figure", version: 1, origin: "dsl", caption, spec, createdBy: "agent", createdAt: new Date().toISOString() });
  host.saveFigure(path, svg);
  const { placed, modified } = placeFigure(host, path, caption, args.insert_before_line, args.replace_path, `AI 畫圖：${caption}`, mode);
  const png = await host.svgToPng(r.svg);
  const warn = r.warnings.length ? `\n注意：\n- ${r.warnings.join("\n- ")}` : "";
  return {
    ok: true,
    modified,
    content: `圖檔 ${path} 已建立。${placed}${warn}\n請檢查附上的渲染結果是否正確；若有錯，用 draw_figure 並填 replace_path: "${path}" 重畫。${modified ? `\n\n${boardView(host)}` : ""}`,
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
    content: `產圖完成，圖檔 ${path}。${placed}\n請檢查附上的圖片。需要標註構造名稱時，依圖中實際位置用 annotate_image（path: "${path}"）加上標籤；圖不理想可以改寫 prompt 重新產圖（replace_path: "${path}"）。${modified ? `\n\n${boardView(host)}` : ""}`,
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
  if (meta.origin !== "ai-image") return { ok: false, content: "錯誤：edit_image 只能用在 AI 產圖（generate_image 產生的圖）。", summary: "AI 微調失敗" };
  const prompt = String(args.prompt ?? "").trim();
  if (!prompt) return { ok: false, content: "錯誤：prompt 不可為空", summary: "AI 微調失敗" };
  const base = baseImageOf(svg, meta);
  if (!base) return { ok: false, content: "錯誤：圖檔裡找不到底圖", summary: "AI 微調失敗" };
  const img = await host.generateImage(prompt, base.href);
  const labels = (meta.labels ?? []) as Label[];
  const caption = String(args.caption ?? meta.caption ?? "AI 插圖").slice(0, 80);
  const newSvg = imageFigureSvg(img, labels);
  const path = newFigurePath("img");
  host.saveFigure(path, wrapFigure(newSvg, derivedMeta(meta, oldPath, { prompt, caption, image: { width: img.width, height: img.height }, labels, createdBy: "agent" })));
  const { placed, modified } = placeFigure(host, path, caption, undefined, oldPath, `AI 微調：${caption}`, mode);
  const png = await host.svgToPng(newSvg);
  return {
    ok: true,
    modified,
    content: `已產生新版本 ${path}（取代 ${oldPath}）。${placed}${labels.length ? `\n原本的 ${labels.length} 個標籤保留了，但位置可能不對：請看附上的圖，必要時用 annotate_image（path: "${path}"）重新放置。` : ""}`,
    images: png ? [{ label: `edit_image 結果（${path}）`, dataUrl: png }] : undefined,
    summary: `AI 微調：${caption}`,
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
    content: `已插入講義圖片 ${img.path}（圖檔 ${path}）。${placed}${modified ? `\n\n${boardView(host)}` : ""}`,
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
  return { ok: true, modified, content: `已把 ${img.name} 放上白板（圖檔 ${path}）。${placed}${modified ? `\n\n${boardView(host)}` : ""}`, summary: `插入對話裡的圖片：${caption}` };
}

async function viewFigure(args: Record<string, unknown>, host: WhiteboardHost): Promise<ToolOutcome> {
  const path = String(args.path ?? "");
  const svg = host.getFigure(path);
  if (!svg) return { ok: false, content: `錯誤：找不到圖檔 ${path}（題目附圖已經在題目中提供，不需要用這個工具查看）`, summary: "查看圖失敗" };
  const meta = readFigureMeta(svg);
  const png = await host.svgToPng(stripFigureMeta(svg));
  const who = meta?.createdBy === "agent" ? "AI" : "學生";
  let info = `圖檔 ${path}，由${who}建立（${meta?.origin ?? "未知來源"}）。`;
  if (meta?.origin === "dsl" && meta.spec) info += `\n繪圖 spec：\n${JSON.stringify(meta.spec)}`;
  if (meta?.origin === "ai-image" && meta.prompt) info += `\n產圖 prompt：${meta.prompt}`;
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
