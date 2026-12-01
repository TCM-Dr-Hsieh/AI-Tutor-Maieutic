// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 把互動網頁組成可以放進隔離 iframe（srcdoc）或匯出的完整網頁（SPEC §9.3）：
 * 先用 DOMParser 解析（不執行任何程式），在 <head> 最前面依序加上 CSP、`wb` 的樣式、import map（用到的內附套件）、`wb` 小模組。
 */
import { INTERACTIVE_LIB_IDS, LIB_DEPENDS, LIB_SPECIFIERS, type InteractiveLibId } from "./libIds";
import { interactiveRuntime, type RuntimeBoot } from "./runtime";

/** 網頁大小的上限（含預覽圖；SPEC §9.3） */
export const MAX_INTERACTIVE_BYTES = 10 * 1024 * 1024;

/**
 * 禁止一切連網（SPEC §9.3）：程式只能是網頁自己寫的和 App 給的套件（data 網址）；
 * 圖、字型、聲音只能是 data、blob。data、blob 的 fetch 不連網，可以用（three 讀 data 網址的材質）。
 * - 網頁自己的 <script> 組網頁時帶上這一次的 nonce；`script-src-elem` 不給 'unsafe-inline'，所以 `javascript:` 網址
 *   （子框架的、連結的）不能跑——Rust 那一層看不到這種導覽，藏在 MutationObserver 看不到的地方也一樣擋下（子 agent 第 3 次複查）。
 * - 事件屬性（onclick="…"）是 `script-src-attr`，照樣可以用；eval 看 `script-src`（有些套件用得到）。
 */
export function interactiveCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}' 'unsafe-eval' data: blob:`,
    `script-src-elem 'nonce-${nonce}' data: blob:`,
    "script-src-attr 'unsafe-inline'",
    "style-src 'unsafe-inline' data:",
    "img-src data: blob:",
    "font-src data:",
    "media-src data: blob:",
    "worker-src blob:",
    "connect-src data: blob:",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}

/** 這一次組網頁的 nonce（隨機 18 個位元組） */
function newNonce(): string {
  const b = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...b));
}

/** 網頁的預設樣式：直接有 App 的樣子（顏色、字級照 App 傳進來的 --wb-* 變數） */
export const WB_CSS = `
:root {
  --wb-bg: #ffffff; --wb-panel: #ffffff; --wb-ink: #1f2937; --wb-muted: #6b7280; --wb-line: #e2e6ee;
  --wb-accent: #2b67cc; --wb-accent-hover: #2558ad; --wb-accent-soft: #e6eefb; --wb-accent-ink: #183970;
  --wb-danger: #c2410c; --wb-ok: #047857; --wb-font-scale: 1; --wb-radius: 8px;
  --wb-sans: "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif;
  color-scheme: light;
}
html { background: var(--wb-bg); color: var(--wb-ink); font-family: var(--wb-sans); font-size: calc(15px * var(--wb-font-scale)); line-height: 1.55; }
body { margin: 0; padding: 12px 14px; }
h1, h2, h3 { line-height: 1.3; margin: 0.4em 0 0.5em; }
h1 { font-size: 1.35em; } h2 { font-size: 1.2em; } h3 { font-size: 1.05em; }
p { margin: 0.4em 0; }
button, .wb-button { font: inherit; padding: 0.35em 0.9em; border-radius: var(--wb-radius); border: 1px solid var(--wb-line); background: var(--wb-panel); color: var(--wb-ink); cursor: pointer; }
button:hover, .wb-button:hover { border-color: var(--wb-accent); color: var(--wb-accent-ink); }
button:disabled { opacity: 0.5; cursor: default; }
.wb-primary { background: var(--wb-accent); border-color: var(--wb-accent); color: #fff; }
.wb-primary:hover { background: var(--wb-accent-hover); color: #fff; }
input, select, textarea { font: inherit; color: var(--wb-ink); }
input[type="number"], input[type="text"], select, textarea { padding: 0.25em 0.5em; border: 1px solid var(--wb-line); border-radius: var(--wb-radius); background: var(--wb-panel); }
input[type="range"], input[type="checkbox"], input[type="radio"] { accent-color: var(--wb-accent); }
table { border-collapse: collapse; margin: 0.5em 0; }
th, td { border: 1px solid var(--wb-line); padding: 0.3em 0.6em; text-align: left; }
th { background: var(--wb-accent-soft); }
canvas, svg, img { max-width: 100%; }
.wb-panel { display: flex; flex-wrap: wrap; gap: 10px 18px; align-items: center; margin: 8px 0; padding: 10px 12px; border: 1px solid var(--wb-line); border-radius: var(--wb-radius); background: var(--wb-panel); }
.wb-panel.wb-column { flex-direction: column; align-items: stretch; }
.wb-panel-title { flex-basis: 100%; font-weight: 600; color: var(--wb-accent-ink); }
.wb-slider { display: inline-grid; grid-template-columns: auto minmax(120px, 1fr) auto; align-items: center; gap: 8px; min-width: 240px; }
.wb-slider-label, .wb-readout-label { color: var(--wb-muted); }
.wb-slider-value, .wb-readout-value { font-variant-numeric: tabular-nums; min-width: 4.5em; font-weight: 600; }
.wb-readout { display: inline-flex; gap: 8px; align-items: baseline; }
.wb-sketch { margin: 8px 0; }
.wb-sketch canvas { display: block; border: 1px solid var(--wb-line); border-radius: var(--wb-radius); background: var(--wb-panel); cursor: crosshair; }
`;

