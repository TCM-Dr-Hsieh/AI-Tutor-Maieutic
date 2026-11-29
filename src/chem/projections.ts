// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 投影式（docs/chem.md §2.5）：Newman、椅式、Fischer、Haworth。參數式範本：依填寫的取代基畫圖，不從結構推導。
 * 回傳 SVG 片段（原點在左上）與大小。
 */
import type { ChairSpec, FischerSpec, HaworthSpec, NewmanSpec, ProjectionSpec } from "./spec";
import { chemRuns, runsToTspans, runsWidth } from "./textFormat";

export interface Drawn {
  svg: string;
  w: number;
  h: number;
}

const FONT = 14;
const stroke = (width = 1.6) => `stroke="#111" stroke-width="${width}" stroke-linecap="round" fill="none"`;
const STROKE = stroke();

function label(text: string, x: number, y: number, anchor: "start" | "middle" | "end" = "middle"): string {
  if (!text) return "";
  return `<text x="${x.toFixed(1)}" y="${(y + FONT * 0.35).toFixed(1)}" text-anchor="${anchor}" font-size="${FONT}" fill="#111">${runsToTspans(chemRuns(text), FONT)}</text>`;
}

const line = (x1: number, y1: number, x2: number, y2: number, width = 1.6) =>
  `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" ${stroke(width)}/>`;

/** 把一組以 (0,0) 為中心的圖形平移，讓所有內容落在正的座標裡。 */
function frame(parts: string[], minX: number, minY: number, maxX: number, maxY: number, pad = 6): Drawn {
  const w = maxX - minX + pad * 2;
  const h = maxY - minY + pad * 2;
  return { svg: `<g transform="translate(${(pad - minX).toFixed(1)},${(pad - minY).toFixed(1)})">${parts.join("")}</g>`, w, h };
}

function labelExtent(text: string): number {
  return runsWidth(chemRuns(text), FONT);
}

export function newman(p: NewmanSpec): Drawn {
  const R = 30;
  const L = 54;
  const parts = [`<circle cx="0" cy="0" r="${R}" ${STROKE}/>`];
  const angle = p.angle ?? 60;
  const back = (angle % 120 === 0 ? angle + 8 : angle) * (Math.PI / 180);
  let ext = L + 8;
  p.back.slice(0, 3).forEach((s, i) => {
    const a = -Math.PI / 2 + back + (i * 2 * Math.PI) / 3;
    const [c, d] = [Math.cos(a), Math.sin(a)];
    parts.push(line(c * R, d * R, c * L, d * L));
    parts.push(label(s, c * (L + 6) + (c > 0.3 ? 2 : c < -0.3 ? -2 : 0), d * (L + 10), c > 0.3 ? "start" : c < -0.3 ? "end" : "middle"));
    ext = Math.max(ext, L + 10 + labelExtent(s));
  });
  p.front.slice(0, 3).forEach((s, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / 3;
    const [c, d] = [Math.cos(a), Math.sin(a)];
    parts.push(line(0, 0, c * L, d * L));
    parts.push(label(s, c * (L + 6) + (c > 0.3 ? 2 : c < -0.3 ? -2 : 0), d * (L + 10), c > 0.3 ? "start" : c < -0.3 ? "end" : "middle"));
    ext = Math.max(ext, L + 10 + labelExtent(s));
  });
  parts.push(`<circle cx="0" cy="0" r="2.2" fill="#111"/>`);
  return frame(parts, -ext, -(L + 22), ext, L + 22);
}

/** 椅式：碳 1 在右端，依順時針 2～6。座標由 3D 環投影而來（R、傾角、上下起伏）。 */
const CHAIR: Array<[number, number, 1 | -1]> = (() => {
  const R = 52;
  const tilt = 0.3;
  const a = 12;
  // k = 0..5 繞環一圈；h 交替上下
  const ring = [0, 1, 2, 3, 4, 5].map((k) => {
    const t = (k * Math.PI) / 3;
    const h = k % 2 === 0 ? a : -a;
    return [R * Math.cos(t), -h - R * Math.sin(t) * tilt, k % 2 === 0 ? 1 : -1] as [number, number, 1 | -1];
  });
  // 碳 1 = k0（右端），順時針（畫面上往下）：k5、k4、k3、k2、k1
  return [ring[0], ring[5], ring[4], ring[3], ring[2], ring[1]];
})();

