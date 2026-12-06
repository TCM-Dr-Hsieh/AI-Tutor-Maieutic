// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 語意搜尋的索引與查詢（SPEC §12.8）。
 *
 * - 向量依段落內容的雜湊快取在各資料夾的 index/：學習包的在 projects/<id>/index/，
 *   附件、對話、白板的在各刷（或總導師對話）資料夾的 index/。
 * - 學習包的部分由「重建索引」建立；查詢時缺的不多（200 段以內）就當場補算，更多時請使用者重建。
 * - 附件、對話、白板的部分查詢當下只算改過的段落。
 * - 快速學習的章節可以整章一次建好（quick/searchIndex.ts，章節主頁的「重建索引」）；建立、狀態和學習包共用 buildIndex、indexStatusOf。
 * - 寫入排進那個資料夾的存檔佇列（刪除時會擋掉晚到的寫入）；寫入前重讀並合併，同時寫的不會互相蓋掉。
 */
import { cacheSignature, chunkKey, chunkText, dot, EMBED_BATCH, type EmbedFn, type SemanticConfig } from "../agent/semantic";
import { rerankPassages, type ScoreFn } from "../agent/rerank";
import { normalizeVPath, Vfs, type VfsOutcome } from "../agent/vfs";
import type { PackJson } from "../pack/types";
import { joinPath, readJsonIfExists, writeJson, type FileStore } from "../storage/fs";
import { enqueueSave, WritesBlockedError, writesBlocked } from "../storage/saveQueue";
import { courseMount, projectDir } from "./vfsMounts";

/** 查詢時學習包缺的段落最多當場補算幾段 */
export const MAX_LAZY_PACK_CHUNKS = 200;

interface IndexMeta {
  signature: string;
  dim: number;
  keys: string[];
  builtAt?: string;
}

const metaPath = (dir: string) => joinPath(dir, "index", "meta.json");
const vecPath = (dir: string) => joinPath(dir, "index", "vectors.bin");

/**
 * 每個資料夾的向量快取被清掉過幾次（全部重算）。開始算之前記下來，寫回時次數變了就不寫：
 * 清掉之前送出、清掉之後才回來的請求（可能是舊模型算的）不會混進重算後的快取（另一個 AI 第一次審查 P2）。
 * App 只有一個視窗，寫入都經過這個模組，記在記憶體裡就夠了。
 */
const clears = new Map<string, number>();
const clearCount = (dir: string) => clears.get(dir) ?? 0;

/**
 * 正在全部重算的資料夾（從按下開始到結束，包括讀內容的時候；同一個資料夾可能重疊，記次數）。
 * 學習包在這段時間不算「建好了」：語意搜尋送出教材前、採用結果前都再確認（另一個 AI 第二次審查 P2）。
 */
const rebuilding = new Map<string, number>();
const isRebuilding = (dir: string) => (rebuilding.get(dir) ?? 0) > 0;

/** 讀出某個資料夾的向量快取；設定不同（換了模型或切段設定）或讀不出來時是空的 */
export async function readVectors(store: FileStore, dir: string, signature: string): Promise<{ vectors: Map<string, Float32Array>; meta: IndexMeta | null }> {
  let meta: IndexMeta | undefined;
  try {
    meta = await readJsonIfExists<IndexMeta>(store, metaPath(dir));
  } catch {
    meta = undefined;
  }
  const vectors = new Map<string, Float32Array>();
  if (!meta || meta.signature !== signature || !meta.dim) return { vectors, meta: meta ?? null };
  try {
    const bytes = await store.readBytes(vecPath(dir));
    const all = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    meta.keys.forEach((k, i) => {
      if ((i + 1) * meta!.dim <= all.length) vectors.set(k, all.slice(i * meta!.dim, (i + 1) * meta!.dim));
    });
  } catch {
    return { vectors: new Map(), meta };
  }
  return { vectors, meta };
}

/**
 * 寫回向量快取：排進那個資料夾的存檔佇列；寫入前重讀並合併 added。
 * drop：清掉這些段落（重建索引時：建立開始時就在、現在不再用到的；建立中別人剛寫進來的不在裡面，不會被清掉）。
 * builtAt：重建索引的時間。since：開始算之前的清掉次數（clearCount）；之後清掉過就不寫。
 */
