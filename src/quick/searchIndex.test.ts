/**
 * 快速學習的語意搜尋索引（SPEC §8.4.2 的「語意搜尋索引」、§12.8）：整章一次建好、清掉不再用到的、全部重算、背景工作。
 * 向量用固定的假模型（字元雙字組雜湊），和 semantic.test.ts 一樣。
 */
import { describe, expect, it } from "vitest";
import { RerankUnavailable } from "../agent/rerank";
import { cacheSignature, normalize, type EmbedFn, type SemanticConfig } from "../agent/semantic";
import { Vfs } from "../agent/vfs";
import { allAttachments, saveAttachment } from "../attach/store";
import type { Attachment } from "../attach/types";
import { documentsMount } from "../pdf/documents";
import { loadQuickRecords } from "../session/analytics";
import { emptyAttempt, saveAttemptAt } from "../session/attempts";
import { cancelPackIndex, cancelQuickIndex, indexJob, quickIndexKey, setCurrentSemantic, startPackIndex, startQuickIndex } from "../session/indexJobs";
import { buildPackIndex, MAX_LAZY_PACK_CHUNKS, packIndexReady, packIndexStatus, readVectors, semanticSearch, warmVectors } from "../session/semanticIndex";
import { courseMount, projectDir, thisMount } from "../session/vfsMounts";
import { blockWritesUnder, enqueueSave, unblockWritesUnder } from "../storage/saveQueue";
import { writeText } from "../storage/fs";
import { MemoryStore } from "../storage/memory";
import type { PackJson } from "../pack/types";
import { loadAllQuick } from "./mentorData";
import { RESOURCES_ROOT } from "./material";
import { buildQuickIndex, quickIndexStatus } from "./searchIndex";
import { appendResources, chapterDir, createChapter, createNote, loadNote, noteDir, removeResource, writeIntro, type ChapterMeta, type QuickNoteMeta } from "./store";
import { chapterMount, quickMount } from "./vfs";

const enc = (s: string) => new TextEncoder().encode(s);

const fakeEmbed =
  (calls: string[][] = [], dims = 64): EmbedFn =>
  async (inputs) => {
    calls.push(inputs);
    return inputs.map((t) => {
      const v = new Array<number>(64).fill(0);
      for (let i = 0; i + 1 < t.length; i++) v[(t.charCodeAt(i) * 31 + t.charCodeAt(i + 1)) % 64] += 1;
      return normalize(v.slice(0, dims));
    });
  };

/** 卡住一個動作：hold() 等到 release() 才繼續；begun 在第一次 hold() 時完成 */
function latch() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let started!: () => void;
  const begun = new Promise<void>((r) => (started = r));
  return {
    hold: async () => {
      started();
      await gate;
    },
    begun,
    release,
  };
}

/** 第一批送出時通知（等工作真的開始了再取消） */
function firstCall(inner: EmbedFn): { embed: EmbedFn; begun: Promise<void> } {
  let started!: () => void;
  const begun = new Promise<void>((r) => (started = r));
  return {
    embed: (inputs, signal) => {
      started();
      return inner(inputs, signal);
    },
    begun,
  };
}

/** 每一批等一下才回（可以取消） */
const slowEmbed =
  (seen: string[][] = []): EmbedFn =>
  (inputs, signal) =>
    new Promise((resolve, reject) => {
      seen.push(inputs);
      signal?.addEventListener("abort", () => reject(new DOMException("已取消", "AbortError")));
      setTimeout(() => resolve(fakeEmbed()(inputs)), 50);
    });

const cfg = (over: Partial<SemanticConfig> = {}): SemanticConfig => ({ baseUrl: "http://127.0.0.1:1234/v1", model: "fake", chunkChars: 120, overlapChars: 30, topK: 3, queryPrefix: "", ...over });
const sig = cacheSignature(cfg());

type Msg = { role: "user" | "assistant"; text: string; attachments?: Attachment[] };

async function writeNote(store: MemoryStore, chapterId: string, noteId: string, markdown: string, chat: Msg[]) {
  // 已經存過的筆記：接著它的版本號存（和白板頁一樣）
  const rev = (await loadNote(store, chapterId, noteId).catch(() => null))?.rev ?? 0;
  const a = {
    ...emptyAttempt(noteId),
    rev,
    markdown,
    chat: chat.map((m, i) => ({ id: `m${i}`, role: m.role, text: m.text, time: "2026-12-06T10:00:00.000Z", ...(m.attachments ? { attachments: m.attachments } : {}) })),
  };
  await saveAttemptAt(store, noteDir(chapterId, noteId), a, new Set());
}

async function addResource(store: MemoryStore, chapterId: string, name: string, text: string): Promise<Attachment> {
  const a = await saveAttachment(store, chapterDir(chapterId), { name, type: "text/markdown", bytes: enc(text) });
  await appendResources(store, chapterId, [a]);
  return a;
}

/** 一章：課程簡介、一份共用資源、兩個寫過的筆記（一個有附件）、一個沒寫過的筆記 */
async function fixture() {
  const store = new MemoryStore();
  const c = await createChapter(store, "細胞");
  const a = await createNote(store, c.id, "細胞膜");
  const b = await createNote(store, c.id, "粒線體");
  await createNote(store, c.id, "空白的");
  await writeIntro(store, c.id, "範圍：第 3 章，細胞的構造與功能。");
  const res = await addResource(store, c.id, "講義.md", "# 細胞膜\n磷脂雙層包住細胞，控制物質進出。\n\n# 運輸\n被動運輸順著濃度梯度；主動運輸逆著濃度梯度，要消耗能量。");
  const att = await saveAttachment(store, noteDir(c.id, a.id), { name: "筆記.txt", type: "text/plain", bytes: enc("我的筆記：鈉鉀幫浦把三個鈉離子送出去、兩個鉀離子送進來。") });
  await writeNote(store, c.id, a.id, "# 細胞膜\n細胞膜是磷脂雙層，膜上有通道蛋白。", [
    { role: "user", text: "什麼是被動運輸？", attachments: [att] },
    { role: "assistant", text: "順著濃度梯度移動，不用消耗能量，例如擴散。" },
  ]);
  await writeNote(store, c.id, b.id, "# 粒線體\n粒線體是細胞的發電廠。", [
    { role: "user", text: "粒線體做什麼？" },
    { role: "assistant", text: "進行細胞呼吸，產生 ATP，是細胞的能量工廠。" },
  ]);
  return { store, c, a, b, res };
}

/** 家教在某個筆記裡看到的：/chapter（其他筆記）、/this（自己的對話、附件、插入的 PDF） */
async function tutorVfs(store: MemoryStore, c: ChapterMeta, note: QuickNoteMeta): Promise<Vfs> {
  const dir = noteDir(c.id, note.id);
  const chat = (await loadNote(store, c.id, note.id)).chat;
  return new Vfs(
    [
      chapterMount({ store, chapter: c, skipNote: note.id, records: () => loadQuickRecords(store, c.id) }),
      thisMount({ store, dir, chat: () => chat, assistant: "家教", attachments: () => allAttachments(chat) }),
      documentsMount(store, dir),
    ],
    20000,
  );
}

/** 學習總導師看到的：/quick/<章節名>/ */
async function mentorVfs(store: MemoryStore): Promise<Vfs> {
  const chapters = await loadAllQuick(store);
  return new Vfs([quickMount({ store, chapters: async () => chapters })], 20000);
}

/** 每次讀寫前先呼叫 hook（第一個參數是路徑的那些）：用來在讀到某個檔案時插進別的動作 */
function watchStore(inner: MemoryStore, hook: (path: string) => void | Promise<void>): MemoryStore {
  return new Proxy(inner, {
    get(t, k) {
      const v = Reflect.get(t, k) as unknown;
      if (typeof v !== "function") return v;
      return async (...args: unknown[]) => {
        if (typeof args[0] === "string") await hook(args[0]);
        return (v as (...a: unknown[]) => unknown).apply(t, args);
      };
    },
  }) as MemoryStore;
}

/** 這一章各資料夾存了幾段向量 */
async function stored(store: MemoryStore, dirs: string[], s = sig): Promise<number> {
  let n = 0;
  for (const d of dirs) n += (await readVectors(store, d, s)).vectors.size;
  return n;
}

