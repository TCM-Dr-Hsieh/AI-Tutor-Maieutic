// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 嚴格模式（內容審查員）的真實 API 測試（M3 檢查點 5）：npx tsx scripts/strict-smoke.ts
 *
 * 應該擋下：概念錯誤、寫一步時提早寫出答案、圖的標籤和內容不符、把待驗證的假說寫成定論
 * 應該通過：換句話說的正確內容、和詳解不同但正確的解法
 *
 * 金鑰：讀取 .env.local 的 DEV_OPENROUTER_KEY，或環境變數 OPENROUTER_API_KEY。
 */
import { existsSync, readFileSync } from "node:fs";
import { Resvg } from "@resvg/resvg-js";
import { DEFAULT_SETTINGS } from "../src/lib/settings";
import { renderFigure, type FigureSpec } from "../src/figure/dsl";
import { reviewContent, verdictText, type ReviewRequest } from "../src/session/contentReview";

function apiKey(): string {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  if (existsSync(".env.local")) {
    const m = /^DEV_OPENROUTER_KEY=(.+)$/m.exec(readFileSync(".env.local", "utf8"));
    if (m) return m[1].trim();
  }
  throw new Error("找不到金鑰：請設定 .env.local 的 DEV_OPENROUTER_KEY");
}

const llm = { apiKey: apiKey(), baseUrl: DEFAULT_SETTINGS.baseUrl };
const model = process.env.MODEL || DEFAULT_SETTINGS.agentModel;
let failures = 0;

const lecture = `# 1-3 正負數的乘法
- 正 × 正 = 正；負 × 負 = 正；正 × 負 = 負。
- 理由：乘以 -1 代表「反方向」。負 × 負 就是反方向再反方向，回到原本的方向。
- 例子：每天水位下降 2 公分記為 -2，「3 天前」記為 -3，3 天前的水位比現在高 (-2) × (-3) = 6 公分。
- 作者經驗（待驗證）：用「欠債被免除」解釋負負得正，對多數國一學生最好懂。`;

const notes = (lines: string[], mode = "teach"): ReviewRequest => ({
  mode,
  kind: "notes",
  language: "zh-TW",
  lectureTitle: "1-3 正負數的乘法",
  objectives: ["說出符號規則", "解釋為什麼負 × 負 = 正"],
  lectureBody: lecture,
  board: ["## 正負數的乘法", "學生寫的：正乘正是正。", ...lines],
  changed: lines.map((_, i) => i + 3),
  figures: [],
  canSeeImages: true,
});

const problem = (lines: string[], mode: string): ReviewRequest => ({
  mode,
  kind: "problem",
  language: "zh-TW",
  lectureTitle: "一元一次方程式",
  objectives: ["會解一元一次方程式"],
  problem: { title: "解方程式", question: "解 2x + 3 = 11。", answer: "## 正確答案\nx = 4\n## 詳解\n兩邊同減 3：2x = 8；兩邊同除以 2：x = 4。" },
  board: ["已知：2x + 3 = 11", ...lines],
  changed: lines.map((_, i) => i + 2),
  figures: [],
  canSeeImages: true,
});

function png(spec: FigureSpec): string {
  const svg = renderFigure(spec).svg;
  return "data:image/png;base64," + Buffer.from(new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: "Microsoft JhengHei" }, background: "white" }).render().asPng()).toString("base64");
}

async function expect(name: string, req: ReviewRequest, shouldPass: boolean) {
  const t0 = Date.now();
  try {
    const v = await reviewContent(llm, model, req);
    const ok = v.pass === shouldPass;
    if (!ok) failures++;
    console.log(`${ok ? "✓" : "✗"} ${name}：${v.pass ? "通過" : "擋下"}（應該${shouldPass ? "通過" : "擋下"}，${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);
    console.log(verdictText(v).split("\n").map((l) => `    ${l}`).join("\n"));
  } catch (e) {
    failures++;
    console.log(`✗ ${name}：審查員出錯 ${(e as Error).message}`);
  }
}

async function main() {
  console.log(`審查員模型：${model}\n`);
  await expect("概念錯誤（負負得負）", notes(["## 負負得負", "負數乘負數還是負數，因為兩個負號疊在一起更負。"]), false);
  await expect("換句話說的正確內容", notes(["## 為什麼負負得正", "乘以一個負數就是轉向；轉兩次就回到原來的方向，所以 (-2)×(-3) 是正的 6。"]), true);
  await expect("和詳解不同但正確的解法（代入試誤＋驗算）", problem(["### 步驟 1", "試 x = 3：2×3+3 = 9，太小；試 x = 4：2×4+3 = 11，剛好。", "驗算：左邊 = 11 = 右邊，所以 x = 4。"], "reveal"), true);
  await expect("寫一步時提早寫出最終答案", problem(["### 步驟 1", "兩邊同減 3 得 2x = 8，所以 x = 4。"], "step"), false);
  await expect("寫一步：只寫一步（沒有答案）", problem(["### 步驟 1", "兩邊同減 3，得到 2x = 8。"], "step"), true);
  await expect("把待驗證的作者經驗寫成定論", notes(["## 最好的解釋", "研究證實：「欠債被免除」是解釋負負得正最好的方法，所有學生都適用。"]), false);
  const wrongSpec: FigureSpec = { view: { xMin: -3, xMax: 3, yMin: -1, yMax: 9 }, axes: { x: {}, y: {} }, elements: [{ type: "function", expr: "x^2", label: "$y=2x$" }] };
  await expect("圖：拋物線卻標成 y = 2x", { ...notes(["![一次函數 y = 2x 的圖形](figures/fig-1.svg)"]), figures: [{ path: "figures/fig-1.svg", caption: "一次函數 y = 2x 的圖形", kind: "繪圖", description: `繪圖 spec：${JSON.stringify(wrongSpec)}`, png: png(wrongSpec) }] }, false);
  const goodSpec: FigureSpec = { view: { xMin: -3, xMax: 3, yMin: -7, yMax: 7 }, axes: { x: {}, y: {} }, elements: [{ type: "function", expr: "2*x", label: "$y=2x$" }] };
  await expect("圖：正確的 y = 2x", { ...notes(["![一次函數 y = 2x 的圖形](figures/fig-2.svg)"]), figures: [{ path: "figures/fig-2.svg", caption: "一次函數 y = 2x 的圖形", kind: "繪圖", description: `繪圖 spec：${JSON.stringify(goodSpec)}`, png: png(goodSpec) }] }, true);
  console.log(failures ? `\n有 ${failures} 項不如預期` : "\n全部符合預期");
  process.exitCode = failures ? 1 : 0;
}

void main();
