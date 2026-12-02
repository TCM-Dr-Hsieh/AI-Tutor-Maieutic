/**
 * 快速學習（SPEC §8.4）：存取、教材與預算、prompt、讀檔範圍、匯出、學習總導師。
 * 畫面（左欄、章節主頁、筆記）在瀏覽器實測；這裡測資料與給 AI 的內容。
 */
import { describe, expect, it } from "vitest";
import { buildContext, buildSystemPrompt, type SessionPromptInput } from "../agent/sessionPrompt";
import { Vfs } from "../agent/vfs";
import { saveAttachment } from "../attach/store";
import type { Attachment } from "../attach/types";
import type { ExportRenderer } from "../export/markdown";
import { exportMarkdown } from "../export/run";
import type { ExportSink } from "../export/sinks";
import { mentorTools } from "../mentor/tools";
import { parseGoLink, parseQuickLink } from "../mentor/data";
import { boardPdf } from "../pdf/boardPdf";
import { listDocuments } from "../pdf/documents";
import { appendRecord, loadQuickRecords, loadRecords, type AssessmentRecord } from "../session/analytics";
import { emptyAttempt, saveAttemptAt } from "../session/attempts";
import { placeDir, placeKey, placeOwner, placeSession } from "../session/place";
import { CorruptJsonError } from "../storage/fs";
import { MemoryStore } from "../storage/memory";
import { collectQuick } from "./export";
import { loadAllQuick, quickOverview, quickProgressText, quickScoresText } from "./mentorData";
import { loadQuickMaterial, noteFolderNames, planResources, quickSessionMaterial, QUICK_MATERIAL_CHARS, type ResourceDoc } from "./material";
import { draftPrompt, parseDraft } from "./objectives";
import {
  appendResources,
  chapterDir,
  CHAPTERS_INDEX,
  cleanObjectives,
  createChapter,
  createNote,
  deleteChapter,
  deleteNote,
  INTRO_LIMIT,
  listAllNotes,
  listChapters,
  listNotes,
  listResources,
  nextName,
  noteDir,
  normalizeSettings,
  readChapterSettings,
  readIntro,
  removeResource,
  renameChapter,
  renameNote,
  resourcesPath,
  saveChapterSettings,
  setNoteObjectives,
  writeIntro,
} from "./store";
import { chapterMount, quickMount } from "./vfs";

const enc = (s: string) => new TextEncoder().encode(s);

