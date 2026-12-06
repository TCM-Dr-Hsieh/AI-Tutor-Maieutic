/** 語意搜尋（SPEC §12.8）：切段、向量服務、索引、查詢。向量用固定的假模型（字元雙字組雜湊）。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cacheSignature, chunkKey, chunkText, defaultQueryPrefix, EMBED_BATCH, EMBEDDING_REVOKED, httpEmbed, isLocalUrl, normalize, QWEN3_QUERY_PREFIX, type EmbedFn, type SemanticConfig } from "./semantic";
import { pageLines, textLines } from "./paging";
import { toolsForMode } from "./tools";
import { Vfs } from "./vfs";
import { MemoryStore } from "../storage/memory";
import { writeJson, writeText } from "../storage/fs";
import { DEFAULT_SETTINGS, semanticConfig, type Settings } from "../lib/settings";
import { buildPackIndex, MAX_LAZY_PACK_CHUNKS, packIndexReady, packIndexStatus, readVectors, semanticSearch, warmVectors } from "../session/semanticIndex";
import { courseMount, projectDir, thisMount } from "../session/vfsMounts";
import { cancelPackIndex, guardedEmbed, indexJob, restartPackIndex, setCurrentSemantic, startPackIndex } from "../session/indexJobs";
import type { PackJson } from "../pack/types";
import type { Attachment } from "../attach/types";

/** 假的向量模型：字元雙字組雜湊到 64 維（字面相近的段落比較像） */
const fakeEmbed = (calls: string[][] = []): EmbedFn => async (inputs) => {
  calls.push(inputs);
  return inputs.map((t) => {
    const v = new Array<number>(64).fill(0);
    for (let i = 0; i + 1 < t.length; i++) v[(t.charCodeAt(i) * 31 + t.charCodeAt(i + 1)) % 64] += 1;
    return normalize(v);
  });
};

const cfg = (over: Partial<SemanticConfig> = {}): SemanticConfig => ({ baseUrl: "http://127.0.0.1:1234/v1", model: "fake", chunkChars: 120, overlapChars: 30, topK: 3, queryPrefix: "", ...over });

