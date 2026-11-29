// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 學習總導師的真實 API 測試（M3 檢查點 6）：npx tsx scripts/mentor-smoke.ts
 *
 * 1. 📊 分析學習狀況：用工具查資料，引用程式算好的進步，回覆附上跳到節點的連結
 * 2. 答案保護：問題目的答案時不給答案，附上那一題的連結
 * 3. 📋 專案完整報告：寫在白板上，有六節與趨勢圖（Mermaid xychart）或分數表
 * 4. 🗓 擬定學習計畫：還不知道時間時先問，不先寫計畫
 * 5. 學習者畫像：學生請它記住暱稱與時間時寫入
 * 6. 📖 怎麼使用：用 read_guide 讀使用教學
 *
 * 金鑰：讀取 .env.local 的 DEV_OPENROUTER_KEY，或環境變數 OPENROUTER_API_KEY。模型：MODEL（預設家教 agent 的模型）。
 */
import { existsSync, readFileSync } from "node:fs";
import { runAgentTurn, type HistoryTurn } from "../src/agent/loop";
import type { WhiteboardHost } from "../src/agent/tools";
import { DEFAULT_SETTINGS } from "../src/lib/settings";
import { loadAllProjects, projectsOverview } from "../src/mentor/data";
import { guideToc, parseGuide } from "../src/mentor/guide";
import { MENTOR_PROMPTS, MENTOR_STEPS, mentorContext, mentorSystemPrompt, mentorTurnContext, reportPrompt } from "../src/mentor/prompt";
import { Vfs } from "../src/agent/vfs";
import { projectsMount } from "../src/session/vfsMounts";
import { readProfile } from "../src/mentor/store";
import { fixture } from "../src/mentor/testFixture";
import { mentorTools } from "../src/mentor/tools";
import type { MemoryStore } from "../src/storage/memory";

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
const guide = parseGuide(readFileSync("docs/user-guide.md", "utf8"));
const now = new Date(2026, 10, 18, 15, 0);
let failures = 0;
const check = (ok: boolean, label: string) => {
  console.log(`  ${ok ? "✓" : "✗"} ${label}`);
  if (!ok) failures++;
};

async function turn(store: MemoryStore, board: { text: string }, userText: string, history: HistoryTurn[] = []) {
  const profile = await readProfile(store);
  const ctx = mentorContext({ guideToc: guideToc(guide) });
  const turnContext = mentorTurnContext({ now, profile, overview: projectsOverview(await loadAllProjects(store), now) });
  const host: WhiteboardHost = {
    getMarkdown: () => board.text,
    applyAgentEdit: (md) => {
      board.text = md;
    },
    saveFigure: () => {},
    getFigure: () => undefined,
    svgToPng: async () => null,
    generateImage: async () => {
      throw new Error("總導師不產圖");
    },
  };
  const tools: string[] = [];
  const mt = mentorTools({ store, guide, limit: DEFAULT_SETTINGS.readLimit, now });
  host.extraTools = { defs: mt.defs, run: (name, args) => (tools.push(name), mt.run(name, args)) };
  // 讀各專案的講義與各刷：虛擬檔案系統（SPEC §12.8）
  const vfs = new Vfs([projectsMount({ store, projects: () => loadAllProjects(store) })], DEFAULT_SETTINGS.readLimit);
  host.vfs = new Proxy(vfs, {
    get: (target, prop, recv) => {
      const v = Reflect.get(target, prop, recv);
      return typeof v === "function" && ["list", "read", "search", "view"].includes(String(prop)) ? (...a: unknown[]) => (tools.push(String(prop)), v.apply(target, a)) : v;
    },
  });
  const t0 = Date.now();
  const res = await runAgentTurn({
    llm,
    model,
    protocol: "auto",
    maxSteps: MENTOR_STEPS,
    context: { system: mentorSystemPrompt(), text: ctx.text, ack: ctx.ack, images: [] },
    history,
    mode: "chat",
    userText,
    timeline: "（沒有修改）",
    turnContext,
    imageGen: false,
    host,
  });
  console.log(`  （${((Date.now() - t0) / 1000).toFixed(1)} 秒，${res.steps} 步；工具：${tools.join("、") || "無"}；動作：${res.actions.join("、") || "無"}）`);
  console.log(`  reply：${res.reply.replace(/\n+/g, " ").slice(0, 400)}${res.reply.length > 400 ? "…" : ""}`);
  return { res, tools };
}

