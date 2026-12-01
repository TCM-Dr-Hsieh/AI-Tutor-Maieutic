// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 匯出 PDF（SPEC §14.3）：在主視窗裡建一個列印版面（#print-root），列印時只顯示它（@media print），
 * 桌面版用 WebView2 直接存成 PDF；做不到時（或瀏覽器開發模式）改開系統列印視窗。
 *
 * 版面：封面（專案名、匯出時間、範圍）→ 目錄 → 每一刷從新的一頁開始（頁首：麵包屑、刷名、日期、最近分數）；
 * 完整版在每一刷後面附 AI 對話與評分。頁碼由 WebView2 印在頁尾。
 */
import { escapeHtml, hydrate, renderMarkdown } from "../lib/markdown";
import type { PackJson } from "../pack/types";
import type { CollectedAttempt } from "./run";
import { applyRedPen, printHtml } from "./redPen";
import { onlineOpen, rangeText, type VideoRef } from "../figure/video";
import { posterFrame } from "../figure/videoFrames";
import { parseInteractiveRef, previewPathOf } from "../interactive/paths";
import { isAnimatedFigure, stillFigureSvg } from "../figure/animate";
import { figureNarration } from "../narration/control";
import { captionText } from "../narration/render";

export interface PrintOptions {
  pack: Pick<PackJson, "title">;
  items: CollectedAttempt[];
  full: boolean;
  scope: string;
}

const MODE_NAME: Record<string, string> = { hint: "提示", step: "寫一步", reveal: "看詳解", teach: "教我下一段", feynman: "挑毛病", assess: "評分", review: "紅筆批改", quiz: "考考我" };

function attemptHeader(it: CollectedAttempt): string {
  if (it.boardOnly) return `<header class="pr-head"><div class="pr-crumbs">${it.unit.crumbs.map(escapeHtml).join(" › ")}</div><h2>${escapeHtml(it.meta.name)}</h2></header>`;
  const latest = it.records[it.records.length - 1];
  const date = new Date(it.attempt.updatedAt || it.meta.createdAt).toLocaleString();
  return `<header class="pr-head">
    <div class="pr-crumbs">${it.unit.crumbs.map(escapeHtml).join(" › ")}</div>
    <h2>${escapeHtml(it.meta.name)}</h2>
    <div class="pr-meta">建立 ${escapeHtml(new Date(it.meta.createdAt).toLocaleDateString())}　·　最後修改 ${escapeHtml(date)}　·　${latest ? `最近評分 <b>${latest.score}／10</b>` : "尚未評分"}</div>
  </header>`;
}

/** images：附件 id → 圖片網址（完整版的對話裡直接顯示圖片；文件只列檔名） */
function chatHtml(it: CollectedAttempt, images: Map<string, string>): string {
  if (!it.attempt.chat.length) return "";
  const rows = it.attempt.chat
    .map((m) => {
      if (m.assessment) return `<div class="pr-msg pr-ai"><b>📝 評分</b>：${m.assessment.score}／10</div>`;
      const who =
        m.role === "user" ? `🧑 學生${m.quiz ? "（口試回答）" : m.mode && MODE_NAME[m.mode] ? `（${MODE_NAME[m.mode]}）` : ""}` : m.quiz ? "🙋 口試官" : "🤖 AI 家教";
      const att = (m.attachments ?? [])
        .map((a) => {
          const url = images.get(a.id);
          const label = escapeHtml(a.sketch ? "手寫草稿" : a.name);
          return url ? `<figure class="pr-attach"><img src="${url}" alt="${label}"><figcaption>${label}</figcaption></figure>` : `<div class="pr-attach-doc">📎 ${label}</div>`;
        })
        .join("");
      return `<div class="pr-msg ${m.role === "user" ? "pr-user" : "pr-ai"}"><div class="pr-who">${who}</div><div class="md">${renderMarkdown(m.text)}</div>${att}</div>`;
    })
    .join("");
  return `<section class="pr-chat"><h3>AI 對話</h3>${rows}</section>`;
}

function recordsHtml(it: CollectedAttempt): string {
  if (!it.records.length) return "";
  const cards = it.records
    .map((r) => {
      const rows = r.breakdown
        .map((b) => `<tr><th>${escapeHtml(b.label)}</th><td>${b.score}／${b.max}</td><td>${escapeHtml(b.note ?? "")}</td></tr>`)
        .join("");
      const list = (t: string, xs: string[]) => (xs.length ? `<p><b>${t}</b></p><ul>${xs.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>` : "");
      return `<div class="pr-assess"><div class="pr-score">${r.score}<small>／10</small>　<span>${escapeHtml(new Date(r.time).toLocaleString())}</span></div><table>${rows}</table>${list("做得好的地方", r.strengths)}${list("待加強", r.weaknesses)}${list("下一步建議", r.suggestions)}</div>`;
    })
    .join("");
  return `<section class="pr-records"><h3>學習成效分析</h3>${cards}</section>`;
}