export function saveVectors(store: FileStore, dir: string, signature: string, added: Map<string, Float32Array>, opts: { drop?: Set<string>; builtAt?: string; since?: number } = {}): Promise<void> {
  return enqueueSave(dir, async () => {
    if (opts.since !== undefined && clearCount(dir) !== opts.since) return;
    const { vectors, meta } = await readVectors(store, dir, signature);
    for (const [k, v] of added) vectors.set(k, v);
    // 向量長度以新算的為準：長度不同的舊向量（同一個服務換了模型）丟掉，之後再補算
    const want = added.size ? [...added.values()][0].length : 0;
    const keys = [...vectors.keys()].filter((k) => !opts.drop?.has(k) && (!want || vectors.get(k)!.length === want));
    const dim = keys.length ? vectors.get(keys[0])!.length : 0;
    const flat = new Float32Array(keys.length * dim);
    keys.forEach((k, i) => flat.set(vectors.get(k)!.subarray(0, dim), i * dim));
    await store.writeBytes(vecPath(dir), new Uint8Array(flat.buffer));
    await writeJson(store, metaPath(dir), { signature, dim, keys, builtAt: opts.builtAt ?? (meta?.signature === signature ? meta.builtAt : undefined) } satisfies IndexMeta);
  });
}

/**
 * 清掉某個資料夾的向量快取（全部重算時；排進那個資料夾的存檔佇列）；清掉之前開始算的不再寫回。
 * beforeClear：排到、真的要清之前呼叫（丟出錯誤就不清）。
 */
function clearVectors(store: FileStore, dir: string, beforeClear?: () => void): Promise<void> {
  return enqueueSave(dir, async () => {
    beforeClear?.();
    clears.set(dir, clearCount(dir) + 1);
    await store.remove(vecPath(dir));
    await store.remove(metaPath(dir));
  });
}

/** 快取裡已經有的段落（只讀 meta；讀不出來時是空的。設定不同的也列進來：只會清掉現在不用的，清了也沒關係） */
async function cachedKeys(store: FileStore, dir: string): Promise<Set<string>> {
  try {
    const meta = await readJsonIfExists<IndexMeta>(store, metaPath(dir));
    return new Set(meta?.keys ?? []);
  } catch {
    return new Set();
  }
}

/** 資料夾已經刪除（例如建立中刪掉某個筆記）：不寫，其他照常 */
async function unlessDeleted(job: Promise<void>): Promise<void> {
  try {
    await job;
  } catch (e) {
    if (!(e instanceof WritesBlockedError)) throw e;
  }
}

export interface IndexedChunk {
  path: string;
  from: number;
  to: number;
  text: string;
  key: string;
  dir: string;
  pack: boolean;
}

/** 虛擬檔案系統某個路徑底下、可以算向量的文字檔切成的段落 */
export async function chunksOf(vfs: Vfs, path: string, cfg: SemanticConfig): Promise<IndexedChunk[]> {
  const out: IndexedChunk[] = [];
  for (const f of await vfs.files(path)) {
    if (!f.text || !f.index) continue;
    const text = await vfs.text(f);
    // 沒有內容時讀到的那一行說明（掛載自己標的 emptyNote）不是內容：不進語意搜尋
    // （2026-11-24：LLM Rerank 偶爾把「（這個對話還沒有訊息）」打成高分，占掉一個名額）
    if (f.emptyNote !== undefined && text.trim() === f.emptyNote) continue;
    for (const c of chunkText(text, cfg.chunkChars, cfg.overlapChars)) {
      out.push({ path: f.path, from: c.from, to: c.to, text: c.text, key: chunkKey(c.text), dir: f.index.dir, pack: !!f.index.pack });
    }
  }
  return out;
}

export class NeedsRebuildError extends Error {
  constructor(public missing: number) {
    super(`學習包的語意搜尋索引要重建（還有 ${missing} 段沒有算），請使用者到專案封面頁按「重建索引」；這一次請改用 search。`);
    this.name = "NeedsRebuildError";
  }
}

