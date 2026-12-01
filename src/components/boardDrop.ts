// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 拖檔案到白板：PDF 開「📄 插入 PDF」、影片開「🎬 影片」、圖片開「插入圖片」、網頁（.html）變成互動網頁（SPEC §9.3）
 * （沒有 PDF、影片、互動網頁功能時不收那一類）
 */
import { isVideoFile } from "../figure/video";
import { classifyFile, extOf, isHeic, UNPLAYABLE_VIDEO_EXTS } from "../attach/types";

export type BoardFile = { kind: "pdf" | "video" | "image" | "html"; file: File };
/** 白板收哪幾類（html：互動網頁） */
export type BoardCan = { pdf: boolean; video: boolean; html?: boolean };
/** 白板不收的檔案（提示要看類型：對話框收不收） */
export type DroppedFile = { name: string; type: string };
export type BoardDropActions = { open: (f: BoardFile) => void; reject: (files: DroppedFile[]) => void };

type FileSource = FileList | readonly File[] | null | undefined;

/** 檔案裡白板收的那一個（同時好幾個：PDF 優先，再來影片、圖片） */
export function boardFileOf(list: FileSource, can: BoardCan): BoardFile | null {
  const files = [...(list ?? [])];
  const pdf = can.pdf ? files.find((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name)) : undefined;
  if (pdf) return { kind: "pdf", file: pdf };
  const video = can.video ? files.find((f) => isVideoFile(f.name)) : undefined;
  if (video) return { kind: "video", file: video };
  const image = files.find((f) => f.type.startsWith("image/") || isHeic(f.name, f.type));
  if (image) return { kind: "image", file: image };
  const html = can.html ? files.find((f) => /\.html?$/i.test(f.name)) : undefined;
  return html ? { kind: "html", file: html } : null;
}

/**
 * 檔案拖過白板：接手（取消預設動作，全域防護就不擋）。AI 正在用白板時游標顯示不能放，和放下時不處理一致
 */
export function onBoardDragOver(e: DragEvent, locked: boolean): void {
  const dt = e.dataTransfer;
  if (!dt || !Array.from(dt.types).includes("Files")) return;
  e.preventDefault();
  if (locked) dt.dropEffect = "none";
}

/**
 * 白板的 drop（捕獲階段，比白板文字先跑）。拖的是檔案就一律取消預設動作、不往下傳：
 * 白板不收的類型（.csv、.docx…）不能交給 CodeMirror，它會把整份檔案讀成文字插進白板。
 * 拖的不是檔案（白板裡拖文字、拖連結進來）交給白板文字
 */
export function onBoardDrop(e: DragEvent, opt: BoardCan & { locked: boolean }, act: BoardDropActions): void {
  const files = [...(e.dataTransfer?.files ?? [])];
  if (!files.length) return;
  e.preventDefault();
  e.stopPropagation();
  if (opt.locked) return;
  const f = boardFileOf(files, opt);
  if (f) act.open(f);
  else act.reject(files.map((x) => ({ name: x.name, type: x.type })));
}

/**
 * 白板和對話框都不收的檔案（附件的 unsupportedMessage 是寫給對話框的，白板自己說）：
 * - 要轉檔的：轉好的 PDF、MP4 白板也收，說「再拖進來」；舊版 Word 另存的 .docx 白板不收，分開說 PDF 拖到白板、.docx 拖到對話框。
 * - 其他格式：附件的說明會列「可以附上圖片、PDF、Word…」，接在「白板只能放…」後面讀起來像白板也收 Word，只說都不收。
 * 依副檔名直接寫，不替換附件說明裡的字（檔名剛好有那幾個字會被改掉）
 */
function boardUnsupportedMessage(name: string): string {
  const ext = extOf(name);
  if (ext === "doc") return `「${name}」是舊版 Word 檔，請另存成 PDF 後拖到白板，或另存成 .docx 後拖到對話框。`;
  if (ext === "ppt" || ext === "pptx") return `「${name}」是 PowerPoint 檔，目前不支援，請另存成 PDF 再拖進來。`;
  if (UNPLAYABLE_VIDEO_EXTS.includes(ext)) return `「${name}」的影片格式 App 播不出來，請轉成 MP4（H.264）再拖進來。`;
  return `「${name}」的格式白板和對話框都不收。`;
}

/**
 * 白板不收的檔案的提示：對話框收的（.csv、.docx、.md…）指向對話框；對話框也不收的（PowerPoint、舊版 Word、壓縮檔）
 * 提示轉檔後再拖進來，或說白板和對話框都不收（最多列 3 個，其他的只說還有幾個）
 */
export function boardDropRejectText(files: DroppedFile[], can: BoardCan): string {
  const kinds = ["圖片", can.video ? "影片" : "", can.pdf ? "PDF" : "", can.html ? "網頁（.html）" : ""].filter(Boolean).join("、");
  const chat = files.filter((f) => classifyFile(f.name, f.type));
  const other = files.filter((f) => !classifyFile(f.name, f.type));
  let text = `白板只能放${kinds}。`;
  if (chat.length) {
    const shown = chat
      .slice(0, 3)
      .map((f) => `「${f.name}」`)
      .join("");
    text += `${shown}${chat.length > 3 ? `等 ${chat.length} 個檔案` : ""}可以拖到對話框，附給 AI 看。`;
  }
  text += other
    .slice(0, 3)
    .map((f) => boardUnsupportedMessage(f.name))
    .join("");
  if (other.length > 3) text += `還有 ${other.length - 3} 個檔案的格式也不支援。`;
  return text;
}
