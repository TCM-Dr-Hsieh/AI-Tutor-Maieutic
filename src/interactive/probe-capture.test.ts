// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clampFrameHeight, dispatchFrameMessage } from "./frame";
import { ProbeSession, runProbeSteps, type ProbeEnv } from "./probe";

/**
 * 真的截螢幕（SPEC §9.3「AI 試玩與截圖」）：截圖那一下把試玩框放到瀏覽器的最上層（popover），App 的任何東西都蓋不過；
 * 全螢幕、已經有別的東西在最上層時不截；截完再看一次，畫面變了就丟掉（外部審查 P2：原本只在截之前看五個點）。
 * jsdom 沒有 popover、elementFromPoint、解圖：換成假的
 */

const open = new Set<Element>();
let fullscreen: Element | null = null;
let hitOther = false;
let rectX = 10;
/** 解圖要多久（0：馬上） */
let decodeMs = 0;
/** 網頁裡畫的截圖：true 時假的網頁送一張 600×300（預設失敗，看得出有沒有改用網頁裡畫的） */
let pageShot = false;
/** 假的網頁收到幾次「網頁裡畫的截圖」 */
let pageShotAsked = 0;
/** 假的網頁不回元件的位置（rect） */
let rectSilent = false;
/** 假的網頁不回這些動作 */
const silent = new Set<string>();
/** 假的網頁收到各個動作的時間（最後一次） */
const askedAt = new Map<string, number>();
let current: ProbeSession | null = null;
const saved: Array<() => void> = [];

function stub<T extends object, K extends keyof T>(obj: T, key: K, value: T[K]) {
  const had = Object.prototype.hasOwnProperty.call(obj, key);
  const before = obj[key];
  Object.defineProperty(obj, key, { configurable: true, writable: true, value });
  saved.push(() => {
    if (had) Object.defineProperty(obj, key, { configurable: true, writable: true, value: before });
    else delete (obj as Record<PropertyKey, unknown>)[key as PropertyKey];
  });
}