/** 補算缺的向量並寫回各資料夾；回傳每個資料夾的向量。dim：查詢向量的長度（長度不同的舊向量當成缺少） */
async function ensureVectors(
  store: FileStore,
  chunks: IndexedChunk[],
  cfg: SemanticConfig,
  embed: EmbedFn,
  signal?: AbortSignal,
  dim?: number,
  skipPack: (dir: string) => boolean = isRebuilding,
): Promise<Map<string, Map<string, Float32Array>>> {
  const sig = cacheSignature(cfg);
  const byDir = new Map<string, Map<string, Float32Array>>();
  const since = new Map<string, number>();
  for (const dir of new Set(chunks.map((c) => c.dir))) {
    since.set(dir, clearCount(dir));
    const { vectors } = await readVectors(store, dir, sig);
    if (dim) for (const [k, v] of vectors) if (v.length !== dim) vectors.delete(k);
    byDir.set(dir, vectors);
  }
  const missing = new Map<string, IndexedChunk>();
  // 正在全部重算（或這次搜尋開始之後被清掉過）的學習包：不送出教材（這一次搜尋不用它，semanticSearch 採用結果前會拿掉）
  for (const c of chunks) if (!(c.pack && skipPack(c.dir)) && !byDir.get(c.dir)!.has(c.key) && !missing.has(`${c.dir}|${c.key}`)) missing.set(`${c.dir}|${c.key}`, c);
  const packMissing = [...missing.values()].filter((c) => c.pack).length;
  if (packMissing > MAX_LAZY_PACK_CHUNKS) throw new NeedsRebuildError(packMissing);
  if (!missing.size) return byDir;
  const list = [...missing.values()];
  const added = new Map<string, Map<string, Float32Array>>();
  // 自己分批送（每批 EMBED_BATCH 段），每批送出前再確認：送到一半開始重算的學習包，後面的批次不再送它的教材（另一個 AI 第六次審查 P3）
  for (let i = 0; i < list.length; i += EMBED_BATCH) {
    const batch = list.slice(i, i + EMBED_BATCH).filter((c) => !(c.pack && skipPack(c.dir)));
    if (!batch.length) continue;
    const vecs = await embed(
      batch.map((c) => c.text),
      signal,
    );
    batch.forEach((c, k) => {
      byDir.get(c.dir)!.set(c.key, vecs[k]);
      if (!added.has(c.dir)) added.set(c.dir, new Map());
      added.get(c.dir)!.set(c.key, vecs[k]);
    });
  }
  await Promise.all([...added].map(([dir, m]) => saveVectors(store, dir, sig, m, { since: since.get(dir) }).catch(() => undefined)));
  return byDir;
}

/**
 * semantic_search 工具：path 底下最相近的「匯入片段數量」段（不受讀取字數上限限制，SPEC §12.8）。
 * readyPacks：索引建立過的學習包（projects/<id>）；有給時，其他學習包的內容不搜，結果最後註明。
 * rerank：LLM Rerank 的打分（cfg.rerank 有設定時）：先照向量相似度取「Rerank 數量」段打分，取分數最高的「匯入片段數量」段；
 * 同分照向量相似度。整個不能做（服務連不上、設定變更）時改照向量相似度，結果開頭註明。
 */
