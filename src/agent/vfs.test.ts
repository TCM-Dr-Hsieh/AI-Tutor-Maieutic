/** 唯讀的虛擬檔案系統（SPEC §12.8）：分段閱讀、搜尋、掛載的資料與權限。 */
import { describe, expect, it, vi } from "vitest";
import { pageLines, textLines } from "./paging";
import { findHits, formatResults, KEEP_HITS, MAX_HITS, parseSearchArgs, rankHits, runSearch, searchDoc, type SearchQuery } from "./search";
import { globMatcher, normalizeVPath, Vfs, type VFile } from "./vfs";
import { buildContext, type SessionPromptInput } from "./sessionPrompt";
import { executeTool, toolsForMode, type WhiteboardHost } from "./tools";
import { MemoryStore } from "../storage/memory";
import { joinPath, writeJson, writeText } from "../storage/fs";
import { attachmentList } from "../attach/agent";
import type { Attachment } from "../attach/types";
import { lectureDocText, lectureOutline, LONG_LECTURE_CHARS } from "../session/lectureDoc";
import { parseVtt, videoCounts } from "../session/videoText";
import { chatTranscript } from "../session/chatText";
import { courseMount, projectsMount, thisMount } from "../session/vfsMounts";
import type { ChatMessage } from "../session/types";
import { iterLectures, type PackJson } from "../pack/types";
import { fixture } from "../mentor/testFixture";
import { loadAllProjects } from "../mentor/data";
import { attemptDir, loadAttempt, saveAttempt } from "../session/attempts";

const q = (args: Record<string, unknown>) => parseSearchArgs(args) as SearchQuery;
/** 分段結果的內容行（去掉開頭的「第 a–b 行」與結尾的說明） */
const bodyOf = (text: string) => text.split("\n").filter((l) => !/^（第 \d+–\d+ 行，共 \d+ 行）$/.test(l) && !l.startsWith("…（還有") && !/^（第 \d+ 行太長/.test(l));
/** 搜尋結果裡第一處命中的行號 */
const firstHit = (out: string) => Number(/> (\d+)│/.exec(out)![1]);
const vfsOf = (files: VFile[], limit = 8000) => new Vfs([async () => ({ files, dirs: [] })], limit);
const text = (path: string, body: string, title?: string): VFile => ({ path, title, text: async () => body });

describe("分段閱讀", () => {
  const long = Array.from({ length: 50 }, (_, i) => `第 ${i + 1} 行 ${"字".repeat(20)}`).join("\n");

  it("放得下就原樣回傳（換行統一成 \\n）", () => {
    expect(pageLines("短短的", undefined, 100)).toEqual({ ok: true, text: "短短的" });
    expect(pageLines("第一行\r\n第二行\r第三行", undefined, 100).text).toBe("第一行\n第二行\n第三行");
  });

  it("照結尾的 start_line 一路讀下去，每一行剛好讀到一次", () => {
    const seen: string[] = [];
    let start: number | undefined;
    for (let n = 0; n < 50; n++) {
      const p = pageLines(long, start, 200);
      seen.push(...bodyOf(p.text));
      const next = /start_line=(\d+)/.exec(p.text);
      if (!next) break;
      start = Number(next[1]);
    }
    expect(seen).toEqual(textLines(long));
  });

  it("一行就超過上限：截斷這一行，接著從下一行讀；超出範圍時說明總行數", () => {
    const p = pageLines(`${"a".repeat(500)}\nb`, 1, 100);
    expect(p.text).toContain("第 1 行太長");
    expect(p.text).toContain("start_line=2");
    expect(pageLines("a\nb", 5, 100)).toMatchObject({ ok: false });
  });
});

