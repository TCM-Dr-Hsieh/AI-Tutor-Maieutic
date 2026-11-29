// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 量文字、實際畫一次（判斷看不看得到、混合標籤排版用）。
 * App 裡（瀏覽器的 WebView）用 canvas：和畫 SVG 的是同一套字型、同一個繪圖引擎；
 * 測試環境（Node、jsdom）沒有 canvas，照字元估。
 */
import { multiply, type Box, type Matrix } from "./geometry";
import type { Gradient } from "./gradient";

/** SVG 文字裡的字元參照換回原本的字（&amp; 是一個「&」，不是五個字；第 12 輪審查） */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (all, e: string) => {
    const k = e.toLowerCase();
    if (k === "amp") return "&";
    if (k === "lt") return "<";
    if (k === "gt") return ">";
    if (k === "quot") return '"';
    if (k === "apos") return "'";
    const code = k.startsWith("#x") ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

/**
 * SVG 文字實際畫出來的內容（第 13 輪審查）：字元參照換回原字，再照 App 用的瀏覽器引擎（Chromium）處理空白——
 * 換行、Tab 變成空白，連續的空白合成一個，開頭、結尾的空白拿掉；不換行空白（U+00A0）照留。
 * 量文字、實際畫一次之前都要先這樣處理（canvas 的 measureText、fillText 會保留空白的寬度，
 * 靠右對齊的「W」後面加八個空白時，量到的墨水會往左移、伸進畫布）
 */
export function svgTextContent(raw: string): string {
  return decodeEntities(raw)
    .replace(/[\t\n\r]/g, " ")
    .replace(/ {2,}/g, " ")
    .replace(/^ +| +$/g, "");
}

/**
 * 常見無襯線字型（Arial／Helvetica 的字寬）ASCII 32～126 每個字的寬度（千分之一個字級）。
 * 沒有瀏覽器可以量的時候估文字在哪裡用：W 約 0.94、i 約 0.22 個字級（第 12 輪審查：原本一律 0.7，寬字估得太窄、窄字估得太寬）
 */
const ASCII_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

/**
 * 圖上文字可能用到的字型（Arial、Noto Sans TC、微軟正黑體，在瀏覽器裡量的）ASCII 32～126 每個字取最寬的（千分之一個字級）。
 * 沒有瀏覽器可以量的時候排混合標籤用：寧可寬，文字和後面的公式才不會疊在一起（第 15 輪審查：原本一律 0.55，
 * 微軟正黑體的「MW 」約 0.89 × 3 個字級，後面的公式排進了 W 裡）
 */
const ASCII_ADVANCE_MAX = [
  278, 323, 475, 638, 580, 921, 861, 279, 338, 338, 467, 737, 278, 432, 278, 417, 580, 580, 580, 580, 580, 580, 580, 580, 580, 580, 278, 278, 737, 737, 737, 556,
  1031, 693, 667, 722, 755, 667, 611, 778, 763, 293, 535, 667, 556, 965, 805, 814, 667, 814, 722, 667, 611, 740, 667, 1004, 667, 667, 613, 338, 405, 338, 737, 559,
  606, 563, 632, 510, 634, 563, 333, 634, 609, 275, 275, 552, 284, 926, 610, 631, 632, 634, 388, 500, 377, 608, 521, 802, 500, 521, 500, 338, 270, 338, 737,
];

/** 中日韓文字和全形符號（一個字級寬） */
const isWide = (c: number) => c >= 0x2e80;

/** 照字元估寬度：ASCII 照 Arial 的字寬、中日韓（和全形）一個字級、其他字 0.65 個字級 */
export function estimateTextWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    w += c >= 32 && c <= 126 ? ASCII_WIDTHS[c - 32] / 1000 : isWide(c) ? 1 : 0.65;
  }
  return w * fontSize;
}

/** 照字元估排版用的前進寬度（寧可寬）：ASCII 照幾個字型裡最寬的、其他字一個字級 */
export function estimateAdvance(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    w += c >= 32 && c <= 126 ? ASCII_ADVANCE_MAX[c - 32] / 1000 : 1;
  }
  return w * fontSize;
}

export type TextAnchor = "start" | "middle" | "end";

/** 文字實際畫出來的範圍（相對於定位點 (x, y)，y 是基線）：x − left ～ x + right、y − ascent ～ y + descent */
export interface TextInk {
  left: number;
  right: number;
  ascent: number;
  descent: number;
}

/** 實際畫一次的圖形（圖形自己的座標） */
export type DrawShape =
  | { kind: "path"; d: string }
  | { kind: "text"; text: string; fontSize: number; fontFamily: string; anchor: TextAnchor; x: number; y: number };

/**
 * 填色或筆畫的顏料：透明度，有漸層時再照漸層的色標（第 16 輪審查：原本一律畫成不透明的實色）。
 * 顏色本身對「有沒有像素」沒有影響，只看透明度
 */
export interface DrawColor {
  /** 顏色的透明度 × fill-opacity（或 stroke-opacity）× 上層的 opacity */
  alpha: number;
  /** 漸層（canvas 能照樣畫的）；bbox 是圖形自己座標的範圍（objectBoundingBox 用） */
  gradient?: { g: Gradient; bbox: Box };
}

