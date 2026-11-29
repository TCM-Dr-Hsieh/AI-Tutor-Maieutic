// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 學習包檢查器（TypeScript 版）。規則與訊息和 skills/ai-tutor-skill/scripts/validate_pack.py 一致；
 * 正式規則見 references/pack-format.md §9。
 *
 * 輸入是「學習包內的相對路徑 → 檔案內容」，所以匯入 zip 或資料夾時，寫入儲存之前就能先檢查。
 */
import {
  AUDIO_EXTS,
  FORMAT_NAME,
  FORMAT_VERSION,
  IMAGE_EXTS,
  KNOWN_LICENSES,
  LICENSE_RE,
  NODE_ID_RE,
  PACK_ID_RE,
  PROBLEM_ORIGINS,
  PROBLEM_TYPES,
  SEMVER_RE,
  SOURCE_KINDS,
  SUBJECT_PROFILES,
  VIDEO_EXTS,
  VIDEO_KINDS,
  iterLectures,
  type LectureRef,
} from "./types";
import { codeFenceMask, fencedBlocks, findImages, isExternal, parseSlides, resolveInside, splitFrontMatter, splitLines, textLength, unpairedDisplayMath } from "./markdown";
import {
  BAD_VIDEO_ID_WARNING,
  badVideoIds,
  canStopAtEnd,
  effectiveRange,
  EMBED_END_WARNING,
  EMBED_PLAYLIST_WARNING,
  EMBED_START_WARNING,
  END_MANUAL_WARNING,
  followingVideos,
  onlineStartStyle,
  START_MANUAL_WARNING,
  UNPLAYABLE_EMBED_WARNING,
  unplayableEmbed,
} from "./onlineVideo";
import { parseReaction } from "../chem/reaction";
import { SMILES_CHARS } from "../chem/smiles";

export type PackFiles = Map<string, Uint8Array>;

export interface Issue {
  level: "error" | "warning";
  path: string;
  message: string;
}

export interface PackStats {
  chapters: number;
  sections: number;
  lectures: number;
  problems: number;
  verified: number;
  videos: number;
  slides: number;
  audioSeconds: number;
  bytes: number;
}

export interface Report {
  ok: boolean;
  issues: Issue[];
  errors: Issue[];
  warnings: Issue[];
  stats: PackStats;
  pack: Record<string, unknown> | null;
}

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_PACK_BYTES = 500 * 1024 * 1024;
const COVER_RANGE_CJK: [number, number] = [400, 700];
const COVER_RANGE_WORDS: [number, number] = [300, 550];
const MIN_LECTURE_LEN = { overview: 300, intro: 150, section: 500 } as const;
const LANG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const HTML_TAG_RE = /<\/?(?:span|div|br|p|img|font|sup|sub|table|tr|td|th|a|center|small|strong|em|u|i|b)\b[^>]*>/i;
const INLINE_MATH_RE = /\$\$.*?\$\$|\$[^$\n]+\$/g;
const OPTION_RE = /^\s*[(（]?[A-H][)）.．、]\s*\S/gm;

const decoder = new TextDecoder("utf-8", { fatal: true });

const isStr = (v: unknown): v is string => typeof v === "string";
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const ext = (p: string): string => {
  const name = p.slice(p.lastIndexOf("/") + 1);
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : name.slice(i).toLowerCase();
};
const parentDir = (p: string): string => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

class Checker {
  issues: Issue[] = [];
  stats: PackStats = { chapters: 0, sections: 0, lectures: 0, problems: 0, verified: 0, videos: 0, slides: 0, audioSeconds: 0, bytes: 0 };
  private dirs = new Set<string>();

  constructor(private readonly files: PackFiles) {
    for (const path of files.keys()) {
      let d = parentDir(path);
      while (d) {
        this.dirs.add(d);
        d = parentDir(d);
      }
    }
  }

  error(path: string, message: string): void {
    this.issues.push({ level: "error", path: path || ".", message });
  }

