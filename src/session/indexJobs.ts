// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 語意搜尋索引的背景工作（SPEC §12.8）：專案封面頁的「重建索引」，以及開啟語意搜尋時匯入或更新學習包後自動建立；
 * 快速學習章節主頁的「重建索引」（SPEC §8.4.2）。都可以「全部重算」（force）。
 * 每個專案、每個章節同時只跑一個（key：專案 id；章節是 quickIndexKey）；可以取消；刪除學習包、章節時停止；
 * 更新學習包時停止舊的、用新版重建。
 *
 * 目前的向量服務設定（setCurrentSemantic）：設定改了（撤回同意、關閉、換服務或模型）時，用舊設定的工作立刻停止；
 * 每一批送出前也再確認一次（semanticAllowed），已經在路上的工作不會再送資料。
 */
import { useSyncExternalStore } from "react";
import { cacheSignature, EMBEDDING_REVOKED, EmbeddingError, httpEmbed, type EmbedFn, type SemanticConfig } from "../agent/semantic";
import { httpRerankScore, RERANK_REVOKED, RerankUnavailable, type ScoreFn } from "../agent/rerank";
import type { PackJson } from "../pack/types";
import { buildQuickIndex } from "../quick/searchIndex";
import type { ChapterRef } from "../quick/vfs";
import type { FileStore } from "../storage/fs";
import { buildPackIndex, type BuildIndexOptions } from "./semanticIndex";

export interface IndexJob {
  running: boolean;
  done: number;
  total: number;
  /** 失敗或取消的說明 */
  error?: string;
  finishedAt?: number;
}

const jobs = new Map<string, IndexJob>();
const controllers = new Map<string, AbortController>();
const runs = new Map<string, Promise<void>>();
const targets = new Map<string, string>();
const listeners = new Set<() => void>();

/** 送資料的對象：服務網址、模型、切段設定與金鑰 */
const targetOf = (cfg: SemanticConfig) => `${cacheSignature(cfg)}|${cfg.apiKey ?? ""}`;

/** 目前設定的對象；undefined = App 還沒設定（腳本、測試：不限制），null = 語意搜尋關閉或沒有同意 */
let current: string | null | undefined;
/**
 * 設定的「版本」：每次對象改變（包括撤回同意）都換一個版本，並中止舊版本送到一半的請求。
 * 撤回後用同樣的設定再同意，是新的版本：撤回前開始的工作不會因此又能送資料。
 */
let version = 0;
let versionStop = new AbortController();

/** LLM Rerank 送資料的對象（網址、模型、金鑰）：和向量服務分開記（改了 Rerank 不會停掉建索引） */
const rerankTargetOf = (cfg: SemanticConfig) => (cfg.rerank ? `${cfg.rerank.baseUrl.trim().replace(/\/+$/, "")}|${cfg.rerank.model.trim()}|${cfg.rerank.apiKey ?? ""}` : null);
let currentRerank: string | null | undefined;
let rerankVersion = 0;
let rerankStop = new AbortController();

/** App 在設定改變時呼叫：用舊設定的索引工作立刻停止（undefined：不限制，測試用） */
export function setCurrentSemantic(cfg: SemanticConfig | null | undefined): void {
  // Rerank：撤回同意、關閉、換了服務或模型時，送到一半的打分立刻中止，之後不再送
  const nextRerank = cfg === undefined ? undefined : cfg ? rerankTargetOf(cfg) : null;
  if (nextRerank !== currentRerank) {
    rerankVersion++;
    rerankStop.abort();
    rerankStop = new AbortController();
  }
  currentRerank = nextRerank;
  const next = cfg === undefined ? undefined : cfg ? targetOf(cfg) : null;
  if (next !== current) {
    version++;
    versionStop.abort();
    versionStop = new AbortController();
  }
  current = next;
  for (const [id, t] of targets) if (jobs.get(id)?.running && t !== current) controllers.get(id)?.abort();
}

/** 這組設定現在還能送資料嗎 */
export function semanticAllowed(cfg: SemanticConfig): boolean {
  return current === undefined || current === targetOf(cfg);
}

/**
 * 送向量請求的函式（建立時的設定版本）：每一批送出前確認版本沒變、設定還有效；版本一變，送到一半的請求也中止。
 * 中止時丟出「設定已變更」的錯誤（不是停止整輪 AI）；外面自己按的停止照樣是 AbortError。
 */
