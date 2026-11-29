// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 把幾個範例繪圖 spec 渲染成 PNG（scripts/out/），用來目視檢查繪圖 DSL。
 * 執行：npx tsx scripts/render-samples.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { Resvg } from "@resvg/resvg-js";
import { renderFigure, type FigureSpec } from "../src/figure/dsl";

const s3 = Math.sqrt(3);
const samples: Record<string, FigureSpec> = {
  hexagon: {
    elements: [
      { type: "point", at: [0, 0], name: "D", labelPos: "s" },
      { type: "point", at: [-1, 0], name: "C", labelPos: "s" },
      { type: "point", at: [-1.5, s3 / 2], name: "B", labelPos: "w" },
      { type: "point", at: [-1, s3], name: "A", labelPos: "nw" },
      { type: "point", at: [0, s3], name: "F", labelPos: "ne" },
      { type: "point", at: [0.5, s3 / 2], name: "E", labelPos: "e" },
      { type: "point", at: [2, 0], name: "H", labelPos: "s" },
      { type: "point", at: [-0.4, s3 * 1.4], name: "G", labelPos: "w" },
      { type: "polygon", points: ["A", "B", "C", "D", "E", "F"] },
      { type: "segment", from: "G", to: "E" },
      { type: "segment", from: "E", to: "H" },
      { type: "line", through: ["C", "H"] },
      { type: "angle", vertex: "D", from: "H", to: "E", label: "$60^\\circ$" },
      { type: "angle", vertex: "E", from: "D", to: "H", right: true },
      { type: "text", at: [1.2, 1.4], text: "內角 $\\theta = 150^\\circ$" },
    ],
  },
  heating: {
    width: 520,
    height: 360,
    view: { xMin: 0, xMax: 560, yMin: 0, yMax: 115, aspect: "fit" },
    axes: { x: { label: "$t$ (s)", step: 100 }, y: { label: "$T$ (°C)", step: 20 }, grid: true },
    elements: [
      { type: "function", expr: "40 + 60*x/500", domain: [0, 500], label: "甲", style: { color: "#dc2626" } },
      { type: "function", expr: "20 + 60*x/500", domain: [0, 500], label: "乙", style: { color: "#2563eb" } },
      { type: "function", expr: "20 + 50*x/500", domain: [0, 500], label: "丙", style: { color: "#059669" } },
      { type: "segment", from: [500, 0], to: [500, 100], style: { dashed: true, color: "#6b7280", width: 1 } },
      { type: "text", at: [250, 108], text: "$\\Delta T_{\\text{甲}} = \\Delta T_{\\text{乙}} = 60$", size: 14 },
    ],
  },
  parabola: {
    view: { xMin: -11, xMax: 2, yMin: -40, yMax: 5, aspect: "fit" },
    axes: { x: {}, y: {}, grid: false },
    elements: [
      { type: "function", expr: "-(x+5)^2-20", label: "$y=-(x+5)^2-20$", style: { color: "#7c3aed" } },
      { type: "point", at: [-5, -20], name: "V", label: "頂點 $(-5,-20)$", labelPos: "n" },
    ],
  },
  box3d: {
    axes3d: { length: 4.5 },
    elements: [
      { type: "point3d", at: [0, 0, 0], name: "O", hidden: true, label: "" },
      { type: "polygon3d", points: [[0, 0, 0], [0, 3, 0], [0, 3, 2], [0, 0, 2]], style: { fill: "#dbeafe", opacity: 0.7 } },
      { type: "polygon3d", points: [[2, 0, 0], [2, 3, 0], [2, 3, 2], [2, 0, 2]], style: { fill: "#bfdbfe", opacity: 0.7 } },
      { type: "segment3d", from: [0, 0, 2], to: [2, 0, 2] },
      { type: "segment3d", from: [0, 3, 2], to: [2, 3, 2] },
      { type: "segment3d", from: [0, 3, 0], to: [2, 3, 0] },
      { type: "segment3d", from: [0, 0, 0], to: [2, 0, 0], style: { dashed: true } },
      { type: "point3d", at: [2, 3, 2], name: "P", label: "$P(2,3,2)$" },
    ],
  },
  chem: {
    width: 420,
    height: 140,
    view: { xMin: 0, xMax: 10, yMin: 0, yMax: 3, aspect: "fit" },
    elements: [{ type: "text", at: [5, 1.2], text: "$\\ce{CH4 + 2O2 -> CO2 + 2H2O}$", size: 22 }],
  },
};

mkdirSync("scripts/out", { recursive: true });
for (const [name, spec] of Object.entries(samples)) {
  const r = renderFigure(spec);
  writeFileSync(`scripts/out/${name}.svg`, r.svg);
  const png = new Resvg(r.svg, { font: { loadSystemFonts: true, defaultFontFamily: "Microsoft JhengHei" }, background: "white" }).render().asPng();
  writeFileSync(`scripts/out/${name}.png`, png);
  console.log(name, r.width, r.height, r.warnings.length ? r.warnings : "ok");
}