  /**
   * 線上影片的起點、結束帶不帶得進去（和影片頁顯示的「實際範圍」相同：學習包沒填的部分用 YouTube 內嵌網址自己帶的）。
   * 規則與訊息見 onlineVideo.ts；和 validate_pack.py 的 _check_online_range 相同。
   */
  private checkOnlineRange(vjson: string, where: string, url: string, start: unknown, end: unknown): void {
    const style = onlineStartStyle(url);
    const packStart = isNum(start) && start > 0;
    const packEnd = isNum(end) && end > 0;
    if (packStart && !style) this.warn(vjson, `${where}：${START_MANUAL_WARNING}`);
    if (packEnd && !canStopAtEnd(style)) this.warn(vjson, `${where}：${END_MANUAL_WARNING}`);
    const bad = badVideoIds(url);
    if (bad.length) this.warn(vjson, `${where}：${BAD_VIDEO_ID_WARNING}${bad.join("、")}`);
    if (unplayableEmbed(url)) {
      this.warn(vjson, `${where}：${UNPLAYABLE_EMBED_WARNING}`);
      return;
    }
    // 學習包沒填、YouTube 內嵌網址自己帶的起點、結束：轉成一般網址時帶不進去的也要警告
    const range = effectiveRange(url, isNum(start) ? start : undefined, isNum(end) ? end : undefined);
    if (!packStart && range.start > 0 && !style) this.warn(vjson, `${where}：${EMBED_START_WARNING}`);
    if (!packEnd && range.end > 0 && !canStopAtEnd(style)) this.warn(vjson, `${where}：${EMBED_END_WARNING}`);
    if (followingVideos(url).length) this.warn(vjson, `${where}：${EMBED_PLAYLIST_WARNING}`);
  }

  warn(path: string, message: string): void {
    this.issues.push({ level: "warning", path: path || ".", message });
  }

  isFile(path: string): boolean {
    return this.files.has(path);
  }

  isDir(path: string): boolean {
    return this.dirs.has(path);
  }

  /** 資料夾裡的直接子項目名稱 */
  children(dir: string): string[] {
    const prefix = dir ? `${dir}/` : "";
    const names = new Set<string>();
    for (const path of this.files.keys()) {
      if (!path.startsWith(prefix)) continue;
      names.add(path.slice(prefix.length).split("/")[0]);
    }
    return [...names].sort();
  }

  text(path: string): string | null {
    const data = this.files.get(path);
    if (!data) return null;
    try {
      return decoder.decode(data);
    } catch {
      return null;
    }
  }

  loadMd(path: string, kind: string): { front: Record<string, unknown> | null; body: string } | null {
    if (!this.isFile(path)) {
      this.error(path, `缺少 ${kind}`);
      return null;
    }
    const text = this.text(path);
    if (text === null) {
      this.error(path, "不是 UTF-8 文字檔");
      return null;
    }
    const { front, body, error } = splitFrontMatter(text);
    if (error) this.error(path, error);
    return { front, body };
  }

