/**
 * 附件交給 AI 的方式（SPEC §12.6、§12.8）：
 *
 * - 送出的那一輪：圖片直接附在訊息裡；短文件（約 6000 字以內）整份附上，長文件只附目錄（附 start_line）。
 * - 附件掛在虛擬檔案系統的 /this/attachments/（總導師另有各刷的附件）：read 讀文件轉好的文字，
 *   view 看圖片、PDF 某一頁、Word 內嵌的圖；insert_chat_image 把對話裡的圖片放上白板。
 */
import { joinPath, type FileStore } from "../storage/fs";
import { textLines } from "../agent/paging";
import type { VFile } from "../agent/vfs";
import { bytesToDataUrl, readAttachmentBytes, readDocText } from "./store";
import { attachmentLabel, SHORT_DOC_CHARS, type Attachment, type DocText } from "./types";

/** 每一輪的附件清單最多列幾個（最近的；SPEC §12.8） */
export const MAX_LISTED_ATTACHMENTS = 30;
/** 這個對話的附件在虛擬檔案系統裡的位置 */
export const THIS_ATTACHMENTS = "/this/attachments";

const BLANK_NOTE = "（這一頁沒有文字，可能是掃描頁；用 view 看這一頁的圖片）";

/** 第 i 段（1 起算）的內文；PDF 沒有文字的頁換成說明 */
function partBody(doc: DocText, i: number): string {
  const p = doc.parts[i - 1];
  return p.text || (doc.format === "pdf" && (doc.blankPages ?? []).includes(i) ? BLANK_NOTE : "");
}

/** 文件的全文：每一段以「### 標題」開頭（read、搜尋、語意搜尋用同一份，行號一致） */
export function docText(doc: DocText): string {
  return doc.parts.map((p, i) => `### ${p.title}\n${partBody(doc, i + 1)}`).join("\n\n");
}

/** 文件的目錄：每一段的標題、字數、從第幾行開始（docText 的行號）與開頭 */
export function outline(a: Attachment, doc: DocText, path?: string): string {
  const unit = doc.format === "pdf" ? "頁" : doc.format === "sheet" ? "個工作表" : "段";
  const blank = new Set(doc.blankPages ?? []);
  let line = 1;
  const rows = doc.parts.map((p, i) => {
    const start = line;
    line += 1 + textLines(partBody(doc, i + 1)).length + 1;
    if (doc.format === "pdf" && blank.has(i + 1)) return `${i + 1}. ${p.title}（start_line=${start}）：沒有文字，可能是掃描頁；用 view 看這一頁的圖片`;
    const head = p.text.replace(/\s+/g, " ").slice(0, 80);
    return `${i + 1}. ${p.title}（${p.text.length} 字，start_line=${start}）：${head}${p.text.length > 80 ? "…" : ""}`;
  });
  return `${a.name} 的目錄（共 ${doc.parts.length} ${unit}${path ? `；用 read path="${path}" 加上 start_line 讀` : ""}）：\n${rows.join("\n")}`;
}

/** 「3-5」「1,3,7」「2」→ 段號（1 起算）；不給 = 全部 */
export function parseRange(range: string | undefined, total: number): number[] {
  const r = (range ?? "").trim();
  if (!r) return Array.from({ length: total }, (_, i) => i + 1);
  const out = new Set<number>();
  for (const piece of r.split(/[,，、\s]+/)) {
    const m = /^(\d+)\s*[-~～到]\s*(\d+)$/.exec(piece);
    if (m) {
      const [a, b] = [Number(m[1]), Number(m[2])].sort((x, y) => x - y);
      for (let i = a; i <= Math.min(b, total); i++) if (i >= 1) out.add(i);
    } else if (/^\d+$/.test(piece)) {
      const n = Number(piece);
      if (n >= 1 && n <= total) out.add(n);
    }
  }
  return [...out].sort((x, y) => x - y);
}

