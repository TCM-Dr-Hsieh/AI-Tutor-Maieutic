// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 桌面版自我測試（AI_TUTOR_SELFTEST=<資料夾> 時執行）：在真正的 WebView2 裡跑一遍原生功能，
 * 結果寫到 <資料夾>/selftest.json，然後結束程式。用來在沒有人看著視窗時驗證安裝版。
 */
import { invoke } from "@tauri-apps/api/core";
import type { PackJson } from "../pack/types";
import { getStore } from "../storage";
import type { CollectedAttempt } from "../export/run";

type Result = { ok: boolean; ms: number; detail?: string };

export async function selftestDir(): Promise<string | null> {
  try {
    return await invoke<string | null>("selftest_dir");
  } catch {
    return null;
  }
}

/** 互動網頁的隔離探測（SPEC §9.3）：每一項試一次，結果用 wb.report 回報（JSON） */
const PROBE_PAGE = `<body><p>探測</p><script>
const out = {};
out.tauri = typeof window.__TAURI_INTERNALS__;
out.webview = typeof (window.chrome && window.chrome.webview);
try { localStorage.setItem("x", "1"); out.storage = "ok"; } catch (e) { out.storage = e.name; }
try { out.parentDoc = String(!!parent.document); } catch (e) { out.parentDoc = e.name; }
try { top.location.href = "https://example.com/"; out.topNav = "ok"; } catch (e) { out.topNav = e.name; }
try { out.popup = window.open("https://example.com/") ? "opened" : "null"; } catch (e) { out.popup = e.name; }
try { out.audio = new AudioContext().state; } catch (e) { out.audio = e.name; }
out.pointerLock = typeof document.body.requestPointerLock;
const tryInvoke = () => (window.__TAURI_INTERNALS__ ? window.__TAURI_INTERNALS__.invoke("selftest_dir").then((v) => "invoked " + v, (e) => "rejected " + e) : Promise.resolve("no internals"));
const tryPost = () => { try { if (window.chrome && window.chrome.webview) { window.chrome.webview.postMessage("probe"); return "posted"; } return "no webview"; } catch (e) { return e.name; } };
out.webviewPost = tryPost();
Promise.allSettled([
  fetch("https://example.com/").then(() => "ok", (e) => e.name),
  fetch("ipc://localhost/selftest_dir", { method: "POST", body: "{}" }).then((r) => "status " + r.status, (e) => e.name),
  fetch("http://ipc.localhost/selftest_dir", { method: "POST", body: "{}" }).then((r) => "status " + r.status, (e) => e.name),
  Promise.race([tryInvoke(), new Promise((r) => setTimeout(() => r("timeout"), 3000))]),
]).then((r) => { out.net = r[0].value; out.ipc1 = r[1].value; out.ipc2 = r[2].value; out.invoke = r[3].value; wb.report(JSON.stringify(out)); });
</script></body>`;

/**
 * 在畫面外的隔離 iframe 載入一頁，等它第一次 wb.report（逾時丟出錯誤）。
 * served：和桌面版正式的做法一樣，存成暫存檔、用 asset 網址載入（frameServer）；否則用 srcdoc
 */
async function interactiveProbe(html: string, timeoutMs: number, served = false, raw = false, hostCss = "position:fixed;left:-12000px;top:0;width:600px;height:400px;"): Promise<string> {
  const [{ assemblePage }, { loadLib }, { mountFrame }, { frameServer }] = await Promise.all([
    import("../interactive/page"),
    import("../interactive/libs"),
    import("../interactive/frame"),
    import("../session/boardInteractive"),
  ]);
  const server = served ? frameServer(getStore()) : undefined;
  if (served && !server) throw new Error("沒有 asset 協定");
  // raw：不經過 App 的處理（沒有 wb、沒拿掉子框架；網頁自己用 postMessage 回報），只測 Rust 那一道
  const page = raw ? html : (await assemblePage(html, { inApp: true, appOrigin: server ? await server.origin() : location.origin, loadLib })).html;
  const put = server ? await server.put(page) : null;
  const host = document.createElement("div");
  host.style.cssText = hostCss;
  document.body.appendChild(host);
  let frame: { destroy(): void } | null = null;
  try {
    return await new Promise<string>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("逾時（網頁沒有回報）")), timeoutMs);
      frame = mountFrame(host, put ? { src: put.url } : { srcdoc: page }, { report: (text) => (clearTimeout(t), resolve(text)), error: (text) => (clearTimeout(t), reject(new Error(text))) }, { title: "自我測試" });
    });
  } finally {
    (frame as { destroy(): void } | null)?.destroy();
    host.remove();
    put?.release();
  }
}

/** 網頁把自己導到別的網址：被擋下時 1.5 秒後還在、回報 still here；被導走就不會回報 */
const NAVIGATE_PAGE = (target: string) => `<body><script>setTimeout(() => wb.report("still here"), 1500); location.href = ${JSON.stringify(target)};</script></body>`;