describe("快速學習的語意搜尋索引（SPEC §8.4.2）", () => {
  it("整章一次建好：家教（每個筆記）、學習總導師搜尋時只算查詢句", async () => {
    const { store, c, a, b } = await fixture();
    const before = await quickIndexStatus(store, c, cfg());
    expect(before.state).toBe("none");
    expect(before.total).toBeGreaterThan(0);
    expect(before.missing).toBe(before.total);
    const progress: Array<[number, number]> = [];
    const r = await buildQuickIndex(store, c, cfg(), fakeEmbed(), { now: new Date("2026-12-06T10:00:00.000Z"), onProgress: (d, t) => progress.push([d, t]) });
    expect(r.total).toBe(before.total);
    expect(r.embedded).toBe(r.total);
    expect(progress[0]).toEqual([0, r.total]);
    expect(progress[progress.length - 1]).toEqual([r.total, r.total]);
    expect(await quickIndexStatus(store, c, cfg())).toEqual({ state: "ready", total: r.total, missing: 0, builtAt: "2026-12-06T10:00:00.000Z" });
    // 課程簡介、共用資源在章節資料夾；各筆記的在筆記資料夾
    expect(await stored(store, [chapterDir(c.id)])).toBeGreaterThan(0);
    expect(await stored(store, [noteDir(c.id, a.id)])).toBeGreaterThan(0);
    expect(await stored(store, [noteDir(c.id, b.id)])).toBeGreaterThan(0);
    for (const vfs of [await tutorVfs(store, c, a), await tutorVfs(store, c, b), await mentorVfs(store)]) {
      const calls: string[][] = [];
      const res = await semanticSearch(store, vfs, { query: "主動運輸要消耗能量" }, cfg(), fakeEmbed(calls));
      expect(res.ok).toBe(true);
      expect(res.content).toMatch(/^\[1\] /m);
      expect(calls).toEqual([["主動運輸要消耗能量"]]);
    }
    // 再按一次：沒有要算的（只送一段探測：看看服務上的模型是不是換了）
    const calls: string[][] = [];
    expect(await buildQuickIndex(store, c, cfg(), fakeEmbed(calls))).toEqual({ total: r.total, embedded: 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(1);
  });

  it("重建索引：補算缺的，清掉不再用到的（刪掉的共用資源、改過的筆記）；總導師用的段落照樣留著", async () => {
    const { store, c, a, b, res } = await fixture();
    const dirs = [chapterDir(c.id), noteDir(c.id, a.id), noteDir(c.id, b.id)];
    await buildQuickIndex(store, c, cfg(), fakeEmbed());
    const chapterBefore = await stored(store, [chapterDir(c.id)]);
    await removeResource(store, c.id, res.id);
    await writeNote(store, c.id, a.id, "# 細胞膜\n改寫過的白板：膜蛋白負責運輸與辨識。", [
      { role: "user", text: "膜蛋白有哪些？" },
      { role: "assistant", text: "通道蛋白、載體蛋白與受體。" },
    ]);
    const stale = await quickIndexStatus(store, c, cfg());
    expect(stale.state).toBe("stale");
    expect(stale.missing).toBeGreaterThan(0);
    expect(stale.builtAt).toBeDefined();
    const calls: string[][] = [];
    const r = await buildQuickIndex(store, c, cfg(), fakeEmbed(calls));
    expect(r.embedded).toBe(stale.missing);
    // 缺的段落，加上一段探測
    expect(calls.flat()).toHaveLength(stale.missing + 1);
    // 刪掉的共用資源、改過的筆記的舊段落清掉：存的段數正好是現在的段數
    expect(await stored(store, [chapterDir(c.id)])).toBeLessThan(chapterBefore);
    expect(await stored(store, dirs)).toBe(r.total);
    const mentor: string[][] = [];
    expect((await semanticSearch(store, await mentorVfs(store), { query: "膜蛋白" }, cfg(), fakeEmbed(mentor))).ok).toBe(true);
    expect(mentor).toEqual([["膜蛋白"]]);
  });

  it("狀態：沒有內容；只有背景算過的共用資源是「有 n 段還沒算」；改過之後要補算；換了切段設定要重建", async () => {
    const store = new MemoryStore();
    const empty = await createChapter(store, "空的章節");
    await createNote(store, empty.id, "還沒寫");
    expect(await quickIndexStatus(store, empty, cfg())).toEqual({ state: "empty", total: 0, missing: 0 });
    // 空的章節按下去：沒有要算的，不會出錯
    expect(await buildQuickIndex(store, empty, cfg(), fakeEmbed())).toEqual({ total: 0, embedded: 0 });

    const { store: s2, c } = await fixture();
    // 匯入共用資源時在背景算的（ChapterHome 的做法）：有向量了，但還沒整章建立
    const vfs = new Vfs([chapterMount({ store: s2, chapter: c, records: () => loadQuickRecords(s2, c.id) })], 20000);
    await warmVectors(s2, vfs, RESOURCES_ROOT, cfg(), fakeEmbed());
    const warm = await quickIndexStatus(s2, c, cfg());
    expect(warm.state).toBe("stale");
    expect(warm.missing).toBeLessThan(warm.total);
    expect(warm.builtAt).toBeUndefined();

    await buildQuickIndex(s2, c, cfg(), fakeEmbed(), { now: new Date("2026-12-06T10:00:00.000Z") });
    await writeIntro(s2, c.id, "範圍：第 3 章與第 4 章（改過）。");
    const after = await quickIndexStatus(s2, c, cfg());
    expect(after).toMatchObject({ state: "stale", builtAt: "2026-12-06T10:00:00.000Z" });
    expect(after.missing).toBeGreaterThan(0);
    expect((await quickIndexStatus(s2, c, cfg({ chunkChars: 200 }))).state).toBe("outdated");
    // 換了設定之後只有一部分算過（例如 AI 搜尋時補算了一個筆記）：還是「要重建」
    const note = (await loadAllQuick(s2))[0].notes[0];
    await warmVectors(s2, await tutorVfs(s2, c, note), "/this", cfg({ chunkChars: 200 }), fakeEmbed());
    expect((await quickIndexStatus(s2, c, cfg({ chunkChars: 200 }))).state).toBe("outdated");
    // 重建之後全部換成新的設定
    await buildQuickIndex(s2, c, cfg({ chunkChars: 200 }), fakeEmbed());
    expect((await quickIndexStatus(s2, c, cfg({ chunkChars: 200 }))).state).toBe("ready");
  });

  it("建立時間是現在的設定建的才算：換了設定之後全部在搜尋時補算完，不顯示舊設定的時間", async () => {
    const store = new MemoryStore();
    // 沒有課程簡介、沒有共用資源：章節資料夾沒有段落（只記建立時間）
    const c = await createChapter(store, "細胞");
    const n = await createNote(store, c.id, "細胞膜");
    await writeNote(store, c.id, n.id, "細胞膜是磷脂雙層。", [{ role: "user", text: "細胞膜由什麼組成？" }]);
    await buildQuickIndex(store, c, cfg(), fakeEmbed(), { now: new Date("2026-12-06T10:00:00.000Z") });
    expect((await quickIndexStatus(store, c, cfg())).builtAt).toBe("2026-12-06T10:00:00.000Z");
    const other = cfg({ chunkChars: 200 });
    await warmVectors(store, await tutorVfs(store, c, n), "/this", other, fakeEmbed());
    await warmVectors(store, await mentorVfs(store), "/quick", other, fakeEmbed());
    // 之後新建的筆記的家教看到的 /chapter/notes/<這個筆記>/
    await warmVectors(store, new Vfs([chapterMount({ store, chapter: c, records: () => loadQuickRecords(store, c.id) })], 20000), "/chapter", other, fakeEmbed());
    expect(await quickIndexStatus(store, c, other)).toMatchObject({ state: "ready", missing: 0 });
    expect((await quickIndexStatus(store, c, other)).builtAt).toBeUndefined();
    // 之後筆記多寫一段：是「有 n 段還沒算」，不是「需要重建」（章節資料夾只記建立時間，不算；第一輪複查 P3）
    await writeNote(store, c.id, n.id, "細胞膜是磷脂雙層。膜上還有通道蛋白、載體蛋白與受體，負責運輸與辨識。", [{ role: "user", text: "細胞膜由什麼組成？" }]);
    expect((await quickIndexStatus(store, c, other)).state).toBe("stale");
  });

  it("全部重算：先清掉再全部算；中途取消時，還沒算的之後照樣補算", async () => {
    const { store, c, a, b } = await fixture();
    const dirs = [chapterDir(c.id), noteDir(c.id, a.id), noteDir(c.id, b.id)];
    const first = await buildQuickIndex(store, c, cfg(), fakeEmbed());
    const calls: string[][] = [];
    const r = await buildQuickIndex(store, c, cfg(), fakeEmbed(calls), { force: true, now: new Date("2026-12-07T10:00:00.000Z") });
    expect(r).toEqual({ total: first.total, embedded: first.total });
    expect(calls.flat()).toHaveLength(first.total);
    expect(await quickIndexStatus(store, c, cfg())).toMatchObject({ state: "ready", builtAt: "2026-12-07T10:00:00.000Z" });
    // 取消：已經清掉的不會又變成「已建立」
    const controller = new AbortController();
    const stop: EmbedFn = async (inputs, signal) => {
      controller.abort();
      if (signal?.aborted) throw new DOMException("已取消", "AbortError");
      return fakeEmbed()(inputs);
    };
    await expect(buildQuickIndex(store, c, cfg(), stop, { force: true, signal: controller.signal })).rejects.toThrow("已取消");
    const st = await quickIndexStatus(store, c, cfg());
    expect(st.state).toBe("none");
    expect(st.missing).toBe(st.total);
    expect(await stored(store, dirs)).toBe(0);
    // 之後重建索引照樣補算
    expect((await buildQuickIndex(store, c, cfg(), fakeEmbed())).embedded).toBe(first.total);
  });

  it("同一個服務換了模型（向量長度不同）：先算一段探測，長度不同的資料夾全部重算", async () => {
    const { store, c, a, b } = await fixture();
    await buildQuickIndex(store, c, cfg(), fakeEmbed());
    const r = await buildQuickIndex(store, c, cfg(), fakeEmbed([], 32));
    expect(r.embedded).toBe(r.total);
    for (const d of [chapterDir(c.id), noteDir(c.id, a.id), noteDir(c.id, b.id)]) expect((await readVectors(store, d, sig)).meta?.dim).toBe(32);
  });

  it("同一段文字在兩個筆記：只算一次，兩個筆記都存", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store, "細胞");
    const a = await createNote(store, c.id, "甲");
    const b = await createNote(store, c.id, "乙");
    const chat: Msg[] = [
      { role: "user", text: "細胞核做什麼？" },
      { role: "assistant", text: "保存遺傳物質，控制細胞的活動。" },
    ];
    await writeNote(store, c.id, a.id, "甲的白板", chat);
    await writeNote(store, c.id, b.id, "乙的白板", chat);
    const calls: string[][] = [];
    await buildQuickIndex(store, c, cfg(), fakeEmbed(calls));
    const texts = calls.flat();
    expect(new Set(texts).size).toBe(texts.length);
    const [va, vb] = [(await readVectors(store, noteDir(c.id, a.id), sig)).vectors, (await readVectors(store, noteDir(c.id, b.id), sig)).vectors];
    expect([...va.keys()].filter((k) => vb.has(k)).length).toBeGreaterThan(0);
    expect((await quickIndexStatus(store, c, cfg())).state).toBe("ready");
  });

  it("建立中刪掉某個筆記：那個筆記的向量不寫，內容也不再送出；其他照常", async () => {
    const { store, c, a, b } = await fixture();
    const gone = noteDir(c.id, b.id);
    blockWritesUnder(gone);
    try {
      const calls: string[][] = [];
      const r = await buildQuickIndex(store, c, cfg(), fakeEmbed(calls));
      expect(r.embedded).toBeLessThan(r.total);
      // 刪掉的筆記（白板寫「發電廠」）沒有送出；其他筆記（附件寫「鈉鉀幫浦」）照常
      expect(calls.flat().some((t) => t.includes("發電廠"))).toBe(false);
      expect(calls.flat().some((t) => t.includes("鈉鉀幫浦"))).toBe(true);
      expect(await stored(store, [gone])).toBe(0);
      expect(await stored(store, [chapterDir(c.id), noteDir(c.id, a.id)])).toBeGreaterThan(0);
    } finally {
      unblockWritesUnder(gone);
    }
  });
});

