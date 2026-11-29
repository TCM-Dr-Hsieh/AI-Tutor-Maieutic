// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 在 Node 裡跑白板 agent（不開瀏覽器），用真的模型 API 測一整段對話。
 *
 * 執行：npx tsx scripts/agent-smoke.ts [題目資料夾] [對話腳本...]
 *   例：npx tsx scripts/agent-smoke.ts example/math/115-q15-polygon hint step "我覺得 n 是 10" step
 *   腳本：hint / step / reveal 代表快速按鈕；其他文字代表學生打的訊息（自由對話）；
 *         以 "board:" 開頭代表學生在白板文末手打一行（例如 "board:正六邊形內角是 120 度"）。
 * 金鑰：讀取 .env.local 的 DEV_OPENROUTER_KEY，或環境變數 OPENROUTER_API_KEY。
 * 輸出：scripts/out/smoke-<時間>/（白板 note.md、圖檔、trace.json）
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { runAgentTurn, type HistoryTurn } from "../src/agent/loop";
import { generateImage } from "../src/agent/openrouter";
import type { AgentMode, WhiteboardHost } from "../src/agent/tools";
import { parseFrontMatter } from "../src/lib/frontMatter";
import { formatTimelineForAI, makeCheckpoint, type Checkpoint, type EditSource } from "../src/lib/history";
import { dataUrlBytes, imageSize } from "../src/lib/imageSize";
import { DEFAULT_SETTINGS } from "../src/lib/settings";

function apiKey(): string {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  if (existsSync(".env.local")) {
    const m = /^DEV_OPENROUTER_KEY=(.+)$/m.exec(readFileSync(".env.local", "utf8"));
    if (m) return m[1].trim();
  }
  throw new Error("找不到金鑰：請設定 .env.local 的 DEV_OPENROUTER_KEY");
}

function svgToPng(svg: string): string {
  const png = new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: "Microsoft JhengHei" }, background: "white", fitTo: { mode: "zoom", value: 1.5 } }).render().asPng();
  return `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
}

const [dir = "example/math/115-q15-polygon", ...script] = process.argv.slice(2);
const steps = script.length ? script : ["hint", "step"];
const q = parseFrontMatter(readFileSync(join(dir, "question.md"), "utf8"));
const a = existsSync(join(dir, "answer.md")) ? parseFrontMatter(readFileSync(join(dir, "answer.md"), "utf8")) : { meta: {}, body: "" };
const problemImages: Array<{ label: string; dataUrl: string }> = [];
for (const m of q.body.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)) {
  const file = join(dir, m[2]);
  if (existsSync(file)) problemImages.push({ label: `題目附圖 ${m[1]}（${m[2]}）`, dataUrl: `data:image/png;base64,${readFileSync(file).toString("base64")}` });
}

const outDir = join("scripts/out", `smoke-${new Date().toISOString().replace(/[:.]/g, "-")}`);
mkdirSync(join(outDir, "figures"), { recursive: true });

const llm = { apiKey: apiKey(), baseUrl: DEFAULT_SETTINGS.baseUrl };
let board = "";
const figures = new Map<string, string>();
const checkpoints: Checkpoint[] = [];
const checkpoint = (source: EditSource, note?: string) => {
  const cp = makeCheckpoint(checkpoints, board, source, note);
  if (cp) checkpoints.push(cp);
};

const host: WhiteboardHost = {
  getMarkdown: () => board,
  applyAgentEdit(md, note) {
    board = md;
    checkpoint("agent", note);
  },
  saveFigure(path, svg) {
    figures.set(path, svg);
    writeFileSync(join(outDir, path), svg);
  },
  getFigure: (path) => figures.get(path),
  svgToPng: async (svg) => svgToPng(svg),
  async generateImage(prompt, ref) {
    const dataUrl = await generateImage(llm, DEFAULT_SETTINGS.imageModel, prompt, ref ? [ref] : []);
    const size = imageSize(dataUrlBytes(dataUrl)) ?? { width: 1024, height: 1024 };
    return { dataUrl, ...size };
  },
};

const history: HistoryTurn[] = [];
const log: unknown[] = [];
for (const s of steps) {
  let mode: AgentMode = "chat";
  let userText = s;
  if (s.startsWith("board:")) {
    board = board ? `${board}\n${s.slice(6)}` : s.slice(6);
    checkpoint("typing");
    console.log(`\n✏️ 學生在白板寫：${s.slice(6)}`);
    continue;
  }
  if (s === "hint" || s === "step" || s === "reveal") {
    mode = s;
    userText = ({ hint: "給我一點解題提示，但不要幫我自動更新白板", step: "幫我自動更新白板，並告訴我這一次步驟的思路", reveal: "我想看完整詳解" } as Record<string, string>)[s];
  }
  console.log(`\n================ 學生（${mode}）：${userText}`);
  const t0 = Date.now();
  const res = await runAgentTurn({
    llm,
    model: DEFAULT_SETTINGS.agentModel,
    protocol: (process.env.PROTOCOL as "native" | "json" | undefined) ?? "auto",
    maxSteps: 10,
    problem: { title: q.meta.title ?? dir, question: q.body, answer: a.body, meta: q.meta },
    problemImages,
    history,
    mode,
    userText,
    timeline: formatTimelineForAI(checkpoints),
    host,
    onTrace: (t) => console.log(`  · [${t.kind}] ${t.title}${t.kind === "error" ? `\n    ${t.detail?.slice(0, 300)}` : ""}`),
  });
  console.log(`---- AI 回覆（${res.protocol}，${res.steps} 步，${((Date.now() - t0) / 1000).toFixed(1)} 秒）：\n${res.reply}`);
  console.log(`---- 白板：\n${board || "（空）"}`);
  history.push({ user: userText, mode, reply: res.reply, actions: res.actions });
  log.push({ mode, userText, ...res });
}

writeFileSync(join(outDir, "note.md"), board);
writeFileSync(join(outDir, "trace.json"), JSON.stringify(log, null, 2));
writeFileSync(join(outDir, "history.json"), JSON.stringify(checkpoints, null, 2));
for (const [path, svg] of figures) writeFileSync(join(outDir, path.replace(/\.svg$/, ".png")), Buffer.from(svgToPng(svg).split(",")[1], "base64"));
console.log(`\n輸出：${outDir}（${readdirSync(join(outDir, "figures")).length} 個圖檔）`);
