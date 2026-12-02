/**
 * 官網（GitHub Pages，SPEC §17.1）：repo 的 site/ 是純靜態網站，推送時由 .github/workflows/pages.yml 發布。
 * 這裡檢查站內連結與圖片、下載按鈕、載入時不連第三方、沒有 email、授權註記、發布設定。
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { posix } from "node:path";
import { describe, expect, it } from "vitest";

const SITE = "site";
const BASE = "https://tcm-dr-hsieh.github.io/AI-Tutor-Maieutic/";
const REPO = "https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic";
const HEADER = ["SPDX-License-Identifier: GPL-3.0-only", "Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md"];

const all = existsSync(SITE) ? (readdirSync(SITE, { recursive: true }) as string[]).map((f) => f.replace(/\\/g, "/")).filter((f) => statSync(`${SITE}/${f}`).isFile()) : [];
const pages = all.filter((f) => f.endsWith(".html"));
const text = all.filter((f) => /\.(html|css|js)$/.test(f));
const read = (f: string) => readFileSync(`${SITE}/${f}`, "utf8").replace(/\r\n/g, "\n");

const tags = (html: string, name: string) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "gi"))].map((m) => m[0]);
/** 屬性值：雙引號、單引號、沒有引號都認 */
const VALUE = `(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`;
const attr = (tag: string, name: string) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*${VALUE}`, "i"));
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
};
const hasAttr = (tag: string, name: string) => new RegExp(`\\s${name}(\\s*=|[\\s>/])`, "i").test(tag);
const URL_ATTRS = ["href", "xlink:href", "src", "srcset", "poster", "data", "action", "formaction"];

/** 一個標籤裡所有網址屬性的值（srcset 拆開） */
function tagUrls(tag: string): string[] {
  const out: string[] = [];
  for (const m of tag.matchAll(new RegExp(`\\s(${URL_ATTRS.join("|")})\\s*=\\s*${VALUE}`, "gi"))) {
    const v = m[2] ?? m[3] ?? m[4];
    if (m[1].toLowerCase() === "srcset") out.push(...v.split(",").map((p) => p.trim().split(/\s+/)[0]).filter(Boolean));
    else out.push(v);
  }
  return out;
}

/** 頁面裡所有標籤的網址 */
const urls = (html: string) => [...html.matchAll(/<[a-z][\w:-]*\b[^>]*>/gi)].flatMap((m) => tagUrls(m[0]));
const ids = (html: string) => new Set([...html.matchAll(/\sid\s*=\s*["']?([^"'\s>]+)/g)].map((m) => m[1]));

/** 站內網址（相對路徑或本站的絕對網址）對應到 site/ 裡的檔案；站外的回傳 null */
function localFile(page: string, url: string): string | null {
  let path = url;
  if (path.startsWith(BASE)) path = posix.relative(posix.dirname(page), path.slice(BASE.length)) + (path.endsWith("/") ? "/" : "");
  else if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//")) return null;
  path = path.split("#")[0].split("?")[0];
  if (path === "") return null; // 只有 #錨點
  let file = posix.normalize(posix.join(posix.dirname(page), path));
  if (path.endsWith("/") || file === ".") file = posix.join(file, "index.html");
  return file;
}

describe("官網（SPEC §17.1）", () => {
  it("有首頁與隱私權政策頁，首頁連得到隱私權政策", () => {
    expect(pages).toContain("index.html");
    expect(pages).toContain("privacy/index.html");
    expect(urls(read("index.html"))).toContain("privacy/");
  });

  it("每一頁都有語言、viewport、標題、說明、favicon", () => {
    for (const p of pages) {
      const html = read(p);
      expect(html.split("\n")[0].toLowerCase(), p).toBe("<!doctype html>");
      expect(html, p).toMatch(/<html lang="zh-Hant-TW"/);
      expect(html, p).toMatch(/<meta name="viewport" content="width=device-width, initial-scale=1"/);
      expect(html, p).toMatch(/<title>[^<]+<\/title>/);
      expect(html, p).toMatch(/<meta name="description" content="[^"]+"/);
      expect(html, p).toMatch(/<link rel="icon"/);
    }
  });

  it("站內的連結與圖片都找得到檔案，錨點（頁內、跨頁）都有對應的 id", () => {
    const missing: string[] = [];
    for (const p of pages) {
      const html = read(p);
      for (const u of urls(html)) {
        const hash = u.includes("#") ? u.slice(u.indexOf("#") + 1) : "";
        const f = u.startsWith("#") ? p : localFile(p, u);
        if (f === null) continue;
        if (!all.includes(f)) missing.push(`${p}: ${u}`);
        else if (hash && f.endsWith(".html") && !ids(read(f)).has(hash)) missing.push(`${p}: ${u}`);
      }
      for (const t of tags(html, "meta")) {
        const prop = attr(t, "property") ?? attr(t, "name") ?? "";
        const content = attr(t, "content") ?? "";
        if (/image$/.test(prop) && !all.includes(localFile(p, content) ?? "")) missing.push(`${p}: ${prop} ${content}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("下載按鈕連到 Releases 的最新版頁面（出新版不用改網站），不直接連安裝檔", () => {
    const html = read("index.html");
    expect(urls(html)).toContain(`${REPO}/releases/latest`);
    const direct = pages.flatMap((p) => urls(read(p)).filter((u) => /\/releases\/download\/|\.exe$/i.test(u)));
    expect(direct).toEqual([]);
  });

  it("載入時不連第三方：除了 <a> 的連結與 canonical，每個標籤的網址都在站內；沒有 iframe、內嵌樣式、外部字型", () => {
    const external: string[] = [];
    for (const p of pages) {
      const html = read(p);
      for (const m of html.matchAll(/<([a-z][\w:-]*)\b[^>]*>/gi)) {
        const [tag, name] = [m[0], m[1].toLowerCase()];
        if (["iframe", "frame", "embed", "object", "style"].includes(name)) external.push(`${p}: ${tag}`);
        if (hasAttr(tag, "style")) external.push(`${p}: ${tag}`);
        if (name === "a" || (name === "link" && (attr(tag, "rel") ?? "").toLowerCase() === "canonical")) continue;
        for (const u of tagUrls(tag)) if (localFile(p, u) === null && !u.startsWith("#")) external.push(`${p}: ${u}`);
      }
    }
    for (const f of text.filter((f) => f.endsWith(".css"))) {
      if (/@import|https?:|url\(\s*["']?\/\//i.test(read(f))) external.push(f);
    }
    for (const f of text.filter((f) => f.endsWith(".js"))) {
      const abs = [...read(f).matchAll(/(?:https?:)?\/\/[\w.-]+\.[a-z]{2,}[^\s"'`]*/gi)].map((m) => m[0]);
      external.push(...abs.filter((u) => !u.startsWith("https://www.youtube-nocookie.com/embed/")).map((u) => `${f}: ${u}`));
    }
    for (const f of text) {
      if (/fonts\.googleapis|fonts\.gstatic|googletagmanager|google-analytics/i.test(read(f))) external.push(f);
    }
    expect(external).toEqual([]);
  });

  it("每一頁都有 CSP（在所有 link、script 前面）：每個來源只准 'self'、'none'；首頁的子框架只准 youtube-nocookie，其他頁不准子框架", () => {
    for (const p of pages) {
      const html = read(p);
      const meta = tags(html, "meta").find((t) => (attr(t, "http-equiv") ?? "").toLowerCase() === "content-security-policy");
      expect(meta, p).toBeDefined();
      const at = html.indexOf(meta!);
      for (const name of ["link", "script", "style", "img"]) {
        const first = html.search(new RegExp(`<${name}\\b`, "i"));
        if (first >= 0) expect(at, `${p}: CSP 要在 <${name}> 前面`).toBeLessThan(first);
      }
      const directives = new Map(
        (attr(meta!, "content") ?? "")
          .split(";")
          .map((d) => d.trim().split(/\s+/))
          .filter((d) => d[0])
          .map((d) => [d[0], d.slice(1)] as const),
      );
      expect([...directives.keys()].sort(), p).toEqual(["base-uri", "default-src", "form-action", "frame-src", "img-src", "object-src", "script-src", "style-src"]);
      for (const [name, sources] of directives) {
        const allowed = name === "frame-src" && p === "index.html" ? ["https://www.youtube-nocookie.com"] : ["'self'", "'none'"];
        expect(sources.length, `${p}: ${name}`).toBeGreaterThan(0);
        for (const s of sources) expect(allowed, `${p}: ${name} ${s}`).toContain(s);
      }
      expect(directives.get("default-src"), p).toEqual(["'self'"]);
      expect(directives.get("frame-src"), p).toEqual(p === "index.html" ? ["https://www.youtube-nocookie.com"] : ["'none'"]);
    }
  });

  it("YouTube 影片按了才載入，用 youtube-nocookie；沒有 JavaScript 時是連到 YouTube 的連結", () => {
    const js = read("assets/site.js");
    expect(js).toContain("https://www.youtube-nocookie.com/embed/");
    expect(js).not.toMatch(/www\.youtube\.com\/embed/);
    const videos = tags(read("index.html"), "a").filter((t) => hasAttr(t, "data-video"));
    expect(videos.length).toBe(2);
    // 影片都從頭播（2026-12-02 使用者：原本給的秒數是誤傳）：連結不帶 t=，也沒有 data-start
    for (const t of videos) {
      expect(attr(t, "href")).toMatch(/^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/);
      expect(attr(t, "data-video")).toMatch(/^[\w-]{11}$/);
      expect(hasAttr(t, "data-start"), t).toBe(false);
    }
  });

  it("安裝說明有 Edge 下載時「不常下載」的處理（保留 → 顯示更多 → 仍要保留），而且排在執行安裝檔之前", () => {
    const html = read("index.html");
    // 安裝步驟到下面「比對 SHA-256」的 <details> 為止（步驟裡有巢狀的 <ol>，不能找第一個 </ol>）
    const start = html.indexOf('<ol class="install">');
    const install = html.slice(start, html.indexOf("<details>", start));
    for (const word of ["Edge", "不常下載", "「保留」", "「顯示更多」", "「仍要保留」", "Chrome"]) expect(install, word).toContain(word);
    expect(install.indexOf("不常下載")).toBeLessThan(install.indexOf("執行安裝檔"));
    // 不說得太肯定：提示不是掃毒結果，也不保證檔案沒問題；保留前先確認來源，可以比對 SHA-256（另一個 AI 第三次審查 P3）
    const edge = install.slice(0, install.indexOf("執行安裝檔"));
    for (const word of ["下載按鈕", "Release", "SHA-256"]) expect(edge, word).toContain(word);
    expect(html).not.toContain("不是檔案有問題");
  });

  it("圖片都有替代文字（裝飾用的寫空字串）與寬高", () => {
    const bad: string[] = [];
    for (const p of pages) {
      for (const t of tags(read(p), "img")) {
        if (!hasAttr(t, "alt") || !attr(t, "width") || !attr(t, "height")) bad.push(`${p}: ${t}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("網站的檔案裡沒有 email（聯絡只用 GitHub Issues）", () => {
    const found = text.filter((f) => /[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(read(f)));
    expect(found).toEqual([]);
    expect(urls(read("privacy/index.html"))).toContain(`${REPO}/issues`);
  });

  it("隱私權政策寫到 SPEC §16.4、§17.1 列的項目", () => {
    const html = read("privacy/index.html");
    for (const word of ["不蒐集", "%APPDATA%", "%LOCALAPPDATA%", "io.github.tcmdrhsieh.aitutormaieutic", "認證管理員", "PubChem", "瀏覽器內建", "Online", "網路圖片", "WebView2", "讀取模型清單", "查詢句", "候選的片段", "對話紀錄、對話附件、白板", "範例聲音", "免費模型", "Google 雲端硬碟", "jsDelivr", "13 歲", "GitHub Pages", "最後更新"]) {
      expect(html, word).toContain(word);
    }
  });

  it("CSS、JS 開頭兩行、HTML 的 <!doctype html> 後兩行是授權註記", () => {
    const bad: string[] = [];
    for (const f of text) {
      const lines = read(f).split("\n");
      const ok = f.endsWith(".html")
        ? lines[1] === `<!-- ${HEADER[0]} -->` && lines[2] === `<!-- ${HEADER[1]} -->`
        : f.endsWith(".css")
          ? lines[0] === `/* ${HEADER[0]} */` && lines[1] === `/* ${HEADER[1]} */`
          : lines[0] === `// ${HEADER[0]}` && lines[1] === `// ${HEADER[1]}`;
      if (!ok) bad.push(f);
    }
    expect(text.length).toBeGreaterThanOrEqual(4);
    expect(bad).toEqual([]);
  });

  it("發布設定：推送到 main、改到 site/ 時，用 GitHub Actions 發布 site/", () => {
    const yml = readFileSync(".github/workflows/pages.yml", "utf8").replace(/\r\n/g, "\n");
    expect(yml).toMatch(/branches:\s*\[\s*main\s*\]/);
    expect(yml).toContain('"site/**"');
    expect(yml).toMatch(/workflow_dispatch:/);
    expect(yml).toMatch(/pages:\s*write/);
    expect(yml).toMatch(/id-token:\s*write/);
    expect(yml).toMatch(/environment:\n\s+name: github-pages\n/);
    expect(yml).toMatch(/uses: actions\/upload-pages-artifact@v\d+\n\s+with:\n\s+path: site\n/);
    expect(yml).toMatch(/uses: actions\/deploy-pages@v\d+/);
  });
});
