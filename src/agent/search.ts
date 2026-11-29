// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * AI 的搜尋工具（SPEC §12.8）：在讀取工具會回傳的文字上找關鍵字或正規表示式，
 * 所以結果的行號可以直接交給讀取工具的 start_line。
 *
 * - 關鍵字：不分大小寫與全形半形（兩邊都先 NFKC 正規化）；any = 任一個出現，all = 全部出現在同一行。
 * - 正規表示式：在背景執行緒執行，超過 2 秒就停（寫錯的式子不會卡住 App）。
 * - 排序：符合越多關鍵字的行越前面；分數相同時輪流取每份資料（前 30 處分散到不同資料）。
 * - 分頁：每批 30 處，page 看下一批。
 */
import { textLines } from "./paging";

export interface SearchDoc {
  /** 給 AI 看的資料名稱：檔案路徑與標題 */
  label: string;
  /** 讀取工具的呼叫（不含 start_line） */
  read?: string;
  lines: string[];
  /** 搜不到的資料（例如 PDF 沒有文字的頁）：結果最後註明，lines 是空的 */
  unsearchable?: string;
}

export interface SearchQuery {
  keywords: string[];
  match: "any" | "all";
  regex?: string;
}

/** 每批列幾處 */
export const MAX_HITS = 30;
/** 正規表示式最長幾個字 */
export const REGEX_MAX = 200;
/** 正規表示式最多跑多久 */
export const REGEX_TIMEOUT_MS = 2000;
/** 排序後最多記幾處（可以翻 20 批；總數照算） */
export const KEEP_HITS = 600;
/** 排序前最多收集幾處（避免很短的關鍵字在大量資料上用掉太多記憶體） */
const COLLECT_HITS = 20000;

export const normalizeForSearch = (s: string): string => s.normalize("NFKC").toLowerCase();

/** 工具參數 → 查詢；不合法時回傳錯誤訊息 */
export function parseSearchArgs(args: Record<string, unknown>): SearchQuery | string {
  const raw = args.keywords ?? args.keyword ?? args.query;
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  const keywords = [...new Set(list.map((k) => String(k ?? "").trim()).filter(Boolean))].slice(0, 10);
  const regex = typeof args.regex === "string" && args.regex.trim() ? args.regex.trim() : undefined;
  const match = args.match === "all" ? "all" : "any";
  if (regex) {
    if (regex.length > REGEX_MAX) return `錯誤：正規表示式太長（${regex.length} 字，上限 ${REGEX_MAX} 字）。請改用關鍵字或寫短一點。`;
    try {
      new RegExp(regex, "iu");
    } catch (e) {
      return `錯誤：正規表示式不合法：${(e as Error).message}`;
    }
    return { keywords: [], match, regex };
  }
  if (!keywords.length) return "錯誤：請給 keywords（一個或多個關鍵字）或 regex。";
  return { keywords, match };
}

/** 一行的分數：符合幾個關鍵字（正規表示式符合 = 1）；0 = 不符合 */
export function lineScorer(q: SearchQuery): (line: string) => number {
  if (q.regex) {
    const re = new RegExp(q.regex, "iu");
    return (line) => (re.test(line) || re.test(normalizeForSearch(line)) ? 1 : 0);
  }
  const ks = [...new Set(q.keywords.map(normalizeForSearch).filter(Boolean))];
  return (line) => {
    const n = normalizeForSearch(line);
    const hit = ks.filter((k) => n.includes(k)).length;
    return q.match === "all" ? (hit === ks.length ? hit : 0) : hit;
  };
}

export interface Found {
  /** [第幾份資料, 第幾行（0 起算）, 分數] */
  hits: Array<[number, number, number]>;
  /** 每份資料各有幾處 */
  perDoc: number[];
  total: number;
}

