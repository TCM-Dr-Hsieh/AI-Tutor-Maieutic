// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 測試用：產生能通過檢查的最小學習包（與 tests/skill/conftest.py 的 make_pack 相同）。 */
import type { PackFiles } from "./validate";

const enc = new TextEncoder();

export const LECTURE_BODY = "## 引言\n\n" + "這是一段完整的課程內容，說明觀念、舉例並整理重點。".repeat(30) + "\n";
const COVER = "這門課介紹一個主題。".repeat(50);

export function lecture(title: string, objectives: string[] = ["目標一", "目標二", "目標三"], body = LECTURE_BODY): string {
  return `---\ntitle: ${title}\nobjectives:\n${objectives.map((o) => `  - ${o}`).join("\n")}\n---\n\n${body}`;
}

export function question(over: Record<string, unknown> = {}): string {
  const fm: Record<string, unknown> = { title: "題目", type: "single-choice", difficulty: 2, origin: "ai-authored", source: "AI 自編（依 1-1 學習目標 1）", license: "ai-authored", ...over };
  const lines = Object.entries(fm)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join("\n");
  return `---\n${lines}\n---\n\n下列何者正確？\n\n(A) 甲\n(B) 乙\n(C) 丙\n(D) 丁\n`;
}

export function answer(over: Record<string, unknown> = {}): string {
  const fm: Record<string, unknown> = { answer: "(B)", verified: true, verifyNote: "獨立作答一致", ...over };
  const lines = Object.entries(fm)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join("\n");
  return `---\n${lines}\n---\n\n## 正確答案\n\n(B)，因為乙符合定義。\n\n## 詳解\n\n甲、丙、丁都不符合定義，所以答案是乙。\n`;
}

export const SLIDES = `---
marp: true
math: katex
---

# 第一頁

- 重點

<!-- _class: lead -->
<!-- 大家好，這一節我們要學習第一個觀念。 -->

---

## 第二頁

\`\`\`text
---
不是分頁
\`\`\`

<!-- 接著說明第二個重點。 -->
`;

export function setText(files: PackFiles, path: string, text: string): void {
  files.set(path, enc.encode(text));
}

export function makePack(problems = 4, withVideo = true): PackFiles {
  const files: PackFiles = new Map();
  const pids = Array.from({ length: problems }, (_, i) => `p${String(i + 1).padStart(2, "0")}`);
  const pack = {
    format: "ai-tutor-pack",
    formatVersion: 1,
    id: "test-pack-abc123",
    version: "1.0.0",
    title: "測試學習包",
    language: "zh-TW",
    subjectProfile: "science",
    audience: "高中生",
    createdAt: "2026-11-17T14:00:00+08:00",
    generator: { name: "ai-tutor-skill", version: "0.1.0", agent: "test" },
    sources: [{ title: "講義.pdf", kind: "pdf", license: "user-provided" }],
    overview: { title: "課程總覽" },
    chapters: [{ id: "ch01", title: "第 1 章 測試", intro: { title: "第 1 章總論" }, sections: [{ id: "s01", number: "1-1", title: "第一節", problems: pids }] }],
  };
  setText(files, "pack.json", JSON.stringify(pack, null, 2));
  setText(files, "cover.md", COVER);
  setText(files, "guidance.md", "## 學習者程度\n\n高中生。\n");
  setText(files, "credits.md", "| 檔案 | 來源 | 授權 | 備註 |\n|---|---|---|---|\n");
  setText(files, "overview/lecture.md", lecture("課程總覽"));
  setText(files, "ch01/intro/lecture.md", lecture("第 1 章總論"));
  setText(files, "ch01/s01/lecture.md", lecture("1-1 第一節", undefined, `${LECTURE_BODY}\n![示意圖](images/fig.svg)\n\n$$\nE = mc^2\n$$\n`));
  setText(files, "ch01/s01/images/fig.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>');
  for (const pid of pids) {
    setText(files, `ch01/s01/problems/${pid}/question.md`, question());
    setText(files, `ch01/s01/problems/${pid}/answer.md`, answer());
  }
  if (withVideo) {
    const v = "ch01/s01/video";
    setText(files, `${v}/slides.md`, SLIDES);
    files.set(`${v}/audio/001.mp3`, enc.encode("fake"));
    files.set(`${v}/audio/002.mp3`, enc.encode("fake"));
    setText(
      files,
      `${v}/timing.json`,
      JSON.stringify({
        tts: { engine: "edge", voice: "zh-TW-HsiaoChenNeural" },
        slides: [
          { audio: "audio/001.mp3", duration: 3.2, hash: "a" },
          { audio: "audio/002.mp3", duration: 2.1, hash: "b" },
        ],
      }),
    );
    setText(files, `${v}/video.json`, JSON.stringify({ items: [{ kind: "slides", slides: "slides.md", timing: "timing.json" }] }));
  }
  return files;
}
