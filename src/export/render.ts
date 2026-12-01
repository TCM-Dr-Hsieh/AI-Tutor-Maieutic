// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 匯出用的畫圖（瀏覽器）：SVG → PNG，以及 mermaid、smiles、reaction 區塊 → SVG。
 */
import { svgToPngDataUrl } from "../figure/browser";
import { svgTextSize } from "../figure/svgSize";
import { withoutStyleProps } from "../figure/cssStyle";
import { attrValue, isSvgRoot, rootTag, splitQName, startTag, xmlEncode } from "../figure/svgTokens";
import { posterFrame } from "../figure/videoFrames";
import { mermaidWithDirective, renderMermaid, renderSmiles } from "../lib/markdown";
import type { ExportRenderer } from "./markdown";
import { assemblePage } from "../interactive/page";
import { loadLib } from "../interactive/libs";

/** 寬高寫成像素：mermaid 的 SVG 是 width="100%" 加 viewBox，畫到 canvas 前要換成實際大小。 */
export function withPixelSize(svg: string): string {
  const root = rootTag(svg);
  if (!root || !isSvgRoot(root)) return svg;
  // 和 <img> 顯示的大小一樣（svgSize.ts：單位、只有寬或高時照 viewBox 的比例）；都看不出來時不動
  const size = svgTextSize(svg, { width: NaN, height: NaN });
  if (!(size.width > 0 && size.height > 0)) return svg;
  // 重組根節點的開始標籤（第 27 輪審查：原本用正規表示式拿掉 width=，等號旁有空白時拿不掉，寫出重複的屬性）
  const attrs = root.attrs.filter(([k]) => k !== "width" && k !== "height");
  // mermaid 的 max-width 會限制大小：只拿掉這個宣告，其他樣式照舊（第 28 輪審查：原本整個 style 拿掉，fill 等也不見了）
  const at = attrs.findIndex(([k]) => k === "style");
  const style = at >= 0 ? withoutStyleProps(attrValue(attrs, "style")!, ["max-width"]) : null;
  if (at >= 0 && style !== null) {
    if (style) attrs[at] = ["style", xmlEncode(style)];
    else attrs.splice(at, 1);
  }
  if (!splitQName(root.name)[0] && !attrs.some(([k]) => k === "xmlns")) attrs.unshift(["xmlns", "http://www.w3.org/2000/svg"]);
  const tag = startTag(root.name, [["width", String(Math.round(size.width))], ["height", String(Math.round(size.height))], ...attrs], root.self);
  return svg.slice(0, root.start) + tag + svg.slice(root.end);
}

function dataUrlBytes(url: string): Uint8Array {
  const b64 = url.slice(url.indexOf(",") + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const browserRenderer: ExportRenderer = {
  // 互動網頁（SPEC §9.3）：內附的套件寫進檔案裡，雙擊就能用瀏覽器離線打開；在 App 外 wb.report、wb.save 不做事
  async interactivePage(html) {
    return (await assemblePage(html, { inApp: false, loadLib })).html;
  },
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
        return withPixelSize(await renderMermaid(mermaidWithDirective(code, '%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false}}}%%')));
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
