// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 專案的主畫面：麵包屑＋依目前位置顯示的頁面。 */
import type { SemanticConfig } from "../agent/semantic";
import { lazy, Suspense, type ReactNode } from "react";
import { t } from "../i18n";
import type { PackJson } from "../pack/types";
import type { ProjectInfo } from "../projects/projects";
import type { AssessmentRecord } from "../session/analytics";
import { sessionKey, type AttemptMeta } from "../session/types";
import type { FileStore } from "../storage/fs";
import type { AiAccess } from "./ai";
import ChapterPage from "./ChapterPage";
import LecturePage from "./LecturePage";
import {
  breadcrumb,
  navKey,
  sectionOf,
  sessionOfTarget,
  type NavTarget,
  type ProjectIndex,
} from "./nav";
import { ProblemsPage } from "./ProblemPages";
import ProjectCover from "./ProjectCover";
import type { SessionHandle } from "./SessionView";
import VideoPage from "./VideoPage";

/** 白板、AI 家教、圖案與數學式視窗都在 session 畫面裡：打開 session 時才載入（主程式小、啟動快） */
const SessionView = lazy(() => import("./SessionView"));

export interface SessionSupport {
  /** 目前 session 的各刷（key = sessionKey） */
  attempts: { key: string; list: AttemptMeta[] } | null;
  scores: Map<string, number>;
  ai: AiAccess;
  onBusyChange(busy: boolean): void;
  onHandle(h: SessionHandle | null): void;
  onAssessed(record: AssessmentRecord): void;
}

export default function ProjectView(props: {
  store: FileStore;
  project: ProjectInfo;
  pack: PackJson;
  index: ProjectIndex | null;
  target: NavTarget;
  session: SessionSupport;
  onNavigate(target: NavTarget): void;
  onStart(): void;
  onDelete(): void;
  /** 語意搜尋的設定（開啟時封面頁顯示索引） */
  semantic?: SemanticConfig | null;
}) {
  const { store, project, pack, index, target } = props;
  if (target.kind === "project")
    return (
      <ProjectCover
        store={store}
        project={project}
        onDelete={props.onDelete}
        onStart={props.onStart}
        semantic={props.semantic}
      />
    );
  if (!index) return <p className="loading">{t("app.loading")}</p>;

  const sref = sessionOfTarget(target);
  const attempts =
    sref && props.session.attempts?.key === sessionKey(sref)
      ? props.session.attempts.list
      : null;
  const attemptId =
    target.kind === "notes" || target.kind === "problem"
      ? target.attempt
      : undefined;
  const attempt = attemptId
    ? attempts?.find((a) => a.id === attemptId)
    : undefined;

  const crumbs = breadcrumb(pack, target, index, attempt?.name);
  let page: ReactNode;
  switch (target.kind) {
    case "chapter": {
      const chapter = pack.chapters.find((c) => c.id === target.chapterId);
      page = chapter ? (
        <ChapterPage
          chapter={chapter}
          index={index}
          onNavigate={props.onNavigate}
        />
      ) : (
        <p className="warn">{target.chapterId}</p>
      );
      break;
    }
    case "lecture":
      page = (
        <LecturePage
          key={target.node}
          store={store}
          projectId={project.id}
          node={target.node}
          lectureDir={target.node}
          hasVideo={index.videos.has(target.node)}
          problemCount={sectionOf(pack, target.node)?.problems?.length ?? 0}
          onNavigate={props.onNavigate}
        />
      );
      break;
    case "video":
      page = (
        <VideoPage
          key={target.node}
          store={store}
          projectId={project.id}
          lectureDir={target.node}
          language={pack.language}
        />
      );
      break;
    case "problems":
      page = (
        <ProblemsPage
          key={target.node}
          store={store}
          projectId={project.id}
          node={target.node}
          lectureDir={target.node}
          problems={sectionOf(pack, target.node)?.problems ?? []}
          scores={props.session.scores}
          onNavigate={props.onNavigate}
        />
      );
      break;
    case "notes":
    case "problem":
      page =
        sref && attempt ? (
          <Suspense fallback={<p className="loading">{t("app.loading")}</p>}>
            <SessionView
              key={`${sessionKey(sref)}@${attempt.id}`}
              store={store}
              place={{ kind: "pack", projectId: project.id, pack, session: sref, attempt }}
              ai={props.session.ai}
              onBusyChange={props.session.onBusyChange}
              onHandle={props.session.onHandle}
              onAssessed={props.session.onAssessed}
            />
          </Suspense>
        ) : (
          <p className="loading">{t("app.loading")}</p>
        );
      break;
  }

  const isSession = target.kind === "notes" || target.kind === "problem";
  return (
    <div
      className={`page ${target.kind === "video" ? "page-wide" : ""} ${isSession ? "page-session" : ""}`}
    >
      <nav className="crumbs" aria-label="麵包屑">
        {crumbs.map((c, i) => (
          <span key={navKey(c.target)} className="crumb">
            {i > 0 && <span className="crumb-sep">›</span>}
            {i < crumbs.length - 1 ? (
              <button
                type="button"
                className="crumb-link"
                onClick={() => props.onNavigate(c.target)}
              >
                {c.label}
              </button>
            ) : (
              <span className="crumb-current">{c.label}</span>
            )}
          </span>
        ))}
      </nav>
      {page}
    </div>
  );
}