export async function semanticSearch(
  store: FileStore,
  vfs: Vfs,
  args: Record<string, unknown>,
  cfg: SemanticConfig,
  embed: EmbedFn,
  signal?: AbortSignal,
  readyPacks?: Set<string>,
  rerank?: ScoreFn,
): Promise<VfsOutcome> {
  const query = String(args.query ?? "").trim();
  if (!query) return { ok: false, content: "錯誤：請給 query（用一句話描述要找的內容）。", summary: "語意搜尋參數錯誤" };
  const path = normalizeVPath(String(args.path ?? "/"));
  const all = await chunksOf(vfs, path, cfg);
  // 確認建好了沒之前，先記下各資料夾的清掉次數；之後補算教材前、Rerank 每一段送出前、採用結果前都用這一份判斷：
  // 這次搜尋開始之後正在重算、或被清掉過的學習包（清掉又取消、或整次重算都做完了也一樣）這次不用
  // （另一個 AI 第三、四、五次審查 P3：拿到的可能是清掉之前的向量、拿舊的查詢向量比新的索引，或確認好幾個學習包的時候先確認過的被清掉了）
  const cleared = new Map(all.map((c) => [c.dir, clearCount(c.dir)]));
  const changed = (dir: string) => isRebuilding(dir) || clearCount(dir) !== cleared.get(dir);
  // 學習包建好了沒，搜尋這一刻再確認一次：對話開始之後才開始「全部重算」的，清掉之後到完成之前不搜、不補算（另一個 AI 第一次審查 P2）
  const notReady = new Set<string>();
  for (const dir of new Set(all.filter((c) => c.pack).map((c) => c.dir))) if ((readyPacks && !readyPacks.has(dir)) || !(await dirIndexReady(store, dir, cfg))) notReady.add(dir);
  // 註明 AI 看得到的路徑：總導師是 /projects/<id>，家教是 /course（第三輪複查 P3：原本家教看到的是內部的資料夾 projects/<id>）
  const noteFor = () => {
    const skipped = new Set(all.filter((c) => c.pack && notReady.has(c.dir)).map((c) => c.path.split("/course/")[0] || "/course"));
    return skipped.size ? `\n\n（這些學習包的語意搜尋索引還沒建立或正在重算，沒有搜：${[...skipped].join("、")}；需要時改用 search）` : "";
  };
  let chunks = all.filter((c) => !(c.pack && notReady.has(c.dir)));
  if (!chunks.length) return { ok: true, content: `${path} 底下沒有可以語意搜尋的文字。${noteFor()}`, summary: "語意搜尋：沒有資料" };
  let byDir: Map<string, Map<string, Float32Array>>;
  let q: Float32Array;
  try {
    // 先算查詢的向量：知道向量長度後，長度不同的舊向量（同一個服務換了模型）當成缺少
    [q] = await embed([`${cfg.queryPrefix}${query}`], signal);
    byDir = await ensureVectors(store, chunks, cfg, embed, signal, q.length, changed);
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    return { ok: false, content: `錯誤：${(e as Error).message}${(e as Error).name === "EmbeddingError" ? "。這一次請改用 search。" : ""}`, summary: "語意搜尋失敗" };
  }
  // 採用結果前再確認一次：等向量的時候開始重算或被清掉過的學習包（或送出前就跳過、沒有補算的）不用（另一個 AI 第二次審查 P2）
  for (const c of chunks) if (c.pack && (changed(c.dir) || !byDir.get(c.dir)!.has(c.key))) notReady.add(c.dir);
  chunks = chunks.filter((c) => !(c.pack && notReady.has(c.dir)));
  if (!chunks.length) return { ok: true, content: `${path} 底下沒有可以語意搜尋的文字。${noteFor()}`, summary: "語意搜尋：沒有資料" };
  const scored = chunks.map((c) => ({ c, score: dot(q, byDir.get(c.dir)!.get(c.key)!) })).sort((a, b) => b.score - a.score);
  // 同一段文字在不同位置出現時只列一次。開了 Rerank 時先取「Rerank 數量」段
  const useRerank = !!(rerank && cfg.rerank);
  const want = useRerank ? Math.max(cfg.rerank!.count, cfg.topK) : cfg.topK;
  const seen = new Set<string>();
  const candidates: typeof scored = [];
  for (const s of scored) {
    if (candidates.length >= want) break;
    const k = `${s.c.path}|${s.c.from}|${s.c.to}`;
    if (seen.has(k)) continue;
    seen.add(k);
    candidates.push(s);
  }
  /** 這次不能用的段落：Rerank 等待的時候開始重算、或被清掉過的學習包（另一個 AI 第五次審查 P3） */
  const stale = (s: (typeof scored)[number]) => s.c.pack && changed(s.c.dir);
  let top: Array<(typeof scored)[number] & { rerank?: number }> = candidates.slice(0, cfg.topK);
  /** Rerank 打過分、而且還能用的段數（null：沒有用 Rerank 的結果） */
  let reranked: number | null = null;
  let summary = `語意搜尋「${query}」`;
  let fallback = "";
  if (useRerank && candidates.length) {
    try {
      /** 送出前跳過、沒有打分的段落（重算之後取消了、索引還能用時，照相似度補位，不算 0 分；另一個 AI 第七次審查 P3） */
      const unscored = new Set<number>();
      const r = await rerankPassages(
        query,
        candidates.map((s) => s.c.text),
        rerank!,
        // 每一段送出前再確認：等前面幾段打分的時候開始重算的學習包，它的段落不送
        {
          concurrency: cfg.rerank!.concurrency,
          signal,
          skip: (i) => {
            const skip = stale(candidates[i]);
            if (skip) unscored.add(i);
            return skip;
          },
        },
      );
      const live = candidates.map((s, i) => ({ s, rerank: r.scores[i], i })).filter(({ s, i }) => !unscored.has(i) && !stale(s));
      // 全部失敗：照向量相似度（失敗的算 0 分，全部 0 分時順序和向量一樣，但要註明）
      if (live.length && live.every(({ rerank: x }) => x === null)) fallback = `（Rerank 全部 ${live.length} 段都沒有拿到分數，這次照向量相似度）`;
      else {
        top = live
          .map(({ s, rerank: x }) => ({ ...s, rerank: x ?? 0 }))
          .sort((a, b) => b.rerank - a.rerank || b.score - a.score)
          .slice(0, cfg.topK);
        reranked = live.length;
      }
      summary = `語意搜尋「${query}」：Rerank ${candidates.length - r.skipped} 段，${(r.ms / 1000).toFixed(1)} 秒（並行 ${r.concurrency}，失敗 ${r.failed} 段）`;
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      // 服務連不上、設定錯誤或已經變更：這一次照向量相似度
      fallback = `（${(e as Error).message}，這次照向量相似度）`;
      summary = `語意搜尋「${query}」：Rerank 沒有做（${(e as Error).message}）`;
    }
  }
  // 組回覆前再確認一次（Rerank 要等，這段時間可能開始重算）：不能用的拿掉，註明
  for (const s of scored) if (stale(s)) notReady.add(s.c.dir);
  // 拿掉之後從完整的排序（照向量相似度、同一段只列一次）補位：候選被拿掉時，其他學習包還能用的段落照樣取滿
  // （另一個 AI 第六次審查 P3：原本只從候選裡補，甲包占滿候選時，乙包還有可以用的段落也回「沒有」）
  const pool: typeof scored = [];
  const pooled = new Set<string>();
  for (const s of scored) {
    const k = `${s.c.path}|${s.c.from}|${s.c.to}`;
    if (stale(s) || pooled.has(k)) continue;
    pooled.add(k);
    pool.push(s);
  }
  let filled = 0;
  if (reranked) {
    top = top.filter((s) => !stale(s));
    const taken = new Set(top.map((s) => `${s.c.path}|${s.c.from}|${s.c.to}`));
    for (const s of pool) {
      if (top.length >= cfg.topK) break;
      if (taken.has(`${s.c.path}|${s.c.from}|${s.c.to}`)) continue;
      top.push(s);
      filled++;
    }
  } else top = pool.slice(0, cfg.topK);
  if (!top.length) return { ok: true, content: `${path} 底下沒有可以語意搜尋的文字。${noteFor()}`, summary };
  const head = reranked
    ? `Rerank ${reranked} 段後分數最高的 ${top.length - filled} 段（Rerank 分數高的在前；同分照相似度）${filled ? `；另外照相似度補上 ${filled} 段` : ""}`
    : `最相近的 ${top.length} 段（相似度高的在前）`;
  const out = [`${fallback}語意搜尋「${query}」${path === "/" ? "" : `（${path}）`}：${head}。要讀更多，用 read 加上路徑與 start_line。`];
  top.forEach((s, i) =>
    out.push("", `[${i + 1}] ${s.c.path} 第 ${s.c.from}–${s.c.to} 行（${s.rerank !== undefined ? `Rerank ${s.rerank.toFixed(2)}，` : ""}相似度 ${s.score.toFixed(2)}）`, s.c.text),
  );
  return { ok: true, content: out.join("\n") + noteFor(), summary };
}

