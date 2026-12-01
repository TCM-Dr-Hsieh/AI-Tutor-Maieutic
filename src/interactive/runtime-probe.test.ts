// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { interactiveRuntime } from "./runtime";

// 這一份單獨一個檔案：wb 在網頁裡只跑一次（試玩用的那一份：boot.probe）
const fakeParent = { postMessage: (m: unknown) => void posted.push(m as Record<string, unknown>) };
const posted: Record<string, unknown>[] = [];
Object.defineProperty(window, "parent", { value: fakeParent, configurable: true });
// jsdom 沒有排版：元件都當成看得到（100×20）
Element.prototype.getBoundingClientRect = function () {
  return { x: 10, y: 10, left: 10, top: 10, width: 100, height: 20, right: 110, bottom: 30, toJSON: () => ({}) } as DOMRect;
};
// 3D 的畫面要保留：getContext 收到的參數。ctx2d：要畫 2D 的測試換成什麼都不做的假畫布（jsdom 沒有畫布）
const ctxCalls: unknown[] = [];
let ctx2d: unknown = null;
HTMLCanvasElement.prototype.getContext = function (_t: string, o?: unknown) {
  ctxCalls.push(o);
  return ctx2d;
} as unknown as typeof HTMLCanvasElement.prototype.getContext;
// 程式送的指標事件沒有真的指標：瀏覽器的 setPointerCapture 丟 NotFoundError、鎖定滑鼠被拒絕
Element.prototype.setPointerCapture = function (id: number) {
  if (id === 7) throw new DOMException("其他錯誤", "InvalidStateError");
  throw new DOMException("No active pointer", "NotFoundError");
};
// jsdom 也沒有這兩個：照瀏覽器（沒有真的指標）
Element.prototype.releasePointerCapture = function () {
  throw new DOMException("No active pointer", "NotFoundError");
};
Element.prototype.hasPointerCapture = function () {
  return false;
};
Element.prototype.requestPointerLock = function () {
  return Promise.reject(new DOMException("需要使用者的操作", "NotAllowedError")) as unknown as void;
} as typeof Element.prototype.requestPointerLock;
// 聲音：影音的 muted（原本的存取）、play；Web Audio、朗讀（jsdom 沒有：假的）
const mutedDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "muted")!;
const realMuted = (m: HTMLMediaElement) => mutedDesc.get!.call(m) as boolean;
const playedMuted: boolean[] = [];
HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
  playedMuted.push(realMuted(this));
  return Promise.resolve();
};
class FakeGain {
  gain = { value: 1 };
  to: unknown[] = [];
  connect(d: unknown) {
    this.to.push(d);
  }
}
const realDest = { name: "speakers" };
class BaseAudioContext {
  get destination(): unknown {
    return realDest;
  }
  createGain() {
    return new FakeGain();
  }
}
const audio = window as unknown as Record<string, unknown>;
audio.BaseAudioContext = BaseAudioContext;
audio.AudioContext = class extends BaseAudioContext {};
audio.OfflineAudioContext = class extends BaseAudioContext {};
const speak = vi.fn();
audio.speechSynthesis = { speak };
interactiveRuntime({ inApp: true, params: {}, saved: null, theme: null, appOrigin: "http://app", probe: true });
const wb = (window as unknown as { wb: Record<string, (...a: unknown[]) => HTMLElement & Record<string, unknown>> }).wb;

// jsdom 沒有 PointerEvent：要用的測試換上這個。照 Chromium：程式建立的事件 getCoalescedEvents() 是空陣列
class FakePointerEvent extends MouseEvent {
  pointerId: number;
  pointerType: string;
  isPrimary: boolean;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
    this.pointerType = init.pointerType ?? "";
    this.isPrimary = init.isPrimary ?? false;
  }
  getCoalescedEvents() {
    return [];
  }
}
/** 換上假的 PointerEvent、假的 2D 畫布，放一個容器 #padbox；做完都還原 */
async function withPointer(run: (host: HTMLElement) => Promise<void>) {
  const noop = () => ({ width: 0 });
  ctx2d = new Proxy({} as Record<string | symbol, unknown>, { get: (t, k) => (k in t ? t[k] : noop), set: (t, k, v) => ((t[k] = v), true) });
  vi.stubGlobal("PointerEvent", FakePointerEvent);
  const host = document.createElement("div");
  host.id = "padbox";
  document.body.append(host);
  try {
    await run(host);
  } finally {
    vi.unstubAllGlobals();
    ctx2d = null;
    host.remove();
  }
}

