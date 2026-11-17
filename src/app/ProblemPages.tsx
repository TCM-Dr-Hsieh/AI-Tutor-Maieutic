/**
 * 經典題目清單、單一題目的題目預覽、教學筆記的預告頁。
 * 作答與筆記的 session（白板＋AI 家教）在檢查點 3 接上；這裡只顯示學生看得到的內容（question.md），不讀 answer.md。
 */
import { useEffect, useRef, useState } from "react";
import { t, tOr } from "../i18n";
import { hydrate } from "../lib/markdown";
import { splitFrontMatter } from "../pack/markdown";
import { packPath } from "../projects/projects";
import { readText, type FileStore } from "../storage/fs";
import type { NavTarget } from "./nav";
import { usePackMarkdown } from "./usePackMarkdown";

interface QuestionMeta {
  pid: string;
  title: string;
  type: string;
  difficulty: number | null;
  source: string;
}

export function ProblemsPage(props: { store: FileStore; projectId: string; node: string; lectureDir: string; problems: string[]; onNavigate(target: NavTarget): void }) {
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
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function ProblemPage(props: { store: FileStore; projectId: string; lectureDir: string; pid: string }) {
  const { data, error } = usePackMarkdown(props.store, props.projectId, `${props.lectureDir}/problems/${props.pid}/question.md`);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current && data) void hydrate(ref.current);
  }, [data]);
  if (error) return <p className="warn">{error}</p>;
  if (!data) return <p className="muted">{t("app.loading")}</p>;
  const f = data.front ?? {};
  return (
    <div>
      <h1 className="page-title">{typeof f.title === "string" ? f.title : props.pid}</h1>
      <div className="lecture-meta muted small">
        {typeof f.type === "string" && <span className="chip static">{tOr(`problems.type.${f.type}`, f.type)}</span>}
        {typeof f.difficulty === "number" && <span className="chip static">{t("problems.difficulty", { n: f.difficulty })}</span>}
        {typeof f.source === "string" && <span>{t("problems.source", { source: f.source })}</span>}
      </div>
      <div ref={ref} className="md question-body" dangerouslySetInnerHTML={{ __html: data.html }} />
      <p className="soon">{t("problems.soon")}</p>
    </div>
  );
}

export function NotesPage() {
  return <p className="soon">{t("notes.soon")}</p>;
}
