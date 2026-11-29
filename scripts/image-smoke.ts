// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 圖片功能的真實 API 測試（M3 檢查點 3）：npx tsx scripts/image-smoke.ts [輸出資料夾]
 *
 * 1. 產一張 AI 圖（心臟剖面）
 * 2. AI 微調：改寫 prompt，原圖當參考圖重畫（「背景改成淡藍色」），比較兩張圖
 * 3. 重新標註：標籤故意放錯位置，請能看圖的模型重新放好，輸出加上標籤的圖
 *
 * 產生的圖寫到輸出資料夾（預設 playground/image-smoke），請人工看一下。
 * 金鑰：讀取 .env.local 的 DEV_OPENROUTER_KEY，或環境變數 OPENROUTER_API_KEY。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { generateImage } from "../src/agent/openrouter";
import { DEFAULT_SETTINGS } from "../src/lib/settings";
import { imageFigureSvg, type Label } from "../src/figure/imageFigure";
import { refinePrompt } from "../src/figure/refine";
import { relabelImage } from "../src/figure/relabel";

function apiKey(): string {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  if (existsSync(".env.local")) {
    const m = /^DEV_OPENROUTER_KEY=(.+)$/m.exec(readFileSync(".env.local", "utf8"));
    if (m) return m[1].trim();
  }
  throw new Error("找不到金鑰：請設定 .env.local 的 DEV_OPENROUTER_KEY");
}

const out = process.argv[2] ?? "playground/image-smoke";
mkdirSync(out, { recursive: true });
const llm = { apiKey: apiKey(), baseUrl: DEFAULT_SETTINGS.baseUrl };
const model = DEFAULT_SETTINGS.agentModel;
const imageModel = process.env.IMAGE_MODEL || DEFAULT_SETTINGS.imageModel;

function saveDataUrl(name: string, url: string): string {
  const m = /^data:image\/(\w+);base64,(.+)$/.exec(url);
  if (!m) throw new Error("不是 base64 圖片");
  const file = join(out, `${name}.${m[1] === "jpeg" ? "jpg" : m[1]}`);
  writeFileSync(file, Buffer.from(m[2], "base64"));
  return file;
}

function savePng(name: string, svg: string): string {
  const png = new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: "Microsoft JhengHei" }, background: "white", fitTo: { mode: "zoom", value: 1.5 } }).render().asPng();
  const file = join(out, `${name}.png`);
  writeFileSync(file, png);
  return file;
}

async function size(url: string): Promise<{ width: number; height: number }> {
  const b = Buffer.from(url.split(",")[1], "base64");
  if (b[0] === 0x89) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  // JPEG：找 SOF 標記
  for (let i = 2; i < b.length; ) {
    if (b[i] !== 0xff) break;
    const marker = b[i + 1];
    const len = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
    i += 2 + len;
  }
  return { width: 1024, height: 1024 };
}

async function main() {
  console.log(`產圖模型：${imageModel}；文字／看圖模型：${model}\n`);
  const original = "Clean educational textbook illustration of a human heart cross-section showing the four chambers, aorta and pulmonary artery, soft colors, white background, no text, no letters, no numbers, no labels, no watermark";
  let t0 = Date.now();
  const first = await generateImage(llm, imageModel, original, []);
  console.log(`1. 產圖（${((Date.now() - t0) / 1000).toFixed(1)} 秒）→ ${saveDataUrl("1-original", first)}`);

  t0 = Date.now();
  const prompt = await refinePrompt(llm, model, original, "心臟剖面", "背景改成淡藍色，主動脈畫粗一點", "自然科學");
  console.log(`2. 改寫後的 prompt（${((Date.now() - t0) / 1000).toFixed(1)} 秒）：\n   ${prompt}`);
  t0 = Date.now();
  const refined = await generateImage(llm, imageModel, prompt, [first]);
  console.log(`   以原圖為參考重畫（${((Date.now() - t0) / 1000).toFixed(1)} 秒）→ ${saveDataUrl("2-refined", refined)}`);
  const okPrompt = /no text/i.test(prompt) && /(blue|light blue)/i.test(prompt) && /aort/i.test(prompt);
  console.log(`   ${okPrompt ? "✓" : "✗"} prompt 保留原圖內容、寫進要改的地方、結尾加 no text`);

  // 3. 標籤故意放錯
  const wrong: Label[] = [
    { text: "左心室", at: [0.05, 0.05], pointTo: [0.1, 0.1] },
    { text: "右心房", at: [0.9, 0.9], pointTo: [0.95, 0.95] },
    { text: "主動脈", at: [0.05, 0.9], pointTo: [0.1, 0.95] },
  ];
  const dims = await size(refined);
  t0 = Date.now();
  const placed = await relabelImage(llm, model, refined, wrong);
  console.log(`3. 重新標註（${((Date.now() - t0) / 1000).toFixed(1)} 秒）：`);
  for (const l of placed) console.log(`   ${l.text}：文字 [${l.at.join(", ")}]，指向 [${l.pointTo?.join(", ") ?? "-"}]`);
  console.log(`   加上標籤的圖 → ${savePng("3-relabeled", imageFigureSvg({ dataUrl: refined, ...dims }, placed))}`);
  console.log(`   放錯位置的對照 → ${savePng("3-wrong", imageFigureSvg({ dataUrl: refined, ...dims }, wrong))}`);
  const moved = placed.every((l, i) => Math.hypot((l.pointTo?.[0] ?? 0) - wrong[i].pointTo![0], (l.pointTo?.[1] ?? 0) - wrong[i].pointTo![1]) > 0.15);
  console.log(`   ${moved ? "✓" : "✗"} 每個標籤都移到新的位置（請看圖確認指得對不對）`);
}

void main();