let nextId = 1;
/** App 送一個指令，等網頁回覆 */
async function send(step: Record<string, unknown>): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const id = nextId++;
  const ev = new MessageEvent("message", { data: { __wbProbe: 1, id, step } });
  Object.defineProperty(ev, "source", { value: fakeParent });
  window.dispatchEvent(ev);
  await vi.waitFor(() => expect(posted.some((m) => m.type === "probe" && m.id === id)).toBe(true));
  const m = posted.find((x) => x.type === "probe" && x.id === id)!;
  return { ok: m.ok as boolean, result: m.result, error: m.error as string | undefined };
}

describe("網頁裡的試玩執行器（SPEC §9.3「AI 試玩與截圖」）", () => {
  document.body.innerHTML = `<div id="ui"></div><label><input type="checkbox" id="cb"> 顯示軌跡</label><select id="sel"><option value="a">正弦</option><option value="b">拋物線</option></select><textarea id="ta"></textarea><canvas id="cv"></canvas><p id="note">說明文字</p>`;
  const seen: string[] = [];
  const k = wb.slider({ label: "彈性常數 k", min: 1, max: 10, value: 4, parent: "#ui", onInput: (v: unknown) => void seen.push(`k=${v}`) });
  const T = wb.readout({ label: "週期", unit: "s", parent: "#ui" }) as unknown as { set(v: number): void };
  T.set(3.14);
  wb.button({ label: "開始", parent: "#ui", onClick: () => void seen.push("開始") });

  it("列出看得到、能操作的元件；用畫面上的字、CSS 選擇器找；找不到的說明", async () => {
    const list = (await send({ action: "list" })).result as Array<Record<string, unknown>>;
    expect(list.map((i) => `${i.kind}:${i.name}`)).toEqual(["range:彈性常數 k", "button:開始", "checkbox:顯示軌跡", "select:", "canvas:cv"]);
    expect(list[0]).toMatchObject({ min: 1, max: 10 });
    expect((await send({ action: "read", target: "彈性常數 k" })).result).toBe("4");
    expect((await send({ action: "read", target: "週期" })).result).toBe("3.14 s");
    expect((await send({ action: "read", target: "說明" })).result).toBe("說明文字");
    expect((await send({ action: "read", selector: "#note" })).result).toBe("說明文字");
    expect(await send({ action: "read", target: "沒有這個" })).toMatchObject({ ok: false, error: "畫面上找不到「沒有這個」" });
    expect(await send({ action: "read", selector: "##" })).toMatchObject({ ok: false, error: "CSS 選擇器寫錯了：##" });
    expect(await send({ action: "read", ref: "p999" })).toMatchObject({ ok: false, error: "元件已經不在網頁裡" });
    expect(await send({ action: "read" })).toMatchObject({ ok: false, error: "要給 target（畫面上的字）或 selector" });
    // list 的編號之後用得到
    expect((await send({ action: "read", ref: list[0].ref })).result).toBe("4");
    // 完全一樣的優先（「開始前說明」在前面也不會被當成「開始」）
    const box = document.createElement("div");
    box.innerHTML = `<button id="b1" aria-label="開始前說明">?</button>`;
    document.body.prepend(box);
    expect((await send({ action: "click", target: "開始" })).ok).toBe(true);
    expect(seen).toContain("開始");
    seen.length = 0;
    box.remove();
  });

  it("設值：滑桿送出 input、change；勾選框；下拉選單照字或值；文字框", async () => {
    expect((await send({ action: "set", target: "彈性常數 k", value: 8 })).result).toBe("8");
    expect(seen).toContain("k=8");
    expect(k.value).toBe(8);
    expect((await send({ action: "set", target: "顯示軌跡", value: true })).result).toBe("true");
    expect((document.getElementById("cb") as HTMLInputElement).checked).toBe(true);
    expect((await send({ action: "set", target: "顯示軌跡", value: "false" })).result).toBe("false");
    expect((await send({ action: "set", selector: "#sel", value: "拋物線" })).result).toBe("拋物線");
    expect((await send({ action: "read", selector: "#sel" })).result).toBe("拋物線");
    expect(await send({ action: "set", selector: "#sel", value: "沒有" })).toMatchObject({ ok: false, error: "選單裡沒有「沒有」" });
    expect((await send({ action: "set", selector: "#ta", value: "答案" })).result).toBe("答案");
    expect(await send({ action: "set", selector: "#note", value: 1 })).toMatchObject({ ok: false });
  });

  it("按、在元件上點或拖曳、按鍵：送出滑鼠（沒有 PointerEvent 時）與鍵盤事件", async () => {
    await send({ action: "click", target: "開始" });
    expect(seen).toContain("開始");
    const cv = document.getElementById("cv")!;
    const events: string[] = [];
    for (const t of ["mousedown", "mousemove", "mouseup", "click"]) cv.addEventListener(t, (e) => void events.push(`${t}@${(e as MouseEvent).clientX},${(e as MouseEvent).clientY}`));
    await send({ action: "pointer", selector: "#cv", points: [[0.5, 0.5]] });
    expect(events).toEqual(["mousedown@60,20", "mouseup@60,20", "click@60,20"]);
    events.length = 0;
    await send({ action: "pointer", selector: "#cv", points: [[0, 0], [1, 1]] });
    expect(events[0]).toBe("mousedown@10,10");
    expect(events.filter((e) => e.startsWith("mousemove")).length).toBe(5);
    // 拖曳之後也送 click（照 Chromium），送給按下、放開兩個元素共同的上層
    expect(events.slice(-2)).toEqual(["mouseup@110,30", "click@110,30"]);
    const keys: string[] = [];
    document.addEventListener("keydown", (e) => void keys.push(`${e.key}/${e.code}`));
    await send({ action: "key", key: "ArrowLeft" });
    await send({ action: "key", key: "Space" });
    await send({ action: "key", key: "a" });
    expect(keys).toEqual(["ArrowLeft/ArrowLeft", " /Space", "a/KeyA"]);
  });

  it("指標事件（有 PointerEvent 時）照規定：按下、放開是左鍵（button 0），移動時 button 是 -1、buttons 是 1", async () => {
    // 網頁的程式在 pointermove 看 e.button 時，試玩和真的滑鼠要一樣（第九次外部審查後的子 agent 複查）
    await withPointer(async () => {
      const cv = document.getElementById("cv")!;
      const got: string[] = [];
      for (const t of ["pointerdown", "pointermove", "pointerup", "mousemove"]) cv.addEventListener(t, (e) => void got.push(`${t}:${(e as MouseEvent).button}/${(e as MouseEvent).buttons}`));
      await send({ action: "pointer", selector: "#cv", points: [[0, 0], [1, 1]] });
      expect(got).toEqual(["pointerdown:0/1", ...Array.from({ length: 5 }, () => ["pointermove:-1/1", "mousemove:0/1"]).flat(), "pointerup:0/0"]);
    });
  });

  it("手寫板：試玩拖曳畫得出一整筆（程式送的事件 getCoalescedEvents 是空陣列，要改用事件本身）", async () => {
    // Chromium 裡程式建立的 PointerEvent 呼叫 getCoalescedEvents() 回傳 []（不是 undefined）；原本只記到按下去那一點（子 agent 複查）
    await withPointer(async () => {
      const seenPts: number[] = [];
      const pad = wb.sketchPad({ parent: "#padbox", onChange: (p: unknown) => void seenPts.push((p as unknown[]).length) }) as unknown as { points(): unknown[] };
      // jsdom 沒有排版：每個元件都是 (10,10) 起、100×20；手寫板 480×300，左右留白 40、12，上下 12、32
      await send({ action: "pointer", selector: "#padbox canvas", points: [[0.2, 0.5], [0.8, 0.5]] });
      expect(pad.points().length).toBeGreaterThan(100);
      expect(seenPts.at(-1)).toBe(pad.points().length);
    });
  });

  it("試玩照瀏覽器的擷取：網頁按下時擷取了指標，之後的移動、放開送給擷取的元件，放開之後才送 lostpointercapture", async () => {
    // 第十次外部審查 P3：從手寫板裡起筆、在旁邊放開，原本放開送給旁邊的元件，手寫板的 onChange 一次都沒執行
    await withPointer(async (host) => {
      const changes: number[] = [];
      const pad = wb.sketchPad({ parent: "#padbox", onChange: (p: unknown) => void changes.push((p as unknown[]).length) }) as unknown as HTMLElement & { points(): unknown[] };
      const side = document.createElement("p");
      host.append(side);
      const cv = pad.querySelector("canvas")!;
      const order: string[] = [];
      const cap: string[] = [];
      for (const t of ["pointermove", "pointerup", "mousemove", "mouseup", "gotpointercapture", "lostpointercapture", "click"]) {
        cv.addEventListener(t, (e) => {
          order.push(`canvas:${t}`);
          if (t.endsWith("pointercapture")) cap.push(`${t}:${(e as MouseEvent).button}/${(e as MouseEvent).buttons}`);
        });
        side.addEventListener(t, () => void order.push(`side:${t}`));
      }
      // jsdom 沒有排版：x 在 80 以前是手寫板，之後是旁邊的元件
      Object.defineProperty(document, "elementFromPoint", { value: (x: number) => (x < 80 ? cv : side), configurable: true });
      try {
        await send({ action: "pointer", selector: "#padbox", points: [[0.2, 0.5], [0.9, 0.5]] });
      } finally {
        delete (document as unknown as Record<string, unknown>).elementFromPoint;
      }
      expect(changes).toEqual([pad.points().length]);
      expect(order.filter((s) => s.startsWith("side"))).toEqual([]);
      expect(order[0]).toBe("canvas:gotpointercapture");
      // 照 Chromium 實測（子 agent）：放開時 pointerup → mouseup → lostpointercapture → click（拖曳之後也送 click，有擷取就送給擷取的元件）；
      // 移動途中的 gotpointercapture 是 -1／1，放開之後的 lostpointercapture 是 0／0
      expect(order.slice(-4)).toEqual(["canvas:pointerup", "canvas:mouseup", "canvas:lostpointercapture", "canvas:click"]);
      expect(cap).toEqual(["gotpointercapture:-1/1", "lostpointercapture:0/0"]);
      // 放開之後就沒有擷取了：再點旁邊的元件，事件送給旁邊的
      const before = order.length;
      Object.defineProperty(document, "elementFromPoint", { value: () => side, configurable: true });
      try {
        await send({ action: "pointer", selector: "#padbox", points: [[0.9, 0.5], [0.95, 0.5]] });
      } finally {
        delete (document as unknown as Record<string, unknown>).elementFromPoint;
      }
      expect(order.slice(before).every((s) => s.startsWith("side"))).toBe(true);
    });
  });

  it("試玩的 click 照 Chromium：網頁按下時擷取到別的元件，click 送給擷取的元件；拖曳沒有擷取時，click 送給按下、放開兩個元素共同的上層", async () => {
    await withPointer(async (host) => {
      host.innerHTML = `<div id="ca">A</div><div id="cb">B</div>`;
      const [a, b] = [host.querySelector("#ca")!, host.querySelector("#cb")!];
      const clicks: string[] = [];
      document.addEventListener("click", (e) => void clicks.push((e.target as Element).id));
      const grab = (e: Event) => b.setPointerCapture((e as PointerEvent).pointerId);
      a.addEventListener("pointerdown", grab);
      await send({ action: "pointer", selector: "#ca", points: [[0.5, 0.5]] });
      a.removeEventListener("pointerdown", grab);
      expect(clicks).toEqual(["cb"]);
      // 從 A 拖到 B、沒有擷取：click 送給兩個共同的上層（#padbox）
      Object.defineProperty(document, "elementFromPoint", { value: (x: number) => (x < 60 ? a : b), configurable: true });
      try {
        await send({ action: "pointer", selector: "#padbox", points: [[0.2, 0.5], [0.9, 0.5]] });
      } finally {
        delete (document as unknown as Record<string, unknown>).elementFromPoint;
      }
      expect(clicks).toEqual(["cb", "padbox"]);
    });
  });

  it("試玩的 click 照 Chromium：是 PointerEvent（帶這次手勢的指標）；按下去的元素在送 click 之前被移除過（含搬到別處）就不送；放開時（按鍵已經放開）不能再擷取", async () => {
    // 第十一次外部審查的 3 個 P3
    await withPointer(async (host) => {
      host.innerHTML = `<div id="ca">A</div><div id="cb">B</div><div id="cc"></div>`;
      const [a, b, c] = ["#ca", "#cb", "#cc"].map((s) => host.querySelector(s)!);
      const clicks: string[] = [];
      // Chromium 實測（子 agent）：click 的 isPrimary 是 false（同一次的 pointerdown、pointerup 是 true）
      const onClick = (e: Event) => void clicks.push(`${(e.target as Element).id}:${(e as PointerEvent).pointerId}/${(e as PointerEvent).pointerType}/${(e as PointerEvent).isPrimary}`);
      document.addEventListener("click", onClick);
      const ups: string[] = [];
      const onUp = (e: Event) => void ups.push((e.target as Element).id);
      document.addEventListener("mouseup", onUp);
      const tap = async () => send({ action: "pointer", selector: "#ca", points: [[0.5, 0.5]] });
      try {
        // click 帶指標資訊
        await tap();
        expect(clicks).toEqual(["ca:1/mouse/false"]);
        // 放開時把擷取交給別的元件：按鍵已經放開，照規定不擷取（hasPointerCapture 是 false），原本的擷取照常解除
        const seen: string[] = [];
        const down = (e: Event) => a.setPointerCapture((e as PointerEvent).pointerId);
        const up = (e: Event) => {
          b.setPointerCapture((e as PointerEvent).pointerId);
          seen.push(`a:${a.hasPointerCapture(1)} b:${b.hasPointerCapture(1)}`);
        };
        for (const t of ["gotpointercapture", "lostpointercapture"]) b.addEventListener(t, () => void seen.push(`b:${t}`));
        a.addEventListener("pointerdown", down);
        a.addEventListener("pointerup", up);
        await tap();
        a.removeEventListener("pointerdown", down);
        a.removeEventListener("pointerup", up);
        expect(seen).toEqual(["a:true b:false"]);
        expect(clicks.at(-1)).toBe("ca:1/mouse/false");
        // 按下去的元素在放開時被移除、或搬到別處：不送 click（Chromium：mousedown 的元素在 mouseup 之前被移除就不送）；
        // mouseup 送給它原本的父元素（Chromium 實測）
        clicks.length = 0;
        ups.length = 0;
        const remove = () => a.remove();
        a.addEventListener("pointerup", remove);
        await tap();
        a.removeEventListener("pointerup", remove);
        host.prepend(a);
        const move = () => c.append(a);
        a.addEventListener("pointerup", move);
        await tap();
        a.removeEventListener("pointerup", move);
        host.prepend(a);
        expect(ups).toEqual(["padbox", "padbox"]);
        // 連續移除兩層（先移除 A、再移除 A 原本的父元素）：照紀錄的順序往上追，送給還在網頁裡的那一層（Chromium 實測）
        ups.length = 0;
        const onUpTag = (e: Event) => void ups.push((e.target as Element).tagName);
        document.addEventListener("mouseup", onUpTag);
        const twice = () => {
          a.remove();
          host.remove();
        };
        a.addEventListener("pointerup", twice);
        await tap();
        a.removeEventListener("pointerup", twice);
        document.removeEventListener("mouseup", onUpTag);
        document.body.append(host);
        host.prepend(a);
        expect(ups).toEqual(["", "BODY"]);
        clicks.length = 0;
        // 拖曳途中把起點移除、搬到別的容器（拖曳每一步之間會跑 MutationObserver 的回呼，不能漏）
        for (const change of [() => a.remove(), () => c.append(a)]) {
          a.addEventListener("pointermove", change, { once: true });
          Object.defineProperty(document, "elementFromPoint", { value: (x: number) => (x < 60 && a.parentNode === host ? a : b), configurable: true });
          try {
            await send({ action: "pointer", selector: "#padbox", points: [[0.2, 0.5], [0.9, 0.5]] });
          } finally {
            delete (document as unknown as Record<string, unknown>).elementFromPoint;
          }
          host.prepend(a);
        }
        expect(clicks).toEqual([]);
      } finally {
        document.removeEventListener("click", onClick);
        document.removeEventListener("mouseup", onUp);
      }
    });
  });

  it("試玩的放開照當時的 DOM（第十二次外部審查）：先搬容器再搬放開的元件、放開的元件移除自己、擷取中的元件被搬走", async () => {
    await withPointer(async (host) => {
      const setup = () => {
        host.innerHTML = `<div id="wrap"><div id="box"><div id="ca">A</div></div></div><div id="cb">B</div><div id="cc"></div>`;
        return ["#ca", "#cb", "#cc", "#box"].map((s) => host.querySelector(s)!);
      };
      const got: string[] = [];
      const log = (e: Event) => void got.push(`${e.type}@${(e.target as Element).id || (e.target as Node).nodeName}`);
      const types = ["pointerup", "mouseup", "lostpointercapture", "click"];
      for (const t of types) document.addEventListener(t, log);
      const dragAB = async (a: Element, b: Element) => {
        Object.defineProperty(document, "elementFromPoint", { value: (x: number) => (x < 60 ? a : b), configurable: true });
        try {
          await send({ action: "pointer", selector: "#padbox", points: [[0.2, 0.5], [0.9, 0.5]] });
        } finally {
          delete (document as unknown as Record<string, unknown>).elementFromPoint;
        }
      };
      try {
        // 1. pointerup 裡先把容器 box 搬到 cc、再把 A 搬出 box：Chromium 在搬走 box 的那一下就把對象換成 box 原本的父元素 wrap
        {
          const [a, , c, box] = setup();
          a.addEventListener("pointerup", () => {
            c.append(box);
            c.append(a);
          });
          await send({ action: "pointer", selector: "#ca", points: [[0.5, 0.5]] });
          expect(got).toEqual(["pointerup@ca", "mouseup@wrap"]);
        }
        // 2. 從 A 拖到 B、沒有擷取，B 在 pointerup 裡移除自己：mouseup 送給 B 原本的父元素，click 用它算共同的上層（不是 document）
        got.length = 0;
        {
          const [a, b] = setup();
          b.addEventListener("pointerup", () => b.remove());
          await dragAB(a, b);
          expect(got).toEqual(["pointerup@cb", "mouseup@padbox", "click@padbox"]);
        }
        // 3. A 擷取自己，拖曳途中被搬到 cc：照 Chromium 在移除的那一下解除擷取（A 還在網頁裡，lostpointercapture 照樣送給 A），之後的放開送給那一點上的 B
        got.length = 0;
        {
          const [a, b, c] = setup();
          a.addEventListener("pointerdown", (e) => a.setPointerCapture((e as PointerEvent).pointerId));
          a.addEventListener("pointermove", () => c.append(a), { once: true });
          await dragAB(a, b);
          expect(got).toEqual(["lostpointercapture@ca", "pointerup@cb", "mouseup@cb"]);
          expect(a.hasPointerCapture(1)).toBe(false);
        }
        // 4. 搬完立刻重新擷取（在 pointerdown、pointermove 裡把 A 搬到 cc，接著 setPointerCapture）：
        // 搬動留下的移除紀錄不能清掉新的擷取，放開照樣送給 A（第十三次外部審查 P3）
        for (const when of ["pointerdown", "pointermove"]) {
          got.length = 0;
          const [a, b, c] = setup();
          if (when === "pointermove") a.addEventListener("pointerdown", (e) => a.setPointerCapture((e as PointerEvent).pointerId));
          a.addEventListener(
            when,
            (e) => {
              c.append(a);
              a.setPointerCapture((e as PointerEvent).pointerId);
            },
            { once: true },
          );
          await dragAB(a, b);
          expect([when, ...got.filter((s) => s.startsWith("pointerup"))]).toEqual([when, "pointerup@ca"]);
        }
      } finally {
        for (const t of types) document.removeEventListener(t, log);
      }
    });
  });

  it("學生用的手寫板：只有左鍵（手指、筆尖）、起筆的那一個指標算；右鍵、第二根手指不算", async () => {
    // 第十次外部審查 P3：原本按右鍵會記一點、送 onChange；第一指在畫時，第二指按下再放開會多記一點、提早結束第一指的筆畫
    await withPointer(async () => {
      const changes: number[] = [];
      const pad = wb.sketchPad({ parent: "#padbox", onChange: (p: unknown) => void changes.push((p as unknown[]).length) }) as unknown as HTMLElement & { points(): [number, number][] };
      const cv = pad.querySelector("canvas")!;
      // jsdom 沒有排版：畫布 (10,10) 起、100×20、寬 480；clientX 30、70 → 畫布的 96、288 → x 約 1.3、5.8（xRange 0～10，左右留白 40、12）
      const ev = (type: string, x: number, o: PointerEventInit = {}) =>
        cv.dispatchEvent(new FakePointerEvent(type, { bubbles: true, clientX: x, clientY: 20, pointerId: 2, pointerType: "touch", isPrimary: true, button: 0, buttons: 1, ...o }));
      const userX = (px: number) => ((px - 40) / 428) * 10;
      ev("pointerdown", 30, { pointerId: 9, pointerType: "mouse", button: 2, buttons: 2 });
      ev("pointerup", 30, { pointerId: 9, pointerType: "mouse", button: 2, buttons: 0 });
      expect([changes.length, pad.points().length]).toEqual([0, 0]);
      ev("pointerdown", 30);
      ev("pointermove", 50, { button: -1 });
      ev("pointerdown", 80, { pointerId: 3, isPrimary: false });
      ev("pointermove", 90, { pointerId: 3, isPrimary: false, button: -1 });
      ev("pointerup", 80, { pointerId: 3, isPrimary: false, buttons: 0 });
      expect(changes).toEqual([]);
      ev("pointermove", 70, { button: -1 });
      ev("pointerup", 70, { buttons: 0 });
      const xs = pad.points().map((p) => p[0]);
      expect(changes).toEqual([xs.length]);
      expect(Math.min(...xs)).toBeCloseTo(userX(96), 1);
      expect(Math.max(...xs)).toBeCloseTo(userX(288), 1);
      // 放開沒收到（移動時左鍵已經放開）：結束這一筆
      ev("pointerdown", 40);
      ev("pointermove", 60, { button: -1, buttons: 0 });
      expect(changes.length).toBe(2);
      // 起筆那一指的放開、取消都沒收到，之後同一種指標又有新的主要指標（觸控每次的 pointerId 都不同）：先結束上一筆，再畫新的（子 agent 複查）
      ev("pointerdown", 30, { pointerId: 4 });
      ev("pointerdown", 50, { pointerId: 5 });
      expect(changes.length).toBe(3);
      ev("pointermove", 70, { pointerId: 5, button: -1 });
      ev("pointerup", 70, { pointerId: 5, buttons: 0 });
      expect(changes.length).toBe(4);
    });
  });

  it("在網頁裡執行程式：運算式、有 return 的、Promise；錯誤回報", async () => {
    (window as unknown as { state: unknown }).state = { T: 2.221 };
    expect((await send({ action: "js", code: "state.T * 2" })).result).toBe("4.442");
    expect((await send({ action: "js", code: "const a = 1; return { a };" })).result).toBe('{"a":1}');
    expect((await send({ action: "js", code: "Promise.resolve('好')" })).result).toBe("好");
    expect(await send({ action: "js", code: "nope.x" })).toMatchObject({ ok: false, error: "nope is not defined" });
    expect(await send({ action: "fly" })).toMatchObject({ ok: false, error: "不認得的動作：fly" });
  });

  it("試玩時：程式送的指標事件呼叫 setPointerCapture 不丟錯（其他錯誤照丟）；鎖定滑鼠不被拒絕", async () => {
    const el = document.createElement("div");
    expect(() => el.setPointerCapture(1)).not.toThrow();
    expect(() => el.setPointerCapture(7)).toThrow("其他錯誤");
    await expect(Promise.resolve(el.requestPointerLock() as unknown as Promise<void>)).resolves.toBeUndefined();
  });

  it("試玩時靜音：影音一律 muted（網頁讀到的照它設的；autoplay 的也一樣）、Web Audio 接音量 0、朗讀不做；離線算的不改", () => {
    const a = document.createElement("audio");
    a.muted = false;
    expect(a.muted).toBe(false);
    expect(realMuted(a)).toBe(true);
    void a.play();
    expect(playedMuted).toEqual([true]);
    // 沒設過 muted 的直接 play 也是靜音；網頁讀到的還是原本的 false（照它畫靜音圖示時，截圖和學生看到的一樣）
    const b = document.createElement("audio");
    expect(realMuted(b)).toBe(false);
    void b.play();
    expect(playedMuted).toEqual([true, true]);
    expect(b.muted).toBe(false);
    // 沒放進文件、只設了 autoplay 的
    const c = new Audio();
    c.autoplay = true;
    expect(realMuted(c)).toBe(true);
    expect(c.muted).toBe(false);
    expect(c.autoplay).toBe(true);
    // setAttribute、toggleAttribute 開的也一樣；其他屬性、別的元素照常
    const byAttr = new Audio();
    byAttr.setAttribute("AutoPlay", "");
    expect(realMuted(byAttr)).toBe(true);
    const byToggle = new Audio();
    expect(byToggle.toggleAttribute("autoplay")).toBe(true);
    expect(realMuted(byToggle)).toBe(true);
    const other = new Audio();
    other.setAttribute("loop", "");
    expect(realMuted(other)).toBe(false);
    const div = document.createElement("div");
    div.setAttribute("autoplay", "");
    expect(div.hasAttribute("autoplay")).toBe(true);
    const v = document.createElement("video");
    mutedDesc.set!.call(v, false);
    document.body.append(v);
    v.dispatchEvent(new Event("play"));
    expect(realMuted(v)).toBe(true);
    v.remove();
    const ctx = new (audio.AudioContext as new () => { destination: FakeGain })();
    const d = ctx.destination;
    expect(d.gain.value).toBe(0);
    expect(d.to).toEqual([realDest]);
    expect(ctx.destination).toBe(d);
    expect(new (audio.OfflineAudioContext as new () => { destination: unknown })().destination).toBe(realDest);
    (audio.speechSynthesis as { speak(u: unknown): void }).speak({ text: "x" });
    expect(speak).not.toHaveBeenCalled();
  });

  it("試玩時 3D 的畫面要保留；別人送的（不是上層）、格式不對的不理", async () => {
    document.createElement("canvas").getContext("webgl", { alpha: false });
    expect(ctxCalls.at(-1)).toEqual({ alpha: false, preserveDrawingBuffer: true });
    document.createElement("canvas").getContext("2d");
    expect(ctxCalls.at(-1)).toBeUndefined();
    const before = posted.length;
    window.dispatchEvent(new MessageEvent("message", { data: { __wbProbe: 1, id: 9999, step: { action: "list" } } }));
    const bad = new MessageEvent("message", { data: { __wbProbe: 1, id: "x", step: { action: "list" } } });
    Object.defineProperty(bad, "source", { value: fakeParent });
    window.dispatchEvent(bad);
    await new Promise((r) => setTimeout(r, 20));
    expect(posted.length).toBe(before);
  });
});