/** 最小的 PDF：兩頁，第 1 頁有文字、第 2 頁空白（和 pdf.test.ts 的一樣） */
function makePdf(text = "Hello PDF page one with enough words"): Uint8Array {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 6 0 R >> >> >>",
    null,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << >> >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = `BT /F1 12 Tf 20 120 Td (${text}) Tj ET`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    const body = o ?? `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return enc(out);
}

/** 匯入一份共用資源（和章節主頁一樣：存進章節的 attachments/，再加進清單） */
async function addResource(store: MemoryStore, chapterId: string, name: string, type: string, bytes: Uint8Array): Promise<Attachment> {
  const a = await saveAttachment(store, chapterDir(chapterId), { name, type, bytes });
  await appendResources(store, chapterId, [a]);
  return a;
}

/** 存一個筆記的白板（和白板頁存檔一樣的格式） */
async function writeNote(store: MemoryStore, chapterId: string, noteId: string, markdown: string, chat: Array<{ role: "user" | "assistant"; text: string }> = []) {
  const a = { ...emptyAttempt(noteId), markdown, chat: chat.map((m, i) => ({ id: `m${i}`, role: m.role, text: m.text, time: "2026-11-24T10:00:00.000Z" })) };
  await saveAttemptAt(store, noteDir(chapterId, noteId), a, new Set());
}

function record(chapterId: string, noteId: string, name: string, score: number, time: string): AssessmentRecord {
  return {
    id: `r-${noteId}-${time}`,
    deviceId: "dev-test",
    projectId: chapterId,
    source: "quick",
    packVersion: "",
    nodePath: noteId,
    sessionKind: "notes",
    attemptId: noteId,
    attemptName: name,
    time,
    rubric: "notes-v1",
    score,
    breakdown: [{ key: "coverage", label: "涵蓋度", score, max: 10, by: "llm" }],
    strengths: ["比喻清楚"],
    weaknesses: ["主動運輸講得不完整"],
    suggestions: [],
    stats: { modes: { teach: 2 } },
    model: "m",
    checkpointSeq: 1,
  };
}

describe("快速學習的存取（SPEC §8.4.8）", () => {
  it("章節：預設名稱「章節 N」、照建立的順序、改名；刪除留下標記，編號不重複", async () => {
    const store = new MemoryStore();
    const a = await createChapter(store);
    const b = await createChapter(store, "  細胞生物學期中考  ");
    expect(a.name).toBe("章節 1");
    expect(b.name).toBe("細胞生物學期中考");
    expect((await listChapters(store)).map((c) => c.name)).toEqual(["章節 1", "細胞生物學期中考"]);
    await renameChapter(store, a.id, "英文寫作");
    await renameChapter(store, a.id, "   ");
    expect((await listChapters(store))[0].name).toBe("英文寫作");
    await createNote(store, b.id, "細胞膜");
    await writeIntro(store, b.id, "簡介");
    const r = await deleteChapter(store, b.id);
    expect(r.leftover).toBe(0);
    expect((await listChapters(store)).map((c) => c.name)).toEqual(["英文寫作"]);
    // 整個資料夾（簡介、筆記）都不在了；清單上留下刪除標記
    expect(await store.exists(chapterDir(b.id))).toBe(false);
    const raw = JSON.parse(new TextDecoder().decode(await store.readBytes(CHAPTERS_INDEX))) as { chapters: Array<{ id: string; deleted?: boolean }> };
    expect(raw.chapters.find((c) => c.id === b.id)?.deleted).toBe(true);
    // 預設名稱看所有（含已刪除的）同樣格式的名稱
    expect(nextName("章節", [...raw.chapters.map((c) => ({ ...c, name: "x", createdAt: "" })), { id: "z", name: "章節 7", createdAt: "", deleted: true }])).toBe("章節 8");
  });

  it("筆記：預設名稱、學習目標清掉編號與空白行（最多 10 個、每個 200 字）；刪除的筆記不能再改，評分紀錄保留", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store);
    const n1 = await createNote(store, c.id);
    const n2 = await createNote(store, c.id);
    expect([n1.name, n2.name]).toEqual(["筆記 1", "筆記 2"]);
    const saved = await setNoteObjectives(store, c.id, n1.id, ["1. 說明流體鑲嵌模型", "", "- 比較主動與被動運輸", "  ", "（3）不算編號的括號留著"]);
    expect(saved).toEqual(["說明流體鑲嵌模型", "比較主動與被動運輸", "（3）不算編號的括號留著"]);
    expect((await listNotes(store, c.id))[0].objectives).toEqual(saved);
    // 全部清掉：清單上不留空的 objectives
    await setNoteObjectives(store, c.id, n1.id, ["", " "]);
    expect((await listNotes(store, c.id))[0]).not.toHaveProperty("objectives");
    expect(cleanObjectives(Array.from({ length: 14 }, (_, i) => `目標 ${i}`))).toHaveLength(10);
    expect([...cleanObjectives(["字".repeat(300)])[0]]).toHaveLength(200);
    await renameNote(store, c.id, n2.id, "粒線體");
    await appendRecord(store, record(c.id, n2.id, "粒線體", 7, "2026-11-24T10:00:00.000Z"));
    await deleteNote(store, c.id, n2.id);
    expect((await listNotes(store, c.id)).map((n) => n.name)).toEqual(["筆記 1"]);
    expect((await listAllNotes(store, c.id)).find((n) => n.id === n2.id)?.deleted).toBe(true);
    await expect(renameNote(store, c.id, n2.id, "再改")).rejects.toThrow(/已經刪除/);
    // 評分紀錄在章節的 analytics/，刪除筆記時保留；和專案的評分紀錄分開
    expect((await loadQuickRecords(store, c.id)).map((r) => r.attemptId)).toEqual([n2.id]);
    expect(await loadRecords(store, c.id)).toEqual([]);
    // 改過名的不算：現有的「筆記 N」只有筆記 1
    expect(await createNote(store, c.id).then((n) => n.name)).toBe("筆記 2");
  });

  it("科目只收 6 種、程度最多 60 字；課程簡介超過 30,000 字截掉", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store);
    expect(await readChapterSettings(store, c.id)).toEqual({ subjectProfile: "general", audience: "" });
    await saveChapterSettings(store, c.id, { subjectProfile: "science", audience: ` ${"高".repeat(80)} ` });
    const s = await readChapterSettings(store, c.id);
    expect(s.subjectProfile).toBe("science");
    expect([...s.audience]).toHaveLength(60);
    expect(normalizeSettings({ subjectProfile: "chemistry" }).subjectProfile).toBe("general");
    expect(await readIntro(store, c.id)).toBe("");
    await writeIntro(store, c.id, "a".repeat(INTRO_LIMIT + 50));
    expect((await readIntro(store, c.id)).length).toBe(INTRO_LIMIT);
  });

  it("共用資源：加進清單、刪除時刪檔；清單壞掉時讀不出來，也不會被蓋掉", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store);
    const a = await addResource(store, c.id, "講義.md", "text/markdown", enc("# 細胞膜\n磷脂雙層"));
    const b = await addResource(store, c.id, "補充.txt", "text/plain", enc("主動運輸需要 ATP"));
    expect((await listResources(store, c.id)).map((r) => r.name)).toEqual(["講義.md", "補充.txt"]);
    await removeResource(store, c.id, a.id);
    expect((await listResources(store, c.id)).map((r) => r.id)).toEqual([b.id]);
    expect(await store.exists(`${chapterDir(c.id)}/${a.path}`)).toBe(false);
    expect(await store.exists(`${chapterDir(c.id)}/${b.path}`)).toBe(true);
    await store.writeBytes(resourcesPath(c.id), enc("{壞掉"));
    await expect(listResources(store, c.id)).rejects.toThrow(/讀不到共用學習資源的清單/);
    const extra = await saveAttachment(store, chapterDir(c.id), { name: "新.txt", type: "text/plain", bytes: enc("x") });
    await expect(appendResources(store, c.id, [extra])).rejects.toThrow();
    // 加不進清單：剛存的檔案刪掉，壞掉的清單照原樣留著
    expect(await store.exists(`${chapterDir(c.id)}/${extra.path}`)).toBe(false);
    expect(new TextDecoder().decode(await store.readBytes(resourcesPath(c.id)))).toBe("{壞掉");
    expect(CorruptJsonError).toBeTruthy();
  });

  it("白板頁的位置：快速學習的筆記存在 quick/<章節>/notes/<筆記>/，存檔 handle 記得是哪個筆記", () => {
    const place = { kind: "quick" as const, chapter: { id: "c1", name: "章" }, note: { id: "n1", name: "筆記 1", createdAt: "" } };
    expect(placeDir(place)).toBe("quick/c1/notes/n1");
    expect(placeSession(place)).toEqual({ kind: "notes", node: "n1" });
    expect(placeKey(place)).toBe("quick/c1@n1");
    expect(placeOwner(place)).toEqual({ kind: "quickNote", chapterId: "c1", noteId: "n1" });
  });
});

describe("快速學習的教材與預算（SPEC §8.4.4）", () => {
  const doc = (name: string, chars: number, kind: Attachment["kind"] = "text"): ResourceDoc => {
    const a = { id: name, name, kind, mime: "", size: 1, path: `attachments/${name}` } as Attachment;
    return { a, path: `/chapter/resources/${name}`, label: name, text: kind === "image" ? null : "字".repeat(chars), outline: kind === "image" ? null : () => `${name} 的目錄` };
  };

  it("課程簡介和整份放進來的資源合計 30,000 字：放不下的只附目錄，後面短的照樣整份放；圖片只列出來", () => {
    const intro = "簡".repeat(10000);
    const plan = planResources(intro, [doc("a.md", 15000), doc("b.pdf", 8000), doc("c.png", 0, "image"), doc("d.txt", 4000), doc("e.txt", 1000)]);
    expect(plan.prompt.included.map((r) => r.path)).toEqual(["/chapter/resources/a.md", "/chapter/resources/d.txt", "/chapter/resources/e.txt"]);
    expect(plan.prompt.outlines.map((r) => [r.path, r.outline])).toEqual([["/chapter/resources/b.pdf", "b.pdf 的目錄"]]);
    expect(plan.prompt.images.map((r) => r.path)).toEqual(["/chapter/resources/c.png"]);
    const used = intro.length + plan.prompt.included.reduce((n, r) => n + r.text.length, 0);
    expect(used).toBeLessThanOrEqual(QUICK_MATERIAL_CHARS);
    // 給批改員等人的教材：簡介＋整份放進來的資源（不含只附目錄的）
    expect(plan.body).toContain("【課程簡介】");
    expect(plan.body).toContain("【共用學習資源：/chapter/resources/d.txt】");
    expect(plan.body).not.toContain("b.pdf");
    // 簡介本身就滿了：資源全部只附目錄
    expect(planResources("簡".repeat(QUICK_MATERIAL_CHARS), [doc("x.md", 1)]).prompt.included).toEqual([]);
  });

  it("其他筆記只列名稱、學習目標、最後修改（不含這個筆記）；同名的資料夾加（2）；資源的檔名和讀檔一樣", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store, "細胞");
    const n1 = await createNote(store, c.id, "細胞膜");
    const n2 = await createNote(store, c.id, "細胞膜");
    const n3 = await createNote(store, c.id, "粒線體");
    await setNoteObjectives(store, c.id, n2.id, ["說明流體鑲嵌模型"]);
    await writeNote(store, c.id, n2.id, "第二個筆記的白板");
    await writeIntro(store, c.id, "範圍：第 3 章");
    await addResource(store, c.id, "講義.md", "text/markdown", enc("磷脂雙層"));
    await addResource(store, c.id, "講義.md", "text/markdown", enc("第二份"));
    const m = await loadQuickMaterial(store, c.id, n3.id);
    expect(m.prompt.notes.map((n) => [n.path, n.objectives, !!n.updatedAt])).toEqual([
      ["/chapter/notes/細胞膜", [], false],
      ["/chapter/notes/細胞膜（2）", ["說明流體鑲嵌模型"], true],
    ]);
    expect(m.prompt.included.map((r) => r.path)).toEqual(["/chapter/resources/講義.md", "/chapter/resources/講義（2）.md"]);
    expect(m.prompt.intro).toBe("範圍：第 3 章");
    expect(quickSessionMaterial(m, { ...n3, objectives: ["x"] })).toEqual({ lecture: { title: "粒線體", objectives: ["x"], body: m.body }, guidance: "" });
    expect(noteFolderNames([n1, n2, n3, { id: "z", name: "a/b", createdAt: "" }]).get("z")).toBe("a／b");
  });
});

describe("快速學習的 prompt（SPEC §8.4.4）", () => {
  const quickInput = (objectives: string[]): SessionPromptInput => ({
    kind: "notes",
    pack: { title: "細胞生物學", language: "zh-TW", subjectProfile: "science", audience: "" },
    quick: {
      intro: "請多用生活比喻。",
      included: [{ path: "/chapter/resources/講義.md", label: "講義.md（文字檔）", text: "### 講義\n磷脂雙層" }],
      outlines: [{ path: "/chapter/resources/課本.pdf", label: "課本.pdf（PDF，80 頁）", outline: "課本.pdf 的目錄（共 80 頁）" }],
      images: [{ path: "/chapter/resources/圖.png", label: "圖.png（圖片）" }],
      notes: [{ path: "/chapter/notes/粒線體", name: "粒線體", objectives: ["說明 ATP 的來源"], updatedAt: "2026-11-23T10:00:00.000Z" }],
    },
    guidance: "",
    lecture: { title: "細胞膜", objectives, body: "簡介＋資源" },
    chem: true,
  });
  const packInput: SessionPromptInput = {
    kind: "notes",
    pack: { title: "測試", language: "zh-TW", subjectProfile: "math", audience: "國中" },
    guidance: "",
    lecture: { title: "一講", objectives: ["目標一"], body: "講義", node: "ch01" },
  };

  it("system prompt：教材是課程簡介與共用資源，查資料用 /chapter（沒有 /course）；學習包的 prompt 不受影響", () => {
    const p = buildSystemPrompt(quickInput([]));
    expect(p).toContain("快速學習的筆記（費曼學習法）");
    expect(p).toContain("【課程簡介】與【共用學習資源】是你的依據");
    expect(p).toContain("/chapter/intro.md");
    expect(p).toContain("/chapter/notes/<筆記名>/");
    expect(p).toMatch(/不能改其他筆記的白板/);
    expect(p).toContain("沒有學習目標時");
    expect(p).toContain("（沒有指定；從學生的訊息判斷）");
    expect(p).not.toContain("/course");
    expect(p).not.toContain("講義已經有合適的圖");
    expect(p).not.toContain("旁白投影片");
    expect(p).not.toContain("以講義為準");
    // 化學模組照科目
    expect(p).toContain("化學");
    const pack = buildSystemPrompt(packInput);
    expect(pack).toContain("教學筆記（費曼學習法）");
    expect(pack).toContain("/course/<節點>/lecture.md");
    expect(pack).toContain("講義已經有合適的圖時，用 insert_lecture_image");
    expect(pack).not.toContain("/chapter/");
    expect(pack).not.toContain("快速學習");
  });

  it("第一則上下文：學習目標（沒有時說明照教材的順序）、課程簡介、資源全文與目錄、圖片、其他筆記", () => {
    const none = buildContext(quickInput([]));
    expect(none.text).toContain("【快速學習】細胞生物學");
    expect(none.text).toContain("【這個筆記】細胞膜");
    expect(none.text).toContain("這個筆記沒有列出學習目標");
    expect(none.text).toContain("請多用生活比喻。");
    expect(none.text).toContain("=== /chapter/resources/講義.md（講義.md（文字檔）），全文 ===\n### 講義\n磷脂雙層");
    expect(none.text).toContain("/chapter/resources/課本.pdf（課本.pdf（PDF，80 頁）），放不下全文，只附目錄");
    expect(none.text).toContain("- /chapter/resources/圖.png（圖.png（圖片））");
    expect(none.text).toContain("- /chapter/notes/粒線體：粒線體（學習目標：1. 說明 ATP 的來源；最後修改 11/23）");
    const some = buildContext(quickInput(["說明流體鑲嵌模型"]));
    expect(some.text).toContain("1. 說明流體鑲嵌模型");
    expect(some.text).not.toContain("沒有列出學習目標");
    // 學習包的照舊
    expect(buildContext(packInput).text).toContain("【講義全文");
  });

  it("請 AI 擬學習目標：送課程簡介、資源、其他筆記的目標與白板；只收 JSON 的 objectives", () => {
    const q = quickInput([]).quick!;
    const { system, user } = draftPrompt({ chapter: "細胞生物學", note: "細胞膜", audience: "高二", quick: q, board: "我寫的" });
    expect(system).toMatch(/3～7 個學習目標/);
    expect(user).toContain("【這個筆記】細胞膜");
    expect(user).toContain("請多用生活比喻。");
    expect(user).toContain("粒線體：說明 ATP 的來源");
    expect(user).toContain("我寫的");
    expect(parseDraft({ objectives: ["1. 甲", "", "乙"] })).toEqual(["甲", "乙"]);
    expect(() => parseDraft({ objectives: [] })).toThrow();
    expect(() => parseDraft({ list: ["甲"] })).toThrow();
  });
});

describe("快速學習的讀檔範圍（SPEC §8.4.4、§8.4.5）", () => {
  async function fixture() {
    const store = new MemoryStore();
    const c = await createChapter(store, "細胞");
    const me = await createNote(store, c.id, "細胞膜");
    const other = await createNote(store, c.id, "粒線體");
    const blank = await createNote(store, c.id, "空白的");
    await setNoteObjectives(store, c.id, other.id, ["說明 ATP 的來源"]);
    await writeNote(store, c.id, other.id, "粒線體是發電廠", [
      { role: "user", text: "粒線體做什麼？" },
      { role: "assistant", text: "產生 ATP" },
    ]);
    await writeNote(store, c.id, me.id, "我自己的白板");
    await writeIntro(store, c.id, "範圍：第 3 章");
    await addResource(store, c.id, "講義.md", "text/markdown", enc("# 細胞膜\n磷脂雙層"));
    await appendRecord(store, record(c.id, other.id, "粒線體", 8, "2026-11-24T10:00:00.000Z"));
    return { store, c, me, other, blank };
  }

  it("家教：讀得到課程簡介、共用資源、其他筆記（note.md 含學習目標、白板、評分），讀不到自己的筆記；沒寫過的只列資料夾", async () => {
    const { store, c, me } = await fixture();
    const vfs = new Vfs([chapterMount({ store, chapter: c, skipNote: me.id, records: () => loadQuickRecords(store, c.id) })], 20000);
    const list = await vfs.list({ path: "/chapter" });
    expect(list.content).toContain("intro.md");
    expect(list.content).toContain("resources/");
    expect((await vfs.list({ path: "/chapter/resources" })).content).toContain("講義.md");
    const notes = (await vfs.list({ path: "/chapter/notes" })).content;
    expect(notes).toContain("粒線體/");
    expect(notes).toContain("空白的");
    expect(notes).not.toContain("細胞膜");
    expect((await vfs.read({ path: "/chapter/intro.md" })).content).toContain("範圍：第 3 章");
    expect((await vfs.read({ path: "/chapter/resources/講義.md" })).content).toContain("磷脂雙層");
    const note = (await vfs.read({ path: "/chapter/notes/粒線體/note.md" })).content;
    expect(note).toContain("1. 說明 ATP 的來源");
    expect(note).toContain("粒線體是發電廠");
    expect(note).toContain("【評分】");
    expect((await vfs.read({ path: "/chapter/notes/粒線體/chat.md" })).content).toContain("產生 ATP");
    expect((await vfs.read({ path: "/chapter/notes/細胞膜/note.md" })).ok).toBe(false);
    expect((await vfs.search({ query: "發電廠" })).content).toContain("/chapter/notes/粒線體/note.md");
  });

  it("總導師：/quick/<章節名>/ 底下所有筆記", async () => {
    const { store } = await fixture();
    const chapters = await loadAllQuick(store);
    const vfs = new Vfs([quickMount({ store, chapters: async () => chapters })], 20000);
    expect((await vfs.list({ path: "/quick" })).content).toContain("細胞/");
    expect((await vfs.list({ path: "/quick/細胞" })).content).toContain("intro.md");
    const notes = (await vfs.list({ path: "/quick/細胞/notes" })).content;
    expect(notes).toContain("細胞膜/");
    expect(notes).toContain("粒線體/");
    expect((await vfs.read({ path: "/quick/細胞/notes/細胞膜/note.md" })).content).toContain("我自己的白板");
  });

  it("總導師的統計：概況、進度、評分（id 是 quick/<章節 id>），工具也接受這個 id", async () => {
    const { store, c, other } = await fixture();
    const [d] = await loadAllQuick(store);
    const overview = quickOverview([d]);
    expect(overview).toContain(`id：quick/${c.id}`);
    expect(overview).toContain("學習筆記：已開始 2／3，已完成（評分過）1");
    const progress = quickProgressText(d);
    expect(progress).toContain(`${other.id}｜粒線體（/quick/細胞/notes/粒線體/）｜已完成（最近 8 分，評分 1 次）｜1. 說明 ATP 的來源`);
    expect(progress).toContain("空白的（/quick/細胞/notes/空白的/）｜未開始");
    expect(progress).toContain(`#quick/${c.id}`);
    expect(quickScoresText(d)).toContain("| 粒線體 | 8/10 |");
    expect(quickScoresText(d, { since: "2026-12-01" })).toContain("這個範圍內還沒有評分紀錄");
    const tools = mentorTools({ store, guide: [], limit: 20000 });
    expect((await tools.run("list_projects", {})).content).toContain(`quick/${c.id}`);
    expect((await tools.run("get_progress", { project_id: `quick/${c.id}` })).content).toContain("快速學習的章節：細胞");
    expect((await tools.run("get_scores", { project_id: `quick/${c.id}` })).content).toContain("粒線體");
    expect((await tools.run("get_scores", {})).content).toContain("細胞（快速學習）");
    expect((await tools.run("get_progress", { project_id: "quick/nope" })).ok).toBe(false);
  });

  it("對話裡的連結：#quick/<章節>（主頁）、#quick/<章節>/<筆記>；id 叫 quick 的學習包的 #go/quick/… 照舊是專案的連結", () => {
    expect(parseQuickLink("#quick/c1")).toEqual({ chapterId: "c1" });
    expect(parseQuickLink("#quick/c1/n2")).toEqual({ chapterId: "c1", noteId: "n2" });
    expect(parseQuickLink("#quick/c1/n2/x")).toBeNull();
    expect(parseGoLink("#quick/c1/n2")).toBeNull();
    expect(parseQuickLink("#go/p/notes:ch01")).toBeNull();
    expect(parseGoLink("#go/p/notes:ch01")).toEqual({ projectId: "p", code: "notes:ch01" });
    // id 剛好叫 quick 的學習包（第一輪複查）：封面、節點、百分比編碼的冒號都照舊是專案的連結
    for (const href of ["#go/quick/project", "#go/quick/notes:ch01", "#go/quick/notes%3Ach01"]) expect(parseQuickLink(href)).toBeNull();
    expect(parseGoLink("#go/quick/project")).toEqual({ projectId: "quick", code: "project" });
    expect(parseGoLink("#go/quick/notes:ch01")).toEqual({ projectId: "quick", code: "notes:ch01" });
    expect(parseGoLink("#go/quick/notes%3Ach01")).toEqual({ projectId: "quick", code: "notes:ch01" });
  });
});

