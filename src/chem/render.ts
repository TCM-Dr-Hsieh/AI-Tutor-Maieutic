// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 化學圖 JSON → SVG（docs/chem.md §2）。反應式區塊、AI 的 draw_chem、化學編輯視窗都用這裡畫，看起來一致。
 *
 * - 分子：RDKit 依固定鍵長畫成 SVG。為了知道每個原子畫在哪裡，把所有原子加上透明的強調圈：
 *   RDKit 把強調圈畫在原子中心（有元素符號的原子，圈的大小約等於符號），讀出位置後再拿掉。
 * - 一列一列排版（break 換列，太寬自動換列），同一列垂直置中。
 * - 電子箭頭、孤對電子、δ±、自由基畫在最上層，依原子位置計算。
 */
import { atomTable, bondTable, elementSymbol } from "./engine";
import { drawProjection } from "./projections";
import { loadRDKit, readMol, type RDKit } from "./rdkit";
import { mapToIndex, stripMaps } from "./smiles";
import type { Annotation, ArrowItem, AtomRef, ChemItem, ChemSpec, ElectronArrow, ElectronEnd, MolItem } from "./spec";
import { chemLines, chemRuns, runsToTspans, runsWidth, textWidth, type TextRun } from "./textFormat";

const BOND = 34;
const PAD = 15;
const MAX_ROW = 920;
const GAP = 14;
const ROW_GAP = 26;
const MARGIN = 14;
const FONT = 14;
const LABEL_H = 22;
const BRACKET = 10;
const RED = "#d22";
const FONT_FAMILY = `Helvetica, Arial, "Noto Sans TC", "Microsoft JhengHei", sans-serif`;

export interface AtomHit {
  mol: string;
  index: number;
  /** 給 JSON 參照的編號：SMILES 是對應編號（沒有時 0），molfile 是 1 起算的原子序號 */
  ref: number;
  symbol: string;
  x: number;
  y: number;
  r: number;
}
export interface BondHit {
  mol: string;
  a: number;
  b: number;
  refA: number;
  refB: number;
  order: number;
}

export interface RenderResult {
  svg: string;
  width: number;
  height: number;
  warnings: string[];
  atoms: AtomHit[];
  bonds: BondHit[];
}

interface MolDrawing {
  inner: string;
  w: number;
  h: number;
  atoms: Array<{ x: number; y: number; rx: number; ry: number; r: number; symbol: string }>;
  bonds: Array<{ a: number; b: number; order: number }>;
  refToIndex(ref: number): number | null;
  indexToRef(index: number): number;
  error?: string;
}

interface Placed {
  item: ChemItem;
  x: number;
  y: number;
  w: number;
  /** 主體（不含化合物編號）的高度 */
  h: number;
  /** 下方額外的高度（化合物編號） */
  below: number;
  svg: string;
  mol?: MolDrawing;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function molfileCoords(molblock: string): Array<[number, number]> {
  const lines = molblock.split("\n");
  const n = Number(lines[3]?.slice(0, 3));
  const out: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const l = lines[4 + i] ?? "";
    out.push([Number(l.slice(0, 10)), Number(l.slice(10, 20))]);
  }
  return out;
}

