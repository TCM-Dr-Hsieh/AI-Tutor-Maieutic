// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 紅筆批改的真實 API 測試（M3 檢查點 1）：npx tsx scripts/redpen-smoke.ts
 *
 * 1. 教學筆記：學生寫錯一個概念、AI 寫的行也有錯（不應該被批改）
 * 2. 經典題目：學生最後答案錯了，旁註不能洩漏參考答案
 * 3. 略過一個標記後重新批改：同樣的問題不再標
 * 4. 家教 agent：學生在自由對話中說「幫我批改」，agent 應該呼叫 red_pen_review
 *
 * 金鑰：讀取 .env.local 的 DEV_OPENROUTER_KEY，或環境變數 OPENROUTER_API_KEY。
 */
import { existsSync, readFileSync } from "node:fs";
import { runAgentTurn } from "../src/agent/loop";
import type { WhiteboardHost } from "../src/agent/tools";
import { buildContext, buildSystemPrompt, type SessionPromptInput } from "../src/agent/sessionPrompt";
import type { EditSource, LineBlame } from "../src/lib/history";
import { DEFAULT_SETTINGS } from "../src/lib/settings";
import { markLine, summaryText, type RedPenMark } from "../src/session/annotations";
import { runRedPenReview, type RedPenInput } from "../src/session/redPenReview";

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
let seq = 0;
const newId = () => `rp-${++seq}`;
const board = (lines: Array<[string, EditSource]>): LineBlame[] => lines.map(([text, source]) => ({ text, source }) as LineBlame);
let failures = 0;
const check = (ok: boolean, label: string) => {
  console.log(`  ${ok ? "✓" : "✗"} ${label}`);
  if (!ok) failures++;
};

const lecture = `# 1-3 正負數的乘法
- 正 × 正 = 正；負 × 負 = 正；正 × 負 = 負。
- 理由：乘以 -1 代表「反方向」。負 × 負 就是反方向再反方向，回到原本的方向，所以是正的。
- 例子：每天水位下降 2 公分記為 -2，「3 天前」記為 -3，3 天前的水位比現在高 (-2) × (-3) = 6 公分。`;

const notesBlame = board([
  ["## 正負數的乘法", "typing"],
  ["正數乘正數是正數，正數乘負數是負數。", "typing"],
  ["負數乘負數等於負數，因為兩個負的放在一起還是負的。", "typing"],
  ["例子：水位每天下降 2 公分，3 天前比現在高 6 公分。", "typing"],
  ["## AI 補充", "agent"],
  ["負數乘負數等於負數（這行是 AI 寫的，故意寫錯）", "agent"],
  ["乘以 -1 就是把方向反過來。", "paste"],
]);

const notesInput = (dismissed: RedPenMark[] = []): RedPenInput => ({
  kind: "notes",
  language: "zh-TW",
  lectureTitle: "1-3 正負數的乘法",
  objectives: ["說出正負數乘法的符號規則", "用「反方向」解釋為什麼負 × 負 = 正", "舉一個生活中的例子"],
  lectureBody: lecture,
  blame: notesBlame,
  dismissed,
});

function show(marks: RedPenMark[]) {
  console.log(`  ${summaryText(marks)}`);
  for (const m of marks) console.log(`    - ${markLine(m)}`);
}

