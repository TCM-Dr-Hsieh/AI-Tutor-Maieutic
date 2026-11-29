// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 動畫旁白的播放（SPEC §11.6）：按「🔊 有旁白播放」從頭播一次（聲音與動畫一起開始），播完停在最後一格。
 *
 * - 排好的（每句都有存好的聲音）：照對好的時間表（fit.ts）把每一段排進 Web Audio 的時間軸；動畫的時鐘跟著實際時間走，
 *   在同步點要等的時候停住（停在關鍵畫面），說到了再繼續。
 * - 現唸的（系統語音、或有句子還沒配音）：每句到它的時間才開始唸；前一句還沒唸完、或還沒說到關鍵詞時，動畫停下來等。
 *   系統語音靠引擎回報「唸到第幾個字」，沒有回報時照每秒約 4.5 字估。還沒配音的句子用系統語音唸。
 * 動畫的時鐘：外層的 <svg> 與裡面的 <svg>（公式標籤，Chrome 裡各有各的時鐘）一起控制。
 */
import { pickSystemVoice, systemVoices } from "../lib/tts";
import { ttsRate, type Settings } from "../lib/settings";
import { cleanLine, anchorOffset, type CleanLine } from "./clean";
import { animationTime } from "./fit";
import { buildNarration, captionText } from "./render";
import type { NarrationLine } from "./spec";
import { ESTIMATED_CPS, estimatedSeconds, type NarrationAudioMeta, type WordsFile } from "./synth";
import type { Pcm } from "./audio";

export interface PlayerUi {
  caption(text: string): void;
  /** 播完或停止。held：動畫停著（自然播完停在最後一格，或暫停中被停掉停在原處），按鈕是「▶ 播放」 */
  ended(message?: string, held?: boolean): void;
}

export interface NarrationRun {
  stop(): void;
  pause(): void;
  resume(): void;
}

export interface PlayerDeps {
  lines: NarrationLine[];
  meta: NarrationAudioMeta | undefined;
  /** 一輪的秒數 */
  duration: number;
  loadLine(key: string): Promise<{ pcm: Pcm; words: WordsFile } | null>;
  settings(): Settings;
}

const LEAD = 0.15;
/** 字幕在一句說完之後留多久 */
const CAPTION_HOLD = 0.4;

function clocksOf(svg: SVGSVGElement): SVGSVGElement[] {
  return [svg, ...Array.from(svg.querySelectorAll("svg"))];
}

class Clock {
  private frozen = false;
  constructor(
    private readonly svg: SVGSVGElement,
    private readonly last: number,
  ) {}
  private all = () => clocksOf(this.svg);
  now(): number {
    return this.svg.getCurrentTime();
  }
  /** 停在動畫時間 t（最後一格用 last：重複播放的動畫在一輪的結尾會回到開頭） */
  hold(t: number): void {
    const at = Math.min(t, this.last);
    for (const s of this.all()) {
      s.pauseAnimations();
      s.setCurrentTime(at);
    }
    this.frozen = true;
  }
  /** 從動畫時間 t 繼續走 */
  run(t: number): void {
    for (const s of this.all()) {
      s.setCurrentTime(Math.min(t, this.last));
      s.unpauseAnimations();
    }
    this.frozen = false;
  }
  get held(): boolean {
    return this.frozen;
  }
  /** 照目前的時間繼續（停止旁白後回到平常的播放） */
  release(): void {
    for (const s of this.all()) s.unpauseAnimations();
    this.frozen = false;
  }
}

function makeContext(): AudioContext {
  try {
    return new AudioContext({ sampleRate: 24000 });
  } catch {
    return new AudioContext();
  }
}

function toBuffer(ctx: AudioContext, p: Pcm): AudioBuffer {
  const buf = ctx.createBuffer(1, Math.max(1, p.data.length), p.rate);
  buf.getChannelData(0).set(p.data);
  return buf;
}

/**
 * 開始播（要在使用者按下去的當下呼叫：瀏覽器只讓使用者點了之後的網頁出聲音）。回傳控制；載入失敗時 ui.ended(說明)
 */
