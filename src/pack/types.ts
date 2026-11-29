// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 學習包格式 v1 的型別與結構走訪（SPEC §5；正式規格見 skills/ai-tutor-skill/references/pack-format.md）。 */

export const FORMAT_NAME = "ai-tutor-pack";
export const FORMAT_VERSION = 1;

export const SUBJECT_PROFILES = ["math", "science", "language", "humanities", "programming", "general"] as const;
export const PROBLEM_TYPES = ["single-choice", "multiple-choice", "fill-in", "short-answer", "open-ended", "proof", "essay", "code"] as const;
export const PROBLEM_ORIGINS = ["document", "exam", "open-license", "ai-authored"] as const;
export const SOURCE_KINDS = ["pdf", "docx", "txt", "md", "url", "video", "instruction", "other"] as const;
export const VIDEO_KINDS = ["online", "file", "slides"] as const;
export const KNOWN_LICENSES = ["user-provided", "public-domain", "public-domain-exam", "ai-authored", "unknown"] as const;
export const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"];
export const VIDEO_EXTS = [".mp4", ".webm", ".m4v"];
export const AUDIO_EXTS = [".mp3", ".wav", ".m4a", ".ogg", ".opus"];

export const NODE_ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
export const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
export const LICENSE_RE = /^(?:LicenseRef-[A-Za-z0-9.-]+|[A-Za-z0-9][A-Za-z0-9.+-]*)$/;

export interface PackSource {
  title: string;
  kind: string;
  license: string;
  note?: string;
}

export interface PackSection {
  id: string;
  number?: string;
  title: string;
  problems?: string[];
}

export interface PackChapter {
  id: string;
  title: string;
  intro?: { title: string };
  sections: PackSection[];
}

export interface PackJson {
  format: string;
  formatVersion: number;
  id: string;
  version: string;
  title: string;
  language: string;
  subjectProfile: string;
  audience: string;
  createdAt: string;
  generator: { name: string; version?: string; agent?: string };
  sources: PackSource[];
  overview: { title: string };
  chapters: PackChapter[];
}

export type LectureKind = "overview" | "intro" | "section";

export interface LectureRef {
  /** overview、ch01/intro、ch01/s01 */
  nodePath: string;
  /** 相對於學習包根目錄的資料夾 */
  dir: string;
  kind: LectureKind;
  title: string;
  chapterId?: string;
  problems: string[];
}

function str(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

/** 依 pack.json 的順序列出所有 lecture；結構有誤的項目略過（由檢查器負責回報）。 */
export function iterLectures(pack: unknown): LectureRef[] {
  const p = (pack ?? {}) as Record<string, unknown>;
  const ov = (p.overview && typeof p.overview === "object" ? p.overview : {}) as Record<string, unknown>;
  const out: LectureRef[] = [{ nodePath: "overview", dir: "overview", kind: "overview", title: str(ov.title, "課程總覽"), problems: [] }];
  for (const ch of Array.isArray(p.chapters) ? p.chapters : []) {
    if (!ch || typeof ch !== "object" || typeof (ch as PackChapter).id !== "string") continue;
    const c = ch as PackChapter;
    if (c.intro && typeof c.intro === "object") {
      out.push({ nodePath: `${c.id}/intro`, dir: `${c.id}/intro`, kind: "intro", title: str(c.intro.title, "總論"), chapterId: c.id, problems: [] });
    }
    for (const sec of Array.isArray(c.sections) ? c.sections : []) {
      if (!sec || typeof sec !== "object" || typeof sec.id !== "string") continue;
      const problems = (Array.isArray(sec.problems) ? sec.problems : []).filter((x): x is string => typeof x === "string");
      const title = [str(sec.number).trim(), str(sec.title).trim()].filter(Boolean).join(" ");
      out.push({ nodePath: `${c.id}/${sec.id}`, dir: `${c.id}/${sec.id}`, kind: "section", title, chapterId: c.id, problems });
    }
  }
  return out;
}