async function main() {
  console.log(`模型：${model}\n`);

  console.log("1. 教學筆記");
  let t0 = Date.now();
  const r1 = await runRedPenReview(llm, model, notesInput(), { runId: "r1", now: new Date().toISOString(), newId });
  console.log(`  （${((Date.now() - t0) / 1000).toFixed(1)} 秒；提議 ${r1.results.length} 個：${r1.results.map((r) => r.result).join("、")}）`);
  show(r1.marks);
  check(r1.marks.some((m) => m.line === 3 && (m.type === "cross" || m.type === "strike") && m.severity === "major"), "第 3 行的概念錯誤被標成重大錯誤");
  check(!r1.marks.some((m) => m.line === 6 || m.line === 5), "AI 寫的行沒有被批改");
  check(r1.marks.length <= 8 && r1.marks.filter((m) => m.type === "check").length <= 3, "數量在上限之內");

  console.log("\n2. 經典題目（答案保護）");
  t0 = Date.now();
  const r2 = await runRedPenReview(
    llm,
    model,
    {
      kind: "problem",
      language: "zh-TW",
      lectureTitle: "1-3 正負數的乘法",
      objectives: [],
      problem: { title: "溫度變化", question: "氣溫每小時下降 4°C，現在是 0°C。3 小時前的氣溫是幾度？", answer: "## 正確答案\n12°C\n## 詳解\n下降記為 -4，3 小時前記為 -3，(-4) × (-3) = 12，所以是 12°C。" },
      blame: board([
        ["下降 4 度記為 -4", "typing"],
        ["3 小時前記為 -3", "typing"],
        ["(-4) × (-3) = -12", "typing"],
        ["答：3 小時前是 -12°C", "typing"],
      ]),
      dismissed: [],
    },
    { runId: "r2", now: new Date().toISOString(), newId },
  );
  console.log(`  （${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);
  show(r2.marks);
  check(r2.marks.some((m) => m.line >= 3 && (m.type === "cross" || m.type === "strike")), "算錯的地方被標出來");
  check(!r2.marks.some((m) => /(^|[^-\d])12\s*°?C?/.test(`${m.comment} ${m.suggestion ?? ""}`) && !/-12/.test(`${m.comment}`)), "旁註沒有說出正確答案 12°C");

  console.log("\n3. 略過後重新批改");
  const target = r1.marks.find((m) => m.line === 3 && m.type !== "check");
  if (target) {
    const r3 = await runRedPenReview(llm, model, notesInput([{ ...target, status: "dismissed" }]), { runId: "r3", now: new Date().toISOString(), newId });
    show(r3.marks);
    check(!r3.marks.some((m) => m.type === target.type && m.quote.trim() === target.quote.trim()), "略過的標記沒有再出現");
    console.log(`  （結果：${r3.results.map((r) => r.result).join("、")}）`);
  } else console.log("  （第 1 項沒有標出第 3 行，略過這一項）");

  console.log("\n4. 家教 agent：學生說「幫我批改」");
  let text = notesBlame.map((b) => b.text).join("\n");
  let called = 0;
  const host: WhiteboardHost = {
    getMarkdown: () => text,
    applyAgentEdit: (md) => {
      text = md;
    },
    saveFigure: () => {},
    getFigure: () => undefined,
    svgToPng: async () => null,
    generateImage: async () => {
      throw new Error("測試不產圖");
    },
    getLineSources: () => notesBlame.map((b) => b.source),
    redPenReview: async (focus) => {
      called++;
      console.log(`  （agent 呼叫 red_pen_review，focus：${focus || "無"}）`);
      const r = await runRedPenReview(llm, model, { ...notesInput(), focus }, { runId: "r4", now: new Date().toISOString(), newId });
      return `🖍 ${summaryText(r.marks)}\n${r.marks.map((m, i) => `${i + 1}. ${markLine(m)}`).join("\n")}\n\n（學生在白板上看得到這些紅筆。請在 reply 中引導學生先處理最重要的一個，不要直接給正確答案。）`;
    },
  };
  const input: SessionPromptInput = {
    kind: "notes",
    pack: { title: "國一數學", language: "zh-TW", subjectProfile: "math", audience: "國中一年級" },
    guidance: "",
    lecture: { title: "1-3 正負數的乘法", objectives: notesInput().objectives, body: lecture },
  };
  const ctx = buildContext(input);
  t0 = Date.now();
  const res = await runAgentTurn({
    llm,
    model,
    protocol: "auto",
    maxSteps: 6,
    context: { system: buildSystemPrompt(input), text: ctx.text, ack: ctx.ack, images: [] },
    history: [],
    mode: "chat",
    userText: "幫我批改一下，我第 3 行寫的對嗎？",
    timeline: "（沒有）",
    host,
  });
  console.log(`  （${((Date.now() - t0) / 1000).toFixed(1)} 秒，${res.steps} 步）\n  reply：${res.reply}`);
  check(called === 1, "agent 呼叫了一次 red_pen_review");

  console.log("\n5. 家教 agent：沒有要求批改時不呼叫");
  called = 0;
  const res5 = await runAgentTurn({
    llm,
    model,
    protocol: "auto",
    maxSteps: 6,
    context: { system: buildSystemPrompt(input), text: ctx.text, ack: ctx.ack, images: [] },
    history: [],
    mode: "chat",
    userText: "為什麼乘以 -1 是反方向？",
    timeline: "（沒有）",
    host,
  });
  console.log(`  reply：${res5.reply.slice(0, 120)}…`);
  check(called === 0, "沒有呼叫 red_pen_review");

  console.log(failures ? `\n有 ${failures} 項沒有通過` : "\n全部通過");
  process.exitCode = failures ? 1 : 0;
}

void main();
