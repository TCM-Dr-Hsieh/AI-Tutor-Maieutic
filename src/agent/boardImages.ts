// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板上的圖給 AI 的方式（SPEC §12.6，2026-12-08 使用者回報）。
 * 插入白板的圖片包成圖檔 figures/img-….svg（裡面是原本的圖片），AI 只看到 `![圖說](figures/….svg)` 這一行；
 * 學生剛放上白板的圖跟著這一則訊息附給 AI（和對話附件一樣只附這一次），之後要看再用 view_figure。
 */
import { EditorState } from "@codemirror/state";
import { readFigureMeta } from "../figure/svgFile";
import { scanBlocks } from "../editor/livePreview";
import type { ChatMessage } from "../session/types";
import { normalizeVPath } from "./vfs";

/** 一則訊息最多附幾張學生剛放上白板的圖；其他的只列出來，請 AI 用 view_figure 看 */
export const BOARD_IMAGE_MAX = 4;

export interface BoardImage {
  path: string;
  caption: string;
  /** 附給 AI 的圖片（轉成 JPEG，長邊 1600 以內；沒有就是沒附） */
  dataUrl?: string;
}

/**
 * 學生上一輪之後新放上白板的圖：現在還在白板上、學生放的插入的圖片（import：選檔、貼上、拖曳、從 PDF 或影片框選的一塊、
 * 裁切後的新圖，只改圖說也是新的圖檔）與圖案視窗畫的（editor）。插入 PDF 的整頁（page；一次可能很多頁）與同一次從頁面裁下來的圖（pdfPages）、
 * 講義的圖、化學圖、AI 畫的（AI 產圖、AI 微調的結果是 ai-image，學生按的也是）不附。
 * since：上一輪和 AI 對話的那一則學生訊息的時間（lastTurnTime）；還沒對話過時白板上的都算。照白板上的順序，同一張只算一次
 */
export function newBoardImages(board: string, getFigure: (path: string) => string | undefined, since: string | undefined): BoardImage[] {
  // 上一輪的時間讀不懂時當成還沒對話過（不然之後永遠不附）
  const t = since === undefined ? NaN : Date.parse(since);
  const after = Number.isFinite(t) ? t : null;
  const seen = new Set<string>();
  const out: BoardImage[] = [];
  // 照白板判斷圖片區塊的規則：程式碼區塊、$$ 公式區塊裡的白板只顯示語法，不算（另一個 AI 審查 P2）
  for (const b of scanBlocks(EditorState.create({ doc: board }))) {
    if (b.kind !== "figure" || !b.extra || seen.has(b.extra)) continue;
    const path = b.extra;
    seen.add(path);
    const svg = getFigure(path);
    const meta = svg ? readFigureMeta(svg) : null;
    if (!meta || meta.createdBy !== "student" || (meta.origin !== "import" && meta.origin !== "editor") || meta.pdfPages) continue;
    // 建立時間要比上一輪晚（讀不懂的時間不算）
    if (after !== null && !(Date.parse(meta.createdAt) > after)) continue;
    out.push({ path, caption: b.content.trim() || meta.caption || "圖" });
  }
  return out;
}

/**
 * 上一輪和 AI 對話的時間：最後一個有回覆的學生訊息（和對話歷史同一個規則：評分、紅筆、口試，出錯、還沒回覆的不算）。
 * 按 ⏹ 停止的也不算：圖可能還沒送到 AI，下一則再附一次（子 agent 複查 P3）。還沒對話過時是 undefined
 */
export function lastTurnTime(chat: ReadonlyArray<ChatMessage>): string | undefined {
  let at: string | undefined;
  for (let i = 0; i < chat.length; i++) {
    const m = chat[i];
    const next = chat[i + 1];
    if (m.role !== "user" || m.mode === "assess" || m.mode === "review" || m.mode === "quiz" || m.quiz) continue;
    if (next?.role === "assistant" && !next.error && !next.assessment && !next.quiz) {
      if (!next.stopped) at = m.time;
      i++;
    }
  }
  return at;
}

/** 照順序把前 BOARD_IMAGE_MAX 張轉成圖片（動畫轉成靜態、壓成 JPEG 由 render 決定）；轉不出來、讀不到圖檔的不附 */
export async function renderBoardImages(list: BoardImage[], getFigure: (path: string) => string | undefined, render: (svg: string) => Promise<string | null | undefined>): Promise<BoardImage[]> {
  return Promise.all(
    list.map(async (b, i) => {
      if (i >= BOARD_IMAGE_MAX) return b;
      const svg = getFigure(b.path);
      if (!svg) return b;
      try {
        const dataUrl = await render(svg);
        return dataUrl ? { ...b, dataUrl } : b;
      } catch {
        return b;
      }
    }),
  );
}

/** 附圖的說明（和每張圖前面的文字一樣） */
export const boardImageLabel = (b: BoardImage) => `學生剛放上白板的圖 ${b.path}「${b.caption}」`;

/** 【學生剛放上白板的圖】：每張的路徑、圖說、有沒有附；模型不能讀圖時不附圖，學生問到時才請他換模型 */
export function boardImagesNote(list: BoardImage[], supportsImages: boolean): string {
  if (!list.length) return "";
  const head = "【學生剛放上白板的圖】（上一輪之後學生放上白板的圖片、圖案；副檔名是 .svg，但這是圖，不是要讀的 SVG 原始碼；插入的照片、截圖裡面是原本的圖片）";
  if (!supportsImages)
    return [head, ...list.map((b) => `- ${b.path}「${b.caption}」`), "（目前的模型無法讀圖，這些圖沒有附上。學生問到這些圖時，請在 reply 中告訴學生：要讓 AI 看圖，請到「設定」換成能讀圖的模型。）"].join("\n");
  return [head, ...list.map((b) => `- ${b.path}「${b.caption}」：${b.dataUrl ? "附在這則訊息" : "沒有附，要看用 view_figure"}`)].join("\n");
}

/** 這一刷白板的圖檔路徑（figures/x.svg、/this/figures/x.svg）；其他資料夾的 figures/ 是虛擬檔案系統的檔案，不算 */
export function boardFigurePath(raw: string): string | null {
  const m = /^\/(?:this\/)?(figures\/[^/]+\.svg)$/.exec(normalizeVPath(raw));
  return m ? m[1] : null;
}