beforeEach(() => {
  open.clear();
  fullscreen = null;
  hitOther = false;
  rectX = 10;
  decodeMs = 0;
  pageShot = false;
  pageShotAsked = 0;
  rectSilent = false;
  silent.clear();
  askedAt.clear();
  stub(HTMLElement.prototype, "showPopover", function (this: HTMLElement) {
    if (this.getAttribute("popover") == null) throw new Error("不是 popover");
    open.add(this);
  } as unknown as HTMLElement["showPopover"]);
  stub(HTMLElement.prototype, "hidePopover", function (this: HTMLElement) {
    if (!open.has(this)) return;
    const e = new Event("beforetoggle");
    Object.assign(e, { newState: "closed" });
    this.dispatchEvent(e);
    open.delete(this);
  } as unknown as HTMLElement["hidePopover"]);
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => fullscreen });
  saved.push(() => delete (document as unknown as Record<string, unknown>).fullscreenElement);
  const qsa = document.querySelectorAll.bind(document);
  stub(document, "querySelectorAll", ((sel: string) => (sel === ":popover-open" ? [...open] : sel === ":modal" ? [] : qsa(sel))) as typeof document.querySelectorAll);
  stub(document, "elementFromPoint", (() => (hitOther ? document.body : ([...open].map((e) => e.querySelector("iframe")).find(Boolean) ?? null))) as typeof document.elementFromPoint);
  stub(HTMLIFrameElement.prototype, "getBoundingClientRect", function (this: HTMLIFrameElement) {
    const h = parseFloat(this.style.height) || 300;
    return { left: rectX, top: 20, width: 600, height: h, right: rectX + 600, bottom: 20 + h, x: rectX, y: 20, toJSON() {} } as DOMRect;
  });
  const matches = Element.prototype.matches;
  stub(Element.prototype, "matches", function (this: Element, sel: string) {
    return sel === ":popover-open" ? open.has(this) && this.isConnected : matches.call(this, sel);
  } as typeof Element.prototype.matches);
  stub(window, "requestAnimationFrame", ((f: FrameRequestCallback) => setTimeout(() => f(0), 0)) as unknown as typeof requestAnimationFrame);
  // 解圖、canvas：圖的大小寫在網址後面
  class FakeImage {
    naturalWidth = 0;
    naturalHeight = 0;
    onload: (() => void) | null = null;
    set src(v: string) {
      const m = /#(\d+)x(\d+)$/.exec(v);
      this.naturalWidth = Number(m?.[1] ?? 10);
      this.naturalHeight = Number(m?.[2] ?? 10);
      if (decodeMs) setTimeout(() => this.onload?.(), decodeMs);
      else queueMicrotask(() => this.onload?.());
    }
  }
  stub(globalThis as unknown as { Image: unknown }, "Image", FakeImage);
  stub(HTMLCanvasElement.prototype, "getContext", (() => ({ drawImage() {} })) as unknown as HTMLCanvasElement["getContext"]);
  stub(HTMLCanvasElement.prototype, "toDataURL", function (this: HTMLCanvasElement) {
    return `data:image/png;base64,AA==#${this.width}x${this.height}`;
  });
  // 假的網頁：網頁裡畫的截圖一律失敗（看得出有沒有改用網頁裡畫的）
  const orig = ProbeSession.open;
  ProbeSession.open = async (...a: Parameters<typeof orig>) => {
    const s = await orig(...a);
    current = s;
    const win = s.frame!.contentWindow!;
    const emit = (m: Record<string, unknown>) => dispatchFrameMessage(win, { __wbInteractive: 1, ...m });
    Object.defineProperty(win, "postMessage", {
      configurable: true,
      value: (msg: { id: number; step: Record<string, unknown> }) => {
        if (msg.step.action === "screenshot") pageShotAsked++;
        askedAt.set(String(msg.step.action), Date.now());
        if (msg.step.action === "rect" && rectSilent) return;
        if (silent.has(String(msg.step.action))) return;
        queueMicrotask(() =>
          emit(
            msg.step.action === "screenshot"
              ? pageShot
                ? { type: "probe", id: msg.id, ok: true, result: { dataUrl: "data:image/png;base64,AA==#600x300", w: 600, h: 300, fullW: 600, fullH: 300, overflow: false } }
                : { type: "probe", id: msg.id, ok: false, error: "網頁轉成圖失敗" }
              : { type: "probe", id: msg.id, ok: true, result: "ok" },
          ),
        );
      },
    });
    emit({ type: "ready" });
    return s;
  };
  saved.push(() => (ProbeSession.open = orig));
});

afterEach(() => {
  for (const f of saved.splice(0).reverse()) f();
  current = null;
  document.body.innerHTML = "";
});

const shoot = (realCapture: ProbeEnv["realCapture"], signal?: AbortSignal, budgetMs?: number) =>
  runProbeSteps("<p>x</p>", [{ action: "screenshot", real: true }], { params: {}, saved: null, env: { width: 600, realCapture, signal }, title: "彈簧", images: true, budgetMs });
const dialog = (kind: "backdrop" | "aria" = "backdrop") => {
  const d = document.createElement("div");
  if (kind === "backdrop") d.className = "modal-backdrop";
  else {
    d.setAttribute("role", "dialog");
    d.setAttribute("aria-modal", "true");
  }
  document.body.appendChild(d);
  return d;
};
const emitTo = (s: ProbeSession, m: Record<string, unknown>) => dispatchFrameMessage(s.frame!.contentWindow!, { __wbInteractive: 1, ...m });

