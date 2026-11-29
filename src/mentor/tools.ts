// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 學習總導師的工具（SPEC §12.5）：程式算好的統計（專案清單、進度、評分）、使用教學、學習者畫像。
 * 讀各專案的講義與各刷用虛擬檔案系統（list、read、search、view，SPEC §12.8）；
 * 白板工具（edit_whiteboard、draw_figure、view_figure、calculate）由 agent 迴圈提供。
 *
 * 結果只在這一輪有效：下一輪的對話紀錄只留回覆與動作摘要，不會越積越多。
 */
import type { ToolDef } from "../agent/openrouter";
import type { ToolOutcome } from "../agent/tools";
import type { FileStore } from "../storage/fs";
import { capText, loadAllProjects, loadProjectData, progressText, projectsOverview, scoresText, type ProjectData } from "./data";
import { guideSection, type GuideSection } from "./guide";
import { loadAllQuick, QUICK_ID_PREFIX, quickOverview, quickProgressText, quickScoresText, type QuickChapterData } from "../quick/mentorData";
import { PROFILE_LIMIT, readProfile, writeProfile } from "./store";

export interface ProfileUpdate {
  mode: "append" | "summarize";
  /** append：追加的內容；summarize：整理後的全文 */
  text: string;
  before: number;
  after: number;
}

export interface MentorEnv {
  store: FileStore;
  guide: GuideSection[];
  /** 每次工具結果的字數上限（設定） */
  limit: number;
  now?: Date;
  /** 寫入學習者畫像後通知畫面 */
  onProfile?(u: ProfileUpdate): void;
  /** 寫入學習者畫像前的檢查：已經停止（⏹、撤回同意、對話已關閉）時丟出錯誤，不寫入 */
  guard?(): void;
}

const fn = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): ToolDef => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

const PROJECT_ID = { type: "string", description: "專案 id（list_projects 或【專案概況】裡的 id）；快速學習的章節是 quick/<章節 id>" };

export const MENTOR_TOOL_DEFS: ToolDef[] = [
  fn("list_projects", "列出所有專案與整體進度（已開始、已完成的 session 數、評分次數、最近活動），以及快速學習的章節（id 是 quick/<章節 id>）。"),
  fn(
    "get_progress",
    "某個專案各節點的完成狀態與最近分數，以及各章摘要。回傳的節點代碼用在對話的連結；各節點的講義與各刷在虛擬檔案系統的 /projects/<專案 id>/course/<節點>/ 與 /projects/<專案 id>/attempts/<節點>/。快速學習的章節（project_id 是 quick/<章節 id>）回傳各筆記的狀態、學習目標與檔案位置（/quick/<章節名>/）。",
    { project_id: PROJECT_ID },
    ["project_id"],
  ),
  fn(
    "get_scores",
    "評分紀錄，以及程式算好的統計：同一個 session 的進步（分數變化與間隔天數）、各章最近分數、學習習慣（用了哪些功能、求助次數的變化、自己寫的比例）、每週學習時間。不給 project_id 時列出所有專案。",
    {
      project_id: PROJECT_ID,
      node: { type: "string", description: "選填：只看某個節點，例如 notes:ch01/s01、problem:ch01/s01/p01、ch01（整章）；快速學習是筆記 id" },
      since: { type: "string", description: "選填：只看這一天之後，YYYY-MM-DD" },
    },
  ),
  fn("read_guide", "讀內建的使用教學（App 怎麼用）。不給 section 時回傳目錄。", { section: { type: "string", description: "章號或章名，例如 5 或「紅筆」" } }),
  fn(
    "update_profile",
    `寫入學習者畫像（跨對話保留）。append：追加幾行新的觀察（穩定的強弱項、學習習慣、學生定的計畫）；summarize：整理成精簡的新版全文（取代舊版）。畫像超過 ${PROFILE_LIMIT} 字時必須先 summarize。學生自己改過的內容要保留、以學生的版本為準。可以記暱稱、年齡；不記本名、學校、電話、email 等個人資料。`,
    {
      mode: { type: "string", enum: ["append", "summarize"] },
      text: { type: "string", description: "append：要追加的 Markdown（幾行條列）；summarize：整理後的全文" },
    },
    ["mode", "text"],
  ),
];

const PERSONAL = /[\w.+-]+@[\w-]+\.[\w.]+|\b09\d{2}[-\s]?\d{3}[-\s]?\d{3}\b|\b0\d{1,2}[-\s]?\d{6,8}\b/;

