// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 專案封面：cover.md、學習包資訊、課程架構、素材來源。 */
import { useEffect, useRef } from "react";
import { hydrate } from "../lib/markdown";
import { t, tOr } from "../i18n";
import type { PackJson } from "../pack/types";
import type { ProjectInfo } from "../projects/projects";
import type { FileStore } from "../storage/fs";
import { usePackMarkdown } from "./usePackMarkdown";
import IndexPanel from "./IndexPanel";
import type { SemanticConfig } from "../agent/semantic";

export default function ProjectCover(props: { store: FileStore; project: ProjectInfo; onDelete(): void; onStart(): void; semantic?: SemanticConfig | null }) {
  const { project } = props;
  if (!project.pack) {
    return (
      <div className="page">
        <h1 className="page-title">{project.id}</h1>
        <p className="warn">{t("cover.problem", { problem: project.problem ?? "" })}</p>
        <button type="button" className="btn danger" onClick={props.onDelete}>
          {t("cover.delete")}
        </button>
      </div>
    );
  }
  return <CoverBody store={props.store} project={project} pack={project.pack} onDelete={props.onDelete} onStart={props.onStart} semantic={props.semantic} />;
}

function CoverBody(props: { store: FileStore; project: ProjectInfo; pack: PackJson; onDelete(): void; onStart(): void; semantic?: SemanticConfig | null }) {
  const { pack } = props;
  const cover = usePackMarkdown(props.store, props.project.id, "cover.md");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (ref.current && cover.data) void hydrate(ref.current);
  }, [cover.data]);

  const sections = pack.chapters.reduce((n, c) => n + c.sections.length, 0);
  const problems = pack.chapters.reduce((n, c) => n + c.sections.reduce((m, s) => m + (s.problems?.length ?? 0), 0), 0);

  return (
    <div className="page">
      <header className="cover-head">
        <div className="cover-kicker">
          {tOr(`subject.${pack.subjectProfile}`, pack.subjectProfile)} · {t("cover.stats", { chapters: pack.chapters.length, sections, problems })}
        </div>
        <h1 className="page-title">{pack.title}</h1>
        <div className="cover-meta muted small">
          {t("cover.audience")}：{pack.audience}　·　{t("cover.version")} {pack.version}
        </div>
        <div className="cover-actions">
          <button type="button" className="btn primary" onClick={props.onStart}>
            {props.project.meta?.lastNav ? t("cover.continue") : t("cover.start")}
          </button>
        </div>
      </header>

      {props.semantic && <IndexPanel store={props.store} cfg={props.semantic} target={{ kind: "pack", projectId: props.project.id, pack }} />}

      {cover.error && <p className="warn">{cover.error}</p>}
      {cover.data && <div ref={ref} className="md cover-body" dangerouslySetInnerHTML={{ __html: cover.data.html }} />}

      <section className="cover-section">
        <h2>{t("cover.outline")}</h2>
        <ol className="outline">
          <li>{pack.overview.title}</li>
          {pack.chapters.map((c) => (
            <li key={c.id}>
              <div className="outline-chapter">{c.title}</div>
              <ul>
                {c.intro && <li className="muted">{c.intro.title || t("cover.intro")}</li>}
                {c.sections.map((s) => (
                  <li key={s.id}>
                    {[s.number, s.title].filter(Boolean).join(" ")}
                    {s.problems?.length ? <span className="muted small">（{s.problems.length} 題）</span> : null}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      </section>

      <section className="cover-section">
        <h2>{t("cover.sources")}</h2>
        <ul className="sources">
          {pack.sources.map((s, i) => (
            <li key={i}>
              {s.title} <span className="muted small">（{s.license}）</span>
              {s.note && <div className="muted small">{s.note}</div>}
            </li>
          ))}
        </ul>
      </section>

      <footer className="cover-foot">
        <button type="button" className="btn danger small" onClick={props.onDelete}>
          {t("cover.delete")}
        </button>
      </footer>
    </div>
  );
}
