// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 章頁：本章的章總論與各節。 */
import { t } from "../i18n";
import type { PackChapter } from "../pack/types";
import type { NavTarget, ProjectIndex } from "./nav";

export default function ChapterPage(props: { chapter: PackChapter; index: ProjectIndex; onNavigate(target: NavTarget): void }) {
  const c = props.chapter;
  const rows: Array<{ node: string; label: string; problems: number }> = [];
  if (c.intro) rows.push({ node: `${c.id}/intro`, label: c.intro.title, problems: 0 });
  for (const s of c.sections) rows.push({ node: `${c.id}/${s.id}`, label: [s.number, s.title].filter(Boolean).join(" "), problems: s.problems?.length ?? 0 });

  return (
    <div>
      <h1 className="page-title">{c.title}</h1>
      <h2 className="sub-title">{t("chapter.lectures")}</h2>
      <ul className="lecture-list">
        {rows.map((r) => (
          <li key={r.node}>
            <button type="button" className="lecture-row" onClick={() => props.onNavigate({ kind: "lecture", node: r.node })}>
              <span className="lecture-row-title">{r.label}</span>
              <span className="lecture-row-meta muted small">
                {props.index.videos.has(r.node) && <span>▶ {t("tree.video")}</span>}
                {r.problems > 0 && <span>✍ {t("chapter.problems", { n: r.problems })}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
