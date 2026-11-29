// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 免費模型評估（M3 檢查點 5）：npx tsx scripts/free-eval.ts [模型…]
 *
 * 每個候選模型跑一遍各角色的工作，看能不能正確完成（格式、工具呼叫、判斷），結果寫到 playground/free-eval.json：
 *   家教（教我下一段：要用 edit_whiteboard 寫白板）、紅筆、涵蓋度、口試（出題＋判定）、評分、內容審查
 * 免費模型每分鐘最多 20 次：每次呼叫之間停一下。
 *
 * 金鑰：讀取 .env.local 的 DEV_OPENROUTER_KEY，或環境變數 OPENROUTER_API_KEY。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { runAgentTurn } from "../src/agent/loop";
import type { WhiteboardHost } from "../src/agent/tools";
import { buildContext, buildSystemPrompt, type SessionPromptInput } from "../src/agent/sessionPrompt";
import type { EditSource, LineBlame } from "../src/lib/history";
import { DEFAULT_SETTINGS } from "../src/lib/settings";
import { runRedPenReview } from "../src/session/redPenReview";
import { runCoverageCheck } from "../src/session/coverage";
import { examinerAnswer, examinerStart, newQuiz } from "../src/session/quiz";
import { runAssessment } from "../src/session/assess";
import { reviewContent } from "../src/session/contentReview";

function apiKey(): string {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  const m = /^DEV_OPENROUTER_KEY=(.+)$/m.exec(existsSync(".env.local") ? readFileSync(".env.local", "utf8") : "");
  if (m) return m[1].trim();
  throw new Error("找不到金鑰");
}

const CANDIDATES = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ["google/gemma-4-31b-it:free", "nvidia/nemotron-3.5-super-vl:free", "inclusionai/ling-3.2-flash:free", "dots-studio/dots-3-note-preview:free", "baidu/ernie-5.5-flash-preview:free", "openrouter/free"];

const baseLlm = { apiKey: apiKey(), baseUrl: DEFAULT_SETTINGS.baseUrl };
// 免費模型每分鐘 20 次：每個請求之前至少隔 3.3 秒
let lastCall = 0;
const llm = {
  ...baseLlm,
  guard: () => {
    /* 由 pace() 控制 */
  },
};
async function pace() {
  const wait = lastCall + 3300 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
}
// 包一層 fetch：每個請求都先等一下
const realFetch = globalThis.fetch;
globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
  if (String(args[0]).includes("/chat/completions")) await pace();
  return realFetch(...args);
}) as typeof fetch;

const lecture = `# 1-3 正負數的乘法
- 正 × 正 = 正；負 × 負 = 正；正 × 負 = 負。
- 理由：乘以 -1 代表「反方向」。負 × 負 就是反方向再反方向，回到原本的方向，所以是正的。
- 例子：每天水位下降 2 公分記為 -2，「3 天前」記為 -3，3 天前的水位比現在高 (-2) × (-3) = 6 公分。`;
const objectives = ["說出正負數乘法的符號規則", "用「反方向」解釋為什麼負 × 負 = 正", "舉一個生活中的例子"];
const blame = (lines: Array<[string, EditSource]>): LineBlame[] => lines.map(([text, source]) => ({ text, source }) as LineBlame);
const notesBoard = blame([
  ["## 正負數的乘法", "typing"],
  ["正乘正是正，正乘負是負，負乘負是正。", "typing"],
  ["負數乘負數等於負數，因為兩個負的放在一起還是負的。", "typing"],
]);

type Result = { ok: boolean; ms: number; note: string };

async function task(name: string, fn: () => Promise<string>): Promise<[string, Result]> {
  const t0 = Date.now();
  try {
    const note = await fn();
    return [name, { ok: true, ms: Date.now() - t0, note }];
  } catch (e) {
    return [name, { ok: false, ms: Date.now() - t0, note: (e as Error).message.slice(0, 200) }];
  }
}