  checkMarkdown(path: string, text: string): void {
    const lines = splitLines(text);
    const { mask, unclosed } = codeFenceMask(lines);
    if (unclosed) this.error(path, "``` 程式碼區塊沒有關閉");
    if (unpairedDisplayMath(text)) this.error(path, "$$ 不成對");
    for (const [alt, target] of findImages(text)) {
      const label = `圖片「${target}」`;
      if (isExternal(target)) {
        this.error(path, `${label}是網路圖片：請下載到 images/ 並記錄授權（App 要能離線使用）`);
        continue;
      }
      const p = resolveInside(parentDir(path), target);
      if (p === null) {
        this.error(path, `${label}跑出學習包`);
        continue;
      }
      const data = this.files.get(p);
      if (!data) {
        this.error(path, `${label}找不到`);
        continue;
      }
      if (!IMAGE_EXTS.includes(ext(p))) this.error(path, `${label}格式不支援（可用 ${IMAGE_EXTS.join("、")}）`);
      else if (data.byteLength > MAX_IMAGE_BYTES) this.warn(path, `${label}超過 2 MB，建議壓縮或縮小`);
      if (!alt.trim()) this.warn(path, `${label}沒有圖說`);
    }
    for (let i = 0; i < lines.length; i++) {
      if (mask[i]) continue;
      if (HTML_TAG_RE.test(lines[i].replace(INLINE_MATH_RE, ""))) {
        this.warn(path, `第 ${i + 1} 行用了 HTML 標籤，App 不會顯示（請改用 Markdown）`);
        break;
      }
    }
    // ```reaction 區塊的語法（docs/chem.md §1）；SMILES 畫不畫得出來由 check_chem.py 檢查
    for (const block of fencedBlocks(lines)) {
      if (block.lang !== "reaction") continue;
      for (const e of parseReaction(block.content.join("\n")).errors) this.warn(path, `第 ${block.firstLine + e.line - 1} 行（reaction 區塊）：${e.message}`);
    }
  }

  // -------------------------------------------------------------------------

  checkPackJson(pack: Record<string, unknown>): void {
    const P = "pack.json";
    if (pack.format !== FORMAT_NAME) this.error(P, `format 必須是 "${FORMAT_NAME}"`);
    if (pack.formatVersion !== FORMAT_VERSION || !isInt(pack.formatVersion)) this.error(P, `formatVersion 必須是 ${FORMAT_VERSION}（這個檢查器只支援格式 v${FORMAT_VERSION}）`);
    if (!isStr(pack.id) || !PACK_ID_RE.test(pack.id)) this.error(P, "id 必須符合 [a-z0-9][a-z0-9-]{0,63}");
    if (!isStr(pack.version) || !SEMVER_RE.test(pack.version)) this.error(P, "version 必須是語意化版本號，例如 1.0.0");
    for (const key of ["title", "audience"]) if (!nonEmpty(pack[key])) this.error(P, `${key} 必填`);
    if (!isStr(pack.language) || !LANG_RE.test(pack.language)) this.error(P, "language 必須是語言代碼，例如 zh-TW、en");
    if (!(SUBJECT_PROFILES as readonly unknown[]).includes(pack.subjectProfile)) this.error(P, `subjectProfile 必須是 ${SUBJECT_PROFILES.join("、")} 之一`);
    if (!isStr(pack.createdAt) || Number.isNaN(Date.parse(pack.createdAt)) || !/^\d{4}-\d{2}-\d{2}/.test(pack.createdAt)) {
      this.error(P, "createdAt 必須是 ISO 8601 時間，例如 2026-11-17T14:00:00+08:00");
    }
    const gen = obj(pack.generator);
    if (!gen || !nonEmpty(gen.name)) this.error(P, "generator 必須是物件，且有 name");

    if (!Array.isArray(pack.sources)) this.error(P, "sources 必須是陣列");
    else {
      if (!pack.sources.length) this.warn(P, "sources 是空的：請列出素材來源");
      pack.sources.forEach((s, i) => {
        const where = `sources[${i}]`;
        const so = obj(s);
        if (!so) {
          this.error(P, `${where} 必須是物件`);
          return;
        }
        if (!nonEmpty(so.title)) this.error(P, `${where}.title 必填`);
        if (!(SOURCE_KINDS as readonly unknown[]).includes(so.kind)) this.error(P, `${where}.kind 必須是 ${SOURCE_KINDS.join("、")} 之一`);
        if (!isStr(so.license) || !LICENSE_RE.test(so.license)) this.error(P, `${where}.license 必須是授權代碼（例如 user-provided、CC-BY-4.0）`);
      });
    }

    const ov = obj(pack.overview);
    if (!ov || !nonEmpty(ov.title)) this.error(P, "overview 必須是物件，且有 title");

    const chapters = pack.chapters;
    if (!Array.isArray(chapters) || !chapters.length) {
      this.error(P, "chapters 必須是陣列，且至少一章");
      return;
    }
    const seenCh = new Set<string>();
    chapters.forEach((chRaw, ci) => {
      const where = `chapters[${ci}]`;
      const ch = obj(chRaw);
      if (!ch) {
        this.error(P, `${where} 必須是物件`);
        return;
      }
      const cid = ch.id;
      if (!isStr(cid) || !NODE_ID_RE.test(cid)) this.error(P, `${where}.id 必須符合 [a-z0-9][a-z0-9-]{0,40}`);
      else if (cid === "overview" || cid === "images" || cid === "work")
        this.error(P, `${where}.id 不能用保留名稱「${cid}」${cid === "work" ? "（學習包根目錄的 work/ 是放中間產物的地方，打包時會略過）" : ""}`);
      else if (seenCh.has(cid)) this.error(P, `${where}.id「${cid}」重複`);
      else seenCh.add(cid);
      if (!nonEmpty(ch.title)) this.error(P, `${where}.title 必填`);
      if ("intro" in ch) {
        const intro = obj(ch.intro);
        if (!intro || !nonEmpty(intro.title)) this.error(P, `${where}.intro 必須是物件，且有 title（沒有章總論就省略這個欄位）`);
      }
      const sections = ch.sections;
      if (!Array.isArray(sections) || !sections.length) {
        this.error(P, `${where}.sections 必須是陣列，且至少一節`);
        return;
      }
      const seenSec = new Set<string>();
      sections.forEach((secRaw, si) => {
        const sw = `${where}.sections[${si}]`;
        const sec = obj(secRaw);
        if (!sec) {
          this.error(P, `${sw} 必須是物件`);
          return;
        }
        const sid = sec.id;
        if (!isStr(sid) || !NODE_ID_RE.test(sid)) this.error(P, `${sw}.id 必須符合 [a-z0-9][a-z0-9-]{0,40}`);
        else if (sid === "intro" || sid === "images") this.error(P, `${sw}.id 不能用保留名稱「${sid}」`);
        else if (seenSec.has(sid)) this.error(P, `${sw}.id「${sid}」重複`);
        else seenSec.add(sid);
        if (!nonEmpty(sec.title)) this.error(P, `${sw}.title 必填`);
        if ("number" in sec && !isStr(sec.number)) this.error(P, `${sw}.number 必須是字串`);
        const probs = "problems" in sec ? sec.problems : [];
        if (!Array.isArray(probs) || !probs.every(isStr)) {
          this.error(P, `${sw}.problems 必須是字串陣列`);
          return;
        }
        const seenP = new Set<string>();
        for (const pid of probs) {
          if (!NODE_ID_RE.test(pid)) this.error(P, `${sw}.problems：題目 id「${pid}」不合規則`);
          else if (seenP.has(pid)) this.error(P, `${sw}.problems：題目 id「${pid}」重複`);
          seenP.add(pid);
        }
      });
    });
  }

