// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 學習總導師的測試資料（單元測試與 scripts/mentor-smoke.ts 共用）：一個國中數學專案，有筆記、題目與評分紀錄。 */
import { makeCheckpoint, type Checkpoint } from "../lib/history";
import type { AssessmentRecord } from "../session/analytics";
import { appendRecord } from "../session/analytics";
import { createAttempt, loadAttempt, saveAttempt } from "../session/attempts";
import { writeJson, writeText } from "../storage/fs";
import { MemoryStore } from "../storage/memory";

const PACK = {
  format: "ai-tutor-pack",
  formatVersion: 1,
  id: "demo",
  version: "1.0.0",
  title: "國中數學",
  language: "zh-TW",
  subjectProfile: "math",
  audience: "國一",
  createdAt: "2026-11-01",
  generator: { name: "test" },
  sources: [],
  overview: { title: "課程總覽" },
  chapters: [
    {
      id: "ch01",
      title: "第 1 章 整數",
      intro: { title: "第 1 章總論" },
      sections: [
        { id: "s01", number: "1-1", title: "正負數", problems: ["p01", "p02"] },
        { id: "s02", number: "1-2", title: "絕對值" },
      ],
    },
  ],
};

const lecture = (title: string, objectives: string[]) => `---\ntitle: ${title}\nobjectives:\n${objectives.map((o) => `  - ${o}`).join("\n")}\n---\n\n# ${title}\n\n講義內文。`;

export function record(over: Partial<AssessmentRecord>): AssessmentRecord {
  return {
    id: Math.random().toString(36).slice(2),
    deviceId: "d1",
    projectId: "p",
    packVersion: "1.0.0",
    nodePath: "ch01/s01",
    sessionKind: "notes",
    attemptId: "a",
    attemptName: "第 1 刷",
    time: "2026-11-10T10:00:00+08:00",
    rubric: "notes-v1",
    score: 5,
    breakdown: [
      { key: "correctness", label: "正確性", score: 2, max: 3, by: "llm" },
      { key: "coverage", label: "涵蓋度", score: 1, max: 3, by: "llm" },
      { key: "clarity", label: "費曼清晰度", score: 1, max: 2, by: "llm" },
      { key: "autonomy", label: "自主性", score: 1, max: 2, by: "program" },
    ],
    strengths: ["例子很生活化"],
    weaknesses: ["負負得正的理由沒講清楚"],
    suggestions: [],
    stats: { modes: { hint: 2, teach: 1 }, studentChars: 600, agentChars: 300, pasteChars: 100, activeMinutes: 20 },
    model: "m",
    checkpointSeq: 1,
    ...over,
  };
}

export async function fixture() {
  const store = new MemoryStore();
  const root = "projects/p/pack";
  await writeJson(store, `${root}/pack.json`, PACK);
  await writeText(store, `${root}/overview/lecture.md`, lecture("課程總覽", ["了解整數"]));
  await writeText(store, `${root}/ch01/intro/lecture.md`, lecture("第 1 章總論", ["整數的全貌"]));
  await writeText(store, `${root}/ch01/s01/lecture.md`, lecture("1-1 正負數", ["說明正負數的意義", "說明負負得正"]));
  await writeText(store, `${root}/ch01/s02/lecture.md`, lecture("1-2 絕對值", ["絕對值的意義"]));
  for (const pid of ["p01", "p02"]) {
    await writeText(store, `${root}/ch01/s01/problems/${pid}/question.md`, `---\ntitle: 題目${pid}\n---\n\n氣溫從 -3 度上升 5 度，變成幾度？`);
    await writeText(store, `${root}/ch01/s01/problems/${pid}/answer.md`, `---\nanswer: "SECRET-2度"\n---\n\n詳解：SECRET 步驟`);
  }
  // 教學筆記第 1 刷：學生寫兩行、AI 補一行
  const notes = { kind: "notes" as const, node: "ch01/s01" };
  const a1 = await createAttempt(store, "p", notes);
  await createAttempt(store, "p", notes); // 只打開沒寫的第 2 刷
  const att = await loadAttempt(store, "p", notes, a1.id);
  const cps: Checkpoint[] = [];
  cps.push(makeCheckpoint(cps, "# 正負數\n溫度可以是負的", "typing")!);
  cps.push(makeCheckpoint(cps, "# 正負數\n溫度可以是負的\n負負得正：(-2)×(-3)=6", "agent")!);
  att.markdown = cps[cps.length - 1].text;
  att.checkpoints = cps;
  att.chat.push({ id: "m1", role: "user", text: "教我負負得正", mode: "teach", time: "2026-11-10T10:00:00Z" }, { id: "m2", role: "assistant", text: "好的", time: "2026-11-10T10:00:05Z" });
  await saveAttempt(store, "p", notes, att, new Set());
  // 題目 p01 寫過一刷
  const prob = { kind: "problem" as const, node: "ch01/s01", pid: "p01" };
  const b1 = await createAttempt(store, "p", prob);
  const batt = await loadAttempt(store, "p", prob, b1.id);
  batt.markdown = "-3+5=2";
  await saveAttempt(store, "p", prob, batt, new Set());
  // 評分：教學筆記兩次（5 → 8，相隔 6 天）、題目一次
  await appendRecord(store, record({ attemptId: a1.id, score: 5, time: "2026-11-10T10:00:00+08:00" }));
  await appendRecord(store, record({ attemptId: a1.id, score: 8, time: "2026-11-16T10:00:00+08:00", stats: { modes: { hint: 0 }, studentChars: 900, agentChars: 100, pasteChars: 0, activeMinutes: 30 } }));
  await appendRecord(
    store,
    record({ sessionKind: "problem", problemId: "p01", attemptId: b1.id, rubric: "problem-v1", score: 7, time: "2026-11-17T09:00:00+08:00", stats: { modes: { hint: 1, step: 1 }, studentChars: 50, agentChars: 0, pasteChars: 0, activeMinutes: 10 } }),
  );
  return { store, a1, b1 };
}
