/**
 * 一刷 → Markdown 檔案（SPEC §14.2）。不需要瀏覽器：畫圖的部分由呼叫端提供（ExportRenderer）。
 *
 * - 白板上的圖檔 figures/x.svg → images/x.png（原始 SVG 放 images/_source/x.svg，含可重新編輯的資料）
 * - ```mermaid、```smiles、```reaction 區塊 → images/block-N.png，原始碼存在 images/_source/block-N.<語言>，
 *   並在圖片後面用 HTML 註解註明（原始碼常含「-->」，不能直接放進 HTML 註解）
 * - 數學式、化學方程式保留 $...$ 原文
 * - PNG 畫不出來時（例如圖裡有網頁元素），改用 SVG
 */
import { FIGURE_LINE_RE, stripFigureMeta } from "../figure/svgFile";
import type { AssessmentRecord } from "../session/analytics";
import type { ChatMessage } from "../session/types";

export interface ExportRenderer {
  /** SVG → PNG；畫不出來回傳 null */
  svgToPng(svg: string): Promise<Uint8Array | null>;
  /** 程式碼區塊 → SVG；畫不出來回傳 null */
  blockSvg(lang: "mermaid" | "smiles" | "reaction", code: string): Promise<string | null>;
}

export interface ExportFile {
  path: string;
  data: Uint8Array | string;
}

