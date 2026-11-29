// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 觸控筆的筆跡（SPEC §11.5）：每一點有自己的寬度（跟著壓力），算出填滿的外框路徑。
 * 純計算（不依賴 Fabric），圖案視窗的筆（pressureBrush.ts）用它。
 */

/** 壓力（0～1）→ 筆寬的倍數：和手寫視窗一樣 0.4～1.6 倍 */
export const pressureFactor = (p: number) => 0.4 + Math.min(1, Math.max(0, p)) * 1.2;

export interface WidthPoint {
  x: number;
  y: number;
  /** 這一點的筆寬 */
  w: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * 一串點（每一點有自己的寬度）→ 填滿的外框路徑（SVG path data）：兩側照每一點的法線偏移半個寬度，兩端是圓頭。
 * 寬度先和前後平均（壓力的雜訊不會讓邊緣忽粗忽細）
 */
export function strokeOutline(points: WidthPoint[]): string {
  const pts = points.filter((p, i) => i === 0 || Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y) > 0.01);
  if (!pts.length) return "";
  if (pts.length === 1) {
    const { x, y } = pts[0];
    const r = Math.max(0.5, pts[0].w / 2);
    return `M ${r2(x - r)} ${r2(y)} A ${r2(r)} ${r2(r)} 0 1 0 ${r2(x + r)} ${r2(y)} A ${r2(r)} ${r2(r)} 0 1 0 ${r2(x - r)} ${r2(y)} Z`;
  }
  const w = pts.map((_, i) => {
    const a = pts[Math.max(0, i - 1)].w;
    const b = pts[i].w;
    const c = pts[Math.min(pts.length - 1, i + 1)].w;
    return Math.max(0.5, (a + 2 * b + c) / 4);
  });
  const left: Array<[number, number]> = [];
  const right: Array<[number, number]> = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    // 法線（螢幕座標 y 向下）
    const nx = -dy;
    const ny = dx;
    const h = w[i] / 2;
    left.push([pts[i].x + nx * h, pts[i].y + ny * h]);
    right.push([pts[i].x - nx * h, pts[i].y - ny * h]);
  }
  const p = (q: [number, number]) => `${r2(q[0])} ${r2(q[1])}`;
  /** 平滑的折線：每一點當控制點、走到和下一點的中點 */
  const smooth = (side: Array<[number, number]>) => {
    let d = "";
    for (let i = 1; i < side.length - 1; i++) d += ` Q ${p(side[i])} ${p([(side[i][0] + side[i + 1][0]) / 2, (side[i][1] + side[i + 1][1]) / 2])}`;
    return `${d} L ${p(side[side.length - 1])}`;
  };
  const endR = w[w.length - 1] / 2;
  const startR = w[0] / 2;
  const back = [...right].reverse();
  return `M ${p(left[0])}${smooth(left)} A ${r2(endR)} ${r2(endR)} 0 0 0 ${p(back[0])}${smooth(back)} A ${r2(startR)} ${r2(startR)} 0 0 0 ${p(left[0])} Z`;
}

/** 觸控筆的點太密時去掉一些（離上一個留下的點不到 minDist 的不要；最後一點一定留） */
export function decimateWidthPoints(points: WidthPoint[], minDist: number): WidthPoint[] {
  if (points.length < 3) return points;
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const last = out[out.length - 1];
    if (Math.hypot(points[i].x - last.x, points[i].y - last.y) >= minDist) out.push(points[i]);
  }
  out.push(points[points.length - 1]);
  return out;
}
