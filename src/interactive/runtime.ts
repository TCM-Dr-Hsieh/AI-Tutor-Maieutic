// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 互動網頁裡的小模組 `wb`（SPEC §9.3）：App 放進網頁 <head> 最前面的一段程式（classic script，網頁自己的程式之前執行）。
 *
 * - `interactiveRuntime` 轉成文字放進網頁，所以**不能用到外面的任何東西**（和 Python 的 pythonWorkerMain 一樣）；
 *   要的資料都從 boot 傳進來。
 * - 在 App 裡（boot.inApp、而且有上層視窗）：回報、存進度、高度、錯誤用 postMessage 告訴 App；
 *   在 App 外（匯出後用瀏覽器開）：一樣能用，回報、存進度不做事，起始值讀網址的 #。
 * - App 不送任何訊息進來（停掉、放大前不必請網頁存：存進度的訊息一到 App 就記下）。
 */

export interface RuntimeBoot {
  /** 在 App 裡（匯出的網頁是 false） */
  inApp: boolean;
  /** 嵌入那一行帶的起始值；null 時讀網址的 # */
  params: Record<string, string> | null;
  /** 上次存的進度（沒有是 null） */
  saved: unknown;
  /** App 的顏色與字級（CSS 變數 --wb-<名稱>）；null 用預設 */
  theme: Record<string, string> | null;
  /** App 頁面的 origin：網頁引用旁邊的檔案時，被擋下的網址是這個 origin 底下的 */
  appOrigin: string;
  /** 組好的網頁比原本的多了幾行（錯誤的行號減掉這個，才是原本網頁的第幾行） */
  lineShift?: number;
  /** 試玩用的那一份（SPEC §9.3「AI 試玩與截圖」）：收 App 的指令；學生用的區塊沒有 */
  probe?: boolean;
}

/** 從網頁送給 App 的訊息（App 那邊一律當成不可信的資料再檢查一次） */
export type RuntimeMessage =
  | { type: "ready" }
  | { type: "height"; h: number }
  | { type: "report"; text: string }
  | { type: "save"; json: string }
  | { type: "error"; text: string }
  | { type: "console"; text: string }
  | { type: "blocked"; kind: "file" | "net" | "frame" | "link" | "other"; uri: string }
  | { type: "probe"; id: number; ok: boolean; result?: unknown; error?: string };

/** 訊息的標記（App 只收有這個標記的） */
export const RUNTIME_TAG = "__wbInteractive";