/** App 的顏色與字級（CSS 變數）→ 網頁的 --wb-*（白板、閱讀模式、大視窗載入時讀一次） */
export function appTheme(root: HTMLElement = document.documentElement): Record<string, string> {
  const cs = getComputedStyle(root);
  const out: Record<string, string> = {};
  const map: Record<string, string> = {
    bg: "bg",
    panel: "panel",
    ink: "ink",
    muted: "muted",
    line: "line",
    accent: "accent",
    "accent-hover": "accent-hover",
    "accent-soft": "accent-soft",
    "accent-ink": "accent-ink",
    danger: "danger",
    ok: "ok",
    "font-scale": "font-scale",
    sans: "sans",
  };
  for (const [wb, app] of Object.entries(map)) {
    const v = cs.getPropertyValue(`--${app}`).trim();
    // 只收顏色、數字、字型名稱這類值（不讓分號、大括號混進網頁的樣式）
    if (v && !/[;{}<>]/.test(v) && v.length < 300) out[wb] = v;
  }
  return out;
}

/** 網頁用到哪些內附套件（看網頁裡的程式有沒有寫到那個名稱；wb.math 用 KaTeX），含套件又用到的 */
export function usedLibs(scripts: string[]): InteractiveLibId[] {
  const text = scripts.join("\n");
  const found = new Set<InteractiveLibId>();
  for (const [spec, id] of Object.entries(LIB_SPECIFIERS)) {
    const esc = spec.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    if (new RegExp(`(["'\`])${esc}\\1`).test(text)) found.add(id);
  }
  if (/\bwb\s*\.\s*math\s*\(/.test(text)) found.add("katex");
  for (const id of [...found]) for (const dep of LIB_DEPENDS[id] ?? []) found.add(dep);
  return INTERACTIVE_LIB_IDS.filter((id) => found.has(id));
}

/** 內附套件的程式碼與樣式（App 用 libs.ts 的 loadLib；測試換成假的） */
export type LibLoader = (id: InteractiveLibId) => Promise<{ code: string; css: string }>;

export interface AssembleOptions {
  inApp: boolean;
  params?: Record<string, string> | null;
  saved?: unknown;
  theme?: Record<string, string> | null;
  /** App 頁面的 origin（網頁引用旁邊的檔案時，認得出來）；匯出時空字串 */
  appOrigin?: string;
  loadLib: LibLoader;
  /** 試玩用的那一份（SPEC §9.3「AI 試玩與截圖」）：wb 收 App 的指令 */
  probe?: boolean;
}

/** 樣式寫成一行（換行換成空格；CSS 裡換行和空格一樣） */
function oneLine(css: string): string {
  return css.replace(/\s*[\r\n]+\s*/g, " ").trim();
}

/** 放進 <script> 的 JSON：< 和換行類的字元跳脫（不會提早結束 script，也不會變成 HTML 註解） */
export function scriptJson(v: unknown): string {
  return JSON.stringify(v ?? null)
    .replace(/</g, "\\u003c")
    .replace(new RegExp("\\u2028", "g"), "\\u2028")
    .replace(new RegExp("\\u2029", "g"), "\\u2029");
}

/** UTF-8 文字 → base64（大檔分段，避免 String.fromCharCode 的參數太多） */
export function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * 不准有的東西（SPEC §9.3）：子框架有自己的環境，裡面又拿得到 WebRTC，能把資料送出去（桌面版實測）；宣告式的
 * shadow DOM 裡的子框架 wb 看不到；預先連線、預取的 <link> 不歸 CSP 管（網域名稱可以夾帶資料）。
 * 組網頁時拿掉，程式建立的由 wb 擋下（runtime.ts）；桌面版另外在 WebView2 這一層擋第二層以下的 iframe（frames.rs）。
 * - <noscript> 一律拿掉：這裡解析時沒有開 scripting，裡面是文字；網頁裡開著 scripting，同一段會變成真的元素
 *   （子 agent 第 2 次複查 P2：把子框架藏在 <noscript> 的註解裡，這裡看不到、網頁裡跑得起來）。
 * - <template> 的內容不在文件樹裡（querySelectorAll 找不進去），網頁的程式可以 cloneNode 拿出來：一層層進去拿掉。
 */
const STRIP_SELECTOR = "iframe,frame,frameset,object,embed,portal,fencedframe,template[shadowrootmode],template[shadowroot]";
const LEAKY_LINK = /\b(preconnect|dns-prefetch|prefetch|prerender|preload|modulepreload)\b/i;

const XLINK = "http://www.w3.org/1999/xlink";

/** URL 的百分比編碼解回文字（javascript: 網址執行前也是這樣解；寫錯的 % 照原樣） */
function percentDecode(s: string): string {
  const bytes: number[] = [];
  const enc = new TextEncoder();
  for (let i = 0; i < s.length; ) {
    if (s[i] === "%" && /^[0-9a-f]{2}$/i.test(s.slice(i + 1, i + 3))) {
      bytes.push(parseInt(s.slice(i + 1, i + 3), 16));
      i += 3;
    } else {
      const ch = String.fromCodePoint(s.codePointAt(i)!);
      bytes.push(...enc.encode(ch));
      i += ch.length;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/**
 * `<a href="javascript:…">`（舊的教學網頁常這樣寫）：CSP 不讓 javascript: 網址跑（為了擋子框架裡的），
 * 改成 onclick 在同一個頁面裡跑（和原本一樣是這一頁的程式，不會多出別的環境），href 換成 #、點了不跳走。
 * 原本就有 onclick 的先跑原本的（它 return false 時就不跑 javascript: 那一段，和瀏覽器一樣）。子 agent 第 4 次複查 P3
 */
function rewriteJsLink(a: Element): void {
  const plain = a.hasAttribute("href");
  for (const ns of [null, XLINK]) {
    const v = ns ? a.getAttributeNS(ns, "href") : a.getAttribute("href");
    if (v == null) continue;
    const url = v.replace(/[\t\n\r]/g, "").replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, "");
    if (!/^javascript:/i.test(url)) continue;
    // SVG 的 <a> 有 href 時瀏覽器只認 href，xlink:href 那一段本來就不會跑：拿掉就好（子 agent 第 5 次複查 P3）
    if (ns && plain) {
      a.removeAttributeNS(ns, "href");
      continue;
    }
    const code = percentDecode(url.slice("javascript:".length));
    const prev = a.getAttribute("onclick");
    const first = prev ? `if ((function (event) {\n${prev}\n}).call(this, event) === false) return false;\n` : "";
    a.setAttribute("onclick", `${first}${code}\n;return false;`);
    if (ns) a.removeAttributeNS(ns, "href");
    else a.removeAttribute("href");
    a.setAttribute("href", "#");
  }
}

function stripLeaky(doc: Document): string[] {
  const removed: string[] = [];
  const visit = (root: ParentNode) => {
    // noscript 拿掉就好，不說明（「請開啟 JavaScript」這類提示本來就用不到）
    for (const n of Array.from(root.querySelectorAll("noscript"))) n.remove();
    for (const el of Array.from(root.querySelectorAll(STRIP_SELECTOR))) {
      removed.push(el.tagName === "TEMPLATE" ? "shadow DOM" : `子框架（${el.tagName.toLowerCase()}）`);
      el.remove();
    }
    for (const l of Array.from(root.querySelectorAll("link"))) {
      const rel = l.getAttribute("rel") ?? "";
      if (!LEAKY_LINK.test(rel)) continue;
      removed.push(`預先連線（<link rel="${rel}">）`);
      l.remove();
    }
    for (const a of Array.from(root.querySelectorAll("a, area"))) rewriteJsLink(a);
    for (const t of Array.from(root.querySelectorAll("template"))) visit((t as HTMLTemplateElement).content);
  };
  visit(doc);
  // <html>、<head> 比 wb 早建立：上面的事件屬性（onmouseover…）可能在 wb 執行前就被觸發，拿掉（子 agent 第 5 次複查 P3）。
  // <body> 的照樣（body 在 wb 執行之後才建立）
  for (const el of [doc.documentElement, doc.head]) {
    for (const at of Array.from(el?.attributes ?? [])) if (/^on/i.test(at.name)) el.removeAttribute(at.name);
  }
  return removed;
}

/** 組網頁時加進去的元素（找得到最後一個，wb 放在它後面） */
const INJECTED = "data-wb";

/** 這一次組網頁用的隨機字串（16 個位元組，十六進位） */
function randomHex(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}
/** 解析→輸出→再解析還一直拿得掉東西的，最多再試幾次（之後當成不安全的寫法，不載入） */
const MAX_REPARSE = 3;

/** 組成完整的網頁（srcdoc 或匯出的檔案）；回傳網頁、用到的套件、拿掉了哪些不准有的東西 */
export async function assemblePage(html: string, opt: AssembleOptions): Promise<{ html: string; libs: InteractiveLibId[]; removed: string[] }> {
  let doc = new DOMParser().parseFromString(html, "text/html");
  // 網頁自己寫的 CSP 拿掉：它的 nonce 和 App 的不同，網頁的程式會跑不起來；App 的 CSP 已經是最嚴的那一層（子 agent 第 4 次複查 P3）
  for (const m of Array.from(doc.querySelectorAll("meta[http-equiv]"))) {
    if ((m.getAttribute("http-equiv") ?? "").trim().toLowerCase() === "content-security-policy") m.remove();
  }
  const removed = stripLeaky(doc);
  const scripts = Array.from(doc.querySelectorAll("script")).map((s) => s.textContent ?? "");
  const libs = usedLibs(scripts);
  const loaded = await Promise.all(libs.map(async (id) => [id, await opt.loadLib(id)] as const));

  const add: Element[] = [];
  const meta = (attrs: Record<string, string>) => {
    const m = doc.createElement("meta");
    for (const [k, v] of Object.entries(attrs)) m.setAttribute(k, v);
    add.push(m);
  };
  const nonce = newNonce();
  meta({ "http-equiv": "Content-Security-Policy", content: interactiveCsp(nonce) });
  meta({ charset: "utf-8" });
  // DNS 預取（<link rel=dns-prefetch>）不歸 CSP 管，網域名稱可以夾帶資料：關掉
  meta({ "http-equiv": "x-dns-prefetch-control", content: "off" });
  if (!doc.querySelector('meta[name="viewport"]')) meta({ name: "viewport", content: "width=device-width, initial-scale=1" });
  // 加進去的東西都不換行：網頁的錯誤回報第幾行時，和原本的網頁對得上（wb 的程式用 data 網址載入，見下面）
  const style = doc.createElement("style");
  style.textContent = oneLine(WB_CSS + loaded.map(([, l]) => l.css).filter(Boolean).join(" "));
  add.push(style);
  if (loaded.length) {
    const imports: Record<string, string> = {};
    const urls = new Map(loaded.map(([id, l]) => [id, `data:text/javascript;base64,${base64Utf8(l.code)}`] as const));
    for (const [spec, id] of Object.entries(LIB_SPECIFIERS)) {
      const url = urls.get(id);
      if (url) imports[spec] = url;
    }
    const map = doc.createElement("script");
    map.setAttribute("type", "importmap");
    map.textContent = scriptJson({ imports });
    add.push(map);
  }
  // 標記用這一次的隨機值：網頁自己寫的 data-wb 不能冒充（原本只看有沒有 data-wb，網頁在 <head> 寫一個，
  // wb 就排到網頁的程式後面，網頁先拿到 RTCPeerConnection；子 agent 第 4 次複查 P1）
  const mark = randomHex();
  for (const el of add) el.setAttribute(INJECTED, mark);
  doc.head.prepend(...add);
  const serialize = () => `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
  // 再解析一次、再檢查一次：「解析→輸出→再解析」不一樣的寫法（網頁裡看到的和這裡檢查的不同），拿掉到穩定為止。
  // 穩定是「再解析、拿掉之後輸出的文字完全一樣」：只看有沒有拿掉東西的話，拿掉了但不說明的（<noscript>）
  // 會讓迴圈提早結束、輸出的還是上一輪的（子 agent 第 3 次複查 P2）
  let out = serialize();
  for (let round = 0; ; round++) {
    const again = new DOMParser().parseFromString(out, "text/html");
    const more = stripLeaky(again);
    const next = `<!DOCTYPE html>\n${again.documentElement.outerHTML}`;
    if (next === out) break;
    if (round >= MAX_REPARSE) throw new Error("這個網頁的寫法每解析一次都不一樣（例如 form、table 交錯巢狀），為了安全不載入；請把網頁的結構改整齊");
    removed.push(...more);
    doc = again;
    out = next;
  }
  // 每一個 <script>（template 裡的、svg 裡的也是）帶上 nonce
  const withNonce = (root: ParentNode) => {
    for (const sc of Array.from(root.querySelectorAll("script"))) sc.setAttribute("nonce", nonce);
    for (const t of Array.from(root.querySelectorAll("template"))) withNonce((t as HTMLTemplateElement).content);
  };
  withNonce(doc);
  const boot: RuntimeBoot = {
    inApp: opt.inApp,
    params: opt.params ?? null,
    saved: opt.saved ?? null,
    theme: opt.theme ?? null,
    appOrigin: opt.appOrigin ?? "",
    // 解析再輸出時，<body> 前面的行數可能變了（例如 <html> 和 <head> 併成一行）：錯誤的行號照這個換回原本的
    lineShift: bodyLine(serialize()) - bodyLine(html),
    ...(opt.probe ? { probe: true } : {}),
  };
  // wb：一般的 script（不是 module），網頁自己的程式之前就執行完；用 data 網址載入，網頁的行號不會被它推後
  const run = doc.createElement("script");
  run.setAttribute("nonce", nonce);
  run.setAttribute("src", `data:text/javascript;base64,${base64Utf8(`(${interactiveRuntime.toString()})(${scriptJson(boot)});`)}`);
  // 放在加進去的東西的最後（網頁自己 <head> 裡的程式之前）；加進去的要還在 <head> 最前面，不然不載入
  const injected = Array.from(doc.head.querySelectorAll(`[${INJECTED}="${mark}"]`));
  if (injected.length !== add.length || injected.some((el, i) => doc.head.children[i] !== el)) throw new Error("組網頁失敗（App 加的東西不在 <head> 最前面），為了安全不載入");
  doc.head.insertBefore(run, injected[injected.length - 1].nextSibling);
  for (const el of injected) el.removeAttribute(INJECTED);
  return { html: serialize(), libs, removed: [...new Set(removed)] };
}

/** <body> 在第幾行（沒有寫 <body> 時是第一個有內容的地方） */
function bodyLine(html: string): number {
  const at = html.search(/<body[\s>]/i);
  const pos = at >= 0 ? at : html.search(/\S/);
  return pos < 0 ? 1 : html.slice(0, pos).split("\n").length;
}
