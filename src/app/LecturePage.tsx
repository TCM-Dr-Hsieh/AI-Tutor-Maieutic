// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 講義頁（SPEC §7.2）：學習目標、建議流程、lecture.md 全文。 */
import { useEffect, useRef } from "react";
import { t } from "../i18n";
import { hydrate } from "../lib/markdown";
import type { FileStore } from "../storage/fs";
import type { NavTarget } from "./nav";
import { usePackMarkdown } from "./usePackMarkdown";

export default function LecturePage(props: {
  store: FileStore;
  projectId: string;
  node: string;
  lectureDir: string;
  hasVideo: boolean;
  problemCount: number;
  onNavigate(target: NavTarget): void;
}) {
  const { data, error } = usePackMarkdown(props.store, props.projectId, `${props.lectureDir}/lecture.md`);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current && data) void hydrate(ref.current);
  }, [data]);

  if (error) return <p className="warn">{t("lecture.missing", { message: error })}</p>;
  if (!data) return <p className="muted">{t("app.loading")}</p>;
  const front = data.front ?? {};
  const title = typeof front.title === "string" ? front.title : props.node;
  const objectives = Array.isArray(front.objectives) ? front.objectives.filter((o): o is string => typeof o === "string") : [];
  const keywords = Array.isArray(front.keywords) ? front.keywords.filter((k): k is string => typeof k === "string") : [];
  const minutes = typeof front.estimatedMinutes === "number" ? front.estimatedMinutes : null;

  return (
    <article className="lecture">
      <header className="lecture-head">
        <h1 className="page-title">{title}</h1>
        <div className="lecture-meta muted small">
          {minutes !== null && <span>{t("lecture.minutes", { n: minutes })}</span>}
          {keywords.map((k) => (
            <span key={k} className="chip static">
              {k}
            </span>
          ))}
        </div>
      </header>

      {objectives.length > 0 && (
        <section className="objectives">
          <h2>{t("lecture.objectives")}</h2>
          <ol>
            {objectives.map((o, i) => (
              <li key={i}>{o}</li>
            ))}
          </ol>
        </section>
      )}

      <section className="flow" aria-label={t("lecture.flow")}>
        <button type="button" className="flow-step" disabled={!props.hasVideo} onClick={() => props.onNavigate({ kind: "video", node: props.node })} title={props.hasVideo ? "" : t("lecture.noVideo")}>
          {t("lecture.flowVideo")}
        </button>
        <span className="flow-arrow">→</span>
        <button type="button" className="flow-step" onClick={() => props.onNavigate({ kind: "notes", node: props.node })}>
          {t("lecture.flowNotes")}
        </button>
        {props.problemCount > 0 && (
          <>
            <span className="flow-arrow">→</span>
            <button type="button" className="flow-step" onClick={() => props.onNavigate({ kind: "problems", node: props.node })}>
              {t("lecture.flowProblems")}
            </button>
          </>
        )}
      </section>

      <div ref={ref} className="md lecture-body" dangerouslySetInnerHTML={{ __html: data.html }} />
    </article>
  );
}
