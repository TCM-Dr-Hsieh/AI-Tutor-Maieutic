// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 專案封面頁的語意搜尋索引（SPEC §12.8）：狀態、重建索引、建立中的進度與取消。 */
import { useCallback, useEffect, useState } from "react";
import type { SemanticConfig } from "../agent/semantic";
import type { PackJson } from "../pack/types";
import type { FileStore } from "../storage/fs";
import { cancelPackIndex, startPackIndex, useIndexJob } from "../session/indexJobs";
import { packIndexStatus, type PackIndexStatus } from "../session/semanticIndex";

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString() : "");

export default function IndexPanel(props: { store: FileStore; projectId: string; pack: PackJson; cfg: SemanticConfig }) {
  const { store, projectId, pack, cfg } = props;
  const job = useIndexJob(projectId);
  const [status, setStatus] = useState<PackIndexStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => {
    packIndexStatus(store, projectId, pack, cfg).then(
      (s) => {
        setStatus(s);
        setError(null);
      },
      (e: unknown) => setError((e as Error).message),
    );
  }, [store, projectId, pack, cfg]);
  // 建立完成（或取消、失敗）後重新讀狀態
  useEffect(refresh, [refresh, job?.finishedAt]);

  const running = !!job?.running;
  const text = !status
    ? "讀取中…"
    : status.state === "none"
      ? `還沒建立（這個學習包約 ${status.total} 段）。`
      : status.state === "ready"
        ? `已建立：${status.total} 段，模型 ${cfg.model}，${when(status.builtAt)}。`
        : status.state === "stale"
          ? `學習包改過，有 ${status.missing} 段要更新（上次建立：${when(status.builtAt)}）。`
          : "換了向量模型或切段設定，需要重建。";
  return (
    <section className="cover-section index-panel">
      <h2>語意搜尋索引</h2>
      <p className="muted small">讓 AI 用意思找講義、題目與影片字幕（字面不同也找得到）。向量服務：{cfg.baseUrl}</p>
      {running ? (
        <p>
          建立中 {job!.done}/{job!.total || "…"}
          <button type="button" className="btn small" onClick={() => cancelPackIndex(projectId)}>
            取消
          </button>
        </p>
      ) : (
        <p>
          {text}
          <button type="button" className="btn small" onClick={() => void startPackIndex(store, projectId, pack, cfg)}>
            重建索引
          </button>
        </p>
      )}
      {!running && job?.error && <p className="warn small">上次建立沒有完成：{job.error}</p>}
      {error && <p className="warn small">{error}</p>}
    </section>
  );
}
