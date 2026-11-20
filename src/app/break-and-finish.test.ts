// @vitest-environment jsdom
/**
 * 休息提醒（SPEC §7.4：最上方的提醒橫條）與家教的結束提示（SPEC §8.1、§8.2）。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BreakReminder from "../components/BreakReminder";
import { useVoice } from "../components/useVoice";
import { holdActivity, isActivityHeld, PAUSE_MEDIA_EVENT } from "../lib/activity";
import { MAX_WAIT_MS, newBreakTimer, restartBreak, snoozeBreak, tickBreak, type BreakTimerState } from "../lib/breakTimer";
import { breakConfig, DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { buildSystemPrompt, type SessionPromptInput } from "../agent/sessionPrompt";
import { systemPrompt } from "../agent/prompt";
import { parseSlides } from "../pack/markdown";
import { Player } from "./SlidesPlayer";
import type { SlidesDeck } from "./video";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement;
let visibility: DocumentVisibilityState = "visible";
/** App 是不是正在使用的視窗（document.hasFocus） */
let focused = true;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  focused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host.remove();
  document.querySelectorAll("video").forEach((v) => v.remove());
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete (window as { speechSynthesis?: unknown }).speechSynthesis;
  delete (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
  delete (window as { SpeechRecognition?: unknown }).SpeechRecognition;
});

const MIN = 60_000;
const at = (s: BreakTimerState, now: number, o: Partial<{ visible: boolean; busy: boolean }> = {}) =>
  tickBreak(s, { now, visible: o.visible ?? true, busy: o.busy ?? false, intervalMs: 45 * MIN, restMs: 10 * MIN });

/** 每 5 秒 tick 一次，走到 until（回傳最後的狀態與第一次 show 的時間） */
function run(s: BreakTimerState, from: number, until: number, o: Partial<{ visible: boolean; busy: boolean }> = {}) {
  let shownAt: number | null = null;
  for (let t = from + 5000; t <= until; t += 5000) {
    const r = at(s, t, o);
    s = r.state;
    if (r.show && shownAt === null) shownAt = t;
  }
  return { state: s, shownAt };
}

// ---------------------------------------------------------------------------
// 計時規則（lib/breakTimer.ts）
// ---------------------------------------------------------------------------