export function chair(p: ChairSpec): Drawn {
  const parts: string[] = [];
  for (let i = 0; i < 6; i++) {
    const [x1, y1] = CHAIR[i];
    const [x2, y2] = CHAIR[(i + 1) % 6];
    parts.push(line(x1, y1, x2, y2));
  }
  let minX = -60;
  let maxX = 60;
  let minY = -50;
  let maxY = 50;
  const subs = p.substituents ?? {};
  for (let i = 0; i < 6; i++) {
    const [x, y, up] = CHAIR[i];
    const s = subs[String(i + 1)];
    if (p.numbers) parts.push(`<text x="${(x * 0.78).toFixed(1)}" y="${(y * 0.78 + 4).toFixed(1)}" text-anchor="middle" font-size="10" fill="#888">${i + 1}</text>`);
    if (!s) continue;
    if (s.axial) {
      const y2 = y - up * 28;
      parts.push(line(x, y, x, y2));
      parts.push(label(s.axial, x, y2 - up * 9));
      minY = Math.min(minY, y2 - 18);
      maxY = Math.max(maxY, y2 + 18);
    }
    if (s.equatorial) {
      // 平伏鍵與隔一個的環鍵平行，指向環外
      const [ax, ay] = CHAIR[(i + 1) % 6];
      const [bx, by] = CHAIR[(i + 2) % 6];
      let dx = bx - ax;
      let dy = by - ay;
      const len = Math.hypot(dx, dy);
      dx /= len;
      dy /= len;
      if (dx * x + dy * y < 0) {
        dx = -dx;
        dy = -dy;
      }
      const x2 = x + dx * 30;
      const y2 = y + dy * 30;
      parts.push(line(x, y, x2, y2));
      const anchor = dx > 0.3 ? "start" : dx < -0.3 ? "end" : "middle";
      parts.push(label(s.equatorial, x2 + dx * 5, y2 + dy * 8, anchor));
      const w = labelExtent(s.equatorial);
      minX = Math.min(minX, x2 - (anchor === "end" ? w + 8 : w / 2));
      maxX = Math.max(maxX, x2 + (anchor === "start" ? w + 8 : w / 2));
      minY = Math.min(minY, y2 - 14);
      maxY = Math.max(maxY, y2 + 18);
    }
  }
  return frame(parts, minX, minY, maxX, maxY);
}

export function fischer(p: FischerSpec): Drawn {
  const GAP = 36;
  const ARM = 34;
  const n = Math.max(1, p.rows.length);
  const parts: string[] = [];
  const top = 0;
  const bottom = (n + 1) * GAP;
  parts.push(line(0, top + 10, 0, bottom - 10));
  let maxL = 0;
  let maxR = 0;
  p.rows.forEach((row, i) => {
    const y = (i + 1) * GAP;
    parts.push(line(-ARM, y, ARM, y));
    parts.push(label(row[0] ?? "", -ARM - 5, y, "end"));
    parts.push(label(row[1] ?? "", ARM + 5, y, "start"));
    maxL = Math.max(maxL, labelExtent(row[0] ?? ""));
    maxR = Math.max(maxR, labelExtent(row[1] ?? ""));
  });
  if (p.top) parts.push(label(p.top, 0, top));
  if (p.bottom) parts.push(label(p.bottom, 0, bottom));
  const half = Math.max(labelExtent(p.top ?? "") / 2, labelExtent(p.bottom ?? "") / 2);
  return frame(parts, Math.min(-ARM - 8 - maxL, -half), top - 12, Math.max(ARM + 8 + maxR, half), bottom + 12);
}

export function haworth(p: HaworthSpec): Drawn {
  const furanose = p.ring === "furanose";
  // 碳 1 在右端，依順時針；氧在後方
  // 前方（下方）的碳往外、後方的原子往內，上下的取代基才不會疊在一起
  const pts: Array<[number, number]> = furanose
    ? [
        [60, 0],
        [36, 24],
        [-36, 24],
        [-60, 0],
        [0, -20],
      ]
    : [
        [68, 0],
        [44, 24],
        [-44, 24],
        [-68, 0],
        [-24, -20],
        [24, -20],
      ];
  const parts: string[] = [];
  const ringO = pts.length - 1;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    // 前方的鍵畫粗
    const front = y1 > 10 && y2 > 10;
    const near = (y1 + y2) / 2 > 5;
    const shorten = (i === ringO || (i + 1) % pts.length === ringO) ? 8 : 0;
    let [ax, ay, bx, by] = [x1, y1, x2, y2];
    if (shorten) {
      const len = Math.hypot(bx - ax, by - ay);
      const ux = (bx - ax) / len;
      const uy = (by - ay) / len;
      if (i === ringO) {
        ax += ux * shorten;
        ay += uy * shorten;
      } else {
        bx -= ux * shorten;
        by -= uy * shorten;
      }
    }
    parts.push(line(ax, ay, bx, by, front ? 5 : near ? 3 : 1.6));
  }
  parts.push(label("O", pts[ringO][0], pts[ringO][1]));
  const subs = p.substituents ?? {};
  let minX = -80;
  let maxX = 80;
  for (let i = 0; i < ringO; i++) {
    const s = subs[String(i + 1)];
    if (!s) continue;
    const [x, y] = pts[i];
    // 指向環內側的取代基（前方原子朝上、後方原子朝下）畫短一點
    const upLen = y > 10 ? 16 : 26;
    const downLen = y < -10 ? 16 : 26;
    if (s.up) {
      parts.push(line(x, y, x, y - upLen));
      parts.push(label(s.up, x, y - upLen - 8));
    }
    if (s.down) {
      parts.push(line(x, y, x, y + downLen));
      parts.push(label(s.down, x, y + downLen + 8));
    }
    const w = Math.max(labelExtent(s.up ?? ""), labelExtent(s.down ?? "")) / 2;
    minX = Math.min(minX, x - w - 4);
    maxX = Math.max(maxX, x + w + 4);
  }
  return frame(parts, minX, -64, maxX, 66);
}

export function drawProjection(p: ProjectionSpec): Drawn {
  switch (p.projection) {
    case "newman":
      return newman(p);
    case "chair":
      return chair(p);
    case "fischer":
      return fischer(p);
    case "haworth":
      return haworth(p);
  }
}