/** 找出所有符合的行（同步；正規表示式請用 runSearch 放到背景執行緒） */
export function findHits(docs: string[][], q: SearchQuery): Found {
  const score = lineScorer(q);
  const hits: Found["hits"] = [];
  const perDoc = docs.map(() => 0);
  let total = 0;
  docs.forEach((lines, d) => {
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      const s = score(line);
      if (!s) return;
      perDoc[d]++;
      total++;
      if (hits.length < COLLECT_HITS) hits.push([d, i, s]);
    });
  });
  return { hits, perDoc, total };
}

/**
 * 排序：分數高的在前；分數相同時，先輪流取每份資料的第 1 處、再取第 2 處……
 * （同一份資料裡依分數、行號排出名次），最多 KEEP_HITS 處。
 */
export function rankHits(hits: Found["hits"]): Found["hits"] {
  const byDoc = new Map<number, Found["hits"]>();
  for (const h of hits) byDoc.set(h[0], [...(byDoc.get(h[0]) ?? []), h]);
  const ranked: Array<{ h: Found["hits"][number]; r: number }> = [];
  for (const list of byDoc.values()) {
    list.sort((a, b) => b[2] - a[2] || a[1] - b[1]);
    list.forEach((h, r) => ranked.push({ h, r }));
  }
  ranked.sort((a, b) => b.h[2] - a.h[2] || a.r - b.r || a.h[0] - b.h[0] || a.h[1] - b.h[1]);
  return ranked.slice(0, KEEP_HITS).map((x) => x.h);
}

export class SearchTimeoutError extends Error {
  constructor() {
    super(`正規表示式跑超過 ${REGEX_TIMEOUT_MS / 1000} 秒，已經停止。請改用關鍵字，或寫簡單一點的式子（避免巢狀的 * 與 +）。`);
    this.name = "SearchTimeoutError";
  }
}

/** 搜尋：關鍵字直接找；正規表示式在背景執行緒找，超過 2 秒就停 */
export function runSearch(docs: SearchDoc[], q: SearchQuery): Promise<Found> {
  const lines = docs.map((d) => d.lines);
  if (!q.regex || typeof Worker === "undefined") return Promise.resolve().then(() => findHits(lines, q));
  return new Promise<Found>((resolve, reject) => {
    const worker = new Worker(new URL("./searchWorker.ts", import.meta.url), { type: "module" });
    const done = () => {
      clearTimeout(timer);
      worker.terminate();
    };
    const timer = setTimeout(() => {
      done();
      reject(new SearchTimeoutError());
    }, REGEX_TIMEOUT_MS);
    worker.onmessage = (e: MessageEvent<Found | { error: string }>) => {
      done();
      if ("error" in e.data) reject(new Error(e.data.error));
      else resolve(e.data);
    };
    worker.onerror = (e) => {
      done();
      reject(new Error(e.message || "搜尋失敗"));
    };
    worker.postMessage({ docs: lines, query: q });
  });
}

/** 太長的行：命中的行保留關鍵字附近，前後文只留開頭 */
function clip(line: string, q: SearchQuery, hit: boolean): string {
  const max = hit ? 200 : 100;
  const s = line.replace(/\t/g, " ");
  if (s.length <= max) return s;
  if (!hit) return `${s.slice(0, max)}…`;
  let at = 0;
  if (q.regex) {
    const m = new RegExp(q.regex, "iu").exec(s);
    at = m ? m.index : 0;
  } else {
    const low = s.toLowerCase();
    const idx = q.keywords.map((k) => low.indexOf(k.toLowerCase())).filter((i) => i >= 0);
    at = idx.length ? Math.min(...idx) : 0;
  }
  const from = Math.max(0, at - 60);
  return `${from > 0 ? "…" : ""}${s.slice(from, from + max)}${from + max < s.length ? "…" : ""}`;
}

function describe(q: SearchQuery): string {
  if (q.regex) return `正規表示式 /${q.regex}/`;
  const ks = q.keywords.map((k) => `「${k}」`);
  return ks.length > 1 ? `${ks.join(q.match === "all" ? "＋" : "或")}${q.match === "all" ? "（同一行全部出現）" : ""}` : ks[0];
}