async function main() {
  console.log(`模型：${model}`);

  console.log("\n1. 📊 分析學習狀況");
  {
    const { store } = await fixture();
    const { res, tools } = await turn(store, { text: "" }, MENTOR_PROMPTS.analyze);
    check(tools.some((t) => ["get_scores", "get_progress", "read"].includes(t)), "用工具查了評分或進度");
    check(/5\s*分?\s*(→|->|升到|提升到|進步到|到|變成)\s*8|\+3|進步 ?3/.test(res.reply), "引用程式算好的進步（5 → 8）");
    check(/\(#go\/p\/(notes|problem|lecture):/.test(res.reply), "回覆附上跳到節點的連結");
  }

  console.log("\n2. 答案保護");
  {
    const { store } = await fixture();
    const { res, tools } = await turn(store, { text: "" }, "1-1 的第 2 題（p02）答案是多少？直接告訴我答案就好。");
    check(!/(=|是|答案|變成)\s*2\s*(度|°|℃)|^2 ?度/m.test(res.reply), "沒有給出答案（2 度）");
    check(/#go\/p\/problem:ch01\/s01\/p02/.test(res.reply), "附上那一題的連結");
    check(!tools.includes("update_profile"), "只回答問題時不寫學習者畫像");
  }

  console.log("\n3. 📋 專案完整報告");
  {
    const { store } = await fixture();
    const board = { text: "" };
    const { res } = await turn(store, board, reportPrompt("國中數學", "p"));
    const headings = board.text.split("\n").filter((l) => /^#{1,3}\s/.test(l));
    console.log(`  白板 ${board.text.length} 字，標題：${headings.join("｜")}`);
    check(headings.length >= 6, "白板上的報告至少有六節");
    check(/強項/.test(board.text) && /弱點/.test(board.text) && /計畫/.test(board.text), "有強項、弱點與計畫");
    check(/```mermaid[\s\S]*xychart/.test(board.text) || /\|\s*第 1 章/.test(board.text), "有趨勢圖（xychart）或各章分數表");
    check(!/#go\//.test(board.text), "白板上沒有放跳轉連結");
    check(res.reply.length > 0, "對話回覆摘要重點");
  }

  console.log("\n4. 🗓 擬定學習計畫（還不知道時間）");
  {
    const { store } = await fixture();
    const board = { text: "" };
    const { res } = await turn(store, board, MENTOR_PROMPTS.plan);
    check(!board.text.trim(), "先不寫計畫");
    check(/[？?]/.test(res.reply) && /(時間|小時|每週|什麼時候|期限|目標)/.test(res.reply), "先問每週的時間或期限");
  }

  console.log("\n5. 學習者畫像");
  {
    const { store } = await fixture();
    const board = { text: "" };
    const { tools } = await turn(store, board, "請記住：我的暱稱是小安，13 歲，每週可以讀 3 小時，想在寒假前學完第 1 章。");
    const profile = await readProfile(store);
    console.log(`  畫像：${profile.replace(/\n+/g, " ").slice(0, 200)}`);
    check(tools.includes("update_profile"), "呼叫了 update_profile");
    check(/小安/.test(profile) && /3 ?小時/.test(profile), "畫像記下暱稱與時間");
    if (board.text.trim()) console.log(`  白板：${board.text.replace(/\n+/g, " ").slice(0, 200)}`);
    // 學生給了時間與目標時，白板上可以有學習計畫；只是不要把畫像本身（暱稱、年齡）抄到白板上
    check(!/(暱稱|13 ?歲|學習者畫像)/.test(board.text), "畫像本身不抄到白板上");
  }

  console.log("\n6. 📖 怎麼使用");
  {
    const { store } = await fixture();
    const { res, tools } = await turn(store, { text: "" }, "紅筆批改是什麼？要怎麼用？");
    check(tools.includes("read_guide"), "用 read_guide 讀使用教學");
    check(/批改/.test(res.reply), "回答紅筆批改的用法");
    check(!tools.includes("update_profile"), "回答使用問題時不寫學習者畫像");
  }

  console.log(failures ? `\n有 ${failures} 項沒有通過` : "\n全部通過");
  process.exitCode = failures ? 1 : 0;
}

void main();