/** 先在背景算好向量（例如剛存的附件）；失敗不影響其他事，查詢時再補算 */
export async function warmVectors(store: FileStore, vfs: Vfs, path: string, cfg: SemanticConfig, embed: EmbedFn): Promise<void> {
  try {
    await ensureVectors(store, (await chunksOf(vfs, path, cfg)).filter((c) => !c.pack), cfg, embed);
  } catch {
    /* 查詢時再補算 */
  }
}

// ---------------------------------------------------------------------------
// 重建索引：學習包（專案封面頁）、快速學習的章節（章節主頁）共用
// ---------------------------------------------------------------------------

/** 沒有可以搜尋的文字、未建立、已建立、要更新（內容改過）、要重建（換了模型或切段設定） */
export type IndexState = "empty" | "none" | "ready" | "stale" | "outdated";

export interface IndexStatus {
  state: IndexState;
  /** 現在的內容切成幾段（同樣的文字算一段） */
  total: number;
  /** 還沒算的段數 */
  missing: number;
  /** 上次按「重建索引」的時間（記在 homeDir） */
  builtAt?: string;
}

export interface BuildIndexOptions {
  signal?: AbortSignal;
  onProgress?(done: number, total: number): void;
  now?: Date;
  /** 全部重算：先清掉這些資料夾的向量再全部算（服務上同名的模型換了版本，程式看不出來時） */
  force?: boolean;
}

