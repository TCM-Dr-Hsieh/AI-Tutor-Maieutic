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
// 3D 的畫面要保留：getContext 收到的參數
const ctxCalls: unknown[] = [];
HTMLCanvasElement.prototype.getContext = function (_t: string, o?: unknown) {
  ctxCalls.push(o);
  return null;
} as unknown as typeof HTMLCanvasElement.prototype.getContext;
// 程式送的指標事件沒有真的指標：瀏覽器的 setPointerCapture 丟 NotFoundError、鎖定滑鼠被拒絕
Element.prototype.setPointerCapture = function (id: number) {
  if (id === 7) throw new DOMException("其他錯誤", "InvalidStateError");
  throw new DOMException("No active pointer", "NotFoundError");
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
    expect(events.at(-1)).toBe("mouseup@110,30");
    const keys: string[] = [];
    document.addEventListener("keydown", (e) => void keys.push(`${e.key}/${e.code}`));
    await send({ action: "key", key: "ArrowLeft" });
    await send({ action: "key", key: "Space" });
    await send({ action: "key", key: "a" });
    expect(keys).toEqual(["ArrowLeft/ArrowLeft", " /Space", "a/KeyA"]);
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
