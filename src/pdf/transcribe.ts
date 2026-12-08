// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * PDF 的一頁轉成文字（SPEC §11.5）：請能看圖的模型把頁面轉成 Markdown（公式 LaTeX、表格 Markdown 表格），
 * 頁面裡的圖標出位置，App 再從頁面裁下來放在對應的位置。
 *
 * 數位 PDF 有文字層（免費、字準）：可以用的話一起給模型參考——字句、數字照文字層，結構、公式、表格、圖照頁面
 * （文字層的公式、表格順序常常亂掉）。掃描頁、亂碼的文字層不給。
 * 數位 PDF 另外用 Python 的 pdfplumber 讀出表格（照字的位置切好格子）與圖片的確切位置（SPEC §11.5）：
 * 表格給模型參考（格子與數字照這份），模型標的圖和 PDF 記錄的圖片重疊時，改用確切的範圍裁。
 */
import { chatCompletion, ensureActive, MediaRejectedError, modelCapabilities, type LlmConfig } from "../agent/openrouter";

/** 文字層能不能給模型參考：要有一定的字數，而且不是亂碼（字型沒有對照表時會變成私用區、替代字元） */
export function usableTextLayer(text: string | null | undefined): string | null {
  const t = (text ?? "").trim();
  const chars = [...t.replace(/\s/g, "")];
  if (chars.length < 20) return null;
  const bad = chars.filter((c) => /[�-\u0000-\u0008\u000E-\u001F]/.test(c)).length;
  return bad / chars.length < 0.05 ? t : null;
}

/** 家教的模型看不到圖：只能用文字層 */
export class NoVisionError extends Error {
  constructor() {
    super("目前用的模型看不到圖片，不能 AI 轉寫");
    this.name = "NoVisionError";
  }
}

/** 文字層太長時只給前面（一頁的文字層很少超過這個長度） */
const MAX_TEXT_LAYER = 12000;

const SYSTEM = `你是講義的轉寫員：把附上的講義頁面轉成 Markdown，讓學生可以在筆記裡編輯。

規則：
- 照頁面的順序與結構：標題用 #、##，條列用 - 或 1.，段落之間空一行。多欄排版照閱讀順序（先左欄再右欄）。
- 數學式用 LaTeX：行內 $...$，獨立一行 $$...$$。化學式用 $\\ce{...}$。
- 表格轉成 Markdown 表格。
- 頁面上的圖（照片、示意圖、圖表、圖解）不要用文字描述，改寫成獨立一行的標記，框住整張圖（含圖裡的字，不含圖說）：
  [[圖 x=0.12 y=0.30 w=0.50 h=0.25 | 圖說]]
  x、y 是左上角，w、h 是寬高，都是 0～1 的比例（相對於整頁；原點在左上角）。圖說照頁面上寫的；沒有就簡短說明是什麼圖。
- 頁首、頁尾、頁碼、浮水印不要轉。
- 只輸出轉好的 Markdown，不要加說明，也不要用 \`\`\` 包起來。`;

const TEXT_LAYER_NOTE = `另外附上這一頁 PDF 的文字層（PDF 檔案裡記錄的文字，字都是正確的，但公式、表格、多欄的順序常常亂掉）：
- 字句、數字、專有名詞照文字層（不要自己猜字）。
- 結構、公式、表格、圖的位置照頁面圖片。
- 兩者對不上時，以頁面圖片為準。`;

export interface TranscribeContext {
  /** PDF 的檔名 */
  name: string;
  page: number;
  /** 這一頁的文字層（usableTextLayer 檢查過；沒有就不給） */
  textLayer?: string | null;
  /** pdfplumber 讀出的表格（Markdown 表格，已經照字的位置切好格子） */
  tables?: string[];
  /** PDF 裡記錄的圖片位置（0～1） */
  images?: Array<[number, number, number, number]>;
}

const TABLES_NOTE = "這一頁 PDF 裡的表格（照 PDF 記錄的每個字的位置切好格子，比文字層準）：表格的格子與數字照這份，轉成 Markdown 表格放在頁面上對應的位置。";
const IMAGES_NOTE = "這一頁 PDF 裡記錄的圖片位置（[x, y, w, h]，0～1）：標圖的時候可以直接用這些範圍（向量畫的示意圖不在這裡，要自己看頁面）。";

export function transcribeMessages(imageDataUrl: string, ctx: TranscribeContext) {
  const layer = usableTextLayer(ctx.textLayer);
  const tables = ctx.tables?.length ? `${TABLES_NOTE}\n\n${ctx.tables.map((t, i) => `【表格 ${i + 1}】\n${t}`).join("\n\n")}` : "";
  const images = ctx.images?.length ? `${IMAGES_NOTE}\n${ctx.images.map((b) => `[${b.map((v) => Math.round(v * 1000) / 1000).join(", ")}]`).join("\n")}` : "";
  const text = [`這是「${ctx.name}」第 ${ctx.page} 頁。`, layer ? `${TEXT_LAYER_NOTE}\n\n【文字層】\n${layer.slice(0, MAX_TEXT_LAYER)}` : "", tables, images].filter(Boolean).join("\n\n");
  return [
    { role: "system" as const, content: SYSTEM },
    {
      role: "user" as const,
      content: [
        { type: "text" as const, text },
        { type: "image_url" as const, image_url: { url: imageDataUrl } },
      ],
    },
  ];
}