  checkProjectFiles(pack: Record<string, unknown>): void {
    const lang = isStr(pack.language) ? pack.language : "zh-TW";
    const cover = this.loadMd("cover.md", "封面 cover.md");
    if (cover) {
      this.checkMarkdown("cover.md", cover.body);
      const n = textLength(cover.body, lang);
      const [lo, hi] = /^(zh|ja|ko)/i.test(lang) ? COVER_RANGE_CJK : COVER_RANGE_WORDS;
      if (!cover.body.trim()) this.error("cover.md", "封面是空的");
      else if (n < lo || n > hi) this.warn("cover.md", `封面約 ${n} 字，建議 ${lo}～${hi}`);
    }
    const guidance = this.loadMd("guidance.md", "教學方針 guidance.md");
    if (guidance) {
      if (!guidance.body.trim()) this.error("guidance.md", "教學方針是空的");
      this.checkMarkdown("guidance.md", guidance.body);
    }
    if (!this.isFile("credits.md")) this.warn("credits.md", "缺少 credits.md（圖片與素材的來源、授權）");
    else this.checkMarkdown("credits.md", this.text("credits.md") ?? "");
  }

  checkLecture(lec: LectureRef, lang: string): void {
    const path = `${lec.dir}/lecture.md`;
    const loaded = this.loadMd(path, `lecture.md（${lec.nodePath}）`);
    if (!loaded) return;
    let front = loaded.front;
    if (front === null) {
      this.error(path, "缺少 front matter（title、objectives）");
      front = {};
    }
    if (!nonEmpty(front.title)) this.error(path, "front matter 缺少 title");
    const o = front.objectives;
    if (!Array.isArray(o) || !o.length || !o.every(nonEmpty)) this.error(path, "objectives 必須是非空的字串陣列（學習目標）");
    else if (o.length < 3 || o.length > 7) this.warn(path, `學習目標有 ${o.length} 條，建議 3～7 條`);
    if ("keywords" in front && !Array.isArray(front.keywords)) this.warn(path, "keywords 應該是陣列");
    if ("estimatedMinutes" in front && !isNum(front.estimatedMinutes)) this.warn(path, "estimatedMinutes 應該是數字");
    const n = textLength(loaded.body, lang);
    if (!loaded.body.trim()) this.error(path, "lecture 沒有內容");
    else if (n < MIN_LECTURE_LEN[lec.kind]) this.warn(path, `lecture 只有約 ${n} 字，內容可能太短（應為完整課程內容）`);
    this.checkMarkdown(path, loaded.body);
  }