describe("插入本章的共用 PDF（SPEC §8.4.4）", () => {
  it("清單列出共用 PDF；插入時複製一份到這個筆記的 documents/（同一份只存一次），之後刪掉共用資源也不受影響", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store);
    const n = await createNote(store, c.id);
    const pdf = await addResource(store, c.id, "講義.pdf", "application/pdf", makePdf());
    await addResource(store, c.id, "補充.txt", "text/plain", enc("x"));
    const dir = noteDir(c.id, n.id);
    const access = boardPdf({ store, dir, chat: () => [], shared: async () => ({ dir: chapterDir(c.id), list: await listResources(store, c.id) }) });
    const sources = await access.sources();
    expect(sources.map((s) => [s.name, s.from, s.path])).toEqual([["講義.pdf", "shared", `shared:${pdf.id}`]]);
    const copied = await access.adopt!(sources[0]);
    expect(copied.from).toBe("document");
    expect(copied.path).toMatch(/^documents\/.+\.pdf$/);
    const again = await access.adopt!(sources[0]);
    expect(again.path).toBe(copied.path);
    expect(await listDocuments(store, dir)).toHaveLength(1);
    await removeResource(store, c.id, pdf.id);
    expect((await access.bytes(copied.path)).length).toBeGreaterThan(0);
    await expect(access.adopt!(sources[0])).rejects.toThrow(/已經不在共用學習資源裡/);
    // 沒有共用資源的白板（學習包的一刷）沒有 adopt
    expect(boardPdf({ store, dir, chat: () => [] }).adopt).toBeUndefined();
  });
});

