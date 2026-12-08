// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板圖檔格式：一般的 SVG，任何 Markdown 檢視器都能顯示；
 * 另外在 <metadata id="wb-figure"> 裡嵌入可重新編輯的資料（跟 Excalidraw 把場景嵌進 SVG 的做法一樣）。
 *
 * - origin = "dsl"：agent 用繪圖 DSL 畫的，metadata 存 spec，agent 之後可讀回來修改。
 * - origin = "editor"：圖案視窗（Fabric.js）畫的，metadata 存 Fabric 場景 JSON。
 * - origin = "ai-image"：AI 產圖，metadata 存產圖 prompt。
 * - origin = "chem"：化學圖（反應式、機構、投影式），metadata 存化學圖 JSON（docs/chem.md §2），可以重新開啟編輯。
 * - origin = "import"／"lecture"：匯入的圖、講義的圖；<image> 放整張原圖，裁切範圍存在 crop（SPEC §11）。
 * - origin = "python"：Python 資料分析的圖（matplotlib 的 SVG），metadata 記下產生它的程式與用到的檔案（SPEC §12.9）。
 * - origin = "page"：PDF 的一頁（SPEC §11.5）：<image> 是整頁，上面疊一層可以重新編輯的筆跡（fabric），頁面本身鎖住不動。
 * - from：圖從哪裡來（PDF 的某一頁、影片的某個時間點、附件的圖片）與裁切範圍；✂ 裁切時從來源重新讀出整張（SPEC §11.5）。
 *
 * Fabric 場景裡的圖片（data URL）在 SVG 本體已經有一份，metadata 只存指紋，讀回時再從 SVG 本體找回來，避免檔案變兩倍大。
 */
import type { FigureSpec } from "./dsl";
import type { ChemSpec } from "../chem/spec";
import type { NarrationAudioMeta } from "../narration/synth";

export type FigureOrigin = "dsl" | "editor" | "ai-image" | "chem" | "import" | "lecture" | "python" | "page";

/**
 * 圖從哪裡來（SPEC §11.5）：裁切、截圖、PDF 的頁都記下來源，✂ 裁切時從來源重新讀出整張（可以放大範圍、恢復整張）；
 * 來源不見了才只在現有的圖裡裁
 */
export interface FigureFrom {
  /** pdf：PDF 的一頁；video：影片的一個時間點；image：圖片（附件、講義）；docx：Word 的內嵌圖片；figure：白板上的另一張圖 */
  kind: "pdf" | "video" | "image" | "docx" | "figure";
  /** 這一刷資料夾裡的路徑（documents/x.pdf、attachments/x.png、media/x.mp4、figures/x.svg），或虛擬檔案系統的路徑（/course/…） */
  path: string;
  /** 顯示用的名稱（原本的檔名） */
  name?: string;
  page?: number;
  /** 影片的時間點（秒） */
  time?: number;
  /** Word 的第幾張內嵌圖片 */
  image?: number;
  /** 裁切範圍：[x, y, 寬, 高]，0～1，相對於來源整張（沒有就是整張） */
  box?: [number, number, number, number];
  /**
   * PDF 的頁整理過（拉直、背景變白；SPEC §11.5）：angle 是拉直的角度（度，-5～5）。box 是相對於整理過的頁：
   * 重新讀出時用同一個角度再整理一次（2026-11-24 複查：原本套在沒拉直的原頁上，範圍對不上）
   */
  clean?: { angle: number };
}

/** 記下的拉直角度能不能用（圖檔的 metadata 可能是 AI 寫的：只收 -5～5 的數字） */
export function cleanAngle(from: FigureFrom | undefined): number | null {
  const a = from?.clean?.angle;
  return typeof a === "number" && Number.isFinite(a) && Math.abs(a) <= 5 ? a : null;
}