  checkProblem(pdir: string): boolean {
    if (!this.isDir(pdir)) {
      this.error(pdir, "題目資料夾不存在");
      return false;
    }
    const qpath = `${pdir}/question.md`;
    const q = this.loadMd(qpath, "question.md");
    if (q) {
      const front = q.front ?? {};
      if (!q.front || !Object.keys(q.front).length) this.error(qpath, "缺少 front matter");
      if (!nonEmpty(front.title)) this.error(qpath, "缺少 title");
      const ptype = front.type;
      if (!(PROBLEM_TYPES as readonly unknown[]).includes(ptype)) this.error(qpath, `type 必須是 ${PROBLEM_TYPES.join("、")} 之一`);
      const d = front.difficulty;
      if (!isInt(d) || d < 1 || d > 5) this.error(qpath, "difficulty 必須是 1～5 的整數");
      const origin = front.origin;
      if (!(PROBLEM_ORIGINS as readonly unknown[]).includes(origin)) this.error(qpath, `origin 必須是 ${PROBLEM_ORIGINS.join("、")} 之一`);
      if (!nonEmpty(front.source)) this.error(qpath, "缺少 source（出處）");
      const lic = front.license;
      if (!isStr(lic) || !LICENSE_RE.test(lic)) this.error(qpath, "缺少 license 或格式不對（例如 ai-authored、user-provided、CC-BY-4.0）");
      else {
        if (lic === "unknown") this.warn(qpath, "license 是 unknown：請確認來源授權");
        if (origin === "ai-authored" && lic !== "ai-authored") this.warn(qpath, "origin 是 ai-authored，license 應該也是 ai-authored");
        if (!(KNOWN_LICENSES as readonly string[]).includes(lic) && !/^(?:LicenseRef-|CC|MIT|Apache|GPL|LGPL|BSD|MPL|Unlicense)/.test(lic)) {
          this.warn(qpath, `license「${lic}」不是常見的授權代碼`);
        }
      }
      if ("tags" in front && !Array.isArray(front.tags)) this.warn(qpath, "tags 應該是陣列");
      if (!q.body.trim()) this.error(qpath, "題目沒有內容");
      else if ((ptype === "single-choice" || ptype === "multiple-choice") && (q.body.match(OPTION_RE) ?? []).length < 2) {
        this.warn(qpath, "選擇題找不到選項（每個選項一行，例如「(A) …」）");
      }
      this.checkMarkdown(qpath, q.body);
    }

    const apath = `${pdir}/answer.md`;
    let verified = false;
    const a = this.loadMd(apath, "answer.md");
    if (a) {
      const front = a.front ?? {};
      const ans = front.answer;
      const okAns = nonEmpty(ans) || isNum(ans) || (Array.isArray(ans) && ans.length > 0 && ans.every((x) => nonEmpty(x) || isNum(x)));
      if (!okAns) this.error(apath, "缺少 answer（最終答案）");
      const v = front.verified;
      if (typeof v !== "boolean") this.error(apath, "verified 必須是 true 或 false（是否已獨立驗證）");
      else if (!v) {
        const note = front.verifyNote;
        this.warn(apath, `答案尚未驗證（verified: false）${note ? `：${String(note)}` : ""}`);
      }
      verified = v === true;
      for (const key of ["verifyNote", "guidance"]) {
        if (key in front && front[key] !== null && !isStr(front[key])) this.warn(apath, `${key} 應該是文字`);
      }
      if ("answerSmiles" in front) {
        const sm = front.answerSmiles;
        const list = Array.isArray(sm) ? sm : [sm];
        if (!list.length || !list.every(nonEmpty)) this.error(apath, "answerSmiles 必須是非空字串或字串陣列（SMILES）");
        else for (const s of list as string[]) if (!SMILES_CHARS.test(s.trim())) this.error(apath, `answerSmiles「${s}」不是 SMILES 的寫法`);
      }
      if (a.body.trim().length < 30) this.warn(apath, "詳解太短");
      this.checkMarkdown(apath, a.body);
    }
    return verified;
  }

