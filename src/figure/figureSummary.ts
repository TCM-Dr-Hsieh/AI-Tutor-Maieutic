// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 內容審查員看的圖的摘要（原本寫在 SessionView 裡；搬出來才測得到）：種類、繪圖 spec、化學圖 JSON、產圖 prompt 與標籤，
 * 圖案視窗畫的圖裡面哪幾張圖片經過 AI（SPEC §11.4）。
 */
import { aiImagesInDrawing } from "./imageFigure";
import type { FigureMeta } from "./svgFile";

/** 內容審查員看的圖的種類 */
export function figureKind(meta: FigureMeta | null): string {
  switch (meta?.origin) {
    case "dsl":
      return "繪圖";
    case "chem":
      return "化學圖";
    case "ai-image":
      return meta.refineAs === "photo" ? "AI 微調過的插入圖片" : "AI 產圖";
    case "editor": {
      // 裡面有 AI 產的圖片（AI 產圖、美化、微調）也要讓審查員知道（第 66 輪後的審查）；整張圖照舊是圖案視窗的圖
      const ai = aiImagesInDrawing(meta).length;
      return ai ? `圖案視窗畫的圖（裡面有 ${ai} 張 AI 產的圖片）` : "圖案視窗畫的圖";
    }
    case "import":
      return "匯入的圖片";
    case "python":
      return "Python 資料分析的圖表";
    default:
      return "圖";
  }
}

/** 內容審查員看的圖的描述：繪圖 spec、化學圖 JSON、產圖 prompt 與標籤 */
export function describeFigure(meta: FigureMeta | null): string {
  if (!meta) return "";
  if (meta.origin === "dsl" && meta.spec) return `繪圖 spec：${JSON.stringify(meta.spec)}`;
  if (meta.origin === "chem" && meta.chem) return `化學圖 JSON：${JSON.stringify(meta.chem)}`;
  if (meta.origin === "python" && meta.python) return `產生這張圖的 Python 程式（用到的檔案：${meta.python.files.join("、") || "沒有"}）：\n${meta.python.code}`;
  if (meta.origin === "ai-image") return `產圖 prompt：${meta.prompt ?? ""}\n標籤：${(meta.labels ?? []).map((l) => `「${l.text}」指向 [${(l.pointTo ?? l.at).join(", ")}]`).join("；") || "（沒有）"}`;
  if (meta.origin === "editor") {
    const ai = aiImagesInDrawing(meta);
    if (ai.length) return `裡面 AI 產的圖片：\n${ai.map((x, i) => `${i + 1}. ${x.photo ? "（插入的圖片經過 AI 微調）" : ""}產圖 prompt：${x.prompt || "（沒有記錄）"}`).join("\n")}`;
  }
  return "";
}