/**
 * 依名稱找附件。先用虛擬檔案系統裡的檔名（同名的加了「（2）」，和 list、view 一致；也接受 /this/attachments/<檔名>），
 * 再用原始檔名（同名時用最新的）、id，最後才用部分比對。
 */
export function findAttachment(all: Attachment[], name: string): Attachment | undefined {
  const n = name.trim().replace(new RegExp(`^${THIS_ATTACHMENTS}/`), "");
  const names = attachmentFileNames(all);
  const byFile = all.find((a) => names.get(a.id) === n) ?? all.find((a) => names.get(a.id)?.toLowerCase() === n.toLowerCase());
  if (byFile) return byFile;
  for (let i = all.length - 1; i >= 0; i--) if (all[i].name === n || all[i].id === n) return all[i];
  const loose = n.toLowerCase();
  for (let i = all.length - 1; i >= 0; i--) if (all[i].name.toLowerCase().includes(loose)) return all[i];
  return undefined;
}

/**
 * 之前的訊息附了哪些檔案（給 agent 當記憶；內容需要時用工具再讀）。
 * names 是 attachmentFileNames：寫工具認得的名稱（同名的「（2）」），不是原始檔名（Q64）。
 */
export function withAttachmentNames(m: { text: string; attachments?: Attachment[] }, names?: Map<string, string>): string {
  return m.attachments?.length ? `${m.text}\n（附上：${m.attachments.map((a) => names?.get(a.id) ?? a.name).join("、")}）` : m.text;
}

/**
 * 附件在虛擬檔案系統裡的檔名：同名的依先後加「（2）」「（3）」；不分大小寫。
 * 名稱只看比它早附的附件，之後再附檔案也不會改變（對話紀錄、筆記、摘要裡寫的名稱一直有效；Q64）：
 * 已經有 lecture（2）.mp4 時，第二個 lecture.mp4 變成 lecture（3）.mp4；
 * 後附的檔案原名剛好是前面編好的名稱時，後附的再加編號（diagram（2）.png → diagram（2）（2）.png）。
 */
export function attachmentFileNames(all: Attachment[]): Map<string, string> {
  const taken = new Set<string>();
  const out = new Map<string, string>();
  for (const a of all) {
    let name = a.name;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = a.name.replace(/(\.[^.]+)?$/, (ext) => `（${n}）${ext}`);
    taken.add(name.toLowerCase());
    out.set(a.id, name);
  }
  return out;
}

/** 附件換成虛擬檔案系統的檔名（給 AI 看的文字都用這個名稱） */
function withFileName(a: Attachment, names: Map<string, string>): Attachment {
  const name = names.get(a.id);
  return name && name !== a.name ? { ...a, name } : a;
}

/**
 * 附件清單（每一輪都附上，讓 AI 知道有哪些附件可以讀）；太多時只列最近的。
 * 只列一部分附件時（例如「之前的附件」），names 要用全部附件算的（和工具認得的名稱一致；Q64）。
 */
export function attachmentList(all: Attachment[], max = MAX_LISTED_ATTACHMENTS, root = THIS_ATTACHMENTS, names = attachmentFileNames(all)): string {
  if (!all.length) return "";
  const shown = all.slice(-max);
  const rows = shown.map((a) => `- ${root}/${attachmentLabel({ ...a, name: names.get(a.id) ?? a.name })}${a.blankPages?.length ? `；第 ${a.blankPages.join("、")} 頁沒有文字` : ""}`);
  const more = all.length - shown.length;
  return [...(more > 0 ? [`（還有 ${more} 個較早的附件沒有列出；用 list 列出 ${root}，或用 search 找）`] : []), ...rows].join("\n");
}

export interface TurnAttachments {
  /** 放進這一輪訊息的文字（附件清單、這一則附上的文件內容或目錄） */
  text: string;
  /** 這一則附上的圖片 */
  images: Array<{ label: string; dataUrl: string }>;
}

