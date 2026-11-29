// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 休息提醒（SPEC §7.4）：App 畫面看得到的時間累計到設定的分鐘數，就在畫面最上方出現一條提醒。
 * 橫條出現時把整個 App 往下推（不蓋住任何介面），學生可以繼續做手上的事，自己決定什麼時候休息：
 *   - 提醒：「開始休息」「再 5 分鐘」「這次先跳過」。學生離開 App 超過休息時間，就當作休息過，提醒自己收起來。
 *   - 休息中：按「開始休息」才暫停影片與旁白、開始倒數；倒數完說可以回來了，按「我休息好了」收起來。
 * 計時規則在 lib/breakTimer.ts；這裡負責每隔幾秒檢查、看 App 是不是正在使用、學生是不是正在忙、顯示橫條。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { clock } from "../figure/video";
import { isActivityHeld, pauseAllMedia } from "../lib/activity";
import { newBreakTimer, restartBreak, snoozeBreak, tickBreak, type BreakTimerState } from "../lib/breakTimer";
import { breakConfig, type Settings } from "../lib/settings";

/** 多久檢查一次（毫秒） */
export const BREAK_TICK_MS = 5000;
/** 最近幾秒內有打字，就算「正在打字」（毫秒） */
export const TYPING_MS = 15_000;
/** 橫條的高度存在這個 CSS 變數：App 往下推這麼多（styles.css 的 .app） */
export const BREAK_BAR_VAR = "--break-bar-h";

/** remind 的 minutes：提醒出現那一刻實際累計的分鐘數（Q106：不是設定值） */
type Mode = { kind: "idle" } | { kind: "remind"; minutes: number } | { kind: "rest"; start: number; paused: boolean };

/** App 是看得到、而且正在使用的視窗：切到別的程式（包括並排、App 仍看得到的時候）不算（Q105） */
function appInUse(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

export default function BreakReminder(props: {
  settings: Settings;
  /** AI 正在回答（家教或總導師） */
  aiBusy: boolean;
  /** 測試用：目前時間 */
  now?: () => number;
}) {
  const now = props.now ?? (() => Date.now());
  const nowRef = useRef(now);
  nowRef.current = now;
  const cfg = breakConfig(props.settings);
  const intervalMs = cfg ? cfg.intervalMin * 60_000 : 0;
  const restMs = cfg ? cfg.lengthMin * 60_000 : 0;
  const timer = useRef<BreakTimerState>(newBreakTimer(now()));
  const lastInput = useRef(-Infinity);
  const aiBusy = useRef(props.aiBusy);
  aiBusy.current = props.aiBusy;
  const [mode, setMode] = useState<Mode>({ kind: "idle" });
  const [, rerender] = useState(0);
  const bar = useRef<HTMLDivElement>(null);

  // 正在打字：鍵盤輸入（捕捉階段，編輯器、輸入框都算）
  useEffect(() => {
    const mark = () => (lastInput.current = nowRef.current());
    window.addEventListener("keydown", mark, true);
    window.addEventListener("input", mark, true);
    return () => {
      window.removeEventListener("keydown", mark, true);
      window.removeEventListener("input", mark, true);
    };
  }, []);

  // 計時：休息中、或關閉提醒時不計時。提醒出現後繼續看學生有沒有離開：離開超過休息時間就當作休息過，收起提醒
  useEffect(() => {
    if (!intervalMs) {
      timer.current = newBreakTimer(nowRef.current());
      setMode({ kind: "idle" });
      return;
    }
    if (mode.kind === "rest") return;
    // 剛恢復計時（休息完、改了設定）：上一次 tick 到現在的時間不算
    timer.current = { ...timer.current, lastTick: nowRef.current() };
    // 提醒出現後把間隔改長：還不到新的間隔就收起來（Q106）
    if (mode.kind === "remind" && timer.current.active < intervalMs) {
      timer.current = { ...timer.current, dueAt: null };
      setMode({ kind: "idle" });
      return;
    }
    const id = window.setInterval(() => {
      const at = nowRef.current();
      const busy = aiBusy.current || isActivityHeld() || at - lastInput.current < TYPING_MS;
      const r = tickBreak(timer.current, { now: at, visible: appInUse(), busy, intervalMs, restMs });
      timer.current = r.state;
      if (mode.kind === "idle" && r.show) setMode({ kind: "remind", minutes: Math.floor(r.state.active / 60_000) });
      else if (mode.kind === "remind" && r.state.dueAt === null) setMode({ kind: "idle" });
    }, BREAK_TICK_MS);
    return () => window.clearInterval(id);
  }, [intervalMs, restMs, mode.kind]);

  // 休息倒數：每秒更新
  useEffect(() => {
    if (mode.kind !== "rest") return;
    const id = window.setInterval(() => rerender((x) => x + 1), 1000);
    return () => window.clearInterval(id);
  }, [mode.kind]);

  // 橫條出現時，App 往下推橫條的高度（不蓋住介面）；收起來就還原
  useLayoutEffect(() => {
    const root = document.documentElement;
    const el = bar.current;
    if (!el) {
      root.style.removeProperty(BREAK_BAR_VAR);
      return;
    }
    const apply = () => root.style.setProperty(BREAK_BAR_VAR, `${el.offsetHeight}px`);
    apply();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(apply) : null;
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      root.style.removeProperty(BREAK_BAR_VAR);
    };
  }, [mode.kind]);

  if (mode.kind === "idle") return null;
  const close = (next: BreakTimerState) => {
    timer.current = next;
    setMode({ kind: "idle" });
  };
  const startRest = () => setMode({ kind: "rest", start: now(), paused: pauseAllMedia() });

  if (mode.kind === "remind") {
    return (
      <div className="break-bar" role="status" ref={bar}>
        <span className="break-text">
          ☕ <b>{t("break.title")}</b>　{t("break.body", { n: mode.minutes })}
        </span>
        <span className="break-actions">
          <button type="button" className="btn small primary" onClick={startRest}>
            {t("break.start")}
          </button>
          <button type="button" className="btn small" onClick={() => close(snoozeBreak(timer.current, now(), restMs || 10 * 60_000))}>
            {t("break.snooze")}
          </button>
          <button type="button" className="btn small" onClick={() => close(restartBreak(now()))}>
            {t("break.skip")}
          </button>
        </span>
      </div>
    );
  }
  const left = Math.max(0, (restMs || 10 * 60_000) - (now() - mode.start));
  return (
    <div className="break-bar resting" role="status" ref={bar}>
      <span className="break-text" aria-live="polite">
        ☕ {left > 0 ? t("break.resting", { time: clock(Math.ceil(left / 1000)) }) : t("break.over")}
        {mode.paused && <span className="muted">　{t("break.paused")}</span>}
      </span>
      <span className="break-actions">
        <button type="button" className="btn small primary" onClick={() => close(restartBreak(now()))}>
          {t("break.done")}
        </button>
      </span>
    </div>
  );
}