describe("快速學習的匯出（SPEC §8.4.6）", () => {
  class MemSink implements ExportSink {
    files = new Map<string, Uint8Array | string>();
    async begin(name: string) {
      return name;
    }
    async write(p: string, d: Uint8Array | string) {
      this.files.set(p, d);
    }
    async finish() {
      return { location: "" };
    }
  }
  const renderer: ExportRenderer = { svgToPng: async () => enc("PNG"), blockSvg: async () => "<svg/>" };

  it("整章：00 課程簡介（只有白板；完整版附共用資源原檔）、筆記照順序編號；空的筆記略過；也可以只匯出一個筆記", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store, "細胞");
    const a = await createNote(store, c.id, "細胞膜");
    await createNote(store, c.id, "空白的");
    const b = await createNote(store, c.id, "粒線體");
    await writeNote(store, c.id, a.id, "# 細胞膜\n我的講解", [{ role: "user", text: "問題" }]);
    await writeNote(store, c.id, b.id, "粒線體是發電廠");
    await writeIntro(store, c.id, "範圍：第 3 章");
    await addResource(store, c.id, "講義.md", "text/markdown", enc("磷脂雙層"));
    await appendRecord(store, record(c.id, a.id, "細胞膜", 9, "2026-11-24T10:00:00.000Z"));
    const chapter = (await listChapters(store))[0];
    const items = await collectQuick(store, chapter);
    expect(items.map((x) => x.meta.name)).toEqual(["00 課程簡介", "01 細胞膜", "03 粒線體"]);
    expect(items[0].boardOnly).toBe(true);
    expect(items[0].attempt.markdown).toContain("範圍：第 3 章");
    expect(items[1].records.map((r) => r.score)).toEqual([9]);
    expect((await collectQuick(store, chapter, b.id)).map((x) => x.meta.name)).toEqual(["03 粒線體"]);

    const full = new MemSink();
    await exportMarkdown({ pack: { title: chapter.name }, items, full: true, sink: full, renderer });
    const names = [...full.files.keys()];
    // 一個筆記一個 md，配一個同名的 assets（SPEC §8.4.6）；共用資源的原檔放進課程簡介的 assets
    expect(names).toContain("00 課程簡介.md");
    expect(names).toContain("00 課程簡介.assets/講義.md");
    expect(names).not.toContain("00 課程簡介 AI 對話.md");
    expect(names).not.toContain("00 課程簡介 評分紀錄.md");
    expect(names).toContain("01 細胞膜.md");
    expect(names).toContain("01 細胞膜 AI 對話.md");
    expect(names).toContain("01 細胞膜 評分紀錄.md");
    expect(names).toContain("03 粒線體.md");
    const lean = new MemSink();
    await exportMarkdown({ pack: { title: chapter.name }, items, full: false, sink: lean, renderer });
    // 精簡版沒有共用資源的原檔（子 agent 複查 F4：原本找「學習資源」，新結構下一定找不到，等於沒在測）
    expect(lean.files.has("00 課程簡介.assets/講義.md")).toBe(false);
    expect(lean.files.has("00 課程簡介.md")).toBe(true);
  });
});