describe("建立中有別的寫入、同名章節、很多段（第一輪複查）", () => {
  it("探測不用已經刪除的筆記的段落（沒有課程簡介、共用資源時，第一段是第一個筆記的）", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store, "細胞");
    const a = await createNote(store, c.id, "甲");
    const b = await createNote(store, c.id, "乙");
    await writeNote(store, c.id, a.id, "甲筆記：高基氏體負責包裝蛋白質。", [{ role: "user", text: "高基氏體做什麼？" }]);
    await writeNote(store, c.id, b.id, "乙筆記：溶體分解老舊的胞器。", [{ role: "user", text: "溶體做什麼？" }]);
    await buildQuickIndex(store, c, cfg(), fakeEmbed());
    const gone = noteDir(c.id, a.id);
    blockWritesUnder(gone);
    try {
      const calls: string[][] = [];
      await buildQuickIndex(store, c, cfg(), fakeEmbed(calls));
      // 沒有缺的段落：只送了一段探測，是乙的
      expect(calls).toHaveLength(1);
      expect(calls[0][0]).not.toContain("高基氏體");
      expect(calls[0][0]).toContain("溶體");
    } finally {
      unblockWritesUnder(gone);
    }
  });

  it("建立中別人剛算好的向量（例如剛匯入的共用資源）不會被清掉", async () => {
    const { store, c } = await fixture();
    let once = false;
    const during: EmbedFn = async (inputs, signal) => {
      if (!once) {
        once = true;
        // 建立中匯入一份共用資源，章節主頁在背景算好它的向量
        await addResource(store, c.id, "補充.md", "# 溶體\n溶體含有水解酶，分解老舊的胞器與吞進來的物質。");
        const vfs = new Vfs([chapterMount({ store, chapter: c, records: () => loadQuickRecords(store, c.id) })], 20000);
        await warmVectors(store, vfs, RESOURCES_ROOT, cfg(), fakeEmbed());
      }
      return fakeEmbed()(inputs, signal);
    };
    await buildQuickIndex(store, c, cfg(), during);
    expect(once).toBe(true);
    expect(await quickIndexStatus(store, c, cfg())).toMatchObject({ state: "ready", missing: 0 });
  });

  it("同名的章節：總導師那邊的資料夾是「細胞（2）」，照樣算好", async () => {
    const { store } = await fixture();
    const c2 = await createChapter(store, "細胞");
    const n = await createNote(store, c2.id, "光合作用");
    await writeIntro(store, c2.id, "第二個同名的章節：光合作用與細胞呼吸。");
    // 有對話：note.md 寫著自己的路徑（…/chat.md），總導師那邊是 /quick/細胞（2）/notes/光合作用/chat.md
    await writeNote(store, c2.id, n.id, "葉綠體把光能變成化學能。", [{ role: "user", text: "光反應在哪裡進行？" }]);
    await buildQuickIndex(store, c2, cfg(), fakeEmbed());
    const vfs = await mentorVfs(store);
    expect((await vfs.list({ path: "/quick" })).content).toContain("細胞（2）");
    const calls: string[][] = [];
    const r = await semanticSearch(store, vfs, { query: "光合作用", path: "/quick/細胞（2）" }, cfg(), fakeEmbed(calls));
    expect(r.ok).toBe(true);
    expect(r.content).toContain("/quick/細胞（2）/notes/光合作用/note.md");
    expect(calls).toEqual([["光合作用"]]);
  });

  it("超過 10 批時中途存檔：取消之後，課程簡介和筆記已經算好的都留著", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store, "細胞");
    const n = await createNote(store, c.id, "細胞膜");
    const lines = (tag: string) => Array.from({ length: 200 }, (_, i) => `${tag}第 ${i + 1} 行：細胞的構造與功能 ${i}`).join(String.fromCharCode(10));
    await writeIntro(store, c.id, lines("簡介"));
    await writeNote(store, c.id, n.id, lines("白板"), []);
    const small = cfg({ chunkChars: 40, overlapChars: 0 });
    let batches = 0;
    const stop: EmbedFn = async (inputs, signal) => {
      batches++;
      if (batches > 10) throw new DOMException("已取消", "AbortError");
      return fakeEmbed()(inputs, signal);
    };
    await expect(buildQuickIndex(store, c, small, stop)).rejects.toThrow("已取消");
    const s = cacheSignature(small);
    expect(await stored(store, [chapterDir(c.id)], s)).toBeGreaterThan(0);
    expect(await stored(store, [noteDir(c.id, n.id)], s)).toBeGreaterThan(0);
    const st = await quickIndexStatus(store, c, small);
    expect(st.state).toBe("stale");
    expect(st.missing).toBeGreaterThan(0);
    expect(st.missing).toBeLessThan(st.total);
  });
});

