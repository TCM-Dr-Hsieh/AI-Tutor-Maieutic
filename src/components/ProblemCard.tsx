/** 中間上方：題目卡（可收合）。玩家只看得到題目，看不到答案。標題列顯示目前的刷題紀錄。 */
import { useEffect, useRef, useState } from "react";
import { hydrate, renderMarkdown } from "../lib/markdown";
import { SUBJECT_LABEL, type Problem } from "../lib/problems";

export interface ProblemCardProps {
  problem: Problem;
  sessionName: string;
  busy: boolean;
  onNewSession(): void;
}

export default function ProblemCard({ problem, sessionName, busy, onNewSession }: ProblemCardProps) {
  const [open, setOpen] = useState(true);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) void hydrate(ref.current);
  }, [problem, open]);
  const chips = [SUBJECT_LABEL[problem.subject] ?? problem.subject, problem.meta.grade, problem.meta.unit, problem.meta.type === "open-ended" ? "非選擇題" : problem.meta.type ? "選擇題" : ""].filter(Boolean);
  return (
    <section className={`problem-card ${open ? "open" : ""}`}>
      <div className="problem-card-head">
        <button type="button" className="problem-card-toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <span className="problem-card-title">📄 {problem.title}</span>
          <span className="chips-inline">
            {chips.map((c) => (
              <span key={c} className="chip static">
                {c}
              </span>
            ))}
          </span>
          <span className="toggle">{open ? "收合 ▲" : "展開題目 ▼"}</span>
        </button>
        {sessionName && (
          <span className="session-pill" title="目前的刷題紀錄（可在左側選單切換、改名、刪除）">
            📝 {sessionName}
          </span>
        )}
        <button type="button" className="restart-btn" onClick={onNewSession} disabled={busy} title="開一個新的刷題紀錄，從空白的白板重做（目前這一刷會保留）">
          ＋ 新的一刷
        </button>
      </div>
      {open && (
        <div className="problem-card-body">
          <div ref={ref} className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(problem.question, (p) => problem.assets[p]) }} />
          {problem.meta.source && <div className="muted tiny source">出處：{problem.meta.source}</div>}
        </div>
      )}
    </section>
  );
}
