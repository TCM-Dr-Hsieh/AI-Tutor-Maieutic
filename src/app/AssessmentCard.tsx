// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 評分結果卡片（SPEC §13.1）：總分、各項分數、優點、待加強、建議。 */
import { t } from "../i18n";
import type { AssessmentRecord } from "../session/analytics";

function meaning(score: number): string {
  if (score >= 9) return t("assess.level.9");
  if (score >= 7) return t("assess.level.7");
  if (score >= 5) return t("assess.level.5");
  if (score >= 3) return t("assess.level.3");
  return t("assess.level.1");
}

function List({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="assess-list">
      <div className="assess-list-title">{title}</div>
      <ul>
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </div>
  );
}

export default function AssessmentCard({ record }: { record: AssessmentRecord }) {
  const time = new Date(record.time);
  return (
    <div className="assess-card">
      <div className="assess-head">
        <span className="assess-score">
          {record.score}
          <small>／10</small>
        </span>
        <span>
          <span className="assess-title">{t("assess.title", { name: record.attemptName })}</span>
          <span className="assess-meaning">{meaning(record.score)}</span>
        </span>
      </div>
      <table className="assess-table">
        <tbody>
          {record.breakdown.map((b) => (
            <tr key={b.key}>
              <th>
                {b.label}
                <span className="assess-by">{b.by === "program" ? t("assess.byProgram") : t("assess.byLlm")}</span>
              </th>
              <td className="assess-num">
                {b.score}／{b.max}
              </td>
              <td className="assess-note">
                {b.note}
                {b.lines?.length ? <span className="assess-lines">{t("assess.lines", { lines: b.lines.join("、") })}</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <List title={t("assess.strengths")} items={record.strengths} />
      <List title={t("assess.weaknesses")} items={record.weaknesses} />
      <List title={t("assess.suggestions")} items={record.suggestions} />
      <div className="assess-foot muted tiny">
        {time.toLocaleString()}・{record.model}
      </div>
    </div>
  );
}