export function guardedEmbed(cfg: SemanticConfig): EmbedFn {
  const born = version;
  const bornStop = versionStop.signal;
  const inner = httpEmbed(cfg, () => version === born && semanticAllowed(cfg));
  return async (inputs, signal) => {
    try {
      return await inner(inputs, signal ? AbortSignal.any([signal, bornStop]) : bornStop);
    } catch (e) {
      if (bornStop.aborted && !signal?.aborted) throw new EmbeddingError(EMBEDDING_REVOKED);
      throw e;
    }
  };
}

/**
 * LLM Rerank 的打分函式（建立時的設定版本；SPEC §12.8）：每一段送出前確認版本沒變、設定還有效；版本一變，送到一半的請求也中止，
 * 丟出 RerankUnavailable（語意搜尋改照向量相似度，不是停止整輪 AI）。沒有開啟 Rerank 時 undefined
 */
export function guardedRerank(cfg: SemanticConfig): ScoreFn | undefined {
  if (!cfg.rerank) return undefined;
  const target = rerankTargetOf(cfg);
  const born = rerankVersion;
  const bornStop = rerankStop.signal;
  const inner = httpRerankScore(cfg.rerank, () => rerankVersion === born && (currentRerank === undefined || currentRerank === target));
  return async (query, passage, signal) => {
    try {
      return await inner(query, passage, signal ? AbortSignal.any([signal, bornStop]) : bornStop);
    } catch (e) {
      if (bornStop.aborted && !signal?.aborted) throw new RerankUnavailable(RERANK_REVOKED);
      throw e;
    }
  };
}

function set(key: string, job: IndexJob): void {
  jobs.set(key, job);
  for (const l of listeners) l();
}

/** 某個工作的狀態（key：專案 id，或快速學習章節的 quickIndexKey） */
export function indexJob(key: string): IndexJob | undefined {
  return jobs.get(key);
}

/** 快速學習章節的工作 key（學習包 id 只有 a-z、0-9、-，不會撞到） */
export const quickIndexKey = (chapterId: string): string => `quick:${chapterId}`;

type Work = (opts: Pick<BuildIndexOptions, "signal" | "onProgress">) => Promise<unknown>;

/** 開始一個工作（已經在跑就不重複；設定已經不能送資料時不開始）；回傳完成時的 Promise */
function startJob(key: string, cfg: SemanticConfig, work: Work): Promise<void> {
  if (jobs.get(key)?.running) return runs.get(key) ?? Promise.resolve();
  if (!semanticAllowed(cfg)) return Promise.resolve();
  const controller = new AbortController();
  controllers.set(key, controller);
  targets.set(key, targetOf(cfg));
  set(key, { running: true, done: 0, total: 0 });
  const run = work({
    signal: controller.signal,
    onProgress: (done, total) => set(key, { running: true, done, total }),
  }).then(
    () => set(key, { ...jobs.get(key)!, running: false, finishedAt: Date.now() }),
    (e: unknown) => set(key, { ...jobs.get(key)!, running: false, finishedAt: Date.now(), error: (e as Error).name === "AbortError" ? "已取消" : (e as Error).message }),
  );
  runs.set(key, run);
  return run;
}

/** 建立學習包的索引（force：全部重算） */
export function startPackIndex(store: FileStore, projectId: string, pack: PackJson, cfg: SemanticConfig, embed: EmbedFn = guardedEmbed(cfg), opts: { force?: boolean } = {}): Promise<void> {
  return startJob(projectId, cfg, (o) => buildPackIndex(store, projectId, pack, cfg, embed, { ...o, force: opts.force }));
}

/** 學習包更新後：停止進行中的（舊版學習包的）工作，等它停下來，再用新版重建 */
export async function restartPackIndex(store: FileStore, projectId: string, pack: PackJson, cfg: SemanticConfig, embed?: EmbedFn): Promise<void> {
  if (jobs.get(projectId)?.running) {
    controllers.get(projectId)?.abort();
    await runs.get(projectId);
  }
  return startPackIndex(store, projectId, pack, cfg, embed);
}

export function cancelPackIndex(projectId: string): void {
  controllers.get(projectId)?.abort();
}

/** 建立快速學習一整章的索引（SPEC §8.4.2；force：全部重算） */
export function startQuickIndex(store: FileStore, chapter: ChapterRef, cfg: SemanticConfig, embed: EmbedFn = guardedEmbed(cfg), opts: { force?: boolean } = {}): Promise<void> {
  return startJob(quickIndexKey(chapter.id), cfg, (o) => buildQuickIndex(store, chapter, cfg, embed, { ...o, force: opts.force }));
}

/** 停止這一章的索引工作（刪除章節時） */
export function cancelQuickIndex(chapterId: string): void {
  controllers.get(quickIndexKey(chapterId))?.abort();
}

export function useIndexJob(key: string): IndexJob | undefined {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => jobs.get(key),
  );
}