/** 這一輪要給 AI 的附件內容 */
export async function turnAttachments(store: FileStore, dir: string, all: Attachment[], current: Attachment[], limit: number): Promise<TurnAttachments> {
  const images: TurnAttachments["images"] = [];
  const parts: string[] = [];
  const names = attachmentFileNames(all);
  let budget = limit;
  for (const raw of current) {
    // AI 看到的名稱一律是虛擬檔案系統的檔名（同名的「（2）」；Q66）
    const a = withFileName(raw, names);
    const path = `${THIS_ATTACHMENTS}/${a.name}`;
    if (a.kind === "image") {
      const bytes = await readAttachmentBytes(store, dir, a.path);
      images.push({ label: `學生附上的${a.sketch ? "手寫草稿" : "圖片"}：${path}`, dataUrl: bytesToDataUrl(bytes, a.mime) });
      continue;
    }
    if (a.kind === "video") {
      parts.push(`【${path}（${attachmentLabel(a)}）】學生附上的影片：用 view_video 看某一段（畫面與聲音），或用 insert_video 插入白板。`);
      continue;
    }
    const doc = await readDocText(store, dir, a);
    if (!doc) {
      parts.push(`【${path}】（讀不到轉好的文字）`);
      continue;
    }
    const full = doc.parts.map((p) => (doc.parts.length > 1 ? `### ${p.title}\n${p.text}` : p.text)).join("\n\n");
    if (full.length <= SHORT_DOC_CHARS && full.length <= budget) {
      budget -= full.length;
      const blank = doc.blankPages?.length ? `\n（第 ${doc.blankPages.join("、")} 頁沒有文字，可能是掃描頁；需要時用 view 看圖片）` : "";
      parts.push(`【${path}（${attachmentLabel(a)}），全文】\n${full}${blank}`);
    } else {
      parts.push(`【${path}（${attachmentLabel(a)}），太長只附目錄】\n${outline(a, doc, path)}`);
    }
  }
  const sections: string[] = [];
  if (parts.length) sections.push(`【學生這一則訊息附上的文件】\n${parts.join("\n\n")}`);
  if (images.length) sections.push(`（學生這一則訊息附上 ${images.length} 張圖片，見訊息後面的圖片）`);
  const others = all.filter((a) => !current.some((c) => c.id === a.id));
  if (others.length) sections.push(`【這個對話之前的附件】（文件用 read、圖片與 PDF 的頁用 view）\n${attachmentList(others, MAX_LISTED_ATTACHMENTS, THIS_ATTACHMENTS, names)}`);
  return { text: sections.join("\n\n"), images };
}

/** PDF 某一頁轉成圖片（瀏覽器用 pdf.js 畫；呼叫端提供） */
export type RenderPdfPage = (bytes: Uint8Array, page: number) => Promise<{ dataUrl: string; pages: number }>;

/**
 * 附件在虛擬檔案系統裡的檔案（root 例如 /this/attachments）：
 * 文件的內容是 docText（read、搜尋）；圖片、PDF 的頁、Word 的內嵌圖片用 view。
 */
export function attachmentFiles(store: FileStore, dir: string, all: Attachment[], root: string, opts: { renderPdfPage?: RenderPdfPage; local?: boolean } = {}): VFile[] {
  const names = attachmentFileNames(all);
  const access = attachmentAccess(store, dir, all, opts);
  return all.map((raw): VFile => {
    const a = withFileName(raw, names);
    const path = `${root}/${a.name}`;
    const view = async (o: { page?: number; image?: number }) => {
      const r = await access.view(a.id, o.page, o.image);
      return r.image ? { label: r.text, dataUrl: r.image.dataUrl } : r.text;
    };
    // 原檔（Python 資料分析用）
    const bytes = () => readAttachmentBytes(store, dir, a.path);
    // 這個對話自己的檔案：記下資料夾裡的路徑（AI 裁切的圖記下來源，SPEC §11.5）
    const local = opts.local ? { local: a.path } : {};
    if (a.kind === "image") return { path, title: attachmentLabel(a), view, bytes, ...local };
    if (a.kind === "video") return { path, title: attachmentLabel(a), video: { kind: "file", store: joinPath(dir, a.path), duration: a.duration }, ...local };
    return {
      path,
      ...local,
      title: attachmentLabel(a),
      text: async () => {
        const doc = await readDocText(store, dir, a);
        if (!doc) return "（讀不到轉好的文字）";
        const imgs = doc.images.length ? `\n\n（這份文件有 ${doc.images.length} 張內嵌圖片，文字中標成 [圖 n]；用 view 加上 image=n 看）` : "";
        return `${docText(doc)}${imgs}`;
      },
      view: a.kind === "pdf" || (a.images ?? 0) > 0 ? view : undefined,
      bytes,
      unsearchable: a.kind === "pdf" && a.blankPages?.length ? `${path} 第 ${a.blankPages.join("、")} 頁` : undefined,
    };
  });
}

