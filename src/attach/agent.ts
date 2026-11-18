/**
 * 附件交給 AI 的方式（SPEC §12.6）：
 *
 * - 送出的那一輪：圖片直接附在訊息裡；短文件（約 6000 字以內）整份附上，長文件只附目錄。
 * - 之後每一輪：附上「這個對話的附件清單」，需要時 AI 用工具讀文件（read_attachment）、
 *   看圖片或 PDF 某一頁的圖片（view_attachment）、把對話裡的圖片放上白板（insert_chat_image）。
 */
import type { FileStore } from "../storage/fs";
import { bytesToDataUrl, readAttachmentBytes, readDocText } from "./store";
import { attachmentLabel, SHORT_DOC_CHARS, type Attachment, type DocText } from "./types";

/** 工具結果超過字數上限就截斷並註明 */
function cap(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n…（超過 ${limit} 字，後面省略了。請縮小範圍再讀。）`;
}

/** 文件的目錄：每一段的標題、字數與開頭 */
export function outline(a: Attachment, doc: DocText): string {
  const unit = doc.format === "pdf" ? "頁" : doc.format === "sheet" ? "個工作表" : "段";
  const blank = new Set(doc.blankPages ?? []);
  const rows = doc.parts.map((p, i) => {
    if (doc.format === "pdf" && blank.has(i + 1)) return `${i + 1}. ${p.title}：（沒有文字，可能是掃描頁；用 view_attachment 看這一頁的圖片）`;
    const head = p.text.replace(/\s+/g, " ").slice(0, 80);
    return `${i + 1}. ${p.title}（${p.text.length} 字）：${head}${p.text.length > 80 ? "…" : ""}`;
  });
  return `${a.name} 的目錄（共 ${doc.parts.length} ${unit}）：\n${rows.join("\n")}`;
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

/** 依名稱（或 id）找附件；同名時用最新的 */
export function findAttachment(all: Attachment[], name: string): Attachment | undefined {
  const n = name.trim();
  for (let i = all.length - 1; i >= 0; i--) if (all[i].name === n || all[i].id === n) return all[i];
  const loose = n.toLowerCase();
  for (let i = all.length - 1; i >= 0; i--) if (all[i].name.toLowerCase().includes(loose)) return all[i];
  return undefined;
}

/** 之前的訊息附了哪些檔案（給 agent 當記憶；內容需要時用工具再讀） */
export function withAttachmentNames(m: { text: string; attachments?: Attachment[] }): string {
  return m.attachments?.length ? `${m.text}\n（附上：${m.attachments.map((a) => a.name).join("、")}）` : m.text;
}

/** 這個對話的附件清單（每一輪都附上，讓 AI 知道有哪些附件可以用工具查） */
export function attachmentList(all: Attachment[]): string {
  if (!all.length) return "";
  return all.map((a) => `- ${attachmentLabel(a)}${a.blankPages?.length ? `；第 ${a.blankPages.join("、")} 頁沒有文字` : ""}`).join("\n");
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
  let budget = limit;
  for (const a of current) {
    if (a.kind === "image") {
      const bytes = await readAttachmentBytes(store, dir, a.path);
      images.push({ label: `學生附上的${a.sketch ? "手寫草稿" : "圖片"}：${a.name}`, dataUrl: bytesToDataUrl(bytes, a.mime) });
      continue;
    }
    const doc = await readDocText(store, dir, a);
    if (!doc) {
      parts.push(`【${a.name}】（讀不到轉好的文字）`);
      continue;
    }
    const full = doc.parts.map((p) => (doc.parts.length > 1 ? `### ${p.title}\n${p.text}` : p.text)).join("\n\n");
    if (full.length <= SHORT_DOC_CHARS && full.length <= budget) {
      budget -= full.length;
      const blank = doc.blankPages?.length ? `\n（第 ${doc.blankPages.join("、")} 頁沒有文字，可能是掃描頁；需要時用 view_attachment 看圖片）` : "";
      parts.push(`【${attachmentLabel(a)}，全文】\n${full}${blank}`);
    } else {
      parts.push(`【${attachmentLabel(a)}，太長只附目錄；用 read_attachment 讀需要的部分】\n${outline(a, doc)}`);
    }
  }
  const sections: string[] = [];
  if (parts.length) sections.push(`【學生這一則訊息附上的文件】\n${parts.join("\n\n")}`);
  if (images.length) sections.push(`（學生這一則訊息附上 ${images.length} 張圖片，見訊息後面的圖片）`);
  const others = all.filter((a) => !current.includes(a));
  if (others.length) sections.push(`【這個對話之前的附件】（需要時用 read_attachment 或 view_attachment）\n${attachmentList(others)}`);
  return { text: sections.join("\n\n"), images };
}