/**
 * 白板上的影片（SPEC §9.2）：PDF 不能播放，換成截圖、範圍、檔名（線上影片列網址）。截不到圖時只列文字。
 */
async function printVideos(root: HTMLElement, items: CollectedAttempt[]): Promise<void> {
  for (const [i, it] of items.entries()) {
    for (const slot of root.querySelectorAll<HTMLElement>(`#pr-${i} .wb-video-slot`)) {
      let ref: VideoRef;
      try {
        ref = JSON.parse(slot.dataset.video ?? "") as VideoRef;
      } catch {
        continue;
      }
      const range = rangeText(ref.start, ref.end);
      const name = ref.caption.trim() || (ref.online ? "線上影片" : (ref.src.split("/").pop() ?? "影片"));
      let shot: string | null = null;
      let missing = false;
      if (!ref.online && it.media) {
        if (await it.media.exists(ref.src).catch(() => false)) {
          const m = await it.media.url(ref.src).catch(() => null);
          try {
            shot = m ? await posterFrame(m.url, ref.start) : null;
          } finally {
            m?.release();
          }
        } else missing = true;
      }
      const where = ref.online ? onlineOpen(ref).url : `檔案：${ref.src.split("/").pop()}${missing ? "（影片檔不見了）" : ""}`;
      const box = document.createElement("span");
      box.className = "pr-video";
      box.innerHTML = `${shot ? `<img src="${shot}" alt="">` : ""}<span class="pr-video-cap">🎬 ${escapeHtml(name)}${range ? `（${escapeHtml(range)}）` : ""}<br><small>${escapeHtml(where)}</small></span>`;
      slot.replaceWith(box);
    }
  }
}

/**
 * 白板裡的互動網頁（SPEC §9.3）：PDF 不能操作，換成預覽圖（沒有時只寫圖說）與「請在 App 裡開啟」。
 * 預覽圖用 <img> 顯示（不執行 SVG 裡的程式、不載入外面的東西）
 */
async function printInteractive(root: HTMLElement, items: CollectedAttempt[]): Promise<void> {
  for (const [i, it] of items.entries()) {
    for (const slot of root.querySelectorAll<HTMLElement>(`#pr-${i} .wb-interactive-slot`)) {
      const ref = parseInteractiveRef(slot.dataset.target ?? "");
      const caption = slot.dataset.caption ?? "互動模擬";
      let svg: string | null = null;
      const pre = ref ? previewPathOf(ref.path) : null;
      if (pre && it.media?.bytes && (await it.media.exists(pre).catch(() => false))) {
        try {
          const text = new TextDecoder().decode(await it.media.bytes(pre));
          if (/<svg[\s>]/i.test(text)) svg = text;
        } catch {
          svg = null;
        }
      }
      const box = document.createElement("span");
      box.className = "pr-video";
      const img = svg ? `<img src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}" alt="">` : "";
      box.innerHTML = `${img}<span class="pr-video-cap">🧪 ${escapeHtml(caption)}<br><small>互動模擬：請在 App 裡開啟</small></span>`;
      slot.replaceWith(box);
    }
  }
}

