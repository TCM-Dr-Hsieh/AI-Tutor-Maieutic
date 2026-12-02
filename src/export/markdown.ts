// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 一刷 → Markdown 檔案（SPEC §14.2）。不需要瀏覽器：畫圖的部分由呼叫端提供（ExportRenderer）。
 *
 * 檔案都平放在這一刷的 assets 資料夾（opts.assets，例如「第 1 刷.assets」；2026-12-02 使用者定案），
 * 下面寫的檔名都在那個資料夾裡；名稱撞到（不分大小寫）時加「（2）」。
 * - 白板上的圖檔 figures/x.svg → x.png（原始 SVG x.svg 放在旁邊，含可重新編輯的資料；顯示用的本來就是 SVG 時只放 x.svg）
 * - ```mermaid、```smiles、```reaction 區塊 → block-N.png，原始碼存在 block-N.<語言>，
 *   並在圖片後面用 HTML 註解註明（原始碼常含「-->」，不能直接放進 HTML 註解）
 * - 數學式、化學方程式保留 $...$ 原文
 * - PNG 畫不出來時（例如圖裡有網頁元素），改用 SVG
 * - 影片（SPEC §9.2）：本機影片複製到 assets（原本的檔名），白板上換成截圖（video-N.png）連到影片檔（帶 #t=開始,結束）；
 *   截不到圖時用文字連結。線上影片換成連結（網址帶開始時間）
 * - 圖檔與影片和白板顯示時一樣：不在程式碼裡的都算，不限整行（引文、清單、表格、句子中間、參照式；Q67、Q71、Q72），
 *   位置由 markdown-it 記下（Q79、Q80）；連到這一刷圖檔、影片的連結改成匯出後的檔案（Q78）
 * - 「給 Obsidian 用」（SPEC §14.2，2026-11-21）：本機影片寫成 Obsidian 的嵌入 ![[./第 1 刷.assets/原檔名.mp4]]（直接播放，不截圖；
 *   Obsidian 不支援起訖時間，在後面寫「只播 0:30–0:45」）；連到影片的連結用不編碼的 <./路徑>；對話附件用 [[./第 1 刷.assets/原檔名|名稱]]。
 *   路徑一律以 ./ 開頭：指向筆記旁的資料夾（不加的話 Obsidian 可能找到 Vault 根目錄的同名檔；審查第 1 輪）；
 *   白板圖檔、原始 SVG 的連結、工具圖也一樣（審查第 2 輪），寫法照標準 Markdown，路徑用 <…> 包起來（assets 資料夾的名稱有空白）。
 *   檔名去掉 Obsidian 連結不能用的 [ ] # ^ |
 * - 白板上的 PDF（SPEC §11.5）：連到 PDF（documents/、attachments/ 的 .pdf，可以帶 #page=n）的連結改成匯出後的 <原本的檔名>；
 *   PDF 頁面的圖（整行只有這張圖）下面加一行「📄 講義.pdf 第 3 頁」連到原檔的那一頁（Obsidian 點了在 PDF 檢視器打開那一頁）
 * - 白板裡的互動網頁（SPEC §9.3）：網頁寫進 <圖說>.html（內附的套件寫進檔案裡，雙擊就能用瀏覽器離線打開）；
 *   筆記裡換成預覽圖（interactive-N.png）連到網頁，自成一行時下面加「🧪 開啟互動模擬：圖說（用瀏覽器開啟）」。
 *   起始值（#k=8）照留；存的進度不匯出。連到互動網頁的連結也改成匯出後的檔案
 */
import { readFigureMeta, stripFigureMeta } from "../figure/svgFile";
import { parsePdfHref } from "../pdf/documents";
import { isAnimatedFigure } from "../figure/animate";
import { figureNarration } from "../narration/control";
import { buildNarration, captionText, mixTrack, narrationVtt } from "../narration/render";
import { loadLine, type VoiceStore } from "../narration/synth";
import { pcmToWavFile } from "../narration/audio";
import { hasTimeRange, linkSafeUrl, onlineOpen, rangeText, videoRefOf, type VideoRef } from "../figure/video";
import { linkTextOf, markdownSpans, normalizeNewlines, type MarkdownSpan } from "../lib/markdown";
import { codeBlocks } from "../pack/markdown";
import { hasOwnTime } from "../pack/onlineVideo";
import type { AssessmentRecord } from "../session/analytics";
import type { ChatMessage } from "../session/types";
import { parseInteractiveRef, previewPathOf } from "../interactive/paths";
import { boardLinkPath } from "../editor/linkTarget";
import { simLogForAi } from "../interactive/reports";

export interface ExportRenderer {
  /** SVG → PNG；畫不出來回傳 null */
  svgToPng(svg: string): Promise<Uint8Array | null>;
  /** 程式碼區塊 → SVG；畫不出來回傳 null */
  blockSvg(lang: "mermaid" | "smiles" | "reaction", code: string): Promise<string | null>;
  /** 影片截圖（PNG）；截不到回傳 null。沒有時影片只用文字連結 */
  videoFrame?(url: string, start?: number): Promise<Uint8Array | null>;
  /** 互動網頁 → 匯出用的完整網頁（內附的套件寫進檔案裡；SPEC §9.3）。沒有時照原樣 */
  interactivePage?(html: string): Promise<string>;
}

/** 這一刷資料夾裡的影片（白板影片、影片附件）：路徑相對於這一刷的資料夾 */
export interface ExportMedia {
  exists(rel: string): Promise<boolean>;
  /** 讀整個檔案（動畫旁白的聲音，voice/；SPEC §11.6）。沒有時旁白只匯出旁白稿 */
  bytes?(rel: string): Promise<Uint8Array>;
  /** 播放網址（截圖用）；用完 release */
  url(rel: string): Promise<{ url: string; release(): void }>;
}

/**
 * 白板上用到一支影片的一處：匯出的 md 的第幾行、第幾個字（0 起算）、換成的文字、說明（已跳脫）、截圖。
 * kind：沒有是影片本身（失敗時換成「🎬 說明（影片沒有匯出：原因）」）；link 是連到影片的連結，text 是整個連結、
 * label 是連結文字（失敗時換成「連結文字（影片沒有匯出：原因）」，Q84）；linkTail 是連結文字跨行、只記得網址那一段的連結；
 * inner 是寫在連結文字裡的影片（匯出成純文字「🎬 說明」，不另外加連結，Q88）：outerSame 表示外層連結連到同一支影片，
 * 失敗時由外層連結寫原因（只寫一次）。
 * pipes：在表格的儲存格裡（換上去的說明要把「|」寫成 \|）。
 */
export interface VideoUse {
  line: number;
  col: number;
  text: string;
  label: string;
  shot?: string;
  kind?: "link" | "linkTail" | "inner";
  outerSame?: boolean;
  pipes?: boolean;
}

/** 表格的儲存格裡：還沒跳脫的「|」寫成 \|（不然會把表格切開；Q83） */
export function escapePipes(text: string): string {
  return text.replace(/(?<!\\)\|/g, "\\|");
}

/**
 * 寫進 Markdown 連結的網址：會讓連結提早結束或斷掉的字元編碼回去（括號、空白、< >；Q90）。
 * 匯出時網址先解碼過（%29 → )），瀏覽器的網址格式也不會把括號編碼回去。
 */
export function linkUrl(url: string): string {
  return linkSafeUrl(url);
}

/**
 * 本機影片的網址有沒有寫時間（#t=開始,結束）：和白板讀時間（videoRefOf → parseTimeRange）同一個規則（Q103）。
 * 0 也算（#t=0 是指定從頭播；Q96）；空白的 #t=（Q102），或只要一端無效（#t=10,invalid）整段都不算。
 */
function hasLocalTime(target: string): boolean {
  const at = target.indexOf("#");
  return at >= 0 && hasTimeRange(target.slice(at + 1));
}

/** 兩個網址是不是同一個：先整理成瀏覽器的標準寫法（空白 → %20 等）再比；不是網址的照字串比（Q99） */
function sameUrl(a: string, b: string): boolean {
  const canon = (u: string) => {
    try {
      return new URL(u).href;
    } catch {
      return u;
    }
  };
  return canon(a) === canon(b);
}

/** 相對路徑的標準寫法：去掉開頭與中間的 ./（Q85） */
function tidyPath(p: string): string {
  return p.replace(/^(?:\.\/)+/, "").replace(/\/(?:\.\/)+/g, "/");
}

/** 匯出時要複製的影片：from 相對於這一刷的資料夾，to 相對於匯出的 md 所在的資料夾（含 assets 資料夾） */
export interface ExportVideo {
  from: string;
  to: string;
  /**
   * 白板上用到這支影片的地方。複製失敗時只把記下的那個位置換成說明
   * （同一行的其他內容，例如引文的「> 」、清單符號、內容相同的範例，照留；Q74）。
   */
  uses: VideoUse[];
}

export interface ExportFile {
  path: string;
  data: Uint8Array | string;
}

const BLOCK_LABEL: Record<string, string> = { mermaid: "工具圖", smiles: "結構式", reaction: "反應式" };

/** 影片在匯出檔裡的說明文字：說明（0:30–0:45） */
function videoLabel(ref: VideoRef): string {
  const range = rangeText(ref.start, ref.end);
  const name = ref.caption.trim() || (ref.online ? "線上影片" : ref.src.split("/").pop() ?? "影片");
  return `${name}${range ? `（${range}）` : ""}`;
}

/** Obsidian 的 [[連結]] 不能用的字元（#、^ 是標題與區塊的參照，| 是別名，[ ] 會讓連結斷掉）換成空白 */
export function wikiSafe(name: string): string {
  return name.replace(/[[\]#^|]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Obsidian 格式的本機路徑：加上 ./，明確指向筆記旁的資料夾。
 * 不加的話 Obsidian 依整個 Vault 找檔案，Vault 根目錄有同名的檔案時會播錯、開錯（Obsidian 1.15.1 實測）。
 */
export function obsidianPath(rel: string): string {
  return rel.startsWith("./") ? rel : `./${rel}`;
}

/**
 * Obsidian 格式、用 <…> 包起來的本機路徑（不編碼，好讀）：以 ./ 開頭；tail 是 #page=3 這類網址片段。
 * <…> 裡的 HTML 實體會被解碼（「甲&amp;乙」變成「甲&乙」），像實體的 & 前面加反斜線；
 * 一般的 &（「A&B」）照留，不依賴每個閱讀器都支援跳脫（外部審查 P3）
 */
export function obsidianDest(rel: string, tail = ""): string {
  return `<${obsidianPath(rel).replace(/&(?=#?[0-9a-z]+;)/gi, "\\&")}${tail}>`;
}

/** Obsidian 連結的別名（顯示文字）：不能有 | 與 ] */
function wikiAlias(text: string): string {
  return text.replace(/[|[\]]/g, " ").replace(/\s+/g, " ").trim();
}

/** 匯出的 PDF 檔名：<原本的檔名>（去掉不能用的字元），同名時加編號；給 Obsidian 用時也去掉 [ ] # ^ | */
function exportPdfName(name: string, used: Set<string>, obsidian = false): string {
  let base = name.replace(/\.pdf$/i, "").replace(/[\\/:*?"<>|\u0000-\u001f#%]/g, " ").replace(/\s+/g, " ").trim() || "講義";
  if (obsidian) base = wikiSafe(base) || "講義";
  let file = `${base}.pdf`;
  for (let n = 2; used.has(file.toLowerCase()); n++) file = `${base}（${n}）.pdf`;
  used.add(file.toLowerCase());
  return file;
}

/** 匯出的互動網頁檔名：<圖說>.html（去掉不能用的字元），同名時加編號；給 Obsidian 用時也去掉 [ ] # ^ | */
function exportInteractiveName(name: string, used: Set<string>, obsidian = false): string {
  let base = name.replace(/\.html?$/i, "").replace(/[\\/:*?"<>|\u0000-\u001f#%]/g, " ").replace(/\s+/g, " ").trim() || "互動模擬";
  if (obsidian) base = wikiSafe(base) || "互動模擬";
  let file = `${base}.html`;
  for (let n = 2; used.has(file.toLowerCase()); n++) file = `${base}（${n}）.html`;
  used.add(file.toLowerCase());
  return file;
}

/** 沒有預覽圖時的卡片（SVG）：寫著圖說 */
export function interactiveCardSvg(caption: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const text = [...caption].slice(0, 30).join("");
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="240" viewBox="0 0 640 240">',
    '<rect x="1" y="1" width="638" height="238" rx="14" fill="#f4f7fd" stroke="#bfd1f0" stroke-width="2"/>',
    `<text x="320" y="112" text-anchor="middle" font-family="Noto Sans TC, Microsoft JhengHei, sans-serif" font-size="28" font-weight="700" fill="#183970">${esc(text)}</text>`,
    '<text x="320" y="160" text-anchor="middle" font-family="Noto Sans TC, Microsoft JhengHei, sans-serif" font-size="18" fill="#546072">互動模擬：用瀏覽器開啟</text>',
    "</svg>",
  ].join("");
}

/** 匯出的影片檔名：原本的檔名（去掉不能用的字元），同名時加編號；給 Obsidian 用時也去掉 [ ] ^ */
function exportVideoName(src: string, used: Set<string>, obsidian = false): string {
  const file = src.split("/").pop() ?? "video.mp4";
  const ext = /\.([a-z0-9]+)$/i.exec(file)?.[1] ?? "mp4";
  let base = file.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|\u0000-\u001f#%]/g, " ").trim() || "video";
  if (obsidian) base = wikiSafe(base) || "video";
  let name = `${base}.${ext}`;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}（${n}）.${ext}`;
  used.add(name.toLowerCase());
  return name;
}

/**
 * 白板的 Markdown → 匯出的 md 與圖檔；videos 是要另外複製的影片檔（大檔，不放進 files），
 * missing 是白板上用到、但匯出前就找不到的本機影片；unconverted 是對不回原文、沒有轉換的影片、圖檔與連結（都在完成時列出來）。
 * 程式碼區塊（工具圖、結構式、反應式以外）的內容原樣保留：裡面的圖片、影片語法只是範例，不轉換。
 * 哪裡是圖片、連結，由 markdown-it 記下的確切位置決定（markdownSpans；Q79、Q80），只換那幾個位置。
 */
export async function transformNote(
  markdown: string,
  figures: Record<string, string>,
  r: ExportRenderer,
  media?: ExportMedia,
  opts: { obsidian?: boolean; pdfNames?: Record<string, string>; assets?: string } = {},
): Promise<{ text: string; files: ExportFile[]; videos: ExportVideo[]; pdfs: Array<{ from: string; to: string }>; missing: string[]; unconverted: string[]; taken: Set<string> }> {
  const obsidian = !!opts.obsidian;
  /** 放進 assets 資料夾（沒給時就是 md 旁邊）：回傳相對於 md 的路徑 */
  const put = (name: string) => (opts.assets ? `${opts.assets}/${name}` : name);
  /** assets 裡已經用掉的檔名（小寫）：照原本名稱的影片、PDF、網頁撞名時加編號；呼叫端放對話附件時也照這份避開 */
  const taken = new Set<string>();
  /**
   * 筆記裡顯示的本機圖片（圖檔、工具圖、預覽圖、影片截圖）：標準寫法編碼會讓連結斷掉的字元（linkPath）；
   * 給 Obsidian 用時加上 ./（指向筆記旁的資料夾，不加的話 Vault 根目錄有同名檔案時會顯示錯圖；審查第 2 輪），
   * 路徑不編碼、用 <…> 包起來（assets 資料夾的名稱有空白）
   */
  const imgDest = (rel: string) => (obsidian ? obsidianDest(rel) : linkPath(rel));
  // 換行統一成 LF（和 markdown-it 一樣；CRLF 的原文位置才對得上，Q87）
  markdown = normalizeNewlines(markdown);
  const files: ExportFile[] = [];
  const videos: ExportVideo[] = [];
  const missing: string[] = [];
  const unconverted: string[] = [];
  const out: string[] = [];
  const lines = markdown.split("\n");
  let block = 0;
  let videoNo = 0;
  const done = new Map<string, string>();
  const videoTarget = new Map<string, string | null>();
  /** 白板上用到的 PDF（SPEC §11.5）：這一刷資料夾裡的路徑 → 匯出後的 <檔名>（找不到是 null） */
  const pdfs: Array<{ from: string; to: string }> = [];
  const pdfTarget = new Map<string, string | null>();
  const pdfTargetOf = async (path: string, name?: string): Promise<string | null> => {
    let target = pdfTarget.get(path);
    if (target === undefined) {
      target = media && (await media.exists(path).catch(() => false)) ? put(exportPdfName(opts.pdfNames?.[path] ?? name ?? path.split("/").pop() ?? "講義.pdf", taken, obsidian)) : null;
      pdfTarget.set(path, target);
      if (target) pdfs.push({ from: path, to: target });
      else if (!missing.includes(path)) missing.push(path);
    }
    return target;
  };
  /** 連到匯出後 PDF 某一頁的網址（給 Obsidian 用時不編碼、用 <…> 包起來） */
  const pdfLinkTail = (to: string, page?: number) => {
    const hash = page ? `#page=${page}` : "";
    return obsidian ? `](${obsidianDest(to, hash)})` : `](${linkPath(to)}${hash})`;
  };
  /** 白板裡的互動網頁（SPEC §9.3）：這一刷的路徑 → 匯出後的 <圖說>.html（找不到、讀不到是 null） */
  const interactiveTarget = new Map<string, string | null>();
  let interactiveNo = 0;
  const interactiveOut = async (path: string, name: string): Promise<string | null> => {
    let target = interactiveTarget.get(path);
    if (target === undefined) {
      target = null;
      if (media?.bytes && (await media.exists(path).catch(() => false))) {
        try {
          const html = new TextDecoder().decode(await media.bytes(path));
          const page = r.interactivePage ? await r.interactivePage(html) : html;
          target = put(exportInteractiveName(name, taken, obsidian));
          files.push({ path: target, data: page });
        } catch {
          target = null;
        }
      }
      interactiveTarget.set(path, target);
      if (!target && !missing.includes(path)) missing.push(path);
    }
    return target;
  };
  /** 連到匯出後的互動網頁（帶起始值；給 Obsidian 用時不編碼、用 <…> 包起來） */
  const interactiveHref = (to: string, key: string) => (obsidian ? obsidianDest(to, key ? `#${key}` : "") : `${linkPath(to)}${key ? `#${key}` : ""}`);
  /** 預覽圖：網頁旁邊的 .preview.svg 轉成 PNG；沒有時用寫著圖說的卡片 */
  const interactivePoster = async (path: string, caption: string): Promise<string> => {
    let svg: string | null = null;
    const pre = previewPathOf(path);
    if (media?.bytes && (await media.exists(pre).catch(() => false))) {
      try {
        const text = new TextDecoder().decode(await media.bytes(pre));
        if (/<svg[\s>]/i.test(text)) svg = text;
      } catch {
        svg = null;
      }
    }
    return addImage(`interactive-${++interactiveNo}`, svg ?? interactiveCardSvg(caption));
  };

  /** App 產生的檔案（檔名是 App 定的，不會彼此撞名）：記進 taken，回傳相對於 md 的路徑 */
  const generated = (name: string, data: Uint8Array | string): string => {
    taken.add(name.toLowerCase());
    files.push({ path: put(name), data });
    return put(name);
  };
  const addImage = async (base: string, svg: string): Promise<string> => {
    const png = await r.svgToPng(svg);
    return png ? generated(`${base}.png`, png) : generated(`${base}.svg`, svg);
  };

  /** 這一刷的圖檔（路徑原樣或解碼後的寫法）；不是的回傳 null */
  const figurePath = (raw: string, decoded: string): string | null =>
    [raw, decoded, tidyPath(raw), tidyPath(decoded)].find((p) => figures[p] !== undefined) ?? null;
  /**
   * 匯出一張圖檔（只匯出一次）：回傳顯示用的 x.png 與原始 SVG x.svg（同名、副檔名不同，放在一起）。
   * 顯示用的本來就是 SVG 時（動畫、PNG 畫不出來）只放原始 SVG 一份，筆記直接顯示它（metadata 不影響顯示）
   */
  const exportFigure = async (path: string): Promise<{ shown: string; source: string }> => {
    const svg = figures[path];
    const base = path.replace(/^figures\//, "").replace(/\.svg$/i, "");
    const source = put(`${base}.svg`);
    let shown = done.get(path);
    if (!shown) {
      // 動畫（SPEC §11.3）：保留 SVG（Obsidian、瀏覽器裡會自己播放），轉成 PNG 就不會動了
      const png = isAnimatedFigure(svg) ? null : await r.svgToPng(stripFigureMeta(svg));
      shown = png ? generated(`${base}.png`, png) : source;
      generated(`${base}.svg`, svg);
      done.set(path, shown);
    }
    return { shown, source };
  };
  /**
   * 有旁白的動畫（SPEC §11.6）：旁白稿（一行一句，對話加角色名）；聲音都存好時再附一個合成好的旁白音檔（照播放時的時間）
   * 與字幕檔（.vtt）。音檔不會和動畫自動同步。沒有旁白回傳 null
   */
  const narrationOut = async (path: string): Promise<string | null> => {
    const n = figureNarration(figures[path]);
    if (!n) return null;
    const base = path.replace(/^figures\//, "").replace(/\.svg$/i, "");
    const script = ["> **🔊 旁白**", ...n.lines.map((l) => `> - ${escapeLinkText(captionText(l))}`)].join("\n");
    const keys = n.audio?.engine === "api" ? n.audio.lines.map((l) => l.key) : [];
    if (!keys.length || keys.some((k) => !k) || !media?.bytes) return script;
    const store: VoiceStore = {
      read: async (name) => ((await media.exists(`voice/${name}`).catch(() => false)) ? media.bytes!(`voice/${name}`) : null),
      write: async () => undefined,
      list: async () => [],
      remove: async () => undefined,
    };
    const loaded = await Promise.all(keys.map((k) => loadLine(store, k!)));
    if (loaded.some((x) => !x)) return script;
    const built = buildNarration(
      n.lines,
      loaded.map((x) => ({ pcm: x!.pcm, chars: x!.words.chars })),
    );
    const wav = generated(`${base}-narration.wav`, pcmToWavFile(mixTrack(built.clips)));
    const vtt = generated(`${base}-narration.vtt`, narrationVtt(n.lines, built.plan.lines));
    const audio = obsidian ? `![[${obsidianPath(wav)}]]\n[字幕](${obsidianDest(vtt)})` : `🔊 [旁白音檔](${linkPath(wav)})（[字幕](${linkPath(vtt)})）`;
    return `${audio}（不會和動畫自動同步，按播放跟著看）\n\n${script}`;
  };
  /** 這一刷的一支本機影片匯出後的位置（第一次用到時決定、排進要複製的清單）；找不到回傳 null */
  const videoTargetOf = async (src: string): Promise<string | null> => {
    let target = videoTarget.get(src);
    if (target === undefined) {
      target = media && (await media.exists(src).catch(() => false)) ? put(exportVideoName(src, taken, obsidian)) : null;
      videoTarget.set(src, target);
      if (target) videos.push({ from: src, to: target, uses: [] });
    }
    if (!target && !missing.includes(src)) missing.push(src);
    return target;
  };

  /** 白板上的一段影片 → 匯出檔裡的文字（截圖連到影片檔、文字連結，或「影片檔不見了」）；本機影片另外記下用到的地方 */
  const videoOut = async (video: VideoRef, inner?: { outerSame: boolean }): Promise<{ text: string; use?: VideoUse }> => {
    const label = escapeLinkText(videoLabel(video));
    // 寫在連結文字裡的影片：連結裡不能再放連結（外層連結會壞掉），所以只寫「🎬 說明」，外層連結照常有效（Q88）
    if (video.online) return { text: inner ? `🎬 ${label}` : `[🎬 ${label}](${linkUrl(onlineOpen(video).url)})` };
    const target = await videoTargetOf(video.src);
    if (!target) return { text: `🎬 ${label}（影片檔不見了：${escapeLinkText(video.src)}）` };
    if (inner) {
      const use: VideoUse = { line: 0, col: 0, text: `🎬 ${label}`, label, kind: "inner", outerSame: inner.outerSame };
      videos.find((v) => v.from === video.src)!.uses.push(use);
      return { text: use.text, use };
    }
    if (obsidian) {
      // Obsidian 的嵌入：直接播放（不截圖）；不支援起訖時間，寫在後面
      const range = rangeText(video.start, video.end);
      const cap = video.caption.trim();
      const use: VideoUse = { line: 0, col: 0, text: "", label };
      use.text = `![[${obsidianPath(target)}]]${cap ? ` 🎬 ${escapeLinkText(cap)}` : ""}${range ? `（只播 ${range}）` : ""}`;
      videos.find((v) => v.from === video.src)!.uses.push(use);
      return { text: use.text, use };
    }
    const href = `${linkPath(target)}${video.start || video.end ? `#t=${video.start ?? 0}${video.end ? `,${video.end}` : ""}` : ""}`;
    let png: Uint8Array | null = null;
    if (r.videoFrame && media) {
      const m = await media.url(video.src).catch(() => null);
      try {
        png = m ? await r.videoFrame(m.url, video.start).catch(() => null) : null;
      } finally {
        m?.release();
      }
    }
    const use: VideoUse = { line: 0, col: 0, text: "", label };
    videos.find((v) => v.from === video.src)!.uses.push(use);
    if (png) {
      use.shot = generated(`video-${++videoNo}.png`, png);
      use.text = `[![🎬 ${label}](${imgDest(use.shot)})](${href})`;
    } else use.text = `[🎬 ${label}](${href})`;
    return { text: use.text, use };
  };

  /** 一個圖片或連結要換成什麼（不用換回傳 null；對不回原文時記進 unconverted） */
  /** after：接在這一行後面的一行（PDF 頁面圖片下面的原頁連結） */
  const replacementOf = async (sp: MarkdownSpan): Promise<{ text: string; use?: VideoUse; after?: string } | null> => {
    if (sp.kind === "autolink") return null;
    // 連結和白板一樣：AI 讀檔用的 /this/… 當成這一刷的檔案（SPEC §9.4；外部審查 P2：原本照留原路徑、漏掉檔案）
    const rawSrc = sp.kind === "image" ? String(sp.token.attrGet("src") ?? "") : boardLinkPath(String(sp.token.attrGet("href") ?? ""));
    const target = linkTextOf(rawSrc);
    const title = String(sp.token.attrGet("title") ?? "");
    if (sp.kind === "image") {
      // 白板裡的互動網頁（SPEC §9.3）：預覽圖連到匯出的網頁
      const iref = parseInteractiveRef(target);
      if (iref) {
        if (sp.line < 0) {
          unconverted.push(`第 ${sp.blockLine + 1} 行附近的互動網頁 ${iref.path.split("/").pop()} 沒有轉換（白板上的寫法匯出認不出來）`);
          return null;
        }
        const caption = sp.token.content.trim() || "互動模擬";
        const label = escapeLinkText(caption);
        const to = await interactiveOut(iref.path, caption);
        if (!to) return { text: `🧪 ${label}（互動網頁不見了：${escapeLinkText(iref.path)}）` };
        if (sp.parentLink) return { text: `🧪 ${label}` };
        const href = interactiveHref(to, iref.paramsKey);
        const shot = imgDest(await interactivePoster(iref.path, caption));
        const whole = lines[sp.line]?.trim() === lines[sp.line]?.slice(sp.from, sp.to).trim();
        return { text: `[![🧪 ${label}](${shot})](${href})`, ...(whole && !sp.inTable ? { after: `🧪 [開啟互動模擬：${label}](${href})（用瀏覽器開啟）` } : {}) };
      }
      const video = videoRefOf(target, title || null, sp.token.content);
      const fig = video ? null : figurePath(rawSrc, target);
      if (!video && !fig) return null;
      if (sp.line < 0) {
        const name = video ? (video.online ? video.src : video.src.split("/").pop()) : fig!.split("/").pop();
        unconverted.push(`第 ${sp.blockLine + 1} 行附近的${video ? "影片" : "圖檔"} ${name} 沒有轉換（白板上的寫法匯出認不出來）`);
        return null;
      }
      if (video) {
        if (!sp.parentLink) return videoOut(video);
        // 外層連結連到同一支本機影片：失敗時由外層寫原因
        const outer = spanOf.get(sp.parentLink);
        const outerVideo = videoRefOf(linkTextOf(String(sp.parentLink.attrGet("href") ?? "")), null, "");
        return videoOut(video, { outerSame: !!outer && outer.line >= 0 && !!outerVideo && !outerVideo.online && outerVideo.src === video.src });
      }
      const shown = `![${sp.token.content}](${imgDest((await exportFigure(fig!)).shown)})`; // 說明照原文（token.content 是原本的寫法）
      const meta = readFigureMeta(figures[fig!]);
      const from = meta?.origin === "page" && meta.from?.kind === "pdf" ? meta.from : null;
      const whole = lines[sp.line]?.trim() === lines[sp.line]?.slice(sp.from, sp.to).trim();
      // 有旁白的動畫（SPEC §11.6）：自成一行時，下面附旁白音檔、字幕檔與旁白稿
      if (whole && !sp.inTable) {
        const narration = await narrationOut(fig!);
        if (narration) return { text: shown, after: narration };
      }
      if (from && whole && !sp.inTable) {
        const to = await pdfTargetOf(from.path, from.name);
        if (to) {
          const name = escapeLinkText(opts.pdfNames?.[from.path] ?? from.name ?? to.split("/").pop() ?? "講義.pdf");
          return { text: shown, after: `[📄 ${name}${from.page ? ` 第 ${from.page} 頁` : ""}${pdfLinkTail(to, from.page)}` };
        }
      }
      return { text: shown };
    }
    // 連結：連到白板裡的互動網頁（SPEC §9.3）→ 匯出後的 <檔名>.html（帶起始值）；只換網址那一段
    const ilink = parseInteractiveRef(target);
    if (ilink) {
      if (sp.line < 0) {
        unconverted.push(`第 ${sp.blockLine + 1} 行附近連到互動網頁 ${ilink.path.split("/").pop()} 的連結沒有改（白板上的寫法匯出認不出來）`);
        return null;
      }
      const name = (ilink.path.split("/").pop() ?? "互動模擬").replace(/\.html?$/i, "").replace(/-[a-z0-9]{4}$/, "");
      const to = await interactiveOut(ilink.path, name);
      return to ? { text: `](${interactiveHref(to, ilink.paramsKey)}${title ? ` "${title.replace(/(["\\])/g, "\\$1")}"` : ""})` } : null;
    }
    // 連結：連到這一刷的 PDF（SPEC §11.5）→ 匯出後的 <檔名>（帶頁碼）；只換網址那一段（標籤照留）
    const pdf = parsePdfHref(rawSrc) ?? parsePdfHref(target);
    if (pdf) {
      if (sp.line < 0) {
        unconverted.push(`第 ${sp.blockLine + 1} 行附近連到 PDF ${pdf.path.split("/").pop()} 的連結沒有改（白板上的寫法匯出認不出來）`);
        return null;
      }
      const to = await pdfTargetOf(pdf.path);
      return to ? { text: pdfLinkTail(to, pdf.page) } : null;
    }
    // 連結：連到這一刷的圖檔、本機影片時，改成匯出後的檔案（Q78）；只換網址那一段（標籤照留）
    const fig = figurePath(rawSrc, target);
    let local = fig ? null : videoRefOf(target, null, "");
    const tail = (href: string) => `](${linkUrl(href)}${title ? ` "${title.replace(/(["\\])/g, "\\$1")}"` : ""})`;
    /**
     * 外層連到同一支影片、自己沒寫時間：用連結文字裡那支影片的起訖（顯示的範圍和連結一致；Q92）。
     * 寫了時間就照它的，就算是 0（#t=0、?t=0 是指定從頭播；Q96）。
     */
    const innerRange = (own: VideoRef): VideoRef | undefined =>
      (innerOf.get(sp.token) ?? [])
        .map((im) => videoRefOf(linkTextOf(String(im.token.attrGet("src") ?? "")), String(im.token.attrGet("title") ?? "") || null, im.token.content))
        .find((v): v is VideoRef => !!v && v.online === own.online && sameUrl(v.src, own.src) && !!(v.start || v.end));
    if (local && !local.online && !hasLocalTime(target)) {
      const inner = innerRange(local);
      if (inner) local = { ...local, start: inner.start, end: inner.end };
    }
    if (local?.online) {
      // 線上影片（Q96）：網址自己沒有時間（拿掉時間後和原本一樣）才帶上裡面那支的起訖；其他情況連結照原樣
      // 外層有沒有自己的時間：直接看網址裡的時間參數（和拿掉時間的 splitOwnRange 同一套規則；只有 #intro 不算；Q101）
      const inner = !hasOwnTime(target) && sp.line >= 0 ? innerRange(local) : undefined;
      return inner ? { text: tail(onlineOpen(inner).url) } : null;
    }
    if (!fig && !local) return null;
    if (sp.line < 0) {
      unconverted.push(`第 ${sp.blockLine + 1} 行附近連到${fig ? "圖檔" : "影片"} ${(fig ?? local!.src).split("/").pop()} 的連結沒有改（白板上的寫法匯出認不出來）`);
      return null;
    }
    if (fig) {
      const source = (await exportFigure(fig)).source;
      return { text: obsidian ? `](${obsidianDest(source)}${title ? ` "${title.replace(/(["\\])/g, "\\$1")}"` : ""})` : tail(linkPath(source)) };
    }
    const to = await videoTargetOf(local!.src);
    if (!to) return null; // 影片檔不見了：連結照留，完成時列出來
    // 連到影片的連結也記下用到的地方：複製失敗時換成文字說明（Q84）
    const use: VideoUse = { line: 0, col: 0, text: "", label: "", kind: sp.linkStart >= 0 ? "link" : "linkTail" };
    videos.find((v) => v.from === local!.src)!.uses.push(use);
    // 給 Obsidian 用：路徑不編碼（好讀）、用 <…> 包起來、以 ./ 開頭（指向筆記旁的資料夾）；Obsidian 不支援 #t=，不帶時間
    if (obsidian) return { text: `](${obsidianDest(to)}${title ? ` "${title.replace(/(["\\])/g, "\\$1")}"` : ""})`, use };
    return { text: tail(`${linkPath(to)}${local!.start || local!.end ? `#t=${local!.start ?? 0}${local!.end ? `,${local!.end}` : ""}` : ""}`), use };
  };

  // 哪幾行是程式碼：和白板顯示時同一個 markdown-it 判斷（``` 後面帶屬性、~~~、縮排程式碼、引文與列表裡的程式碼；Q62）
  const codeAt = new Map(codeBlocks(lines).map((b) => [b.start, b]));
  // 每一行要換的地方（markdown-it 記下的確切位置）
  const spansAt = new Map<number, MarkdownSpan[]>();
  const allSpans = markdownSpans(markdown);
  const spanOf = new Map(allSpans.map((sp) => [sp.token, sp]));
  /** 連結文字裡的圖片（外層 link_open → 裡面的圖片） */
  const innerOf = new Map<MarkdownSpan["token"], MarkdownSpan[]>();
  for (const sp of allSpans) if (sp.kind === "image" && sp.parentLink) innerOf.set(sp.parentLink, [...(innerOf.get(sp.parentLink) ?? []), sp]);
  for (const sp of allSpans) {
    if (sp.line < 0) {
      await replacementOf(sp); // 只記進 unconverted
      continue;
    }
    spansAt.set(sp.line, [...(spansAt.get(sp.line) ?? []), sp]);
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // 程式碼區塊：先判斷（區塊裡的 ![…](…) 是範例，不是白板上的圖或影片）
    const code = codeAt.get(i);
    if (code) {
      const lang = code.lang;
      // 工具圖、結構式、反應式畫成圖片；其他程式碼（以及沒有結尾、一路到檔案結尾的）原樣保留
      if ((lang === "mermaid" || lang === "smiles" || lang === "reaction") && !code.runsToEnd) {
        block++;
        const base = `block-${block}`;
        const svg = await r.blockSvg(lang, code.content);
        const source = generated(`${base}.${lang}`, code.content);
        if (svg) {
          const target = await addImage(base, svg);
          // 在引文、列表裡的區塊：圖片留在原本的位置（第二行的列表符號換成空白，不會多出一個項目）
          const prefix = /^(.*?)(`{3,}|~{3,})/.exec(line)?.[1] ?? "";
          const cont = prefix.replace(/[^>\s]/g, " ");
          out.push(`${prefix}![${BLOCK_LABEL[lang]}](${imgDest(target)})`, `${cont}<!-- ${BLOCK_LABEL[lang]}的原始碼：${source} -->`);
        } else out.push(...lines.slice(code.start, code.end)); // 畫不出來：保留原始碼區塊
      } else out.push(...lines.slice(code.start, code.end));
      i = code.end - 1;
      continue;
    }
    // 白板上的影片、圖檔與連到它們的連結：不在程式碼裡的都算（引文、清單、表格、句子中間、參照式），原地換掉
    let result = "";
    let last = 0;
    const after: string[] = [];
    const applied: Array<{ from: number; to: number; len: number }> = [];
    /** 原文這一行的第幾個字，在換過之後的 md 那一行是第幾個字 */
    const outCol = (col: number) => applied.reduce((c, a) => (a.to <= col ? c + a.len - (a.to - a.from) : c), col);
    for (const sp of (spansAt.get(i) ?? []).sort((x, y) => x.from - y.from)) {
      if (sp.from < last) continue;
      const piece = await replacementOf(sp);
      if (!piece) continue;
      if (piece.after) after.push(piece.after);
      // 表格的儲存格裡：換上去的文字把「|」寫成 \|（Q83）
      const text = sp.inTable ? escapePipes(piece.text) : piece.text;
      result += line.slice(last, sp.from);
      const at = result.length;
      result += text;
      // 記下確切的位置（第幾行、第幾個字）：複製失敗時換的就是這一處（Q74）
      if (piece.use) {
        const use = piece.use;
        use.line = out.length;
        if (sp.inTable) use.pipes = true;
        if (use.kind === "link") {
          // 整個連結：從「[」到網址結尾（連結文字裡換過的圖片也算在內）
          use.col = outCol(sp.linkStart);
          use.text = result.slice(use.col);
          use.label = result.slice(use.col + 1, at);
        } else {
          use.col = at;
          use.text = text;
        }
      }
      applied.push({ from: sp.from, to: sp.to, len: text.length });
      last = sp.to;
    }
    out.push(result + line.slice(last));
    // PDF 頁面圖片下面的原頁連結、動畫的旁白：另起一行（同一行的影片位置已經記好，後面的行號照實際的算；
    // 旁白有好幾行，拆成一行一個，之後影片的行號才對得上）
    if (after.length) out.push("", ...after.flatMap((a) => a.split("\n")));
  }
  return { text: out.join("\n"), files, videos, pdfs, missing, unconverted, taken };
}

const MODE_NAME: Record<string, string> = {
  chat: "提問",
  hint: "提示",
  step: "寫一步",
  reveal: "看詳解",
  teach: "教我下一段",
  feynman: "挑毛病",
  assess: "評分",
  review: "紅筆批改",
  quiz: "考考我",
};

/**
 * 相對路徑 → Markdown 連結網址：只編碼會讓連結斷掉或被誤讀的字元，中文照原字（好讀；SPEC §14.2，2026-12-02）。
 * - 空白、控制字元：連結網址不能有。
 * - # 和 ?：「Homework #1.txt」的 #1.txt 會被當成頁內錨點；% 會被當成編碼的開頭。
 * - 括號：連結網址遇到不成對的 ) 就結束（「1) Homework.txt」會被截斷）；< > [ ] \ " ` & { } | ^ 也會被 Markdown 誤讀。
 * - $：有的軟體先抓行內數學式，兩個 $ 之間會被當成公式（子 agent 複查 F6）。
 */
export function linkPath(rel: string): string {
  const enc = (c: string) => (c.charCodeAt(0) < 128 ? `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}` : encodeURIComponent(c));
  return rel
    .split("/")
    .map((seg) => seg.replace(/[\s%#?()<>[\]\\"`&{}|^$\u0000-\u001f\u007f]/g, enc))
    .join("/");
}

/**
 * 檔名當成連結文字：會改變行內格式的字元都用反斜線跳脫（CommonMark 允許跳脫任何 ASCII 標點）。
 * 方括號不跳脫連結會斷；* _ ~ 會變成強調或刪除線；` 會變成程式碼；$ 會被當成數學式；< > & 會被當成 HTML。
 */
export function escapeLinkText(text: string): string {
  return text.replace(/[\\[\]`*_~$<>&]/g, (c) => `\\${c}`);
}

/**
 * 完整版：這一刷的 AI 對話。links：附件 id → 相對於 md 的路徑（assets 資料夾裡）。analysis：評分紀錄的檔名。
 * 給 Obsidian 用：圖片 ![[./第 1 刷.assets/x.png]]、其他附件 [[./第 1 刷.assets/x.pdf|名稱]]（路徑不編碼，以 ./ 開頭指向筆記旁的資料夾）
 */
export function chatMarkdown(title: string, chat: ChatMessage[], links: Map<string, string> = new Map(), opts: { obsidian?: boolean; analysis?: string } = {}): string {
  const parts = [`# ${title}：AI 對話`, ""];
  if (!chat.length) parts.push("（沒有對話）");
  for (const m of chat) {
    const time = new Date(m.time).toLocaleString();
    if (m.role === "user") {
      parts.push(`## 🧑 學生${m.quiz ? "（口試回答）" : m.mode && m.mode !== "chat" ? `（${MODE_NAME[m.mode] ?? m.mode}）` : ""}　${time}`, "", m.text, "");
      for (const a of m.attachments ?? []) {
        const href = links.get(a.id);
        const label = escapeLinkText(a.sketch ? `手寫草稿（${a.name}）` : a.name);
        const name = a.sketch ? `手寫草稿（${a.name}）` : a.name;
        const linked = opts.obsidian
          ? a.kind === "image"
            ? `![[${obsidianPath(href ?? "")}]]`
            : `📎 [[${obsidianPath(href ?? "")}|${wikiAlias(name) || "附件"}]]`
          : a.kind === "image"
            ? `![${label}](${linkPath(href ?? "")})`
            : `📎 [${label}](${linkPath(href ?? "")})`;
        parts.push(href ? linked : `📎 ${label}（檔案不見了）`, "");
      }
      // 互動模擬的紀錄（SPEC §9.3）：和送給 AI 的一樣，每一筆一行（引文：不會被當成筆記的標題、清單）
      if (m.simLog?.items.length) parts.push(...simLogForAi(m.simLog).split("\n").map((l) => `> ${escapeLinkText(l)}`), "");
    }
    else if (m.quiz) parts.push(`## 🙋 口試官　${time}`, "", m.text, "");
    else if (m.assessment) parts.push(`## 📝 評分　${time}`, "", `${m.assessment.score}／10（詳見${opts.analysis ? `「${escapeLinkText(opts.analysis)}」` : "評分紀錄"}）`, "");
    else parts.push(`## 🤖 AI 家教　${time}`, "", m.text, "");
  }
  return parts.join("\n");
}

/** 完整版：這一刷的評分紀錄。 */
export function analysisMarkdown(title: string, records: AssessmentRecord[]): string {
  const parts = [`# ${title}：學習成效分析`, ""];
  if (!records.length) return [...parts, "（還沒有評分）", ""].join("\n");
  for (const r of records) {
    parts.push(`## ${new Date(r.time).toLocaleString()}：${r.score}／10`, "", "| 項目 | 分數 | 判斷 | 說明 |", "|---|---|---|---|");
    for (const b of r.breakdown) parts.push(`| ${b.label} | ${b.score}／${b.max} | ${b.by === "program" ? "程式" : "AI"} | ${(b.note ?? "").replace(/\|/g, "／")}${b.lines?.length ? `（第 ${b.lines.join("、")} 行）` : ""} |`);
    const list = (t: string, xs: string[]) => (xs.length ? [`**${t}**`, "", ...xs.map((x) => `- ${x}`), ""] : []);
    parts.push("", ...list("做得好的地方", r.strengths), ...list("待加強", r.weaknesses), ...list("下一步建議", r.suggestions), `模型：${r.model}`, "");
  }
  return parts.join("\n");
}