function drawMol(rdkit: RDKit, item: MolItem): MolDrawing {
  const source = item.molfile ?? item.smiles ?? "";
  const isMolfile = !!item.molfile;
  const maps = isMolfile ? null : mapToIndex(source);
  const refToIndex = (ref: number) => (isMolfile ? (ref >= 1 ? ref - 1 : null) : (maps!.get(ref) ?? null));
  const indexMaps = new Map<number, number>();
  if (maps) for (const [m, i] of maps) indexMaps.set(i, m);
  const indexToRef = (i: number) => (isMolfile ? i + 1 : (indexMaps.get(i) ?? 0));
  const fail = (error: string): MolDrawing => {
    const w = Math.min(320, Math.max(90, textWidth(source.split("\n")[0], 12) + 24));
    return {
      inner: `<rect x="1" y="1" width="${w - 2}" height="40" rx="6" fill="#fff5f5" stroke="${RED}"/><text x="${w / 2}" y="25" text-anchor="middle" font-size="12" fill="${RED}">${esc(error)}</text>`,
      w,
      h: 42,
      atoms: [],
      bonds: [],
      refToIndex,
      indexToRef,
      error,
    };
  };
  const mol = readMol(rdkit, isMolfile ? source : stripMaps(source));
  if (!mol) return fail(`畫不出來：${isMolfile ? "molfile" : source.slice(0, 40)}`);
  try {
    if (!isMolfile || !mol.has_coords()) mol.set_new_coords(true);
    const coords = molfileCoords(mol.get_molblock());
    const json = mol.get_json();
    const table = atomTable(json);
    const bonds = bondTable(json);
    const lens = bonds.map((b) => Math.hypot(coords[b.a][0] - coords[b.b][0], coords[b.a][1] - coords[b.b][1])).filter((l) => l > 1e-3);
    const avg = lens.length ? lens.reduce((s, l) => s + l, 0) / lens.length : 1.5;
    const k = BOND / avg;
    const xs = coords.map((c) => c[0]);
    const ys = coords.map((c) => c[1]);
    const w = Math.round(Math.max(44, (Math.max(...xs) - Math.min(...xs)) * k + PAD * 2 + 4));
    const h = Math.round(Math.max(40, (Math.max(...ys) - Math.min(...ys)) * k + PAD * 2));
    const all = table.map((_, i) => i);
    const details = {
      width: w,
      height: h,
      fixedBondLength: BOND,
      padding: 0.04,
      bondLineWidth: 1.6,
      clearBackground: false,
      addStereoAnnotation: !!item.showCIP,
      atoms: all,
      bonds: [],
      highlightAtomColors: Object.fromEntries(all.map((i) => [i, [1, 1, 1, 0]])),
      highlightAtomRadii: Object.fromEntries(all.map((i) => [i, 0.01])),
    };
    const raw = mol.get_svg_with_highlights(JSON.stringify(details));
    const atoms = table.map((a) => ({ x: 0, y: 0, rx: 3, ry: 3, r: 3, symbol: elementSymbol(a.z) }));
    for (const m of raw.matchAll(/<ellipse cx='([-\d.]+)' cy='([-\d.]+)' rx='([\d.]+)' ry='([\d.]+)' class='atom-(\d+)'/g)) {
      const i = Number(m[5]);
      if (!atoms[i]) continue;
      // 有元素符號的原子：強調圈約等於符號的範圍（含一點留白）；碳原子沒有符號，圈很小
      const rx = Number(m[3]) < 2 ? 3 : Number(m[3]) * 0.92;
      const ry = Number(m[4]) < 2 ? 3 : Number(m[4]) * 0.66;
      atoms[i] = { ...atoms[i], x: Number(m[1]), y: Number(m[2]), rx, ry, r: Math.max(rx, ry) };
    }
    const inner = raw
      .replace(/<\?xml[^>]*\?>/, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<ellipse[^>]*\/>/g, "")
      .replace(/^[\s\S]*?<svg[^>]*>/, "")
      .replace(/<\/svg>\s*$/, "")
      .replace(/<rect[^>]*style='opacity:1\.0;fill:#FFFFFF[^>]*\/>/, "");
    return { inner, w, h, atoms, bonds, refToIndex, indexToRef };
  } catch (e) {
    return fail(`畫不出來：${(e as Error).message.slice(0, 40)}`);
  } finally {
    mol.delete();
  }
}

function textBlock(lines: TextRun[][], cx: number, firstBaseline: number, fontSize: number, anchor = "middle"): string {
  return lines
    .map((runs, i) => `<text x="${cx.toFixed(1)}" y="${(firstBaseline + i * (fontSize + 3)).toFixed(1)}" text-anchor="${anchor}" font-size="${fontSize}" fill="#111">${runsToTspans(runs, fontSize)}</text>`)
    .join("");
}

function arrowItem(it: ArrowItem): { svg: (x: number, cy: number) => string; w: number; h: number } {
  const above = chemLines(it.above ?? "");
  const below = chemLines(it.below ?? "");
  const tw = Math.max(0, ...above.map((r) => runsWidth(r, 13)), ...below.map((r) => runsWidth(r, 13)));
  const w = Math.max(64, tw + 26);
  const h = Math.max(30, 2 * Math.max(above.length, below.length) * 16 + 18);
  const kind = it.kind ?? "forward";
  const svg = (x: number, cy: number) => {
    const x1 = x + 6;
    const x2 = x + w - 6;
    const parts: string[] = [];
    const head = (tx: number, ty: number, dir: 1 | -1, half?: "up" | "down") => {
      const bx = tx - dir * 9;
      if (!half) return `<path d="M${tx},${ty} L${bx},${ty - 4} L${bx},${ty + 4} Z" fill="#111"/>`;
      const off = half === "up" ? -5 : 5;
      return `<path d="M${tx},${ty} L${bx},${ty + off} L${bx},${ty} Z" fill="#111"/>`;
    };
    const ln = (ax: number, ay: number, bx: number, by: number) => `<line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" stroke="#111" stroke-width="1.6"/>`;
    if (kind === "equilibrium") {
      parts.push(ln(x1, cy - 3, x2 - 1, cy - 3), head(x2, cy - 3, 1, "up"));
      parts.push(ln(x1 + 1, cy + 3, x2, cy + 3), head(x1, cy + 3, -1, "down"));
    } else if (kind === "resonance") {
      parts.push(ln(x1 + 4, cy, x2 - 4, cy), head(x2, cy, 1), head(x1, cy, -1));
    } else if (kind === "retro") {
      parts.push(ln(x1, cy - 3, x2 - 8, cy - 3), ln(x1, cy + 3, x2 - 8, cy + 3));
      parts.push(`<path d="M${x2 - 12},${cy - 8} L${x2},${cy} L${x2 - 12},${cy + 8}" fill="none" stroke="#111" stroke-width="1.6"/>`);
    } else {
      parts.push(ln(x1, cy, x2 - 4, cy), head(x2, cy, 1));
    }
    const cx = x + w / 2;
    if (above.length) parts.push(textBlock(above, cx, cy - 8 - (above.length - 1) * 16, 13));
    if (below.length) parts.push(textBlock(below, cx, cy + 19, 13));
    return parts.join("");
  };
  return { svg, w, h };
}

/** 排版：回傳每個項目的位置與整張圖的大小。 */
function layout(rdkit: RDKit, items: ChemItem[], warnings: string[]) {
  type Box = Omit<Placed, "x" | "y"> & { draw: (x: number, y: number, rowCenter: number) => string };
  const boxes: Array<Box | "break"> = [];
  for (const it of items) {
    switch (it.type) {
      case "break":
        boxes.push("break");
        break;
      case "plus":
        boxes.push({ item: it, w: 22, h: 24, below: 0, svg: "", draw: (x, _y, cy) => `<text x="${x + 11}" y="${cy + 7}" text-anchor="middle" font-size="22" fill="#111">+</text>` });
        break;
      case "text": {
        const lines = it.text.split("\n").map(chemRuns);
        const w = Math.max(...lines.map((r) => runsWidth(r, FONT))) + 10;
        const h = lines.length * (FONT + 3) + 4;
        boxes.push({ item: it, w, h, below: 0, svg: "", draw: (x, _y, cy) => textBlock(lines, x + w / 2, cy + FONT * 0.35 - ((lines.length - 1) * (FONT + 3)) / 2, FONT) });
        break;
      }
      case "arrow": {
        const a = arrowItem(it);
        boxes.push({ item: it, w: a.w, h: a.h, below: 0, svg: "", draw: (x, _y, cy) => a.svg(x, cy) });
        break;
      }
      case "projection": {
        const d = drawProjection(it);
        const below = it.label ? LABEL_H : 0;
        boxes.push({
          item: it,
          w: d.w,
          h: d.h,
          below,
          svg: "",
          draw: (x, y) => `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)})">${d.svg}</g>` + (it.label ? `<text x="${(x + d.w / 2).toFixed(1)}" y="${(y + d.h + 16).toFixed(1)}" text-anchor="middle" font-size="15" font-weight="bold" fill="#111">${esc(it.label)}</text>` : ""),
        });
        break;
      }
      case "mol": {
        const m = drawMol(rdkit, it);
        if (m.error) warnings.push(`分子「${it.id}」${m.error}`);
        const br = it.bracket ? BRACKET : 0;
        const w = m.w + br * 2;
        const below = it.label ? LABEL_H : 0;
        boxes.push({
          item: it,
          w,
          h: m.h,
          below,
          svg: "",
          mol: m,
          draw: (x, y) => {
            const parts = [`<g transform="translate(${(x + br).toFixed(1)},${y.toFixed(1)})">${m.inner}</g>`];
            if (it.bracket) {
              const top = y + 2;
              const bot = y + m.h - 2;
              const l = x + 2;
              const r = x + w - 2;
              parts.push(`<path d="M${l + 7},${top} L${l},${top} L${l},${bot} L${l + 7},${bot}" fill="none" stroke="#111" stroke-width="1.5"/>`);
              parts.push(`<path d="M${r - 7},${top} L${r},${top} L${r},${bot} L${r - 7},${bot}" fill="none" stroke="#111" stroke-width="1.5"/>`);
              if (it.bracket === "ts") parts.push(`<text x="${r + 3}" y="${top + 10}" font-size="15" fill="#111">‡</text>`);
            }
            if (it.label) parts.push(`<text x="${(x + w / 2).toFixed(1)}" y="${(y + m.h + 16).toFixed(1)}" text-anchor="middle" font-size="15" font-weight="bold" fill="#111">${esc(it.label)}</text>`);
            return parts.join("");
          },
        });
        break;
      }
    }
  }

  // 分列
  const rows: Box[][] = [[]];
  let rowW = 0;
  for (const b of boxes) {
    if (b === "break") {
      rows.push([]);
      rowW = 0;
      continue;
    }
    const cur = rows[rows.length - 1];
    if (cur.length && rowW + GAP + b.w > MAX_ROW) {
      rows.push([]);
      rowW = 0;
    }
    rows[rows.length - 1].push(b);
    rowW += (rows[rows.length - 1].length > 1 ? GAP : 0) + b.w;
  }
  const placed: Placed[] = [];
  const svgParts: string[] = [];
  let y = MARGIN;
  let width = 0;
  for (const row of rows.filter((r) => r.length)) {
    const above = Math.max(...row.map((b) => b.h / 2));
    const below = Math.max(...row.map((b) => b.h / 2 + b.below));
    const cy = y + above;
    let x = MARGIN;
    for (const b of row) {
      const top = cy - b.h / 2;
      svgParts.push(b.draw(x, top, cy));
      placed.push({ item: b.item, x, y: top, w: b.w, h: b.h, below: b.below, svg: "", mol: b.mol });
      x += b.w + GAP;
    }
    width = Math.max(width, x - GAP + MARGIN);
    y = cy + below + ROW_GAP;
  }
  return { placed, svgParts, width: Math.ceil(width), height: Math.ceil(y - ROW_GAP + MARGIN) };
}

// ---------- 電子箭頭與標記 ----------

interface Pt {
  x: number;
  y: number;
}

/** 原子符號（橢圓）在某個方向上的邊緣距離。 */
function edge(a: { rx: number; ry: number }, ang: number): number {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  return (a.rx * a.ry) / Math.sqrt((a.ry * c) ** 2 + (a.rx * s) ** 2);
}

/** 疊加層的範圍（電子箭頭可能彎出畫布）。 */
class Bounds {
  minX = Infinity;
  minY = Infinity;
  maxX = -Infinity;
  maxY = -Infinity;
  add(x: number, y: number, pad = 0) {
    this.minX = Math.min(this.minX, x - pad);
    this.minY = Math.min(this.minY, y - pad);
    this.maxX = Math.max(this.maxX, x + pad);
    this.maxY = Math.max(this.maxY, y + pad);
  }
}

function molOffset(p: Placed): Pt {
  const br = p.item.type === "mol" && p.item.bracket ? BRACKET : 0;
  return { x: p.x + br, y: p.y };
}

function atomPos(mols: Map<string, Placed>, ref: AtomRef): { p: Pt; r: number; rx: number; ry: number; place: Placed; index: number } | null {
  const place = mols.get(ref.mol);
  const m = place?.mol;
  if (!place || !m || m.error) return null;
  const i = m.refToIndex(ref.atom);
  if (i === null || !m.atoms[i]) return null;
  const o = molOffset(place);
  const at = m.atoms[i];
  return { p: { x: o.x + at.x, y: o.y + at.y }, r: at.r, rx: at.rx, ry: at.ry, place, index: i };
}

function centroid(place: Placed): Pt {
  const m = place.mol!;
  const o = molOffset(place);
  const n = m.atoms.length || 1;
  return { x: o.x + m.atoms.reduce((s, a) => s + a.x, 0) / n, y: o.y + m.atoms.reduce((s, a) => s + a.y, 0) / n };
}

function endPoint(mols: Map<string, Placed>, end: ElectronEnd): { p: Pt; rx: number; ry: number; place?: Placed; key?: string } | string {
  if ("between" in end) {
    const a = atomPos(mols, end.between[0]);
    const b = atomPos(mols, end.between[1]);
    if (!a || !b) return "找不到 between 指定的原子";
    return { p: { x: (a.p.x + b.p.x) / 2, y: (a.p.y + b.p.y) / 2 }, rx: 2, ry: 2 };
  }
  if ("bond" in end) {
    const a = atomPos(mols, { mol: end.mol, atom: end.bond[0] });
    const b = atomPos(mols, { mol: end.mol, atom: end.bond[1] });
    if (!a || !b) return `找不到分子「${end.mol}」的鍵 ${end.bond.join("-")}`;
    const bonded = a.place.mol!.bonds.some((x) => (x.a === a.index && x.b === b.index) || (x.a === b.index && x.b === a.index));
    if (!bonded) return `分子「${end.mol}」的原子 ${end.bond[0]} 與 ${end.bond[1]} 之間沒有鍵`;
    return { p: { x: (a.p.x + b.p.x) / 2, y: (a.p.y + b.p.y) / 2 }, rx: 1, ry: 1, place: a.place };
  }
  const a = atomPos(mols, end);
  if (!a) return `找不到分子「${end.mol}」的原子 ${end.atom}`;
  return { p: a.p, rx: a.rx, ry: a.ry, place: a.place, key: `${end.mol}:${a.index}` };
}

function electronArrow(mols: Map<string, Placed>, e: ElectronArrow, i: number, warnings: string[], bounds: Bounds, taken: Map<string, number[]>): string {
  const from = endPoint(mols, e.from);
  const to = endPoint(mols, e.to);
  if (typeof from === "string" || typeof to === "string") {
    warnings.push(`電子箭頭 ${i + 1}：${typeof from === "string" ? from : to}`);
    return "";
  }
  const S0 = from.p;
  const E0 = to.p;
  const dx = E0.x - S0.x;
  const dy = E0.y - S0.y;
  const dist = Math.hypot(dx, dy) || 1;
  let nx = -dy / dist;
  let ny = dx / dist;
  // 往哪邊彎：指定的，或遠離分子中心（跨分子時往上）
  let sign: number;
  if (e.bend) sign = e.bend === "left" ? 1 : -1;
  else {
    const ref = from.place && to.place === from.place ? centroid(from.place) : null;
    const mid = { x: (S0.x + E0.x) / 2, y: (S0.y + E0.y) / 2 };
    if (ref) sign = (mid.x - ref.x) * nx + (mid.y - ref.y) * ny >= 0 ? 1 : -1;
    else sign = ny <= 0 ? 1 : -1;
  }
  nx *= sign;
  ny *= sign;
  const bulge = Math.max(16, Math.min(60, dist * 0.42));
  const C = { x: (S0.x + E0.x) / 2 + nx * bulge * 2, y: (S0.y + E0.y) / 2 + ny * bulge * 2 };
  const pull = (P: Pt, toward: Pt, a: { rx: number; ry: number }, gap: number): Pt => {
    const l = Math.hypot(toward.x - P.x, toward.y - P.y) || 1;
    const by = edge(a, Math.atan2(toward.y - P.y, toward.x - P.x)) + gap;
    return { x: P.x + ((toward.x - P.x) / l) * by, y: P.y + ((toward.y - P.y) / l) * by };
  };
  const S = pull(S0, C, from, 3);
  const E = pull(E0, C, to, 4);
  // 記下箭頭接在原子的方向，δ±、孤對電子會避開
  const mark = (key: string | undefined, P: Pt, Q: Pt) => {
    if (key) taken.set(key, [...(taken.get(key) ?? []), Math.atan2(Q.y - P.y, Q.x - P.x)]);
  };
  mark(from.key, S0, S);
  mark(to.key, E0, E);
  // 二次曲線的頂點約在 (S + 2C + E) / 4
  bounds.add(S.x, S.y, 4);
  bounds.add(E.x, E.y, 6);
  bounds.add((S.x + 2 * C.x + E.x) / 4, (S.y + 2 * C.y + E.y) / 4, 4);
  const color = e.color ?? RED;
  // 箭頭方向：曲線在終點的切線（終點 − 控制點）
  const tl = Math.hypot(E.x - C.x, E.y - C.y) || 1;
  const tx = (E.x - C.x) / tl;
  const ty = (E.y - C.y) / tl;
  const px = -ty;
  const py = tx;
  const L = 9;
  const W = 4.2;
  const back = { x: E.x - tx * L, y: E.y - ty * L };
  const f = (n: number) => n.toFixed(1);
  let head: string;
  if (e.kind === "single") {
    // 魚鉤：只有外側一邊
    const side = (C.x - E.x) * px + (C.y - E.y) * py > 0 ? -1 : 1;
    head = `<path d="M${f(E.x)},${f(E.y)} L${f(back.x + px * W * 1.2 * side)},${f(back.y + py * W * 1.2 * side)}" stroke="${color}" stroke-width="1.6" fill="none" stroke-linecap="round"/>`;
  } else {
    head = `<path d="M${f(E.x)},${f(E.y)} L${f(back.x + px * W)},${f(back.y + py * W)} L${f(back.x - px * W)},${f(back.y - py * W)} Z" fill="${color}"/>`;
  }
  const endLine = e.kind === "single" ? E : { x: E.x - tx * (L - 2), y: E.y - ty * (L - 2) };
  return `<path d="M${f(S.x)},${f(S.y)} Q${f(C.x)},${f(C.y)} ${f(endLine.x)},${f(endLine.y)}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round"/>${head}`;
}

/** 原子周圍最空的方向（避開鍵與已放的標記）。 */
function freeDirections(m: MolDrawing, index: number, count: number, taken: number[]): number[] {
  const a = m.atoms[index];
  const used = [...taken];
  for (const b of m.bonds) {
    const other = b.a === index ? b.b : b.b === index ? b.a : -1;
    if (other < 0) continue;
    used.push(Math.atan2(m.atoms[other].y - a.y, m.atoms[other].x - a.x));
  }
  const out: number[] = [];
  for (let k = 0; k < count; k++) {
    let best = -Math.PI / 2;
    let bestGap = -1;
    for (let s = 0; s < 36; s++) {
      const ang = -Math.PI / 2 + (s * Math.PI) / 18;
      const gap = used.length ? Math.min(...used.map((u) => Math.abs(Math.atan2(Math.sin(ang - u), Math.cos(ang - u))))) : Math.PI;
      if (gap > bestGap + 1e-6) {
        bestGap = gap;
        best = ang;
      }
    }
    out.push(best);
    used.push(best);
  }
  return out;
}

function annotationSvg(mols: Map<string, Placed>, an: Annotation, i: number, warnings: string[], taken: Map<string, number[]>, bounds: Bounds): string {
  const a = atomPos(mols, an);
  if (!a) {
    warnings.push(`標記 ${i + 1}：找不到分子「${an.mol}」的原子 ${an.atom}`);
    return "";
  }
  const m = a.place.mol!;
  const key = `${an.mol}:${a.index}`;
  const used = taken.get(key) ?? [];
  const parts: string[] = [];
  const f = (n: number) => n.toFixed(1);
  const dirs = (n: number) => {
    const d = freeDirections(m, a.index, n, used);
    used.push(...d);
    return d;
  };
  const lp = Math.max(0, Math.min(3, Math.round(an.lonePairs ?? 0)));
  for (const ang of lp ? dirs(lp) : []) {
    const d = edge(a, ang) + 4;
    const cx = a.p.x + Math.cos(ang) * d;
    const cy = a.p.y + Math.sin(ang) * d;
    const ox = -Math.sin(ang) * 2.8;
    const oy = Math.cos(ang) * 2.8;
    parts.push(`<circle cx="${f(cx + ox)}" cy="${f(cy + oy)}" r="1.5" fill="#111"/><circle cx="${f(cx - ox)}" cy="${f(cy - oy)}" r="1.5" fill="#111"/>`);
    bounds.add(cx, cy, 5);
  }
  if (an.radical) {
    const [ang] = dirs(1);
    const d = edge(a, ang) + 4;
    parts.push(`<circle cx="${f(a.p.x + Math.cos(ang) * d)}" cy="${f(a.p.y + Math.sin(ang) * d)}" r="2" fill="#111"/>`);
    bounds.add(a.p.x + Math.cos(ang) * d, a.p.y + Math.sin(ang) * d, 4);
  }
  if (an.partial) {
    const [ang] = dirs(1);
    const d = edge(a, ang) + 10;
    bounds.add(a.p.x + Math.cos(ang) * d, a.p.y + Math.sin(ang) * d, 12);
    parts.push(
      `<text x="${f(a.p.x + Math.cos(ang) * d)}" y="${f(a.p.y + Math.sin(ang) * d + 4)}" text-anchor="middle" font-size="12" fill="#1d4ed8"><tspan font-style="italic">δ</tspan>${an.partial === "-" ? "−" : "+"}</text>`,
    );
  }
  if (an.note) {
    const [ang] = dirs(1);
    const d = edge(a, ang) + 12;
    bounds.add(a.p.x + Math.cos(ang) * d, a.p.y + Math.sin(ang) * d, 14);
    parts.push(`<text x="${f(a.p.x + Math.cos(ang) * d)}" y="${f(a.p.y + Math.sin(ang) * d + 4)}" text-anchor="middle" font-size="11" fill="#555">${esc(an.note)}</text>`);
  }
  taken.set(key, used);
  return parts.join("");
}

/** 畫出化學圖。warnings：畫不出來的分子、找不到的原子等（給 AI 修正用）。 */
export async function renderChem(spec: ChemSpec): Promise<RenderResult> {
  return renderChemWith(await loadRDKit(), spec);
}

export function renderChemWith(rdkit: RDKit, spec: ChemSpec): RenderResult {
  const warnings: string[] = [];
  const { placed, svgParts, width, height } = layout(rdkit, spec.items, warnings);
  const mols = new Map<string, Placed>();
  for (const p of placed) if (p.item.type === "mol") mols.set(p.item.id, p);
  const overlay: string[] = [];
  const taken = new Map<string, number[]>();
  const bounds = new Bounds();
  // 先畫電子箭頭再放標記：標記才會避開箭頭的方向
  const arrows = (spec.electrons ?? []).map((e, i) => electronArrow(mols, e, i, warnings, bounds, taken));
  (spec.annotations ?? []).forEach((an, i) => overlay.push(annotationSvg(mols, an, i, warnings, taken, bounds)));
  overlay.push(...arrows);
  // 疊加層超出畫布時，整張圖往右下移、畫布放大
  const dx = Number.isFinite(bounds.minX) ? Math.max(0, Math.ceil(4 - bounds.minX)) : 0;
  const dy = Number.isFinite(bounds.minY) ? Math.max(0, Math.ceil(4 - bounds.minY)) : 0;

  const atoms: AtomHit[] = [];
  const bonds: BondHit[] = [];
  for (const [id, p] of mols) {
    const m = p.mol!;
    if (m.error) continue;
    const o = molOffset(p);
    m.atoms.forEach((a, i) => atoms.push({ mol: id, index: i, ref: m.indexToRef(i), symbol: a.symbol, x: o.x + a.x + dx, y: o.y + a.y + dy, r: a.r }));
    m.bonds.forEach((b) => bonds.push({ mol: id, a: b.a, b: b.b, refA: m.indexToRef(b.a), refB: m.indexToRef(b.b), order: b.order }));
  }
  const w = Math.max(width, Number.isFinite(bounds.maxX) ? Math.ceil(bounds.maxX + 4) : 0, 40) + dx;
  const h = Math.max(height, Number.isFinite(bounds.maxY) ? Math.ceil(bounds.maxY + 4) : 0, 30) + dy;
  const body = `${svgParts.join("")}${overlay.join("")}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family='${FONT_FAMILY}'><rect width="${w}" height="${h}" fill="#ffffff"/>${dx || dy ? `<g transform="translate(${dx},${dy})">${body}</g>` : body}</svg>`;
  return { svg, width: w, height: h, warnings, atoms, bonds };
}