describe("真的截螢幕：放到最上層、截完再看一次（外部審查 P2）", () => {
  it("截的時候試玩框在最上層（說明的小視窗先開、試玩框後開，在它上面）；截完收回、還原", async () => {
    let during: { host: boolean; panel: boolean; order: string[] } | null = null;
    let before = "";
    const run = await shoot(async () => {
      const host = current!.host;
      const panel = document.querySelector(".interactive-probe-panel")!;
      during = { host: open.has(host), panel: open.has(panel), order: [...open].map((e) => (e === host ? "host" : "panel")) };
      return "data:image/png;base64,AA==#600x300";
    });
    expect(during).toEqual({ host: true, panel: true, order: ["panel", "host"] });
    expect(run.images.map((i) => i.label)).toEqual([expect.stringContaining("真的截螢幕")]);
    expect(run.lines[0].ok).toBe(true);
    // 收回：不是 popover、說明的小視窗拿掉、試玩框回到看不見的樣子
    expect(open.size).toBe(0);
    expect(document.querySelector(".interactive-probe-panel")).toBeNull();
    before = current!.host.style.opacity;
    expect(before).toBe("0");
    expect(current!.host.hasAttribute("popover")).toBe(false);
  });

  it("學生正在用全螢幕：不截（不蓋住學生在看的），改用網頁裡畫的", async () => {
    fullscreen = document.createElement("div");
    let called = 0;
    const run = await shoot(async () => (called++, "data:image/png;base64,AA==#600x300"));
    expect(called).toBe(0);
    expect(run.images).toEqual([]);
    expect(run.lines[0].text).toContain("學生正在用全螢幕");
    expect(run.lines[0].text).toContain("改用網頁裡畫的");
  });

  it("已經有別的東西在最上層（對話框、別的 popover）：不截", async () => {
    const other = document.createElement("div");
    other.setAttribute("popover", "manual");
    document.body.appendChild(other);
    other.showPopover();
    let called = 0;
    const run = await shoot(async () => (called++, "data:image/png;base64,AA==#600x300"));
    expect(called).toBe(0);
    expect(run.lines[0].text).toContain("畫面上有別的視窗在最上層");
  });

  it("不能放到最上層的版本（沒有 popover）：不截", async () => {
    stub(HTMLElement.prototype, "showPopover", undefined as unknown as HTMLElement["showPopover"]);
    let called = 0;
    const run = await shoot(async () => (called++, "data:image/png;base64,AA==#600x300"));
    expect(called).toBe(0);
    expect(run.lines[0].text).toContain("不能把試玩框放到最上層");
  });

  it("截之前那一塊最上面不是試玩框：不截（原本的五點檢查留著）", async () => {
    hitOther = true;
    let called = 0;
    const run = await shoot(async () => (called++, "data:image/png;base64,AA==#600x300"));
    expect(called).toBe(0);
    expect(run.lines[0].text).toContain("畫面上有別的東西蓋住");
  });

  const changes: Array<[string, () => void]> = [
    ["別的東西跑到最上層", () => {
      const other = document.createElement("div");
      other.setAttribute("popover", "manual");
      document.body.appendChild(other);
      other.showPopover();
    }],
    ["進了全螢幕", () => (fullscreen = document.createElement("div"))],
    ["試玩框被收起來", () => current!.host.hidePopover()],
    ["位置變了", () => (rectX = 50)],
    ["那一塊最上面不是試玩框了", () => (hitOther = true)],
    // 子 agent 複查 P3：開了又關（截完已經不在）、從 DOM 拿掉（不送 beforetoggle）、進了又出全螢幕
    ["別的東西開了又關", () => {
      const other = document.createElement("div");
      document.body.appendChild(other);
      const e = new Event("beforetoggle");
      Object.assign(e, { newState: "open" });
      other.dispatchEvent(e);
    }],
    ["小視窗被拿出 DOM", () => document.querySelector(".interactive-probe-panel")!.remove()],
    ["試玩框被拿出 DOM", () => current!.host.remove()],
    ["進了又出全螢幕", () => document.dispatchEvent(new Event("fullscreenchange"))],
    // 子 agent 第三次複查 P3
    ["截圖途中縮到最小又回來", () => document.dispatchEvent(new Event("visibilitychange"))],
  ];
  for (const [what, change] of changes) {
    it(`截圖時畫面變了（${what}）：丟掉這張`, async () => {
      const run = await shoot(async () => {
        change();
        return "data:image/png;base64,AA==#600x300";
      });
      expect(run.images).toEqual([]);
      expect(run.lines[0].text).toContain("截圖時畫面變了");
      expect(document.querySelector(".interactive-probe-panel")).toBeNull();
      expect(current!.host.hasAttribute("popover")).toBe(false);
    });
  }

  it("截圖時網頁回報新的高度：框的高度不動，這張照樣用（子 agent 複查 P3：原本框變高，被當成畫面變了）", async () => {
    let hBefore = "";
    let hAfter = "";
    let fr: HTMLIFrameElement | null = null;
    const run = await shoot(async () => {
      fr = current!.frame!;
      hBefore = fr.style.height;
      emitTo(current!, { type: "height", h: 900 });
      hAfter = current!.frame!.style.height;
      return "data:image/png;base64,AA==#600x300";
    });
    expect(hAfter).toBe(hBefore);
    expect(run.images.map((i) => i.label)).toEqual([expect.stringContaining("真的截螢幕")]);
    // 截完照網頁說的高度（子 agent 第二次複查 P3：原本回到截圖前的高度，之後網頁不會再送一次）
    expect(current!.contentHeight).toBe(900);
    expect(fr!.style.height).toBe(`${clampFrameHeight(900, window.innerHeight || 800)}px`);
  });

  it("畫面一直沒有更新（App 被縮到最小，requestAnimationFrame 不跑）：等一下就不截，不讓排在後面的一直等；不截還沒畫上去的舊畫面", async () => {
    stub(window, "requestAnimationFrame", (() => 0) as unknown as typeof requestAnimationFrame);
    let called = 0;
    const t0 = Date.now();
    const run = await shoot(async () => (called++, "data:image/png;base64,AA==#600x300"));
    expect(called).toBe(0);
    expect(run.lines[0].text).toContain("畫面沒有更新");
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(document.querySelector(".interactive-probe-panel")).toBeNull();
  }, 10_000);

  it("等畫面更新時按停止：馬上結束", async () => {
    stub(window, "requestAnimationFrame", (() => 0) as unknown as typeof requestAnimationFrame);
    const stop = new AbortController();
    const t0 = Date.now();
    setTimeout(() => stop.abort(), 600);
    await expect(shoot(async () => "data:image/png;base64,AA==#600x300", stop.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t0).toBeLessThan(1800);
    expect(document.querySelector(".interactive-probe-panel")).toBeNull();
  });

  // 外部審查第二次 P3：等畫面、截、解碼共用停止訊號與截止時間
  it("解碼時按停止：馬上結束，不等解碼", async () => {
    decodeMs = 3000;
    const stop = new AbortController();
    let t0 = 0;
    await expect(
      shoot(async () => {
        t0 = Date.now();
        setTimeout(() => stop.abort(), 100);
        return "data:image/png;base64,AA==#600x300";
      }, stop.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it("網頁裡畫的截圖解碼時按停止：也馬上結束", async () => {
    pageShot = true;
    decodeMs = 3000;
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 600);
    const t0 = Date.now();
    await expect(runProbeSteps("<p>x</p>", [{ action: "screenshot" }], { params: {}, saved: null, env: { width: 600, signal: stop.signal }, title: "彈簧", images: true })).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t0).toBeLessThan(1800);
  });

  it("等畫面的時候已經有東西開關：連截都不截", async () => {
    let called = 0;
    // 準備好之後 0.3 秒開始截，接著等畫面、再等 0.2 秒：這時有別的東西開了又關
    setTimeout(() => {
      const other = document.createElement("div");
      document.body.appendChild(other);
      other.dispatchEvent(new Event("beforetoggle"));
    }, 400);
    const run = await shoot(async () => (called++, "data:image/png;base64,AA==#600x300"));
    expect(called).toBe(0);
    expect(run.lines[0].text).toContain("截圖時畫面變了");
  });

  it("排隊等別人截圖時時間用完：輪到時不開始（小視窗也不出現）", async () => {
    let started!: () => void;
    const inA = new Promise<void>((r) => (started = r));
    const a = shoot(async () => {
      started();
      await new Promise((r) => setTimeout(r, 2500));
      return "data:image/png;base64,AA==#600x300";
    });
    await inA;
    let panels = 0;
    const watch = new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => (n as Element).classList?.contains("interactive-probe-panel") && panels++)));
    watch.observe(document.body, { childList: true });
    let called = 0;
    const t0 = Date.now();
    const run = await shoot(async () => (called++, "data:image/png;base64,AA==#600x300"), undefined, 800);
    // 時間到了就不再等前一張（第三次外部審查 P3：原本等前一張截完）
    expect(Date.now() - t0).toBeLessThan(1800);
    watch.disconnect();
    await a;
    expect(called).toBe(0);
    expect(panels).toBe(0);
    // 原因寫對（不是「別的視窗在最上層」：前一張的試玩框還開著）
    expect(run.lines[0].text).toContain("真的截螢幕失敗（試玩的時間用完了，沒有真的截螢幕）");
  }, 10_000);

  it("截指定的元件、網頁一直不回位置：等到時間用完就收起（第三次外部審查 P3：原本最多再等 3 秒）", async () => {
    rectSilent = true;
    let called = 0;
    const t0 = Date.now();
    const run = await runProbeSteps("<p>x</p>", [{ action: "screenshot", real: true, target: "場景" }], {
      params: {},
      saved: null,
      env: { width: 600, realCapture: async () => (called++, "data:image/png;base64,AA==#600x300") },
      title: "彈簧",
      images: true,
      budgetMs: 700,
    });
    expect(called).toBe(0);
    // 原因寫對（不是「網頁沒有回應」）
    expect(run.lines[0].text).toContain("真的截螢幕失敗（試玩的時間用完了，沒有真的截螢幕）");
    expect(Date.now() - t0).toBeLessThan(2200);
    expect(document.querySelector(".interactive-probe-panel")).toBeNull();
  });

  // 第四次外部審查 P3：剩不到 0.5 秒時原本照樣等 0.5 秒，逾時說「網頁沒有回應」。
  // 前面先等 0.3 秒、步驟之後 0.15 秒：剩約 0.25 秒，加上步驟之後的 0.15 秒約 0.4 秒（原本至少 0.5＋0.15 秒）
  it("網頁裡畫的截圖、剩下的時間不多、網頁一直不回：等到時間用完就停，說時間用完、等了幾秒（不改成真的截螢幕）", async () => {
    silent.add("screenshot");
    let called = 0;
    const run = await runProbeSteps("<p>x</p>", [{ action: "wait", ms: 300 }, { action: "screenshot" }], {
      params: {},
      saved: null,
      env: { width: 600, realCapture: async () => (called++, "data:image/png;base64,AA==#600x300") },
      title: "彈簧",
      images: true,
      budgetMs: 700,
    });
    const end = Date.now();
    expect(askedAt.has("screenshot")).toBe(true);
    expect(end - askedAt.get("screenshot")!).toBeLessThan(600);
    // 寫出等了幾秒：AI 分得出「只剩一點時間」和「網頁真的卡了很久」（子 agent 第八次複查 P3）
    expect(run.lines[1].text).toMatch(/^截圖失敗：試玩的時間用完了（等了 0\.\d 秒，網頁沒有送來截圖）$/);
    expect(called).toBe(0);
  });

  // 「時間還夠」的兩個：時限用參數縮短（子 agent 第八次複查 P3：原本真的等滿 15 秒、10 秒）
  it("網頁裡畫的截圖、時間還夠、網頁一直不回：照舊說網頁沒有回應，改成真的截螢幕", async () => {
    silent.add("screenshot");
    let called = 0;
    const run = await runProbeSteps("<p>x</p>", [{ action: "screenshot" }], {
      params: {},
      saved: null,
      env: { width: 600, realCapture: async () => (called++, "data:image/png;base64,AA==#600x300") },
      title: "彈簧",
      images: true,
      budgetMs: 60_000,
      shotTimeoutMs: 300,
    });
    expect(called).toBe(1);
    expect(run.lines[0].text).toContain("網頁裡畫失敗（網頁沒有回應（可能卡住了）），改成真的截螢幕");
  });

  it("一般步驟、剩下的時間不多、網頁一直不回：等到時間用完就停，說時間用完、等了幾秒（不說網頁卡住）", async () => {
    silent.add("read");
    const run = await runProbeSteps("<p>x</p>", [{ action: "wait", ms: 300 }, { action: "read", target: "a" }, { action: "read", target: "b" }], {
      params: {},
      saved: null,
      env: { width: 600 },
      title: "彈簧",
      images: true,
      budgetMs: 700,
    });
    const end = Date.now();
    expect(askedAt.has("read")).toBe(true);
    expect(end - askedAt.get("read")!).toBeLessThan(600);
    expect(run.lines.map((l) => l.ok)).toEqual([true, false]);
    expect(run.lines[1].text).toMatch(/^試玩的時間用完了（等了 0\.\d 秒，網頁沒有回覆）$/);
    // 後面的照「超過時間」的規則不做，不說網頁卡住
    expect(run.notes).toEqual(["超過 0.7 秒，從第 3 步起沒有做"]);
  });

  it("一般步驟、時間還夠、網頁一直不回：照舊說網頁沒有回應、後面的不做", async () => {
    silent.add("read");
    const run = await runProbeSteps("<p>x</p>", [{ action: "read", target: "a" }, { action: "read", target: "b" }], {
      params: {},
      saved: null,
      env: { width: 600 },
      title: "彈簧",
      images: true,
      budgetMs: 60_000,
      stepTimeoutMs: 300,
    });
    expect(run.lines.map((l) => [l.ok, l.text])).toEqual([[false, "網頁沒有回應（可能卡住了）"]]);
    expect(run.notes).toEqual(["網頁沒有回應（可能卡住了），後面的步驟沒有做"]);
  });

  it("等待被時限截短：寫出實際等了多久（第五次外部審查 P3：原本照樣回報 ok，AI 以為已經等滿了）；沒被截短的照舊 ok", async () => {
    const run = await runProbeSteps("<p>x</p>", [{ action: "wait", ms: 5000 }], { params: {}, saved: null, env: { width: 600 }, title: "彈簧", images: true, budgetMs: 300 });
    expect(run.lines.map((l) => l.ok)).toEqual([false]);
    expect(run.lines[0].text).toMatch(/^只等了 0\.\d 秒（試玩的時間快用完了，沒有等滿 5\.0 秒）$/);
    const full = await runProbeSteps("<p>x</p>", [{ action: "wait", ms: 50 }], { params: {}, saved: null, env: { width: 600 }, title: "彈簧", images: true, budgetMs: 60_000 });
    expect(full.lines.map((l) => [l.ok, l.text])).toEqual([[true, "ok"]]);
  });

  it("上一張被打斷、原生截圖還在跑：下一張等它真的結束才開始（第三次外部審查 P3）", async () => {
    let aNativeEnd = 0;
    const d = { el: null as HTMLElement | null };
    const ra = await shoot(async () => {
      d.el = dialog();
      await new Promise((r) => setTimeout(r, 1200));
      aNativeEnd = Date.now();
      return "data:image/png;base64,AA==#600x300";
    });
    expect(ra.images).toEqual([]);
    expect(aNativeEnd).toBe(0);
    d.el!.remove();
    let bStart = 0;
    const rb = await shoot(async () => ((bStart = Date.now()), "data:image/png;base64,AA==#600x300"));
    expect(rb.images.map((i) => i.label)).toEqual([expect.stringContaining("真的截螢幕")]);
    expect(aNativeEnd).toBeGreaterThan(0);
    expect(bStart).toBeGreaterThanOrEqual(aNativeEnd);
  }, 10_000);

  it("試玩的時間已經用完：不開始原生截圖（原本截得夠快時照樣採用）", async () => {
    let called = 0;
    const run = await shoot(async () => (called++, "data:image/png;base64,AA==#600x300"), undefined, 150);
    expect(called).toBe(0);
    expect(run.images).toEqual([]);
    expect(run.lines[0].text).toContain("時間用完");
    // 時間用完了：不再改用網頁裡畫的（子 agent 第四次複查 P3：原本照樣送、白等 0.5 秒）
    expect(pageShotAsked).toBe(0);
  });

  it("解碼超過截止時間：不用這張", async () => {
    decodeMs = 3000;
    const t0 = Date.now();
    const run = await shoot(async () => "data:image/png;base64,AA==#600x300", undefined, 900);
    expect(run.images).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(2800);
  });

  it("等畫面更新也受截止時間限制（不等滿 3 秒）", async () => {
    stub(window, "requestAnimationFrame", (() => 0) as unknown as typeof requestAnimationFrame);
    let called = 0;
    const t0 = Date.now();
    const run = await shoot(async () => (called++, "data:image/png;base64,AA==#600x300"), undefined, 400);
    expect(called).toBe(0);
    expect(run.lines[0].text).toContain("時間用完");
    expect(Date.now() - t0).toBeLessThan(1800);
  });

  // 外部審查第二次 P3（使用者定案 A）：App 自己的對話視窗（設定、確認、大視窗）開著時不截；截圖途中才開的，立刻收起、丟掉
  for (const kind of ["backdrop", "aria"] as const) {
    it(`App 的對話視窗開著（${kind === "backdrop" ? ".modal-backdrop" : "aria-modal"}）：不截，改用網頁裡畫的`, async () => {
      dialog(kind);
      let called = 0;
      const run = await shoot(async () => (called++, "data:image/png;base64,AA==#600x300"));
      expect(called).toBe(0);
      expect(run.lines[0].text).toContain("App 的對話視窗開著");
      expect(run.lines[0].text).toContain("改用網頁裡畫的");
    });
  }

  it("等畫面更新時開了對話視窗：馬上收起試玩框、不截（不等滿 3 秒）", async () => {
    stub(window, "requestAnimationFrame", (() => 0) as unknown as typeof requestAnimationFrame);
    let called = 0;
    setTimeout(() => dialog(), 900);
    const t0 = Date.now();
    const run = await shoot(async () => (called++, "data:image/png;base64,AA==#600x300"));
    expect(called).toBe(0);
    expect(run.lines[0].text).toContain("對話視窗");
    expect(Date.now() - t0).toBeLessThan(2500);
    expect(document.querySelector(".interactive-probe-panel")).toBeNull();
  });

  it("截圖中開了對話視窗：立刻收起試玩框（不等截完）、丟掉這張", async () => {
    let goneEarly: boolean | null = null;
    const run = await shoot(async () => {
      dialog("aria");
      await new Promise((r) => setTimeout(r, 150));
      goneEarly = document.querySelector(".interactive-probe-panel") === null && !current!.host.hasAttribute("popover");
      await new Promise((r) => setTimeout(r, 1000));
      return "data:image/png;base64,AA==#600x300";
    });
    expect(goneEarly).toBe(true);
    expect(run.images).toEqual([]);
    expect(run.lines[0].text).toContain("對話視窗");
  });

  it("App 不在畫面上（縮到最小、切到別的視窗分頁）：不截", async () => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    saved.push(() => delete (document as unknown as Record<string, unknown>).visibilityState);
    let called = 0;
    const run = await shoot(async () => (called++, "data:image/png;base64,AA==#600x300"));
    expect(called).toBe(0);
    expect(run.lines[0].text).toContain("App 不在畫面上");
  });

  it("排隊等別人截圖時按停止：馬上結束，不等前一個截完（子 agent 複查 P3）；前一個照常", async () => {
    let started!: () => void;
    const inA = new Promise<void>((r) => (started = r));
    const a = shoot(async () => {
      started();
      await new Promise((r) => setTimeout(r, 2500));
      return "data:image/png;base64,AA==#600x300";
    });
    await inA;
    const stop = new AbortController();
    const t0 = Date.now();
    setTimeout(() => stop.abort(), 400);
    await expect(shoot(async () => "data:image/png;base64,AA==#600x300", stop.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t0).toBeLessThan(1500);
    // 下一個照樣等前一個截完（停止的那一個先離開，不會讓排在後面的插隊）
    let cStart = 0;
    const c = shoot(async () => ((cStart = Date.now()), "data:image/png;base64,AA==#600x300"));
    const ra = await a;
    const aEnd = Date.now();
    expect(ra.images.map((i) => i.label)).toEqual([expect.stringContaining("真的截螢幕")]);
    await c;
    expect(cStart).toBeGreaterThanOrEqual(aEnd - 50);
  });
});