export async function transcribePage(llm: LlmConfig, model: string, imageDataUrl: string, ctx: TranscribeContext): Promise<string> {
  // 沒有圖就沒意義：不拿掉圖重送；這個模型不能看圖時改用文字層（SPEC §12.6）
  let res: Awaited<ReturnType<typeof chatCompletion>>;
  try {
    res = await chatCompletion(llm, { model, temperature: 0.1, messages: transcribeMessages(imageDataUrl, ctx) }, { media: "required" });
  } catch (e) {
    if (e instanceof MediaRejectedError) throw new NoVisionError();
    throw e;
  }
  ensureActive(llm);
  const out = cleanTranscript(res.message.content ?? "");
  if (!out) throw new Error("AI 沒有轉出文字");
  return out;
}

/**
 * 家教的 insert_pdf_pages 轉寫用這一輪的連線與模型（按停止、撤回同意照這一輪的檢查）。
 * 模型確定看不到圖時丟出 NoVisionError（改用文字層）；讀不到模型資料時照樣送
 */
export function pageTranscriber(llm: LlmConfig, model: string) {
  return async (imageDataUrl: string, ctx: TranscribeContext): Promise<string> => {
    const caps = await modelCapabilities(llm, model).catch(() => undefined);
    ensureActive(llm);
    if (caps?.images === false) throw new NoVisionError();
    return transcribePage(llm, model, imageDataUrl, ctx);
  };
}

/** 模型常把整份包在 ```markdown … ``` 裡：拿掉外層 */
export function cleanTranscript(raw: string): string {
  const t = raw.replace(/\r\n?/g, "\n").trim();
  const fenced = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i.exec(t);
  return (fenced ? fenced[1] : t).trim();
}

/** 轉好的文字：一段一段的文字與圖（圖的位置要從頁面裁下來） */
export type TranscriptPart = { type: "text"; text: string } | { type: "figure"; box: [number, number, number, number]; caption: string };

const FIGURE_RE = /^\s*\[\[\s*圖\s+x\s*=\s*([\d.]+)\s+y\s*=\s*([\d.]+)\s+w\s*=\s*([\d.]+)\s+h\s*=\s*([\d.]+)\s*(?:\|\s*([^\]]*?))?\s*\]\]\s*$/;

/** 把圖的標記拆出來；範圍限制在頁面內，太小（不到 2%）的當成文字丟掉 */
export function parseTranscript(md: string): TranscriptPart[] {
  const out: TranscriptPart[] = [];
  let buf: string[] = [];
  const flush = () => {
    const text = buf.join("\n").trim();
    if (text) out.push({ type: "text", text });
    buf = [];
  };
  for (const line of md.split("\n")) {
    const m = FIGURE_RE.exec(line);
    if (!m) {
      buf.push(line);
      continue;
    }
    const [x, y, w, h] = m.slice(1, 5).map(Number);
    const box = clampBox([x, y, w, h]);
    flush();
    if (box) out.push({ type: "figure", box, caption: (m[5] ?? "").trim() || "圖" });
  }
  flush();
  return out;
}

/** 0～1 的範圍：限制在整張裡面；不是數字、太小時 null */
export function clampBox(b: number[]): [number, number, number, number] | null {
  if (b.length !== 4 || b.some((v) => !Number.isFinite(v))) return null;
  const x = Math.min(1, Math.max(0, b[0]));
  const y = Math.min(1, Math.max(0, b[1]));
  const w = Math.min(1 - x, Math.max(0, b[2]));
  const h = Math.min(1 - y, Math.max(0, b[3]));
  if (w < 0.02 || h < 0.02) return null;
  const r = (v: number) => Math.round(v * 10000) / 10000;
  return [r(x), r(y), r(w), r(h)];
}

/** 兩個範圍（0～1）重疊的比例：交集 ÷ 聯集 */
export function overlapRatio(a: [number, number, number, number], b: [number, number, number, number]): number {
  const x = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const y = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  const inter = x * y;
  const union = a[2] * a[3] + b[2] * b[3] - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * 模型標的圖 → PDF 記錄的圖片的確切範圍（SPEC §11.5）：重疊最多的那一張重疊比例至少 0.3、或模型標的中心落在它裡面時，
 * 用它的範圍（四邊各留一點點）；都不像時照模型標的
 */
export function snapToImage(box: [number, number, number, number], images: Array<[number, number, number, number]> = []): [number, number, number, number] {
  let best: [number, number, number, number] | null = null;
  let bestScore = 0;
  const cx = box[0] + box[2] / 2;
  const cy = box[1] + box[3] / 2;
  for (const im of images) {
    const inside = cx >= im[0] && cx <= im[0] + im[2] && cy >= im[1] && cy <= im[1] + im[3];
    const score = Math.max(overlapRatio(box, im), inside ? 0.3 : 0);
    if (score > bestScore) {
      best = im;
      bestScore = score;
    }
  }
  if (!best || bestScore < 0.3) return box;
  const pad = 0.004;
  return clampBox([best[0] - pad, best[1] - pad, best[2] + 2 * pad, best[3] + 2 * pad]) ?? box;
}