describe("重建與背景搜尋同時讀寫快取（另一個 AI 第一次審查）", () => {
  it("全部重算之前開始算的向量，清掉之後才回來：不寫回", async () => {
    const { store, c, a, b } = await fixture();
    await buildQuickIndex(store, c, cfg(), fakeEmbed());
    await writeIntro(store, c.id, "範圍：第 3 章與第 4 章（改過），細胞的構造、功能與分裂。");
    // 舊模型：長度一樣、內容不同的向量；全部重算之前送出，很晚才回來
    const OLD = normalize(new Array<number>(64).fill(1));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const begun = new Promise<void>((r) => (started = r));
    const oldModel: EmbedFn = async (inputs) => {
      started();
      await gate;
      return inputs.map(() => OLD);
    };
    const vfs = new Vfs([chapterMount({ store, chapter: c, records: () => loadQuickRecords(store, c.id) })], 20000);
    const late = warmVectors(store, vfs, "/chapter", cfg(), oldModel);
    await begun;
    await buildQuickIndex(store, c, cfg(), fakeEmbed(), { force: true });
    release();
    await late;
    const isOld = (v: Float32Array) => v.every((x, i) => x === OLD[i]);
    for (const d of [chapterDir(c.id), noteDir(c.id, a.id), noteDir(c.id, b.id)]) expect([...(await readVectors(store, d, sig)).vectors.values()].some(isOld)).toBe(false);
    expect((await quickIndexStatus(store, c, cfg())).state).toBe("ready");
  });

  it("兩次建立重疊（直接呼叫）：先開始的那次在別人全部重算之後才算完，不寫回", async () => {
    const { store, c, a, b } = await fixture();
    await buildQuickIndex(store, c, cfg(), fakeEmbed());
    await writeIntro(store, c.id, "範圍：第 3 章與第 4 章（改過），細胞的構造、功能與分裂。");
    const OLD = normalize(new Array<number>(64).fill(1));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const begun = new Promise<void>((r) => (started = r));
    // 先開始的建立：探測之後的第一批卡住，回來的是舊模型的向量
    let n = 0;
    const oldModel: EmbedFn = async (inputs) => {
      if (++n === 2) {
        started();
        await gate;
      }
      return inputs.map(() => OLD);
    };
    const first = buildQuickIndex(store, c, cfg(), oldModel);
    await begun;
    await buildQuickIndex(store, c, cfg(), fakeEmbed(), { force: true });
    release();
    await first;
    const isOld = (v: Float32Array) => v.every((x, i) => x === OLD[i]);
    for (const d of [chapterDir(c.id), noteDir(c.id, a.id), noteDir(c.id, b.id)]) expect([...(await readVectors(store, d, sig)).vectors.values()].some(isOld)).toBe(false);
    expect((await quickIndexStatus(store, c, cfg())).state).toBe("ready");
  });

  it("全部重算清到一半才取消：全部清完再停（不會只清一部分）", async () => {
    const { store: inner, c, a, b } = await fixture();
    await buildQuickIndex(inner, c, cfg(), fakeEmbed());
    const controller = new AbortController();
    // 清掉章節資料夾的快取時按取消（筆記資料夾還沒清）
    const store = watchStore(inner, (path) => {
      if (path.startsWith(chapterDir(c.id)) && path.endsWith("index/vectors.bin")) controller.abort();
    });
    await expect(buildQuickIndex(store, c, cfg(), fakeEmbed(), { force: true, signal: controller.signal })).rejects.toThrow("已取消");
    expect(await stored(inner, [chapterDir(c.id), noteDir(c.id, a.id), noteDir(c.id, b.id)])).toBe(0);
    expect((await quickIndexStatus(inner, c, cfg())).state).toBe("none");
  });

  it("全部重算的第一個清除還在排隊時按取消：不清（另一個 AI 第二次審查 P3）", async () => {
    const { store, c, a, b } = await fixture();
    const dirs = [chapterDir(c.id), noteDir(c.id, a.id), noteDir(c.id, b.id)];
    await buildQuickIndex(store, c, cfg(), fakeEmbed(), { now: new Date("2026-12-06T10:00:00.000Z") });
    const before = await quickIndexStatus(store, c, cfg());
    const kept = await stored(store, dirs);
    // 一筆很慢的存檔擋住章節資料夾的佇列（讀章節內容不經過這個佇列）
    const slow = latch();
    const blocker = enqueueSave(chapterDir(c.id), slow.hold);
    await slow.begun;
    const controller = new AbortController();
    const calls: string[][] = [];
    const job = buildQuickIndex(store, c, cfg(), fakeEmbed(calls), { force: true, signal: controller.signal });
    // 等它讀完內容、清除排進佇列
    await new Promise((r) => setTimeout(r, 100));
    controller.abort();
    slow.release();
    await blocker;
    await expect(job).rejects.toThrow("已取消");
    expect(calls).toEqual([]);
    expect(await stored(store, dirs)).toBe(kept);
    expect(await quickIndexStatus(store, c, cfg())).toEqual(before);
  });

  it("讀章節內容時按取消：不清掉原本的索引，也不送出", async () => {
    const { store: inner, c } = await fixture();
    await buildQuickIndex(inner, c, cfg(), fakeEmbed(), { now: new Date("2026-12-06T10:00:00.000Z") });
    const before = await quickIndexStatus(inner, c, cfg());
    expect(before.state).toBe("ready");
    const controller = new AbortController();
    // 讀課程簡介的時候按取消
    const store = watchStore(inner, (path) => {
      if (path.endsWith("intro.md")) controller.abort();
    });
    const calls: string[][] = [];
    await expect(buildQuickIndex(store, c, cfg(), fakeEmbed(calls), { force: true, signal: controller.signal })).rejects.toThrow("已取消");
    expect(calls).toEqual([]);
    expect(await quickIndexStatus(inner, c, cfg())).toEqual(before);
    // 一般的重建也一樣：讀完內容就停，連探測那一段都不送
    const again = new AbortController();
    const plain = watchStore(inner, (path) => {
      if (path.endsWith("intro.md")) again.abort();
    });
    await expect(buildQuickIndex(plain, c, cfg(), fakeEmbed(calls), { signal: again.signal })).rejects.toThrow("已取消");
    expect(calls).toEqual([]);
    expect(await quickIndexStatus(inner, c, cfg())).toEqual(before);
  });

  it("讀章節內容的時候匯入並算好的共用資源：重建時不清掉", async () => {
    const { store: inner, c, res } = await fixture();
    await buildQuickIndex(inner, c, cfg(), fakeEmbed());
    let fired = false;
    // 重建讀到原本那份資源的文字時（資源清單已經讀過了），匯入一份新的、在背景算好
    const store = watchStore(inner, async (path) => {
      if (fired || !path.endsWith(res.textPath ?? res.path)) return;
      fired = true;
      await addResource(inner, c.id, "補充.md", "# 溶體\n溶體含有水解酶，分解老舊的胞器與吞進來的物質。");
      const vfs = new Vfs([chapterMount({ store: inner, chapter: c, records: () => loadQuickRecords(inner, c.id) })], 20000);
      await warmVectors(inner, vfs, RESOURCES_ROOT, cfg(), fakeEmbed());
    });
    await buildQuickIndex(store, c, cfg(), fakeEmbed());
    expect(fired).toBe(true);
    expect(await quickIndexStatus(inner, c, cfg())).toMatchObject({ state: "ready", missing: 0 });
  });
});