/** 建立列印版面，回傳根元素與清理函式（釋放圖檔網址、移除元素）。 */
export async function buildPrintRoot(o: PrintOptions): Promise<{ root: HTMLElement; dispose(): void }> {
  document.getElementById("print-root")?.remove();
  const urls: string[] = [];
  const root = document.createElement("div");
  root.id = "print-root";
  // 完整版：先讀對話附件裡的圖片
  const chatImages = new Map<string, string>();
  if (o.full) {
    for (const it of o.items) {
      for (const a of it.attempt.chat.flatMap((m) => m.attachments ?? [])) {
        if (a.kind !== "image" || !it.readFile) continue;
        try {
          const bytes = await it.readFile(a.path);
          const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: a.mime }));
          urls.push(url);
          chatImages.set(a.id, url);
        } catch {
          /* 圖不見了：只列檔名 */
        }
      }
    }
  }
  const toc = o.items.map((it, i) => `<li><a href="#pr-${i}">${escapeHtml([...it.unit.crumbs, it.meta.name].join(" › "))}</a></li>`).join("");
  const sections = o.items
    .map((it, i) => {
      const resolve = (path: string) => {
        const raw = it.attempt.figures[path];
        if (!raw) return undefined;
        // 動畫（SPEC §11.3）：紙上不會動，改成四個時間點並排，下面註明「請在 App 或 Obsidian 觀看」
        const svg = isAnimatedFigure(raw) ? stillFigureSvg(raw, { note: true }) : raw;
        const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        urls.push(url);
        return url;
      };
      // 紅筆直接顯示紅色，旁註列在白板後面
      const rp = applyRedPen(it.attempt.markdown, it.attempt.annotations, "print");
      const board = it.attempt.markdown.trim() ? withNarrationScripts(printHtml(renderMarkdown(rp.markdown, resolve)), it.attempt.figures) : `<p class="pr-empty">（白板是空的）</p>`;
      const notes = rp.notes.length
        ? `<section class="pr-rp-notes"><h3>🖍 紅筆批改</h3><ol>${rp.notes.map((x) => `<li value="${x.n}">${escapeHtml(x.text.replace(/^🖍 /, ""))}</li>`).join("")}</ol></section>`
        : "";
      return `<article class="pr-attempt" id="pr-${i}">${attemptHeader(it)}<div class="md pr-board">${board}</div>${notes}${o.full && !it.boardOnly ? recordsHtml(it) + chatHtml(it, chatImages) : ""}</article>`;
    })
    .join("");
  root.innerHTML = `<section class="pr-cover">
      <div class="pr-brand">AI-Tutor-Maieutic</div>
      <h1>${escapeHtml(o.pack.title)}</h1>
      <p>${escapeHtml(o.scope)}　·　${o.full ? "完整版" : "精簡版"}</p>
      <p>匯出時間：${escapeHtml(new Date().toLocaleString())}　·　共 ${o.items.length} 刷</p>
    </section>
    <section class="pr-toc"><h2>目錄</h2><ol>${toc}</ol></section>
    ${sections}`;
  // 版面放在畫面外：延遲載入的圖片永遠不會載入，改成立即載入
  root.querySelectorAll("img").forEach((img) => img.setAttribute("loading", "eager"));
  document.body.appendChild(root);
  await hydrate(root);
  await printVideos(root, o.items);
  await printInteractive(root, o.items);
  // 等圖片與字型都好了再列印（每張最多等 10 秒，壞掉的圖不會卡住整個匯出）
  const wait = <T,>(p: Promise<T>) => Promise.race([p.catch(() => undefined), new Promise((r) => setTimeout(r, 10_000))]);
  await Promise.all([...root.querySelectorAll("img")].map((img) => wait(img.decode())));
  await wait(document.fonts?.ready ?? Promise.resolve());
  return {
    root,
    dispose() {
      root.remove();
      urls.forEach((u) => URL.revokeObjectURL(u));
    },
  };
}

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * 列印成 PDF。桌面版：path 給了就直接存檔（WebView2 PrintToPdf），失敗時改開系統列印視窗。
 * 回傳 "saved"（已存檔）或 "dialog"（開了列印視窗，請使用者選「另存為 PDF」）。
 */
export async function printToPdf(title: string, path: string | null): Promise<"saved" | "dialog"> {
  document.documentElement.classList.add("printing");
  try {
    if (isTauri() && path) {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("print_to_pdf", { path, title });
        return "saved";
      } catch (e) {
        console.warn("PrintToPdf 失敗，改用系統列印", e);
      }
    }
    window.print();
    return "dialog";
  } finally {
    document.documentElement.classList.remove("printing");
  }
}

/** PDF：有旁白的動畫（SPEC §11.6），四格圖下面附旁白稿（一行一句，對話加角色名） */
export function withNarrationScripts(html: string, figures: Record<string, string>): string {
  if (!Object.values(figures).some((svg) => figureNarration(svg))) return html;
  const box = document.createElement("div");
  box.innerHTML = html;
  for (const img of Array.from(box.querySelectorAll<HTMLImageElement>("img[data-path]"))) {
    const n = figureNarration(figures[img.getAttribute("data-path") ?? ""]);
    if (!n) continue;
    const script = document.createElement("div");
    script.className = "pr-narration";
    script.innerHTML = `<b>🔊 旁白</b><ul>${n.lines.map((l) => `<li>${escapeHtml(captionText(l))}</li>`).join("")}</ul>`;
    img.after(script);
  }
  return box.innerHTML;
}