describe("搜尋", () => {
  it("參數；不分大小寫與全形半形；all 是同一行全部出現；正規表示式", async () => {
    expect(parseSearchArgs({})).toMatch(/錯誤/);
    expect(parseSearchArgs({ regex: "(" })).toMatch(/不合法/);
    expect(parseSearchArgs({ regex: "a".repeat(201) })).toMatch(/太長/);
    const docs = [["ＡＢＣ 全形", "abc 半形", "細胞 膜", "只有細胞"]];
    expect(findHits(docs, q({ keywords: ["abc"] })).total).toBe(2);
    expect(findHits(docs, q({ keywords: ["細胞", "膜"], match: "all" })).total).toBe(1);
    expect((await runSearch([searchDoc("x", "第3條\n第 12 條\n第十條")], q({ regex: "第\\s*\\d+\\s*條" }))).total).toBe(2);
  });

  it("符合越多關鍵字的排越前面；分數相同時輪流取每份資料", () => {
    const docs = [Array.from({ length: 50 }, () => "細胞"), [...Array.from({ length: 39 }, () => "無關"), "細胞膜很重要"], ["細胞"]];
    const ranked = rankHits(findHits(docs, q({ keywords: ["細胞", "膜"] })).hits);
    expect(ranked[0]).toEqual([1, 39, 2]);
    expect(ranked.slice(1, 4)).toEqual([
      [0, 0, 1],
      [2, 0, 1],
      [0, 1, 1],
    ]);
  });

  it(`每批 ${MAX_HITS} 處，page 看下一批；超過能記的數量時說明`, () => {
    const doc = [searchDoc("講義", Array.from({ length: 51 }, (_, i) => `細胞 ${i + 1}`).join("\n"), "read")];
    const query = q({ keywords: ["細胞"] });
    const found = findHits(doc.map((d) => d.lines), query);
    expect(formatResults(doc, found, query)).toContain("下一批用 page=2");
    const p2 = formatResults(doc, found, query, 2);
    expect(p2).toContain("這是第 2 批（第 31–51 處");
    expect(p2).toContain("> 31│細胞 31");
    expect(formatResults(doc, found, query, 3)).toContain("只有 2 批");
    const many = [searchDoc("講義", Array.from({ length: KEEP_HITS + 100 }, () => "細胞").join("\n"), "read")];
    expect(formatResults(many, findHits(many.map((d) => d.lines), query), query, KEEP_HITS / MAX_HITS)).toContain(`只記了前 ${KEEP_HITS} 處`);
  });
});