  checkVideo(lec: LectureRef): void {
    const vdir = `${lec.dir}/video`;
    if (!this.isDir(vdir)) return;
    const vjson = `${vdir}/video.json`;
    if (!this.isFile(vjson)) {
      this.error(vjson, "video/ 資料夾裡缺少 video.json");
      return;
    }
    let data: unknown;
    try {
      data = JSON.parse(this.text(vjson) ?? "");
    } catch (e) {
      this.error(vjson, `不是合法的 JSON：${(e as Error).message}`);
      return;
    }
    const items = obj(data)?.items;
    if (!Array.isArray(items) || !items.length) {
      this.error(vjson, "items 必須是非空陣列");
      return;
    }
    this.stats.videos += 1;
    items.forEach((raw, i) => {
      const where = `items[${i}]`;
      const it = obj(raw);
      if (!it || !(VIDEO_KINDS as readonly unknown[]).includes(it.kind)) {
        this.error(vjson, `${where}.kind 必須是 ${VIDEO_KINDS.join("、")} 之一`);
        return;
      }
      if (it.kind === "online") {
        const urlOk = isStr(it.url) && /^https?:\/\/\S+$/.test(it.url);
        if (!urlOk) this.error(vjson, `${where}.url 必須是 http(s) 網址`);
        for (const k of ["start", "end"]) {
          if (k in it && (!isNum(it[k]) || (it[k] as number) < 0)) this.error(vjson, `${where}.${k} 必須是 ≥ 0 的秒數`);
        }
        if (isNum(it.start) && isNum(it.end) && it.end <= it.start) this.error(vjson, `${where}.end 必須大於 start`);
        if (urlOk) this.checkOnlineRange(vjson, where, it.url as string, it.start, it.end);
      } else if (it.kind === "file") {
        const p = this.videoPath(vdir, it.path, vjson, `${where}.path`);
        if (p && !VIDEO_EXTS.includes(ext(p))) this.error(vjson, `${where}.path 格式不支援（可用 ${VIDEO_EXTS.join("、")}）`);
        if ("subtitles" in it) {
          const s = this.videoPath(vdir, it.subtitles, vjson, `${where}.subtitles`);
          if (s && ext(s) !== ".vtt") this.error(vjson, `${where}.subtitles 必須是 .vtt`);
        }
      } else {
        this.checkSlides(vdir, it, vjson, where);
      }
    });
  }

