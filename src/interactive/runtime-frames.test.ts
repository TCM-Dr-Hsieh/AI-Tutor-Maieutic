// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { interactiveRuntime } from "./runtime";

// 這一份單獨一個檔案：wb 在網頁裡只跑一次（同一個 jsdom 跑好幾次會重複收到、重複封住）；底下幾個 it 共用同一次
function inFrame() {
  const posted: unknown[] = [];
  Object.defineProperty(window, "parent", { value: { postMessage: (m: unknown) => posted.push(m) }, configurable: true });
  return posted;
}
const boot = () => ({ inApp: true, params: {}, saved: null, theme: null, appOrigin: "http://app" });
const posted = inFrame();
(window as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = function () {};
// 舊版 WebView2 可能還有 XSLT（輸出會不會建 shadow root 沒辦法確認）：一起拿掉
(window as unknown as { XSLTProcessor: unknown }).XSLTProcessor = function () {};
// jsdom 沒有 Sanitizer API：先放假的，看 wb 有沒有鎖住
(Element.prototype as unknown as { setHTML: unknown }).setHTML = function () {};
(Document as unknown as { parseHTML: unknown }).parseHTML = () => null;
// wb 執行前就有的 shadow root（模擬以後新的 API 建出來的）
const shadowHost = document.createElement("div");
shadowHost.attachShadow({ mode: "open" });
// DOMParser 收到幾個參數（舊版的第三個參數 includeShadowRoots 不給）
const parseArgs: number[] = [];
const realParse = DOMParser.prototype.parseFromString;
DOMParser.prototype.parseFromString = function (this: DOMParser, ...a: unknown[]) {
  parseArgs.push(a.length);
  return realParse.apply(this, a as [string, DOMParserSupportedType]);
};
interactiveRuntime(boot());
const tick = () => new Promise((r) => setTimeout(r, 0));
/** 一個還沒放進文件的 div，裡面有子框架（解析器產生的，不經過 createElement） */
const withFrame = (html = '<p>x</p><iframe srcdoc="y"></iframe>') => new DOMParser().parseFromString(`<div>${html}</div>`, "text/html").body.firstChild as HTMLElement;

describe("網頁裡的 wb 小模組：WebRTC 與子框架（SPEC §9.3）", () => {
  it("WebRTC 拿掉、改不回來；不能建立子框架、shadow DOM、document.write；innerHTML 塞進來的子框架被拿掉並說明", async () => {
    const w = window as unknown as Record<string, unknown>;
    expect(w.RTCPeerConnection).toBeUndefined();
    expect(w.XSLTProcessor).toBeUndefined();
    expect(() => Object.defineProperty(window, "RTCPeerConnection", { value: 1 })).toThrow();
    expect(() => document.createElement("iframe")).toThrow("互動網頁不能用子框架");
    expect(() => document.createElement("IFRAME")).toThrow();
    expect(() => document.createElementNS("http://www.w3.org/1999/xhtml", "html:embed")).toThrow();
    expect(document.createElement("canvas").tagName).toBe("CANVAS");
    expect(document.createElementNS("http://www.w3.org/2000/svg", "svg:circle").localName).toBe("circle");
    expect(() => document.body.attachShadow({ mode: "open" })).toThrow();
    expect(() => document.write("x")).toThrow();
    // 建得出宣告式 shadow root 的 Sanitizer API 也不准用；拿不到任何 shadow root（子 agent 第 3 次複查 P2）
    expect(() => (document.body as unknown as { setHTML(s: string): void }).setHTML("<div></div>")).toThrow("互動網頁不能用setHTML");
    expect(() => (Document as unknown as { parseHTML(s: string): void }).parseHTML("<div></div>")).toThrow("互動網頁不能用parseHTML");
    expect(shadowHost.shadowRoot).toBeNull();
    expect(() => Object.defineProperty(Element.prototype, "shadowRoot", { get: () => 1 })).toThrow();
    (DOMParser.prototype.parseFromString as unknown as (...a: unknown[]) => Document).call(new DOMParser(), "<p>x</p>", "text/html", { includeShadowRoots: true });
    expect(parseArgs.at(-1)).toBe(2);
    // 改不回來
    expect(() => Object.defineProperty(Document.prototype, "createElement", { value: () => null })).toThrow();
    expect(() => Object.defineProperty(Node.prototype, "appendChild", { value: () => null })).toThrow();
    // 已經在文件裡的元素用 innerHTML 塞進來的（不經過 appendChild 這些）：MutationObserver 拿掉
    const box = document.createElement("div");
    document.body.appendChild(box);
    box.innerHTML = '<p>x</p><iframe srcdoc="y"></iframe><span><embed src="z"></span><link rel="preconnect" href="https://a">';
    await tick();
    expect(box.querySelectorAll("iframe,embed,link").length).toBe(0);
    expect(box.querySelector("p")).not.toBeNull();
    expect(posted).toContainEqual({ __wbInteractive: 1, type: "blocked", kind: "frame", uri: "子框架（iframe）" });
    // 先放一般的 <link>，再改成預先連線：照樣拿掉
    const link = document.createElement("link");
    link.rel = "stylesheet";
    document.head.appendChild(link);
    await tick();
    expect(link.isConnected).toBe(true);
    link.rel = "preconnect";
    await tick();
    expect(link.isConnected).toBe(false);
    posted.length = 0;
  });

  it("用 DOM 方法放進文件的（解析器產生的、別的文件來的）：放進去之前就拒絕，一般的元素照樣放", () => {
    const refused = (label: string, fn: () => unknown) => {
      expect(fn, label).toThrow("互動網頁不能用子框架");
    };
    const host = document.createElement("div");
    document.body.appendChild(host);
    refused("appendChild", () => host.appendChild(withFrame()));
    refused("insertBefore", () => host.insertBefore(withFrame(), null));
    refused("replaceChild", () => host.replaceChild(withFrame(), host.appendChild(document.createElement("i"))));
    refused("append", () => host.append("文字", withFrame()));
    refused("prepend", () => host.prepend(withFrame()));
    refused("replaceChildren", () => host.replaceChildren(withFrame()));
    refused("before（文字節點）", () => host.appendChild(document.createTextNode("t")).before(withFrame()));
    refused("after", () => host.appendChild(document.createElement("b")).after(withFrame()));
    refused("replaceWith", () => host.appendChild(document.createElement("b")).replaceWith(withFrame()));
    refused("insertAdjacentElement", () => host.insertAdjacentElement("beforeend", withFrame()));
    refused("子框架本身", () => host.appendChild(withFrame().querySelector("iframe")!));
    refused("template 的內容複製出來", () => {
      const t = document.createElement("template");
      t.innerHTML = "<p>a</p><div><iframe></iframe></div>";
      return host.appendChild(t.content.cloneNode(true));
    });
    refused("Range.insertNode", () => {
      const r = document.createRange();
      r.selectNodeContents(host);
      r.insertNode(withFrame());
    });
    refused("adoptNode", () => document.adoptNode(withFrame()));
    refused("importNode", () => document.importNode(withFrame(), true));
    refused("document.body = frameset", () => {
      const fs = new DOMParser().parseFromString("<frameset><frame></frameset>", "text/html").body!;
      expect(fs.localName).toBe("frameset");
      document.body = fs;
    });
    expect(document.querySelectorAll("iframe,frame,frameset").length).toBe(0);
    expect(document.body.localName).toBe("body");
    // 一般的照樣放
    const ok = withFrame("<p>一</p><span>二</span>");
    host.appendChild(ok);
    host.append("三", document.createElement("em"));
    expect(host.textContent).toContain("一二三");
    expect(posted).toContainEqual({ __wbInteractive: 1, type: "blocked", kind: "frame", uri: "子框架（iframe）" });
    host.remove();
    posted.length = 0;
  });

  it("網頁改掉檢查、拿掉要用的東西也沒用；名稱只轉一次", async () => {
    const keep = { remove: Element.prototype.remove, exec: RegExp.prototype.exec, qsa: Element.prototype.querySelectorAll, qs: Element.prototype.querySelector };
    const lengthDesc = Object.getOwnPropertyDescriptor(NodeList.prototype, "length")!;
    // 先準備好（jsdom 自己建元素、解析時也用 RegExp，改掉之後它就不能用了；瀏覽器不會）
    const box = document.createElement("div");
    document.body.appendChild(box);
    const other = withFrame();
    try {
      Element.prototype.remove = function () {};
      Element.prototype.querySelectorAll = function () {
        return document.createDocumentFragment().childNodes as unknown as NodeListOf<Element>;
      } as typeof Element.prototype.querySelectorAll;
      Element.prototype.querySelector = () => null;
      Object.defineProperty(NodeList.prototype, "length", { get: () => 0, configurable: true });
      box.innerHTML = '<iframe srcdoc="y"></iframe><span><iframe></iframe></span><link rel="preconnect" href="https://a">';
      RegExp.prototype.exec = function () {
        return null;
      };
      await tick();
      RegExp.prototype.exec = keep.exec;
      expect(box.childNodes.item(0)).toBe(box.lastChild);
      expect((box.lastChild as Element).localName).toBe("span");
      expect(box.lastChild!.childNodes.item(0)).toBeNull();
      expect(() => document.body.appendChild(other)).toThrow("互動網頁不能用子框架");
    } finally {
      box.remove();
      Element.prototype.remove = keep.remove;
      RegExp.prototype.exec = keep.exec;
      Element.prototype.querySelectorAll = keep.qsa;
      Element.prototype.querySelector = keep.qs;
      Object.defineProperty(NodeList.prototype, "length", lengthDesc);
    }
    // 第一次轉成文字說 div、第二次說 iframe：只轉一次，用的是第一次的
    let n = 0;
    const tricky = { toString: () => (n++ === 0 ? "div" : "iframe") };
    expect(document.createElement(tricky as unknown as string).localName).toBe("div");
    n = 1;
    expect(() => document.createElement(tricky as unknown as string)).toThrow("互動網頁不能用子框架");
    posted.length = 0;
  });

  it("學生用的區塊（不是試玩用的那一份）不收 App 的試玩指令", async () => {
    const ev = new MessageEvent("message", { data: { __wbProbe: 1, id: 1, step: { action: "list" } } });
    Object.defineProperty(ev, "source", { value: window.parent });
    window.dispatchEvent(ev);
    await tick();
    await new Promise((r) => setTimeout(r, 20));
    expect(posted.filter((m) => (m as { type?: string }).type === "probe")).toEqual([]);
  });
});