describe("虛擬檔案系統", () => {
  it("路徑正規化與檔名篩選", () => {
    expect(normalizeVPath("course\\ch01/./s01/../s02/")).toBe("/course/ch01/s02");
    expect(globMatcher("*.pdf", "/")("/this/attachments/考卷.pdf")).toBe(true);
    expect(globMatcher("**/problems/*/question.md", "/course")("/course/ch01/s01/problems/p01/question.md")).toBe(true);
    expect(globMatcher("**/problems/*/question.md", "/course")("/course/ch01/s01/lecture.md")).toBe(false);
    expect(globMatcher("*/lecture.md", "/course/ch01")("/course/ch01/s01/lecture.md")).toBe(true);
    expect(globMatcher("*/lecture.md", "/course/ch01")("/course/ch01/s01/x/lecture.md")).toBe(false);
  });

  const files = [text("/course/ch01/s01/lecture.md", "# 細胞\n粒線體是能量工廠", "講義 1-1"), text("/course/ch01/s02/lecture.md", "# 膜", "講義 1-2"), { path: "/course/ch01/images/cell.png", title: "圖：細胞", view: async () => ({ label: "細胞圖", dataUrl: "data:image/png;base64,AA" }) }];

  it("list：縮排的樹，預設 2 層、depth 1～3；檔名篩選搜整棵；附標題與行數（SPEC §12.8，2026-11-25 改）", async () => {
    const vfs = vfsOf(files);
    const one = (await vfs.list({ path: "/course/ch01", depth: 1 })).content;
    expect(one).toContain("  s01/（1 個檔案）");
    expect(one).toContain("  images/（1 個檔案）");
    // 預設 2 層：第 2 層的資料夾只寫有幾個檔案，提示對它再 list
    const two = (await vfs.list({ path: "/course" })).content;
    expect(two.split("\n")[0]).toBe("/course/　共 3 個檔案（列出 2 層）");
    expect(two).toContain("\n  ch01/（3 個檔案）\n    images/（1 個檔案）\n    s01/（1 個檔案）\n    s02/（1 個檔案）");
    expect(two).not.toContain("lecture.md");
    expect(two).toContain("對那個資料夾再 list");
    const three = (await vfs.list({ path: "/course", depth: 3 })).content;
    expect(three).toContain("\n    s01/（1 個檔案）\n      lecture.md　講義 1-1（2 行）");
    expect(three).toContain("      cell.png　圖：細胞（用 view 看）");
    expect(three).not.toContain("對那個資料夾再 list");
    // 超過 3 層照 3 層；舊的 recursive 照最多層；不合理的照預設
    expect((await vfs.list({ path: "/course", depth: 9 })).content).toBe(three);
    expect((await vfs.list({ path: "/course", recursive: true })).content).toBe(three);
    expect((await vfs.list({ path: "/course", depth: 0 })).content).toBe(two);
    // 檔名篩選：搜整棵、完整路徑，不受層數影響
    const md = (await vfs.list({ pattern: "*.md", depth: 1 })).content;
    expect(md).toContain("共 2 個檔案");
    expect(md).toContain("/course/ch01/s01/lecture.md　講義 1-1（2 行）");
    expect(md).not.toContain("cell.png");
    expect((await vfs.list({ path: "/nope" })).content).toContain("找不到");
  });

  it("list：照要求的層數超過 300 筆時自動少展開一層，並說明", async () => {
    const many = Array.from({ length: 10 }, (_, i) => Array.from({ length: 40 }, (_, j) => text(`/big/d${i}/f${j}.md`, "x"))).flat();
    const r = (await vfsOf(many, 100000).list({ path: "/big" })).content;
    expect(r).toContain("（第 2 層以內共 410 筆，超過 300 筆，只展開到第 1 層；要看更深的，對個別資料夾再 list）");
    expect(r).toContain("  d0/（40 個檔案）");
    expect(r).not.toContain("f0.md");
  });

  it("list：只有一層也超過 300 筆時列前 300 筆並說明", async () => {
    const flat = Array.from({ length: 350 }, (_, j) => text(`/flat/f${String(j).padStart(3, "0")}.md`, "x"));
    const r = (await vfsOf(flat, 100000).list({ path: "/flat" })).content;
    expect(r).toContain("  f299.md");
    expect(r).not.toContain("  f300.md");
    expect(r).toContain("…還有 50 筆");
  });

  it("list：結果受讀取字數上限管，截在整行", async () => {
    const r = (await vfsOf(files, 60).list({ path: "/course", depth: 3 })).content;
    expect(r).toContain("…（結果超過 60 字，後面省略了。請用更深的 path、較小的 depth 或 pattern 縮小範圍。）");
    const kept = r.slice(0, r.indexOf("\n…（結果超過"));
    expect(kept.length).toBeLessThanOrEqual(60);
    expect(kept.split("\n").every((line) => line.startsWith("/course") || line.startsWith("  "))).toBe(true);
  });

  it("read：分段、摘要寫出讀了哪幾行；資料夾、圖、找不到時說明", async () => {
    const vfs = vfsOf([text("/a.md", Array.from({ length: 100 }, (_, i) => `第 ${i + 1} 行`).join("\n")), ...files], 200);
    const r = await vfs.read({ path: "/a.md" }, 40);
    expect(r.summary).toMatch(/^讀 \/a\.md 第 40–\d+ 行$/);
    expect(bodyOf(r.content)[0]).toBe("第 40 行");
    expect((await vfs.read({ path: "/course" })).content).toContain("是資料夾");
    expect((await vfs.read({ path: "/course/ch01/images/cell.png" })).content).toContain("用 view 看");
    expect((await vfs.read({ path: "/course/ch01/s03/lecture.md" })).content).toContain("/course/ch01 底下有：s01/、s02/、images/");
  });

  it("search：path 限定範圍；行號直接交給 read", async () => {
    const vfs = vfsOf(files);
    const out = (await vfs.search({ keywords: ["粒線體"] })).content;
    expect(out).toContain('read path="/course/ch01/s01/lecture.md" start_line=<行號>');
    expect(bodyOf((await vfs.read({ path: "/course/ch01/s01/lecture.md" }, firstHit(out))).content)[0]).toBe("粒線體是能量工廠");
    expect((await vfs.search({ keywords: ["粒線體"], path: "/course/ch01/s02" })).content).toContain("沒有找到");
  });

  it("view：圖；不是圖時說明", async () => {
    const vfs = vfsOf(files);
    expect((await vfs.view({ path: "/course/ch01/images/cell.png" })).images?.[0].dataUrl).toBe("data:image/png;base64,AA");
    expect((await vfs.view({ path: "/course/ch01/s01/lecture.md" })).content).toContain("用 read 讀");
  });

  it("工具：所有模式都有 list、read、search、view；寫入模式才有 insert_chat_image", async () => {
    const names = (mode: "hint" | "chat") => toolsForMode(mode, { vfs: true, attachments: true }).map((t) => t.function.name);
    expect(names("hint")).toEqual(expect.arrayContaining(["list", "read", "search", "view"]));
    expect(names("hint")).not.toContain("insert_chat_image");
    const host = { getMarkdown: () => "", vfs: vfsOf(files) } as unknown as WhiteboardHost;
    const r = await executeTool("read", { path: "/course/ch01/s01/lecture.md", start_line: 2 }, host, { mode: "feynman", boardEdits: 0, vfs: true });
    expect(r.content).toContain("粒線體");
  });
});

