// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 經典題目清單：題名、題型、難度、最近一次的分數。只讀學生看得到的 question.md，不讀 answer.md。
 * 每一題的作答在 SessionView（白板＋AI 家教）。
 */
import { useEffect, useState } from "react";
import { t, tOr } from "../i18n";
import { splitFrontMatter } from "../pack/markdown";
import { packPath } from "../projects/projects";
import { sessionKey } from "../session/types";
import { readText, type FileStore } from "../storage/fs";
import type { NavTarget } from "./nav";

interface QuestionMeta {
  pid: string;
  title: string;
  type: string;
  difficulty: number | null;
  source: string;
}

export function ProblemsPage(props: {
  store: FileStore;
  projectId: string;
  node: string;
  lectureDir: string;
  problems: string[];
  /** 各 session 最近一次的分數（key = sessionKey） */
  scores: Map<string, number>;
  onNavigate(target: NavTarget): void;
}) {
  const [rows, setRows] = useState<QuestionMeta[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    Promise.all(
      props.problems.map(async (pid) => {
        try {
          const { front } = splitFrontMatter(await readText(props.store, packPath(props.projectId, `${props.lectureDir}/problems/${pid}/question.md`)));
          const f = front ?? {};
          return {
            pid,
            title: typeof f.title === "string" ? f.title : pid,
            type: typeof f.type === "string" ? f.type : "",
            difficulty: typeof f.difficulty === "number" ? f.difficulty : null,
            source: typeof f.source === "string" ? f.source : "",
          };
        } catch {
          return { pid, title: pid, type: "", difficulty: null, source: "" };
        }
      }),
    ).then((r) => !cancelled && setRows(r));
    return () => {
      cancelled = true;
    };
  }, [props.store, props.projectId, props.lectureDir, props.problems]);

  if (!rows) return <p className="muted">{t("app.loading")}</p>;
  return (
    <div>
      <h1 className="page-title">{t("tree.problems", { n: rows.length })}</h1>
      <ol className="problem-rows">
        {rows.map((r) => (
          <li key={r.pid}>
            <button type="button" className="lecture-row" onClick={() => props.onNavigate({ kind: "problem", node: props.node, pid: r.pid })}>
              <span className="lecture-row-title">{r.title}</span>
              <span className="lecture-row-meta muted small">
                {r.type && <span>{tOr(`problems.type.${r.type}`, r.type)}</span>}
                {r.difficulty !== null && <span>{"★".repeat(r.difficulty)}</span>}
                {props.scores.has(sessionKey({ kind: "problem", node: props.node, pid: r.pid })) && (
                  <span className="tree-badge">{t("tree.done", { n: props.scores.get(sessionKey({ kind: "problem", node: props.node, pid: r.pid }))! })}</span>
                )}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
