// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { assemblePage, base64Utf8, interactiveCsp, scriptJson, usedLibs, WB_CSS } from "./page";

const fakeLib = vi.fn(async (id: string) => ({ code: `export const ID = ${JSON.stringify(id)}; // 中文`, css: id === "jsxgraph" ? ".JXG{}" : "" }));

const fromBase64 = (url: string) => new TextDecoder().decode(Uint8Array.from(atob(url.split(",")[1]), (c) => c.charCodeAt(0)));
/** wb 的程式（data 網址）解開來 */
function bootOf(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return fromBase64(doc.querySelector('script[src^="data:text/javascript;base64,"]')!.getAttribute("src")!);
}

describe("組成網頁（SPEC §9.3）", () => {
  it("用到哪些內附套件：照 import 的名稱（單、雙、反引號），附加元件連帶 three；wb.math 用 KaTeX", () => {
    expect(usedLibs([`import * as THREE from "three"; import { OrbitControls } from 'three/addons/controls/OrbitControls.js';`])).toEqual(["three", "three-orbit"]);
    expect(usedLibs([`import { CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js"`])).toEqual(["three", "three-css2d"]);
    expect(usedLibs(["const M = await import(`matter-js`); import JXG from 'jsxgraph'"])).toEqual(["matter", "jsxgraph"]);
    expect(usedLibs(["wb . math('x^2', el)"])).toEqual(["katex"]);
    // 只是字裡面提到、或是名稱的一部分：不算
    expect(usedLibs(["// three.js 很好用", "const threeD = 1;", `"three-dimensional"`])).toEqual([]);
  });

  it("<head> 最前面依序是 CSP、字元集、樣式、import map、wb；網頁自己的內容照留", async () => {
    const { html, libs } = await assemblePage(`<!doctype html><html><head><title>t</title></head><body><h3>彈簧</h3><script type="module">import * as T from "three";</script></body></html>`, {
      inApp: true,
      params: { k: "8" },
      saved: { A: 1 },
      theme: { accent: "#123456" },
      appOrigin: "http://localhost:5183",
      loadLib: fakeLib,
    });
    expect(libs).toEqual(["three"]);
    const doc = new DOMParser().parseFromString(html, "text/html");
    const first = [...doc.head.children].map((e) => e.tagName.toLowerCase() + (e.getAttribute("type") ? `:${e.getAttribute("type")}` : ""));
    expect(first.slice(0, 7)).toEqual(["meta", "meta", "meta", "meta", "style", "script:importmap", "script"]);
    // DNS 預取關掉（不歸 CSP 管）
    expect(doc.querySelector('meta[http-equiv="x-dns-prefetch-control"]')?.getAttribute("content")).toBe("off");
    expect(doc.head.children[0].getAttribute("http-equiv")).toBe("Content-Security-Policy");
    const csp = doc.head.children[0].getAttribute("content")!;
    expect(csp).toBe(interactiveCsp(/'nonce-([^']+)'/.exec(csp)![1]));
    expect(doc.querySelector("title")?.textContent).toBe("t");
    expect(doc.querySelector("h3")?.textContent).toBe("彈簧");
    // 樣式寫成一行（不佔行數）
    const css = doc.querySelector("style")!.textContent!;
    expect(css).not.toContain("\n");
    expect(css).toContain(".wb-slider {");
    expect(WB_CSS).toContain(".wb-slider {");
    const map = JSON.parse(doc.querySelector('script[type="importmap"]')!.textContent!);
    expect(Object.keys(map.imports)).toEqual(["three"]);
    expect(map.imports.three.startsWith("data:text/javascript;base64,")).toBe(true);
    // 中文的程式碼也能還原
    expect(fromBase64(map.imports.three)).toContain("// 中文");
    const boot = bootOf(html);
    expect(boot).toContain('"params":{"k":"8"}');
    expect(boot).toContain('"saved":{"A":1}');
    expect(boot).toContain('"inApp":true');
  });

  it("禁止一切連網：預設全部不准，程式只能帶 nonce 的與 data、blob；不准 connect 到網路", () => {
    const csp = interactiveCsp("n0nce");
    expect(csp).toMatch(/default-src 'none'/);
    expect(csp).toMatch(/connect-src data: blob:(;|$)/);
    expect(csp).not.toMatch(/https?:|\*/);
    expect(csp).toMatch(/form-action 'none'/);
    expect(csp).toMatch(/base-uri 'none'/);
  });

  it("沒有用到套件時不放 import map；套件的樣式一起放進網頁", async () => {
    const plain = await assemblePage("<p>hi</p>", { inApp: false, loadLib: fakeLib });
    expect(plain.libs).toEqual([]);
    expect(plain.html).not.toContain("importmap");
    const jxg = await assemblePage(`<script type="module">import JXG from "jsxgraph"</script>`, { inApp: false, loadLib: fakeLib });
    expect(jxg.html).toContain(".JXG{}");
  });

  it("加進去的東西不佔行數；錯誤的行號照 <body> 的位置換回原本網頁的第幾行", async () => {
    const page = ["<!DOCTYPE html>", "<html lang='zh-Hant'>", "<head>", "<title>t</title>", "<style>", "p { color: red; }", "</style>", "</head>", "<body>", "<p>x</p>", "<script>", "boom();", "</script>", "</body>", "</html>"].join("\n");
    const { html } = await assemblePage(page, { inApp: true, loadLib: fakeLib });
    const lineOf = (s: string, needle: string) => s.slice(0, s.indexOf(needle)).split("\n").length;
    const shift = Number(/"lineShift":(-?\d+)/.exec(bootOf(html))![1]);
    expect(lineOf(html, "boom();") - shift).toBe(lineOf(page, "boom();"));
    // 沒有寫 <body> 的片段也一樣
    const frag = "<h3>x</h3>\n<script>\nboom();\n</script>";
    const f = await assemblePage(frag, { inApp: true, loadLib: fakeLib });
    expect(lineOf(f.html, "boom();") - Number(/"lineShift":(-?\d+)/.exec(bootOf(f.html))![1])).toBe(3);
  });

  it("存的進度、起始值裡的 </script> 不會提早結束 script", async () => {
    const { html } = await assemblePage("<p>x</p>", { inApp: true, saved: { note: "</script><img src=x onerror=alert(1)>" }, loadLib: fakeLib });
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelectorAll("img").length).toBe(0);
    expect(doc.body.querySelector("p")?.textContent).toBe("x");
    expect(scriptJson("</script>")).toBe('"\\u003c/script>"');
    expect(scriptJson(String.fromCharCode(0x2028))).toBe('"\\u2028"');
  });

  it("不准有的拿掉、說明：子框架（iframe、object、embed…）、宣告式 shadow DOM、預先連線與預取的 <link>（子 agent 複查 P2：子框架裡拿得到 WebRTC）", async () => {
    const src = `<head><link rel="preconnect" href="https://a.example"><link rel="stylesheet" href="x.css"><link rel="dns-prefetch" href="//b.example"></head><body><iframe srcdoc="<script>1</script>"></iframe><object data="x"></object><embed src="y"><div><template shadowrootmode="open"><iframe></iframe></template></div><p>留著</p></body>`;
    const { html, removed } = await assemblePage(src, { inApp: true, loadLib: fakeLib });
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelectorAll("iframe,object,embed,template").length).toBe(0);
    expect([...doc.querySelectorAll("link")].map((l) => l.getAttribute("rel"))).toEqual(["stylesheet"]);
    expect(doc.querySelector("p")?.textContent).toBe("留著");
    expect(removed).toEqual(["子框架（iframe）", "子框架（object）", "子框架（embed）", "shadow DOM", '預先連線（<link rel="preconnect">）', '預先連線（<link rel="dns-prefetch">）']);
  });

  it("藏在 <noscript> 的註解裡、<template> 的內容裡的子框架與 shadow DOM 也拿掉（子 agent 第 2 次複查 P2）", async () => {
    const viaNoscript = `<body><noscript><!--</noscript><div><template shadowrootmode="open"><iframe srcdoc="x"></iframe></template></div>--></noscript><p>留著</p></body>`;
    const a = await assemblePage(viaNoscript, { inApp: true, loadLib: fakeLib });
    expect(a.html).not.toMatch(/noscript|iframe|shadowrootmode/i);
    // 照網頁裡（開著 scripting）的解析方式再看一次：沒有子框架
    expect(new DOMParser().parseFromString(a.html, "text/html").querySelector("p")?.textContent).toBe("留著");
    const viaTemplate = `<template id="t"><div><template shadowrootmode="open" shadowrootclonable><iframe srcdoc="x"></iframe></template></div><span><iframe></iframe></span></template><script>document.body.append(t.content.cloneNode(true))</script>`;
    const b = await assemblePage(viaTemplate, { inApp: true, loadLib: fakeLib });
    const doc = new DOMParser().parseFromString(b.html, "text/html");
    const content = (doc.querySelector("template#t") as HTMLTemplateElement).content;
    expect(content.querySelectorAll("iframe,template").length).toBe(0);
    expect(b.removed).toEqual(["shadow DOM", "子框架（iframe）"]);
  });

  it("「解析→輸出→再解析」才出現的子框架（巢狀 form 讓 <style> 換了命名空間，裡面的文字變成元素）：再解析一次也拿掉", async () => {
    const mxss = `<form><math><mtext></form><form><mglyph><style></math><iframe srcdoc="x"></iframe>`;
    // 第一次解析沒有 iframe（在 <style> 的文字裡），輸出再解析就有
    const once = new DOMParser().parseFromString(mxss, "text/html");
    expect(once.querySelector("iframe")).toBeNull();
    expect(new DOMParser().parseFromString(once.documentElement.outerHTML, "text/html").querySelector("iframe")).not.toBeNull();
    const a = await assemblePage(mxss, { inApp: true, loadLib: fakeLib });
    let doc = new DOMParser().parseFromString(a.html, "text/html");
    for (let i = 0; i < 3; i++) {
      expect(doc.querySelector("iframe")).toBeNull();
      doc = new DOMParser().parseFromString(doc.documentElement.outerHTML, "text/html");
    }
    expect(a.removed).toContain("子框架（iframe）");
  });

  it("再解析才出現的 <noscript>（拿掉了但不說明）也算不穩定：照樣再解析，最後的網頁裡沒有（子 agent 第 3 次複查 P2）", async () => {
    const page = `<form><math><mtext></form><form><mglyph><style></math><noscript><!--</noscript><div><template shadowrootmode="open"><iframe src="javascript:1"></iframe></template></div>--></noscript>`;
    const a = await assemblePage(page, { inApp: true, loadLib: fakeLib });
    expect(a.html).not.toMatch(/<noscript|<iframe|shadowrootmode/i);
    // 輸出→再解析→再輸出完全一樣（穩定）
    const doc = new DOMParser().parseFromString(a.html, "text/html");
    expect(`<!DOCTYPE html>\n${doc.documentElement.outerHTML}`).toBe(a.html);
  });

  it("網頁自己寫 data-wb 也不能讓 wb 排到網頁的程式後面；head 沒有別的東西時 wb 也在 CSP 後面（子 agent 第 4 次複查 P1）", async () => {
    const order = async (page: string) => {
      const a = await assemblePage(page, { inApp: true, loadLib: fakeLib });
      const doc = new DOMParser().parseFromString(a.html, "text/html");
      return [...doc.head.children].map((e) => (e.tagName === "SCRIPT" ? (e.getAttribute("src")?.startsWith("data:") ? "wb" : `script:${e.textContent}`) : e.tagName === "META" ? `meta:${e.getAttribute("http-equiv") ?? e.getAttribute("charset") ?? e.getAttribute("name") ?? (e.hasAttribute("data-wb") ? "data-wb" : "")}` : e.tagName.toLowerCase()));
    };
    const tricky = await order(`<head><script>window.__R = window.RTCPeerConnection;</script><meta data-wb><title>t</title></head><body></body>`);
    expect(tricky[0]).toBe("meta:Content-Security-Policy");
    expect(tricky.indexOf("wb")).toBeLessThan(tricky.indexOf("script:window.__R = window.RTCPeerConnection;"));
    expect(tricky.indexOf("wb")).toBe(tricky.indexOf("style") + 1);
    const empty = await order(`<p>只有內文</p>`);
    expect(empty[0]).toBe("meta:Content-Security-Policy");
    expect(empty.at(-1)).toBe("wb");
  });

  it("再解析之後 App 加的東西不在 <head> 最前面（防萬一）：不載入", async () => {
    const real = DOMParser.prototype.parseFromString;
    let n = 0;
    const spy = vi.spyOn(DOMParser.prototype, "parseFromString").mockImplementation(function (this: DOMParser, s: string, t: DOMParserSupportedType) {
      const d = real.call(this, s, t);
      if (++n === 2) d.head.prepend(d.createElement("script"));
      return d;
    });
    try {
      await expect(assemblePage("<p>x</p>", { inApp: true, loadLib: fakeLib })).rejects.toThrow("不在 <head> 最前面");
    } finally {
      spy.mockRestore();
    }
  });

  it("<a href=\"javascript:…\"> 改成 onclick（同一頁裡跑）、href 換成 #；網頁自己寫的 CSP 拿掉（子 agent 第 4 次複查 P3）", async () => {
    const page = [
      `<head><meta http-equiv="Content-Security-Policy" content="script-src 'nonce-abc'"></head>`,
      `<a id="a1" href=" javascript:go(%22%E4%B8%AD%22)">一</a>`,
      `<a id="a2" href="javascript:void(0)" onclick="f()">二</a>`,
      `<svg><a id="a3" xlink:href="javascript:g()"><text>三</text></a></svg>`,
      `<template id="t"><a id="a4" href="JavaScript:h()">四</a></template>`,
      `<a id="a5" href="https://example.com/">五</a>`,
    ].join("");
    const { html } = await assemblePage(page, { inApp: true, loadLib: fakeLib });
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelectorAll('meta[http-equiv="Content-Security-Policy"]').length).toBe(1);
    expect(html).not.toContain("nonce-abc");
    const a = (id: string, root: ParentNode = doc) => root.querySelector(`#${id}`)!;
    expect(a("a1").getAttribute("href")).toBe("#");
    expect(a("a1").getAttribute("onclick")).toBe('go("中")\n;return false;');
    expect(a("a2").getAttribute("onclick")).toBe("if ((function (event) {\nf()\n}).call(this, event) === false) return false;\nvoid(0)\n;return false;");
    expect(a("a3").getAttributeNS("http://www.w3.org/1999/xlink", "href")).toBeNull();
    expect(a("a3").getAttribute("onclick")).toBe("g()\n;return false;");
    expect(a("a4", (doc.querySelector("template#t") as HTMLTemplateElement).content).getAttribute("onclick")).toBe("h()\n;return false;");
    expect(a("a5").getAttribute("href")).toBe("https://example.com/");
    expect(a("a5").hasAttribute("onclick")).toBe(false);
    expect(html).not.toMatch(/javascript:/i);
  });

  it("SVG 的 <a> 同時有 href 與 xlink:href：和瀏覽器一樣只認 href；<html>、<head> 上的事件屬性拿掉（比 wb 早建立；子 agent 第 5 次複查 P3）", async () => {
    const page = [
      `<html onmouseover="window.__h = 1" lang="zh-Hant"><head onmousedown="x()" data-k="v"></head><body onload="ok()">`,
      `<svg><a id="s1" href="javascript:one()" xlink:href="javascript:two()"><text>一</text></a>`,
      `<a id="s2" href="https://example.com/" xlink:href="javascript:three()"><text>二</text></a></svg></body></html>`,
    ].join("");
    const { html } = await assemblePage(page, { inApp: true, loadLib: fakeLib });
    const doc = new DOMParser().parseFromString(html, "text/html");
    const XL = "http://www.w3.org/1999/xlink";
    expect(doc.querySelector("#s1")!.getAttribute("onclick")).toBe("one()\n;return false;");
    expect(doc.querySelector("#s1")!.getAttributeNS(XL, "href")).toBeNull();
    expect(doc.querySelector("#s2")!.getAttribute("href")).toBe("https://example.com/");
    expect(doc.querySelector("#s2")!.hasAttribute("onclick")).toBe(false);
    expect(doc.querySelector("#s2")!.getAttributeNS(XL, "href")).toBeNull();
    expect([...doc.documentElement.attributes].map((a) => a.name)).toEqual(["lang"]);
    expect([...doc.head.attributes].map((a) => a.name)).toEqual(["data-k"]);
    // <body> 的照樣（body 在 wb 之後才建立）
    expect(doc.body.getAttribute("onload")).toBe("ok()");
  });

  it("每一次組網頁一個新的 nonce：網頁自己的 <script>（template 裡的也是）都帶上；CSP 的 script-src-elem 只認 nonce、data、blob（javascript: 網址不能跑），事件屬性照樣可以用", async () => {
    const page = `<body><button onclick="go()">按</button><script>function go() {}</script><template id="t"><script>1</script></template><svg><script>2</script></svg><script type="module">import "three";</script></body>`;
    const a = await assemblePage(page, { inApp: true, loadLib: fakeLib });
    const b = await assemblePage(page, { inApp: true, loadLib: fakeLib });
    const doc = new DOMParser().parseFromString(a.html, "text/html");
    const csp = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute("content")!;
    const nonce = /'nonce-([A-Za-z0-9+/=_-]{16,})'/.exec(csp)![1];
    expect(b.html).not.toContain(nonce);
    const scripts = [...Array.from(doc.querySelectorAll("script")), ...Array.from((doc.querySelector("template#t") as HTMLTemplateElement).content.querySelectorAll("script"))];
    expect(scripts.length).toBe(6); // importmap、wb、網頁的 2 個、svg 裡的、template 裡的
    for (const s of scripts) expect(s.getAttribute("nonce")).toBe(nonce);
    const dir = (name: string) => csp.split(";").map((d) => d.trim()).find((d) => d.split(" ")[0] === name) ?? "";
    expect(dir("script-src-elem")).toBe(`script-src-elem 'nonce-${nonce}' data: blob:`);
    expect(dir("script-src")).not.toMatch(/unsafe-inline/);
    expect(dir("script-src")).toMatch(/'unsafe-eval'/);
    expect(dir("script-src-attr")).toBe("script-src-attr 'unsafe-inline'");
  });

  it("base64：大檔分段也一樣", () => {
    const big = "三".repeat(70000);
    expect(new TextDecoder().decode(Uint8Array.from(atob(base64Utf8(big)), (c) => c.charCodeAt(0)))).toBe(big);
  });
});
