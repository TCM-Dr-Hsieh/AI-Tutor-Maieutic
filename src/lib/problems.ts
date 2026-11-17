/**
 * 題目來源：
 * 1. example/<科目>/<題目資料夾>/question.md、answer.md、images/*（隨程式打包）
 * 2. 玩家匯入的題目（存在 IndexedDB）
 *
 * 玩家只看得到 question；agent 同時看得到 question 與 answer。
 */
import { get, set } from "idb-keyval";
import { parseFrontMatter } from "./frontMatter";

export interface Problem {
  id: string;
  origin: "example" | "imported";
  subject: string;
  title: string;
  meta: Record<string, string>;
  question: string;
  answer: string;
  answerMeta: Record<string, string>;
  /** 題目中的相對路徑（例如 images/fig6.png）→ 可顯示的 URL */
  assets: Record<string, string>;
}

export const SUBJECT_LABEL: Record<string, string> = {
  math: "數學",
  science: "自然",
  imported: "匯入的題目",
};

const exampleMd = import.meta.glob("/example/**/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const exampleAssets = import.meta.glob("/example/**/*.{png,jpg,jpeg,gif,webp,svg}", {
  query: "?url",
  import: "default",
  eager: true,
}) as Record<string, string>;

export function loadExampleProblems(): Problem[] {
  const dirs = new Map<string, { question?: string; answer?: string }>();
  for (const [path, text] of Object.entries(exampleMd)) {
    const m = /^\/example\/(.+)\/(question|answer)\.md$/.exec(path);
    if (!m) continue;
    const entry = dirs.get(m[1]) ?? {};
    entry[m[2] as "question" | "answer"] = text;
    dirs.set(m[1], entry);
  }
  const out: Problem[] = [];
  for (const [dir, files] of dirs) {
    if (!files.question) continue;
    const q = parseFrontMatter(files.question);
    const a = parseFrontMatter(files.answer ?? "");
    const assets: Record<string, string> = {};
    const prefix = `/example/${dir}/`;
    for (const [p, url] of Object.entries(exampleAssets)) {
      if (p.startsWith(prefix)) assets[p.slice(prefix.length)] = url;
    }
    const subject = q.meta.subject || dir.split("/")[0];
    out.push({
      id: `example/${dir}`,
      origin: "example",
      subject,
      title: q.meta.title || dir.split("/").pop() || dir,
      meta: q.meta,
      question: q.body,
      answer: a.body,
      answerMeta: a.meta,
      assets,
    });
  }
  return out.sort((x, y) => x.id.localeCompare(y.id));
}

// ---- 匯入的題目 ----
interface StoredProblem {
  id: string;
  questionRaw: string;
  answerRaw: string;
  files: Record<string, Blob>;
  importedAt: string;
}

const IMPORTED_KEY = "problems.imported.v1";

export async function loadImportedProblems(): Promise<Problem[]> {
  const list = ((await get(IMPORTED_KEY)) as StoredProblem[] | undefined) ?? [];
  return list.map(toProblem);
}

function toProblem(s: StoredProblem): Problem {
  const q = parseFrontMatter(s.questionRaw);
  const a = parseFrontMatter(s.answerRaw);
  const urls: Record<string, string> = {};
  for (const [path, blob] of Object.entries(s.files)) urls[path] = URL.createObjectURL(blob);
  const assets = assetAliases(urls);
  return {
    id: s.id,
    origin: "imported",
    subject: q.meta.subject || "imported",
    title: q.meta.title || firstLine(q.body) || "匯入的題目",
    meta: q.meta,
    question: q.body,
    answer: a.body,
    answerMeta: a.meta,
    assets,
  };
}

function firstLine(s: string): string {
  return s.split("\n").find((l) => l.trim())?.replace(/[#*$]/g, "").trim().slice(0, 24) ?? "";
}

export async function saveImportedProblem(input: { questionRaw: string; answerRaw: string; files: Record<string, Blob> }): Promise<Problem> {
  const list = ((await get(IMPORTED_KEY)) as StoredProblem[] | undefined) ?? [];
  const stored: StoredProblem = {
    id: `imported/${Date.now().toString(36)}`,
    questionRaw: input.questionRaw,
    answerRaw: input.answerRaw,
    files: input.files,
    importedAt: new Date().toISOString(),
  };
  list.push(stored);
  await set(IMPORTED_KEY, list);
  return toProblem(stored);
}

export async function deleteImportedProblem(id: string): Promise<void> {
  const list = ((await get(IMPORTED_KEY)) as StoredProblem[] | undefined) ?? [];
  await set(
    IMPORTED_KEY,
    list.filter((p) => p.id !== id),
  );
}

/**
 * 從使用者選的檔案（可以是整個資料夾）組出題目：
 * 需要 question.md（或任一個 .md 當題目），answer.md 可有可無，其餘圖片依相對路徑保存。
 */
export function filesToProblemInput(files: File[]): { questionRaw: string; answerRaw: string; files: Record<string, Blob> } | Promise<{ questionRaw: string; answerRaw: string; files: Record<string, Blob> }> {
  return (async () => {
    const rel = (f: File) => {
      const p = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      const parts = p.split("/");
      return parts.length > 1 ? parts.slice(1).join("/") : p; // 去掉最外層資料夾名稱
    };
    const mds = files.filter((f) => f.name.toLowerCase().endsWith(".md"));
    const q = mds.find((f) => f.name.toLowerCase() === "question.md") ?? mds.find((f) => f.name.toLowerCase() !== "answer.md");
    const a = mds.find((f) => f.name.toLowerCase() === "answer.md");
    if (!q) throw new Error("找不到題目檔（question.md）");
    const blobs: Record<string, Blob> = {};
    for (const f of files) {
      if (/\.(png|jpe?g|gif|webp|svg)$/i.test(f.name)) blobs[rel(f)] = f;
    }
    return { questionRaw: await q.text(), answerRaw: a ? await a.text() : "", files: blobs };
  })();
}

/** 題目圖片轉成 data URL（送給多模態模型用）。 */
export async function assetToDataUrl(url: string): Promise<string> {
  const res = await fetch(url);
  const blob = await res.blob();
  return blobToDataUrl(blob);
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** 找出 Markdown 中引用的圖片路徑（支援 `![說明](路徑 "標題")` 與 `![說明](<路徑>)`）。 */
export function imagePaths(markdown: string): string[] {
  const out: string[] = [];
  for (const m of markdown.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g)) out.push(m[1] ?? m[2]);
  return out;
}

/**
 * 查題目圖片：路徑原樣找不到時，再用解碼（%20 → 空格）與編碼後的寫法找。
 * 題目卡（Markdown 渲染）和送給 AI 家教的附圖都用這個，兩邊結果一致。
 */
export function findAsset(assets: Record<string, string>, path: string): string | undefined {
  if (assets[path]) return assets[path];
  let decoded = path;
  try {
    decoded = decodeURI(path);
  } catch {
    /* 不是合法的編碼，照原樣 */
  }
  return assets[decoded] ?? assets[encodeURI(decoded)];
}

/**
 * 題目圖片的對照表：除了原本的相對路徑，也登記「檔名」與「images/檔名」，
 * 這樣選多個檔案匯入（沒有資料夾結構）時，題目寫 images/fig1.png 也找得到。
 */
export function assetAliases(files: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { ...files };
  for (const [path, url] of Object.entries(files)) {
    const base = path.split("/").pop()!;
    if (!(base in out)) out[base] = url;
    if (!(`images/${base}` in out)) out[`images/${base}`] = url;
  }
  return out;
}
