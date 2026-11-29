// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 讀取專案內容索引：哪些 lecture 有影片、每一題的標題（左欄樹與麵包屑用）。 */
import type { ProjectIndex } from "../app/nav";
import { splitFrontMatter } from "../pack/markdown";
import { iterLectures, type PackJson } from "../pack/types";
import { readText, type FileStore } from "../storage/fs";
import { packPath } from "./projects";

export async function loadProjectIndex(store: FileStore, projectId: string, pack: PackJson): Promise<ProjectIndex> {
  const videos = new Set<string>();
  const problemTitles = new Map<string, string>();
  const jobs: Promise<void>[] = [];
  for (const lec of iterLectures(pack)) {
    jobs.push(
      store.exists(packPath(projectId, `${lec.dir}/video/video.json`)).then((ok) => {
        if (ok) videos.add(lec.nodePath);
      }),
    );
    for (const pid of lec.problems) {
      jobs.push(
        readText(store, packPath(projectId, `${lec.dir}/problems/${pid}/question.md`))
          .then((text) => {
            const title = splitFrontMatter(text).front?.title;
            if (typeof title === "string" && title.trim()) problemTitles.set(`${lec.nodePath}/${pid}`, title.trim());
          })
          .catch(() => undefined),
      );
    }
  }
  await Promise.all(jobs);
  return { videos, problemTitles };
}
