// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 圖片類的圖檔（SPEC §11）：匯入的圖、講義的圖、AI 產圖。
 *
 * - 匯入／講義：SVG 裡放一張 <image>（data URL）。點陣圖裁切時重新編碼（檔案比較小）；
 *   講義的 SVG 圖裁切時只改 viewBox（不損失畫質）。
 * - AI 產圖（origin = ai-image）：底圖＋向量標籤（tools.ts 的 imageFigureSvg）；裁切時標籤座標跟著換算，
 *   超出範圍的標籤刪除。
 * - 圖檔不可變：裁切、AI 微調都產生新的圖檔，metadata 的 parent 記下從哪一張改來的。
 */
import { readFigureMeta, wrapFigure, type FigureFrom, type FigureMeta } from "./svgFile";
import { renderFigure, type FigureElement } from "./dsl";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Label = { text: string; at: number[]; pointTo?: number[] };

/** 可以裁切的圖：匯入、講義、AI 產圖（繪圖 DSL、化學圖、手繪不能裁切） */
export function canCrop(meta: FigureMeta | null): boolean {
  return !!meta && (meta.origin === "import" || meta.origin === "lecture" || meta.origin === "ai-image");
}

/** 可以 AI 微調的圖：AI 產圖、插入的圖片、講義的圖（SPEC §11.4；繪圖 DSL、化學圖、圖案視窗的圖不行） */
export function canRefine(meta: FigureMeta | null): boolean {
  return canCrop(meta);
}

/**
 * 插入的圖片、講義的圖微調之後的 metadata：變成 AI 產圖（之後再微調就用這次的 prompt），
 * 原本的顯示範圍、講義路徑不再適用（parent 記下從哪一張改來的）
 */
export function refinedPhotoMeta(old: FigureMeta, parentPath: string, prompt: string, image: { width: number; height: number }): FigureMeta {
  const { crop: _c, source: _s, ...rest } = derivedMeta(old, parentPath, { prompt, image, labels: [] });
  return { ...rest, origin: "ai-image", refineAs: "photo" };
}

/**
 * 微調時照「插入的圖片」處理（先看圖寫 prompt、預設保留圖上的文字、可以選去掉）：插入的、講義的圖，
 * 以及從它們微調來的版本（第 66 輪後的審查：第二次微調走了 AI 產圖「不要字」的路，選項也不見了）
 */
export function refinesAsPhoto(meta: FigureMeta | null): boolean {
  return !!meta && (meta.origin === "import" || meta.origin === "lecture" || (meta.origin === "ai-image" && meta.refineAs === "photo"));
}

/**
 * 換圖時維持原本的顯示寬高、不變形（圖案視窗的微調：產圖的結果常是正方形）：
 * 長寬比不一樣時從中間裁成原本的比例（圖案視窗裡的裁切不破壞原圖，之後還能調整），再縮放到原本的大小
 */
export function coverFit(natural: { width: number; height: number }, shown: { width: number; height: number }) {
  const nw = Math.max(1, natural.width);
  const nh = Math.max(1, natural.height);
  const W = Math.max(1e-6, shown.width);
  const H = Math.max(1e-6, shown.height);
  const aspect = W / H;
  let width = nw;
  let height = nh;
  if (nw / nh > aspect) width = nh * aspect;
  else height = nw / aspect;
  return { cropX: (nw - width) / 2, cropY: (nh - height) / 2, width, height, scaleX: W / width, scaleY: H / height };
}

/**
 * 圖案視窗畫的圖裡面，AI 產的圖片（✨ AI 產圖、🪄 AI 美化、🪄 微調這張圖的結果）：內容審查看得到哪幾張經過 AI
 * （整張圖照舊是圖案視窗的圖，可以再編輯；群組裡的也算）
 */
export function aiImagesInDrawing(meta: FigureMeta | null): Array<{ prompt: string; photo: boolean }> {
  const out: Array<{ prompt: string; photo: boolean }> = [];
  const walk = (objs: unknown) => {
    if (!Array.isArray(objs)) return;
    for (const o of objs as Array<{ wbData?: { kind?: string; prompt?: unknown; photo?: unknown }; objects?: unknown }>) {
      if (o?.wbData?.kind === "ai") out.push({ prompt: typeof o.wbData.prompt === "string" ? o.wbData.prompt : "", photo: o.wbData.photo === true });
      walk(o?.objects);
    }
  };
  if (meta?.origin === "editor") walk((meta.fabric as { objects?: unknown } | undefined)?.objects);
  return out;
}

export function isAiImage(meta: FigureMeta | null): boolean {
  return meta?.origin === "ai-image";
}