/** 測試用的學習包：一講有講義（引用圖）、兩題（答案裡有 SECRET）、四支影片 */
async function packStore() {
  const store = new MemoryStore();
  const root = "projects/p/pack";
  const pack = { title: "生物", overview: { title: "總覽" }, chapters: [{ id: "ch01", title: "第 1 章", sections: [{ id: "s01", number: "1-1", title: "細胞", problems: ["p01"] }] }] } as unknown as PackJson;
  await writeJson(store, `${root}/pack.json`, pack);
  await writeText(store, `${root}/overview/lecture.md`, "---\ntitle: 總覽\n---\n\n總覽");
  await writeText(store, `${root}/ch01/s01/lecture.md`, "---\ntitle: 1-1\nobjectives:\n  - 說明細胞\n---\n\n# 細胞\n\n![細胞圖](../images/cell.png)\n\n粒線體是能量工廠。");
  await writeText(store, `${root}/ch01/s01/problems/p01/question.md`, "---\ntitle: 粒線體的功能\n---\n\n粒線體的功能是什麼？\n\n![題圖](images/q.png)");
  await writeText(store, `${root}/ch01/s01/problems/p01/answer.md`, "---\nanswer: SECRET\n---\n\nSECRET 詳解");
  const v = `${root}/ch01/s01/video`;
  await writeJson(store, `${v}/video.json`, {
    items: [
      { kind: "online", url: "https://youtu.be/abcdefghijk", title: "細胞導覽" },
      { kind: "file", path: "lecture.mp4", subtitles: "lecture.vtt" },
      { kind: "slides", slides: "slides.md", timing: "timing.json" },
      { kind: "file", path: "silent.mp4" },
    ],
  });
  await writeText(store, `${v}/lecture.vtt`, "WEBVTT\n\n00:01:30.000 --> 00:01:33.000\n粒線體產生能量");
  await writeText(store, `${v}/slides.md`, "# 第一頁\n<!-- 細胞膜包住細胞。 -->\n\n---\n\n# 第二頁\n<!-- 核糖體製造蛋白質。 -->");
  await writeJson(store, `${v}/timing.json`, { slides: [{ audio: null, duration: 12 }, { audio: null, duration: 8 }] });
  return { store, pack };
}

