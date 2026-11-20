/**
 * 匯出用的畫圖（瀏覽器）：SVG → PNG，以及 mermaid、smiles、reaction 區塊 → SVG。
 */
import { svgToPngDataUrl } from "../figure/browser";
import { posterFrame } from "../figure/videoFrames";
import { renderMermaid, renderSmiles } from "../lib/markdown";
import type { ExportRenderer } from "./markdown";

/** 寬高寫成像素：mermaid 的 SVG 是 width="100%" 加 viewBox，畫到 canvas 前要換成實際大小。 */
export function withPixelSize(svg: string): string {
  const open = /<svg\b[^>]*>/.exec(svg)?.[0];
  if (!open) return svg;
  const num = (name: string) => {
    const m = new RegExp(`\\s${name}=["']([\\d.]+)(px)?["']`).exec(open);
    return m ? Number(m[1]) : null;
  };
  let w = num("width");
  let h = num("height");
  const vb = /viewBox=["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/.exec(open);
  if ((w === null || h === null) && vb) {
    w = Number(vb[1]);
    h = Number(vb[2]);
  }
  if (w === null || h === null) return svg;
  let tag = open.replace(/\s(width|height)=["'][^"']*["']/g, "").replace(/\sstyle=["'][^"']*max-width[^"']*["']/, "");
  if (!/xmlns=/.test(tag)) tag = tag.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
  tag = tag.replace("<svg", `<svg width="${Math.round(w)}" height="${Math.round(h)}"`);
  return svg.replace(open, tag);
}

function dataUrlBytes(url: string): Uint8Array {
  const b64 = url.slice(url.indexOf(",") + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const browserRenderer: ExportRenderer = {
  async videoFrame(url, start) {
    const png = await posterFrame(url, start);
    return png ? dataUrlBytes(png) : null;
  },
  async svgToPng(svg) {
    const url = await svgToPngDataUrl(withPixelSize(svg), 2);
    return url ? dataUrlBytes(url) : null;
  },
  async blockSvg(lang, code) {
    try {
      if (lang === "mermaid") {
        // 用 SVG 文字（不用網頁元素）畫標籤，才能轉成 PNG
        // Mermaid 11 讀最上層的 htmlLabels；舊版讀 flowchart.htmlLabels
        return withPixelSize(await renderMermaid(`%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false}}}%%\n${code}`));
      }
      if (lang === "smiles") {
        const el = await renderSmiles(code.trim().split("\n")[0]);
        el.setAttribute("xmlns", "http://www.w3.org/2000/svg");
        return el.outerHTML;
      }
      const [{ parseReaction, reactionToSpec }, { renderChem }] = await Promise.all([import("../chem/reaction"), import("../chem/render")]);
      const parsed = parseReaction(code);
      if (!parsed.rows.length) return null;
      return (await renderChem(reactionToSpec(parsed))).svg;
    } catch {
      return null;
    }
  },
};
