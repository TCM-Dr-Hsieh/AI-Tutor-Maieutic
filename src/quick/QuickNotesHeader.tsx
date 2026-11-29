// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 快速學習的筆記上方（SPEC §8.4.3）：筆記名稱、學習目標（選填，可以自己寫或「🪄 請 AI 擬」）、涵蓋度，
 * 以及「📖 課程簡介」（打開看這一章的簡介；口試中不能打開）。
 */
import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { hydrate, renderMarkdown } from "../lib/markdown";
import NotesObjectives from "../app/NotesObjectives";
import type { CoverageResult } from "../session/coverage";
import { MAX_OBJECTIVES, OBJECTIVE_LIMIT } from "./store";

export default function QuickNotesHeader(props: {
  name: string;
  intro: string;
  objectives: string[];
  coverage: CoverageResult | null;
  coverageStale: boolean;
  busy: boolean;
  quizActive: boolean;
  onCheck(): void;
  onJumpLine(n: number): void;
  /** 存學習目標（回傳存下來的；失敗時丟出錯誤） */
  onSave(list: string[]): Promise<void>;
  /** 請 AI 擬學習目標（停止、失敗時 null；錯誤由畫面顯示） */
  onDraft(): Promise<string[] | null>;
}) {
  const [open, setOpen] = useState(true);
  const [showIntro, setShowIntro] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const introRef = useRef<HTMLDivElement>(null);
  const introHtml = showIntro ? renderMarkdown(props.intro.trim() || t("quick.noIntro")) : "";
  useEffect(() => {
    if (introRef.current && introHtml) void hydrate(introRef.current);
  }, [introHtml]);
  // 有新的涵蓋度結果時展開，讓學生看得到
  const covTime = props.coverage?.time;
  useEffect(() => {
    if (covTime) setOpen(true);
  }, [covTime]);
  const lines = (draft ?? "").split("\n").filter((l) => l.trim());
  const tooMany = lines.length > MAX_OBJECTIVES;
  const tooLong = lines.some((l) => [...l.trim()].length > OBJECTIVE_LIMIT);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await props.onSave(lines);
      setDraft(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const askAi = async () => {
    setError(null);
    const got = await props.onDraft();
    if (got) setDraft(got.join("\n"));
  };

  return (
    <section className={`problem-card notes-card ${open ? "open" : ""}`}>
      <div className="problem-card-head">
        <button type="button" className="problem-card-toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <span className="problem-card-title">✎ {props.name}</span>
          <span className="toggle">{open ? t("session.collapse") : t("notes.showObjectives")}</span>
        </button>
        <button
          type="button"
          className={`restart-btn ${showIntro && !props.quizActive ? "on" : ""}`}
          disabled={props.quizActive}
          title={props.quizActive ? t("quiz.noLecture") : undefined}
          onClick={() => setShowIntro((v) => !v)}
        >
          📖 {showIntro && !props.quizActive ? t("quick.hideIntro") : t("quick.showIntro")}
        </button>
      </div>
      {open && (
        <div className="problem-card-body">
          {draft !== null ? (
            <div className="objectives-box quick-objectives-edit">
              <div className="objectives-head">
                <span className="muted small objectives-title">{t("lecture.objectives")}</span>
                <button type="button" className="btn small" disabled={props.busy || saving} onClick={() => void askAi()} title={t("quick.draftTip")}>
                  {t("quick.draft")}
                </button>
              </div>
              <textarea
                className="quick-objectives-input"
                value={draft}
                rows={Math.min(10, Math.max(3, lines.length + 1))}
                disabled={props.busy}
                placeholder={t("quick.objectivesPlaceholder")}
                aria-label={t("lecture.objectives")}
                onChange={(e) => setDraft(e.target.value)}
              />
              <div className="muted tiny">{t("quick.objectivesHint", { max: MAX_OBJECTIVES, len: OBJECTIVE_LIMIT })}</div>
              {(tooMany || tooLong) && <div className="warn tiny">{tooMany ? t("quick.objectivesTooMany", { max: MAX_OBJECTIVES }) : t("quick.objectivesTooLong", { len: OBJECTIVE_LIMIT })}</div>}
              {error && <div className="warn tiny">{error}</div>}
              <div className="guidance-actions">
                <button type="button" className="btn small" disabled={saving} onClick={() => (setDraft(null), setError(null))}>
                  {t("common.cancel")}
                </button>
                <button type="button" className="btn small primary" disabled={saving || props.busy} onClick={() => void save()}>
                  {t("common.save")}
                </button>
              </div>
            </div>
          ) : (
            <>
              {props.objectives.length > 0 ? (
                <NotesObjectives
                  objectives={props.objectives}
                  coverage={props.coverage}
                  stale={props.coverageStale}
                  busy={props.busy}
                  onCheck={props.onCheck}
                  onJumpLine={props.onJumpLine}
                />
              ) : (
                <p className="muted small quick-no-objectives">{t("quick.noObjectives")}</p>
              )}
              <div className="quick-objectives-actions">
                <button
                  type="button"
                  className="btn small"
                  disabled={props.busy || props.quizActive}
                  title={props.quizActive ? t("quiz.actionsLocked") : undefined}
                  onClick={() => setDraft(props.objectives.join("\n"))}
                >
                  ✎ {props.objectives.length ? t("quick.editObjectives") : t("quick.addObjectives")}
                </button>
              </div>
            </>
          )}
          {showIntro && !props.quizActive && <div ref={introRef} className="md lecture-inline" dangerouslySetInnerHTML={{ __html: introHtml }} />}
        </div>
      )}
    </section>
  );
}