/** 段落用到的資料夾（加上 homeDir：記建立時間的地方，沒有段落也算） */
const dirsOf = (chunks: IndexedChunk[], homeDir: string) => [...new Set([homeDir, ...chunks.map((c) => c.dir)])];

/**
 * 索引的狀態（chunks：這個範圍現在切成的段落；homeDir：記建立時間的資料夾）。
 * 沒有任何資料夾有向量快取是「未建立」；還有段落沒算的資料夾裡，有快取是別的設定算的，是「要重建」
 * （只記建立時間、沒有段落的資料夾不算。第一輪複查 P3：原本換了設定、搜尋時都補算完之後，多寫一段就變成「要重建」）。
 */
export async function indexStatusOf(store: FileStore, chunks: IndexedChunk[], homeDir: string, cfg: SemanticConfig): Promise<IndexStatus> {
  const sig = cacheSignature(cfg);
  const read = new Map<string, Awaited<ReturnType<typeof readVectors>>>();
  for (const dir of dirsOf(chunks, homeDir)) read.set(dir, await readVectors(store, dir, sig));
  const keys = new Set(chunks.map((c) => c.key));
  const lacking = chunks.filter((c) => !read.get(c.dir)!.vectors.has(c.key));
  const missing = new Set(lacking.map((c) => c.key)).size;
  const metas = [...read.values()].map((r) => r.meta).filter((m): m is IndexMeta => !!m);
  const home = read.get(homeDir)!.meta;
  const builtAt = home?.signature === sig ? home.builtAt : undefined;
  const base = { total: keys.size, missing, ...(builtAt ? { builtAt } : {}) };
  if (!keys.size) return { ...base, state: "empty" };
  if (!metas.length) return { ...base, state: "none" };
  const otherSettings = [...new Set(lacking.map((c) => c.dir))].some((d) => {
    const m = read.get(d)!.meta;
    return !!m && m.signature !== sig;
  });
  if (otherSettings) return { ...base, state: "outdated" };
  return { ...base, state: missing ? "stale" : "ready" };
}

/**
 * 重建索引：只算缺的段落（同樣的文字只算一次，用到的資料夾都存），清掉不再用到的；可以取消（signal）。
 * 建立時間記在 homeDir。建立中被刪掉的資料夾不寫，它的段落也不再送出（只用在那些資料夾的）。
 * 清掉的只有建立開始時就在、現在不再用到的段落：建立中別人剛算好的（例如剛匯入的共用資源、對話附件）照樣留著。
 */