const BLOCK_LABEL: Record<string, string> = { mermaid: "工具圖", smiles: "結構式", reaction: "反應式" };
const FENCE_RE = /^(\s*)(`{3,}|~{3,})\s*([\w-]*)\s*$/;

/** 白板的 Markdown → 匯出的 note.md 與圖檔。 */
export async function transformNote(markdown: string, figures: Record<string, string>, r: ExportRenderer): Promise<{ text: string; files: ExportFile[] }> {
  const files: ExportFile[] = [];
  const out: string[] = [];
  const lines = markdown.split("\n");
  let block = 0;
  const done = new Map<string, string>();

  const addImage = async (base: string, svg: string): Promise<string> => {
    const png = await r.svgToPng(svg);
    if (png) {
      files.push({ path: `images/${base}.png`, data: png });
      return `images/${base}.png`;
    }
    files.push({ path: `images/${base}.svg`, data: svg });
    return `images/${base}.svg`;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fig = FIGURE_LINE_RE.exec(line);
    if (fig) {
      const [, caption, path] = fig;
      const svg = figures[path];
      if (!svg) {
        out.push(line);
        continue;
      }
      const base = path.replace(/^figures\//, "").replace(/\.svg$/i, "");
      let target = done.get(path);
      if (!target) {
        target = await addImage(base, stripFigureMeta(svg));
        files.push({ path: `images/_source/${base}.svg`, data: svg });
        done.set(path, target);
      }
      out.push(`![${caption}](${target})`);
      continue;
    }
    const fence = FENCE_RE.exec(line);
    const lang = fence?.[3].toLowerCase();
    if (fence && (lang === "mermaid" || lang === "smiles" || lang === "reaction")) {
      // 找結尾
      let j = i + 1;
      while (j < lines.length && !(lines[j].trim().startsWith(fence[2]) && !lines[j].trim().slice(fence[2].length).trim())) j++;
      if (j >= lines.length) {
        out.push(line);
        continue;
      }
      const code = lines.slice(i + 1, j).join("\n");
      block++;
      const base = `block-${block}`;
      const svg = await r.blockSvg(lang, code);
      files.push({ path: `images/_source/${base}.${lang}`, data: code });
      if (svg) {
        const target = await addImage(base, svg);
        out.push(`![${BLOCK_LABEL[lang]}](${target})`, `<!-- ${BLOCK_LABEL[lang]}的原始碼：images/_source/${base}.${lang} -->`);
      } else {
        // 畫不出來：保留原始碼區塊
        out.push(...lines.slice(i, j + 1));
      }
      i = j;
      continue;
    }
    out.push(line);
  }
  return { text: out.join("\n"), files };
}

const MODE_NAME: Record<string, string> = {
  chat: "提問",
  hint: "提示",
  step: "寫一步",
  reveal: "看詳解",
  teach: "教我下一段",
  feynman: "挑毛病",
  assess: "評分",
  review: "紅筆批改",
  quiz: "考考我",
};

/**
 * 相對路徑 → Markdown 連結網址：每一段各自編碼（encodeURI 不會編碼 # 和 ?，
 * 「Homework #1.txt」的 #1.txt 會被當成頁內錨點）。encodeURIComponent 也不編碼括號，
 * 但連結網址遇到不成對的 ) 就結束（「1) Homework.txt」會被截成 appendix/1），所以括號另外編碼。
 */
export function linkPath(rel: string): string {
  return rel
    .split("/")
    .map((seg) => encodeURIComponent(seg).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29")))
    .join("/");
}

/**
 * 檔名當成連結文字：會改變行內格式的字元都用反斜線跳脫（CommonMark 允許跳脫任何 ASCII 標點）。
 * 方括號不跳脫連結會斷；* _ ~ 會變成強調或刪除線；` 會變成程式碼；$ 會被當成數學式；< > & 會被當成 HTML。
 */
function escapeLinkText(text: string): string {
  return text.replace(/[\\[\]`*_~$<>&]/g, (c) => `\\${c}`);
}

/** 完整版：這一刷的 AI 對話。links：附件 id → appendix/ 裡的相對路徑 */
export function chatMarkdown(title: string, chat: ChatMessage[], links: Map<string, string> = new Map()): string {
  const parts = [`# ${title}：AI 對話`, ""];
  if (!chat.length) parts.push("（沒有對話）");
  for (const m of chat) {
    const time = new Date(m.time).toLocaleString();
    if (m.role === "user") {
      parts.push(`## 🧑 學生${m.quiz ? "（口試回答）" : m.mode && m.mode !== "chat" ? `（${MODE_NAME[m.mode] ?? m.mode}）` : ""}　${time}`, "", m.text, "");
      for (const a of m.attachments ?? []) {
        const href = links.get(a.id);
        const label = escapeLinkText(a.sketch ? `手寫草稿（${a.name}）` : a.name);
        parts.push(href ? (a.kind === "image" ? `![${label}](${linkPath(href)})` : `📎 [${label}](${linkPath(href)})`) : `📎 ${label}（檔案不見了）`, "");
      }
    }
    else if (m.quiz) parts.push(`## 🙋 口試官　${time}`, "", m.text, "");
    else if (m.assessment) parts.push(`## 📝 評分　${time}`, "", `${m.assessment.score}／10（詳見 analysis.md）`, "");
    else parts.push(`## 🤖 AI 家教　${time}`, "", m.text, "");
  }
  return parts.join("\n");
}

/** 完整版：這一刷的評分紀錄。 */
export function analysisMarkdown(title: string, records: AssessmentRecord[]): string {
  const parts = [`# ${title}：學習成效分析`, ""];
  if (!records.length) return [...parts, "（還沒有評分）", ""].join("\n");
  for (const r of records) {
    parts.push(`## ${new Date(r.time).toLocaleString()}：${r.score}／10`, "", "| 項目 | 分數 | 判斷 | 說明 |", "|---|---|---|---|");
    for (const b of r.breakdown) parts.push(`| ${b.label} | ${b.score}／${b.max} | ${b.by === "program" ? "程式" : "AI"} | ${(b.note ?? "").replace(/\|/g, "／")}${b.lines?.length ? `（第 ${b.lines.join("、")} 行）` : ""} |`);
    const list = (t: string, xs: string[]) => (xs.length ? [`**${t}**`, "", ...xs.map((x) => `- ${x}`), ""] : []);
    parts.push("", ...list("做得好的地方", r.strengths), ...list("待加強", r.weaknesses), ...list("下一步建議", r.suggestions), `模型：${r.model}`, "");
  }
  return parts.join("\n");
}