/** 給 agent 工具用的附件介面（WhiteboardHost.attachments） */
export function attachmentAccess(
  store: FileStore,
  dir: string,
  all: Attachment[],
  opts: { renderPdfPage?: RenderPdfPage } = {},
) {
  const missing = (name: string) => `錯誤：沒有叫「${name}」的附件。這個對話的附件：\n${attachmentList(all) || "（沒有）"}`;
  const names = attachmentFileNames(all);
  return {
    async view(name: string, page?: number, image?: number): Promise<{ ok: boolean; text: string; image?: { label: string; dataUrl: string } }> {
      const found = findAttachment(all, name);
      if (!found) return { ok: false, text: missing(name) };
      // 回覆裡的名稱是虛擬檔案系統的檔名（AI 之後照這個名稱找，找到的是同一個；Q66）
      const a = withFileName(found, names);
      if (a.kind === "image") {
        const bytes = await readAttachmentBytes(store, dir, a.path);
        return { ok: true, text: `${a.name}（${a.sketch ? "學生的手寫草稿" : "學生附上的圖片"}）`, image: { label: a.name, dataUrl: bytesToDataUrl(bytes, a.mime) } };
      }
      if (image) {
        const doc = await readDocText(store, dir, a);
        const im = doc?.images[image - 1];
        if (!im) return { ok: false, text: `錯誤：「${a.name}」沒有第 ${image} 張內嵌圖片（共 ${doc?.images.length ?? 0} 張）。` };
        const bytes = await readAttachmentBytes(store, dir, im.path);
        return { ok: true, text: `${a.name} 的第 ${image} 張內嵌圖片`, image: { label: `${a.name} 圖 ${image}`, dataUrl: bytesToDataUrl(bytes, im.mime) } };
      }
      if (a.kind !== "pdf") return { ok: false, text: `錯誤：「${a.name}」不是 PDF，沒有固定的頁可以看。Word 只能看內嵌圖片（image 參數）；試算表的文字就是完整內容，用 read 讀。` };
      if (!opts.renderPdfPage) return { ok: false, text: "錯誤：目前不能把 PDF 轉成圖片。" };
      const p = Math.max(1, Math.round(page ?? 1));
      const bytes = await readAttachmentBytes(store, dir, a.path);
      const r = await opts.renderPdfPage(bytes, p);
      return { ok: true, text: `${a.name} 第 ${p} 頁的圖片（共 ${r.pages} 頁）`, image: { label: `${a.name} 第 ${p} 頁`, dataUrl: r.dataUrl } };
    },
    /** name：原始檔名（白板上預設的說明）；file：虛擬檔案系統的檔名（給 AI 的訊息） */
    async image(name: string): Promise<{ dataUrl: string; width: number; height: number; name: string; file: string; sketch: boolean } | null> {
      const a = findAttachment(all, name);
      if (!a || a.kind !== "image") return null;
      const bytes = await readAttachmentBytes(store, dir, a.path);
      return { dataUrl: bytesToDataUrl(bytes, a.mime), width: a.width ?? 0, height: a.height ?? 0, name: a.name, file: names.get(a.id) ?? a.name, sketch: !!a.sketch };
    },
  };
}

export type AttachmentAccess = ReturnType<typeof attachmentAccess>;
