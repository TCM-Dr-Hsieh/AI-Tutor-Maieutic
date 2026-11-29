// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 已移除的節點的某一刷（SPEC §5.8）：學習包更新後節點不在了，紀錄保留在這裡，唯讀閱讀白板與 AI 對話，可以匯出。
 */
import { useEffect, useRef, useState } from "react";
import { hydrate, renderMarkdown } from "../lib/markdown";
import { stripFigureMeta } from "../figure/svgFile";
import { loadAttempt } from "../session/attempts";
import type { Attempt, AttemptMeta, SessionRef } from "../session/types";
import type { FileStore } from "../storage/fs";
import { t } from "../i18n";

export default function OrphanView(props: { store: FileStore; projectId: string; session: SessionRef; attempt: AttemptMeta; label: string }) {
  const { store, projectId, session, attempt } = props;
  const [data, setData] = useState<Attempt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const urls = useRef<string[]>([]);

  useEffect(() => {
    let alive = true;
    loadAttempt(store, projectId, session, attempt.id)
      .then((a) => alive && setData(a))
      .catch((e: unknown) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [store, projectId, session, attempt.id]);

  useEffect(() => {
    const el = boardRef.current;
    if (!el || !data) return;
    const resolve = (path: string) => {
      const svg = data.figures[path];
      if (!svg) return undefined;
      const url = URL.createObjectURL(new Blob([stripFigureMeta(svg)], { type: "image/svg+xml" }));
      urls.current.push(url);
      return url;
    };
    el.innerHTML = data.markdown.trim() ? renderMarkdown(data.markdown, resolve) : `<p class="muted">${t("orphan.empty")}</p>`;
    void hydrate(el);
    const list = urls.current;
    return () => {
      list.forEach((u) => URL.revokeObjectURL(u));
      urls.current = [];
    };
  }, [data]);

  if (error) return <p className="warn">{error}</p>;
  if (!data) return <p className="loading">{t("app.loading")}</p>;
  return (
    <div className="page orphan-page">
      <h1 className="page-title">
        🗂 {props.label} › {attempt.name}
      </h1>
      <p className="muted small">{t("orphan.note")}</p>
      <section className="orphan-board md" ref={boardRef} />
      {data.chat.length > 0 && (
        <details className="orphan-chat">
          <summary>{t("orphan.chat", { n: data.chat.length })}</summary>
          {data.chat.map((m) => (
            <div key={m.id} className={`orphan-msg ${m.role}`}>
              <b>{m.role === "user" ? "🧑 學生" : "🤖 AI"}</b>
              <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(m.text) }} />
              {!!m.attachments?.length && <div className="muted small">📎 {m.attachments.map((a) => a.name).join("、")}</div>}
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