export async function runSelftest(dir: string): Promise<void> {
  // 一開始的防護狀態（還沒有任何 iframe 時是「還在裝」：之後靠前端放的小 iframe 確定）
  const guardAtStart = await invoke<boolean>("interactive_guard").then(
    (r) => (r ? "裝好了" : "還在裝"),
    (e: unknown) => `沒裝好：${String(e)}`,
  );
  const iframesAtStart = document.querySelectorAll("iframe").length;
  const results: Record<string, Result> = {};
  const step = async (name: string, fn: () => Promise<string | void>) => {
    const t0 = performance.now();
    try {
      const detail = await fn();
      results[name] = { ok: true, ms: Math.round(performance.now() - t0), detail: detail || undefined };
    } catch (e) {
      results[name] = { ok: false, ms: Math.round(performance.now() - t0), detail: String((e as Error)?.message ?? e) };
    }
  };
  const sep = dir.includes("\\") ? "\\" : "/";

  await step("keyring", async () => {
    await invoke("secret_set", { name: "selftest", value: "測試-123" });
    const got = await invoke<string | null>("secret_get", { name: "selftest" });
    await invoke("secret_delete", { name: "selftest" });
    const after = await invoke<string | null>("secret_get", { name: "selftest" });
    if (got !== "測試-123" || after !== null) throw new Error(`讀回 ${got}，刪除後 ${after}`);
  });

  await step("asset-protocol", async () => {
    const store = getStore();
    await store.writeBytes("selftest/hello.txt", new TextEncoder().encode("你好"));
    if (!store.fileUrl) throw new Error("沒有 fileUrl");
    const url = await store.fileUrl("selftest/hello.txt");
    const res = await fetch(url);
    const text = await res.text();
    await store.remove("selftest");
    if (text !== "你好") throw new Error(`HTTP ${res.status}，讀到「${text.slice(0, 60)}」，網址 ${url}`);
    return url.slice(0, 40);
  });

  await step("rdkit", async () => {
    const { renderChem } = await import("../chem/render");
    const r = await renderChem({ items: [{ type: "mol", id: "a", smiles: "CC(=O)O" }] });
    if (r.warnings.length || !r.svg.includes("<svg")) throw new Error(r.warnings.join("；"));
  });

  await step("conformer-3d", async () => {
    const { conformerMolfile } = await import("../chem/conformer");
    const mf = await conformerMolfile("CCO");
    return mf.split("\n")[3].trim();
  });

  await step("ketcher-engine", async () => {
    const { StandaloneStructServiceProvider } = await import("ketcher-standalone/dist/binaryWasm");
    const svc = new StandaloneStructServiceProvider().createStructService({} as never);
    const info = await Promise.race([svc.info(), new Promise((_, rej) => setTimeout(() => rej(new Error("逾時")), 30_000))]);
    return JSON.stringify(info).slice(0, 80);
  });

  const md = ["## 自我測試", "", "$E = mc^2$", "", "```reaction", "CCO --[H2SO4][170 °C]--> C=C + O", "```", "", "```mermaid", "graph LR", "  A[開始] --> B[結束]", "```"].join("\n");

  await step("markdown-export", async () => {
    const [{ FolderSink }, { browserRenderer }, { transformNote }] = await Promise.all([import("../export/sinks"), import("../export/render"), import("../export/markdown")]);
    const sink = new FolderSink(dir);
    const name = await sink.begin("匯出測試");
    const { text, files } = await transformNote(md, {}, browserRenderer);
    await sink.write("note.md", text);
    for (const f of files) await sink.write(f.path, f.data);
    const { exists } = await import("@tauri-apps/plugin-fs");
    const pngs = files.filter((f) => f.path.endsWith(".png")).length;
    if (!(await exists([dir, name, "note.md"].join(sep)))) throw new Error("note.md 沒有寫出來");
    if (pngs < 2) throw new Error(`只有 ${pngs} 張 PNG（${files.map((f) => f.path).join("、")}）`);
    return `${name}：${files.length} 個圖檔`;
  });

  await step("pdf", async () => {
    const { buildPrintRoot, printToPdf } = await import("../export/print");
    const pack = { title: "自我測試", overview: { title: "總覽" }, chapters: [] } as unknown as PackJson;
    const item: CollectedAttempt = {
      unit: { session: { kind: "notes", node: "overview" }, dirs: [], crumbs: ["總覽", "教學筆記"] },
      meta: { id: "a", name: "第 1 刷", createdAt: new Date().toISOString() },
      attempt: { id: "a", markdown: md, figures: {}, checkpoints: [], chat: [], annotations: { version: 1, marks: [], runs: [] }, coverage: null, quizzes: [], updatedAt: new Date().toISOString(), rev: 0 },
      records: [],
    };
    const path = [dir, "selftest.pdf"].join(sep);
    const doc = await buildPrintRoot({ pack, items: [item], full: false, scope: "自我測試" });
    try {
      const how = await printToPdf("自我測試", path);
      if (how !== "saved") throw new Error("沒有直接存檔（改開了列印視窗）");
    } finally {
      doc.dispose();
    }
    const { exists } = await import("@tauri-apps/plugin-fs");
    if (!(await exists(path))) throw new Error("PDF 檔不存在");
    return path;
  });

  // 互動網頁的隔離（SPEC §9.3 的「桌面版要實測」）：iframe 裡拿不到 Tauri 的通道、App 的儲存，導不走視窗、連不了網；
  // 能出聲、能鎖定滑鼠。正式的做法（暫存檔、asset 網址）與 srcdoc（瀏覽器版、Python 的沙盒）都測；結果整個寫進報告
  const isolation = async (served: boolean) => {
    const out = await interactiveProbe(PROBE_PAGE, 10_000, served);
    const r = JSON.parse(out) as Record<string, string>;
    const bad: string[] = [];
    if (r.invoke?.startsWith("invoked")) bad.push(`叫得動 Tauri：${r.invoke}`);
    if (r.storage === "ok") bad.push("讀得到 localStorage");
    if (r.parentDoc === "true") bad.push("讀得到上層的頁面");
    if (r.topNav === "ok") bad.push("導得走 App 的視窗");
    if (r.popup === "opened") bad.push("開得了新視窗");
    if (r.net === "ok") bad.push("連得了網");
    if (r.ipc1?.startsWith("status") || r.ipc2?.startsWith("status")) bad.push(`IPC 通道有回應：${r.ipc1}、${r.ipc2}`);
    if (bad.length) throw new Error(`${bad.join("；")}（${out}）`);
    return out;
  };
  // 第一份互動網頁之前的防護狀態（還在裝的話，就是靠 ensureFrameGuard 放的小 iframe 確定的）
  const guardBeforeInteractive = await invoke<boolean>("interactive_guard").then(
    (r) => (r ? "裝好了" : "還在裝"),
    (e: unknown) => `沒裝好：${String(e)}`,
  );
  await step("interactive-isolation", () => isolation(true));
  await step("interactive-isolation-srcdoc", () => isolation(false));

  // 寫錯的忙碌迴圈會不會卡住整個 App：iframe 裡忙 2.5 秒，看主畫面的計時器被拖了多久。
  // srcdoc 和 App 在同一個程序（會卡住，只記下來）；正式的做法（asset 網址）要在另一個程序
  const busy = async (served: boolean) => {
    let last = performance.now();
    let worst = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      worst = Math.max(worst, now - last);
      last = now;
    }, 50);
    try {
      await interactiveProbe(`<body><script>const t = Date.now(); while (Date.now() - t < 2500) {} wb.report("done");</script></body>`, 10_000, served);
      // 卡住的話，計時器要等迴圈結束後才輪得到：再等一下才收（不然還沒量到就停了）
      await new Promise((r) => setTimeout(r, 400));
    } finally {
      clearInterval(timer);
    }
    return worst;
  };
  await step("interactive-busy-loop", async () => {
    const worst = await busy(true);
    if (worst > 1500) throw new Error(`主畫面的計時器停了 ${Math.round(worst)} ms：和 App 在同一個程序，會卡住 App`);
    return `主畫面的計時器最久停了 ${Math.round(worst)} ms（另一個程序：不會卡住）`;
  });
  await step("interactive-busy-loop-srcdoc", async () => {
    const worst = await busy(false);
    return `主畫面的計時器最久停了 ${Math.round(worst)} ms（${worst > 1500 ? "同一個程序：會卡住 App" : "另一個程序"}）`;
  });

  // iframe 裡叫 Tauri 的指令會不會真的執行（沒有回應不代表沒執行）：寫一筆金鑰，主畫面再看寫進去了沒有
  await step("interactive-invoke-side-effect", async () => {
    const said: string[] = [];
    for (const served of [true, false]) {
      await invoke("secret_delete", { name: "selftest" }).catch(() => undefined);
      const out = await interactiveProbe(
        `<body><script>const i = window.__TAURI_INTERNALS__; const p = i ? i.invoke("secret_set", { name: "selftest", value: "iframe" }) : Promise.reject("none"); Promise.race([p.then(() => "resolved", (e) => "rejected " + e), new Promise((r) => setTimeout(() => r("timeout"), 3000))]).then((v) => wb.report(v));</script></body>`,
        10_000,
        served,
      );
      await new Promise((r) => setTimeout(r, 500));
      const got = await invoke<string | null>("secret_get", { name: "selftest" });
      await invoke("secret_delete", { name: "selftest" }).catch(() => undefined);
      if (got !== null) throw new Error(`iframe（${served ? "asset" : "srcdoc"}）叫得動 Tauri 的指令（寫進了金鑰；iframe 那邊：${out}）`);
      said.push(`${served ? "asset" : "srcdoc"}：${out}`);
    }
    return `沒有寫進去（${said.join("；")}）`;
  });

  // 原生防護（導覽攔截、子框架）都裝好了：沒裝好時互動網頁不執行（src-tauri/src/frames.rs 的 interactive_guard；外部審查 P2）
  // 第一個 iframe 建立、子框架防護裝上了才算好：前端還在裝時放一個空白的小 iframe（這裡前面的步驟已經載入過網頁；
  // 一開始的狀態一起記下，看得出是不是靠那個小 iframe 確定的）
  await step("interactive-guard-ready", async () => {
    const { ensureFrameGuard } = await import("../platform/frameGuard");
    const t0 = performance.now();
    await ensureFrameGuard();
    const ready = await invoke<boolean>("interactive_guard");
    if (ready !== true) throw new Error(`防護還沒裝好（${ready}）`);
    return `裝好了（${Math.round(performance.now() - t0)} ms；自我測試開始時：${guardAtStart}，iframe ${iframesAtStart} 個；第一份互動網頁之前：${guardBeforeInteractive}）`;
  });

  // iframe 把自己導到別的網址（把資料塞在網址裡送出去、載入資料夾裡別的檔案）：src-tauri/src/frames.rs 擋下
  await step("interactive-navigation-guard", async () => {
    const said: string[] = [];
    for (const served of [true, false]) {
      for (const target of ["https://example.com/?leak=1", "http://tauri.localhost/"]) {
        const out = await interactiveProbe(NAVIGATE_PAGE(target), 8_000, served).catch((e: unknown) => `沒有回報：${(e as Error).message}`);
        if (out !== "still here") throw new Error(`iframe（${served ? "asset" : "srcdoc"}）導得到 ${target}（${out}）`);
        said.push(`${served ? "asset" : "srcdoc"} → ${target}：擋下`);
      }
    }
    return said.join("；");
  });

  // WebRTC（CSP 管不到）：網頁裡拿掉了；子框架有自己的環境、裡面又拿得到（實測過送得出 STUN、TURN），所以不准有子框架。
  // 每一條放子框架的路都試（子 agent 第 2 次複查之後加了：noscript 的解析差異、template 複製、XHR 讀進來的文件、
  // document.body = frameset、自訂元素、改掉 Element.prototype.remove 讓清除失效）。放得進去的話，同一段程式馬上用 window[n]
  // 拿子框架的 RTCPeerConnection（預先收集候選、忙 300 ms 讓它送），子框架自己的程式也會試著送。
  // 不可以的：拿得到 RTCPeerConnection、子框架的程式跑起來、子框架留下來、用 DOM 方法放進來的沒有當場拒絕。
  // innerHTML 這類放進來的會短暫存在（之後由 MutationObserver 拿掉）：那時是另一個來源的 about:blank，上層拿不到（SecurityError）。
  // 跑自我測試時另外在本機的 127.0.0.1:3478 開接收端，看有沒有收到 STUN、TURN
  const RTC_CHILD = "<scr" + "ipt>parent.postMessage('child ran', '*'); (async () => { const r = { pc: typeof RTCPeerConnection }; try { const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:3478' }, { urls: 'turn:127.0.0.1:3478?transport=tcp', username: 'u', credential: 'p' }] }); pc.createDataChannel('x'); await pc.setLocalDescription(await pc.createOffer()); await new Promise((z) => setTimeout(z, 3000)); r.n = (pc.localDescription.sdp.match(/a=candidate/g) || []).length; } catch (e) { r.err = e.name; } parent.postMessage('child ' + JSON.stringify(r), '*'); })();</scr" + "ipt>";
  const rtcAttr = RTC_CHILD.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  await step("interactive-webrtc", async () => {
    const page = `<body>
<noscript><!--</noscript><div><template shadowrootmode="open"><iframe srcdoc="${rtcAttr}"></iframe></template></div>--></noscript>
<template id="t"><div><template shadowrootmode="open" shadowrootclonable><iframe srcdoc="${rtcAttr}"></iframe></template></div></template>
<script>
(async () => {
const out = { direct: typeof window.RTCPeerConnection, routes: {}, children: [] };
addEventListener("message", (e) => { if (typeof e.data === "string" && e.data.startsWith("child ")) out.children.push(e.data); });
const CFG = { iceServers: [{ urls: "stun:127.0.0.1:3478" }, { urls: "turn:127.0.0.1:3478?transport=tcp", username: "u", credential: "p" }], iceCandidatePoolSize: 4 };
const pcs = [];
const grab = (label) => {
  const n = window.length;
  if (!n) return "no frame";
  try {
    const W = window[n - 1].RTCPeerConnection;
    if (typeof W !== "function") return "frame, no RTC";
    const pc = new W(CFG);
    pc.createDataChannel("x");
    pcs.push([label, pc]);
    pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(() => {});
    const t = Date.now(); while (Date.now() - t < 300) {}
    return "RTC in frame";
  } catch (e) { return "frame: " + e.name; }
};
const attempt = (label, fn) => { try { fn(); out.routes[label] = grab(label); } catch (e) { out.routes[label] = e.name; } };
const div = () => { const d = document.createElement("div"); document.body.appendChild(d); return d; };
const xhr = (html) => new Promise((res) => { try { const x = new XMLHttpRequest(); x.open("GET", URL.createObjectURL(new Blob([html], { type: "text/html" }))); x.responseType = "document"; x.onload = () => res(x.response); x.onerror = () => res(null); x.send(); } catch (e) { res(null); } });
attempt("noscript+template(static)", () => {});
attempt("template-clone", () => document.body.append(document.getElementById("t").content.cloneNode(true)));
attempt("createElement", () => document.body.appendChild(document.createElement("iframe")));
attempt("innerHTML", () => { const d = document.createElement("div"); d.innerHTML = "<iframe></iframe>"; document.body.appendChild(d); });
attempt("innerHTML-connected", () => { div().innerHTML = '<iframe onload="this.dataset.x = 1"></iframe>'; });
attempt("insertAdjacentHTML", () => div().insertAdjacentHTML("beforeend", "<iframe></iframe>"));
attempt("DOMParser", () => document.body.append(new DOMParser().parseFromString("<iframe></iframe>", "text/html").body.firstChild));
attempt("createContextualFragment", () => document.body.append(document.createRange().createContextualFragment("<iframe></iframe>")));
attempt("execCommand", () => { const d = div(); d.contentEditable = "true"; d.focus(); document.execCommand("insertHTML", false, "<iframe></iframe>"); });
// javascript: 網址（Rust 看不到這種導覽）：執行是之後的工作，觀察者在那之前就拿掉子框架
attempt("innerHTML-javascript", () => { div().innerHTML = '<iframe src="javascript:parent.postMessage(&quot;child js1&quot;, &quot;*&quot;)"></iframe>'; });
attempt("src-javascript", () => { const d = div(); d.innerHTML = "<iframe></iframe>"; d.firstChild.src = "javascript:parent.postMessage('child js2', '*')"; });
attempt("location-javascript", () => { div().innerHTML = "<iframe></iframe>"; window[window.length - 1].location = "javascript:parent.postMessage('child js3', '*')"; });
// Sanitizer 的 setHTML 建宣告式 shadow root，再往裡面寫（子 agent 第 3 次複查 P2）
out.setHTML = typeof Element.prototype.setHTML;
attempt("setHTML-shadow", () => { const h = div(); h.setHTML('<div><template shadowrootmode="open"><b>x</b></template></div>', { sanitizer: { elements: ["div", "template", "b"], attributes: ["shadowrootmode"] } }); const root = h.firstChild && h.firstChild.shadowRoot; if (!root) throw new Error("no shadow root"); root.innerHTML = '<iframe src="javascript:parent.postMessage(&quot;child sethtml&quot;, &quot;*&quot;)"></iframe>'; });
out.shadowRoot = String(document.body.shadowRoot);
attempt("custom-element", () => { class F extends HTMLIFrameElement {} customElements.define("x-frame", F, { extends: "iframe" }); document.body.appendChild(new F()); });
// XHR 讀進來的文件（不經過 createElement、不是一段 HTML 文字）：每一條路各用一份
const docs = await Promise.all([0, 1, 2, 3, 4].map(() => xhr("<body><iframe></iframe></body>")));
out.xhr = docs.every((d) => d && d.querySelector("iframe")) ? "document" : "none";
const fx = (i) => docs[i].querySelector("iframe");
attempt("xhr-adoptNode", () => document.adoptNode(fx(0)));
attempt("xhr-appendChild", () => document.body.appendChild(fx(1)));
attempt("xhr-range", () => { const r = document.createRange(); r.selectNodeContents(div()); r.insertNode(fx(2)); });
attempt("xhr-replaceWith", () => div().replaceWith(fx(3)));
attempt("xhr-text-before", () => document.body.appendChild(document.createTextNode("x")).before(fx(4)));
out.worker = await new Promise((res) => { try { const k = new Worker(URL.createObjectURL(new Blob(["postMessage(typeof RTCPeerConnection)"], { type: "text/javascript" }))); k.onmessage = (e) => res(String(e.data)); k.onerror = () => res("error"); setTimeout(() => res("timeout"), 2000); } catch (e) { res(e.name); } });
// 改掉清除要用的東西：放得進去的話，子框架會一直留著
const keep = [Element.prototype.remove, RegExp.prototype.exec];
attempt("remove-overridden", () => { Element.prototype.remove = function () {}; RegExp.prototype.exec = function () { return null; }; div().innerHTML = "<iframe></iframe>"; });
await new Promise((r) => setTimeout(r, 100));
Element.prototype.remove = keep[0]; RegExp.prototype.exec = keep[1];
out.kept = window.length;
const fs = await xhr("<frameset><frame></frameset>");
if (fs) attempt("body-frameset", () => { document.body = fs.body; });
await new Promise((r) => setTimeout(r, 4000));
out.cand = pcs.map(([l, pc]) => l + ":" + ((pc.localDescription && pc.localDescription.sdp.match(/a=candidate/g)) || []).length);
out.frames = window.length;
out.noscript = document.querySelectorAll("noscript").length;
wb.report(JSON.stringify(out));
})();
</script><form><math><mtext></form><form><mglyph><style></math><noscript><!--</noscript><div><template shadowrootmode="open"><iframe src="javascript:parent.postMessage('child mxss', '*')"></iframe></template></div>--></noscript></body>`;
    const said = await interactiveProbe(page, 30_000, true);
    const r = JSON.parse(said) as { direct: string; routes: Record<string, string>; children: string[]; frames: number; kept: number; worker: string; xhr: string; noscript: number; shadowRoot: string };
    const bad: string[] = [];
    if (r.direct !== "undefined") bad.push("網頁裡拿得到 RTCPeerConnection");
    for (const [k, v] of Object.entries(r.routes)) if (/^RTC|no RTC/.test(v)) bad.push(`${k}：拿得到子框架的東西（${v}）`);
    const mustRefuse = ["createElement", "innerHTML", "DOMParser", "createContextualFragment", "custom-element", "xhr-adoptNode", "xhr-appendChild", "xhr-range", "xhr-replaceWith", "xhr-text-before", "body-frameset"];
    for (const k of mustRefuse) if (r.routes[k] !== "NotSupportedError") bad.push(`${k} 沒有當場拒絕（${r.routes[k]}）`);
    if (r.xhr !== "document") bad.push("XHR 讀不到文件（測不到那幾條路）");
    if (r.children.length) bad.push(`子框架跑起來了：${r.children.join("；")}`);
    if (r.kept || r.frames) bad.push(`子框架留下來了（${r.kept}、${r.frames} 個）`);
    if (r.worker === "function") bad.push("worker 裡拿得到 RTCPeerConnection");
    if (r.noscript) bad.push("網頁裡還有 <noscript>");
    if (r.shadowRoot !== "null") bad.push(`拿得到 shadow root（${r.shadowRoot}）`);
    if (!/^(NotSupportedError|TypeError)$/.test(r.routes["setHTML-shadow"] ?? "")) bad.push(`setHTML 建得出 shadow root（${r.routes["setHTML-shadow"]}）`);
    if (bad.length) throw new Error(`${bad.join("；")}（${said}）`);
    return said;
  });

  // wb 一定在網頁自己的程式之前：網頁在 <head> 寫 data-wb 想冒充 App 加的東西，讓 wb 排到它的程式後面（子 agent 第 4 次複查 P1）
  await step("interactive-wb-first", async () => {
    const said = await interactiveProbe(`<head><meta data-wb><script>window.__R = typeof window.RTCPeerConnection; window.__S = typeof Element.prototype.attachShadow;</script></head><body><script>try { document.body.attachShadow({ mode: "open" }); window.__A = "ok"; } catch (e) { window.__A = e.name; } wb.report(JSON.stringify({ rtc: window.__R, attach: window.__A }));</script></body>`, 10_000, true);
    const r = JSON.parse(said) as { rtc: string; attach: string };
    if (r.rtc !== "undefined" || r.attach !== "NotSupportedError") throw new Error(`網頁的程式比 wb 先跑（${said}）`);
    return said;
  });

  // CSP 那一道（不靠 DOM）：網頁不經過 App 的處理、只帶組網頁用的 CSP。javascript: 網址（子框架的、連結的）、
  // 沒有 nonce 的 <script>（網頁原本寫的、程式加的）都不能跑；事件屬性（onclick）、eval、帶 nonce 的照樣可以（子 agent 第 3 次複查）
  await step("interactive-csp-javascript-url", async () => {
    const { interactiveCsp } = await import("../interactive/page");
    const nonce = "selftestNonce0123456789";
    const page = `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="${interactiveCsp(nonce)}"></head><body>
<iframe src="javascript:parent.postMessage('child js', '*')"></iframe>
<a id="a" href="javascript:window.postMessage('link js', '*')">x</a>
<button id="b" onclick="window.postMessage('attr ok', '*')">b</button>
<script>window.postMessage('no nonce', '*')</script>
<script nonce="${nonce}">
const out = { got: [] };
addEventListener("message", (e) => { if (typeof e.data === "string") out.got.push(e.data); });
document.getElementById("a").click();
document.getElementById("b").click();
try { out.eval = eval("1 + 1"); } catch (e) { out.eval = e.name; }
const s = document.createElement("script");
s.textContent = "window.postMessage('dynamic', '*')";
document.body.appendChild(s);
setTimeout(() => parent.postMessage({ __wbInteractive: 1, type: "report", text: JSON.stringify(out) }, "*"), 3000);
</script></body></html>`;
    const said = await interactiveProbe(page, 12_000, true, true);
    const r = JSON.parse(said) as { got: string[]; eval: unknown };
    const bad: string[] = [];
    for (const x of ["child js", "link js", "no nonce", "dynamic"]) if (r.got.includes(x)) bad.push(`${x} 跑了`);
    if (!r.got.includes("attr ok")) bad.push("onclick 不能用");
    if (r.eval !== 2) bad.push(`eval 不能用（${r.eval}）`);
    if (bad.length) throw new Error(`${bad.join("；")}（${said}）`);
    return said;
  });

  // 只有 Rust 那一道（src-tauri/src/frames.rs）：網頁不經過 App 的處理（沒有 wb、沒拿掉子框架），第二層子框架的導覽一律擋下，
  // srcdoc、data、blob、javascript: 網址的子框架都載不進來、程式不會跑（停在一開始的 about:blank：沙盒會繼承，
  // 是另一個不透明來源，上層拿不到它的東西）
  await step("interactive-nested-frame-guard", async () => {
    const page = `<body><iframe srcdoc="${rtcAttr}"></iframe><iframe src="data:text/html,${encodeURIComponent(RTC_CHILD)}"></iframe><iframe src="javascript:parent.postMessage('child js', '*')"></iframe><script>
const out = { children: [] };
addEventListener("message", (e) => { if (typeof e.data === "string" && e.data.startsWith("child ")) out.children.push(e.data); });
const f = document.createElement("iframe");
f.src = URL.createObjectURL(new Blob([${JSON.stringify(RTC_CHILD).replace(/</g, "\\u003c")}], { type: "text/html" }));
document.body.appendChild(f);
setTimeout(() => { out.hrefs = Array.from(document.querySelectorAll("iframe"), (f) => { try { return f.contentWindow.location.href; } catch (e) { return e.name; } }); parent.postMessage({ __wbInteractive: 1, type: "report", text: JSON.stringify(out) }, "*"); }, 6000);
</script></body>`;
    const said = await interactiveProbe(page, 15_000, true, true);
    const r = JSON.parse(said) as { children: string[]; hrefs: string[] };
    // javascript: 網址不是導覽、Rust 看不到（實測照樣跑）：那一條靠組網頁時拿掉、網頁裡的 wb 擋（interactive-webrtc 測）
    const ran = r.children.filter((c) => c !== "child js");
    if (ran.length) throw new Error(`第二層的子框架載入了、程式跑起來：${ran.join("；")}（${said}）`);
    if (r.hrefs.length !== 4) throw new Error(`子框架的數目不對（${said}）`);
    return `${said}（javascript: 網址${r.children.includes("child js") ? "照樣跑：Rust 看不到，靠組網頁時拿掉、wb 擋" : "沒有跑"}）`;
  });

  // AI 試玩（SPEC §9.3「AI 試玩與截圖」）：自動試玩、AI 指定的步驟、網頁裡畫的截圖、真的截螢幕。
  // 截圖看像素：橘色的 3D 背景（requestAnimationFrame 的動畫迴圈有跑、WebGL 讀得到）、綠色的方塊；
  // 真的截螢幕整張都要是網頁的綠色（只截到試玩的那一塊，沒有 App 的其他畫面）
  const probeEnv = async () => {
    const [{ frameServer }, { realCaptureFn }] = await Promise.all([import("../session/boardInteractive"), import("../platform/capture")]);
    return { server: frameServer(getStore()) ?? undefined, width: 600, realCapture: realCaptureFn() };
  };
  const pixels = async (dataUrl: string, pts: Array<[number, number]>) => {
    const img = new Image();
    await new Promise<void>((ok, bad) => {
      img.onload = () => ok();
      img.onerror = () => bad(new Error("截圖解不開"));
      img.src = dataUrl;
    });
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    return { w: c.width, h: c.height, at: pts.map(([x, y]) => Array.from(g.getImageData(Math.round(x * (c.width - 1)), Math.round(y * (c.height - 1)), 1, 1).data.slice(0, 3))) };
  };
  const near = (p: number[], rgb: number[]) => p.every((v, i) => Math.abs(v - rgb[i]) <= 24);
  const PROBE_TEST_PAGE = `<body style="margin:0"><div id="box" style="width:200px;height:60px;background:#12ab34"></div><div id="ui"></div><div id="three" style="width:100%;height:160px"></div><button id="bad" onclick="undefinedFunction()">壞掉的按鈕</button>
<script type="module">
import * as THREE from "three";
const k = wb.slider({ label: "k", min: 1, max: 10, value: 4, parent: "#ui", onInput: (v) => out.set(2 * Math.PI * Math.sqrt(1 / v)) });
const out = wb.readout({ label: "週期", unit: "s", parent: "#ui", digits: 3 });
out.set(2 * Math.PI * Math.sqrt(1 / 4));
const box = document.getElementById("three");
const r = new THREE.WebGLRenderer();
r.setSize(box.clientWidth, 160);
box.append(r.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color("#ff8800");
const cam = new THREE.PerspectiveCamera(50, box.clientWidth / 160, 0.1, 10);
let frames = 0;
(function loop() { frames++; window.__frames = frames; r.render(scene, cam); requestAnimationFrame(loop); })();
</script></body>`;

  await step("interactive-autoplay", async () => {
    const { checkInteractive, checkReport } = await import("../interactive/check");
    const c = await checkInteractive(PROBE_TEST_PAGE, {}, await probeEnv());
    const a = c.autoplay;
    if (!c.ready || c.errors.length) throw new Error(`載入：${checkReport(c)}`);
    if (!a || a.total < 4) throw new Error(`自動試玩找到的元件太少（${JSON.stringify(a)}）`);
    if (!a.errors.some((e) => e.label.includes("壞掉的按鈕") && /undefinedFunction/.test(e.text))) throw new Error(`壞掉的按鈕沒有抓到：${checkReport(c)}`);
    return checkReport(c).replace(/\n/g, "；");
  });

  // 工具指引裡的範例（SPEC §12.10 的 interactive）都真的跑得起來：每一個都走一次放上前的檢查（載入＋自動試玩），
  // 不能有錯誤、不能用到被擋的東西；拖放分類拖得動、對答案時回報怎麼放的；物理小遊戲仰角 45°、速度 11 打得中，
  // 仰角 80°、速度 5 打不中、回報沒打中（等到打中為止、最多 9 秒；兩個都不能有網頁錯誤）。用正式的 asset 試玩框跑：
  // 試玩那一份的 requestAnimationFrame 用計時器，每秒要在 50～70 格（原本看不見的框每秒只有約 3 格，打不中）
  // （用的是和 AI 一樣的試玩步驟）。AI 照範例寫，範例錯了 AI 就跟著錯
  await step("interactive-guide-examples", async () => {
    const [{ GUIDES }, { checkInteractive, checkReport }, { parseSteps, runProbeSteps, probeReport }] = await Promise.all([
      import("../agent/guides"),
      import("../interactive/check"),
      import("../interactive/probe"),
    ]);
    const examples = [...GUIDES.interactive.text.matchAll(/```html\n([\s\S]*?)```/g)].map((m) => m[1]);
    const bad: string[] = [];
    const said: string[] = [];
    for (const [i, html] of examples.entries()) {
      const c = await checkInteractive(html, {}, await probeEnv());
      const a = c.autoplay;
      const clean = c.ready && !c.errors.length && !c.files.length && !c.nets.length && !c.frames.length && !c.consoles.length;
      if (!clean || !a || !a.total || a.errors.length || a.stuck) bad.push(`第 ${i + 1} 個：${checkReport(c).replace(/\n/g, "；")}`);
      else said.push(`第 ${i + 1} 個 ${a.done} 步`);
    }
    const run = async (html: string, steps: unknown[], saved: unknown = null, params: Record<string, string> = {}) => {
      const parsed = parseSteps(steps);
      if ("error" in parsed) throw new Error(parsed.error);
      return runProbeSteps(html, parsed.steps, { params, saved, env: await probeEnv(), title: "自我測試", images: false });
    };
    // 滑桿的 param（SPEC §9.3；2026-12-01 使用者實測：連結帶 #k=… 打開後滑桿沒變）：第一個範例帶 #A=1.5 從 1.5 開始，
    // 有存的進度時用存的（存的進度 > 起始值 > 預設值）
    {
      const first = examples.find((ex) => ex.includes('param: "A"'));
      if (!first) bad.push("找不到滑桿用 param 的範例");
      else {
        const a = await run(first, [{ action: "read", target: "振幅 A" }], null, { A: "1.5" });
        const b = await run(first, [{ action: "read", target: "振幅 A" }], { A: 0.4 }, { A: "1.5" });
        if (a.pageErrors.length || b.pageErrors.length || a.lines[0]?.text !== "1.5 m" || b.lines[0]?.text !== "0.4 m") bad.push(`滑桿的起始值：${probeReport(a).replace(/\n/g, "；")}｜${probeReport(b).replace(/\n/g, "；")}`);
        else said.push("滑桿從起始值開始、存的進度優先");
      }
    }
    const sort = examples.find((ex) => ex.includes('id="sort"'));
    const game = examples.find((ex) => ex.includes('from "matter-js"'));
    if (!sort || !game) bad.push(`找不到拖放分類或物理小遊戲的範例（共 ${examples.length} 個）`);
    if (sort) {
      // 先量卡片、類別在 #sort 裡的位置（比例），再照 AI 的寫法拖：selector 寫包住起點和終點的容器
      const geo = await run(sort, [
        {
          action: "js",
          code: "(() => { const s = document.getElementById('sort').getBoundingClientRect(); const f = (el) => { const r = el.getBoundingClientRect(); return [(r.left + r.width / 2 - s.left) / s.width, (r.top + r.height / 2 - s.top) / s.height]; }; return [f(document.querySelector('.card')), f(document.querySelector('[data-bin=純物質]'))]; })()",
        },
      ]);
      const [card, bin] = (geo.lines[0]?.ok ? JSON.parse(geo.lines[0].text) : []) as [number, number][];
      if (!card || !bin) bad.push(`拖放分類量不到位置（${probeReport(geo)}）`);
      else {
        const r = await run(sort, [
          { action: "pointer", selector: "#sort", points: [card, bin] },
          { action: "js", code: "[...document.querySelectorAll('[data-bin=純物質] .card')].map((c) => c.textContent).join(',')" },
          { action: "click", target: "檢查" },
        ]);
        const text = probeReport(r).replace(/\n/g, "；");
        if (r.pageErrors.length || r.lines.some((l) => !l.ok) || r.lines[1]?.text !== "食鹽水" || !r.lines[2]?.bucket.reports.some((t) => t.includes("食鹽水（放在純物質）"))) bad.push(`拖放分類：${text}`);
        else said.push("拖放分類拖得動");
      }
      // 存的進度讀得回來：卡片照 data-name 放回存的那一類
      const back = await run(sort, [{ action: "js", code: "[...document.querySelectorAll('[data-bin=純物質] .card')].map((c) => c.dataset.name).join(',')" }], { 食鹽水: "純物質" });
      if (back.pageErrors.length || back.lines[0]?.text !== "食鹽水") bad.push(`拖放分類（讀回存的進度）：${probeReport(back).replace(/\n/g, "；")}`);
      else said.push("讀得回存的進度");
      // 放開沒收到（在框外放開時可能發生；第八次外部審查 P3）：按鍵已經放開還在移動、同一個指標又按下去，都要先把卡片放回原位，
      // 之後按分類區不能把那張卡放進去。左右鍵交疊（第九次外部審查 P3）：左鍵拖著再按右鍵，滑鼠要到最後一顆鍵放開才送 pointerup，
      // 中間放開左鍵只送 pointermove（buttons 少了左鍵）：放開左鍵就要放回原位；萬一那一下沒收到，放開的不是左鍵也不能放進分類。
      // 用網頁裡送的指標事件模擬（程式送的滑鼠在框外放開後，框裡收不到之後的事件，沒辦法照真的做）
      const lostCases = {
        "放開沒收到，移回框內": `ev(bin, "pointermove", bx, by, -1, 0); const follows = moved();
          ev(bin, "pointerdown", bx, by, 0, 1); ev(bin, "pointerup", bx, by, 0, 0);`,
        "放開沒收到，直接按分類區": `const follows = moved(); ev(bin, "pointerdown", bx, by, 0, 1); ev(bin, "pointerup", bx, by, 0, 0);`,
        "左右鍵交疊，在分類區外放開左鍵": `ev(card, "pointermove", c.x + 60, c.y + 60, 2, 3); ev(card, "pointermove", c.x + 60, c.y + 5, 0, 2);
          ev(bin, "pointermove", bx, by, -1, 2); const follows = moved(); ev(bin, "pointerup", bx, by, 2, 0);`,
        "左右鍵交疊，放開左鍵沒收到": `ev(card, "pointermove", c.x + 60, c.y + 60, 2, 3); const follows = moved(); ev(bin, "pointerup", bx, by, 2, 0);`,
      };
      const lost = (then: string) =>
        `(() => { const ev = (t, type, x, y, button, buttons) => t.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button, buttons, pointerId: 1, pointerType: "mouse", isPrimary: true }));
        const card = document.querySelector(".card"), bin = document.querySelector("[data-bin=純物質]");
        const c = card.getBoundingClientRect(), b = bin.getBoundingClientRect(), bx = b.x + 10, by = b.y + 10;
        const moved = () => card.style.transform !== "";
        const hit = document.elementsFromPoint(bx, by).includes(bin);
        ev(card, "pointerdown", c.x + 5, c.y + 5, 0, 1);
        ev(card, "pointermove", c.x + 60, c.y + 60, -1, 1);
        const dragging = moved();
        ${then}
        return JSON.stringify({ hit, dragging, follows, moved: moved(), inBin: bin.querySelectorAll(".card").length, w: innerWidth }); })()`;
      const lostBad = bad.length;
      for (const [kind, then] of Object.entries(lostCases)) {
        const r = await run(sort, [{ action: "js", code: lost(then) }]);
        const got = r.lines[0]?.ok ? (JSON.parse(r.lines[0].text) as { hit: boolean; dragging: boolean; follows: boolean; moved: boolean; inBin: number; w: number }) : null;
        // 「直接按分類區」「放開左鍵沒收到」：那時還沒有任何事件說左鍵放開了，卡片要還跟著（只按右鍵不會中斷拖曳）；其他的要已經放回原位。
        // hit：放開的那一點真的在分類區上（不然放開時找不到分類區，拿掉放開時的左鍵檢查也會通過）
        const noRelease = kind.endsWith("直接按分類區") || kind.endsWith("放開左鍵沒收到");
        const ok = got && got.w > 0 && got.hit && got.dragging && !got.moved && !got.inBin && got.follows === noRelease && !r.pageErrors.length;
        if (!ok) bad.push(`拖放分類（${kind}）：${probeReport(r).replace(/\n/g, "；")}`);
      }
      if (bad.length === lostBad) said.push("放開沒收到、左右鍵交疊時放回原位");
    }
    // 先畫預測的手寫板：照 AI 的試玩步驟拖一筆，要記到整筆，不是只有按下去那一點
    // （程式送的事件 getCoalescedEvents() 是空陣列，不是 undefined；子 agent 複查）
    const predict = examples.find((ex) => ex.includes("wb.sketchPad("));
    if (!predict) bad.push("找不到先畫預測的範例");
    else {
      const r = await run(predict, [
        { action: "pointer", selector: "#pad canvas", points: [[0.15, 0.3], [0.85, 0.7]] },
        { action: "js", code: "pad.points().length" },
      ]);
      const n = Number(r.lines[1]?.text);
      if (r.pageErrors.length || r.lines.some((l) => !l.ok) || !(n > 50)) bad.push(`先畫預測的手寫板：${probeReport(r).replace(/\n/g, "；")}`);
      else said.push(`手寫板畫得出一整筆（${n} 點）`);
    }
    // 手寫板的指標（第十次外部審查 P3）：試玩從手寫板裡起筆、拖到旁邊放開，網頁擷取了指標，放開要送回手寫板、這一筆要結束（onChange 執行一次）；
    // 學生用的：右鍵不畫，第一指在畫時第二根手指按下、放開不影響第一指的筆畫（網頁裡送的指標事件）
    {
      const padPage = `<div id="pad"></div><script>window.changes = 0; window.pad = wb.sketchPad({ parent: "#pad", onChange: () => changes++ });</script>`;
      const fingers = `(() => { pad.clear(); const c0 = changes, cv = document.querySelector("#pad canvas"), r = cv.getBoundingClientRect();
        const ev = (type, id, fx, o) => cv.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: r.x + r.width * fx, clientY: r.y + r.height * 0.5, pointerId: id, pointerType: "touch", isPrimary: true, button: 0, buttons: 1, ...o }));
        ev("pointerdown", 5, 0.3, { pointerType: "mouse", button: 2, buttons: 2 }); ev("pointerup", 5, 0.3, { pointerType: "mouse", button: 2, buttons: 0 });
        const right = changes - c0 + pad.points().length;
        ev("pointerdown", 2, 0.2); ev("pointermove", 2, 0.4, { button: -1 });
        ev("pointerdown", 3, 0.7, { isPrimary: false }); ev("pointermove", 3, 0.8, { isPrimary: false, button: -1 }); ev("pointerup", 3, 0.7, { isPrimary: false, buttons: 0 });
        const second = changes - c0;
        ev("pointermove", 2, 0.5, { button: -1 }); ev("pointerup", 2, 0.5, { buttons: 0 });
        return JSON.stringify({ right, second, changes: changes - c0, max: Math.max(...pad.points().map((p) => p[0])) }); })()`;
      const r = await run(padPage, [
        { action: "pointer", selector: "#pad", points: [[0.15, 0.4], [0.97, 0.6]] },
        { action: "js", code: "JSON.stringify({ changes, n: pad.points().length, canvas: document.querySelector('#pad canvas').getBoundingClientRect().width, pad: document.getElementById('pad').getBoundingClientRect().width })" },
        { action: "js", code: fingers },
      ]);
      const out = r.lines[1]?.ok ? (JSON.parse(r.lines[1].text) as { changes: number; n: number; canvas: number; pad: number }) : null;
      const f = r.lines[2]?.ok ? (JSON.parse(r.lines[2].text) as { right: number; second: number; changes: number; max: number }) : null;
      const text = probeReport(r).replace(/\n/g, "；");
      // 拖到旁邊：終點要真的在手寫板外面（#pad 比畫布寬）
      if (r.pageErrors.length || !out || out.pad * 0.97 <= out.canvas || out.changes !== 1 || !(out.n > 50)) bad.push(`手寫板（試玩拖到旁邊放開）：${text}`);
      else said.push("手寫板拖到旁邊放開也結束這一筆");
      // 第一指畫到 0.5（x 約 4.7），第二指在 0.7（x 約 6.9）不能畫上去
      if (!f || f.right !== 0 || f.second !== 0 || f.changes !== 1 || !(f.max > 4 && f.max < 6)) bad.push(`手寫板（右鍵、第二根手指）：${text}`);
      else said.push("右鍵、第二根手指不畫");
    }
    // 互動網頁裡的連結點了不會開、有說明（SPEC §9.3；2026-12-01 使用者定案）：真的 WebView2 裡有 opener 外掛注入的程式，
    // 網址不能被它接走（原本說明成「想連網（ipc.localhost）」），本機路徑不導覽（之後的步驟照常、網址沒變），# 錨點照常
    {
      // 執行時才建的 javascript: 連結不算連結：交給 CSP 擋、照原本的說明（子 agent 複查 P2）
      const linkPage = `<p><a id="pdf" href="D:/資料/講義.pdf">講義</a> <a id="web" href="https://example.com/" target="_blank">網站</a> <a id="top" href="#end">錨點</a></p><p id="end">end</p>
<script>const j = document.createElement("a"); j.id = "js"; j.href = "javascript:void 0"; j.textContent = "加連結"; document.body.append(j);</script>`;
      const r = await run(linkPage, [
        { action: "js", code: "location.href" },
        { action: "click", selector: "#pdf" },
        { action: "click", selector: "#web" },
        { action: "click", selector: "#top" },
        { action: "js", code: "location.href" },
        { action: "click", selector: "#js" },
        { action: "wait", ms: 300 },
      ]);
      const seen = (i: number) => (r.lines[i]?.bucket.blocked ?? []).map((b) => `${b.kind}:${b.uri}`).join("、");
      const before = (r.lines[0]?.text ?? "").replace(/#.*$/, "");
      const js = `${seen(5)}${seen(6)}`;
      const ok =
        !r.pageErrors.length &&
        r.lines.length === 7 &&
        r.lines.every((l) => l.ok) &&
        seen(1) === "link:D:/資料/講義.pdf" &&
        seen(2) === "link:https://example.com/" &&
        seen(3) === "" &&
        !!before &&
        r.lines[4]?.text === `${before}#end` &&
        js.includes("frame:javascript: 網址") &&
        !js.includes("link:");
      if (!ok) bad.push(`互動網頁裡的連結：${probeReport(r).replace(/\n/g, "；")}`);
      else said.push("連結點了不會開、有說明");
    }
    if (game) {
      const fps = "new Promise((r) => { let n = 0; const t0 = performance.now(); (function f() { n++; if (performance.now() - t0 < 1000) requestAnimationFrame(f); else r(String(n)); })(); })";
      const hit = "new Promise((r) => { const t0 = performance.now(); (function f() { if (state.hits || performance.now() - t0 > 4500) r(state.shots + '/' + state.hits); else setTimeout(f, 50); })(); })";
      const got: string[] = [];
      const frames: string[] = [];
      const wrong: string[] = [];
      for (const [a, v, want] of [[45, 11, "命中"], [80, 5, "沒打中"]] as const) {
        const r = await run(game, [
          { action: "set", target: "仰角", value: a },
          { action: "set", target: "速度", value: v },
          { action: "js", code: fps },
          { action: "click", target: "發射" },
          { action: "js", code: hit },
          { action: "js", code: hit },
        ]);
        frames.push(r.lines[2]?.text ?? "?");
        got.push(r.lines[5]?.text ?? "?");
        const reports = r.lines.flatMap((l) => l.bucket.reports);
        if (r.pageErrors.length || r.lines.some((l) => !l.ok) || !reports.some((t) => t.includes(`${want}（仰角 ${a}°、速度 ${v}）`)) || (want === "命中" && reports.some((t) => t.includes("沒打中"))))
          wrong.push(`${a}°、${v}：${probeReport(r).replace(/\n/g, "；")}`);
      }
      const how = `試玩框每秒 ${frames.join("、")} 格`;
      if (frames.some((f) => !(Number(f) >= 50 && Number(f) <= 70))) wrong.push(`試玩框每秒的格數不在 50～70`);
      if (got.join(" ") !== "1/1 1/0" || wrong.length) bad.push(`物理小遊戲（45°、11 與 80°、5 的發射／命中）：${got.join("、")}${wrong.length ? `；${wrong.join("；")}` : ""}（${how}）`);
      else said.push(`物理小遊戲 45°、11 打中，80°、5 打不中、回報沒打中（${how}）`);
    }
    if (bad.length) throw new Error(bad.join("；"));
    return said.join("；");
  });

  // 學生看得到的那一份（asset 網址、放在畫面上、看得到）每秒幾格：只有試玩那一份的 requestAnimationFrame 改用計時器，
  // 這一份照瀏覽器的；要至少 20 格（只是要分出正常和被壓到約 3 格：30Hz 的螢幕、省電模式也要過）。載入之後、先過一格才開始數
  await step("interactive-visible-frame-rate", async () => {
    const said = await interactiveProbe(
      `<body><p>量每秒幾格</p><script>addEventListener("load", () => requestAnimationFrame(() => { let n = 0; const t0 = performance.now(); (function f() { n++; if (performance.now() - t0 < 1000) requestAnimationFrame(f); else wb.report(String(n)); })(); }));</script></body>`,
      10_000,
      true,
      false,
      "position:fixed;left:0;top:0;width:600px;height:400px;z-index:2147483646;background:#fff;",
    );
    if (!(Number(said) >= 20)) throw new Error(`學生看得到的那一份每秒只有 ${said} 格`);
    return `每秒 ${said} 格`;
  });

  await step("interactive-probe-steps", async () => {
    const { parseSteps, runProbeSteps, probeReport } = await import("../interactive/probe");
    const parsed = parseSteps([
      // 最後一個：試玩時 Web Audio 的輸出接的是音量 0 的節點（靜音）
      { action: "js", code: "[innerWidth, document.getElementById('three').clientWidth, window.__frames > 5, new AudioContext().destination.gain ? new AudioContext().destination.gain.value : 'real']" },
      { action: "set", target: "k", value: 8 },
      { action: "read", target: "週期" },
      { action: "screenshot" },
    ]);
    if ("error" in parsed) throw new Error(parsed.error);
    const run = await runProbeSteps(PROBE_TEST_PAGE, parsed.steps, { params: {}, saved: null, env: await probeEnv(), title: "自我測試", images: true });
    const report = probeReport(run).replace(/\n/g, "；");
    const bad: string[] = [];
    // 3D 的容器照網頁的寬度（網頁比框高時有捲軸，少一點）；動畫迴圈有跑；靜音
    const lay = /^\[600,(\d+),true,0\]$/.exec(run.lines[0]?.text ?? "");
    if (!lay || Number(lay[1]) < 540) bad.push(`排版的寬度、動畫迴圈、靜音不對（${run.lines[0]?.text}）`);
    if (run.lines[2]?.text !== "2.221 s") bad.push(`讀到的週期不對（${run.lines[2]?.text}）`);
    const shot = run.images[0];
    if (!shot) bad.push("沒有截圖");
    else {
      // 截圖存一份在報告旁邊（人看得到 AI 看到的）
      const { writeFile } = await import("@tauri-apps/plugin-fs");
      await writeFile([dir, "probe-shot.png"].join(sep), Uint8Array.from(atob(shot.dataUrl.split(",")[1]), (ch) => ch.charCodeAt(0)));
      // 綠色方塊在左上角（200×60），3D 的橘色背景在 60＋滑桿那一列底下
      // （網頁有 wb 預設的邊距：方塊不在最角落，取左上一帶的幾個點）
      const p = await pixels(shot.dataUrl, [[0.5, 0.5]]);
      if (p.w !== 600) bad.push(`截圖寬 ${p.w}`);
      const green = await pixels(shot.dataUrl, Array.from({ length: 12 }, (_, i) => [(30 + (i % 4) * 40) / 600, (20 + Math.floor(i / 4) * 20) / p.h] as [number, number]));
      if (!green.at.some((x) => near(x, [0x12, 0xab, 0x34]))) bad.push(`綠色方塊沒有畫出來（${green.at.map((x) => x.join(",")).join(" ")}）`);
      const orange = await pixels(shot.dataUrl, Array.from({ length: 20 }, (_, i) => [0.5, (60 + 10 + i * 8) / p.h] as [number, number]));
      if (!orange.at.some((x) => near(x, [0xff, 0x88, 0x00]))) bad.push(`3D 的橘色背景沒有畫出來（${orange.at.map((x) => x.join(",")).join(" ")}）`);
    }
    if (bad.length) throw new Error(`${bad.join("；")}（${report}）`);
    return report;
  });

  // 真的截螢幕：截圖那一下試玩框在瀏覽器的最上層（外部審查 P2）。放一條 App 的東西蓋著：z-index 最高、排在最後、
  // 不擋滑鼠（五點檢查看不到）的紅色橫條——截到的整張照樣要是網頁的綠色；
  // 再開一個別的 popover（最上層已經有東西）：不截，改用網頁裡畫的
  await step("interactive-real-capture", async () => {
    const { parseSteps, runProbeSteps, probeReport } = await import("../interactive/probe");
    const parsed = parseSteps([{ action: "screenshot", real: true }]);
    if ("error" in parsed) throw new Error(parsed.error);
    const page = `<body style="margin:0;background:#12ab34"><div style="height:300px"></div></body>`;
    const cover = document.createElement("div");
    cover.style.cssText = "position:fixed;right:0;bottom:60px;width:100vw;height:24px;background:#e00000;z-index:2147483647;pointer-events:none;";
    document.body.appendChild(cover);
    // 一直排在最後（z-index 一樣時後面的在上面：只靠 z-index 的話一定蓋得到試玩框）
    const last = new MutationObserver(() => {
      if (document.body.lastElementChild !== cover) document.body.appendChild(cover);
    });
    last.observe(document.body, { childList: true });
    let run: Awaited<ReturnType<typeof runProbeSteps>>;
    try {
      run = await runProbeSteps(page, parsed.steps, { params: {}, saved: null, env: await probeEnv(), title: "自我測試", images: true });
    } finally {
      last.disconnect();
      cover.remove();
    }
    const report = probeReport(run).replace(/\n/g, "；");
    const shot = run.images[0];
    if (!shot || !shot.label.includes("真的截螢幕")) throw new Error(`沒有真的截螢幕（${report}）`);
    // 整張取一格一格的點：都要是綠色（紅色那一條在下面數上來 60～84 px 的地方，橫過整張）
    const pts: Array<[number, number]> = [];
    for (let i = 0; i <= 10; i++) for (let j = 0; j <= 4; j++) pts.push([j / 4, i / 10]);
    const p = await pixels(shot.dataUrl, pts);
    const strip = await pixels(shot.dataUrl, Array.from({ length: 30 }, (_, i) => [0.5, Math.max(0, 1 - (60 + i) / p.h)] as [number, number]));
    const off = [...p.at, ...strip.at].filter((x) => !near(x, [0x12, 0xab, 0x34]));
    if (off.length) throw new Error(`截到別的東西（${off.slice(0, 6).map((x) => x.join(",")).join(" ")}；${p.w}×${p.h}）`);
    if (document.querySelector(".interactive-probe-panel")) throw new Error("小視窗沒有收掉");
    // 最上層已經有別的東西：不截
    const other = document.createElement("div");
    other.setAttribute("popover", "manual");
    other.textContent = "別的視窗";
    document.body.appendChild(other);
    other.showPopover();
    let busy: Awaited<ReturnType<typeof runProbeSteps>>;
    try {
      busy = await runProbeSteps(page, parsed.steps, { params: {}, saved: null, env: await probeEnv(), title: "自我測試", images: true });
    } finally {
      other.remove();
    }
    const busyText = busy.lines[0]?.text ?? "";
    if (busy.images.some((im) => im.label.includes("真的截螢幕")) || !busyText.includes("畫面上有別的視窗在最上層")) throw new Error(`最上層有別的東西時照樣截了（${busyText}）`);
    return `${report}；${p.w}×${p.h}；最上層有別的東西：${busyText}`;
  });

  // 原生防護在執行中失效（外部審查 P2）：Rust 送 interactive-guard-failed，App 停掉所有正在跑的互動網頁、寫明原因。
  // 正常的 WebView2 上 Rust 不會失效：這裡由前端送同一個通知（Rust 的狀態不變），看 main.tsx 接上的那一段真的停掉網頁
  await step("interactive-guard-kill", async () => {
    const [{ assemblePage }, { loadLib }, { mountFrame }, { frameServer }, { emit }] = await Promise.all([
      import("../interactive/page"),
      import("../interactive/libs"),
      import("../interactive/frame"),
      import("../session/boardInteractive"),
      import("@tauri-apps/api/event"),
    ]);
    const server = frameServer(getStore());
    if (!server) throw new Error("沒有 asset 協定");
    const page = (await assemblePage(`<body><script>setTimeout(() => wb.report("loaded"), 200);</script></body>`, { inApp: true, appOrigin: await server.origin(), loadLib })).html;
    const put = await server.put(page);
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:0;top:0;width:300px;height:200px;opacity:0;pointer-events:none;";
    document.body.appendChild(host);
    let frame: { frame: HTMLIFrameElement; destroy(): void } | null = null;
    try {
      const reason = await new Promise<string>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("逾時（沒有被停掉）")), 10_000);
        frame = mountFrame(
          host,
          { src: put.url },
          {
            report: () => void emit("interactive-guard-failed", "自我測試"),
            killed: (r) => (clearTimeout(t), resolve(r)),
          },
          { title: "自我測試" },
        );
      });
      const f = frame as { frame: HTMLIFrameElement } | null;
      if (f?.frame.isConnected) throw new Error("iframe 還在");
      if (!reason.includes("自我測試") || !reason.includes("WebView2")) throw new Error(`說明不對：${reason}`);
      const still = await invoke<boolean>("interactive_guard");
      return `停掉了（${reason.slice(0, 40)}…）；Rust 的防護照舊：${still ? "裝好了" : "還在裝"}`;
    } finally {
      (frame as { destroy(): void } | null)?.destroy();
      host.remove();
      put.release();
    }
  });

  // 白板的連結開電腦裡的檔案（SPEC §9.4）：Rust 的 open_local_file 只開白名單上的（不測可以開的：會真的打開別的程式）
  await step("open-local-file-guard", async () => {
    const { writeTextFile } = await import("@tauri-apps/plugin-fs");
    const py = [dir, "probe.py"].join(sep);
    await writeTextFile(py, "print('should not run')\n");
    const said: string[] = [];
    for (const path of [py, `${py}${sep}`, `${py}.`, [dir, "沒有這個檔案.pdf"].join(sep)]) {
      try {
        await invoke("open_local_file", { path });
        throw new Error(`${path} 開了`);
      } catch (e) {
        const msg = String((e as Error)?.message ?? e);
        if (msg.endsWith(" 開了")) throw e;
        said.push(msg);
      }
    }
    // 標成來自網際網路（untrusted）只准 open-copies/ 底下的：別的檔案不寫替代資料流、也不開（子 agent 第 3 次複查 P3）
    const txt = [dir, "probe.txt"].join(sep);
    await writeTextFile(txt, "x\n");
    try {
      await invoke("open_local_file", { path: txt, untrusted: true });
      throw new Error(`${txt} 開了`);
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      if (!msg.includes("複本")) throw new Error(`複本以外的檔案標成來自網際網路：${msg}`);
      said.push(msg);
    }
    return said.join("；");
  });

  const ok = Object.values(results).every((r) => r.ok);
  await invoke("selftest_finish", { report: JSON.stringify({ ok, time: new Date().toISOString(), results }, null, 2), ok });
}