  videoPath(vdir: string, value: unknown, vjson: string, where: string): string | null {
    if (!nonEmpty(value)) {
      this.error(vjson, `${where} 必填`);
      return null;
    }
    const p = resolveInside(vdir, value);
    if (p === null) {
      this.error(vjson, `${where} 跑出學習包`);
      return null;
    }
    if (!this.isFile(p)) {
      this.error(vjson, `${where}：找不到 ${value}`);
      return null;
    }
    return p;
  }

  checkSlides(vdir: string, it: Record<string, unknown>, vjson: string, where: string): void {
    const spath = this.videoPath(vdir, "slides" in it ? it.slides : "slides.md", vjson, `${where}.slides`);
    if (!spath) return;
    const text = this.text(spath) ?? "";
    const { body, error } = splitFrontMatter(text);
    if (error) this.error(spath, error);
    const { slides } = parseSlides(text);
    if (!slides.length) {
      this.error(spath, "沒有任何投影片");
      return;
    }
    this.stats.slides += slides.length;
    this.checkMarkdown(spath, body);
    for (const s of slides) {
      if (!s.narration) this.warn(spath, `第 ${s.index} 頁沒有旁白`);
      else if (/\$|\\[a-zA-Z]|\*\*|https?:\/\/|!\[/.test(s.narration)) {
        this.warn(spath, `第 ${s.index} 頁的旁白有 LaTeX、Markdown 或網址（旁白要寫成唸得出來的文字）`);
      }
    }
    const tname = "timing" in it ? it.timing : "timing.json";
    const tpath = nonEmpty(tname) ? resolveInside(vdir, tname) : null;
    if (tpath === null || !this.isFile(tpath)) {
      this.warn(vjson, `${where}：沒有 ${String(tname)}（App 會改用系統語音朗讀旁白）`);
      return;
    }
    let timing: unknown;
    try {
      timing = JSON.parse(this.text(tpath) ?? "");
    } catch (e) {
      this.error(tpath, `不是合法的 JSON：${(e as Error).message}`);
      return;
    }
    const tslides = obj(timing)?.slides;
    if (!Array.isArray(tslides)) {
      this.error(tpath, "slides 必須是陣列");
      return;
    }
    if (tslides.length !== slides.length) this.error(tpath, `timing 有 ${tslides.length} 頁，投影片有 ${slides.length} 頁（請重新執行 tts.py）`);
    tslides.forEach((raw, idx) => {
      const i = idx + 1;
      const t = obj(raw);
      if (!t || !isNum(t.duration) || t.duration <= 0) {
        this.error(tpath, `第 ${i} 頁的 duration 必須是正數`);
        return;
      }
      this.stats.audioSeconds += t.duration;
      const audio = t.audio;
      if (audio === null || audio === undefined) return;
      const ap = isStr(audio) ? resolveInside(parentDir(tpath), audio) : null;
      if (ap === null || !this.isFile(ap)) this.error(tpath, `第 ${i} 頁的音檔找不到：${String(audio)}`);
      else if (!AUDIO_EXTS.includes(ext(ap))) this.error(tpath, `第 ${i} 頁的音檔格式不支援：${String(audio)}`);
    });
  }

  checkLayout(pack: Record<string, unknown>): void {
    const chapters = (Array.isArray(pack.chapters) ? pack.chapters : []).map(obj).filter((c): c is Record<string, unknown> => !!c && isStr(c.id));
    const allowedRoot = new Set(["pack.json", "cover.md", "guidance.md", "credits.md", "images", "overview", ...chapters.map((c) => c.id as string)]);
    for (const name of this.children("")) {
      if (name.startsWith(".")) this.warn(name, "隱藏檔不應放進學習包");
      else if (name === "work") this.warn(name, "工作資料夾 work/ 不應放在學習包裡");
      else if (!allowedRoot.has(name)) this.warn(name, "pack.json 沒有列出這個項目");
    }
    const lectureItems = new Set(["lecture.md", "images", "video"]);
    for (const c of chapters) {
      const cdir = c.id as string;
      if (!this.isDir(cdir)) continue;
      const sections = (Array.isArray(c.sections) ? c.sections : []).map(obj).filter((s): s is Record<string, unknown> => !!s && isStr(s.id));
      const secIds = new Set(sections.map((s) => s.id as string));
      const hasIntro = !!obj(c.intro);
      for (const name of this.children(cdir)) {
        if (name === "intro" && hasIntro) continue;
        if (!secIds.has(name)) {
          this.warn(`${cdir}/${name}`, `pack.json 沒有列出這個項目${name === "intro" ? "（有 intro/ 資料夾，但 pack.json 沒有 intro）" : ""}`);
        }
      }
      for (const s of sections) {
        const sdir = `${cdir}/${s.id as string}`;
        if (!this.isDir(sdir)) continue;
        const listed = new Set((Array.isArray(s.problems) ? s.problems : []).filter(isStr));
        for (const name of this.children(sdir)) {
          if (!lectureItems.has(name) && name !== "problems") this.warn(`${sdir}/${name}`, "lecture 資料夾裡不應有這個項目");
        }
        if (this.isDir(`${sdir}/problems`)) {
          for (const name of this.children(`${sdir}/problems`)) {
            if (!listed.has(name)) this.warn(`${sdir}/problems/${name}`, "pack.json 的 problems 沒有列出這一題");
          }
        }
      }
    }
  }
}

export function validatePack(files: PackFiles): Report {
  const c = new Checker(files);
  let pack: Record<string, unknown> | null = null;
  const finish = (): Report => {
    const errors = c.issues.filter((i) => i.level === "error");
    return { ok: errors.length === 0, issues: c.issues, errors, warnings: c.issues.filter((i) => i.level === "warning"), stats: c.stats, pack };
  };
  if (!c.isFile("pack.json")) {
    c.error("pack.json", "找不到 pack.json");
    return finish();
  }
  try {
    const parsed = JSON.parse(c.text("pack.json") ?? "");
    pack = obj(parsed);
    if (!pack) {
      c.error("pack.json", "最外層必須是物件");
      return finish();
    }
  } catch (e) {
    c.error("pack.json", `不是合法的 JSON：${(e as Error).message}`);
    return finish();
  }
  c.checkPackJson(pack);
  c.checkProjectFiles(pack);
  const lang = isStr(pack.language) ? pack.language : "zh-TW";
  const anyProblems = (Array.isArray(pack.chapters) ? pack.chapters : []).some((ch) =>
    (Array.isArray(obj(ch)?.sections) ? (obj(ch)!.sections as unknown[]) : []).some((s) => Array.isArray(obj(s)?.problems) && (obj(s)!.problems as unknown[]).length > 0),
  );
  for (const lec of iterLectures(pack)) {
    c.stats.lectures += 1;
    if (lec.kind === "section") c.stats.sections += 1;
    c.checkLecture(lec, lang);
    c.checkVideo(lec);
    if (lec.kind !== "section") continue;
    const n = lec.problems.length;
    if (anyProblems) {
      if (n === 0) c.warn(lec.dir, "這一節沒有經典題目（其他節有）");
      else if (n < 4 || n > 10) c.warn(lec.dir, `這一節有 ${n} 題，建議 4～10 題`);
    }
    for (const pid of lec.problems) {
      c.stats.problems += 1;
      if (c.checkProblem(`${lec.dir}/problems/${pid}`)) c.stats.verified += 1;
    }
  }
  c.stats.chapters = (Array.isArray(pack.chapters) ? pack.chapters : []).filter((ch) => !!obj(ch)).length;
  c.checkLayout(pack);
  let total = 0;
  for (const d of files.values()) total += d.byteLength;
  c.stats.bytes = total;
  if (total > MAX_PACK_BYTES) c.warn(".", `學習包有 ${Math.round(total / 1024 / 1024)} MB，超過 500 MB`);
  return finish();
}
