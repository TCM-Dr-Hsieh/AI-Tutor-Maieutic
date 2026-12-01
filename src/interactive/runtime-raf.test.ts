// @vitest-environment jsdom
import { afterAll, describe, expect, it, vi } from "vitest";
import { interactiveRuntime } from "./runtime";

// 試玩用的那一份：requestAnimationFrame 換成計時器（SPEC §9.3「試玩那一份的 requestAnimationFrame 改用計時器」）。
// 這一份單獨一個檔案：wb 在網頁裡只跑一次。用假的時鐘：計時器與 Date 是假的，performance.now 照假的 Date 走，
// 另外可以加一段延遲（lag：計時器照原訂的時間醒來，但「現在」已經晚了，模擬主執行緒忙）
vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
const t0 = Date.now();
let lag = 0;
Object.defineProperty(performance, "now", { configurable: true, value: () => Date.now() - t0 + lag });
const posted: Record<string, unknown>[] = [];
Object.defineProperty(window, "parent", { value: { postMessage: (m: unknown) => void posted.push(m as Record<string, unknown>) }, configurable: true });
const w = window as unknown as Record<string, unknown>;
w.webkitRequestAnimationFrame = () => 0;
w.webkitCancelAnimationFrame = () => undefined;
const nativeRaf = window.requestAnimationFrame;
interactiveRuntime({ inApp: true, params: {}, saved: null, theme: null, appOrigin: "http://app", probe: true });
const raf = (cb: FrameRequestCallback) => window.requestAnimationFrame(cb);
const caf = (id: number) => window.cancelAnimationFrame(id);
const FRAME = 1000 / 60;
/** 跑完正在排的格子，停下來（之後的測試從沒有回呼的狀態開始） */
const settle = () => vi.advanceTimersByTime(1000);
/** 一毫秒一毫秒往前，停在條件成立的時候（格子的位置不固定） */
const until = (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++) vi.advanceTimersByTime(1);
};
const onGrid = (a: number, b: number) => Math.abs((a - b) / FRAME - Math.round((a - b) / FRAME)) < 1e-6;
afterAll(() => vi.useRealTimers());