describe("掛載：學習包（/course）", () => {
  it("講義、題目（沒有答案）、影片字幕、圖；搜不到參考答案", async () => {
    const { store, pack } = await packStore();
    const loadImage = vi.fn(async (rel: string) => `data:image/png;base64,${rel}`);
    const vfs = new Vfs([courseMount(store, "p", pack, "/course", loadImage)], 8000);
    const tree = (await vfs.list({ path: "/course", pattern: "*" })).content;
    expect(tree).toContain("/course/ch01/s01/lecture.md　學習目標與講義：1-1 細胞");
    expect(tree).toContain("/course/ch01/s01/problems/p01/question.md　題目：粒線體的功能");
    expect(tree).toContain("/course/ch01/images/cell.png　圖：細胞圖");
    expect(tree).toContain("/course/ch01/s01/problems/p01/images/q.png");
    expect(tree).not.toContain("answer");
    expect((await vfs.read({ path: "/course/ch01/s01/problems/p01/question.md" })).content).toContain("【題目】\n粒線體的功能是什麼？");
    expect((await vfs.search({ keywords: ["SECRET"] })).content).toContain("沒有找到");
    expect((await vfs.read({ path: "/course/ch01/s01/videos/1.txt" })).content).toContain("[線上影片] 細胞導覽 https://youtu.be/abcdefghijk");
    expect((await vfs.read({ path: "/course/ch01/s01/videos/2.txt" })).content).toContain("[1:30] 粒線體產生能量");
    expect((await vfs.read({ path: "/course/ch01/s01/videos/3.txt" })).content).toContain("[第 2 頁 0:12] 核糖體製造蛋白質。");
    expect((await vfs.read({ path: "/course/ch01/s01/videos/4.txt" })).content).toContain("沒有字幕或旁白");
    // 講義裡的相對路徑（../images/cell.png）在虛擬檔案系統裡一樣找得到
    expect((await vfs.view({ path: normalizeVPath("/course/ch01/s01/../images/cell.png") })).images?.[0].dataUrl).toBe("data:image/png;base64,ch01/images/cell.png");
    const hits = (await vfs.search({ keywords: ["粒線體"] })).content;
    expect(hits).toContain("/course/ch01/s01/videos/2.txt");
    expect(hits).toContain("/course/ch01/s01/lecture.md");
    expect([...(await videoCounts(store, "p", iterLectures(pack)))]).toEqual([["ch01/s01", 4]]);
  });
});