export function playNarration(svg: SVGSVGElement, deps: PlayerDeps, ui: PlayerUi): NarrationRun {
  const ctx = typeof AudioContext === "undefined" ? null : makeContext();
  void ctx?.resume().catch(() => undefined);
  const clock = new Clock(svg, Math.max(0, deps.duration - 0.001));
  clock.hold(0);
  let stopped = false;
  let userPaused = false;
  let frame = 0;
  const cleanups: Array<() => void> = [];
  const finish = (message?: string, natural = false) => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    for (const c of cleanups) c();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      // 暫停中停掉：Chromium 暫停之後只 cancel 會一直停在暫停狀態，之後的系統語音（訊息朗讀）唸不出來（2026-11-25 SPEC 審查）
      if (userPaused) window.speechSynthesis.resume();
    }
    void ctx?.close().catch(() => undefined);
    ui.caption("");
    // 自然播完：停在最後一格；停止：回到平常的播放。暫停中被停掉（開始休息、別的聲音開始播）：動畫照樣停著，
    // 按鈕是「▶ 播放」（2026-11-25 SPEC 審查：原本動畫無聲地動起來，按鈕卻是「⏸ 暫停」）
    if (natural) clock.hold(deps.duration);
    else if (!userPaused) clock.release();
    ui.ended(message, natural || userPaused);
  };
  const run: NarrationRun = {
    stop: () => finish(),
    pause: () => {
      if (stopped || userPaused) return;
      userPaused = true;
      void ctx?.suspend().catch(() => undefined);
      if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.pause();
      for (const s of clocksOf(svg)) s.pauseAnimations();
    },
    resume: () => {
      if (stopped || !userPaused) return;
      userPaused = false;
      void ctx?.resume().catch(() => undefined);
      if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.resume();
      if (!clock.held) for (const s of clocksOf(svg)) s.unpauseAnimations();
    },
  };

  void (async () => {
    try {
      const keys = deps.meta?.engine === "api" ? deps.meta.lines.map((l) => l.key) : deps.lines.map(() => null);
      const loaded = await Promise.all(keys.map((k) => (k ? deps.loadLine(k) : Promise.resolve(null))));
      if (stopped) return;
      if (ctx && loaded.length && loaded.every((x) => x)) scheduled(loaded as Array<{ pcm: Pcm; words: WordsFile }>);
      else live(loaded);
    } catch (e) {
      finish(`旁白播不出來：${(e as Error).message}`);
    }
  })();

  /** 每句都有聲音：照時間表排 */
  function scheduled(audio: Array<{ pcm: Pcm; words: WordsFile }>) {
    const built = buildNarration(
      deps.lines,
      audio.map((a) => ({ pcm: a.pcm, chars: a.words.chars })),
    );
    const t0 = ctx!.currentTime + LEAD;
    for (const c of built.clips) {
      const src = ctx!.createBufferSource();
      src.buffer = toBuffer(ctx!, c.pcm);
      src.connect(ctx!.destination);
      src.start(t0 + c.start);
    }
    const { plan } = built;
    const totalWait = plan.waits.reduce((n, w) => n + w.seconds, 0);
    const endReal = Math.max(plan.end, deps.duration + totalWait) + 0.2;
    const tick = () => {
      if (stopped) return;
      // 圖被拿掉了（重畫、切換畫面、離開閱讀模式）：停止
      if (!svg.isConnected) return finish();
      frame = requestAnimationFrame(tick);
      if (userPaused) return;
      const real = ctx!.currentTime - t0;
      if (real < 0) return;
      const t = animationTime(plan, real);
      const waiting = plan.waits.some((w) => Math.abs(t - w.at) < 1e-9 && animationTime(plan, real + 0.01) === w.at);
      if (waiting || t >= deps.duration) {
        if (!clock.held) clock.hold(t);
      } else if (clock.held) clock.run(t);
      else if (Math.abs(clock.now() - t) > 0.08) clock.run(t);
      const i = plan.lines.findIndex((l) => real >= l.start - 0.05 && real <= l.end + CAPTION_HOLD);
      ui.caption(i >= 0 ? captionText(deps.lines[i]) : "");
      if (real >= endReal) finish(undefined, true);
    };
    frame = requestAnimationFrame(tick);
  }

  /** 現唸：系統語音（或有句子還沒配音） */
  function live(loaded: Array<{ pcm: Pcm; words: WordsFile } | null>) {
    const s = deps.settings();
    const base = ttsRate(s);
    const cleaned: Array<CleanLine | null> = loaded.map((x) => (x ? cleanLine(x.pcm, x.words.chars) : null));
    const length = (i: number) => cleaned[i]?.length ?? estimatedSeconds(deps.lines[i].display, base);
    // 每句「該開始」的動畫時間：有關鍵詞時照估的位置往前推
    const due = deps.lines.map((l, i) => {
      if (!l.anchors.length) return l.at;
      const c = cleaned[i];
      const off = c ? anchorOffset(c, l.display, l.anchors[0].index) : anchorOffset({ pcm: { rate: 1, data: new Float32Array() }, length: length(i), charStart: new Map(), gaps: [], timed: false }, l.display, l.anchors[0].index);
      return Math.max(0, l.anchors[0].time - off);
    });
    const voicesReady = typeof window !== "undefined" && "speechSynthesis" in window ? systemVoices() : Promise.resolve([] as SpeechSynthesisVoice[]);
    let next = 0;
    let current: { i: number; progress(): number; done: boolean; endedAt: number } | null = null;
    let lastEnd = -Infinity;
    /** 動畫已經到結尾：停在最後一格就不再走（停住時時鐘是一輪的秒數減一點點，不能再拿來判斷；第一次複查 P2：原本在最後一格與下一輪開頭之間跳） */
    let atEnd = false;
    const realNow = () => performance.now() / 1000;

    const startLine = async (i: number) => {
      const l = deps.lines[i];
      const c = cleaned[i];
      // 這一句到下一句的時間：估的比較長就加快（最多 1.3 倍）
      const slot = (i + 1 < deps.lines.length ? due[i + 1] : Infinity) - due[i] - LEAD;
      const speed = Math.min(1.3, Math.max(1, length(i) / Math.max(0.5, slot)));
      const entry = { i, done: false, endedAt: 0, progress: () => 0 };
      current = entry;
      ui.caption(captionText(l));
      const end = () => {
        entry.done = true;
        entry.endedAt = realNow();
        lastEnd = entry.endedAt;
      };
      if (c && ctx) {
        const src = ctx.createBufferSource();
        src.buffer = toBuffer(ctx, c.pcm);
        src.connect(ctx.destination);
        const begin = ctx.currentTime;
        src.onended = end;
        src.start();
        cleanups.push(() => {
          try {
            src.stop();
          } catch {
            /* 已經停了 */
          }
        });
        const marks = [...c.charStart.entries()].sort((a, b) => a[1] - b[1]);
        entry.progress = () => {
          const el = ctx.currentTime - begin;
          let idx = 0;
          for (const [k, t] of marks) if (t <= el) idx = k + 1;
          return c.timed ? idx : (el / c.length) * l.display.length;
        };
        return;
      }
      // 系統語音
      if (typeof window === "undefined" || !("speechSynthesis" in window)) return end();
      const voices = await voicesReady;
      if (stopped) return;
      const m = deps.meta?.lines[i];
      const name = deps.meta?.engine === "system" ? (m?.voice ?? "") : "";
      const v = pickSystemVoice(voices, name || s.ttsSystemVoice);
      const u = new SpeechSynthesisUtterance(l.display);
      if (v) u.voice = v;
      u.lang = v?.lang ?? "zh-TW";
      u.rate = base * speed;
      // 兩個角色用到同一個聲音：用不同的音高區分。比的是實際唸的聲音：朗讀 API 讀不到聲音的句子（還沒配音、聲音檔不見了）
      // 都用設定的系統語音（2026-11-25 審查：原本比記下的 API 聲音名稱，各角色名稱不同、音高都是 1，聽起來是同一個人）
      const spokenBy = (j: number) => (deps.meta?.engine === "system" ? `system:${deps.meta.lines[j]?.voice ?? ""}` : cleaned[j] ? `api:${deps.meta?.lines[j]?.voice ?? ""}` : "system:");
      const sameVoice = deps.lines.some((o, j) => j !== i && o.speaker !== l.speaker && spokenBy(j) === spokenBy(i));
      const slotNo = m?.slot ?? 0;
      u.pitch = sameVoice ? [1, 1.3, 0.75][slotNo % 3] : 1;
      let boundary = -1;
      const began = realNow();
      u.onboundary = (e) => {
        boundary = e.charIndex;
      };
      u.onend = end;
      u.onerror = end;
      entry.progress = () => (boundary >= 0 ? boundary : (realNow() - began) * ESTIMATED_CPS * u.rate);
      window.speechSynthesis.speak(u);
    };

    clock.run(0);
    const tick = () => {
      if (stopped) return;
      // 圖被拿掉了（重畫、切換畫面、離開閱讀模式）：停止
      if (!svg.isConnected) return finish();
      frame = requestAnimationFrame(tick);
      if (userPaused) return;
      // 已經到結尾：時間算成一輪的秒數（停住時的時鐘少一點點，排在結尾那一刻的句子會永遠等不到；第二次複查 P2）
      const t = atEnd ? deps.duration : clock.now();
      let hold: number | null = null;
      // 還沒說到關鍵詞：動畫停在關鍵詞的時間
      if (current && !current.done) {
        const l = deps.lines[current.i];
        for (const a of l.anchors) if (t >= a.time && current.progress() < a.index) hold = hold === null ? a.time : Math.min(hold, a.time);
      }
      // 下一句該開始了
      if (next < deps.lines.length && t >= due[next]) {
        const free = (!current || current.done) && realNow() - lastEnd >= LEAD;
        if (free) {
          void startLine(next);
          next++;
        } else hold = hold === null ? due[next] : Math.min(hold, due[next]);
      }
      if (atEnd || t >= deps.duration) {
        atEnd = true;
        hold = deps.duration;
      }
      if (hold !== null) {
        if (!clock.held) clock.hold(hold);
      } else if (clock.held) clock.run(clock.now());
      if (current?.done && realNow() - current.endedAt > CAPTION_HOLD) ui.caption("");
      if (next >= deps.lines.length && (!current || current.done) && atEnd) finish(undefined, true);
    };
    frame = requestAnimationFrame(tick);
  }

  return run;
}
