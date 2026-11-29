// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 教學筆記上方的學習目標清單與涵蓋度（SPEC §8.1）：
 * 每個目標的狀態（✓ 你講清楚了、◐ 講了一部分、🤖 AI 教過還沒自己講、○ 還沒有），
 * 點一下看缺什麼與證據行號（點行號跳到白板）；白板改過就標示「結果可能過時」。
 */
import { useState } from "react";
import { t } from "../i18n";
import { COVERAGE_ICON, COVERAGE_LABEL, coverageState, coveredAmount, type CoverageResult } from "../session/coverage";

export default function NotesObjectives(props: {
  objectives: string[];
  coverage: CoverageResult | null;
  stale: boolean;
  busy: boolean;
  onCheck(): void;
  onJumpLine(n: number): void;
}) {
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const { coverage } = props;
  const items = coverage?.items;
  return (
    <div className="objectives-box">
      <div className="objectives-head">
        <span className="muted small objectives-title">{t("lecture.objectives")}</span>
        {items && (
          <span className="cov-summary" title={new Date(coverage!.time).toLocaleString()}>
            {t("coverage.summary", { done: coveredAmount(items.map((x) => x.level)), total: items.length })}
          </span>
        )}
        {items && props.stale && <span className="cov-stale">{t("coverage.stale")}</span>}
        <button type="button" className="btn small cov-check" disabled={props.busy} onClick={props.onCheck} title={t("coverage.tip")}>
          {t("coverage.check")}
        </button>
      </div>
      <ol className={`objectives ${items ? "with-cov" : ""}`}>
        {props.objectives.map((o, i) => {
          const it = items?.[i];
          if (!it) return <li key={i}>{o}</li>;
          const st = coverageState(it);
          const open = openIdx === i;
          return (
            <li key={i} className={`cov-${st}`}>
              <button type="button" className="cov-item" aria-expanded={open} title={COVERAGE_LABEL[st]} onClick={() => setOpenIdx(open ? null : i)}>
                <span className="cov-icon" aria-label={COVERAGE_LABEL[st]}>
                  {COVERAGE_ICON[st]}
                </span>
                <span>{o}</span>
              </button>
              {open && (
                <div className="cov-detail">
                  <span className="cov-state">{COVERAGE_LABEL[st]}</span>
                  {it.missing && <span>{t("coverage.missing", { text: it.missing })}</span>}
                  {it.lines.length > 0 && (
                    <span>
                      {t("coverage.evidence")}
                      {it.lines.map((n) => (
                        <button key={n} type="button" className="cov-line" onClick={() => props.onJumpLine(n)}>
                          {t("coverage.line", { n })}
                        </button>
                      ))}
                    </span>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
