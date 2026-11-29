// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * LaTeX → SVG（MathJax 3，fontCache: none，所以輸出是純 path，不靠 <use> 或外部字型）。
 * 瀏覽器與 Node 都能用，給繪圖 DSL 的公式標籤用。支援 mhchem（\ce{...}）。
 */
import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import { AllPackages } from "mathjax-full/js/input/tex/AllPackages.js";

type MjDoc = ReturnType<typeof mathjax.document>;
let adaptor: ReturnType<typeof liteAdaptor> | null = null;
let doc: MjDoc | null = null;

function ensure(): { adaptor: ReturnType<typeof liteAdaptor>; doc: MjDoc } {
  if (!adaptor || !doc) {
    adaptor = liteAdaptor();
    RegisterHTMLHandler(adaptor);
    doc = mathjax.document("", {
      InputJax: new TeX({ packages: AllPackages }),
      OutputJax: new SVG({ fontCache: "none" }),
    });
  }
  return { adaptor, doc };
}

export interface TexSvg {
  svg: string; // 完整 <svg> 字串
  widthEx: number;
  heightEx: number;
  depthEx: number; // 基線以下的深度（vertical-align 的負值）
}

const cache = new Map<string, TexSvg>();

export function texToSvg(tex: string, display = false): TexSvg {
  const key = `${display ? "D" : "I"}:${tex}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const { adaptor: a, doc: d } = ensure();
  const node = d.convert(tex, { display, em: 16, ex: 8, containerWidth: 1200 });
  let svg = a.innerHTML(node);
  if (!svg.startsWith("<svg")) {
    const m = /<svg[\s\S]*<\/svg>/.exec(svg);
    svg = m ? m[0] : svg;
  }
  const width = /width="([\d.]+)ex"/.exec(svg);
  const height = /height="([\d.]+)ex"/.exec(svg);
  const valign = /vertical-align:\s*(-?[\d.]+)ex/.exec(svg);
  const result: TexSvg = {
    svg,
    widthEx: width ? Number(width[1]) : 1,
    heightEx: height ? Number(height[1]) : 1,
    depthEx: valign ? -Number(valign[1]) : 0,
  };
  // 有錯誤時 MathJax 會輸出 data-mjx-error，保留結果但不快取
  if (!svg.includes("data-mjx-error")) cache.set(key, result);
  return result;
}

export function texHasError(svg: string): string | null {
  const m = /data-mjx-error="([^"]*)"/.exec(svg);
  return m ? m[1] : null;
}
