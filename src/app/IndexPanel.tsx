// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 語意搜尋索引的區塊（SPEC §12.8）：專案封面頁（學習包）、快速學習的章節主頁（整章，SPEC §8.4.2）。
 * 狀態、重建索引、全部重算（先確認）、建立中的進度與取消。
 * 狀態在背景讀（快速學習要讀整章的文字）；建立完成、取消或失敗，或 refresh 變了（例如共用資源改了）時重讀；晚到的舊結果不蓋掉新的。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { isLocalUrl, type SemanticConfig } from "../agent/semantic";
import type { PackJson } from "../pack/types";
import { quickIndexStatus } from "../quick/searchIndex";
import type { ChapterRef } from "../quick/vfs";
import type { FileStore } from "../storage/fs";
import { cancelPackIndex, cancelQuickIndex, quickIndexKey, startPackIndex, startQuickIndex, useIndexJob } from "../session/indexJobs";
import { packIndexStatus, type IndexStatus } from "../session/semanticIndex";
import ConfirmDialog from "./ConfirmDialog";

export type IndexTarget = { kind: "pack"; projectId: string; pack: PackJson } | { kind: "quick"; chapter: ChapterRef };

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString() : "");

/** 已經有向量（可以全部重算）的狀態 */
const HAS_VECTORS = new Set<IndexStatus["state"]>(["ready", "stale", "outdated"]);

export default function IndexPanel(props: { store: FileStore; cfg: SemanticConfig; target: IndexTarget; refresh?: string }) {
  const { store, cfg, target } = props;
  const quick = target.kind === "quick";
  // 依內容（不是物件本身）決定要不要重讀：父元件每次重畫給的 target 可能是新的物件
  const projectId = target.kind === "pack" ? target.projectId : undefined;
  const pack = target.kind === "pack" ? target.pack : undefined;
  const chapterId = target.kind === "quick" ? target.chapter.id : undefined;
  const chapterName = target.kind === "quick" ? target.chapter.name : undefined;
  const key = chapterId !== undefined ? quickIndexKey(chapterId) : projectId!;
  const job = useIndexJob(key);
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const seq = useRef(0);
  const refresh = useCallback(() => {
    const mine = ++seq.current;
    const load = chapterId !== undefined ? quickIndexStatus(store, { id: chapterId, name: chapterName! }, cfg) : packIndexStatus(store, projectId!, pack!, cfg);
    load.then(
      (s) => {
        if (mine !== seq.current) return;
        setStatus(s);
        setError(null);
      },
      (e: unknown) => mine === seq.current && setError((e as Error).message),
    );
  }, [store, cfg, projectId, pack, chapterId, chapterName]);
  // 建立完成（或取消、失敗）、內容改了之後重新讀狀態
  useEffect(refresh, [refresh, job?.finishedAt, props.refresh]);
  // 離開之後晚到的結果不用
  useEffect(
    () => () => {
      seq.current++;
    },
    [],
  );

  const start = (force: boolean) =>
    void (target.kind === "quick" ? startQuickIndex(store, target.chapter, cfg, undefined, { force }) : startPackIndex(store, target.projectId, target.pack, cfg, undefined, { force }));
  const cancel = () => (chapterId !== undefined ? cancelQuickIndex(chapterId) : cancelPackIndex(projectId!));

  const running = !!job?.running;
  const scope = quick ? "這一章" : "這個學習包";
  const text = !status
    ? "讀取中…"
    : status.state === "empty"
      ? quick
        ? "這一章還沒有可以搜尋的文字（課程簡介、共用資源、寫過的筆記）。"
        : "學習包裡沒有可以搜尋的文字。"
      : status.state === "none"
        ? `還沒建立（${scope}約 ${status.total} 段）。`
        : status.state === "ready"
          ? `已建立：${status.total} 段，模型 ${cfg.model}${status.builtAt ? `，${when(status.builtAt)}` : ""}。`
          : status.state === "stale"
            ? quick
              ? `有 ${status.missing} 段還沒算（共 ${status.total} 段；AI 搜尋時也會自動補算）。`
              : status.builtAt
                ? `學習包改過，有 ${status.missing} 段要更新（上次建立：${when(status.builtAt)}）。`
                : // 建立（或全部重算）中途取消、失敗：學習包沒改，是還沒建好（第一輪複查 P3）
                  `上次建立沒有完成，有 ${status.missing} 段還沒算；建好之前 AI 不能語意搜尋這個學習包。`
            : "換了向量模型或切段設定，需要重建。";
  return (
    <section className="cover-section index-panel">
      <h2>語意搜尋索引</h2>
      <p className="muted small">
        {quick ? "讓 AI 用意思找課程簡介、共用資源與各筆記" : "讓 AI 用意思找講義、題目與影片字幕"}（字面不同也找得到）。向量服務：{cfg.baseUrl}
      </p>
      {running ? (
        <p>
          建立中 {job!.done}/{job!.total || "…"}
          <button type="button" className="btn small" onClick={cancel}>
            取消
          </button>
        </p>
      ) : (
        <p>
          {text}
          {status && status.state !== "empty" && (
            <button type="button" className="btn small" onClick={() => start(false)}>
              重建索引
            </button>
          )}
          {status && HAS_VECTORS.has(status.state) && (
            <button type="button" className="btn small" title="服務上同名的模型換了版本時用：先清掉再全部算" onClick={() => setConfirming(true)}>
              全部重算
            </button>
          )}
        </p>
      )}
      {!running && job?.error && <p className="warn small">上次建立沒有完成：{job.error}</p>}
      {error && <p className="warn small">{error}</p>}
      {confirming && status && (
        <ConfirmDialog
          title="全部重算"
          message={
            `先清掉${scope}已經算好的向量，再把全部 ${status.total} 段重新算一次。\n\n` +
            "平常按「重建索引」就好；這是給程式看不出來的情況用的，例如服務上同名的模型換了版本（換了量化版）。" +
            (quick ? "" : "\n\n重算完成之前，家教、總導師不能語意搜尋這個學習包。") +
            (isLocalUrl(cfg.baseUrl) ? "" : `\n\n向量服務不在這台電腦上：這些內容會再送到 ${cfg.baseUrl} 一次。`)
          }
          confirmLabel="全部重算"
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            start(true);
          }}
        />
      )}
    </section>
  );
}