describe("休息提醒的計時", () => {
  it("畫面看得到的時間累計到 45 分鐘就提醒", () => {
    const r = run(newBreakTimer(0), 0, 46 * MIN);
    expect(r.shownAt).toBe(45 * MIN);
  });

  it("正在忙（AI 回答、打字、錄音）時先等，最多等 2 分鐘", () => {
    const busy = run(newBreakTimer(0), 0, 50 * MIN, { busy: true });
    expect(busy.shownAt).toBe(45 * MIN + MAX_WAIT_MS);
    // 忙完就跳出
    let s = run(newBreakTimer(0), 0, 46 * MIN, { busy: true }).state;
    const r = at(s, 46 * MIN + 5000);
    expect(r.show).toBe(true);
    s = r.state;
    expect(s.dueAt).toBe(45 * MIN);
  });

  it("看不到畫面的時間不算；離開超過休息長度就重新計時", () => {
    // 看了 30 分鐘、離開 8 分鐘（不到 10 分鐘）：回來後再 15 分鐘就提醒（離開前後各一次檢查不計，誤差 10 秒內）
    const near = (v: number | null, expected: number) => expect(v! >= expected && v! <= expected + 10_000).toBe(true);
    let s = run(newBreakTimer(0), 0, 30 * MIN).state;
    s = run(s, 30 * MIN, 38 * MIN, { visible: false }).state;
    near(run(s, 38 * MIN, 60 * MIN).shownAt, 53 * MIN);
    // 離開 10 分鐘：當作休息過，回來後要再 45 分鐘
    s = run(newBreakTimer(0), 0, 30 * MIN).state;
    s = run(s, 30 * MIN, 40 * MIN, { visible: false }).state;
    near(run(s, 40 * MIN, 90 * MIN).shownAt, 85 * MIN);
  });

  it("電腦睡著（很久沒有 tick）超過休息長度：重新計時", () => {
    let s = run(newBreakTimer(0), 0, 40 * MIN).state;
    s = at(s, 55 * MIN).state;
    expect(s.active).toBe(0);
  });

  it("再 5 分鐘：看 5 分鐘後再提醒，累計時間不變（Q110）；休息完（或跳過）重新計時", () => {
    const due = run(newBreakTimer(0), 0, 45 * MIN).state;
    const snoozed = snoozeBreak(due, 45 * MIN, 10 * MIN);
    expect(snoozed.active).toBe(45 * MIN);
    const r = run(snoozed, 45 * MIN, 55 * MIN);
    expect(r.shownAt).toBe(50 * MIN);
    expect(r.state.active).toBe(55 * MIN);
    expect(run(restartBreak(0), 0, 46 * MIN).shownAt).toBe(45 * MIN);
  });

  it("設定：預設開啟、45 分鐘、休息 10 分鐘；超出範圍的調回範圍內；關閉時是 null", () => {
    expect(breakConfig(DEFAULT_SETTINGS)).toEqual({ intervalMin: 45, lengthMin: 10 });
    expect(breakConfig({ ...DEFAULT_SETTINGS, breakInterval: 5, breakLength: 99 })).toEqual({ intervalMin: 15, lengthMin: 30 });
    expect(breakConfig({ ...DEFAULT_SETTINGS, breakInterval: Number("") })).toEqual({ intervalMin: 45, lengthMin: 10 });
    expect(breakConfig({ ...DEFAULT_SETTINGS, breakEnabled: false })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 最上方的提醒橫條（components/BreakReminder.tsx）
// ---------------------------------------------------------------------------

const SETTINGS: Settings = { ...DEFAULT_SETTINGS, breakInterval: 15, breakLength: 5 };

async function mountReminder(settings: Settings = SETTINGS, aiBusy = false) {
  vi.useFakeTimers();
  await act(async () => root!.render(createElement(BreakReminder, { settings, aiBusy })));
}
async function pass(ms: number) {
  await act(async () => void vi.advanceTimersByTime(ms));
}
const bar = () => document.querySelector(".break-bar");
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(".break-bar button")].find((b) => b.textContent?.includes(label))!;
async function click(el: Element) {
  await act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}
/** 一支正在播放的影片（jsdom 不會真的播放：用 paused 與 pause 模擬） */
function playingVideo() {
  const v = { playing: true };
  const video = document.createElement("video");
  Object.defineProperty(video, "paused", { configurable: true, get: () => !v.playing });
  video.pause = () => void (v.playing = false);
  document.body.appendChild(video);
  return v;
}

describe("提醒橫條", () => {
  it("時間到出現在最上方：不是蓋住畫面的視窗，App 往下推；不暫停影片", async () => {
    const video = playingVideo();
    await mountReminder();
    await pass(15 * MIN - 5000);
    expect(bar()).toBeNull();
    await pass(5000);
    expect(bar()?.textContent).toContain("休息一下");
    expect(bar()?.textContent).toContain("看看遠方");
    expect(bar()?.getAttribute("role")).toBe("status");
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--break-bar-h")).not.toBe("");
    expect(video.playing).toBe(true);
  });

  it("開始休息：暫停影片並通知投影片播放器，橫條倒數；倒數完說可以回來了；我休息好了：收起、重新計時", async () => {
    const video = playingVideo();
    const heard = vi.fn();
    window.addEventListener(PAUSE_MEDIA_EVENT, heard);
    await mountReminder();
    await pass(15 * MIN);
    await click(button("開始休息"));
    expect(video.playing).toBe(false);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(bar()?.textContent).toContain("休息中，倒數 5:00");
    expect(bar()?.textContent).toContain("已暫停");
    await pass(5 * MIN);
    expect(bar()?.textContent).toContain("休息時間到了");
    await click(button("我休息好了"));
    expect(bar()).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--break-bar-h")).toBe("");
    await pass(15 * MIN - 5000);
    expect(bar()).toBeNull();
    await pass(5000);
    expect(bar()).not.toBeNull();
    window.removeEventListener(PAUSE_MEDIA_EVENT, heard);
  });

  it("再 5 分鐘：收起，5 分鐘後再出現；這次先跳過：重新計時 15 分鐘", async () => {
    await mountReminder();
    await pass(15 * MIN);
    await click(button("再 5 分鐘"));
    expect(bar()).toBeNull();
    await pass(5 * MIN);
    expect(bar()).not.toBeNull();
    await click(button("這次先跳過"));
    expect(bar()).toBeNull();
    await pass(15 * MIN - 5000);
    expect(bar()).toBeNull();
    await pass(5000);
    expect(bar()).not.toBeNull();
  });

  it("提醒出現後學生離開 App 超過休息時間：當作休息過，橫條自己收起來", async () => {
    await mountReminder();
    await pass(15 * MIN);
    expect(bar()).not.toBeNull();
    visibility = "hidden";
    await pass(5 * MIN + 5000);
    visibility = "visible";
    await pass(5000);
    expect(bar()).toBeNull();
    // 重新計時：再 15 分鐘才提醒
    await pass(14 * MIN);
    expect(bar()).toBeNull();
  });

  it("AI 正在回答：等到回答完（最多 2 分鐘）", async () => {
    await mountReminder(SETTINGS, true);
    await pass(15 * MIN + MAX_WAIT_MS - 5000);
    expect(bar()).toBeNull();
    await pass(5000);
    expect(bar()).not.toBeNull();
  });

  it("正在打字：先等，停下來就出現", async () => {
    await mountReminder();
    await pass(15 * MIN - 10_000);
    // 打字：最近 15 秒內有按鍵就先等
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" })));
    await pass(10_000);
    expect(bar()).toBeNull();
    await pass(15_000);
    expect(bar()).not.toBeNull();
  });

  it("錄音中（holdActivity）先等", async () => {
    await mountReminder();
    const release = holdActivity();
    await pass(16 * MIN);
    expect(bar()).toBeNull();
    release();
    await pass(5000);
    expect(bar()).not.toBeNull();
  });

  it("關閉提醒：不會出現", async () => {
    await mountReminder({ ...SETTINGS, breakEnabled: false });
    await pass(60 * MIN);
    expect(bar()).toBeNull();
  });

  it("縮小視窗不計時", async () => {
    await mountReminder();
    await pass(10 * MIN);
    visibility = "hidden";
    await pass(4 * MIN);
    visibility = "visible";
    // 看不到的 4 分鐘不算：再看大約 5 分鐘才出現（離開前後各一次檢查不計，誤差 10 秒內）
    await pass(5 * MIN - 10_000);
    expect(bar()).toBeNull();
    await pass(20_000);
    expect(bar()).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 投影片播放器與語音輸入
// ---------------------------------------------------------------------------

class FakeUtterance {
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  lang = "";
  rate = 1;
  voice: unknown = null;
  constructor(public text: string) {}
}

describe("休息時暫停投影片、錄音時先等", () => {
  it("投影片播放器收到暫停：按鈕回到播放，停止朗讀時送出的「唸完」不會換頁", async () => {
    const spoken: FakeUtterance[] = [];
    const engine = {
      speaking: false,
      speak: (u: FakeUtterance) => void spoken.push(u),
      cancel: () => spoken[spoken.length - 1]?.onend?.(),
      getVoices: () => [],
    };
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: engine });
    (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = FakeUtterance;
    vi.useFakeTimers();
    const md = ["# 一\n\n<!-- 第一頁旁白 -->", "# 二\n\n<!-- 第二頁旁白 -->"].join("\n\n---\n\n");
    const { front, slides } = parseSlides(md);
    const deck: SlidesDeck = { slidesPath: "lec/video/slides.md", front, slides, timing: null };
    await act(async () => root!.render(createElement(Player, { deck, assets: { images: new Map(), audio: new Map() }, language: "zh-TW" })));
    const play = () => host.querySelector(".play-btn") as HTMLButtonElement;
    const page = () => [...host.querySelectorAll(".slides-progress button")].findIndex((b) => b.classList.contains("on"));
    await click(play());
    await act(async () => spoken[0].onstart?.());
    expect(play().textContent).toContain("⏸");
    await act(async () => void window.dispatchEvent(new Event(PAUSE_MEDIA_EVENT)));
    expect(play().textContent).toContain("▶");
    await pass(10_000);
    expect(page()).toBe(0);
  });

  it("語音輸入：錄音、辨識中算正在忙", async () => {
    class FakeRec {
      lang = "";
      continuous = false;
      interimResults = false;
      onresult: unknown = null;
      onerror: unknown = null;
      onend: (() => void) | null = null;
      start() {}
      stop() {
        this.onend?.();
      }
    }
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRec;
    let api: ReturnType<typeof useVoice> | null = null;
    function Probe() {
      api = useVoice({ mode: "browser" }, () => undefined);
      return null;
    }
    await act(async () => root!.render(createElement(Probe)));
    expect(isActivityHeld()).toBe(false);
    await act(async () => api!.toggle());
    expect(api!.state).toBe("listening");
    expect(isActivityHeld()).toBe(true);
    await act(async () => api!.toggle());
    expect(api!.state).toBe("idle");
    expect(isActivityHeld()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 家教的結束提示（agent/sessionPrompt.ts、agent/prompt.ts）
// ---------------------------------------------------------------------------

describe("家教的結束提示", () => {
  const base: SessionPromptInput = {
    kind: "problem",
    pack: { title: "測試", language: "zh-TW", subjectProfile: "math", audience: "國中" },
    guidance: "",
    lecture: { title: "一講", objectives: ["目標一"] },
    problem: { title: "題", type: "計算", source: "自編", question: "1+1=?", answer: "2" },
  };

  it("經典題目：寫完最後一步、看完整詳解、學生自己答對，都說解題過程完整結束", () => {
    const p = buildSystemPrompt(base);
    expect(p).toMatch(/解題結束：[^\n]*最後一句寫「解題過程完整結束了，還有什麼問題我們可以繼續討論」/);
    expect(p).toMatch(/寫完的是最後一步/);
    expect(p).toMatch(/「看完整詳解」寫完了完整解法/);
    expect(p).toMatch(/學生自己寫出正確的最終答案/);
    expect(p).toMatch(/只在解題結束的那一輪說一次/);
    expect(p).not.toMatch(/教學示範結束：/);
  });

  it("教學筆記：教完最後一個學習目標時說教學示範完整結束，並請學生寫「換你講」", () => {
    const p = buildSystemPrompt({ ...base, kind: "notes", problem: undefined, lecture: { title: "一講", objectives: ["目標一"], body: "講義" } });
    // 教完最後一個學習目標的那一輪、之後又按「教我下一段」：兩條都要說
    expect(p).toMatch(/寫完的是最後一個學習目標時[^\n]*「教學示範完整結束了」[^\n]*最後一句寫「還有什麼問題我們可以繼續討論」/);
    expect(p).toMatch(/學生又按「教我下一段」[^\n]*「教學示範完整結束了」[^\n]*最後一句寫「還有什麼問題我們可以繼續討論」/);
    expect(p).toMatch(/換你講/);
    expect(p).not.toMatch(/解題結束：/);
  });

  it("其他語言的學習包翻成那個語言；舊的例題白板提示也一樣", () => {
    expect(buildSystemPrompt(base)).toMatch(/回覆不是繁體中文時翻成那個語言/);
    expect(systemPrompt()).toContain("「解題過程完整結束了，還有什麼問題我們可以繼續討論」");
  });
});

// ---------------------------------------------------------------------------
// 檢查結果（Q104～Q107）
// ---------------------------------------------------------------------------

describe("休息提醒與結束提示的修正（Q104～Q107）", () => {
  it("Q104 窄螢幕：左欄、對話框抽屜與遮罩都從橫條下方開始", () => {
    // jsdom 不套用 @media，直接檢查樣式表的寫法（測試從專案根目錄執行）
    const css = readFileSync("src/styles.css", "utf-8");
    const narrow = css.slice(css.indexOf("@media (max-width: 900px)"));
    expect(narrow).toMatch(/\.sidebar,\s*\.chat \{\s*position: fixed;[^}]*top: var\(--break-bar-h, 0px\);/);
    expect(narrow).toMatch(/\.drawer-backdrop \{[^}]*top: var\(--break-bar-h, 0px\);/);
  });

  it("Q105 切到並排的另一個程式（App 仍看得到、但沒有焦點）不計時；超過休息長度當作休息過", async () => {
    await mountReminder();
    await pass(10 * MIN);
    focused = false;
    await pass(4 * MIN);
    focused = true;
    await pass(5 * MIN - 10_000);
    expect(bar()).toBeNull();
    await pass(20_000);
    expect(bar()).not.toBeNull();
    // 提醒出現後切去別的程式超過休息長度：收起來，重新計時
    focused = false;
    await pass(5 * MIN + 5000);
    focused = true;
    await pass(5000);
    expect(bar()).toBeNull();
  });

  it("Q105 電腦短暫睡著（沒有 tick、短於休息長度）：那段時間不算，也不重新計時", () => {
    let s = run(newBreakTimer(0), 0, 30 * MIN).state;
    s = at(s, 35 * MIN).state;
    expect(s.active).toBe(30 * MIN);
    // 之後照常累計
    s = at(s, 35 * MIN + 5000).state;
    expect(s.active).toBe(30 * MIN + 5000);
  });

  it("Q106 計時規則：到期、正在等的時候把間隔改長，到期就取消", () => {
    const busy = run(newBreakTimer(0), 0, 46 * MIN, { busy: true }).state;
    expect(busy.dueAt).toBe(45 * MIN);
    const r = tickBreak(busy, { now: 46 * MIN + 5000, visible: true, busy: false, intervalMs: 60 * MIN, restMs: 10 * MIN });
    expect(r.state.dueAt).toBeNull();
    expect(r.show).toBe(false);
  });

  it("Q106 提醒出現後把間隔改長：還不到新的間隔就收起來", async () => {
    await mountReminder();
    await pass(15 * MIN);
    expect(bar()).not.toBeNull();
    await act(async () => root!.render(createElement(BreakReminder, { settings: { ...SETTINGS, breakInterval: 45 }, aiBusy: false })));
    expect(bar()).toBeNull();
    await pass(20 * MIN);
    expect(bar()).toBeNull();
  });

  it("Q106 到期、正在等 AI 回答時把間隔改長：AI 回答完也不會跳出", async () => {
    await mountReminder(SETTINGS, true);
    await pass(15 * MIN + 30_000);
    expect(bar()).toBeNull();
    await act(async () => root!.render(createElement(BreakReminder, { settings: { ...SETTINGS, breakInterval: 45 }, aiBusy: false })));
    await pass(10_000);
    expect(bar()).toBeNull();
  });

  it("Q106 橫條上的分鐘數是實際累計的（等 AI 回答 2 分鐘後是 17 分鐘，不是設定的 15）", async () => {
    await mountReminder(SETTINGS, true);
    await pass(15 * MIN + MAX_WAIT_MS);
    expect(bar()?.textContent).toContain("已經專心學了 17 分鐘");
  });

  it("Q107 「寫一步」寫完最後一步時不再問下一步，改用解題結束的句子（正式與備用提示）", () => {
    const exception = "最後留一個問題請學生試著寫下一步（這一步就是最後一步時例外：不再問下一步，改用下面「解題結束」的句子收尾）";
    const problem: SessionPromptInput = {
      kind: "problem",
      pack: { title: "測試", language: "zh-TW", subjectProfile: "math", audience: "國中" },
      guidance: "",
      lecture: { title: "一講", objectives: ["目標一"] },
      problem: { title: "題", type: "計算", source: "自編", question: "1+1=?", answer: "2" },
    };
    expect(buildSystemPrompt(problem)).toContain(exception);
    expect(systemPrompt()).toContain(exception);
  });
});

// ---------------------------------------------------------------------------
// 檢查結果（Q109、Q110）
// ---------------------------------------------------------------------------

describe("休息提醒的修正（Q109、Q110）", () => {
  it("Q109 計時規則：睡著後第一次檢查時還沒切回 App，離開的時間仍從睡著前算起", () => {
    const rest = 5 * MIN;
    const tick = (s: BreakTimerState, now: number, visible: boolean) => tickBreak(s, { now, visible, busy: false, intervalMs: 15 * MIN, restMs: rest });
    let s = run(newBreakTimer(0), 0, 15 * MIN).state;
    s = tick(s, 15 * MIN + 5000, true).state;
    expect(s.dueAt).not.toBeNull();
    // 睡 6 分鐘（沒有 tick），醒來第一次檢查時 App 不是使用中的視窗
    s = tick(s, 21 * MIN + 5000, false).state;
    expect(s.hiddenAt).toBe(15 * MIN + 5000);
    // 切回 App：離開超過休息長度，當作休息過
    const r = tick(s, 21 * MIN + 10_000, true);
    expect(r.state.active).toBe(0);
    expect(r.state.dueAt).toBeNull();
    expect(r.show).toBe(false);
  });

  it("Q109 橫條出現後電腦睡著、醒來時還沒切回 App：切回來後舊提醒收起來", async () => {
    await mountReminder();
    await pass(15 * MIN);
    expect(bar()).not.toBeNull();
    // 睡 6 分鐘：時間往前跳，計時器沒有執行
    vi.setSystemTime(Date.now() + 6 * MIN);
    focused = false;
    await pass(5000);
    focused = true;
    await pass(5000);
    expect(bar()).toBeNull();
  });

  it("Q110 再 5 分鐘：再學 5 分鐘後橫條寫實際的 20 分鐘", async () => {
    await mountReminder();
    await pass(15 * MIN);
    await click(button("再 5 分鐘"));
    await pass(5 * MIN);
    expect(bar()?.textContent).toContain("已經專心學了 20 分鐘");
  });

  it("Q110 延後期間把間隔改成 20 分鐘：實際學到 20 分鐘就提醒（不是 25 分鐘）", async () => {
    await mountReminder();
    await pass(15 * MIN);
    await click(button("再 5 分鐘"));
    await pass(1 * MIN);
    await act(async () => root!.render(createElement(BreakReminder, { settings: { ...SETTINGS, breakInterval: 20 }, aiBusy: false })));
    await pass(4 * MIN - 10_000);
    expect(bar()).toBeNull();
    await pass(20_000);
    expect(bar()?.textContent).toContain("已經專心學了 20 分鐘");
  });
});

describe("休息提醒的修正（Q110 補充）", () => {
  it("延後之後離開超過休息長度（當作休息過）：延後的設定一起清掉，下次照間隔提醒", () => {
    let s = run(newBreakTimer(0), 0, 45 * MIN).state;
    s = snoozeBreak(s, 45 * MIN, 10 * MIN); // 延後到累計 50 分鐘
    s = run(s, 45 * MIN, 55 * MIN, { visible: false }).state; // 離開 10 分鐘
    const r = run(s, 55 * MIN, 101 * MIN);
    expect(r.shownAt! >= 100 * MIN && r.shownAt! <= 100 * MIN + 10_000).toBe(true);
    expect(r.state.snoozeUntil).toBeNull();
  });
});

describe("休息提醒的修正（Q111）", () => {
  it("計時規則：離開夠久、還沒檢查就按「再 5 分鐘」：當作休息過，從零開始", () => {
    const rest = 5 * MIN;
    let s = run(newBreakTimer(0), 0, 15 * MIN).state;
    s = tickBreak(s, { now: 15 * MIN + 5000, visible: false, busy: false, intervalMs: 15 * MIN, restMs: rest }).state;
    // 離開 6 分鐘後切回來，還沒檢查就按「再 5 分鐘」
    const after = snoozeBreak(s, 21 * MIN, rest);
    expect(after.active).toBe(0);
    expect(after.snoozeUntil).toBeNull();
    // 還沒到休息長度：照常延後
    const short = snoozeBreak(s, 18 * MIN, rest);
    expect(short.active).toBe(15 * MIN);
    expect(short.snoozeUntil).toBe(20 * MIN);
  });

  it("橫條：提醒出現後離開 6 分鐘，切回來馬上按「再 5 分鐘」：5 分鐘後不會再提醒（重新計時 15 分鐘）", async () => {
    await mountReminder();
    await pass(15 * MIN);
    expect(bar()).not.toBeNull();
    focused = false;
    await pass(6 * MIN);
    // 切回來，下一次檢查之前就按下
    focused = true;
    await click(button("再 5 分鐘"));
    expect(bar()).toBeNull();
    await pass(10 * MIN);
    expect(bar()).toBeNull();
    await pass(5 * MIN + 10_000);
    expect(bar()?.textContent).toContain("已經專心學了 15 分鐘");
  });
});