/** 圖檔裡的底圖（data URL）與它的原始尺寸 */
export function baseImageOf(svg: string, meta: FigureMeta | null): { href: string; width: number; height: number } | null {
  const href = /<image\b[^>]*?\s(?:xlink:)?href="(data:[^"]+)"/.exec(svg)?.[1];
  if (!href) return null;
  const size = meta?.image;
  if (size) return { href, width: size.width, height: size.height };
  const w = Number(/<image\b[^>]*?\swidth="([\d.]+)"/.exec(svg)?.[1] ?? 0);
  const h = Number(/<image\b[^>]*?\sheight="([\d.]+)"/.exec(svg)?.[1] ?? 0);
  return w && h ? { href, width: w, height: h } : null;
}

const fmt = (n: number) => String(Math.round(n * 100) / 100);

/**
 * 匯入／講義的圖檔 SVG：<image> 是整張原圖，裁切範圍用 viewBox 表示（點陣圖裁切後 crop 就是整張）。
 * 顯示尺寸最長邊不超過 maxDisplay（白板與匯出 PNG 用的大小）。
 */
export function photoSvg(href: string, image: { width: number; height: number }, crop?: Rect, maxDisplay = 1200): string {
  const c = crop ?? { x: 0, y: 0, width: image.width, height: image.height };
  const k = Math.min(1, maxDisplay / Math.max(c.width, c.height));
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${fmt(c.width * k)}" height="${fmt(c.height * k)}" viewBox="${fmt(c.x)} ${fmt(c.y)} ${fmt(c.width)} ${fmt(c.height)}">
<image href="${href}" x="0" y="0" width="${fmt(image.width)}" height="${fmt(image.height)}" preserveAspectRatio="none"/>
</svg>`;
}

export function photoFigure(
  href: string,
  image: { width: number; height: number },
  opts: { origin: "import" | "lecture"; caption: string; crop?: Rect; source?: string; from?: FigureFrom; parent?: string; createdBy: "student" | "agent"; pdfPages?: boolean },
): string {
  const meta: FigureMeta = {
    format: "wb-figure",
    version: 1,
    origin: opts.origin,
    caption: opts.caption,
    image,
    ...(opts.crop ? { crop: opts.crop } : {}),
    ...(opts.source ? { source: opts.source } : {}),
    ...(opts.from ? { from: opts.from } : {}),
    ...(opts.parent ? { parent: opts.parent } : {}),
    ...(opts.pdfPages ? { pdfPages: true } : {}),
    createdBy: opts.createdBy,
    createdAt: new Date().toISOString(),
  };
  return wrapFigure(photoSvg(href, image, opts.crop), meta);
}

/** 裁切範圍（像素）→ 0～1 的範圍（相對於整張；SPEC §11.5 的 from.box） */
export function relativeBox(c: Rect | undefined, size: { width: number; height: number }): [number, number, number, number] | undefined {
  if (!c || !size.width || !size.height) return undefined;
  const r = (v: number) => Math.round(v * 10000) / 10000;
  return [r(c.x / size.width), r(c.y / size.height), r(c.width / size.width), r(c.height / size.height)];
}

/**
 * 在現有的圖上裁（來源暫時讀不到時；SPEC §11.5）：記下的來源照樣留著，範圍換算成相對於來源整張的。
 * 現有的圖就是來源的 from.box 那一塊（沒有就是整張）；c 是在現有的圖上選的範圍，沒有就是整張（範圍不變）
 */
export function nestedFrom(from: FigureFrom, c: Rect | undefined, size: { width: number; height: number }): FigureFrom {
  const inner = relativeBox(c, size);
  if (!inner) return from;
  const [ox, oy, ow, oh] = from.box ?? [0, 0, 1, 1];
  const r = (v: number) => Math.round(v * 10000) / 10000;
  return { ...from, box: [r(ox + inner[0] * ow), r(oy + inner[1] * oh), r(inner[2] * ow), r(inner[3] * oh)] };
}

/** 0～1 的範圍 → 像素 */
export function pixelBox(box: [number, number, number, number] | undefined, size: { width: number; height: number }): Rect | undefined {
  if (!box) return undefined;
  return clampCrop({ x: box[0] * size.width, y: box[1] * size.height, width: box[2] * size.width, height: box[3] * size.height }, size);
}

/** 目前的裁切範圍（沒裁過就是整張） */
export function currentCrop(meta: FigureMeta | null, base: { width: number; height: number }): Rect {
  return meta?.crop ?? { x: 0, y: 0, width: base.width, height: base.height };
}

/** 把裁切範圍限制在圖內、至少 8 px */
export function clampCrop(c: Rect, size: { width: number; height: number }): Rect {
  const x = Math.max(0, Math.min(size.width - 8, c.x));
  const y = Math.max(0, Math.min(size.height - 8, c.y));
  return { x, y, width: Math.max(8, Math.min(size.width - x, c.width)), height: Math.max(8, Math.min(size.height - y, c.height)) };
}

/**
 * AI 產圖裁切後，標籤座標（0～1，原點左上）換算到新的底圖；文字或指的位置超出範圍的標籤刪除。
 */
export function cropLabels(labels: Label[], size: { width: number; height: number }, crop: Rect): { labels: Label[]; removed: string[] } {
  const map = (p: number[]) => [(p[0] * size.width - crop.x) / crop.width, (p[1] * size.height - crop.y) / crop.height];
  const inside = (p: number[]) => p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1;
  const kept: Label[] = [];
  const removed: string[] = [];
  for (const l of labels) {
    const at = map(l.at);
    const pointTo = l.pointTo ? map(l.pointTo) : undefined;
    if (!inside(at) || (pointTo && !inside(pointTo))) removed.push(l.text);
    else kept.push({ text: l.text, at: at.map((v) => Math.round(v * 1000) / 1000), ...(pointTo ? { pointTo: pointTo.map((v) => Math.round(v * 1000) / 1000) } : {}) });
  }
  return { labels: kept, removed };
}

/** 新版本的 metadata：記下從哪一張改來的、每次的產圖 prompt */
export function derivedMeta(old: FigureMeta, parentPath: string, patch: Partial<FigureMeta>): FigureMeta {
  const history = [...(old.promptHistory ?? (old.prompt ? [old.prompt] : []))];
  if (patch.prompt && patch.prompt !== history[history.length - 1]) history.push(patch.prompt);
  return { ...old, ...patch, parent: parentPath, ...(history.length ? { promptHistory: history.slice(-10) } : {}), createdAt: new Date().toISOString() };
}

/** 讀圖檔的 metadata（容許沒有 metadata 的圖） */
export function figureMetaOf(svg: string | undefined): FigureMeta | null {
  return svg ? readFigureMeta(svg) : null;
}

/** 把模型給的標籤整理成合法的標籤（座標限制在 0～1）。 */
export function cleanLabels(raw: unknown): Label[] {
  if (!Array.isArray(raw)) return [];
  const clamp01 = (v: unknown) => Math.min(1, Math.max(0, Number(v) || 0));
  return raw
    .filter((l): l is { text: unknown; at: unknown[]; pointTo?: unknown[] } => !!l && typeof l === "object" && Array.isArray((l as { at?: unknown }).at))
    .map((l) => ({
      text: String(l.text ?? "").slice(0, 40),
      at: [clamp01(l.at[0]), clamp01(l.at[1])],
      pointTo: Array.isArray(l.pointTo) && l.pointTo.length >= 2 ? [clamp01(l.pointTo[0]), clamp01(l.pointTo[1])] : undefined,
    }))
    .filter((l) => l.text);
}

/** 把產圖結果包成圖檔：底圖 + 向量標籤（白底描邊，任何背景都看得清楚）。 */
export function imageFigureSvg(img: { dataUrl: string; width: number; height: number }, labels: Array<{ text?: string; at?: number[]; pointTo?: number[] }>): string {
  const maxW = 560;
  const w = Math.min(maxW, img.width || maxW);
  const h = Math.round(w * ((img.height || maxW) / (img.width || maxW)));
  const elements: FigureElement[] = [{ type: "image", href: img.dataUrl, from: [0, 0], to: [w, h] }];
  for (const l of labels) {
    if (!l?.text || !Array.isArray(l.at) || l.at.length < 2) continue;
    const at: [number, number] = [l.at[0] * w, h - l.at[1] * h];
    if (Array.isArray(l.pointTo) && l.pointTo.length >= 2) {
      elements.push({ type: "segment", from: at, to: [l.pointTo[0] * w, h - l.pointTo[1] * h], style: { color: "#111827", width: 1.4 } });
      elements.push({ type: "point", at: [l.pointTo[0] * w, h - l.pointTo[1] * h], style: { color: "#111827" } });
    }
    elements.push({ type: "text", at, text: l.text, size: 16, style: { color: "#111827" } });
  }
  const r = renderFigure({ width: w + 56, height: h + 56, view: { xMin: 0, xMax: w, yMin: 0, yMax: h, aspect: "equal" }, elements });
  // 文字加白色描邊
  return r.svg.replace(/<text /g, '<text paint-order="stroke" stroke="#ffffff" stroke-width="4" ');
}