/** 筆畫：和輸出的 SVG 一樣的線寬、線頭、轉角、虛線（第 16 輪審查：原本照「最多會畫到哪裡」畫、不畫虛線的空隙） */
export interface DrawStroke {
  width: number;
  cap: "butt" | "round" | "square";
  join: "miter" | "round" | "bevel";
  miterLimit: number;
  /** 虛線（空陣列是實線） */
  dash: number[];
  dashOffset: number;
  color: DrawColor;
}

/** 畫的方式：填色（null 是不填）、填色規則、筆畫（null 是沒有筆畫） */
export interface DrawPaint {
  fill: DrawColor | null;
  fillRule: "nonzero" | "evenodd";
  stroke: DrawStroke | null;
}

/** 量文字、實際畫一次的方法（App 裡是瀏覽器的 canvas；測試可以換掉） */
export interface DrawTools {
  /** 文字的墨水範圍；量不出來回傳 null */
  ink(text: string, fontSize: number, fontFamily: string, anchor: TextAnchor): TextInk | null;
  /** 文字的前進寬度（含空白，排版用）；量不出來回傳 null */
  advance?(text: string, fontSize: number, fontFamily: string): number | null;
  /**
   * 圖形照 m（圖形座標 → 畫布座標）畫一次，region（畫布座標，已經和畫布、裁切框取過交集）裡有沒有任何像素；
   * 不能畫回傳 null
   */
  paintsInside?(shape: DrawShape, paint: DrawPaint, m: Matrix, region: Box): boolean | null;
}
let tools: DrawTools | null | undefined;

function invert(m: Matrix): Matrix | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!det || !Number.isFinite(det)) return null;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

/**
 * 瀏覽器（App 的 WebView）裡用 canvas：
 * - 量文字的「墨水」範圍（actualBoundingBox）：和畫 SVG 的是同一套字型，而且是字實際畫出來的地方，不含字前後的空白
 *   （第 12 輪：用 width（前進寬度）時，邊緣差 1～3 px 會誤判）
 * - 量文字的前進寬度（width）：混合標籤一段一段排的時候用（第 15 輪）
 * - 圖形跨在畫布邊上時實際畫一次，看範圍內有沒有像素（第 12 輪先做文字；第 15 輪擴大到所有圖形：範圍和畫布有交集，
 *   不代表交集裡真的有東西，例如公式框裡的留白、圓的外框角落）。
 *   第 16 輪起照輸出的 SVG 畫：透明度、漸層（先畫不透明的形狀，再乘上漸層的透明度）、虛線、線頭、轉角、填色規則；
 *   填色和筆畫各畫一次
 * 測試環境（Node、jsdom）沒有就用估的
 */