describe("背景工作（SPEC §8.4.2、§12.8）", () => {
  it("每章同時只跑一個；完成、取消；和學習包的工作分開", async () => {
    const { store, c } = await fixture();
    const key = quickIndexKey(c.id);
    expect(key).not.toBe(c.id);
    const seen: string[][] = [];
    const job = startQuickIndex(store, c, cfg(), slowEmbed(seen));
    expect(indexJob(key)?.running).toBe(true);
    // 已經在跑：不重複開始
    const again = startQuickIndex(store, c, cfg(), slowEmbed(seen));
    await Promise.all([job, again]);
    expect(indexJob(key)).toMatchObject({ running: false });
    expect(indexJob(key)?.error).toBeUndefined();
    const texts = seen.flat();
    expect(new Set(texts).size).toBe(texts.length);
    expect(indexJob(c.id)).toBeUndefined();
    expect((await quickIndexStatus(store, c, cfg())).state).toBe("ready");
    // 全部重算，取消
    const slow = firstCall(slowEmbed());
    const force = startQuickIndex(store, c, cfg(), slow.embed, { force: true });
    expect(indexJob(key)?.running).toBe(true);
    await slow.begun;
    cancelQuickIndex(c.id);
    await force;
    expect(indexJob(key)).toMatchObject({ running: false, error: "已取消" });
    expect((await quickIndexStatus(store, c, cfg())).state).not.toBe("ready");
  });

  it("撤回同意、關閉或換了服務：進行中的工作立刻停止；沒有同意時不開始", async () => {
    try {
      const { store, c } = await fixture();
      const key = quickIndexKey(c.id);
      setCurrentSemantic(cfg());
      const job = startQuickIndex(store, c, cfg(), slowEmbed());
      expect(indexJob(key)?.running).toBe(true);
      setCurrentSemantic(null);
      await job;
      expect(indexJob(key)).toMatchObject({ running: false, error: "已取消" });
      const seen: string[][] = [];
      await startQuickIndex(store, c, cfg(), slowEmbed(seen));
      expect(seen).toEqual([]);
    } finally {
      setCurrentSemantic(undefined);
    }
  });
});