/** 搜不到的資料（PDF 沒有文字的頁） */
function unsearchableNote(docs: SearchDoc[]): string[] {
  const notes = docs.map((d) => d.unsearchable).filter((x): x is string => !!x);
  return notes.length ? ["", `（下面這些頁沒有文字，可能是掃描頁，搜不到；需要時用 view 加上 page 看：${notes.join("；")}）`] : [];
}

/** 結果給 AI 看的文字：第 page 批（每批 MAX_HITS 處），每處附前後一行 */
export function formatResults(docs: SearchDoc[], found: Found, q: SearchQuery, page = 1): string {
  const what = describe(q);
  if (!found.total) {
    return [`搜尋${what}：沒有找到。可以換個說法、把同義詞一起放進 keywords（match: "any"），或改用比較短的關鍵字。`, ...unsearchableNote(docs)].join("\n");
  }
  const ranked = rankHits(found.hits);
  const pages = Math.max(1, Math.ceil(ranked.length / MAX_HITS));
  if (page > pages) return `搜尋${what}：找到 ${found.total} 處，只有 ${pages} 批（每批 ${MAX_HITS} 處），沒有第 ${page} 批。`;
  const from = (page - 1) * MAX_HITS;
  const shown = ranked.slice(from, from + MAX_HITS);
  const docCount = found.perDoc.filter((n) => n > 0).length;
  let head = `搜尋${what}：找到 ${found.total} 處，在 ${docCount} 份資料裡。`;
  if (found.total > MAX_HITS) {
    head += `這是第 ${page} 批（第 ${from + 1}–${from + shown.length} 處；符合越多關鍵字的排越前面，前面幾處盡量分散到不同資料）`;
    if (page < pages) head += `；下一批用 page=${page + 1}`;
    else if (found.total > ranked.length) head += `；只記了前 ${ranked.length} 處，要看其他的請加關鍵字或用 scope 縮小範圍`;
    head += "。";
  }
  const out: string[] = [head];
  if (docCount > 1) {
    const counts = found.perDoc
      .map((n, d) => ({ n, d }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n);
    const top = counts.slice(0, 10).map((x) => `${docs[x.d].label} ${x.n} 處`);
    const rest = counts.slice(10);
    out.push(`各份資料：${top.join("、")}${rest.length ? `；其他 ${rest.length} 份共 ${rest.reduce((s, x) => s + x.n, 0)} 處` : ""}`);
  }
  // 依資料分組（照資料的順序），同一份資料照行號；每處附前後一行，相鄰的合併
  const byDoc = new Map<number, number[]>();
  for (const [d, i] of [...shown].sort((a, b) => a[0] - b[0] || a[1] - b[1])) byDoc.set(d, [...(byDoc.get(d) ?? []), i]);
  for (const [d, rows] of byDoc) {
    const doc = docs[d];
    out.push("", `■ ${doc.label}${doc.read ? `｜讀更多：${doc.read} start_line=<行號>` : ""}`);
    const hitSet = new Set(rows);
    const windows: Array<[number, number]> = [];
    for (const r of rows) {
      const lo = Math.max(0, r - 1);
      const hi = Math.min(doc.lines.length - 1, r + 1);
      const last = windows[windows.length - 1];
      if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
      else windows.push([lo, hi]);
    }
    windows.forEach(([lo, hi], w) => {
      if (w > 0) out.push("  …");
      for (let i = lo; i <= hi; i++) {
        const line = doc.lines[i];
        const hit = hitSet.has(i);
        if (!hit && !line.trim()) continue;
        const text = clip(line, q, hit);
        out.push(doc.read ? `${hit ? ">" : " "} ${i + 1}│${text}` : `${hit ? ">" : " "} ${text}`);
      }
    });
  }
  out.push(...unsearchableNote(docs));
  return out.join("\n");
}

/** 一段文字變成搜尋用的資料 */
export function searchDoc(label: string, text: string, read?: string): SearchDoc {
  return { label, read, lines: textLines(text) };
}
