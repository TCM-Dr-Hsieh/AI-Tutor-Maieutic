/** 專案的主畫面：麵包屑＋依目前位置顯示的頁面。 */
import type { ReactNode } from "react";
import { t } from "../i18n";
import type { PackJson } from "../pack/types";
import type { ProjectInfo } from "../projects/projects";
import type { FileStore } from "../storage/fs";
import ChapterPage from "./ChapterPage";
import LecturePage from "./LecturePage";
import { breadcrumb, navKey, sectionOf, type NavTarget, type ProjectIndex } from "./nav";
import { NotesPage, ProblemPage, ProblemsPage } from "./ProblemPages";
import ProjectCover from "./ProjectCover";
import VideoPage from "./VideoPage";

export default function ProjectView(props: {
  store: FileStore;
  project: ProjectInfo;
  pack: PackJson;
  index: ProjectIndex | null;
  target: NavTarget;
  onNavigate(target: NavTarget): void;
  onStart(): void;
  onDelete(): void;
}) {
  const { store, project, pack, index, target } = props;
  if (target.kind === "project") return <ProjectCover store={store} project={project} onDelete={props.onDelete} onStart={props.onStart} />;
  if (!index) return <p className="loading">{t("app.loading")}</p>;

  const crumbs = breadcrumb(pack, target, index);
  let page: ReactNode;
  switch (target.kind) {
    case "chapter": {
      const chapter = pack.chapters.find((c) => c.id === target.chapterId);
      page = chapter ? <ChapterPage chapter={chapter} index={index} onNavigate={props.onNavigate} /> : <p className="warn">{target.chapterId}</p>;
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
      page = <VideoPage key={target.node} store={store} projectId={project.id} lectureDir={target.node} language={pack.language} />;
      break;
    case "notes":
      page = <NotesPage />;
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
          onNavigate={props.onNavigate}
        />
      );
      break;
    case "problem":
      page = <ProblemPage key={navKey(target)} store={store} projectId={project.id} lectureDir={target.node} pid={target.pid} />;
      break;
  }

  return (
    <div className={`page ${target.kind === "video" ? "page-wide" : ""}`}>
      <nav className="crumbs" aria-label="麵包屑">
        {crumbs.map((c, i) => (
          <span key={navKey(c.target)} className="crumb">
            {i > 0 && <span className="crumb-sep">›</span>}
            {i < crumbs.length - 1 ? (
              <button type="button" className="crumb-link" onClick={() => props.onNavigate(c.target)}>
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