export async function buildIndex(
  store: FileStore,
  load: () => Promise<IndexedChunk[]>,
  homeDir: string,
  cfg: SemanticConfig,
  embed: EmbedFn,
  opts: BuildIndexOptions = {},
  knownDirs: string[] = [],
): Promise<{ total: number; embedded: number }> {
  if (!opts.force) return buildOnce(store, load, homeDir, cfg, embed, opts, knownDirs);
  // 全部重算：從按下開始就不算「建好了」（讀內容的時候也是），結束（完成、取消、失敗）才解除
  rebuilding.set(homeDir, (rebuilding.get(homeDir) ?? 0) + 1);
  try {
    return await buildOnce(store, load, homeDir, cfg, embed, opts, knownDirs);
  } finally {
    const n = rebuilding.get(homeDir)! - 1;
    if (n) rebuilding.set(homeDir, n);
    else rebuilding.delete(homeDir);
  }
}

async function buildOnce(
  store: FileStore,
  load: () => Promise<IndexedChunk[]>,
  homeDir: string,
  cfg: SemanticConfig,
  embed: EmbedFn,
  opts: BuildIndexOptions,
  knownDirs: string[],
): Promise<{ total: number; embedded: number }> {
  const sig = cacheSignature(cfg);
  const stopIfCancelled = () => {
    if (opts.signal?.aborted) throw new DOMException("已取消", "AbortError");
  };
  stopIfCancelled();
  // 讀內容之前先記下快取裡已經有的段落：最後只清這些裡面不再用到的，讀內容的時候別人剛算好的不清（另一個 AI 第一次審查 P2）
  const before = new Map<string, Set<string>>();
  for (const dir of new Set([homeDir, ...knownDirs])) before.set(dir, await cachedKeys(store, dir));
  const chunks = await load();
  const dirs = dirsOf(chunks, homeDir);
  // 讀內容的時候（或清除排隊的時候）按了取消：還沒動到快取，直接停，什麼都不送
  // （另一個 AI 第一次審查 P2：原本讀完照樣清掉，「已建立」變成「還沒建立」）。
  // 全部重算：最後一次取消檢查在第一個清除真的開始的時候（排在別的存檔後面等的時候按取消，也不清；另一個 AI 第二次審查 P3）；
  // 開始清了就一次清完再停（只清一部分的話，之後一般的重建會留著沒清的舊向量；第三輪複查 P3）。
  let clearing = false;
  const firstClear = () => {
    if (!clearing) stopIfCancelled();
    clearing = true;
  };
  for (const dir of opts.force ? dirs : []) await unlessDeleted(clearVectors(store, dir, firstClear));
  stopIfCancelled();
  /** 這次開始算之前的清掉次數：之後別人清掉了，這次算的不寫回 */
  const since = new Map(dirs.map((d) => [d, clearCount(d)]));
  const used = new Map(dirs.map((d) => [d, new Set<string>()]));
  for (const c of chunks) used.get(c.dir)!.add(c.key);
  const byDir = new Map<string, Map<string, Float32Array>>();
  const dims = new Map<string, number>();
  /** 建立開始時（讀內容之前）就在、現在不再用到的段落：最後清掉 */
  const drop = new Map<string, Set<string>>();
  for (const dir of dirs) {
    const { vectors, meta } = await readVectors(store, dir, sig);
    drop.set(dir, new Set([...(before.get(dir) ?? [])].filter((k) => !used.get(dir)!.has(k))));
    byDir.set(dir, vectors);
    if (vectors.size && meta?.dim) dims.set(dir, meta.dim);
  }
  // 已經有舊向量時先算一段探測：長度和舊的不同（同一個服務換了模型）的資料夾全部重算。
  // 探測用的段落不挑已經刪除的資料夾裡的（第二輪複查 P3：剛刪掉的筆記，內容不再送出）
  const sample = chunks.find((c) => !writesBlocked(c.dir));
  if (dims.size && sample) {
    const [probe] = await embed([sample.text], opts.signal);
    for (const [dir, dim] of dims) if (probe.length !== dim) byDir.get(dir)!.clear();
  }
  // 要算的：同樣的文字只算一次，存進每個用到它的資料夾
  const todo = new Map<string, { text: string; dirs: Set<string> }>();
  for (const c of chunks) {
    if (byDir.get(c.dir)!.has(c.key)) continue;
    const t = todo.get(c.key) ?? { text: c.text, dirs: new Set<string>() };
    t.dirs.add(c.dir);
    todo.set(c.key, t);
  }
  const list = [...todo];
  const added = new Map<string, Map<string, Float32Array>>(dirs.map((d) => [d, new Map()]));
  const saveAll = (final: boolean) =>
    Promise.all(
      dirs.map((dir) =>
        unlessDeleted(
          final
            ? saveVectors(store, dir, sig, added.get(dir)!, { drop: drop.get(dir)!, since: since.get(dir), ...(dir === homeDir ? { builtAt: (opts.now ?? new Date()).toISOString() } : {}) })
            : added.get(dir)!.size
              ? saveVectors(store, dir, sig, added.get(dir)!, { since: since.get(dir) })
              : Promise.resolve(),
        ),
      ),
    );
  const BATCH = 16;
  let embedded = 0;
  opts.onProgress?.(0, list.length);
  for (let i = 0; i < list.length; i += BATCH) {
    stopIfCancelled();
    // 建立中刪掉的資料夾（例如刪掉某個筆記）：只用在那裡的段落不送出（第一輪複查 P3：用外部服務時，刪掉的內容還會送出去）
    const batch = list.slice(i, i + BATCH).filter(([, t]) => [...t.dirs].some((d) => !writesBlocked(d)));
    if (batch.length) {
      const vecs = await embed(
        batch.map(([, t]) => t.text),
        opts.signal,
      );
      batch.forEach(([key, t], k) => {
        for (const dir of t.dirs) added.get(dir)!.set(key, vecs[k]);
      });
      embedded += batch.length;
    }
    opts.onProgress?.(Math.min(i + BATCH, list.length), list.length);
    // 每 10 批寫一次：中途取消或失敗，已經算好的不浪費
    if ((i / BATCH) % 10 === 9) await saveAll(false);
  }
  await saveAll(true);
  return { total: new Set(chunks.map((c) => c.key)).size, embedded };
}

