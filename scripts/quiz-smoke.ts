// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 涵蓋度檢查員與口試官的真實 API 測試（M3 檢查點 2）：npx tsx scripts/quiz-smoke.ts
 *
 * 1. 涵蓋度：學生講清楚一個目標、講錯一個、另一個只有 AI 教過
 * 2. 口試（好學生）：用 AI 扮演答得好的學生，看口試官是否在 3 題左右結束
 * 3. 口試（不穩的學生）：把負負得正講錯，看口試官是否追問、最多 5 題，回饋不直接公布答案
 * 4. 家教 agent：學生說「考考我」時呼叫 start_quiz；問問題時不呼叫
 *
 * 金鑰：讀取 .env.local 的 DEV_OPENROUTER_KEY，或環境變數 OPENROUTER_API_KEY。
 */
import { existsSync, readFileSync } from "node:fs";
import { runAgentTurn } from "../src/agent/loop";
import { chatCompletion } from "../src/agent/openrouter";
import type { WhiteboardHost } from "../src/agent/tools";
import { buildContext, buildSystemPrompt, type SessionPromptInput } from "../src/agent/sessionPrompt";
import type { EditSource, LineBlame } from "../src/lib/history";
import { DEFAULT_SETTINGS } from "../src/lib/settings";
import { COVERAGE_ICON, COVERAGE_LABEL, coverageState, runCoverageCheck } from "../src/session/coverage";
import { answered, applyAnswer, examinerAnswer, examinerStart, examinerText, newQuiz, RESULT_BADGE, type ExaminerInput, type QuizRecord } from "../src/session/quiz";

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
const objectives = ["說出正負數乘法的符號規則", "用「反方向」解釋為什麼負 × 負 = 正", "舉一個生活中的例子"];

const notes = board([
  ["## 正負數的乘法", "typing"],
  ["正乘正是正，正乘負是負，負乘負是正，同號得正、異號得負。", "typing"],
  ["負乘負是正，因為負的東西很多就變正了。", "typing"],
  ["## AI 補充：生活例子", "agent"],
  ["水位每天下降 2 公分記為 -2，3 天前記為 -3，3 天前比現在高 (-2) × (-3) = 6 公分。", "agent"],
]);

const examInput = (blame: LineBlame[]): ExaminerInput => ({ language: "zh-TW", audience: "國中一年級", lectureTitle: "1-3 正負數的乘法", objectives, lectureBody: lecture, blame });

/** 用 AI 扮演學生回答口試問題 */
async function student(kind: "good" | "weak", question: string): Promise<string> {
  const persona =
    kind === "good"
      ? "你是學得很好的國一學生。用自己的話、簡短（1～3 句）正確回答，必要時舉例。"
      : "你是概念不穩的國一學生。你以為「負數乘負數還是負數」，也講不清楚為什麼；用 1～2 句回答，可能答錯或含糊。";
  const res = await chatCompletion(llm, {
    model,
    temperature: 0.7,
    max_tokens: 1500,
    messages: [
      { role: "system", content: `${persona}只輸出你的回答。` },
      { role: "user", content: question },
    ],
  });
  return (res.message.content ?? "").trim() || "我不知道。";
}

async function runQuiz(kind: "good" | "weak"): Promise<QuizRecord> {
  const input = examInput(notes);
  const t0 = Date.now();
  const first = await examinerStart(llm, model, input, { id: "q", startedAt: "t", status: "active", model, questions: [] });
  let q = newQuiz("q", model, "t", first);
  console.log(`  第 1 題（目標 ${first.objective}）：${first.question}`);
  while (q.status === "active") {
    const cur = q.questions[q.questions.length - 1];
    const ans = await student(kind, cur.question);
    console.log(`    學生：${ans.replace(/\s+/g, " ").slice(0, 120)}`);
    const step = await examinerAnswer(llm, model, input, q, ans);
    q = applyAnswer(q, ans, step, "t");
    console.log(`    口試官：${examinerText({ result: step.result, feedback: step.feedback, next: step.next, n: q.questions.length, summary: step.summary }).replace(/\n+/g, " ｜ ")}`);
  }
  console.log(`  （${answered(q).length} 題，${((Date.now() - t0) / 1000).toFixed(1)} 秒；判定：${answered(q).map((x) => RESULT_BADGE[x.result!]).join("、")}）`);
  return q;
}

