// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * PDF 的一頁放上白板（SPEC §11.5，origin = "page"）：<image> 是整頁（長邊 2000 px 的 JPEG），
 * 上面疊一層筆跡（圖案視窗畫的，Fabric 的 SVG）；metadata 存筆跡的 Fabric 場景（可以重新編輯）、來源（哪一份 PDF 的第幾頁）。
 * 頁面本身在圖案視窗裡鎖住（是畫布的底，不是可以選的物件），筆跡隨時可以擦掉重寫，原頁不變。
 * crop：白板上顯示的範圍（✂ 裁切；頁面像素），筆跡跟著一起裁。
 */
import type { Rect } from "../figure/imageFigure";
import { stripFigureMeta, wrapFigure, type FigureFrom, type FigureMeta } from "../figure/svgFile";

const fmt = (n: number) => String(Math.round(n * 100) / 100);

export interface PageImageRef {
  href: string;
  width: number;
  height: number;
}

/** 疊在頁面上的筆跡 SVG（Fabric 的 toSVG）：去掉 XML 宣告，放進頁面同樣的座標 */
function annotationLayer(svg: string, page: PageImageRef): string {
  const body = svg.replace(/<\?xml[^>]*>\s*/g, "").replace(/<!DOCTYPE[^>]*>\s*/gi, "").trim();
  if (!body) return "";
  // 外層的寬高、viewBox 一律換成頁面的（Fabric 照畫布大小寫的，畫布就是整頁）
  return body.replace(/<svg\b[^>]*>/, (open) => {
    const attrs = open
      .replace(/\s(?:width|height|viewBox|x|y)="[^"]*"/g, "")
      .replace(/^<svg/, `<svg x="0" y="0" width="${fmt(page.width)}" height="${fmt(page.height)}" viewBox="0 0 ${fmt(page.width)} ${fmt(page.height)}"`);
    return attrs;
  });
}

/** 頁面＋筆跡的 SVG；顯示範圍 crop（頁面像素），顯示尺寸長邊最多 maxDisplay */
export function pageFigureSvg(page: PageImageRef, annotations?: string, crop?: Rect, maxDisplay = 1200): string {
  const c = crop ?? { x: 0, y: 0, width: page.width, height: page.height };
  const k = Math.min(1, maxDisplay / Math.max(c.width, c.height));
  const layer = annotations ? annotationLayer(annotations, page) : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${fmt(c.width * k)}" height="${fmt(c.height * k)}" viewBox="${fmt(c.x)} ${fmt(c.y)} ${fmt(c.width)} ${fmt(c.height)}">
<image href="${page.href}" x="0" y="0" width="${fmt(page.width)}" height="${fmt(page.height)}" preserveAspectRatio="none"/>
${layer}
</svg>`;
}

export function pageFigure(
  page: PageImageRef,
  opts: { caption: string; from: FigureFrom; annotations?: string; fabric?: unknown; crop?: Rect; parent?: string; createdBy: "student" | "agent" },
): string {
  const meta: FigureMeta = {
    format: "wb-figure",
    version: 1,
    origin: "page",
    caption: opts.caption,
    image: { width: page.width, height: page.height },
    from: opts.from,
    ...(opts.fabric ? { fabric: opts.fabric } : {}),
    ...(opts.crop ? { crop: opts.crop } : {}),
    ...(opts.parent ? { parent: opts.parent } : {}),
    createdBy: opts.createdBy,
    createdAt: new Date().toISOString(),
  };
  return wrapFigure(pageFigureSvg(page, opts.annotations, opts.crop), meta);
}

/**
 * ✂ 裁切 PDF 的頁：只換顯示範圍（外層 <svg> 的 viewBox 與寬高），頁面與筆跡都不動；crop 是 undefined 時恢復整頁
 */
export function recropPage(svg: string, meta: FigureMeta, crop: Rect | undefined, parent: string, caption: string, maxDisplay = 1200): string {
  const size = meta.image ?? { width: 1, height: 1 };
  const c = crop ?? { x: 0, y: 0, width: size.width, height: size.height };
  const k = Math.min(1, maxDisplay / Math.max(c.width, c.height));
  const body = stripFigureMeta(svg).replace(/<svg\b[^>]*>/, (open) =>
    open
      .replace(/\s(?:width|height|viewBox)="[^"]*"/g, "")
      .replace(/^<svg/, `<svg width="${fmt(c.width * k)}" height="${fmt(c.height * k)}" viewBox="${fmt(c.x)} ${fmt(c.y)} ${fmt(c.width)} ${fmt(c.height)}"`),
  );
  const { crop: _old, ...rest } = meta;
  return wrapFigure(body, { ...rest, caption, ...(crop ? { crop } : {}), parent, createdAt: new Date().toISOString() });
}

/** 頁面的圖說：講義.pdf 第 3 頁 */
export function pageCaption(name: string, page: number): string {
  return `${name.replace(/\.pdf$/i, "")} 第 ${page} 頁`;
}
