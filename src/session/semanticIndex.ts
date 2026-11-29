// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 語意搜尋的索引與查詢（SPEC §12.8）。
 *
 * - 向量依段落內容的雜湊快取在各資料夾的 index/：學習包的在 projects/<id>/index/，
 *   附件、對話、白板的在各刷（或總導師對話）資料夾的 index/。
 * - 學習包的部分由「重建索引」建立；查詢時缺的不多（200 段以內）就當場補算，更多時請使用者重建。
 * - 附件、對話、白板的部分查詢當下只算改過的段落。
 * - 寫入排進那個資料夾的存檔佇列（刪除時會擋掉晚到的寫入）；寫入前重讀並合併，同時寫的不會互相蓋掉。
 */
import { cacheSignature, chunkKey, chunkText, dot, type EmbedFn, type SemanticConfig } from "../agent/semantic";
import { rerankPassages, type ScoreFn } from "../agent/rerank";
import { normalizeVPath, Vfs, type VfsOutcome } from "../agent/vfs";
import type { PackJson } from "../pack/types";
import { joinPath, readJsonIfExists, writeJson, type FileStore } from "../storage/fs";
import { enqueueSave } from "../storage/saveQueue";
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
 * keep：只留這些段落（重建索引時清掉不再用到的）。builtAt：重建索引的時間。
 */
export function saveVectors(store: FileStore, dir: string, signature: string, added: Map<string, Float32Array>, opts: { keep?: Set<string>; builtAt?: string } = {}): Promise<void> {
  return enqueueSave(dir, async () => {
    const { vectors, meta } = await readVectors(store, dir, signature);
    for (const [k, v] of added) vectors.set(k, v);
    // 向量長度以新算的為準：長度不同的舊向量（同一個服務換了模型）丟掉，之後再補算
    const want = added.size ? [...added.values()][0].length : 0;
    const keys = [...vectors.keys()].filter((k) => (!opts.keep || opts.keep.has(k)) && (!want || vectors.get(k)!.length === want));
    const dim = keys.length ? vectors.get(keys[0])!.length : 0;
    const flat = new Float32Array(keys.length * dim);
    keys.forEach((k, i) => flat.set(vectors.get(k)!.subarray(0, dim), i * dim));
    await store.writeBytes(vecPath(dir), new Uint8Array(flat.buffer));
    await writeJson(store, metaPath(dir), { signature, dim, keys, builtAt: opts.builtAt ?? (meta?.signature === signature ? meta.builtAt : undefined) } satisfies IndexMeta);
  });
}

interface IndexedChunk {
  path: string;
  from: number;
  to: number;
  text: string;
  key: string;
  dir: string;
  pack: boolean;
}