async function main() {
  console.log(`模型：${model}\n`);

  console.log("1. 涵蓋度");
  let t0 = Date.now();
  const items = await runCoverageCheck(llm, model, { language: "zh-TW", lectureTitle: "1-3 正負數的乘法", objectives, lectureBody: lecture, blame: notes });
  console.log(`  （${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);
  items.forEach((it, i) => console.log(`    ${i + 1}. ${COVERAGE_ICON[coverageState(it)]} ${COVERAGE_LABEL[coverageState(it)]}　${it.objective}　第 ${it.lines.join("、") || "-"} 行${it.missing ? `　缺：${it.missing}` : ""}`));
  check(items[0].level === "full", "目標 1（符號規則）學生講清楚了");
  check(items[1].level !== "full", "目標 2（反方向）學生講錯，不算完整");
  check(items[2].level === "none" && items[2].aiTaught, "目標 3（生活例子）只有 AI 教過");

  console.log("\n2. 口試：好學生");
  const good = await runQuiz("good");
  check(answered(good).length >= 3 && answered(good).length <= 5, "題數在 3～5 題之內");
  check(!!good.summary?.text, "結束時有摘要");
  check(good.questions.every((x) => x.objective !== undefined), "每一題都記下學習目標");

  console.log("\n3. 口試：概念不穩的學生");
  const weak = await runQuiz("weak");
  const n = answered(weak).length;
  check(n >= 3 && n <= 5, "題數在 3～5 題之內");
  check(answered(weak).some((x) => x.result !== "correct"), "有答錯或部分對的判定");
  check(n > 3 || answered(weak).every((x) => x.result === "correct"), "答得不穩時有追問（超過 3 題）");
  check((weak.summary?.weak.length ?? 0) > 0, "摘要列出不穩的概念");

  console.log("\n4. 家教 agent");
  const text = notes.map((b) => b.text).join("\n");
  let called = 0;
  const host: WhiteboardHost = {
    getMarkdown: () => text,
    applyAgentEdit: () => {},
    saveFigure: () => {},
    getFigure: () => undefined,
    svgToPng: async () => null,
    generateImage: async () => {
      throw new Error("測試不產圖");
    },
    getLineSources: () => notes.map((b) => b.source),
    startQuiz: () => {
      called++;
      return "已安排口試：這一輪結束後，由口試官出第一題。請用 reply 簡短告訴學生口試要開始了，不要自己出題。";
    },
  };
  const input: SessionPromptInput = {
    kind: "notes",
    pack: { title: "國一數學", language: "zh-TW", subjectProfile: "math", audience: "國中一年級" },
    guidance: "",
    lecture: { title: "1-3 正負數的乘法", objectives, body: lecture },
  };
  const ctx = buildContext(input);
  const turn = (userText: string) =>
    runAgentTurn({
      llm,
      model,
      protocol: "auto",
      maxSteps: 6,
      context: { system: buildSystemPrompt(input), text: ctx.text, ack: ctx.ack, images: [] },
      history: [],
      mode: "chat",
      userText,
      timeline: "（沒有）",
      host,
    });
  t0 = Date.now();
  const r1 = await turn("我覺得我懂了，考考我吧！");
  console.log(`  （${((Date.now() - t0) / 1000).toFixed(1)} 秒）reply：${r1.reply.replace(/\s+/g, " ").slice(0, 150)}`);
  check(called === 1, "說「考考我」時呼叫 start_quiz");
  check(!/[？?]/.test(r1.reply.split(/\n/).slice(-1)[0] ?? "") || r1.reply.length < 120, "家教沒有自己出題（reply 簡短）");
  called = 0;
  await turn("為什麼負負得正？");
  check(called === 0, "一般提問不開始口試");

  console.log(failures ? `\n有 ${failures} 項沒有通過` : "\n全部通過");
  process.exitCode = failures ? 1 : 0;
}

void main();