export interface FigureMeta {
  format: "wb-figure";
  version: 1;
  origin: FigureOrigin;
  caption?: string;
  spec?: FigureSpec;
  /** 動畫旁白的聲音（SPEC §11.6；narration/synth.ts 的 NarrationAudioMeta）：每句存在 voice/ 的雜湊 */
  narration?: NarrationAudioMeta;
  /** origin = "chem"：化學圖 JSON */
  chem?: ChemSpec;
  fabric?: unknown;
  prompt?: string;
  /**
   * ai-image：從插入的圖片、講義的圖微調來的（SPEC §11.4）。「圖檔由 AI 產生」（origin）和「微調時怎麼處理圖上的字」分開記：
   * 再微調時照樣先看圖、預設保留圖上原本的文字、可以選去掉，不走 AI 產圖「不要字」的路
   */
  refineAs?: "photo";
  /** ai-image：底圖的原始尺寸與疊加的標籤（座標為 0~1，原點左上） */
  image?: { width: number; height: number };
  labels?: Array<{ text: string; at: number[]; pointTo?: number[] }>;
  /** import／lecture：顯示範圍（原圖像素；講義的 SVG 圖裁切時只改顯示範圍） */
  crop?: { x: number; y: number; width: number; height: number };
  /** lecture：學習包內的路徑 */
  source?: string;
  /** 從哪一張圖檔改來的（裁切、AI 微調、重新標註） */
  parent?: string;
  /** ai-image：每次產圖的 prompt（最新的在最後） */
  promptHistory?: string[];
  /** editor：存檔時保留整張畫布（不裁掉空白邊） */
  fullCanvas?: boolean;
  /** python：產生這張圖的程式、用到的檔案、結果編號與標題（記下怎麼來的） */
  python?: { code: string; files: string[]; result: string; title: string };
  /** editor：畫布大小（畫布單位；沒寫的是預設的 860×560） */
  canvas?: { width: number; height: number };
  /** 來源與裁切範圍（SPEC §11.5） */
  from?: FigureFrom;
  /** 「📄 插入 PDF」（AI 的 insert_pdf_pages）轉成文字時從頁面裁下來的圖：和整頁一樣，不自動附給 AI（SPEC §12.6） */
  pdfPages?: boolean;
  createdBy: "student" | "agent";
  createdAt: string;
}

const META_RE = /<metadata id="wb-figure">\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*<\/metadata>/;
const DATA_URL_RE = /(?:xlink:)?href="(data:[^"]+)"/g;

function fingerprint(dataUrl: string): string {
  return `${dataUrl.length}:${dataUrl.slice(0, 48)}:${dataUrl.slice(-48)}`;
}

/** 把 metadata 嵌進 SVG（放在開頭的 <svg ...> 之後）。 */
export function wrapFigure(svg: string, meta: FigureMeta): string {
  const clean = stripFigureMeta(svg);
  // Fabric 場景裡的 data URL 換成指紋
  let metaJson = JSON.stringify(meta);
  const bodyUrls = new Set<string>();
  for (const m of clean.matchAll(DATA_URL_RE)) bodyUrls.add(m[1]);
  for (const url of bodyUrls) {
    const quoted = JSON.stringify(url).slice(1, -1);
    if (metaJson.includes(quoted)) metaJson = metaJson.split(quoted).join(`@@img:${fingerprint(url)}@@`);
  }
  const safe = metaJson.replace(/]]>/g, "]]]]><![CDATA[>");
  const block = `<metadata id="wb-figure"><![CDATA[${safe}]]></metadata>`;
  return clean.replace(/<svg\b[^>]*>/, (open) => `${open}\n${block}`);
}

export function readFigureMeta(svg: string): FigureMeta | null {
  const m = META_RE.exec(svg);
  if (!m) return null;
  let json = m[1].replace(/]]]]><!\[CDATA\[>/g, "]]>");
  const byPrint = new Map<string, string>();
  for (const d of svg.matchAll(DATA_URL_RE)) byPrint.set(fingerprint(d[1]), d[1]);
  json = json.replace(/@@img:([^@]+)@@/g, (_all, fp: string) => {
    const url = byPrint.get(fp);
    return url ? JSON.stringify(url).slice(1, -1) : "";
  });
  try {
    const meta = JSON.parse(json) as FigureMeta;
    return meta.format === "wb-figure" ? meta : null;
  } catch {
    return null;
  }
}

export function stripFigureMeta(svg: string): string {
  return svg.replace(META_RE, "").replace(/\n\n+/g, "\n");
}

/** 圖檔在 Markdown 中的寫法：`![說明](figures/fig-xxxx.svg)` */
export function figureMarkdown(path: string, caption: string): string {
  const alt = caption.replace(/[[\]\n]/g, " ").trim() || "圖";
  return `![${alt}](${path})`;
}

/** 圖說可以包含最多兩層方括號（取代後也要認得） */
export const FIGURE_LINE_RE = /^\s*!\[((?:[^\[\]]|\[(?:[^\[\]]|\[[^\]]*\])*\])*)\]\(([^)\s]+)\)\s*$/;

let counter = 0;
export function newFigurePath(kind: "fig" | "img" = "fig"): string {
  counter = (counter + 1) % 1000;
  const stamp = Date.now().toString(36);
  return `figures/${kind}-${stamp}${counter.toString(36)}.svg`;
}