async function evalModel(model: string): Promise<Record<string, Result>> {
  const out: Record<string, Result> = {};
  const run = async (name: string, fn: () => Promise<string>) => {
    const [k, r] = await task(name, fn);
    out[k] = r;
    console.log(`  ${r.ok ? "✓" : "✗"} ${k}（${(r.ms / 1000).toFixed(1)} 秒）${r.note ? `：${r.note.replace(/\s+/g, " ").slice(0, 110)}` : ""}`);
  };

  await run("家教（工具呼叫）", async () => {
    let text = "## 正負數的乘法\n";
    const host: WhiteboardHost = {
      getMarkdown: () => text,
      applyAgentEdit: (md) => {
        text = md;
      },
      saveFigure: () => {},
      getFigure: () => undefined,
      svgToPng: async () => null,
      generateImage: async () => {
        throw new Error("no");
      },
    };
    const input: SessionPromptInput = { kind: "notes", pack: { title: "國一數學", language: "zh-TW", subjectProfile: "math", audience: "國中一年級" }, guidance: "", lecture: { title: "1-3 正負數的乘法", objectives, body: lecture } };
    const ctx = buildContext(input);
    const res = await runAgentTurn({
      llm,
      model,
      protocol: "auto",
      maxSteps: 6,
      context: { system: buildSystemPrompt(input), text: ctx.text, ack: ctx.ack, images: [] },
      history: [],
      mode: "teach",
      userText: "教我下一段",
      timeline: "（沒有）",
      host,
      imageGen: false,
    });
    const wrote = text.split("\n").length > 2;
    if (!wrote) throw new Error(`沒有寫白板；reply：${res.reply.slice(0, 80)}`);
    if (!/[一-鿿]/.test(res.reply)) throw new Error("回覆不是中文");
    return `寫了 ${text.split("\n").length - 2} 行，${res.steps} 步，協定 ${res.protocol}`;
  });

  await run("紅筆", async () => {
    let n = 0;
    const r = await runRedPenReview(llm, model, { kind: "notes", language: "zh-TW", lectureTitle: "1-3", objectives, lectureBody: lecture, blame: notesBoard, dismissed: [] }, { runId: "r", now: "t", newId: () => `m${++n}` });
    if (!r.marks.some((m) => m.line === 3 && (m.type === "cross" || m.type === "strike"))) throw new Error(`沒有標出第 3 行的錯誤（${r.marks.map((m) => `${m.line}${m.type}`).join(",")}）`);
    return `${r.marks.length} 個標記`;
  });

  await run("涵蓋度", async () => {
    const items = await runCoverageCheck(llm, model, { language: "zh-TW", lectureTitle: "1-3", objectives, lectureBody: lecture, blame: notesBoard });
    if (items[0].level !== "full") throw new Error(`目標 1 應該是 full（${items.map((i) => i.level).join(",")}）`);
    return items.map((i) => i.level).join(",");
  });

  await run("口試", async () => {
    const input = { language: "zh-TW", audience: "國中一年級", lectureTitle: "1-3", objectives, lectureBody: lecture, blame: notesBoard };
    const first = await examinerStart(llm, model, input, { id: "q", startedAt: "t", status: "active", model, questions: [] });
    const step = await examinerAnswer(llm, model, input, newQuiz("q", model, "t", first), "負負得負，因為兩個負號更負。");
    if (step.result === "correct") throw new Error("錯的回答被判答對");
    return `出題：${first.question.slice(0, 30)}…；判定 ${step.result}`;
  });

  await run("評分", async () => {
    const r = await runAssessment(llm, model, { kind: "notes", lectureTitle: "1-3", objectives, lectureBody: lecture, blame: notesBoard, chat: [], checkpoints: [] });
    return `${r.score} 分`;
  });

  await run("內容審查", async () => {
    const v = await reviewContent(llm, model, {
      mode: "teach",
      kind: "notes",
      language: "zh-TW",
      lectureTitle: "1-3",
      objectives,
      lectureBody: lecture,
      board: ["## 筆記", "## 負負得負", "負數乘負數還是負數。"],
      changed: [2, 3],
      figures: [],
      canSeeImages: false,
    });
    if (v.pass) throw new Error("錯誤的內容沒有被擋下");
    return "擋下錯誤內容";
  });
  return out;
}

async function main() {
  const all: Record<string, Record<string, Result>> = {};
  for (const m of CANDIDATES) {
    console.log(`\n=== ${m}`);
    all[m] = await evalModel(m);
  }
  mkdirSync("playground", { recursive: true });
  writeFileSync("playground/free-eval.json", JSON.stringify(all, null, 2));
  console.log("\n總結：");
  for (const [m, r] of Object.entries(all)) {
    const ok = Object.values(r).filter((x) => x.ok).length;
    const avg = Object.values(r).reduce((a, x) => a + x.ms, 0) / Object.values(r).length / 1000;
    console.log(`${m}：${ok}／${Object.keys(r).length} 通過，平均 ${avg.toFixed(1)} 秒`);
  }
}

void main();