export function interactiveRuntime(boot: RuntimeBoot): void {
  const w = window as unknown as Window & { wb?: unknown };
  const doc = document;
  const inApp = !!boot.inApp && w.parent !== w;
  const post = (msg: Record<string, unknown>) => {
    if (!inApp) return;
    try {
      w.parent.postMessage({ __wbInteractive: 1, ...msg }, "*");
    } catch {
      /* 上層不收就算了 */
    }
  };
  // WebRTC 不歸 CSP 管（STUN、TURN 的網域查詢與封包可以把資料送出去；子 agent 複查 P2）：網頁的程式執行前先拿掉。
  // XSLTProcessor 一起拿掉：舊版 WebView2 可能還有，它的輸出會不會建 shadow root 沒辦法確認（子 agent 第 4 次複查 P3）
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCSessionDescription", "RTCIceCandidate", "RTCRtpSender", "RTCRtpReceiver", "XSLTProcessor"]) {
    try {
      Object.defineProperty(w, name, { value: undefined, writable: false, configurable: false });
    } catch {
      /* 拿不掉就算了 */
    }
  }
  // 子框架（iframe 等）有自己的環境，裡面又拿得到 WebRTC（桌面版實測：srcdoc 的子框架送得出 STUN、TURN）：不准有子框架。
  // 靜態的在組網頁時就拿掉了（page.ts）；第二層的導覽 Rust 一律擋下（frames.rs）。程式放進來的：
  // - 產生：createElement、createElementNS 直接拒絕；
  // - 放進文件：appendChild、append、insertBefore、before、after、replaceWith、Range.insertNode、document.body = …
  //   這些放進去之前先看（節點本身或裡面有子框架就拒絕；XHR 讀進來的文件、自訂元素 new 出來的也一樣）；
  // - 一段 HTML 文字（innerHTML、insertAdjacentHTML、execCommand…）放進來的：MutationObserver 拿掉。放進去那一刻子框架
  //   只有一開始的 about:blank（沙盒會繼承，是另一個不透明來源：上層拿不到它的東西，桌面版實測 SecurityError），
  //   它的程式要等導覽（srcdoc、src）才會跑，那是之後的工作，觀察者在那之前就拿掉了；
  // - 檢查、拿掉用的函式都在網頁的程式執行前先拿好（網頁改掉 Element.prototype.remove、RegExp.prototype.exec 這些，
  //   子框架照樣拿掉；子 agent 第 2 次複查之後的實測：原本改掉 remove 子框架就一直留著）；
  // - shadow DOM、document.write 不准用（看不到裡面）；預先連線的 <link> 也由觀察者拿掉。
  type Uncurried = (self: unknown, ...args: unknown[]) => unknown;
  const desc = Object.getOwnPropertyDescriptor;
  const apply = Reflect.apply;
  const uncurry = Function.prototype.bind.bind(Function.prototype.call) as unknown as (f: unknown) => Uncurried;
  const getter = (proto: object, name: string): Uncurried => {
    const d = desc(proto, name);
    return d && d.get ? uncurry(d.get) : () => undefined;
  };
  const nodeTypeOf = getter(Node.prototype, "nodeType");
  const localNameOf = getter(Element.prototype, "localName");
  const listLength = getter(NodeList.prototype, "length");
  const addedOf = getter(MutationRecord.prototype, "addedNodes");
  const recordTypeOf = getter(MutationRecord.prototype, "type");
  const targetOf = getter(MutationRecord.prototype, "target");
  const qsEl = uncurry(Element.prototype.querySelector);
  const qsaEl = uncurry(Element.prototype.querySelectorAll);
  const qsFrag = uncurry(DocumentFragment.prototype.querySelector);
  const qsDoc = uncurry(Document.prototype.querySelector);
  const removeEl = uncurry(Element.prototype.remove);
  const getAttr = uncurry(Element.prototype.getAttribute);
  const reExec = uncurry(RegExp.prototype.exec);
  const toLower = uncurry(String.prototype.toLowerCase);
  const lastIndex = uncurry(String.prototype.lastIndexOf);
  const sliceStr = uncurry(String.prototype.slice);
  const setHas = uncurry(Set.prototype.has);
  const FRAME_NAMES = new Set(["iframe", "frame", "frameset", "object", "embed", "portal", "fencedframe"]);
  const FRAME_SELECTOR = "iframe,frame,frameset,object,embed,portal,fencedframe";
  const LEAKY_LINK = /\b(preconnect|dns-prefetch|prefetch|prerender|preload|modulepreload)\b/i;
  const isFrameName = (name: unknown) => setHas(FRAME_NAMES, toLower(name)) === true;
  const refuse = (what: string) => {
    post({ type: "blocked", kind: "frame", uri: what });
    return new DOMException(`互動網頁不能用${what}`, "NotSupportedError");
  };
  const lock = (obj: object, name: string, value: unknown) => {
    try {
      Object.defineProperty(obj, name, { value, writable: false, configurable: false });
    } catch {
      /* 沒有這個屬性就算了 */
    }
  };
  /** 這個節點（或它裡面）有沒有子框架；不是節點的當成沒有（交給原本的方法去拒絕） */
  const hasFrame = (n: unknown): boolean => {
    if (n === null || typeof n !== "object") return false;
    let t: unknown;
    try {
      t = nodeTypeOf(n);
    } catch {
      return false;
    }
    if (t === 1) return isFrameName(localNameOf(n)) || qsEl(n, FRAME_SELECTOR) !== null;
    if (t === 11) return qsFrag(n, FRAME_SELECTOR) !== null;
    if (t === 9) return qsDoc(n, FRAME_SELECTOR) !== null;
    return false;
  };
  const FRAME = "子框架（iframe）";
  const origCreate = Document.prototype.createElement;
  lock(Document.prototype, "createElement", function (this: Document, tag: unknown, opt?: unknown) {
    const name = `${tag}`; // 只轉一次（物件的 toString 第一次說 div、第二次說 iframe 也沒用）
    if (isFrameName(name)) throw refuse(FRAME);
    return apply(origCreate, this, [name, opt]);
  });
  const origCreateNS = Document.prototype.createElementNS;
  lock(Document.prototype, "createElementNS", function (this: Document, ns: unknown, qname: unknown, opt?: unknown) {
    const name = `${qname}`;
    const i = lastIndex(name, ":") as number;
    if (isFrameName(i >= 0 ? sliceStr(name, i + 1) : name)) throw refuse(FRAME);
    return apply(origCreateNS, this, [ns, name, opt]);
  });
  const guardInsert = (proto: object | null | undefined, names: string[]) => {
    if (!proto) return;
    for (const name of names) {
      const d = desc(proto, name);
      if (!d || typeof d.value !== "function") continue;
      const orig = d.value as (...a: unknown[]) => unknown;
      lock(proto, name, function (this: unknown, ...args: unknown[]) {
        for (let j = 0; j < args.length; j++) if (hasFrame(args[j])) throw refuse(FRAME);
        return apply(orig, this, args);
      });
    }
  };
  guardInsert(Node.prototype, ["appendChild", "insertBefore", "replaceChild"]);
  for (const proto of [Element.prototype, Document.prototype, DocumentFragment.prototype]) guardInsert(proto, ["append", "prepend", "replaceChildren", "moveBefore"]);
  for (const proto of [Element.prototype, CharacterData.prototype, DocumentType.prototype]) guardInsert(proto, ["before", "after", "replaceWith"]);
  guardInsert(Element.prototype, ["insertAdjacentElement"]);
  guardInsert(Document.prototype, ["adoptNode", "importNode"]);
  if (typeof Range === "function") guardInsert(Range.prototype, ["insertNode", "surroundContents"]);
  const body = desc(Document.prototype, "body");
  if (body && body.get && body.set) {
    const setBody = body.set;
    try {
      Object.defineProperty(Document.prototype, "body", {
        get: body.get,
        set(this: Document, v: unknown) {
          if (hasFrame(v)) throw refuse("子框架（frameset）");
          apply(setBody, this, [v]);
        },
        enumerable: body.enumerable,
        configurable: false,
      });
    } catch {
      /* 改不了就算了（還有 MutationObserver） */
    }
  }
  for (const name of ["write", "writeln", "open"]) lock(Document.prototype, name, () => {
    throw refuse(`document.${name}`);
  });
  lock(Element.prototype, "attachShadow", () => {
    throw refuse("shadow DOM");
  });
  // 解析時建得出宣告式 shadow root 的：setHTMLUnsafe、parseHTMLUnsafe，還有 Sanitizer 的 setHTML、Document.parseHTML
  // （安全的預設會拿掉 iframe，但 shadow root 照樣建起來，之後往裡面寫的 MutationObserver 看不到；子 agent 第 3 次複查 P2）
  for (const target of [Element.prototype, typeof ShadowRoot === "function" ? ShadowRoot.prototype : null]) {
    for (const name of ["setHTMLUnsafe", "setHTML"]) {
      if (target && name in target) lock(target, name, () => {
        throw refuse(name);
      });
    }
  }
  for (const name of ["parseHTMLUnsafe", "parseHTML"]) {
    if (name in Document) lock(Document, name, () => {
      throw refuse(name);
    });
  }
  // DOMParser 舊版的 includeShadowRoots（第三個參數）：一律不給
  const parseFrom = DOMParser.prototype.parseFromString;
  lock(DOMParser.prototype, "parseFromString", function (this: DOMParser, text: unknown, type: unknown) {
    return apply(parseFrom, this, [text, type]);
  });
  // 再從根本封住：網頁拿不到任何 shadow root（以後新的 API 建得出來也用不到）
  const noShadow = (proto: object | null | undefined) => {
    if (!proto || !desc(proto, "shadowRoot")) return;
    try {
      Object.defineProperty(proto, "shadowRoot", { get: () => null, enumerable: true, configurable: false });
    } catch {
      /* 改不了就算了 */
    }
  };
  noShadow(Element.prototype);
  noShadow(typeof ElementInternals === "function" ? ElementInternals.prototype : null);
  const isLeakyLink = (e: unknown) => localNameOf(e) === "link" && reExec(LEAKY_LINK, `${getAttr(e, "rel") ?? ""}`) !== null;
  const sweep = (n: unknown) => {
    try {
      if (nodeTypeOf(n) !== 1) return;
    } catch {
      return;
    }
    let found = false;
    if (isFrameName(localNameOf(n)) || isLeakyLink(n)) {
      found = isFrameName(localNameOf(n));
      removeEl(n);
    }
    const frames = qsaEl(n, FRAME_SELECTOR) as NodeList;
    for (let i = 0, k = listLength(frames) as number; i < k; i++) {
      removeEl(frames[i]);
      found = true;
    }
    const links = qsaEl(n, "link") as NodeList;
    for (let i = 0, k = listLength(links) as number; i < k; i++) if (isLeakyLink(links[i])) removeEl(links[i]);
    if (found) post({ type: "blocked", kind: "frame", uri: FRAME });
  };
  new MutationObserver((records) => {
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      const added = addedOf(r) as NodeList;
      for (let j = 0, k = listLength(added) as number; j < k; j++) sweep(added[j]);
      // 先放一個一般的 <link>，再把 rel 改成 preconnect、href 改成夾帶資料的網域（子 agent 第 2 次複查 P3）
      if (recordTypeOf(r) === "attributes" && localNameOf(targetOf(r)) === "link") sweep(targetOf(r));
    }
  }).observe(doc, { childList: true, subtree: true, attributes: true, attributeFilter: ["rel", "href"] });
  sweep(doc.documentElement);
  const root = doc.documentElement;
  if (boot.theme) for (const [k, v] of Object.entries(boot.theme)) root.style.setProperty(`--wb-${k}`, v);
  const cssVar = (name: string, fallback: string) => getComputedStyle(root).getPropertyValue(`--wb-${name}`).trim() || fallback;

  // ---- 起始值 ----
  let params: Record<string, string> = {};
  if (boot.params) params = { ...boot.params };
  else {
    try {
      new URLSearchParams(location.hash.replace(/^#/, "")).forEach((v, k) => (params[k] = v));
    } catch {
      params = {};
    }
  }

  // ---- 錯誤、被擋下的、console.error ----
  const short = (s: unknown, n = 300) => String(s ?? "").slice(0, n);
  w.addEventListener("error", (e: ErrorEvent) => {
    if (!(e instanceof ErrorEvent)) return;
    // 網頁自己的程式才寫第幾行（換回原本網頁的行號）；內附的套件（data 網址）裡的不寫
    const own = !e.filename || e.filename === "about:srcdoc" || e.filename === location.href;
    const where = e.lineno && own ? `（第 ${Math.max(1, e.lineno - (boot.lineShift ?? 0))} 行）` : "";
    post({ type: "error", text: short(`${e.message || "執行錯誤"}${where}`) });
  });
  w.addEventListener("unhandledrejection", (e: PromiseRejectionEvent) => {
    const r = e.reason as { message?: unknown } | undefined;
    post({ type: "error", text: short(r && typeof r === "object" && "message" in r ? r.message : r) });
  });
  doc.addEventListener("securitypolicyviolation", (e: SecurityPolicyViolationEvent) => {
    const uri = String(e.blockedURI || "");
    const kind = boot.appOrigin && uri.startsWith(boot.appOrigin) ? "file" : /^(https?|wss?|ftp):/i.test(uri) ? "net" : "other";
    // script-src-elem 擋下的 inline：javascript: 網址、執行時才建的 <script>（沒有這一次的 nonce）。和子框架一樣說明「不能用」
    if (kind === "other" && e.effectiveDirective === "script-src-elem" && uri === "inline") {
      post({ type: "blocked", kind: "frame", uri: "javascript: 網址或執行時才建的 <script>" });
      return;
    }
    post({ type: "blocked", kind, uri: short(kind === "file" ? uri.slice(boot.appOrigin.length).replace(/^\/+/, "") : uri, 200) });
  });
  // 網頁裡的連結點了不會開（SPEC §9.3；2026-12-01 使用者定案：只說明、不開）。原本本機路徑被導覽防護取消、沒有任何說明；
  // target="_blank" 的網址被 opener 外掛接走、用 App 的通道開，被 CSP 擋下、說明成誤導的「想連網（ipc.localhost）」。
  // 在 document 上聽（冒泡：比網頁之後登記的、和 window 上 opener 的都早）：網頁自己沒有取消、不是同一頁的 # 錨點，
  // 就取消（不導覽；opener 看到已經取消就不動作），告訴 App 連結原本寫的 href。
  // 網頁在 document 上統一處理連結點擊（又不是 # 連結）時，wb 比它早，會先取消、多一條說明（指引教 AI 不要用連結）
  const XLINK_NS = "http://www.w3.org/1999/xlink";
  /** 連結的網址（照瀏覽器：去掉 tab、換行，頭尾的空白與控制字元）；SVG 的 <a> 沒有 href 時看 xlink:href */
  const linkUrl = (a: Element): string | null => {
    const v = a.getAttribute("href") ?? a.getAttributeNS(XLINK_NS, "href");
    return v == null ? null : v.replace(/[\t\n\r]/g, "").replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, "");
  };
  const linkClick = (e: MouseEvent) => {
    if (e.defaultPrevented) return;
    let a: Element | null = null;
    let href: string | null = null;
    for (const n of e.composedPath()) {
      if (!(n instanceof Element) || (n.localName !== "a" && n.localName !== "area")) continue;
      href = linkUrl(n);
      if (href != null) {
        a = n;
        break;
      }
    }
    if (!a || href == null) return;
    // javascript: 網址交給 CSP 擋、照原本的說明（網頁原本就寫好的，組網頁時已經改成 # 加 onclick；子 agent 複查 P2）
    if (/^javascript:/i.test(href)) return;
    if (href.startsWith("#")) {
      // 同一頁的錨點照常；開新視窗（Ctrl、Shift 點、中鍵、target=_blank）時 opener 會接走（asset 網址是 http），一樣取消、不用說明
      const target = a.getAttribute("target") ?? doc.querySelector("base[target]")?.getAttribute("target");
      if (e.type === "auxclick" || e.ctrlKey || e.shiftKey || target === "_blank") e.preventDefault();
      return;
    }
    e.preventDefault();
    post({ type: "blocked", kind: "link", uri: short(href, 200) });
  };
  // 只在 App 裡：匯出的 .html 直接用瀏覽器開時沒有 App 的隔離、也沒有地方說明，連結照常（外部審查 P3：原本照樣取消，又沒有回饋）
  if (inApp) {
    doc.addEventListener("click", linkClick);
    // 中鍵：沙盒擋下新視窗，但沒有說明（主畫面的連結防護也管中鍵）
    doc.addEventListener("auxclick", (e: MouseEvent) => {
      if (e.button === 1) linkClick(e);
    });
  }
  const origError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    post({ type: "console", text: short(args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(" ")) });
    origError(...args);
  };

  // ---- 高度：照內容（body 裡最下面的元素），App 那邊再限制在 120px～80vh ----
  let lastH = -1;
  const measure = () => {
    const body = doc.body;
    if (!body) return;
    let bottom = 0;
    for (const el of Array.from(body.children)) {
      const r = el.getBoundingClientRect();
      // 下邊距也算（最後一個元素的 margin 不算的話，iframe 會少幾 px、出現捲軸）
      if (r.height || r.width) bottom = Math.max(bottom, r.bottom + (parseFloat(getComputedStyle(el).marginBottom) || 0) + w.scrollY);
    }
    const cs = getComputedStyle(body);
    const h = Math.ceil(bottom + (parseFloat(cs.paddingBottom) || 0) + (parseFloat(cs.marginBottom) || 0));
    if (h > 0 && Math.abs(h - lastH) >= 2) {
      lastH = h;
      post({ type: "height", h });
    }
  };
  const startMeasure = () => {
    measure();
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(() => measure());
      ro.observe(doc.body);
      for (const el of Array.from(doc.body.children)) ro.observe(el);
      new MutationObserver(() => {
        for (const el of Array.from(doc.body.children)) ro.observe(el);
        measure();
      }).observe(doc.body, { childList: true });
    }
  };
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", startMeasure);
  else startMeasure();
  w.addEventListener("load", () => {
    measure();
    post({ type: "ready" });
    // 剛放進畫面時 iframe 可能還沒排版好（量到 0）：之後再量兩次
    setTimeout(measure, 300);
    setTimeout(measure, 1000);
  });

  // ---- 元件 ----
  type Opts = Record<string, unknown>;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const place = (node: HTMLElement, o: Opts) => {
    const p = o.parent as Element | string | undefined;
    const target = typeof p === "string" ? doc.querySelector(p) : p;
    if (target) target.appendChild(node);
    return node;
  };
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  const fmt = (v: number, digits?: number) => {
    if (typeof digits === "number") return v.toFixed(Math.max(0, Math.min(10, digits)));
    const r = Math.round(v * 1e6) / 1e6;
    return String(r);
  };

  const slider = (o: Opts = {}) => {
    const min = num(o.min, 0);
    const max = num(o.max, 1);
    // 沒給 step：範圍的 1/100 附近好讀的 1、2、5 × 10ⁿ；起始值不在刻度上時不限刻度（原本直接用 1/100，1～10 設成 4 會被吸到 3.97）
    const raw = Math.abs(max - min) / 100 || 0.01;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const nice = [1, 2, 5, 10].map((m) => m * mag).find((x) => x >= raw * 0.999) ?? raw;
    // param：嵌入那一行、連結帶的起始值（是數字才用，超出範圍夾在最小最大值之間；沒帶用 value）。
    // 存的進度由網頁自己在建好之後設（slider.value = wb.saved.k）：存的進度 > 起始值 > 預設值（SPEC §9.3；2026-12-01 使用者定案）
    const fromParam = typeof o.param === "string" && Object.prototype.hasOwnProperty.call(params, o.param) && params[o.param].trim() !== "" ? Number(params[o.param]) : NaN;
    const start = Number.isFinite(fromParam) ? Math.min(Math.max(fromParam, Math.min(min, max)), Math.max(min, max)) : num(o.value, min);
    const k = (start - min) / nice;
    const step: number | "any" = typeof o.step === "number" && Number.isFinite(o.step) ? o.step : Math.abs(k - Math.round(k)) < 1e-6 ? nice : "any";
    const unit = typeof o.unit === "string" ? o.unit : "";
    const digits = typeof o.digits === "number" ? o.digits : undefined;
    const box = el("label", "wb-slider") as HTMLLabelElement & { value: number; input: HTMLInputElement };
    const name = el("span", "wb-slider-label", typeof o.label === "string" ? o.label : "");
    const input = el("input");
    input.type = "range";
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(start);
    const out = el("output", "wb-slider-value");
    const show = () => (out.textContent = `${fmt(Number(input.value), digits)}${unit ? ` ${unit}` : ""}`);
    show();
    input.addEventListener("input", () => {
      show();
      if (typeof o.onInput === "function") (o.onInput as (v: number) => void)(Number(input.value));
    });
    input.addEventListener("change", () => {
      if (typeof o.onChange === "function") (o.onChange as (v: number) => void)(Number(input.value));
    });
    box.append(name, input, out);
    Object.defineProperty(box, "value", {
      get: () => Number(input.value),
      // 不是數字的不做事（存的進度少了這個鍵：amp.value = wb.saved.A 是 undefined，瀏覽器會跳到範圍的中點；子 agent 複查 P3）
      set: (v: unknown) => {
        const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
        if (!Number.isFinite(n)) return;
        input.value = String(n);
        show();
      },
    });
    box.input = input;
    return place(box, o) as typeof box;
  };

  const button = (o: Opts = {}) => {
    const b = el("button", `wb-button${o.kind === "primary" ? " wb-primary" : ""}`, typeof o.label === "string" ? o.label : "");
    b.type = "button";
    if (typeof o.onClick === "function") b.addEventListener("click", o.onClick as () => void);
    return place(b, o);
  };

  const readout = (o: Opts = {}) => {
    const unit = typeof o.unit === "string" ? o.unit : "";
    const digits = typeof o.digits === "number" ? o.digits : undefined;
    const box = el("div", "wb-readout") as HTMLDivElement & { set(v: unknown): void };
    const name = el("span", "wb-readout-label", typeof o.label === "string" ? o.label : "");
    const val = el("span", "wb-readout-value");
    box.append(name, val);
    box.set = (v: unknown) => {
      val.textContent = `${typeof v === "number" ? fmt(v, digits) : String(v ?? "")}${unit ? ` ${unit}` : ""}`;
    };
    if (o.value !== undefined) box.set(o.value);
    return place(box, o) as typeof box;
  };

  const panel = (...items: unknown[]) => {
    const box = el("div", "wb-panel");
    const first = items[0];
    const o: Opts = first && typeof first === "object" && !(first instanceof Node) ? (first as Opts) : {};
    if (o !== first) o.parent = undefined;
    else {
      if (typeof o.title === "string") box.appendChild(el("div", "wb-panel-title", o.title));
      if (o.column) box.classList.add("wb-column");
      items = items.slice(1);
    }
    for (const it of items) if (it instanceof Node) box.appendChild(it);
    return place(box, o);
  };

  const math = async (tex: string, target?: Element | null, o: Opts = {}) => {
    const holder = target ?? el("span", "wb-math");
    try {
      // 不能直接寫 import()：打包工具會改寫它（寫成字面會換成 App 自己的 katex 檔案；開發版會包一層 __vite__injectQuery，
      // 網頁裡沒有這個函式）。這段程式在網頁裡跑，由 import map 對到內附的 KaTeX（CSP 允許 eval）
      const load = new Function("s", "return import(s)") as (s: string) => Promise<unknown>;
      const mod = (await load("katex")) as { default: { render(t: string, e: Element, o?: object): void } };
      mod.default.render(String(tex), holder, { throwOnError: false, displayMode: !!o.display });
    } catch (e) {
      holder.textContent = String(tex);
      post({ type: "console", text: short(`公式顯示失敗：${(e as Error)?.message ?? e}`) });
    }
    return holder;
  };

  /** 手寫板：先畫預測，再疊上真的曲線比較（SPEC §9.3） */
  const sketchPad = (o: Opts = {}) => {
    const W = Math.max(160, num(o.width, 480));
    const H = Math.max(120, num(o.height, 300));
    const xr = Array.isArray(o.xRange) ? (o.xRange as number[]) : [0, 10];
    const yr = Array.isArray(o.yRange) ? (o.yRange as number[]) : [0, 10];
    const [x0, x1] = [num(xr[0], 0), num(xr[1], 10)];
    const [y0, y1] = [num(yr[0], 0), num(yr[1], 10)];
    const fnMode = o.function !== false;
    const M = { l: 40, r: 12, t: 12, b: 32 };
    const box = el("div", "wb-sketch") as HTMLDivElement & Record<string, unknown>;
    const canvas = el("canvas");
    const dpr = Math.max(1, Math.min(3, w.devicePixelRatio || 1));
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = "100%";
    canvas.style.maxWidth = `${W}px`;
    canvas.style.aspectRatio = `${W} / ${H}`;
    canvas.style.touchAction = "none";
    box.appendChild(canvas);
    const ctx = canvas.getContext("2d")!;
    const toPx = (x: number, y: number): [number, number] => [M.l + ((x - x0) / (x1 - x0)) * (W - M.l - M.r), H - M.b - ((y - y0) / (y1 - y0)) * (H - M.t - M.b)];
    const toUser = (px: number, py: number): [number, number] => [x0 + ((px - M.l) / (W - M.l - M.r)) * (x1 - x0), y0 + ((H - M.b - py) / (H - M.t - M.b)) * (y1 - y0)];
    let strokes: [number, number][][] = [];
    const columns = new Map<number, number>();
    const overlays: { pts: [number, number][]; color: string; label: string; dash: boolean }[] = [];
    let locked = false;
    const fnPoints = (): [number, number][] => [...columns.entries()].sort((a, b) => a[0] - b[0]).map(([px, y]) => [toUser(px, 0)[0], y]);
    const ticks = (a: number, b: number) => {
      const span = b - a;
      const raw = span / 5;
      const mag = Math.pow(10, Math.floor(Math.log10(raw)));
      const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
      const out: number[] = [];
      for (let v = Math.ceil(a / step) * step; v <= b + step * 1e-9; v += step) out.push(Math.round(v / step) * step);
      return out;
    };
    const draw = () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const ink = cssVar("ink", "#1f2937");
      const line = cssVar("line", "#e2e6ee");
      const muted = cssVar("muted", "#6b7280");
      ctx.font = `11px ${cssVar("sans", "system-ui, sans-serif")}`;
      if (o.grid !== false) {
        ctx.strokeStyle = line;
        ctx.lineWidth = 1;
        for (const v of ticks(x0, x1)) {
          const [px] = toPx(v, 0);
          ctx.beginPath();
          ctx.moveTo(px, M.t);
          ctx.lineTo(px, H - M.b);
          ctx.stroke();
        }
        for (const v of ticks(y0, y1)) {
          const [, py] = toPx(0, v);
          ctx.beginPath();
          ctx.moveTo(M.l, py);
          ctx.lineTo(W - M.r, py);
          ctx.stroke();
        }
      }
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.2;
      const ax = Math.min(Math.max(0, y0), y1);
      const ay = Math.min(Math.max(0, x0), x1);
      ctx.beginPath();
      ctx.moveTo(M.l, toPx(0, ax)[1]);
      ctx.lineTo(W - M.r, toPx(0, ax)[1]);
      ctx.moveTo(toPx(ay, 0)[0], M.t);
      ctx.lineTo(toPx(ay, 0)[0], H - M.b);
      ctx.stroke();
      ctx.fillStyle = muted;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      for (const v of ticks(x0, x1)) ctx.fillText(fmt(v), toPx(v, 0)[0], H - M.b + 4);
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      for (const v of ticks(y0, y1)) ctx.fillText(fmt(v), M.l - 4, toPx(0, v)[1]);
      if (typeof o.xLabel === "string") {
        ctx.textAlign = "right";
        ctx.textBaseline = "bottom";
        ctx.fillText(o.xLabel, W - M.r, H - 2);
      }
      if (typeof o.yLabel === "string") {
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillText(o.yLabel, M.l + 4, M.t);
      }
      const poly = (pts: [number, number][], color: string, width: number, dash: boolean) => {
        if (pts.length < 2) return;
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.setLineDash(dash ? [6, 4] : []);
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.beginPath();
        pts.forEach(([x, y], i) => {
          const [px, py] = toPx(x, y);
          if (i) ctx.lineTo(px, py);
          else ctx.moveTo(px, py);
        });
        ctx.stroke();
        ctx.setLineDash([]);
      };
      const mine = cssVar("accent", "#2b67cc");
      if (fnMode) poly(fnPoints(), mine, 2.5, false);
      else for (const s of strokes) poly(s, mine, 2.5, false);
      for (const ov of overlays) {
        poly(ov.pts, ov.color, 2.5, ov.dash);
        if (ov.label && ov.pts.length) {
          const [px, py] = toPx(...ov.pts[ov.pts.length - 1]);
          ctx.fillStyle = ov.color;
          ctx.textAlign = "right";
          ctx.textBaseline = "bottom";
          ctx.fillText(ov.label, px - 2, py - 4);
        }
      }
    };
    let drawing: [number, number][] | null = null;
    let lastPx: number | null = null;
    const local = (e: PointerEvent): [number, number] => {
      const r = canvas.getBoundingClientRect();
      return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
    };
    const inside = (px: number, py: number) => px >= M.l && px <= W - M.r && py >= M.t && py <= H - M.b;
    const addPoint = (px: number, py: number) => {
      const cx = Math.min(Math.max(px, M.l), W - M.r);
      const cy = Math.min(Math.max(py, M.t), H - M.b);
      if (fnMode) {
        // 一欄一個值：往左畫回去會改掉那一段；兩點之間補上中間的欄
        const col = Math.round(cx);
        const y = toUser(cx, cy)[1];
        if (lastPx != null && Math.abs(col - lastPx) > 1) {
          const prevY = columns.get(lastPx) ?? y;
          const dir = col > lastPx ? 1 : -1;
          for (let c = lastPx + dir; c !== col; c += dir) columns.set(c, prevY + ((y - prevY) * (c - lastPx)) / (col - lastPx));
        }
        columns.set(col, y);
        lastPx = col;
      } else drawing?.push(toUser(cx, cy));
    };
    // 只跟著起筆的那一個指標（左鍵、手指、筆尖）：右鍵、第二根手指不算（第十次外部審查 P3）
    let pen: number | null = null;
    let penType = "";
    canvas.addEventListener("pointerdown", (e) => {
      // 同一個指標又按下去、或同一種指標又有新的主要指標（觸控每次的 pointerId 不同；只有沒有別的手指時才會有新的主要指標）：
      // 上一次的放開沒收到，先結束那一筆
      if (drawing && (e.pointerId === pen || (e.isPrimary && e.pointerType === penType))) end();
      if (locked || drawing || !e.isPrimary || e.button !== 0) return;
      const [px, py] = local(e);
      if (!inside(px, py)) return;
      pen = e.pointerId;
      penType = e.pointerType;
      canvas.setPointerCapture(e.pointerId);
      drawing = [];
      if (!fnMode) strokes.push(drawing);
      lastPx = null;
      addPoint(px, py);
      draw();
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!drawing || locked || e.pointerId !== pen) return;
      if (!(e.buttons & 1)) return end(); // 左鍵（手指、筆尖）已經放開：放開沒收到
      // 程式送的事件（試玩）getCoalescedEvents() 是空陣列，不是 undefined：空的就用事件本身
      const merged = e.getCoalescedEvents?.() ?? [];
      for (const ev of (merged.length ? merged : [e]) as PointerEvent[]) addPoint(...local(ev));
      draw();
    });
    function end() {
      if (!drawing) return;
      drawing = null;
      pen = null;
      lastPx = null;
      draw();
      if (typeof o.onChange === "function") (o.onChange as (p: [number, number][]) => void)(points());
    }
    const lift = (e: PointerEvent) => {
      if (e.pointerId === pen) end();
    };
    canvas.addEventListener("pointerup", lift);
    canvas.addEventListener("pointercancel", lift);
    canvas.addEventListener("lostpointercapture", lift);
    const points = (): [number, number][] => (fnMode ? fnPoints() : strokes.flat());
    const sample = (f: unknown, n = 240): [number, number][] => {
      if (typeof f === "function") {
        const out: [number, number][] = [];
        for (let i = 0; i <= n; i++) {
          const x = x0 + ((x1 - x0) * i) / n;
          const y = Number((f as (x: number) => number)(x));
          if (Number.isFinite(y)) out.push([x, y]);
        }
        return out;
      }
      return Array.isArray(f) ? (f as [number, number][]).filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) : [];
    };
    Object.assign(box, {
      points,
      clear() {
        strokes = [];
        columns.clear();
        overlays.length = 0;
        locked = false;
        draw();
      },
      lock(v = true) {
        locked = !!v;
      },
      showCurve(f: unknown, opt: Opts = {}) {
        overlays.push({ pts: sample(f), color: typeof opt.color === "string" ? opt.color : cssVar("danger", "#c2410c"), label: typeof opt.label === "string" ? opt.label : "", dash: !!opt.dash });
        draw();
      },
      clearCurves() {
        overlays.length = 0;
        draw();
      },
      /** 學生畫的和 f 差多少：平均、最大的差（y 的單位），畫到的範圍佔 x 的幾成 */
      compare(f: (x: number) => number) {
        const pts = points();
        if (!pts.length || typeof f !== "function") return { mean: NaN, max: NaN, coverage: 0 };
        let sum = 0;
        let max = 0;
        let n = 0;
        for (const [x, y] of pts) {
          const t = Number(f(x));
          if (!Number.isFinite(t)) continue;
          const d = Math.abs(y - t);
          sum += d;
          max = Math.max(max, d);
          n++;
        }
        const xs = pts.map((p) => p[0]);
        return { mean: n ? sum / n : NaN, max, coverage: Math.max(0, Math.min(1, (Math.max(...xs) - Math.min(...xs)) / (x1 - x0))) };
      },
      setPoints(pts: [number, number][]) {
        strokes = [];
        columns.clear();
        if (fnMode) for (const [x, y] of sample(pts)) columns.set(Math.round(toPx(x, y)[0]), y);
        else strokes = [sample(pts)];
        draw();
      },
    });
    draw();
    return place(box, o);
  };

  // ---- 回報、存進度 ----
  const report = (text: unknown) => {
    const t = String(text ?? "").trim();
    if (t) post({ type: "report", text: t.slice(0, 2000) });
  };
  const save = (data: unknown) => {
    let json: string;
    try {
      json = JSON.stringify(data ?? null);
    } catch (e) {
      post({ type: "console", text: short(`wb.save：資料不能轉成 JSON（${(e as Error)?.message ?? e}）`) });
      return false;
    }
    post({ type: "save", json });
    return inApp;
  };

  // ---- 試玩（SPEC §9.3「AI 試玩與截圖」）：只有試玩用的那一份（boot.probe）收 App 的指令 ----
  // 指令：list（看得到、能操作的元件）、step（一步操作）、capture（網頁裡自己畫一張圖）、rect（元件的位置，真的截螢幕用）。
  // 送回去的都是網頁的資料（App 當成不可信的資料）
  const setupProbe = () => {
    // requestAnimationFrame 改用計時器（SPEC §9.3；使用者定案）：試玩用的這一份看不見，桌面版（另一個程序、透明的框）
    // Chromium 少給它畫面，每秒只有約 3 格，等動畫、物理結果的步驟遠遠落後學生看到的（2026-12-01 自我測試量到；計時器照常）。
    // 固定每秒 60 格、對齊格子（晚了跳到下一格，不連發補回來）；同一格登記的照順序一起叫、拿同一個時間戳；
    // 回呼裡再登記的排到下一格；取消的不叫（同一格裡被前面的取消的也是）；沒有要叫的回呼時不跑計時器。
    // 每個回呼用事件派送去叫：一個出錯不影響其他的，錯誤和沒接住的一樣報出去（有網頁裡的行號）。
    // 用到的都先記下來（網頁之後改掉 setTimeout、dispatchEvent 也不受影響）
    {
      const FRAME = 1000 / 60;
      const now = performance.now.bind(performance);
      const later = w.setTimeout.bind(w);
      const dispatch = EventTarget.prototype.dispatchEvent;
      const Ev = Event;
      const runner = new EventTarget();
      let call: (() => void) | null = null;
      runner.addEventListener("frame", () => call?.());
      let due = now();
      let waiting = false;
      let lastId = 0;
      let queue = new Map<number, FrameRequestCallback>();
      let current: Map<number, FrameRequestCallback> | null = null;
      const schedule = () => {
        if (waiting || !queue.size) return;
        const t = now();
        if (due < t) due += Math.ceil((t - due) / FRAME) * FRAME;
        waiting = true;
        later(tick, Math.ceil(due - t));
      };
      const tick = () => {
        waiting = false;
        const n = now();
        // 晚醒了（主執行緒忙）：用最近已到的格子，不用原訂的舊格子（外部審查 P3：原本時間戳落後，要再等一格才追上）
        if (n - due >= FRAME) due += Math.floor((n - due) / FRAME) * FRAME;
        const t = Math.min(due, n);
        due += FRAME;
        current = queue;
        queue = new Map();
        // Map 邊走邊刪：還沒走到就被取消的不會叫到
        for (const cb of current.values()) {
          call = () => cb(t);
          dispatch.call(runner, new Ev("frame"));
        }
        current = null;
        call = null;
        schedule();
      };
      const request = (cb: FrameRequestCallback): number => {
        if (typeof cb !== "function") throw new TypeError("requestAnimationFrame：參數要是函式");
        queue.set(++lastId, cb);
        schedule();
        return lastId;
      };
      // 參數照瀏覽器的規則轉成整數（WebIDL 的 unsigned long：字串、小數也取消得到；子 agent 複查 P3）
      const cancel = (id: number): void => {
        const key = Number(id) >>> 0;
        queue.delete(key);
        current?.delete(key);
      };
      w.requestAnimationFrame = request;
      w.cancelAnimationFrame = cancel;
      const legacy = w as unknown as Record<string, unknown>;
      if ("webkitRequestAnimationFrame" in w) legacy.webkitRequestAnimationFrame = request;
      if ("webkitCancelAnimationFrame" in w) legacy.webkitCancelAnimationFrame = cancel;
      if ("webkitCancelRequestAnimationFrame" in w) legacy.webkitCancelRequestAnimationFrame = cancel;
    }
    // 3D 的畫面要保留，截圖才讀得到
    const getCtx = HTMLCanvasElement.prototype.getContext as (...a: unknown[]) => unknown;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, opt?: unknown) {
      const o = /webgl/i.test(String(type)) ? { ...((opt && typeof opt === "object" ? opt : {}) as object), preserveDrawingBuffer: true } : opt;
      return getCtx.call(this, type, o);
    } as typeof HTMLCanvasElement.prototype.getContext;
    // 程式送的指標事件沒有真的指標：setPointerCapture 會丟錯（手寫板一按就錯）、鎖定滑鼠會被拒絕。試玩時不讓它們丟錯。
    // 試玩自己按下去的那一個指標（PROBE_POINTER，按下到放開之間）照瀏覽器的擷取：記下網頁要擷取的元件，之後的移動、放開送給它，
    // 放開之後解除、送 lostpointercapture（第十次外部審查 P3：原本從手寫板裡起筆、在旁邊放開，放開送給旁邊的元件，筆畫沒有結束）
    const PROBE_POINTER = 1;
    // probePressed：這次手勢還沒收尾（按下到解除擷取）；probeButtons：按鍵還按著（放開那一下之前）。
    // 按鍵已經放開（pointerup、mouseup 裡）時照規定不能再擷取（第十一次外部審查 P3）
    let probePressed = false;
    let probeButtons = false;
    // 照 Chromium：按下去的元素在送 click 之前被移除過（含搬到別處：append 會先移除），就不送 click（第十一次外部審查 P3）。
    // 從按下起記下網頁移除的節點（只看 document 底下，不含 shadow DOM 裡的搬動）
    // 回呼也要看（拖曳每一步之間會跑回呼、把紀錄拿走）：按下時記下按下去的元素和它所有的上層，移除的節點是其中之一就記下來
    const Watch = typeof MutationObserver === "function" ? MutationObserver : null;
    let downWatch: MutationObserver | null = null;
    let downChain = new Set<Node>();
    let downRemoved = false;
    let pendingCapture: Element | null = null;
    let captureTarget: Element | null = null;
    // 擷取的元件和它的上層（擷取時記下）：其中之一被移除（含搬走）就照 Chromium 在那一下解除擷取
    // （第十二次外部審查 P3：原本只看還在不在網頁裡，搬走的照樣收到放開）
    let captureChain = new Set<Node>();
    const chainOf = (n: Node | null) => {
      const s = new Set<Node>();
      for (; n; n = n.parentNode) s.add(n);
      return s;
    };
    const watchDown = (records: MutationRecord[] | undefined) => {
      for (const r of records ?? [])
        for (const n of Array.from(r.removedNodes)) {
          if (downChain.has(n)) downRemoved = true;
          if (pendingCapture && captureChain.has(n)) pendingCapture = null;
        }
    };
    const quiet = (orig: (id: number) => void, el: Element, id: number) => {
      try {
        orig.call(el, id);
      } catch (e) {
        if ((e as DOMException)?.name !== "NotFoundError") throw e;
      }
    };
    const setCapture = Element.prototype.setPointerCapture;
    const releaseCapture = Element.prototype.releasePointerCapture;
    const hasCapture = Element.prototype.hasPointerCapture;
    if (typeof setCapture === "function")
      Element.prototype.setPointerCapture = function (this: Element, id: number) {
        if (id !== PROBE_POINTER || !probePressed || !this.isConnected) quiet(setCapture, this, id);
        else if (probeButtons) {
          // 先處理還沒看的移除紀錄（例如剛把這個元件搬走），再登記新的擷取：不然舊紀錄會把新的擷取清掉（第十三次外部審查 P3）
          watchDown(downWatch?.takeRecords());
          pendingCapture = this;
          captureChain = chainOf(this);
        }
      };
    if (typeof releaseCapture === "function")
      Element.prototype.releasePointerCapture = function (this: Element, id: number) {
        if (id !== PROBE_POINTER || !probePressed) quiet(releaseCapture, this, id);
        else if (pendingCapture === this) pendingCapture = null;
      };
    if (typeof hasCapture === "function")
      Element.prototype.hasPointerCapture = function (this: Element, id: number) {
        return id === PROBE_POINTER && probePressed ? pendingCapture === this : hasCapture.call(this, id);
      };
    if (typeof Element.prototype.requestPointerLock === "function") {
      Element.prototype.requestPointerLock = function () {
        return Promise.resolve() as unknown as void;
      } as typeof Element.prototype.requestPointerLock;
    }
    // 試玩時靜音（子 agent 複查 P3：自動試玩把每個按鈕按一遍，有聲音的網頁會從看不見的那一份突然出聲）：
    // 影音一律 muted（網頁讀到的 muted 照它自己設的），Web Audio 的輸出接一個音量 0 的節點，朗讀不做
    if (typeof HTMLMediaElement === "function") {
      const mutedDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "muted");
      const wanted = new WeakMap<HTMLMediaElement, boolean>();
      if (mutedDesc?.get && mutedDesc.set) {
        const setMuted = mutedDesc.set;
        Object.defineProperty(HTMLMediaElement.prototype, "muted", {
          get(this: HTMLMediaElement) {
            return wanted.has(this) ? wanted.get(this) : mutedDesc.get!.call(this);
          },
          set(this: HTMLMediaElement, v: boolean) {
            wanted.set(this, !!v);
            setMuted.call(this, true);
          },
          configurable: true,
          enumerable: mutedDesc.enumerable,
        });
        // 靜音前先記下網頁原本的值（網頁照 muted 畫靜音圖示時，截圖和學生看到的一樣）
        const silence = (m: HTMLMediaElement) => {
          if (!wanted.has(m)) wanted.set(m, mutedDesc.get!.call(m) as boolean);
          setMuted.call(m, true);
        };
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
          silence(this);
          return play.call(this);
        };
        // 有 autoplay 屬性、沒呼叫 play() 的也一樣（play 事件不會往上傳，但捕獲階段收得到）
        doc.addEventListener("play", (e) => {
          if (e.target instanceof HTMLMediaElement) silence(e.target);
        }, true);
        // 沒放進文件、只設了 autoplay 的（new Audio() 再設 autoplay）
        const autoDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "autoplay");
        if (autoDesc?.get && autoDesc.set) {
          const setAuto = autoDesc.set;
          Object.defineProperty(HTMLMediaElement.prototype, "autoplay", {
            get: autoDesc.get,
            set(this: HTMLMediaElement, v: boolean) {
              if (v) silence(this);
              setAuto.call(this, v);
            },
            configurable: true,
            enumerable: autoDesc.enumerable,
          });
        }
        // setAttribute("autoplay")、toggleAttribute("autoplay") 開的也一樣
        const isAuto = (el: Element, name: unknown) => el instanceof HTMLMediaElement && String(name).toLowerCase() === "autoplay";
        const setAttr = Element.prototype.setAttribute;
        Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
          if (isAuto(this, name)) silence(this as HTMLMediaElement);
          return setAttr.call(this, name, value);
        };
        const toggleAttr = Element.prototype.toggleAttribute;
        if (typeof toggleAttr === "function") {
          Element.prototype.toggleAttribute = function (this: Element, name: string, force?: boolean) {
            const on = arguments.length > 1 ? toggleAttr.call(this, name, force) : toggleAttr.call(this, name);
            if (on && isAuto(this, name)) silence(this as HTMLMediaElement);
            return on;
          };
        }
      }
    }
    const BAC = (w as unknown as { BaseAudioContext?: { prototype: object } }).BaseAudioContext;
    const destDesc = BAC ? Object.getOwnPropertyDescriptor(BAC.prototype, "destination") : undefined;
    if (BAC && destDesc?.get) {
      const realDest = destDesc.get;
      const silent = new WeakMap<object, unknown>();
      const Offline = (w as unknown as { OfflineAudioContext?: new (...a: never[]) => object }).OfflineAudioContext;
      Object.defineProperty(BAC.prototype, "destination", {
        get(this: { createGain(): { gain: { value: number }; connect(d: unknown): void } }) {
          const real = realDest.call(this);
          // 離線算的（OfflineAudioContext）不改：算出來的結果要照實
          if (Offline && this instanceof Offline) return real;
          if (!silent.has(this)) {
            const g = this.createGain();
            g.gain.value = 0;
            g.connect(real);
            silent.set(this, g);
          }
          return silent.get(this);
        },
        configurable: true,
        enumerable: destDesc.enumerable,
      });
    }
    const speech = (w as unknown as { speechSynthesis?: { speak?: unknown } }).speechSynthesis;
    if (speech && typeof speech.speak === "function") speech.speak = () => undefined;

    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const clean = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();
    const visible = (e: Element) => {
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height) return false;
      const cs = getComputedStyle(e);
      return cs.visibility !== "hidden" && cs.display !== "none";
    };
    const refs = new Map<string, Element>();
    let nextRef = 0;
    const refOf = (e: Element) => {
      for (const [k, v] of refs) if (v === e) return k;
      const k = `p${++nextRef}`;
      refs.set(k, e);
      return k;
    };
    /** 元件的名稱（畫面上的字）：wb 元件的標籤、按鈕上的字、aria-label、title、placeholder、label 的字、沒有子元素的文字 */
    const namesOf = (e: Element): string[] => {
      const out: string[] = [];
      const add = (s: unknown) => {
        const t = clean(s);
        if (t) out.push(t);
      };
      if (e.classList.contains("wb-slider") || e.classList.contains("wb-readout")) add(e.querySelector(".wb-slider-label,.wb-readout-label")?.textContent);
      add(e.getAttribute("aria-label"));
      add(e.getAttribute("title"));
      add(e.getAttribute("placeholder"));
      const tag = e.localName;
      if (tag === "button" || tag === "a" || tag === "summary" || tag === "label" || e.getAttribute("role") === "button") add((e as HTMLElement).innerText ?? e.textContent);
      if (tag === "input" && /^(button|submit|reset)$/i.test((e as HTMLInputElement).type)) add((e as HTMLInputElement).value);
      if (!e.children.length && tag !== "script" && tag !== "style") add(e.textContent);
      return out;
    };
    /** 實際操作的對象：wb 的滑桿 → 裡面的 input；label → 它的控制項 */
    const controlOf = (e: Element): Element => {
      if (e.classList.contains("wb-slider")) return e.querySelector("input") ?? e;
      if (e.localName === "label") return (e as HTMLLabelElement).control ?? e;
      return e;
    };
    const find = (s: Record<string, unknown>): Element => {
      if (typeof s.ref === "string") {
        const e = refs.get(s.ref);
        if (!e || !e.isConnected) throw new Error("元件已經不在網頁裡");
        return e;
      }
      if (typeof s.selector === "string" && s.selector.trim()) {
        let e: Element | null;
        try {
          e = doc.querySelector(s.selector);
        } catch {
          throw new Error(`CSS 選擇器寫錯了：${s.selector}`);
        }
        if (!e) throw new Error(`找不到 ${s.selector}`);
        return e;
      }
      const want = clean(s.target);
      if (!want) throw new Error("要給 target（畫面上的字）或 selector");
      const all = Array.from(doc.body?.querySelectorAll("*") ?? []);
      const pick = (match: (n: string) => boolean) => {
        let fallback: Element | null = null;
        for (const e of all) {
          if (!namesOf(e).some(match)) continue;
          if (visible(e)) return e;
          fallback ??= e;
        }
        return fallback;
      };
      const e = pick((n) => n === want) ?? pick((n) => n.includes(want));
      if (!e) throw new Error(`畫面上找不到「${want}」`);
      return e;
    };
    const point = (e: Element, fx: number, fy: number): [number, number] => {
      const r = e.getBoundingClientRect();
      const c = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5);
      return [r.left + r.width * c(fx), r.top + r.height * c(fy)];
    };
    // button：按下、放開是左鍵（0）；pointermove 照 Pointer Events 的規定是 -1（沒有按鍵改變），mousemove 照 UI Events 是 0
    const fire = (t: EventTarget, type: string, x: number, y: number, buttons: number, button = type === "pointermove" ? -1 : 0) => {
      const init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, screenX: x, screenY: y, button, buttons };
      // click 照 Chromium 也是 PointerEvent，帶這次手勢的指標（第十一次外部審查 P3）
      const pointer = type.startsWith("pointer") || type.endsWith("pointercapture") || type === "click";
      // Chromium 實測：click 的 isPrimary 是 false（同一次的 pointerdown、pointerup 是 true）
      if (pointer && typeof PointerEvent === "function") t.dispatchEvent(new PointerEvent(type, { ...init, pointerId: PROBE_POINTER, pointerType: "mouse", isPrimary: type !== "click" }));
      else t.dispatchEvent(new MouseEvent(type, init));
    };
    // 照 Pointer Events 的「處理擷取」：要擷取的元件換了，先送 lostpointercapture 給原本的、再送 gotpointercapture 給新的
    // （原本的已經不在網頁裡時，lostpointercapture 送給 document）。button、buttons 照引起它的那一下（Chromium 實測：移動途中 -1／1，放開時 0／0）
    const processCapture = (x: number, y: number, button: number, buttons: number) => {
      watchDown(downWatch?.takeRecords());
      if (pendingCapture && !pendingCapture.isConnected) pendingCapture = null;
      if (pendingCapture === captureTarget) return;
      const was = captureTarget;
      captureTarget = pendingCapture;
      // lostpointercapture 送給原本擷取的元件；已經不在網頁裡時才送給 document（Chromium 實測：搬到別處的照樣送給它）
      if (was) fire(was.isConnected ? was : doc, "lostpointercapture", x, y, buttons, button);
      if (captureTarget) fire(captureTarget, "gotpointercapture", x, y, buttons, button);
    };
    // 試玩按下去的那一個指標：按下送給那一點的元素；之後的移動、放開有擷取就送給擷取的元件；放開之後解除擷取
    const press = (t: Element, x: number, y: number) => {
      probePressed = probeButtons = true;
      pendingCapture = captureTarget = null;
      captureChain = new Set();
      downWatch?.disconnect();
      downChain = chainOf(t);
      downRemoved = false;
      downWatch = Watch ? new Watch(watchDown) : null;
      downWatch?.observe(doc, { childList: true, subtree: true });
      fire(t, "pointerdown", x, y, 1);
      fire(t, "mousedown", x, y, 1);
    };
    const moveTo = (t: Element, x: number, y: number) => {
      processCapture(x, y, -1, 1);
      const to = captureTarget ?? t;
      fire(to, "pointermove", x, y, 1);
      fire(to, "mousemove", x, y, 1);
    };
    // 放開：照 Chromium 實測的順序 pointerup → mouseup → 解除擷取（lostpointercapture）→ click。
    // click 有擷取就送給擷取的元件，沒有就送給按下、放開兩個元素共同的上層（拖曳之後也送）
    const release = (down: Element, t: Element, x: number, y: number) => {
      processCapture(x, y, 0, 0);
      const captured = captureTarget;
      const to = captured ?? t;
      probeButtons = false;
      watchDown(downWatch?.takeRecords());
      // 放開前先記下事件的路徑（放開的元件和它的上層）：之後搬動了，再看 DOM 會看錯原本誰包住誰（第十二次外部審查 P3）
      const path: Node[] = [];
      for (let n: Node | null = to; n; n = n.parentNode) path.push(n);
      fire(to, "pointerup", x, y, 0);
      // 照 Chromium 實測：放開的元件（或它的上層）在 pointerup 裡被移除、搬走，mouseup 送給它原本的父元素；
      // 照紀錄的順序往上追：移除的是目前對象或它（原本的）上層，就換成那筆紀錄的父元素
      const upRecords = downWatch?.takeRecords() ?? [];
      watchDown(upRecords);
      let upTarget: Node = to;
      let level = 0;
      for (const r of upRecords)
        for (const n of Array.from(r.removedNodes))
          if (path.indexOf(n) >= level) {
            upTarget = r.target;
            level = path.indexOf(r.target);
            if (level < 0) level = path.length;
          }
      fire(upTarget, "mouseup", x, y, 0);
      pendingCapture = null;
      processCapture(x, y, 0, 0);
      probePressed = false;
      watchDown(downWatch?.takeRecords());
      downWatch?.disconnect();
      downWatch = null;
      downChain = new Set();
      if (downRemoved || !down.isConnected) return;
      // 共同的上層用調整後的放開對象算（放開的元件被移除了，用它原本的父元素；第十二次外部審查 P3：原本會算到 document）
      let target: Node = to;
      if (!captured) {
        target = down;
        while (!target.contains(upTarget) && target.parentNode) target = target.parentNode;
      }
      if (target.isConnected) fire(target, "click", x, y, 0);
    };
    const unpress = () => {
      probePressed = probeButtons = false;
      pendingCapture = captureTarget = null;
      captureChain = new Set();
      downWatch?.disconnect();
      downWatch = null;
      downChain = new Set();
    };
    // 那一點上面實際是哪個元素（蓋在上面、不收事件的標籤會被略過）；不在這個元件裡時就送給元件本身
    const hit = (e: Element, x: number, y: number) => {
      const h = typeof doc.elementFromPoint === "function" ? doc.elementFromPoint(x, y) : null;
      return h && (h === e || e.contains(h)) ? h : e;
    };
    const clickAt = (e: Element, fx = 0.5, fy = 0.5) => {
      const [x, y] = point(e, fx, fy);
      const t = hit(e, x, y);
      (t as HTMLElement).focus?.({ preventScroll: true });
      try {
        press(t, x, y);
        release(t, t, x, y);
      } finally {
        unpress();
      }
    };
    const drag = async (e: Element, pts: [number, number][]) => {
      const ps = pts.map(([fx, fy]) => point(e, fx, fy));
      let [px, py] = ps[0];
      const down = hit(e, px, py);
      try {
        press(down, px, py);
        for (const [x, y] of ps.slice(1)) {
          for (let k = 1; k <= 5; k++) {
            const ix = px + ((x - px) * k) / 5;
            const iy = py + ((y - py) * k) / 5;
            moveTo(hit(e, ix, iy), ix, iy);
            await sleep(16);
          }
          [px, py] = [x, y];
        }
        release(down, hit(e, px, py), px, py);
      } finally {
        unpress();
      }
    };
    const nativeSet = (proto: object, el: Element, v: string) => {
      const set = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (set) set.call(el, v);
      else (el as HTMLInputElement).value = v;
    };
    const changed = (el: Element) => {
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const setValue = (e: Element, v: unknown): string => {
      const c = controlOf(e);
      if (c instanceof HTMLInputElement) {
        if (c.type === "checkbox" || c.type === "radio") {
          const want = c.type === "radio" ? true : v === true || v === 1 || /^(true|on|1|yes|是|勾)$/i.test(clean(v));
          if (c.checked !== want) clickAt(c);
          return String(c.checked);
        }
        nativeSet(HTMLInputElement.prototype, c, String(v ?? ""));
        changed(c);
        return c.value;
      }
      if (c instanceof HTMLSelectElement) {
        const t = clean(v);
        const i = Array.from(c.options).findIndex((o) => o.value === t || clean(o.text) === t);
        if (i < 0) throw new Error(`選單裡沒有「${t}」`);
        c.selectedIndex = i;
        changed(c);
        return clean(c.options[i].text);
      }
      if (c instanceof HTMLTextAreaElement) {
        nativeSet(HTMLTextAreaElement.prototype, c, String(v ?? ""));
        changed(c);
        return c.value;
      }
      if ((c as HTMLElement).isContentEditable) {
        c.textContent = String(v ?? "");
        c.dispatchEvent(new Event("input", { bubbles: true }));
        return clean(c.textContent);
      }
      throw new Error("這個元件不能設值（只有滑桿、輸入框、勾選框、下拉選單）");
    };
    const readOf = (e: Element): string => {
      if (e.classList.contains("wb-slider")) return clean(e.querySelector(".wb-slider-value")?.textContent);
      if (e.classList.contains("wb-readout")) return clean(e.querySelector(".wb-readout-value")?.textContent);
      const c = controlOf(e);
      if (c instanceof HTMLInputElement) return c.type === "checkbox" || c.type === "radio" ? String(c.checked) : c.value;
      if (c instanceof HTMLSelectElement) return clean(c.options[c.selectedIndex]?.text);
      if (c instanceof HTMLTextAreaElement) return c.value;
      if (c instanceof HTMLCanvasElement) return `（canvas ${c.width}×${c.height}，內容要截圖才看得到）`;
      return clean((c as HTMLElement).innerText ?? c.textContent).slice(0, 500);
    };
    const runJs = async (code: string): Promise<string> => {
      let fn: () => unknown;
      try {
        fn = new Function(`return (${code}\n)`) as () => unknown;
      } catch {
        fn = new Function(code) as () => unknown;
      }
      let v = fn.call(w);
      if (v && typeof (v as Promise<unknown>).then === "function") {
        v = await Promise.race([v, sleep(5000).then(() => Promise.reject(new Error("逾時（5 秒）")))]);
      }
      let text: string;
      if (v === undefined) text = "undefined";
      else if (typeof v === "string") text = v;
      else {
        try {
          text = JSON.stringify(v) ?? String(v);
        } catch {
          text = String(v);
        }
      }
      return text.slice(0, 2000);
    };
    /** 看得到、能操作的元件（自動試玩用） */
    const list = () => {
      const out: Record<string, unknown>[] = [];
      for (const e of Array.from(doc.body?.querySelectorAll("*") ?? [])) {
        if (!visible(e)) continue;
        const name = (namesOf(e)[0] ?? "").slice(0, 40);
        const tag = e.localName;
        if (e.classList.contains("wb-slider")) {
          const i = e.querySelector("input");
          if (i && !i.disabled) out.push({ ref: refOf(e), kind: "range", name, min: Number(i.min), max: Number(i.max) });
        } else if (e.classList.contains("wb-sketch")) out.push({ ref: refOf(e.querySelector("canvas") ?? e), kind: "sketch", name: name || "手寫板" });
        else if (e.closest(".wb-slider,.wb-sketch")) continue;
        else if (tag === "button" && !(e as HTMLButtonElement).disabled) out.push({ ref: refOf(e), kind: "button", name: name || "按鈕" });
        else if (tag === "input") {
          const i = e as HTMLInputElement;
          if (i.disabled) continue;
          const label = clean(i.labels?.[0]?.textContent) || name || i.name || i.id;
          if (/^(button|submit)$/i.test(i.type)) out.push({ ref: refOf(e), kind: "button", name: i.value || label || "按鈕" });
          else if (i.type === "range" || i.type === "number") out.push({ ref: refOf(e), kind: i.type, name: label, min: i.min === "" ? null : Number(i.min), max: i.max === "" ? null : Number(i.max), value: Number(i.value) });
          else if (i.type === "checkbox" || i.type === "radio") out.push({ ref: refOf(e), kind: i.type, name: label });
        } else if (tag === "select" && !(e as HTMLSelectElement).disabled) {
          const s = e as HTMLSelectElement;
          out.push({ ref: refOf(e), kind: "select", name: clean(s.labels?.[0]?.textContent) || name, options: Array.from(s.options).slice(0, 5).map((o) => clean(o.text)) });
        } else if (tag === "canvas") out.push({ ref: refOf(e), kind: "canvas", name: e.id || "canvas" });
      }
      return out;
    };

    /** 網頁裡自己畫一張圖：複製整份文件，canvas、影片換成當下的畫面，放進 SVG 的 foreignObject 再畫成 PNG */
    const capture = async (o: Record<string, unknown>) => {
      const de = doc.documentElement;
      const maxW = Math.min(4000, typeof o.maxWidth === "number" ? o.maxWidth : 2400);
      const maxH = Math.min(8000, typeof o.maxHeight === "number" ? o.maxHeight : 3600);
      const fullW = Math.max(de.clientWidth, de.scrollWidth);
      const fullH = Math.max(de.scrollHeight, doc.body?.scrollHeight ?? 0, de.clientHeight);
      let crop: { x: number; y: number; w: number; h: number } | null = null;
      if (o.target != null || o.selector != null) {
        const t = find(o);
        const r = t.getBoundingClientRect();
        crop = { x: Math.max(0, r.left + w.scrollX), y: Math.max(0, r.top + w.scrollY), w: Math.max(1, r.width), h: Math.max(1, r.height) };
      }
      const clone = de.cloneNode(true) as HTMLElement;
      const src = [de, ...Array.from(de.querySelectorAll("*"))];
      const dst = [clone, ...Array.from(clone.querySelectorAll("*"))];
      const drop: Element[] = [];
      const imgFrom = (s: Element, d: Element, url: string) => {
        const im = doc.createElement("img");
        im.src = url;
        im.className = (s as HTMLElement).className;
        const cs = getComputedStyle(s);
        const r = s.getBoundingClientRect();
        im.setAttribute("style", (d.getAttribute("style") ?? "") + `;width:${r.width}px;height:${r.height}px;display:${cs.display === "inline" ? "inline-block" : cs.display}`);
        d.replaceWith(im);
      };
      for (let i = 0; i < src.length && i < dst.length; i++) {
        const s = src[i];
        const d = dst[i];
        const tag = s.localName;
        if (tag === "script" || tag === "noscript") {
          drop.push(d);
          continue;
        }
        try {
          if (s instanceof HTMLCanvasElement) imgFrom(s, d, s.toDataURL("image/png"));
          else if (s instanceof HTMLVideoElement && s.videoWidth) {
            const c = doc.createElement("canvas");
            c.width = s.videoWidth;
            c.height = s.videoHeight;
            c.getContext("2d")?.drawImage(s, 0, 0);
            imgFrom(s, d, c.toDataURL("image/png"));
          } else if (s instanceof HTMLImageElement && /^blob:/i.test(s.currentSrc || s.src) && s.naturalWidth) {
            const c = doc.createElement("canvas");
            c.width = s.naturalWidth;
            c.height = s.naturalHeight;
            c.getContext("2d")?.drawImage(s, 0, 0);
            (d as HTMLImageElement).src = c.toDataURL("image/png");
          } else if (s instanceof HTMLInputElement) {
            if (s.type === "checkbox" || s.type === "radio") d.toggleAttribute("checked", s.checked);
            else d.setAttribute("value", s.value);
          } else if (s instanceof HTMLSelectElement) Array.from((d as HTMLSelectElement).options).forEach((op, j) => op.toggleAttribute("selected", j === s.selectedIndex));
          else if (s instanceof HTMLTextAreaElement) d.textContent = s.value;
        } catch {
          /* 讀不到的就照原樣 */
        }
        if (!(s instanceof HTMLElement) || s === de || s === doc.body) continue;
        const cs = getComputedStyle(s);
        // position: fixed 的照當下的位置畫（SVG 裡的 fixed 不會畫出來）
        if (cs.position === "fixed") {
          const r = s.getBoundingClientRect();
          (d as HTMLElement).style.cssText += `;position:absolute;left:${r.left + w.scrollX}px;top:${r.top + w.scrollY}px;right:auto;bottom:auto;width:${r.width}px;height:${r.height}px;margin:0;transform:none`;
        }
        // 捲動過的區塊照捲動的位置畫（複製出來的會回到最上面）
        if ((s.scrollTop || s.scrollLeft) && d instanceof HTMLElement) {
          const shift = `translate(${-s.scrollLeft}px,${-s.scrollTop}px)`;
          d.style.overflow = "hidden";
          for (const k of Array.from(d.children) as HTMLElement[]) k.style.transform = `${shift} ${k.style.transform || ""}`.trim();
        }
      }
      for (const d of drop) d.remove();
      const xml = new XMLSerializer().serializeToString(clone);
      const W = Math.min(fullW, maxW);
      const H = Math.min(fullH, maxH);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${fullW}" height="${fullH}"><foreignObject x="0" y="0" width="${fullW}" height="${fullH}">${xml}</foreignObject></svg>`;
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("網頁轉成圖失敗"));
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      });
      const area = crop ?? { x: 0, y: 0, w: W, h: H };
      const cw = Math.max(1, Math.round(Math.min(area.w, maxW)));
      const ch = Math.max(1, Math.round(Math.min(area.h, maxH)));
      const c = doc.createElement("canvas");
      c.width = cw;
      c.height = ch;
      const g = c.getContext("2d");
      if (!g) throw new Error("網頁轉成圖失敗（沒有 canvas）");
      const bg = getComputedStyle(doc.body ?? de).backgroundColor;
      g.fillStyle = !bg || bg === "rgba(0, 0, 0, 0)" || bg === "transparent" ? getComputedStyle(de).backgroundColor || "#ffffff" : bg;
      if (g.fillStyle === "rgba(0, 0, 0, 0)") g.fillStyle = "#ffffff";
      g.fillRect(0, 0, cw, ch);
      g.drawImage(img, area.x, area.y, cw, ch, 0, 0, cw, ch);
      return { dataUrl: c.toDataURL("image/png"), w: cw, h: ch, fullW, fullH, overflow: de.scrollWidth > de.clientWidth + 1 };
    };

    const step = async (s: Record<string, unknown>): Promise<unknown> => {
      switch (s.action) {
        case "list":
          return list();
        case "set":
          return setValue(find(s), s.value);
        case "click": {
          const e = find(s);
          e.scrollIntoView?.({ block: "nearest" });
          clickAt(controlOf(e));
          return "ok";
        }
        case "pointer": {
          const e = find(s);
          e.scrollIntoView?.({ block: "nearest" });
          const pts = (Array.isArray(s.points) ? s.points : [[0.5, 0.5]])
            .filter((p): p is [number, number] => Array.isArray(p) && p.length === 2)
            .slice(0, 50)
            .map(([x, y]) => [Number(x), Number(y)] as [number, number]);
          if (!pts.length) throw new Error("points 要是 [[x, y], …]（元件裡 0～1 的比例）");
          if (pts.length === 1) clickAt(e, pts[0][0], pts[0][1]);
          else await drag(e, pts);
          return "ok";
        }
        case "key": {
          const key = clean(s.key);
          if (!key) throw new Error("要給 key（例如 ArrowLeft、Space、a）");
          const t = s.target != null || s.selector != null ? find(s) : doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : doc.body;
          const k = key === "Space" ? " " : key;
          const code = key === "Space" || key === " " ? "Space" : /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^[0-9]$/.test(key) ? `Digit${key}` : key;
          const init = { key: k, code, bubbles: true, cancelable: true, composed: true };
          (t ?? doc.body).dispatchEvent(new KeyboardEvent("keydown", init));
          const hold = typeof s.hold_ms === "number" ? Math.min(5000, Math.max(0, s.hold_ms)) : 0;
          if (hold) await sleep(hold);
          (t ?? doc.body).dispatchEvent(new KeyboardEvent("keyup", init));
          return "ok";
        }
        case "read":
          return readOf(find(s));
        case "js":
          return runJs(String(s.code ?? ""));
        case "rect": {
          const r = find(s).getBoundingClientRect();
          return { x: r.left, y: r.top, w: r.width, h: r.height };
        }
        case "screenshot":
          return capture(s);
        default:
          throw new Error(`不認得的動作：${String(s.action)}`);
      }
    };
    w.addEventListener("message", (e: MessageEvent) => {
      if (e.source !== w.parent) return;
      const d = e.data as Record<string, unknown> | null;
      if (!d || d.__wbProbe !== 1 || typeof d.id !== "number" || !d.step || typeof d.step !== "object") return;
      const id = d.id;
      void step(d.step as Record<string, unknown>).then(
        (result) => post({ type: "probe", id, ok: true, result }),
        (err) => post({ type: "probe", id, ok: false, error: short((err as Error)?.message ?? err, 300) }),
      );
    });
  };
  if (boot.probe && inApp) setupProbe();

  w.wb = Object.freeze({
    inApp,
    params: Object.freeze(params),
    saved: boot.saved ?? null,
    slider,
    button,
    readout,
    panel,
    math,
    sketchPad,
    report,
    save,
  });
}