describe("掛載：這個對話（/this）", () => {
  const msg = (over: Partial<ChatMessage>): ChatMessage => ({ id: Math.random().toString(36), role: "user", text: "", time: "2026-11-19T09:05:00Z", ...over });

  it("chat.md：每則開頭是編號與說話的人；出錯的訊息不列", () => {
    const chat = [
      msg({ text: "什麼是粒線體？", mode: "teach", attachments: [{ name: "筆記.pdf" } as Attachment] }),
      msg({ role: "assistant", text: "能量工廠。\n有雙層膜。", actions: ["讀 /course/ch01/s01/lecture.md 第 1–40 行"] }),
      msg({ role: "assistant", text: "連線失敗", error: true }),
      msg({ text: "那葉綠體呢？" }),
    ];
    const t = chatTranscript(chat, "家教");
    expect(t).toMatch(/^#1 學生〔🎓 教我〕（[^）]+）\n什麼是粒線體？\n（附上：筆記\.pdf）/);
    expect(t).toContain("能量工廠。\n有雙層膜。\n（這一輪做了：讀 /course/ch01/s01/lecture.md 第 1–40 行）");
    expect(t).not.toContain("連線失敗");
    expect(t).toMatch(/#3 學生（[^）]+）\n那葉綠體呢？$/);
  });

  it("附件：文件讀轉好的文字；PDF 沒有文字的頁搜不到並註明；圖片與 PDF 的頁用 view", async () => {
    const store = new MemoryStore();
    const pdf: Attachment = { id: "f1", name: "考卷.pdf", kind: "pdf", mime: "application/pdf", size: 4, path: "attachments/f1.pdf", textPath: "attachments/f1.json", parts: 2, chars: 9, blankPages: [2] };
    const img: Attachment = { id: "f2", name: "考卷.pdf", kind: "image", mime: "image/png", size: 3, path: "attachments/f2.png" };
    await writeText(store, "s/attachments/f1.pdf", "%PDF");
    await writeJson(store, "s/attachments/f1.json", { format: "pdf", parts: [{ title: "第 1 頁", text: "第一題：粒線體" }, { title: "第 2 頁", text: "" }], images: [], blankPages: [2] });
    await store.writeBytes("s/attachments/f2.png", new Uint8Array([1, 2, 3]));
    const renderPdfPage = vi.fn(async (_b: Uint8Array, page: number) => ({ dataUrl: `data:image/png;base64,P${page}`, pages: 2 }));
    const vfs = new Vfs([thisMount({ store, dir: "s", chat: () => [], assistant: "家教", attachments: () => [pdf, img], renderPdfPage })], 8000);
    const list = (await vfs.list({ path: "/this/attachments" })).content;
    expect(list).toContain("  考卷.pdf");
    expect(list).toContain("  考卷（2）.pdf");
    expect((await vfs.read({ path: "/this/attachments/考卷.pdf" })).content).toContain("### 第 1 頁\n第一題：粒線體\n\n### 第 2 頁\n（這一頁沒有文字");
    const out = (await vfs.search({ keywords: ["葉綠體"] })).content;
    expect(out).toContain("沒有找到");
    expect(out).toContain("/this/attachments/考卷.pdf 第 2 頁");
    expect((await vfs.view({ path: "/this/attachments/考卷.pdf", page: 2 })).images?.[0].dataUrl).toBe("data:image/png;base64,P2");
    expect((await vfs.view({ path: "/this/attachments/考卷（2）.pdf" })).images?.[0].dataUrl).toContain("base64");
    expect((await vfs.read({ path: "/this/chat.md" })).content).toBe("（這個對話還沒有訊息）");
  });

  it("附件清單只列最近 30 個，指向虛擬檔案系統的路徑", () => {
    const att = (i: number): Attachment => ({ id: `id${i}`, name: `f-${String(i).padStart(2, "0")}.txt`, kind: "text", mime: "text/plain", size: 1, path: `attachments/id${i}.txt`, parts: 1, chars: 1 });
    const list = attachmentList(Array.from({ length: 35 }, (_, i) => att(i + 1)));
    expect(list).toContain("還有 5 個較早的附件沒有列出；用 list 列出 /this/attachments");
    expect(list).toContain("- /this/attachments/f-35.txt（");
    expect(list).not.toContain("f-05.txt");
  });
});

describe("掛載：總導師的各專案與各刷（/projects）", () => {
  async function mentorVfs(extra?: (store: MemoryStore, a1: string) => Promise<void>) {
    const { store, a1 } = await fixture();
    await extra?.(store, a1.id);
    const svgToPng = vi.fn(async () => "data:image/png;base64,SVG");
    return new Vfs([projectsMount({ store, projects: () => loadAllProjects(store), svgToPng })], 8000);
  }

  it("每一刷：attempt.md（沒有對話）、chat.md；沒寫的刷不列；搜不到參考答案", async () => {
    const vfs = await mentorVfs();
    const tree = (await vfs.list({ path: "/projects/p/attempts", pattern: "*" })).content;
    expect(tree).toContain("/projects/p/attempts/ch01/s01/notes/第 1 刷/attempt.md");
    expect(tree).toContain("/projects/p/attempts/ch01/s01/problems/p01/第 1 刷/chat.md");
    expect(tree).not.toContain("第 2 刷");
    const attempt = (await vfs.read({ path: "/projects/p/attempts/ch01/s01/notes/第 1 刷/attempt.md" })).content;
    expect(attempt).toContain("3: 〔AI〕負負得正");
    expect(attempt).toContain("（AI 對話共 2 則，在 /projects/p/attempts/ch01/s01/notes/第 1 刷/chat.md）");
    expect((await vfs.read({ path: "/projects/p/attempts/ch01/s01/notes/第 1 刷/chat.md" })).content).toMatch(/#1 學生〔🎓 教我〕（[^）]+）\n教我負負得正/);
    expect((await vfs.search({ keywords: ["SECRET"] })).content).toContain("沒有找到");
    const out = (await vfs.search({ keywords: ["負負得正"], path: "/projects/p/attempts" })).content;
    expect(out).toContain('read path="/projects/p/attempts/ch01/s01/notes/第 1 刷/attempt.md" start_line=<行號>');
  });

  it("各刷的附件與白板上的圖", async () => {
    const vfs = await mentorVfs(async (store, id) => {
      const notes = { kind: "notes" as const, node: "ch01/s01" };
      const att = await loadAttempt(store, "p", notes, id);
      const file: Attachment = { id: "f1", name: "筆記.txt", kind: "text", mime: "text/plain", size: 3, path: "attachments/f1.txt", textPath: "attachments/f1.json", parts: 1, chars: 6 };
      await writeJson(store, joinPath(attemptDir("p", notes, id), "attachments/f1.json"), { format: "text", parts: [{ title: "全文", text: "我的筆記：粒線體" }], images: [] });
      att.chat.push({ id: "m3", role: "user", text: "看筆記", time: "2026-11-11T10:00:00Z", attachments: [file] });
      att.figures["figures/f1.svg"] = "<svg xmlns='http://www.w3.org/2000/svg'/>";
      await saveAttempt(store, "p", notes, { ...att, rev: 1 }, new Set());
    });
    const base = "/projects/p/attempts/ch01/s01/notes/第 1 刷";
    expect((await vfs.read({ path: `${base}/attempt.md` })).content).toContain(`- ${base}/attachments/筆記.txt（`);
    expect((await vfs.read({ path: `${base}/attachments/筆記.txt` })).content).toContain("我的筆記：粒線體");
    expect((await vfs.view({ path: `${base}/figures/f1.svg` })).images?.[0].dataUrl).toBe("data:image/png;base64,SVG");
  });
});

describe("講義：目錄、很長時只附目錄、各講清單", () => {
  const sections = Array.from({ length: 12 }, (_, i) => `## 第 ${i + 1} 節\n${`第 ${i + 1} 節的內容。`.repeat(300)}`).join("\n\n");
  const input = (body: string): SessionPromptInput => ({
    kind: "notes",
    pack: { title: "生物", language: "zh-TW", subjectProfile: "science", audience: "高一" },
    guidance: "",
    lecture: { title: "1-1 細胞", objectives: ["說明細胞"], body, node: "ch01/s01" },
    lectures: [{ node: "ch01/s01", title: "1-1 細胞", videos: 3, problems: ["p01", "p02"] }, { node: "overview", title: "總覽" }],
  });

  it("目錄的 start_line 指到 lecture.md 的標題那一行", () => {
    const doc = lectureDocText({ title: "1-1 細胞", nodePath: "ch01/s01" }, ["說明細胞"], `# 細胞\n\n${sections}`);
    const m = /start_line=(\d+)｜第 5 節（\d+ 字）/.exec(lectureOutline(doc));
    expect(bodyOf(pageLines(doc, Number(m![1]), 100).text)[0]).toBe("## 第 5 節");
  });

  it(`超過 ${LONG_LECTURE_CHARS} 字只附學習目標與目錄；各講清單是資料夾路徑`, () => {
    const long = buildContext(input(`# 細胞\n\n${sections}`));
    expect(long.text).toContain('先用 read（path="/course/ch01/s01/lecture.md"');
    expect(long.text.length).toBeLessThan(3000);
    const short = buildContext(input("# 細胞\n\n細胞是生命的單位。"));
    expect(short.text).toContain("細胞是生命的單位。");
    expect(short.text).toContain("- /course/ch01/s01/：1-1 細胞（影片 3 支；經典題目 p01、p02）");
    expect(short.text).toMatch(/^- \/course\/overview\/：總覽$/m);
  });
});

describe("影片字幕", () => {
  it("WebVTT：時間與文字，去掉標記", () => {
    expect(parseVtt("WEBVTT\n\n1\n00:00:05.000 --> 00:00:07.000\n<v 老師>細胞是\n生命的單位\n\n00:01:02.500 --> 00:01:04.000\n粒線體")).toEqual([
      { start: 5, text: "細胞是 生命的單位" },
      { start: 62.5, text: "粒線體" },
    ]);
  });
});