function browserDrawTools(): DrawTools | null {
  try {
    if (typeof document === "undefined" || typeof navigator === "undefined" || /jsdom/i.test(navigator.userAgent)) return null;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    const setFont = (fontSize: number, fontFamily: string, anchor: TextAnchor) => {
      ctx.font = `${fontSize}px ${fontFamily}`;
      ctx.textAlign = anchor === "middle" ? "center" : anchor;
      ctx.textBaseline = "alphabetic";
    };
    const ink = (text: string, fontSize: number, fontFamily: string, anchor: TextAnchor): TextInk | null => {
      setFont(fontSize, fontFamily, anchor);
      const m = ctx.measureText(text);
      const r = { left: m.actualBoundingBoxLeft, right: m.actualBoundingBoxRight, ascent: m.actualBoundingBoxAscent, descent: m.actualBoundingBoxDescent };
      return Object.values(r).every(Number.isFinite) ? r : null;
    };
    /** 已經畫好不透明的形狀：乘上漸層的透明度（destination-in），漸層照它自己的座標畫滿整張 */
    const applyGradient = (grad: NonNullable<DrawColor["gradient"]>, alpha: number, onCanvas: Matrix) => {
      const { g, bbox } = grad;
      const space = g.units === "objectBoundingBox" ? multiply([bbox.x1 - bbox.x0, 0, 0, bbox.y1 - bbox.y0, bbox.x0, bbox.y0], g.transform) : g.transform;
      const T = multiply(onCanvas, space);
      const inv = invert(T);
      if (!inv) return;
      ctx.setTransform(T[0], T[1], T[2], T[3], T[4], T[5]);
      const c = g.coords;
      const cg = g.kind === "linear" ? ctx.createLinearGradient(c[0], c[1], c[2], c[3]) : ctx.createRadialGradient(c[3], c[4], c[5], c[0], c[1], c[2]);
      for (const s of g.stops) cg.addColorStop(s.offset, `rgba(0,0,0,${s.alpha * alpha})`);
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = cg;
      ctx.beginPath();
      const [w, h] = [canvas.width, canvas.height];
      [
        [0, 0],
        [w, 0],
        [w, h],
        [0, h],
      ].forEach(([x, y], k) => {
        const X = inv[0] * x + inv[2] * y + inv[4];
        const Y = inv[1] * x + inv[3] * y + inv[5];
        if (k) ctx.lineTo(X, Y);
        else ctx.moveTo(X, Y);
      });
      ctx.closePath();
      ctx.fill();
      ctx.globalCompositeOperation = "source-over";
    };
    return {
      ink,
      advance(text, fontSize, fontFamily) {
        setFont(fontSize, fontFamily, "start");
        const w = ctx.measureText(text).width;
        return Number.isFinite(w) ? w : null;
      },
      paintsInside(shape, paint, m, region) {
        const x0 = Math.floor(region.x0);
        const y0 = Math.floor(region.y0);
        const x1 = Math.ceil(region.x1);
        const y1 = Math.ceil(region.y1);
        if (!(x1 > x0 && y1 > y0)) return false;
        const onCanvas: Matrix = [m[0], m[1], m[2], m[3], m[4] - x0, m[5] - y0];
        // 只有等比例縮放時（公式裡的字都是）照瀏覽器畫 SVG 文字的方式：用縮放後的字級直接畫在畫布座標上
        // （第 15 輪：用原本的字級加上縮放畫，字的邊緣和實際畫出來的差一點點，伸進畫布的淡淡一個像素會漏掉）
        const k = shape.kind === "text" ? uniformScale(m) : 0;
        const path = shape.kind === "path" ? new Path2D(shape.d) : null;
        /** 畫一次（填色或筆畫），看有沒有像素 */
        const pass = (color: DrawColor, stroke: DrawStroke | null): boolean => {
          canvas.width = x1 - x0; // 改大小會清掉畫面和所有設定
          canvas.height = y1 - y0;
          const scale = k || 1;
          if (k) ctx.setTransform(1, 0, 0, 1, -x0, -y0);
          else ctx.setTransform(onCanvas[0], onCanvas[1], onCanvas[2], onCanvas[3], onCanvas[4], onCanvas[5]);
          const style = color.gradient ? "#000" : `rgba(0,0,0,${color.alpha})`;
          ctx.fillStyle = style;
          ctx.strokeStyle = style;
          if (stroke) {
            ctx.lineWidth = stroke.width * scale;
            ctx.lineCap = stroke.cap;
            ctx.lineJoin = stroke.join;
            ctx.miterLimit = stroke.miterLimit;
            ctx.setLineDash(stroke.dash.map((v) => v * scale));
            ctx.lineDashOffset = stroke.dashOffset * scale;
          }
          if (shape.kind === "text") {
            // 等比例縮放時畫布已經平移了 −x0、−y0（上面的 setTransform），座標只換到畫布座標
            const [X, Y] = k ? [k * shape.x + m[4], k * shape.y + m[5]] : [shape.x, shape.y];
            setFont(shape.fontSize * scale, shape.fontFamily, shape.anchor);
            if (stroke) ctx.strokeText(shape.text, X, Y);
            else ctx.fillText(shape.text, X, Y);
          } else if (stroke) ctx.stroke(path!);
          else ctx.fill(path!, paint.fillRule);
          if (color.gradient) applyGradient(color.gradient, color.alpha, onCanvas);
          const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
          return false;
        };
        return (!!paint.fill && pass(paint.fill, null)) || (!!paint.stroke && pass(paint.stroke.color, paint.stroke));
      },
    };
  } catch {
    return null;
  }
}

/** 變換只有等比例放大縮小（加平移）時回傳比例，否則回傳 0 */
export function uniformScale(m: Matrix): number {
  const k = m[0];
  return m[1] === 0 && m[2] === 0 && k > 0 && Math.abs(m[3] - k) <= 1e-9 * k ? k : 0;
}

/** 換掉量文字、實際畫一次的方法（測試用；null 表示一律用估的、undefined 表示回到預設） */
export function setDrawTools(t: DrawTools | null | undefined): void {
  tools = t;
}

export function drawTools(): DrawTools | null {
  if (tools === undefined) tools = browserDrawTools();
  return tools;
}

/** 照字元估的範圍：寬度照 estimateTextWidth、依對齊方式往哪邊長，高度約一個字級 */
export function estimateTextInk(text: string, fontSize: number, anchor: TextAnchor): TextInk {
  const w = estimateTextWidth(text, fontSize);
  const [left, right] = anchor === "middle" ? [w / 2, w / 2] : anchor === "end" ? [w, 0] : [0, w];
  return { left, right, ascent: fontSize, descent: fontSize * 0.3 };
}

/** 文字的範圍：能實際量就量，不能就照字元估 */
export function textInk(text: string, fontSize: number, fontFamily: string, anchor: TextAnchor): TextInk {
  return drawTools()?.ink(text, fontSize, fontFamily, anchor) || estimateTextInk(text, fontSize, anchor);
}

/** 文字的前進寬度（含空白，排版用）：能實際量就量，不能就照字元估（寧可寬） */
export function textAdvance(text: string, fontSize: number, fontFamily: string): number {
  return drawTools()?.advance?.(text, fontSize, fontFamily) ?? estimateAdvance(text, fontSize);
}