export function mentorTools(env: MentorEnv): { defs: ToolDef[]; run(name: string, args: Record<string, unknown>): Promise<ToolOutcome> } {
  // 這一輪內讀過的專案資料（同一輪多次查詢不重讀）
  const cache = new Map<string, Promise<ProjectData>>();
  const project = (id: unknown) => {
    const key = String(id ?? "").trim();
    if (!key) throw new Error("缺少 project_id");
    let p = cache.get(key);
    if (!p) {
      p = loadProjectData(env.store, key).catch(() => {
        throw new Error(`找不到專案「${key}」，請用 list_projects 查專案 id`);
      });
      cache.set(key, p);
    }
    return p;
  };
  // 這一輪內讀過的快速學習（同一輪多次查詢不重讀）
  let quickCache: Promise<QuickChapterData[]> | null = null;
  const quickAll = () => (quickCache ??= loadAllQuick(env.store));
  const quickChapter = async (id: unknown) => {
    const key = String(id ?? "").trim().slice(QUICK_ID_PREFIX.length);
    const c = (await quickAll()).find((x) => x.id === key);
    if (!c) throw new Error(`找不到快速學習的章節「${String(id)}」，請用 list_projects 查 id`);
    return c;
  };
  const isQuick = (id: unknown) => String(id ?? "").trim().startsWith(QUICK_ID_PREFIX);
  const ok = (content: string, summary: string): ToolOutcome => ({ ok: true, content: capText(content, env.limit), summary });
  const run = async (name: string, args: Record<string, unknown>): Promise<ToolOutcome> => {
    try {
      switch (name) {
        case "list_projects":
          return ok(`${projectsOverview(await loadAllProjects(env.store), env.now)}\n\n${quickOverview(await quickAll())}`, "讀取專案清單");
        case "get_progress": {
          if (isQuick(args.project_id)) {
            const c = await quickChapter(args.project_id);
            return ok(quickProgressText(c), `讀取快速學習「${c.name}」的進度`);
          }
          const d = await project(args.project_id);
          return ok(progressText(d), `讀取「${d.pack.title}」的進度`);
        }
        case "get_scores": {
          const filter = { node: args.node ? String(args.node) : undefined, since: args.since ? String(args.since) : undefined };
          if (isQuick(args.project_id)) {
            const c = await quickChapter(args.project_id);
            return ok(quickScoresText(c, filter), `讀取快速學習「${c.name}」的評分紀錄`);
          }
          if (args.project_id) {
            const d = await project(args.project_id);
            return ok(scoresText(d, filter), `讀取「${d.pack.title}」的評分紀錄`);
          }
          const all = await loadAllProjects(env.store);
          const quick = (await quickAll()).filter((c) => c.records.length);
          const parts = [...all.map((d) => scoresText(d, filter)), ...quick.map((c) => quickScoresText(c, { since: filter.since }))];
          return ok(parts.length ? parts.join("\n\n---\n\n") : "目前沒有任何專案。", "讀取所有專案的評分紀錄");
        }
        case "read_guide":
          return ok(guideSection(env.guide, String(args.section ?? "")), `讀取使用教學${args.section ? `「${String(args.section)}」` : "目錄"}`);
        case "update_profile":
          return await updateProfile(env, String(args.mode ?? ""), String(args.text ?? ""));
        default:
          return { ok: false, content: `錯誤：沒有這個工具：${name}`, summary: `未知工具 ${name}` };
      }
    } catch (e) {
      // 已經停止：往外丟，讓這一輪結束（不要當成一般的工具錯誤交給 AI 重試）
      if ((e as Error).name === "AbortError") throw e;
      return { ok: false, content: `錯誤：${(e as Error).message}`, summary: `${name} 失敗` };
    }
  };
  return { defs: MENTOR_TOOL_DEFS, run };
}

async function updateProfile(env: MentorEnv, mode: string, raw: string): Promise<ToolOutcome> {
  const text = raw.trim();
  if (mode !== "append" && mode !== "summarize") return { ok: false, content: "錯誤：mode 只能是 append 或 summarize", summary: "update_profile 參數錯誤" };
  if (!text) return { ok: false, content: "錯誤：text 不可為空", summary: "update_profile 參數錯誤" };
  if (PERSONAL.test(text)) return { ok: false, content: "錯誤：學習者畫像不記電話、email 等個人資料，請拿掉後再寫。", summary: "拒絕：含個人資料" };
  const current = (await readProfile(env.store)).trim();
  if (mode === "append") {
    const next = current ? `${current}\n${text}` : text;
    if (next.length > PROFILE_LIMIT) {
      return {
        ok: false,
        content: `錯誤：學習者畫像加上這段會有 ${next.length} 字，超過 ${PROFILE_LIMIT} 字上限。請改用 summarize，把目前的畫像（見【學習者畫像】）和這次的新觀察整理成精簡的新版全文；學生自己改過的內容要保留。`,
        summary: "畫像太長，需要先整理",
      };
    }
    env.guard?.();
    await writeProfile(env.store, next);
    env.onProfile?.({ mode, text, before: current.length, after: next.length });
    return { ok: true, content: `已寫入學習者畫像（現在 ${next.length} 字）。`, summary: "更新學習者畫像" };
  }
  if (text.length > PROFILE_LIMIT) return { ok: false, content: `錯誤：整理後還有 ${text.length} 字，請精簡到 ${PROFILE_LIMIT} 字以內。`, summary: "畫像整理得不夠精簡" };
  env.guard?.();
  await writeProfile(env.store, text);
  env.onProfile?.({ mode, text, before: current.length, after: text.length });
  return { ok: true, content: `已把學習者畫像整理成新版（${current.length} → ${text.length} 字）。`, summary: "整理學習者畫像" };
}