/** 虛擬檔案系統某個路徑底下、可以算向量的文字檔切成的段落 */
async function chunksOf(vfs: Vfs, path: string, cfg: SemanticConfig): Promise<IndexedChunk[]> {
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
async function ensureVectors(store: FileStore, chunks: IndexedChunk[], cfg: SemanticConfig, embed: EmbedFn, signal?: AbortSignal, dim?: number): Promise<Map<string, Map<string, Float32Array>>> {
  const sig = cacheSignature(cfg);
  const byDir = new Map<string, Map<string, Float32Array>>();
  for (const dir of new Set(chunks.map((c) => c.dir))) {
    const { vectors } = await readVectors(store, dir, sig);
    if (dim) for (const [k, v] of vectors) if (v.length !== dim) vectors.delete(k);
    byDir.set(dir, vectors);
  }
  const missing = new Map<string, IndexedChunk>();
  for (const c of chunks) if (!byDir.get(c.dir)!.has(c.key) && !missing.has(`${c.dir}|${c.key}`)) missing.set(`${c.dir}|${c.key}`, c);
  const packMissing = [...missing.values()].filter((c) => c.pack).length;
  if (packMissing > MAX_LAZY_PACK_CHUNKS) throw new NeedsRebuildError(packMissing);
  if (!missing.size) return byDir;
  const list = [...missing.values()];
  const vecs = await embed(
    list.map((c) => c.text),
    signal,
  );
  const added = new Map<string, Map<string, Float32Array>>();
  list.forEach((c, i) => {
    byDir.get(c.dir)!.set(c.key, vecs[i]);
    if (!added.has(c.dir)) added.set(c.dir, new Map());
    added.get(c.dir)!.set(c.key, vecs[i]);
  });
  await Promise.all([...added].map(([dir, m]) => saveVectors(store, dir, sig, m).catch(() => undefined)));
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
  const skipped = new Set(all.filter((c) => c.pack && readyPacks && !readyPacks.has(c.dir)).map((c) => c.path.split("/course/")[0] || c.dir));
  const chunks = all.filter((c) => !(c.pack && readyPacks && !readyPacks.has(c.dir)));
  const note = skipped.size ? `\n\n（這些學習包還沒建立語意搜尋索引，沒有搜：${[...skipped].join("、")}；需要時改用 search）` : "";
  if (!chunks.length) return { ok: true, content: `${path} 底下沒有可以語意搜尋的文字。${note}`, summary: "語意搜尋：沒有資料" };
  let byDir: Map<string, Map<string, Float32Array>>;
  let q: Float32Array;
  try {
    // 先算查詢的向量：知道向量長度後，長度不同的舊向量（同一個服務換了模型）當成缺少
    [q] = await embed([`${cfg.queryPrefix}${query}`], signal);
    byDir = await ensureVectors(store, chunks, cfg, embed, signal, q.length);
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    return { ok: false, content: `錯誤：${(e as Error).message}${(e as Error).name === "EmbeddingError" ? "。這一次請改用 search。" : ""}`, summary: "語意搜尋失敗" };
  }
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
  let top: Array<(typeof scored)[number] & { rerank?: number }> = candidates.slice(0, cfg.topK);
  let head = `最相近的 ${top.length} 段（相似度高的在前）`;
  let summary = `語意搜尋「${query}」`;
  let fallback = "";
  if (useRerank && candidates.length) {
    try {
      const r = await rerankPassages(
        query,
        candidates.map((s) => s.c.text),
        rerank!,
        { concurrency: cfg.rerank!.concurrency, signal },
      );
      // 全部失敗：照向量相似度（失敗的算 0 分，全部 0 分時順序和向量一樣，但要註明）
      if (r.failed === candidates.length) fallback = `（Rerank 全部 ${candidates.length} 段都沒有拿到分數，這次照向量相似度）`;
      else {
        top = candidates
          .map((s, i) => ({ ...s, rerank: r.scores[i] ?? 0 }))
          .sort((a, b) => b.rerank - a.rerank || b.score - a.score)
          .slice(0, cfg.topK);
        head = `Rerank ${candidates.length} 段後分數最高的 ${top.length} 段（Rerank 分數高的在前；同分照相似度）`;
      }
      summary = `語意搜尋「${query}」：Rerank ${candidates.length} 段，${(r.ms / 1000).toFixed(1)} 秒（並行 ${r.concurrency}，失敗 ${r.failed} 段）`;
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      // 服務連不上、設定錯誤或已經變更：這一次照向量相似度
      fallback = `（${(e as Error).message}，這次照向量相似度）`;
      summary = `語意搜尋「${query}」：Rerank 沒有做（${(e as Error).message}）`;
    }
  }
  const out = [`${fallback}語意搜尋「${query}」${path === "/" ? "" : `（${path}）`}：${head}。要讀更多，用 read 加上路徑與 start_line。`];
  top.forEach((s, i) =>
    out.push("", `[${i + 1}] ${s.c.path} 第 ${s.c.from}–${s.c.to} 行（${s.rerank !== undefined ? `Rerank ${s.rerank.toFixed(2)}，` : ""}相似度 ${s.score.toFixed(2)}）`, s.c.text),
  );
  return { ok: true, content: out.join("\n") + note, summary };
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
// 學習包的索引（專案封面頁的「重建索引」）
// ---------------------------------------------------------------------------

export type PackIndexState = "none" | "ready" | "stale" | "outdated";

export interface PackIndexStatus {
  state: PackIndexState;
  /** 現在的學習包切成幾段 */
  total: number;
  /** 還沒算的段數 */
  missing: number;
  builtAt?: string;
}

const packVfs = (store: FileStore, projectId: string, pack: PackJson) => new Vfs([courseMount(store, projectId, pack, "/course")], Number.MAX_SAFE_INTEGER);

/** 學習包索引的狀態：未建立、已建立、要更新（學習包改過）、要重建（換了模型或切段設定） */
export async function packIndexStatus(store: FileStore, projectId: string, pack: PackJson, cfg: SemanticConfig): Promise<PackIndexStatus> {
  const sig = cacheSignature(cfg);
  const { vectors, meta } = await readVectors(store, projectDir(projectId), sig);
  const chunks = await chunksOf(packVfs(store, projectId, pack), "/course", cfg);
  const keys = new Set(chunks.map((c) => c.key));
  const missing = [...keys].filter((k) => !vectors.has(k)).length;
  if (!meta) return { state: "none", total: keys.size, missing };
  if (meta.signature !== sig) return { state: "outdated", total: keys.size, missing, builtAt: meta.builtAt };
  return { state: missing ? "stale" : "ready", total: keys.size, missing, builtAt: meta.builtAt };
}

/** 重建學習包的索引：只算缺的段落，清掉不再用到的；可以取消（signal） */
export async function buildPackIndex(
  store: FileStore,
  projectId: string,
  pack: PackJson,
  cfg: SemanticConfig,
  embed: EmbedFn,
  opts: { signal?: AbortSignal; onProgress?(done: number, total: number): void; now?: Date } = {},
): Promise<{ total: number; embedded: number }> {
  const sig = cacheSignature(cfg);
  const dir = projectDir(projectId);
  const chunks = await chunksOf(packVfs(store, projectId, pack), "/course", cfg);
  const keep = new Set(chunks.map((c) => c.key));
  const { vectors, meta } = await readVectors(store, dir, sig);
  // 已經有舊向量時先算一段探測：長度和舊的不同（同一個服務換了模型）就全部重算
  if (vectors.size && chunks.length && meta?.dim) {
    const [probe] = await embed([chunks[0].text], opts.signal);
    if (probe.length !== meta.dim) vectors.clear();
  }
  const todo = [...new Map(chunks.filter((c) => !vectors.has(c.key)).map((c) => [c.key, c])).values()];
  const added = new Map<string, Float32Array>();
  const BATCH = 16;
  opts.onProgress?.(0, todo.length);
  for (let i = 0; i < todo.length; i += BATCH) {
    if (opts.signal?.aborted) throw new DOMException("已取消", "AbortError");
    const batch = todo.slice(i, i + BATCH);
    const vecs = await embed(
      batch.map((c) => c.text),
      opts.signal,
    );
    batch.forEach((c, k) => added.set(c.key, vecs[k]));
    opts.onProgress?.(Math.min(i + BATCH, todo.length), todo.length);
    // 每 10 批寫一次：中途取消或失敗，已經算好的不浪費
    if ((i / BATCH) % 10 === 9) await saveVectors(store, dir, sig, added);
  }
  await saveVectors(store, dir, sig, added, { keep, builtAt: (opts.now ?? new Date()).toISOString() });
  return { total: keep.size, embedded: todo.length };
}

/** 這個學習包的索引建立過（而且模型、切段設定沒變）：家教、總導師才提供 semantic_search */
export async function packIndexReady(store: FileStore, projectId: string, cfg: SemanticConfig): Promise<boolean> {
  try {
    const meta = await readJsonIfExists<IndexMeta>(store, metaPath(projectDir(projectId)));
    return !!meta?.builtAt && meta.signature === cacheSignature(cfg);
  } catch {
    return false;
  }
}