/** PDF 某一頁轉成圖片（瀏覽器用 pdf.js 畫；呼叫端提供） */
export type RenderPdfPage = (bytes: Uint8Array, page: number) => Promise<{ dataUrl: string; pages: number }>;

/** 給 agent 工具用的附件介面（WhiteboardHost.attachments） */
export function attachmentAccess(store: FileStore, dir: string, all: Attachment[], opts: { limit: number; renderPdfPage?: RenderPdfPage }) {
  const missing = (name: string) => `錯誤：沒有叫「${name}」的附件。這個對話的附件：\n${attachmentList(all) || "（沒有）"}`;
  return {
    async read(name: string, range?: string): Promise<{ ok: boolean; text: string }> {
      const a = findAttachment(all, name);
      if (!a) return { ok: false, text: missing(name) };
      if (a.kind === "image") return { ok: false, text: `錯誤：「${a.name}」是圖片，請用 view_attachment 看。` };
      const doc = await readDocText(store, dir, a);
      if (!doc) return { ok: false, text: `錯誤：讀不到「${a.name}」轉好的文字。` };
      const pick = parseRange(range, doc.parts.length);
      if (!pick.length) return { ok: false, text: `錯誤：範圍「${range}」不在 1～${doc.parts.length} 之間。\n${outline(a, doc)}` };
      const blank = new Set(doc.blankPages ?? []);
      const body = pick
        .map((i) => {
          const p = doc.parts[i - 1];
          const note = doc.format === "pdf" && blank.has(i) ? "（這一頁沒有文字，可能是掃描頁；用 view_attachment 看圖片）" : "";
          return `### ${p.title}\n${p.text || note}`;
        })
        .join("\n\n");
      const imgs = doc.images.length ? `\n\n（這份文件有 ${doc.images.length} 張內嵌圖片，文字中標成 [圖 n]；用 view_attachment 的 image 參數看）` : "";
      return { ok: true, text: cap(`${a.name}（第 ${pick.length === doc.parts.length ? "全部" : range}）\n\n${body}${imgs}`, opts.limit) };
    },
    async view(name: string, page?: number, image?: number): Promise<{ ok: boolean; text: string; image?: { label: string; dataUrl: string } }> {
      const a = findAttachment(all, name);
      if (!a) return { ok: false, text: missing(name) };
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
      if (a.kind !== "pdf") return { ok: false, text: `錯誤：「${a.name}」不是 PDF，沒有固定的頁可以看。Word 只能看內嵌圖片（image 參數）；試算表的文字就是完整內容，用 read_attachment 讀。` };
      if (!opts.renderPdfPage) return { ok: false, text: "錯誤：目前不能把 PDF 轉成圖片。" };
      const p = Math.max(1, Math.round(page ?? 1));
      const bytes = await readAttachmentBytes(store, dir, a.path);
      const r = await opts.renderPdfPage(bytes, p);
      return { ok: true, text: `${a.name} 第 ${p} 頁的圖片（共 ${r.pages} 頁）`, image: { label: `${a.name} 第 ${p} 頁`, dataUrl: r.dataUrl } };
    },
    async image(name: string): Promise<{ dataUrl: string; width: number; height: number; name: string; sketch: boolean } | null> {
      const a = findAttachment(all, name);
      if (!a || a.kind !== "image") return null;
      const bytes = await readAttachmentBytes(store, dir, a.path);
      return { dataUrl: bytesToDataUrl(bytes, a.mime), width: a.width ?? 0, height: a.height ?? 0, name: a.name, sketch: !!a.sketch };
    },
  };
}

export type AttachmentAccess = ReturnType<typeof attachmentAccess>;