// ---------------------------------------------------------------------------
// 學習包的索引（專案封面頁的「重建索引」）
// ---------------------------------------------------------------------------

const packVfs = (store: FileStore, projectId: string, pack: PackJson) => new Vfs([courseMount(store, projectId, pack, "/course")], Number.MAX_SAFE_INTEGER);

/** 學習包索引的狀態：未建立、已建立、要更新（學習包改過）、要重建（換了模型或切段設定） */
export async function packIndexStatus(store: FileStore, projectId: string, pack: PackJson, cfg: SemanticConfig): Promise<IndexStatus> {
  return indexStatusOf(store, await chunksOf(packVfs(store, projectId, pack), "/course", cfg), projectDir(projectId), cfg);
}

/** 重建學習包的索引：只算缺的段落，清掉不再用到的；force 時全部重算；可以取消（signal） */
export async function buildPackIndex(store: FileStore, projectId: string, pack: PackJson, cfg: SemanticConfig, embed: EmbedFn, opts: BuildIndexOptions = {}): Promise<{ total: number; embedded: number }> {
  return buildIndex(store, () => chunksOf(packVfs(store, projectId, pack), "/course", cfg), projectDir(projectId), cfg, embed, opts);
}

/** 這個學習包的索引建立過（而且模型、切段設定沒變）：家教、總導師才提供 semantic_search */
export function packIndexReady(store: FileStore, projectId: string, cfg: SemanticConfig): Promise<boolean> {
  return dirIndexReady(store, projectDir(projectId), cfg);
}

/** 這個資料夾的索引建好了（按過重建索引、建好了，而且是現在的設定建的；正在全部重算的不算） */
async function dirIndexReady(store: FileStore, dir: string, cfg: SemanticConfig): Promise<boolean> {
  if (isRebuilding(dir)) return false;
  try {
    const meta = await readJsonIfExists<IndexMeta>(store, metaPath(dir));
    return !!meta?.builtAt && meta.signature === cacheSignature(cfg);
  } catch {
    return false;
  }
}