describe("試玩那一份的 requestAnimationFrame 改用計時器（SPEC §9.3）", () => {
  it("換掉了（有 webkit 開頭的也一起）；不會馬上叫，下一格才叫；同一格的照順序、拿同一個時間戳（不超過現在）", () => {
    expect(window.requestAnimationFrame).not.toBe(nativeRaf);
    expect(w.webkitRequestAnimationFrame).toBe(window.requestAnimationFrame);
    expect(w.webkitCancelAnimationFrame).toBe(window.cancelAnimationFrame);
    const calls: Array<[string, number]> = [];
    raf((t) => calls.push(["a", t]));
    raf((t) => calls.push(["b", t]));
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(Math.ceil(FRAME) + 1);
    expect(calls.map((c) => c[0])).toEqual(["a", "b"]);
    expect(calls[0][1]).toBe(calls[1][1]);
    expect(calls[0][1]).toBeLessThanOrEqual(performance.now());
    settle();
  });

  it("一直登記時每秒 60 格、間隔剛好 1/60 秒；回呼裡再登記的排到下一格", () => {
    const times: number[] = [];
    const loop = (t: number) => {
      times.push(t);
      if (times.length < 130) raf(loop);
    };
    raf(loop);
    let inner = 0;
    raf(() => raf(() => inner++));
    // 停在剛叫完第一格、第二格的時候
    until(() => times.length === 1);
    expect(inner).toBe(0);
    until(() => times.length === 2);
    expect(inner).toBe(1);
    vi.advanceTimersByTime(2500);
    expect(times.length).toBe(130);
    // 第一格之後的 1 秒剛好 60 格
    expect(times.filter((t) => t > times[0] && t <= times[0] + 1000 + 1e-6).length).toBe(60);
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeCloseTo(FRAME, 6);
    settle();
  });

  it("停了很久再登記：對齊下一格（最多等 1/60 秒），只叫一次、不連發補回來；沒有要叫的回呼時不跑計時器", () => {
    const idle = vi.getTimerCount();
    vi.advanceTimersByTime(5000.3);
    const at = performance.now();
    const got: number[] = [];
    raf((t) => got.push(t));
    expect(vi.getTimerCount()).toBe(idle + 1);
    vi.advanceTimersByTime(Math.ceil(FRAME) + 1);
    expect(got.length).toBe(1);
    expect(got[0]).toBeGreaterThanOrEqual(at);
    expect(got[0] - at).toBeLessThanOrEqual(FRAME);
    vi.advanceTimersByTime(500);
    expect(got.length).toBe(1);
    expect(vi.getTimerCount()).toBe(idle);
  });

  it("取消：還沒叫的不叫（包括同一格裡排在後面、被前面的取消的）；編號從 1 起、不重複；取消叫過的、不存在的沒事", () => {
    const ran: string[] = [];
    const a = raf(() => {
      ran.push("a");
      caf(c);
    });
    const b = raf(() => ran.push("b"));
    const c = raf(() => ran.push("c"));
    caf(b);
    expect(a).toBeGreaterThanOrEqual(1);
    expect(new Set([a, b, c]).size).toBe(3);
    vi.advanceTimersByTime(Math.ceil(FRAME) + 1);
    expect(ran).toEqual(["a"]);
    expect(() => {
      caf(a);
      caf(99999);
    }).not.toThrow();
    settle();
    expect(ran).toEqual(["a"]);
    // 參數照瀏覽器的規則轉成整數（WebIDL 的 unsigned long）：字串、小數也取消得到（子 agent 複查 P3）
    const d = raf(() => ran.push("d"));
    const e = raf(() => ran.push("e"));
    caf(String(d) as never);
    caf(e + 0.4);
    settle();
    expect(ran).toEqual(["a"]);
  });

  it("一個回呼出錯：同一格的其他回呼照樣叫、下一格照常；錯誤和沒接住的一樣報給 App", () => {
    posted.length = 0;
    const ran: string[] = [];
    raf(() => {
      throw new Error("動畫壞了");
    });
    raf(() => ran.push("同一格的下一個"));
    vi.advanceTimersByTime(Math.ceil(FRAME) + 1);
    expect(ran).toEqual(["同一格的下一個"]);
    expect(posted.some((m) => m.type === "error" && String(m.text).includes("動畫壞了"))).toBe(true);
    raf(() => ran.push("下一格"));
    vi.advanceTimersByTime(Math.ceil(FRAME) + 1);
    expect(ran).toEqual(["同一格的下一個", "下一格"]);
    settle();
  });

  it("計時器晚醒（主執行緒忙）：時間戳用最近已到的格子（不是原訂的舊格子），下一格照格子、不連發（外部審查 P3）", () => {
    const got: Array<[number, number]> = [];
    const loop = (t: number) => {
      got.push([t, performance.now()]);
      if (got.length < 3) raf(loop);
    };
    raf(loop);
    until(() => got.length === 1);
    lag += 70; // 下一格的計時器照原訂的時間醒來，但「現在」已經晚了約 70 毫秒
    until(() => got.length === 2);
    const [[t1], [t2, now2]] = got;
    expect(t2).toBeLessThanOrEqual(now2);
    expect(now2 - t2).toBeLessThan(FRAME);
    expect(onGrid(t2, t1)).toBe(true);
    until(() => got.length === 3);
    const [t3, now3] = got[2];
    expect(t3 - t2).toBeCloseTo(FRAME, 6);
    expect(t3).toBeLessThanOrEqual(now3);
    settle();
  });

  it("參數不是函式時丟 TypeError（和瀏覽器一樣），不登記", () => {
    const idle = vi.getTimerCount();
    expect(() => window.requestAnimationFrame(undefined as never)).toThrow(TypeError);
    expect(() => window.requestAnimationFrame("x" as never)).toThrow(TypeError);
    expect(vi.getTimerCount()).toBe(idle);
  });
});