describe("學習包的全部重算（SPEC §12.8）", () => {
  async function packStore() {
    const store = new MemoryStore();
    const root = "projects/p/pack";
    const pack = { title: "生物", overview: { title: "總覽" }, chapters: [{ id: "ch01", title: "第 1 章", sections: [{ id: "s01", number: "1-1", title: "細胞", problems: [] }] }] } as unknown as PackJson;
    await writeText(store, `${root}/overview/lecture.md`, "---\ntitle: 總覽\n---\n\n這門課介紹細胞與生命。");
    await writeText(store, `${root}/ch01/s01/lecture.md`, "---\ntitle: 1-1\n---\n\n# 細胞\n\n粒線體是細胞的能量工廠。\n\n核糖體負責製造蛋白質。\n\n細胞膜控制物質進出。");
    return { store, pack };
  }

  it("全部重算清掉之後、完成之前：語意搜尋不搜這個學習包，也不補算（對話開始時記下的「已建立」不算數）", async () => {
    const { store, pack } = await packStore();
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const begun = new Promise<void>((r) => (started = r));
    const held: EmbedFn = async (inputs, signal) => {
      started();
      await gate;
      return fakeEmbed()(inputs, signal);
    };
    const job = buildPackIndex(store, "p", pack, cfg(), held, { force: true });
    await begun;
    const vfs = new Vfs([courseMount(store, "p", pack, "/projects/p/course")], 8000);
    // 總導師（對話開始時記下這個學習包已建立）與家教（不給清單）
    for (const ready of [new Set([projectDir("p")]), undefined]) {
      const calls: string[][] = [];
      const r = await semanticSearch(store, vfs, { query: "粒線體" }, cfg(), fakeEmbed(calls), undefined, ready);
      expect(calls.flat().every((t) => t === "粒線體")).toBe(true);
      expect(r.content).not.toMatch(/^\[1\]/m);
      expect(r.content).toContain("語意搜尋索引還沒建立或正在重算，沒有搜：/projects/p");
    }
    // 家教看到的是 /course：註明 AI 看得到的路徑，不是內部的資料夾
    const tutor = await semanticSearch(store, new Vfs([courseMount(store, "p", pack, "/course")], 8000), { query: "粒線體" }, cfg(), fakeEmbed());
    expect(tutor.content).toContain("沒有搜：/course；");
    release();
    await job;
    const calls: string[][] = [];
    const r = await semanticSearch(store, vfs, { query: "粒線體" }, cfg(), fakeEmbed(calls), undefined, new Set([projectDir("p")]));
    expect(r.content).toMatch(/^\[1\]/m);
    expect(calls).toEqual([["粒線體"]]);
  });

  it("等查詢向量回來的時候學習包開始全部重算：不送出教材、不採用（另一個 AI 第二次審查 P2）", async () => {
    const { store, pack } = await packStore();
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    const vfs = new Vfs([courseMount(store, "p", pack, "/projects/p/course")], 8000);
    const query = latch();
    const calls: string[][] = [];
    const searchEmbed: EmbedFn = async (inputs, signal) => {
      calls.push(inputs);
      if (inputs[0] === "粒線體") await query.hold();
      return fakeEmbed()(inputs, signal);
    };
    const search = semanticSearch(store, vfs, { query: "粒線體" }, cfg(), searchEmbed, undefined, new Set([projectDir("p")]));
    await query.begun;
    // 搜尋已經通過「建好了沒」的檢查、正在等查詢向量：這時開始全部重算（清掉之後第一批卡住）
    const rebuild = latch();
    const job = buildPackIndex(
      store,
      "p",
      pack,
      cfg(),
      async (inputs, signal) => {
        await rebuild.hold();
        return fakeEmbed()(inputs, signal);
      },
      { force: true },
    );
    await rebuild.begun;
    // 全部重算中：家教也不提供這個學習包的語意搜尋
    expect(await packIndexReady(store, "p", cfg())).toBe(false);
    query.release();
    const r = await search;
    expect(calls.flat().every((t) => t === "粒線體")).toBe(true);
    expect(r.content).not.toMatch(/^\[1\]/m);
    expect(r.content).toContain("語意搜尋索引還沒建立或正在重算，沒有搜：/projects/p");
    rebuild.release();
    await job;
    expect((await packIndexStatus(store, "p", pack, cfg())).state).toBe("ready");
    expect(await packIndexReady(store, "p", cfg())).toBe(true);
  });

  it("全部重算按下之後、還沒清快取之前：也不算建好（家教不提供、搜尋不送出教材）", async () => {
    const { store, pack } = await packStore();
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    // 一筆很慢的存檔擋住專案資料夾的佇列：全部重算讀完內容、清除在排隊（快取還在）
    const slow = latch();
    const blocker = enqueueSave(projectDir("p"), slow.hold);
    await slow.begun;
    const job = buildPackIndex(store, "p", pack, cfg(), fakeEmbed(), { force: true });
    await new Promise((r) => setTimeout(r, 100));
    expect((await readVectors(store, projectDir("p"), sig)).vectors.size).toBeGreaterThan(0);
    expect(await packIndexReady(store, "p", cfg())).toBe(false);
    const calls: string[][] = [];
    const vfs = new Vfs([courseMount(store, "p", pack, "/projects/p/course")], 8000);
    const r = await semanticSearch(store, vfs, { query: "粒線體" }, cfg(), fakeEmbed(calls), undefined, new Set([projectDir("p")]));
    expect(calls.flat().every((t) => t === "粒線體")).toBe(true);
    expect(r.content).toContain("正在重算");
    slow.release();
    await blocker;
    await job;
    expect(await packIndexReady(store, "p", cfg())).toBe(true);
  });

  it("家教搜尋時跳過正在重算的教材、補算自己的對話時重算剛好做完：教材不採用、不出錯（第四輪複查）", async () => {
    const { store, pack } = await packStore();
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    const chat = [
      { id: "m1", role: "user" as const, text: "粒線體和葉綠體都有自己的 DNA 嗎？", time: "2026-12-06T10:00:00.000Z" },
      { id: "m2", role: "assistant" as const, text: "都有，這是內共生學說的證據之一。", time: "2026-12-06T10:00:01.000Z" },
    ];
    const vfs = new Vfs([courseMount(store, "p", pack, "/course"), thisMount({ store, dir: "s", chat: () => chat, assistant: "家教", attachments: () => [] })], 8000);
    const query = latch();
    const own = latch();
    const searchEmbed: EmbedFn = async (inputs, signal) => {
      await (inputs[0] === "粒線體" ? query : own).hold();
      return fakeEmbed()(inputs, signal);
    };
    const search = semanticSearch(store, vfs, { query: "粒線體" }, cfg(), searchEmbed);
    await query.begun;
    // 等查詢向量時開始全部重算（清掉之後第一批卡住）
    const rebuild = latch();
    const job = buildPackIndex(
      store,
      "p",
      pack,
      cfg(),
      async (inputs, signal) => {
        await rebuild.hold();
        return fakeEmbed()(inputs, signal);
      },
      { force: true },
    );
    await rebuild.begun;
    query.release();
    // 搜尋跳過教材、送出自己的對話段落；這時重算做完
    await own.begun;
    rebuild.release();
    await job;
    expect(await packIndexReady(store, "p", cfg())).toBe(true);
    own.release();
    const r = await search;
    expect(r.ok).toBe(true);
    expect(r.content).toMatch(/^\[1\] \/this\/chat\.md/m);
    expect(r.content).not.toMatch(/^\[\d\] \/course\//m);
    expect(r.content).toContain("沒有搜：/course；");
  });

  it("等查詢向量的時候按下全部重算、清除還在排隊：快取還沒清，這次也不用重算前的向量", async () => {
    const { store, pack } = await packStore();
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    const vfs = new Vfs([courseMount(store, "p", pack, "/projects/p/course")], 8000);
    const query = latch();
    const search = semanticSearch(store, vfs, { query: "粒線體" }, cfg(), async (inputs, signal) => {
      await query.hold();
      return fakeEmbed()(inputs, signal);
    });
    await query.begun;
    // 一筆很慢的存檔擋住專案資料夾的佇列：全部重算按下了，清除在排隊（快取還在、清掉次數沒變）
    const slow = latch();
    const blocker = enqueueSave(projectDir("p"), slow.hold);
    await slow.begun;
    const job = buildPackIndex(store, "p", pack, cfg(), fakeEmbed(), { force: true });
    await new Promise((r) => setTimeout(r, 50));
    query.release();
    const r = await search;
    expect(r.content).not.toMatch(/^\[\d\] \/projects\/p\//m);
    expect(r.content).toContain("沒有搜：/projects/p");
    slow.release();
    await blocker;
    await job;
  });

  it("補算時跳過正在重算的教材，重算還沒清就取消了：缺向量的教材段落不拿來算相似度（不出錯）", async () => {
    const { store, pack } = await packStore();
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    // 學習包改過一點（搜尋時要補算一段）；家教自己的對話也有新段落要補算
    await writeText(store, "projects/p/pack/ch01/s01/lecture.md", "---\ntitle: 1-1\n---\n\n# 細胞\n\n粒線體是細胞的能量工廠（改過）。");
    const chat = [{ id: "m1", role: "user" as const, text: "粒線體和葉綠體都有自己的 DNA 嗎？", time: "2026-12-06T10:00:00.000Z" }];
    const vfs = new Vfs([courseMount(store, "p", pack, "/course"), thisMount({ store, dir: "s", chat: () => chat, assistant: "家教", attachments: () => [] })], 8000);
    const query = latch();
    const own = latch();
    const sent: string[][] = [];
    const search = semanticSearch(store, vfs, { query: "粒線體" }, cfg(), async (inputs, signal) => {
      sent.push(inputs);
      await (inputs[0] === "粒線體" ? query : own).hold();
      return fakeEmbed()(inputs, signal);
    });
    await query.begun;
    // 按下全部重算，但清除排在一筆很慢的存檔後面（快取還沒清）
    const slow = latch();
    const blocker = enqueueSave(projectDir("p"), slow.hold);
    await slow.begun;
    const controller = new AbortController();
    const job = buildPackIndex(store, "p", pack, cfg(), fakeEmbed(), { force: true, signal: controller.signal });
    await new Promise((r) => setTimeout(r, 50));
    query.release();
    // 搜尋跳過正在重算的教材，只送自己的對話；這時取消重算（還沒清就停了）
    await own.begun;
    controller.abort();
    slow.release();
    await blocker;
    await expect(job).rejects.toThrow("已取消");
    expect(await packIndexReady(store, "p", cfg())).toBe(true);
    own.release();
    const r = await search;
    expect(r.ok).toBe(true);
    expect(sent.flat().some((t) => t.includes("改過"))).toBe(false);
    expect(r.content).toMatch(/^\[1\] \/this\/chat\.md/m);
    expect(r.content).toContain("沒有搜：/course；");
  });

  it("等查詢向量的時候清掉又取消重算：這次也不送教材、不採用（另一個 AI 第四次審查 P3）", async () => {
    const { store, pack } = await packStore();
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    const vfs = new Vfs([courseMount(store, "p", pack, "/projects/p/course")], 8000);
    const query = latch();
    const calls: string[][] = [];
    const search = semanticSearch(store, vfs, { query: "粒線體" }, cfg(), async (inputs, signal) => {
      calls.push(inputs);
      if (inputs[0] === "粒線體") await query.hold();
      return fakeEmbed()(inputs, signal);
    });
    await query.begun;
    // 等查詢向量時：全部重算清掉了快取，接著取消（不再是「正在重算」，但也還沒建好）
    const controller = new AbortController();
    const rebuild = latch();
    const job = buildPackIndex(
      store,
      "p",
      pack,
      cfg(),
      async (inputs, signal) => {
        await rebuild.hold();
        if (signal?.aborted) throw new DOMException("已取消", "AbortError");
        return fakeEmbed()(inputs, signal);
      },
      { force: true, signal: controller.signal },
    );
    await rebuild.begun;
    controller.abort();
    rebuild.release();
    await expect(job).rejects.toThrow("已取消");
    expect(await packIndexReady(store, "p", cfg())).toBe(false);
    query.release();
    const r = await search;
    expect(calls.flat().every((t) => t === "粒線體")).toBe(true);
    expect(r.content).not.toMatch(/^\[\d\] \/projects\/p\//m);
    expect(r.content).toContain("沒有搜：/projects/p");
  });

  it("等查詢向量的時候整次全部重算做完：這次不拿舊的查詢向量比新的索引（另一個 AI 第四次審查 P3）", async () => {
    const { store, pack } = await packStore();
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    const vfs = new Vfs([courseMount(store, "p", pack, "/projects/p/course")], 8000);
    const query = latch();
    const search = semanticSearch(store, vfs, { query: "粒線體" }, cfg(), async (inputs, signal) => {
      await query.hold();
      return fakeEmbed()(inputs, signal);
    });
    await query.begun;
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed(), { force: true });
    query.release();
    const r = await search;
    expect(r.content).not.toMatch(/^\[\d\] \/projects\/p\//m);
    expect(r.content).toContain("沒有搜：/projects/p");
    // 下一次搜尋照常
    expect((await semanticSearch(store, vfs, { query: "粒線體" }, cfg(), fakeEmbed())).content).toMatch(/^\[1\] \/projects\/p\//m);
  });

  it("補算的回應在整次全部重算做完之後才回來：這次搜尋不用它（另一個 AI 第三次審查 P3）", async () => {
    const { store, pack } = await packStore();
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    // 學習包改過一點：搜尋時要補算一段；補算用的是舊模型（長度一樣、內容不同），很晚才回來
    await writeText(store, "projects/p/pack/ch01/s01/lecture.md", "---\ntitle: 1-1\n---\n\n# 細胞\n\n粒線體是細胞的能量工廠（改過）。");
    const OLD = normalize(new Array<number>(64).fill(1));
    const fill = latch();
    const searchEmbed: EmbedFn = async (inputs, signal) => {
      if (inputs[0] === "粒線體") return fakeEmbed()(inputs, signal);
      await fill.hold();
      return inputs.map(() => OLD);
    };
    const vfs = new Vfs([courseMount(store, "p", pack, "/projects/p/course")], 8000);
    const search = semanticSearch(store, vfs, { query: "粒線體" }, cfg(), searchEmbed);
    await fill.begun;
    // 等補算的時候，整次全部重算做完
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed(), { force: true });
    expect(await packIndexReady(store, "p", cfg())).toBe(true);
    fill.release();
    const r = await search;
    expect(r.content).not.toMatch(/^\[\d\] \/projects\/p\//m);
    expect(r.content).toContain("沒有搜：/projects/p");
    // 下一次搜尋照常（用重算後的向量）
    const again = await semanticSearch(store, vfs, { query: "粒線體" }, cfg(), fakeEmbed());
    expect(again.content).toMatch(/^\[1\] \/projects\/p\//m);
  });

  it("補算的請求送出之後學習包才開始全部重算：結果不採用（另一個 AI 第二次審查 P2）", async () => {
    const { store, pack } = await packStore();
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    // 學習包改過一點：搜尋時要補算一段
    await writeText(store, "projects/p/pack/ch01/s01/lecture.md", "---\ntitle: 1-1\n---\n\n# 細胞\n\n粒線體是細胞的能量工廠（改過）。");
    const vfs = new Vfs([courseMount(store, "p", pack, "/projects/p/course")], 8000);
    const fill = latch();
    const searchEmbed: EmbedFn = async (inputs, signal) => {
      if (inputs[0] !== "粒線體") await fill.hold();
      return fakeEmbed()(inputs, signal);
    };
    const search = semanticSearch(store, vfs, { query: "粒線體" }, cfg(), searchEmbed, undefined, new Set([projectDir("p")]));
    await fill.begun;
    const rebuild = latch();
    const job = buildPackIndex(
      store,
      "p",
      pack,
      cfg(),
      async (inputs, signal) => {
        await rebuild.hold();
        return fakeEmbed()(inputs, signal);
      },
      { force: true },
    );
    await rebuild.begun;
    fill.release();
    const r = await search;
    expect(r.content).not.toMatch(/^\[1\]/m);
    expect(r.content).toContain("正在重算");
    rebuild.release();
    await job;
  });

  /** 兩個學習包（a：粒線體、b：葉綠體），都建好；總導師看到的 /projects/<id>/course */
  async function twoPacks() {
    const store = new MemoryStore();
    const pack = { title: "生物", overview: { title: "總覽" }, chapters: [] } as unknown as PackJson;
    const NL = String.fromCharCode(10);
    const body = (lines: string[]) => ["---", "title: 總覽", "---", "", ...lines].join(NL);
    await writeText(store, "projects/a/pack/overview/lecture.md", body(["甲包：粒線體是細胞的能量工廠，有兩層膜，內膜摺成嵴，增加表面積。", "", "甲包：粒線體進行細胞呼吸，把葡萄糖的化學能轉成 ATP，需要氧氣。", "", "甲包：粒線體有自己的 DNA 與核糖體，可以自己複製，是內共生學說的證據。", "", "甲包：粒線體數量多的細胞，例如肌肉細胞與肝細胞，需要的能量也多。"]));
    await writeText(store, "projects/b/pack/overview/lecture.md", body(["乙包：葉綠體是細胞進行光合作用的地方，裡面有類囊體堆疊成的葉綠餅。", "", "乙包：葉綠體把光能變成化學能，光反應在類囊體膜上產生 ATP 與 NADPH。", "", "乙包：葉綠體的暗反應在基質進行，固定二氧化碳，合成葡萄糖。", "", "乙包：葉綠體也有自己的 DNA，和粒線體一樣是內共生學說的證據。"]));
    await buildPackIndex(store, "a", pack, cfg(), fakeEmbed());
    await buildPackIndex(store, "b", pack, cfg(), fakeEmbed());
    const vfs = (s: MemoryStore) => new Vfs([courseMount(s, "a", pack, "/projects/a/course"), courseMount(s, "b", pack, "/projects/b/course")], 8000);
    /** 清掉甲包、接著取消重算（不再是「正在重算」，也還沒建好） */
    const clearAndCancel = async () => {
      const controller = new AbortController();
      await expect(
        buildPackIndex(
          store,
          "a",
          pack,
          cfg(),
          async () => {
            controller.abort();
            throw new DOMException("已取消", "AbortError");
          },
          { force: true, signal: controller.signal },
        ),
      ).rejects.toThrow("已取消");
    };
    return { store, pack, vfs, clearAndCancel };
  }

  it("確認好幾個學習包的時候，先確認過的被清掉了：這次也不送、不用（另一個 AI 第五次審查 P3）", async () => {
    const { store: inner, vfs, clearAndCancel } = await twoPacks();
    let fired = false;
    // 確認乙包建好了沒（讀它的 meta）的時候，甲包被清掉又取消重算
    const store = watchStore(inner, async (path) => {
      if (fired || path !== "projects/b/index/meta.json") return;
      fired = true;
      await clearAndCancel();
    });
    const calls: string[][] = [];
    const r = await semanticSearch(store, vfs(store), { query: "細胞" }, cfg(), fakeEmbed(calls));
    expect(fired).toBe(true);
    expect(calls.flat().some((t) => t.includes("甲包"))).toBe(false);
    expect(r.content).not.toMatch(/^\[\d\] \/projects\/a\//m);
    expect(r.content).toMatch(/^\[1\] \/projects\/b\//m);
    expect(r.content).toContain("沒有搜：/projects/a；");
  });

  it("Rerank 打分的時候學習包開始全部重算：它的段落不再送去打分，也不在結果裡（另一個 AI 第五次審查 P3）", async () => {
    const { store, pack, vfs } = await twoPacks();
    const withRerank = cfg({ topK: 2, rerank: { baseUrl: "http://127.0.0.1:1234/v1", model: "r", count: 4, concurrency: 1 } });
    const first = latch();
    const scored: string[] = [];
    let calls = 0;
    const score = async (_q: string, passage: string) => {
      scored.push(passage);
      if (++calls === 1) await first.hold();
      return passage.includes("甲包") ? 0.9 : 0.5;
    };
    const search = semanticSearch(store, vfs(store), { query: "細胞" }, withRerank, fakeEmbed(), undefined, undefined, score);
    await first.begun;
    // 第一段在打分的時候，甲包開始全部重算（清掉之後第一批卡住）
    const rebuild = latch();
    const job = buildPackIndex(
      store,
      "a",
      pack,
      cfg(),
      async (inputs, signal) => {
        await rebuild.hold();
        return fakeEmbed()(inputs, signal);
      },
      { force: true },
    );
    await rebuild.begun;
    first.release();
    const r = await search;
    // 每個學習包都有好幾段：第一段之後還有甲包的段落等著打分
    expect(scored.length).toBeGreaterThan(1);
    expect(scored.slice(1).some((p) => p.includes("甲包"))).toBe(false);
    expect(r.content).not.toMatch(/^\[\d\] \/projects\/a\//m);
    // 拿掉甲包之後照樣取滿：乙包的兩段都在
    expect(r.content.match(/^\[\d\] \/projects\/b\//gm)).toHaveLength(2);
    expect(r.content).toContain("沒有搜：/projects/a；");
    // 步驟紀錄寫的是真的送去打分的段數
    expect(r.summary).toContain(`Rerank ${scored.length} 段，`);
    rebuild.release();
    await job;
  });

  it("只搜一個學習包、Rerank 等待的時候它開始重算：回「沒有可以語意搜尋的文字」並註明（不是空的結果清單）", async () => {
    const { store, pack, vfs } = await twoPacks();
    const withRerank = cfg({ topK: 2, rerank: { baseUrl: "http://127.0.0.1:1234/v1", model: "r", count: 4, concurrency: 1 } });
    const first = latch();
    const score = async () => {
      await first.hold();
      return 0.9;
    };
    const search = semanticSearch(store, vfs(store), { query: "細胞", path: "/projects/a" }, withRerank, fakeEmbed(), undefined, undefined, score);
    await first.begun;
    const rebuild = latch();
    const job = buildPackIndex(
      store,
      "a",
      pack,
      cfg(),
      async (inputs, signal) => {
        await rebuild.hold();
        return fakeEmbed()(inputs, signal);
      },
      { force: true },
    );
    await rebuild.begun;
    first.release();
    const r = await search;
    expect(r.content).toContain("/projects/a 底下沒有可以語意搜尋的文字。");
    expect(r.content).toContain("沒有搜：/projects/a；");
    expect(r.content).not.toMatch(/^\[\d\] /m);
    rebuild.release();
    await job;
  });

  it("甲包占滿 Rerank 的候選、之後開始重算：從完整的排序補上乙包還能用的段落（另一個 AI 第六次審查 P3）", async () => {
    // 候選 2 段（都是甲包）：Rerank 成功、失敗（改照向量相似度）都要補上；候選 3 段（甲甲乙）：Rerank 過的乙包一段，再補一段
    for (const [count, fails] of [
      [2, false],
      [2, true],
      [3, false],
    ] as const) {
      const { store, pack, vfs } = await twoPacks();
      const withRerank = cfg({ topK: 2, rerank: { baseUrl: "http://127.0.0.1:1234/v1", model: "r", count, concurrency: 1 } });
      const first = latch();
      const scored: string[] = [];
      const score = async (_q: string, passage: string) => {
        scored.push(passage);
        if (scored.length === 1) await first.hold();
        if (fails) throw new RerankUnavailable("Rerank 服務連不上");
        return 0.9;
      };
      const search = semanticSearch(store, vfs(store), { query: "甲包：粒線體" }, withRerank, fakeEmbed(), undefined, undefined, score);
      await first.begun;
      expect(scored[0]).toContain("甲包");
      const rebuild = latch();
      const job = buildPackIndex(
        store,
        "a",
        pack,
        cfg(),
        async (inputs, signal) => {
          await rebuild.hold();
          return fakeEmbed()(inputs, signal);
        },
        { force: true },
      );
      await rebuild.begun;
      first.release();
      const r = await search;
      expect(r.content).not.toMatch(/^\[\d\] \/projects\/a\//m);
      expect(r.content.match(/^\[\d\] \/projects\/b\//gm)).toHaveLength(2);
      // 補上的是另一段，不是同一段列兩次
      const where = r.content.match(/^\[\d\] \/projects\/b\/\S+ 第 \d+–\d+ 行/gm)!.map((l) => l.replace(/^\[\d\] /, ""));
      expect(new Set(where).size).toBe(2);
      expect(r.content).toContain("沒有搜：/projects/a；");
      // 候選全部不能用：等於照向量相似度；Rerank 過的還有一段：其他的照相似度補上
      if (count === 2 && !fails) expect(r.content).toContain("最相近的 2 段");
      if (count === 3) expect(r.content).toContain("Rerank 1 段後分數最高的 1 段（Rerank 分數高的在前；同分照相似度）；另外照相似度補上 1 段");
      rebuild.release();
      await job;
    }
  });

  it("Rerank 時因為排隊重算跳過的段落，重算在清除前取消了：不標成 Rerank 0 分，照相似度補位（另一個 AI 第七次審查 P3）", async () => {
    const { store, pack, vfs } = await twoPacks();
    // 候選 3 段（甲甲乙），全部都要
    const withRerank = cfg({ topK: 3, rerank: { baseUrl: "http://127.0.0.1:1234/v1", model: "r", count: 3, concurrency: 1 } });
    const first = latch();
    const last = latch();
    const scored: string[] = [];
    const score = async (_q: string, passage: string) => {
      scored.push(passage);
      if (scored.length === 1) await first.hold();
      if (scored.length === 2) await last.hold();
      return passage.includes("甲包") ? 0.9 : 0.5;
    };
    const search = semanticSearch(store, vfs(store), { query: "甲包：粒線體" }, withRerank, fakeEmbed(), undefined, undefined, score);
    await first.begun;
    expect(scored[0]).toContain("甲包");
    // 甲包按下全部重算，但清除排在一筆很慢的存檔後面（快取還沒清）
    const slow = latch();
    const blocker = enqueueSave(projectDir("a"), slow.hold);
    await slow.begun;
    const controller = new AbortController();
    const job = buildPackIndex(store, "a", pack, cfg(), fakeEmbed(), { force: true, signal: controller.signal });
    await new Promise((r) => setTimeout(r, 50));
    first.release();
    // 甲包的第二段跳過評分，接著乙包那段在打分；這時重算還沒清就取消了
    await last.begun;
    expect(scored[1]).toContain("乙包");
    controller.abort();
    slow.release();
    await blocker;
    await expect(job).rejects.toThrow("已取消");
    last.release();
    const r = await search;
    // 甲包的索引照樣能用：跳過評分的那段照相似度補上，不是「Rerank 0.00」
    expect(r.content).not.toContain("Rerank 0.00");
    expect(r.content).toContain("Rerank 2 段後分數最高的 2 段（Rerank 分數高的在前；同分照相似度）；另外照相似度補上 1 段");
    expect(r.content.match(/^\[\d\] \/projects\/a\//gm)).toHaveLength(2);
    expect(r.content).not.toContain("沒有搜");
    expect(r.summary).toContain("Rerank 2 段，");
  });

  it("Rerank 等待的時候開始重算、接著 Rerank 服務失敗改照向量相似度：也不用那個學習包", async () => {
    const { store, pack, vfs } = await twoPacks();
    const withRerank = cfg({ topK: 2, rerank: { baseUrl: "http://127.0.0.1:1234/v1", model: "r", count: 4, concurrency: 1 } });
    const first = latch();
    const score = async () => {
      await first.hold();
      throw new RerankUnavailable("Rerank 服務連不上");
    };
    const search = semanticSearch(store, vfs(store), { query: "細胞" }, withRerank, fakeEmbed(), undefined, undefined, score);
    await first.begun;
    const rebuild = latch();
    const job = buildPackIndex(
      store,
      "a",
      pack,
      cfg(),
      async (inputs, signal) => {
        await rebuild.hold();
        return fakeEmbed()(inputs, signal);
      },
      { force: true },
    );
    await rebuild.begun;
    first.release();
    const r = await search;
    expect(r.content).toContain("這次照向量相似度");
    expect(r.content).not.toMatch(/^\[\d\] \/projects\/a\//m);
    expect(r.content).toMatch(/^\[1\] \/projects\/b\//m);
    expect(r.content).toContain("沒有搜：/projects/a；");
    rebuild.release();
    await job;
  });

  it("大學習包（超過 200 段）在等查詢向量的時候被清掉：跳過它、註明，不是回「請重建索引」的錯誤", async () => {
    const { store, pack } = await packStore();
    const NL = String.fromCharCode(10);
    const body = Array.from({ length: 900 }, (_, i) => `第 ${i + 1} 行：細胞的構造與功能 ${i + 1}。`).join(NL);
    await writeText(store, "projects/p/pack/ch01/s01/lecture.md", ["---", "title: 1-1", "---", "", body].join(NL));
    const built = await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    expect(built.total).toBeGreaterThan(MAX_LAZY_PACK_CHUNKS);
    const vfs = new Vfs([courseMount(store, "p", pack, "/projects/p/course")], 8000);
    const query = latch();
    const search = semanticSearch(store, vfs, { query: "細胞" }, cfg(), async (inputs, signal) => {
      await query.hold();
      return fakeEmbed()(inputs, signal);
    });
    await query.begun;
    const rebuild = latch();
    const job = buildPackIndex(
      store,
      "p",
      pack,
      cfg(),
      async (inputs, signal) => {
        await rebuild.hold();
        return fakeEmbed()(inputs, signal);
      },
      { force: true },
    );
    await rebuild.begun;
    query.release();
    const r = await search;
    expect(r.ok).toBe(true);
    expect(r.content).not.toContain("重建索引");
    expect(r.content).toContain("沒有搜：/projects/p");
    rebuild.release();
    await job;
  });

  it("補算教材分好幾批送：第一批送出之後開始重算，後面的批次不再送那個學習包的教材（另一個 AI 第六次審查 P3）", async () => {
    const { store, pack } = await packStore();
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    // 學習包更新：新增的段落超過一批（16 段），搜尋時要分好幾批補算
    const NL = String.fromCharCode(10);
    const added = Array.from({ length: 120 }, (_, i) => `新增第 ${i + 1} 行：粒線體相關的補充內容，編號 ${i + 1}。`).join(NL);
    await writeText(store, "projects/p/pack/ch01/s01/lecture.md", ["---", "title: 1-1", "---", "", added].join(NL));
    const vfs = new Vfs([courseMount(store, "p", pack, "/projects/p/course")], 8000);
    const batch1 = latch();
    const sent: string[][] = [];
    const search = semanticSearch(store, vfs, { query: "粒線體" }, cfg(), async (inputs, signal) => {
      sent.push(inputs);
      if (sent.length === 2) await batch1.hold();
      return fakeEmbed()(inputs, signal);
    });
    await batch1.begun;
    expect(sent[1].length).toBe(16);
    const rebuild = latch();
    const job = buildPackIndex(
      store,
      "p",
      pack,
      cfg(),
      async (inputs, signal) => {
        await rebuild.hold();
        return fakeEmbed()(inputs, signal);
      },
      { force: true },
    );
    await rebuild.begun;
    batch1.release();
    const r = await search;
    expect(sent.slice(2).flat().some((t) => t.includes("新增"))).toBe(false);
    expect(r.content).not.toMatch(/^\[\d\] \/projects\/p\//m);
    rebuild.release();
    await job;
  });

  it("先清掉再全部算；取消後是「還沒建立」", async () => {
    const { store, pack } = await packStore();
    const first = await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    const calls: string[][] = [];
    const r = await buildPackIndex(store, "p", pack, cfg(), fakeEmbed(calls), { force: true });
    expect(r).toEqual({ total: first.total, embedded: first.total });
    expect(calls.flat()).toHaveLength(first.total);
    expect((await packIndexStatus(store, "p", pack, cfg())).state).toBe("ready");
    const slow = firstCall(slowEmbed());
    const job = startPackIndex(store, "p", pack, cfg(), slow.embed, { force: true });
    expect(indexJob("p")?.running).toBe(true);
    await slow.begun;
    cancelPackIndex("p");
    await job;
    expect(indexJob("p")).toMatchObject({ running: false, error: "已取消" });
    expect((await packIndexStatus(store, "p", pack, cfg())).state).toBe("none");
    expect((await readVectors(store, projectDir("p"), sig)).vectors.size).toBe(0);
  });
});
