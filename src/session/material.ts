// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * session 需要的學習包內容：講義（標題、學習目標、全文）、專案的教學方針、題目與參考答案。
 * 以及使用者自己加的教學方針（overrides.json，SPEC §15.1）。
 */
import { findImages, isExternal, resolveInside, splitFrontMatter } from "../pack/markdown";
import { PROJECTS_DIR, packPath } from "../projects/projects";
import { joinPath, readJsonIfExists, readText, tryReadJson, writeJson, type FileStore } from "../storage/fs";
import { enqueueSave } from "../storage/saveQueue";
import { mimeOf } from "../app/usePackMarkdown";
import { sessionKey, type SessionRef } from "./types";

export interface LectureMaterial {
  title: string;
  objectives: string[];
  body: string;
}

export interface ProblemMaterial {
  title: string;
  type: string;
  source: string;
  difficulty: number | null;
  verified: boolean;
  /** question.md 的內文（學生看得到） */
  question: string;
  /** answer.md 的最終答案欄位＋內文（只有 AI 看得到） */
  answer: string;
  /** answer.md 的 guidance（學習包作者給 AI 家教的教學方針） */
  guidance: string;
  /** answer.md 的 answerSmiles（結構答案；陣列表示每一個都要畫出來） */
  answerSmiles: string[];
  /** 題目附圖：相對於學習包根目錄的路徑 */
  images: Array<{ label: string; path: string }>;
}

export interface SessionMaterial {
  lecture: LectureMaterial;
  /** 專案的 guidance.md（內文） */
  guidance: string;
  problem?: ProblemMaterial;
}

const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);

async function readOptional(store: FileStore, path: string): Promise<string> {
  return (await store.exists(path)) ? readText(store, path) : "";
}

export async function loadSessionMaterial(store: FileStore, projectId: string, s: SessionRef): Promise<SessionMaterial> {
  const lec = splitFrontMatter(await readText(store, packPath(projectId, `${s.node}/lecture.md`)));
  const lf = lec.front ?? {};
  const lecture: LectureMaterial = {
    title: str(lf.title, s.node),
    objectives: Array.isArray(lf.objectives) ? lf.objectives.filter((o): o is string => typeof o === "string") : [],
    body: lec.body,
  };
  const guidance = splitFrontMatter(await readOptional(store, packPath(projectId, "guidance.md"))).body.trim();
  if (s.kind === "notes") return { lecture, guidance };

  const dir = `${s.node}/problems/${s.pid}`;
  const q = splitFrontMatter(await readText(store, packPath(projectId, `${dir}/question.md`)));
  const a = splitFrontMatter(await readText(store, packPath(projectId, `${dir}/answer.md`)));
  const qf = q.front ?? {};
  const af = a.front ?? {};
  const final = Array.isArray(af.answer) ? af.answer.map(String).join("；") : af.answer !== undefined ? String(af.answer) : "";
  const answerSmiles = (Array.isArray(af.answerSmiles) ? af.answerSmiles : af.answerSmiles !== undefined ? [af.answerSmiles] : []).map(String).filter((x) => x.trim());
  const images: ProblemMaterial["images"] = [];
  for (const [, target] of findImages(q.body)) {
    if (isExternal(target)) continue;
    const rel = resolveInside(dir, target);
    if (rel && !images.some((i) => i.path === rel)) images.push({ label: `題目附圖（${target}）`, path: rel });
  }
  return {
    lecture,
    guidance,
    problem: {
      title: str(qf.title, s.pid),
      type: str(qf.type),
      source: str(qf.source),
      difficulty: typeof qf.difficulty === "number" ? qf.difficulty : null,
      verified: af.verified === true,
      question: q.body,
      answer: `${final ? `【最終答案】${final}\n\n` : ""}${answerSmiles.length ? `【結構答案（SMILES，${answerSmiles.length > 1 ? "每一個都要畫出來" : "評分時以程式比對"}）】${answerSmiles.join("、")}\n\n` : ""}${a.body.trim()}`,
      guidance: str(af.guidance).trim(),
      answerSmiles,
      images,
    },
  };
}

/** 學習包內的圖片 → data URL（給多模態模型看）。讀不到的略過。 */
export async function imagesAsDataUrls(store: FileStore, projectId: string, images: Array<{ label: string; path: string }>): Promise<Array<{ label: string; dataUrl: string }>> {
  const out: Array<{ label: string; dataUrl: string }> = [];
  for (const img of images) {
    try {
      const blob = new Blob([(await store.readBytes(packPath(projectId, img.path))) as BlobPart], { type: mimeOf(img.path) });
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
      });
      out.push({ label: img.label, dataUrl });
    } catch {
      /* 讀不到的圖略過 */
    }
  }
  return out;
}

// ---------- 使用者自己加的教學方針 ----------

export interface Overrides {
  /** 每個 session 的教學方針（key = sessionKey） */
  guidance?: Record<string, string>;
}

const overridesPath = (projectId: string) => joinPath(PROJECTS_DIR, projectId, "overrides.json");

export async function loadOverrides(store: FileStore, projectId: string): Promise<Overrides> {
  return (await tryReadJson<Overrides>(store, overridesPath(projectId))) ?? {};
}

export function saveSessionGuidance(store: FileStore, projectId: string, s: SessionRef, text: string): Promise<void> {
  // 排進寫入佇列（刪除專案時會等它，也會擋掉刪除後才到的寫入）；讀不出原檔就不寫，免得蓋掉其他節點的指引
  return enqueueSave(overridesPath(projectId), async () => {
    const o = (await readJsonIfExists<Overrides>(store, overridesPath(projectId))) ?? {};
    const guidance = { ...(o.guidance ?? {}) };
    const clean = text.trim().slice(0, 2000);
    if (clean) guidance[sessionKey(s)] = clean;
    else delete guidance[sessionKey(s)];
    await writeJson(store, overridesPath(projectId), { ...o, guidance });
  });
}