describe("切段", () => {
  const text = Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 行：${"細胞".repeat(8)}`).join("\n");

  it("整行放進一段、不超過上限；重疊是整行；每一行都有段落涵蓋", () => {
    const chunks = chunkText(text, 120, 30);
    const lines = textLines(text);
    for (const c of chunks) {
      expect(c.text.length).toBeLessThanOrEqual(120);
      expect(c.text).toBe(lines.slice(c.from - 1, c.to).join("\n"));
    }
    for (let i = 1; i < chunks.length; i++) expect(chunks[i].from).toBeLessThanOrEqual(chunks[i - 1].to);
    const covered = new Set(chunks.flatMap((c) => Array.from({ length: c.to - c.from + 1 }, (_, k) => c.from + k)));
    expect(covered.size).toBe(lines.length);
  });

  it("一行太長時切開，盡量切在句尾", () => {
    const long = `${"甲".repeat(90)}。${"乙".repeat(90)}。${"丙".repeat(30)}`;
    const chunks = chunkText(long, 120, 0);
    expect(chunks[0].text.endsWith("。")).toBe(true);
    expect(chunks.every((c) => c.from === 1 && c.to === 1 && c.text.length <= 120)).toBe(true);
    expect(chunks.map((c) => c.text).join("")).toBe(long);
  });

  it("段落雜湊與設定簽名；本機網址；Qwen3 的查詢前綴", () => {
    expect(chunkKey("細胞")).toBe(chunkKey("細胞"));
    expect(chunkKey("細胞")).not.toBe(chunkKey("細胞膜"));
    const sig = (over: Partial<{ baseUrl: string; model: string; chunkChars: number; overlapChars: number }> = {}) =>
      cacheSignature({ baseUrl: "http://127.0.0.1:1234/v1", model: "m", chunkChars: 500, overlapChars: 100, ...over });
    expect(sig()).not.toBe(sig({ chunkChars: 400 }));
    // 不同服務上同名的模型：向量不一樣，快取不能沿用；結尾的 / 不算不同
    expect(sig()).not.toBe(sig({ baseUrl: "http://localhost:5000/v1" }));
    expect(sig()).toBe(sig({ baseUrl: "http://127.0.0.1:1234/v1/" }));
    expect(["http://127.0.0.1:1234/v1", "http://127.1.2.3/v1", "http://localhost:1234/v1", "http://[::1]:1234/v1"].every(isLocalUrl)).toBe(true);
    expect(isLocalUrl("https://openrouter.ai/api/v1")).toBe(false);
    // 127. 開頭的網域名稱不是本機
    expect(["http://127.example.com/v1", "http://127.0.0.1.evil.com/v1", "http://127.0.0.999/v1"].some(isLocalUrl)).toBe(false);
    expect(defaultQueryPrefix("text-embedding-qwen3-embedding-4b@q4_k_m")).toBe(QWEN3_QUERY_PREFIX);
    expect(defaultQueryPrefix("text-embedding-nomic-embed-text-v1.5")).toBe("");
  });
});

describe("設定", () => {
  const s = (over: Partial<Settings>): Settings => ({ ...DEFAULT_SETTINGS, semanticEnabled: true, semanticModel: "text-embedding-qwen3-embedding-4b@q4_k_m", ...over });
  it("沒有開啟、沒有模型、外部服務沒同意時不能用；本機不用同意", () => {
    expect(semanticConfig(s({ semanticEnabled: false }))).toBeNull();
    expect(semanticConfig(s({ semanticModel: "" }))).toBeNull();
    expect(semanticConfig(s({ semanticUrl: "https://api.example.com/v1" }))).toBeNull();
    expect(semanticConfig(s({ semanticUrl: "https://api.example.com/v1", semanticConsentUrl: "https://api.example.com/v1" }))).not.toBeNull();
    const c = semanticConfig(s({ semanticOverlap: 9999 }))!;
    expect(c).toMatchObject({ baseUrl: "http://127.0.0.1:1234/v1", chunkChars: 500, overlapChars: 250, topK: 10, queryPrefix: QWEN3_QUERY_PREFIX });
    expect(semanticConfig(s({ semanticPrefix: "" }))!.queryPrefix).toBe("");
  });
});

describe("向量服務（HTTP）", () => {
  afterEach(() => vi.unstubAllGlobals());
  it(`一次送 ${EMBED_BATCH} 段、照 index 排好、向量正規化；連不上時說明`, async () => {
    const sizes: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { input: string[] };
        sizes.push(body.input.length);
        const data = body.input.map((t, i) => ({ index: i, embedding: [t.length, 0, 0] })).reverse();
        return new Response(JSON.stringify({ data }), { status: 200 });
      }),
    );
    const out = await httpEmbed({ baseUrl: "http://127.0.0.1:1234/v1", model: "m" })(Array.from({ length: 20 }, (_, i) => "x".repeat(i + 1)));
    expect(sizes).toEqual([16, 4]);
    expect(out).toHaveLength(20);
    expect([...out[0]]).toEqual([1, 0, 0]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(httpEmbed({ baseUrl: "http://127.0.0.1:1234/v1", model: "m" })(["x"])).rejects.toThrow(/LM Studio 有開嗎/);
  });
});

async function packStore() {
  const store = new MemoryStore();
  const root = "projects/p/pack";
  const pack = { title: "生物", overview: { title: "總覽" }, chapters: [{ id: "ch01", title: "第 1 章", sections: [{ id: "s01", number: "1-1", title: "細胞", problems: ["p01"] }] }] } as unknown as PackJson;
  await writeText(store, `${root}/overview/lecture.md`, "---\ntitle: 總覽\n---\n\n這門課介紹細胞與生命。");
  const body = ["# 細胞", "", "粒線體是細胞的能量工廠，負責產生能量。", "", "核糖體負責製造蛋白質。", "", "細胞膜包住細胞，控制物質進出。", "", "葉綠體進行光合作用，把光能變成化學能。"].join("\n");
  await writeText(store, `${root}/ch01/s01/lecture.md`, `---\ntitle: 1-1\n---\n\n${body}`);
  await writeText(store, `${root}/ch01/s01/problems/p01/question.md`, "---\ntitle: 粒線體\n---\n\n粒線體的功能是什麼？");
  await writeText(store, `${root}/ch01/s01/problems/p01/answer.md`, "---\nanswer: SECRET\n---\n\nSECRET 粒線體是能量工廠");
  return { store, pack };
}

describe("學習包的索引與查詢", () => {
  it("重建索引：未建立 → 已建立；學習包改過 → 要更新；換了切段設定 → 要重建", async () => {
    const { store, pack } = await packStore();
    expect((await packIndexStatus(store, "p", pack, cfg())).state).toBe("none");
    expect(await packIndexReady(store, "p", cfg())).toBe(false);
    const progress: number[] = [];
    const r = await buildPackIndex(store, "p", pack, cfg(), fakeEmbed(), { onProgress: (d) => progress.push(d) });
    expect(r.embedded).toBe(r.total);
    expect(progress[progress.length - 1]).toBe(r.total);
    expect((await packIndexStatus(store, "p", pack, cfg())).state).toBe("ready");
    expect(await packIndexReady(store, "p", cfg())).toBe(true);
    await writeText(store, "projects/p/pack/ch01/s01/lecture.md", "---\ntitle: 1-1\n---\n\n# 細胞\n\n粒線體是細胞的能量工廠（改過）。");
    expect((await packIndexStatus(store, "p", pack, cfg())).state).toBe("stale");
    expect((await packIndexStatus(store, "p", pack, cfg({ chunkChars: 200 }))).state).toBe("outdated");
    expect(await packIndexReady(store, "p", cfg({ chunkChars: 200 }))).toBe(false);
    // 再建一次：只算改過的段落，不再用到的清掉；參考答案不會進索引
    const calls: string[][] = [];
    const again = await buildPackIndex(store, "p", pack, cfg(), fakeEmbed(calls));
    expect(again.embedded).toBeLessThan(again.total);
    const { vectors } = await readVectors(store, projectDir("p"), cacheSignature(cfg()));
    expect(vectors.size).toBe(again.total);
    expect(calls.flat().some((t) => t.includes("SECRET"))).toBe(false);
  });

  it("查詢：最相近的段落附路徑、行號與相似度；行號直接交給 read", async () => {
    const { store, pack } = await packStore();
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    const vfs = new Vfs([courseMount(store, "p", pack, "/course")], 8000);
    const r = await semanticSearch(store, vfs, { query: "粒線體是細胞的能量工廠" }, cfg({ topK: 2 }), fakeEmbed());
    expect(r.ok).toBe(true);
    const m = /\[1\] (\S+) 第 (\d+)–(\d+) 行（相似度 [\d.]+）\n([^\n]+)/.exec(r.content)!;
    expect(m[1]).toBe("/course/ch01/s01/lecture.md");
    const page = pageLines(await vfs.text((await vfs.file(m[1]))!), Number(m[2]), 8000);
    expect(page.text.split("\n").find((l) => l.trim() && !l.startsWith("（第"))).toBe(m[4]);
    expect(r.content).not.toContain("SECRET");
    expect(r.content.match(/^\[\d\]/gm)).toHaveLength(2);
  });

  it("學習包缺太多段時請使用者重建；缺得不多時當場補算", async () => {
    const { store, pack } = await packStore();
    const vfs = new Vfs([courseMount(store, "p", pack, "/course")], 8000);
    // 還沒建立過：不搜、不補算，結果裡註明（搜尋這一刻再確認一次；另一個 AI 第一次審查 P2）
    const none = await semanticSearch(store, vfs, { query: "細胞" }, cfg(), fakeEmbed());
    expect(none.content).toContain("語意搜尋索引還沒建立或正在重算，沒有搜");
    // 建立過之後，學習包更新、缺太多段：請使用者重建
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    const many = Array.from({ length: MAX_LAZY_PACK_CHUNKS + 20 }, (_, i) => `第 ${i} 段：${"細胞".repeat(30)}${i}`).join("\n\n");
    await writeText(store, "projects/p/pack/overview/lecture.md", `---\ntitle: 總覽\n---\n\n${many}`);
    const r = await semanticSearch(store, new Vfs([courseMount(store, "p", pack, "/course")], 8000), { query: "細胞" }, cfg(), fakeEmbed());
    expect(r.ok).toBe(false);
    expect(r.content).toContain("重建索引");
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    await writeText(store, "projects/p/pack/ch01/s01/lecture.md", "---\ntitle: 1-1\n---\n\n新加的一段：粒線體。");
    const calls: string[][] = [];
    const fresh = new Vfs([courseMount(store, "p", pack, "/course")], 8000);
    expect((await semanticSearch(store, fresh, { query: "粒線體" }, cfg(), fakeEmbed(calls))).ok).toBe(true);
    expect(calls[0].length).toBeLessThan(5);
  });

  it("總導師：還沒建立索引的學習包不搜，結果裡註明", async () => {
    const { store, pack } = await packStore();
    const vfs = new Vfs([courseMount(store, "p", pack, "/projects/p/course")], 8000);
    const r = await semanticSearch(store, vfs, { query: "細胞" }, cfg(), fakeEmbed(), undefined, new Set(["projects/other"]));
    expect(r.content).toContain("這些學習包的語意搜尋索引還沒建立或正在重算，沒有搜：/projects/p");
    // 真的沒有搜：沒有列出任何段落，也沒有去算那個學習包的向量
    expect(r.content).not.toMatch(/^\[1\]/m);
    expect((await readVectors(store, projectDir("p"), cacheSignature(cfg()))).vectors.size).toBe(0);
  });

  it("剛存的附件先在背景算好，查詢時不用再算", async () => {
    const store = new MemoryStore();
    const file: Attachment = { id: "f1", name: "筆記.txt", kind: "text", mime: "text/plain", size: 3, path: "attachments/f1.txt", textPath: "attachments/f1.json", parts: 1, chars: 9 };
    await writeJson(store, "s/attachments/f1.json", { format: "text", parts: [{ title: "全文", text: "我的筆記：粒線體是能量工廠" }], images: [] });
    const vfs = new Vfs([thisMount({ store, dir: "s", chat: () => [], assistant: "家教", attachments: () => [file] })], 8000);
    await warmVectors(store, vfs, "/this/attachments", cfg(), fakeEmbed());
    expect((await readVectors(store, "s", cacheSignature(cfg()))).vectors.size).toBe(1);
    const calls: string[][] = [];
    const r = await semanticSearch(store, vfs, { query: "能量工廠", path: "/this/attachments" }, cfg(), fakeEmbed(calls));
    expect(r.content).toContain("/this/attachments/筆記.txt 第 1–2 行");
    expect(calls).toEqual([["能量工廠"]]);
  });

  it("背景的建立工作：進度、完成、取消", async () => {
    const { store, pack } = await packStore();
    await startPackIndex(store, "p", pack, cfg(), fakeEmbed());
    expect(indexJob("p")).toMatchObject({ running: false });
    expect(indexJob("p")?.error).toBeUndefined();
    const slow: EmbedFn = (inputs, signal) =>
      new Promise((resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new DOMException("已取消", "AbortError")));
        setTimeout(() => resolve(fakeEmbed()(inputs)), 1000);
      });
    const job = startPackIndex(store, "p", pack, cfg({ chunkChars: 200 }), slow);
    expect(indexJob("p")?.running).toBe(true);
    cancelPackIndex("p");
    await job;
    expect(indexJob("p")).toMatchObject({ running: false, error: "已取消" });
  });

  const slowEmbed =
    (seen: string[][] = [], dims = 64): EmbedFn =>
    (inputs, signal) =>
      new Promise((resolve, reject) => {
        seen.push(inputs);
        signal?.addEventListener("abort", () => reject(new DOMException("已取消", "AbortError")));
        setTimeout(() => resolve(fakeEmbed()(inputs).then((vs) => vs.map((v) => v.slice(0, dims)))), 50);
      });

  it("撤回同意、關閉或換了服務：進行中的索引工作立刻停止，之後的批次不再送出", async () => {
    try {
      const { store, pack } = await packStore();
      setCurrentSemantic(cfg({ chunkChars: 150 }));
      const job = startPackIndex(store, "p", pack, cfg({ chunkChars: 150 }), slowEmbed());
      expect(indexJob("p")?.running).toBe(true);
      setCurrentSemantic(null); // 撤回同意
      await job;
      expect(indexJob("p")).toMatchObject({ running: false, error: "已取消" });
      // 沒有同意時不會開始
      await startPackIndex(store, "p", pack, cfg({ chunkChars: 150 }), slowEmbed());
      expect(indexJob("p")?.error).toBe("已取消");
      // 每一批送出前再確認：第一批送出後撤回，第二批就不送
      const sent: number[] = [];
      vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
        const input = (JSON.parse(String(init.body)) as { input: string[] }).input;
        sent.push(input.length);
        setCurrentSemantic(null);
        return new Response(JSON.stringify({ data: input.map((_, i) => ({ index: i, embedding: [1, 0] })) }));
      });
      setCurrentSemantic(cfg());
      await expect(guardedEmbed(cfg())(Array.from({ length: EMBED_BATCH * 2 }, (_, i) => `段落 ${i}`))).rejects.toThrow(EMBEDDING_REVOKED);
      expect(sent).toEqual([EMBED_BATCH]);
    } finally {
      vi.unstubAllGlobals();
      setCurrentSemantic(undefined);
    }
  });

  it("更新學習包：舊版的工作停下來，用新版重建", async () => {
    const { store, pack } = await packStore();
    const seen: string[][] = [];
    const old = startPackIndex(store, "p", pack, cfg(), slowEmbed(seen));
    await writeText(store, "projects/p/pack/ch01/s01/lecture.md", "---\ntitle: 1-1\n---\n\n新版的講義：高基氏體負責包裝蛋白質。");
    await restartPackIndex(store, "p", pack, cfg(), fakeEmbed());
    await old;
    expect(indexJob("p")).toMatchObject({ running: false });
    expect(indexJob("p")?.error).toBeUndefined();
    expect((await packIndexStatus(store, "p", pack, cfg())).state).toBe("ready");
  });

  it("同一個服務換了模型（向量長度不同）：舊向量當成缺少，重算", async () => {
    const { store, pack } = await packStore();
    await buildPackIndex(store, "p", pack, cfg(), fakeEmbed());
    const short = async (inputs: string[]) => (await fakeEmbed()(inputs)).map((v) => normalize(v.slice(0, 32)));
    const vfs = new Vfs([courseMount(store, "p", pack, "/course")], 8000);
    const r = await semanticSearch(store, vfs, { query: "粒線體 能量" }, cfg(), short);
    expect(r.ok).toBe(true);
    expect(r.content).not.toContain("相似度 0.00");
    // 重建索引時先探測：長度不同就全部重算
    await buildPackIndex(store, "p", pack, cfg(), short);
    const { meta } = await readVectors(store, projectDir("p"), cacheSignature(cfg()));
    expect(meta?.dim).toBe(32);
  });

  it("工具：開啟時所有模式都有 semantic_search", () => {
    expect(toolsForMode("hint", { vfs: true, semantic: true }).map((t) => t.function.name)).toContain("semantic_search");
    expect(toolsForMode("hint", { vfs: true }).map((t) => t.function.name)).not.toContain("semantic_search");
  });
});
