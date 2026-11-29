// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 旁白投影片播放器（SPEC §5.5）。
 * - 每頁播放自己的音檔，播完停一下自動翻頁
 * - 沒有語音的頁面依 timing 的秒數停留；整組沒有 timing.json 時改用系統語音朗讀旁白
 * - 語速、字幕、頁碼跳轉、總進度、全螢幕、鍵盤（空白鍵、← →、F）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../i18n";
import { PAUSE_MEDIA_EVENT } from "../lib/activity";
import { collectReferences, hydrate, renderMarkdown } from "../lib/markdown";
import { findImages, isExternal, resolveInside } from "../pack/markdown";
import { packPath } from "../projects/projects";
import { mediaUrls, type FileStore } from "../storage/fs";
import { mimeOf } from "./usePackMarkdown";
import { cueAt, cueAtChar, formatClock, narrationCues, sentenceEnd, timeAtChar, type SlidesDeck } from "./video";

const RATES = [0.75, 1, 1.25, 1.5, 2];
const PREF_KEY = "ait.slides.prefs";

/** 語速、字幕開關：個人偏好，存在這台裝置的瀏覽器（讀寫失敗就用預設值）。 */
function loadPrefs(): { rate: number; subs: boolean } {
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) ?? "{}") as { rate?: number; subs?: boolean };
    return { rate: RATES.includes(p.rate ?? 1) ? (p.rate ?? 1) : 1, subs: p.subs !== false };
  } catch {
    return { rate: 1, subs: true };
  }
}

function savePrefs(prefs: { rate: number; subs: boolean }): void {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
  } catch {
    /* 私密模式等情況存不了，就只在這次使用 */
  }
}
const PAUSE_BETWEEN = 0.4; // 秒
const CHARS_PER_SECOND = 4.5; // 系統語音：估算每頁長度
/** 系統語音：speak() 之後這麼多秒還沒開始唸，就當作語音不能用（有些引擎完全不發出事件） */
const SPEECH_START_TIMEOUT = 5;
/** 系統語音：開始唸之後超過「預估長度 × 2 + 這麼多秒」還沒唸完，就當作停住了，直接換頁 */
const SPEECH_OVERRUN = 10;
/** 時鐘的界線停在那一段字幕結尾之前一點點（停在結尾上就算下一段了） */
const CLOCK_EPSILON = 0.001;

function audioMime(path: string): string {
  if (path.endsWith(".wav")) return "audio/wav";
  if (path.endsWith(".m4a")) return "audio/mp4";
  if (path.endsWith(".ogg") || path.endsWith(".opus")) return "audio/ogg";
  return "audio/mpeg";
}

/** 整份投影片的參照式定義（逐頁顯示時，每一頁都看得到別頁寫的定義） */
function deckReferences(deck: SlidesDeck) {
  return collectReferences(deck.slides.map((s) => s.markdown).join("\n\n"));
}

export default function SlidesPlayer(props: { store: FileStore; projectId: string; deck: SlidesDeck; language: string }) {
  const { store, projectId, deck } = props;
  const [assets, setAssets] = useState<{ images: Map<string, string>; audio: Map<string, string> } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 圖片與音檔轉成網址。切走（換投影片、離開這一頁）時全部釋放：還在讀的那一個讀完立刻釋放，剩下的不再讀
  useEffect(() => {
    const urls = mediaUrls(store);
    /** 讀成網址；讀不到回傳 undefined（圖片顯示為破圖、該頁音檔改為計時停留） */
    const load = (path: string, type: string) => urls.media(packPath(projectId, path), type).catch(() => undefined);
    (async () => {
      const slidesDir = deck.slidesPath.includes("/") ? deck.slidesPath.slice(0, deck.slidesPath.lastIndexOf("/")) : "";
      const images = new Map<string, string>();
      const refs = deckReferences(deck);
      for (const s of deck.slides) {
        for (const [, target] of findImages(s.markdown, refs)) {
          if (isExternal(target) || images.has(target)) continue;
          const rel = resolveInside(slidesDir, target);
          if (!rel) continue;
          const url = await load(rel, mimeOf(rel));
          if (urls.closed) return;
          if (url) images.set(target, url);
        }
      }
      const audio = new Map<string, string>();
      for (const tm of deck.timing ?? []) {
        if (!tm.audio || audio.has(tm.audio)) continue;
        const url = await load(tm.audio, audioMime(tm.audio));
        if (urls.closed) return;
        if (url) audio.set(tm.audio, url);
      }
      setAssets({ images, audio });
    })().catch((e: unknown) => !urls.closed && setError((e as Error).message));
    return () => urls.close();
  }, [store, projectId, deck]);

  if (error) return <p className="warn">{t("video.error", { message: error })}</p>;
  if (!assets) return <p className="muted">{t("video.loading")}</p>;
  return <Player deck={deck} assets={assets} language={props.language} />;
}

/** 播放器本體（匯出給測試用；圖片與音檔已經轉成網址） */
export function Player(props: { deck: SlidesDeck; assets: { images: Map<string, string>; audio: Map<string, string> }; language: string }) {
  const { deck, assets } = props;
  const n = deck.slides.length;
  const useSpeech = !deck.timing;
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  /**
   * 造訪次數：每次換頁或重播都遞增，每一次造訪都是新的一次（播放的 effect 重新開始、音檔從頭播）。
   * 不能只看頁碼：從別頁切回來時頁碼一樣，但旁白要重播。
   */
  const [visit, setVisit] = useState(0);
  const [finished, setFinished] = useState(false);
  /** 系統語音報錯或沒有反應：這個播放器之後都改成依時間翻頁（字幕照常顯示） */
  const [voiceFailed, setVoiceFailed] = useState(false);
  const [rate, setRate] = useState(() => loadPrefs().rate);
  const [subs, setSubs] = useState(() => loadPrefs().subs);
  useEffect(() => savePrefs({ rate, subs }), [rate, subs]);
  const [time, setTime] = useState(0);
  const audioRef = useRef<HTMLAudioElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);
  /** 沒有語音的頁面：這一頁已經播了幾秒（內容時間；暫停後從這裡繼續、調速時重新計算剩下的時間） */
  const elapsedRef = useRef(0);
  /** 音檔目前是為哪一次造訪定位的；換到別頁、切回來或重播時從頭播，即使兩頁用同一個音檔 */
  const audioVisitRef = useRef<number | null>(null);
  /** 播放請求的序號：播放的 effect 每次重跑都讓之前的請求作廢 */
  const playReqRef = useRef(0);
  const indexRef = useRef(0);
  useEffect(() => {
    indexRef.current = index;
  }, [index]);

  const speechOk = typeof window !== "undefined" && "speechSynthesis" in window;
  // 參照式定義對整份投影片有效（和 Marp 一樣）：定義寫在最後一頁，第一頁也引用得到
  const references = useMemo(() => deckReferences(deck), [deck]);
  const html = useMemo(() => deck.slides.map((s) => renderMarkdown(s.markdown, (p) => assets.images.get(p), references)), [deck, assets, references]);
  const durations = useMemo(
    () => deck.slides.map((s, i) => deck.timing?.[i]?.duration ?? Math.max(3, s.narration.length / CHARS_PER_SECOND)),
    [deck],
  );
  const total = durations.reduce((a, b) => a + b, 0);
  const before = durations.slice(0, index).reduce((a, b) => a + b, 0);
  /** 畫面上的播放時間：不超過這一頁的長度（音檔實際比 timing 記的長一點時也一樣） */
  const shown = Math.min(time, durations[index]);
  const slide = deck.slides[index];
  const cues = useMemo(() => narrationCues(slide.narration, durations[index]), [slide, durations, index]);
  const cue = cueAt(cues, time);

  const clearTimers = () => {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
  };

  const goto = useCallback(
    (i: number) => {
      clearTimers();
      if (speechOk) window.speechSynthesis.cancel();
      const next = Math.max(0, Math.min(n - 1, i));
      setFinished(false);
      setTime(0);
      elapsedRef.current = 0;
      // 新的一次造訪（點目前這一頁也是：從頭重播）
      setVisit((v) => v + 1);
      setIndex(next);
    },
    [n, speechOk],
  );

  const advance = useCallback(() => {
    clearTimers();
    const i = indexRef.current;
    if (i >= n - 1) {
      setPlaying(false);
      setFinished(true);
    } else {
      setTime(0);
      elapsedRef.current = 0;
      setVisit((v) => v + 1);
      setIndex(i + 1);
    }
  }, [n]);

  // 播放目前這一頁
  useEffect(() => {
    const a = audioRef.current;
    // 先讓之前的請求作廢再停止朗讀：有些瀏覽器停止時當場送出「唸完」，那不能再排定換頁
    const req = ++playReqRef.current;
    clearTimers();
    if (speechOk) window.speechSynthesis.cancel();
    const tm = deck.timing?.[index];
    const url = tm?.audio ? assets.audio.get(tm.audio) : undefined;
    if (!a) return;
    if (url) {
      const samePage = a.getAttribute("src") === url && audioVisitRef.current === visit;
      if (a.getAttribute("src") !== url) a.src = url; // 換音檔：從頭播
      else if (!samePage) a.currentTime = 0; // 別頁也用同一個音檔、切回來、或重播這一頁：倒回開頭
      audioVisitRef.current = visit;
      a.playbackRate = rate;
      if (!playing) {
        a.pause();
      } else if (samePage && a.ended) {
        // 旁白已經播完、正在等換頁（例如這時調速、或暫停後又按播放）：直接換頁，不要重播
        // （對播完的音檔呼叫 play() 會從頭播）
        timers.current.push(window.setTimeout(advance, (PAUSE_BETWEEN / rate) * 1000));
      } else {
        a.play().catch((e: unknown) => {
          // 只處理最新一次的請求：換頁換音檔、按暫停會中斷舊的請求（AbortError），那不是播放失敗；
          // 真正播不了（例如瀏覽器擋自動播放）才暫停
          if (req === playReqRef.current && (e as { name?: string } | null)?.name !== "AbortError") setPlaying(false);
        });
      }
      return;
    }
    a.pause();
    if (!playing) return;
    const speaking = useSpeech && speechOk && !voiceFailed && !!slide.narration;
    // 系統語音沒辦法從中間接續或中途改速：每次都從這一頁開頭唸。沒有語音的頁面從暫停的地方繼續
    if (speaking) elapsedRef.current = 0;
    // 時鐘：從 from 秒、started 那一刻照估計往前走，最多走到 limit（這一頁的長度）。
    // 系統語音：引擎回報唸到的位置後，最多到那個位置所在的那一段（以詞回報）或那一句（以句回報、或引擎回報的長度）的結尾，
    // 等下一次回報才繼續往後（朗讀停頓時不會先跑進下一段、下一句再跳回來；只回報句首時，長句的每一段照估計依序出現）
    let from = elapsedRef.current;
    let started = performance.now();
    // 所有頁面的時鐘都不超過這一頁的長度（沒有語音的頁面：換頁前的停頓不算進播放時間）
    let limit = durations[index];
    const clock = () => Math.min(limit, from + ((performance.now() - started) / 1000) * rate);
    /** 時鐘從 t 秒、現在這一刻重新起算 */
    const anchor = (t: number) => {
      from = t;
      started = performance.now();
      elapsedRef.current = t;
      setTime(t);
    };
    let ticking = false;
    const tick = () => {
      ticking = true;
      const t = clock();
      elapsedRef.current = t;
      setTime(t);
      timers.current.push(window.setTimeout(tick, 200));
    };
    if (speaking) {
      // 引擎還在準備時時鐘停在 0（字幕停在第一句），真的開始唸才開始走
      setTime(0);
    } else {
      tick();
    }
    if (speaking) {
      // 系統語音朗讀旁白。事件只認這一次的播放請求：暫停、換頁、關掉之後，舊的朗讀晚到的事件
      // （有些瀏覽器停止朗讀時會送出「唸完」）不會讓頁面多換一頁
      const current = () => req === playReqRef.current;
      const u = new SpeechSynthesisUtterance(slide.narration);
      u.lang = props.language;
      u.rate = rate;
      const voice = window.speechSynthesis.getVoices().find((v) => v.lang.replace("_", "-").toLowerCase().startsWith(props.language.toLowerCase()));
      if (voice) u.voice = voice;
      let begun = false;
      /** 已經開始唸：時鐘開始走，並排定停住保護（唸到一半停住、之後不再發出任何事件時，遠超過預估長度就直接換頁） */
      const begin = () => {
        if (begun) return;
        begun = true;
        anchor(0); // 從真的開始唸的那一刻計時（引擎準備的時間不算）
        if (!ticking) tick();
        timers.current.push(window.setTimeout(advance, ((durations[index] * 2 + SPEECH_OVERRUN) / rate) * 1000));
      };
      /** 回報過位置 0 的單位（詞、句）：同一種單位又回報 0，就是這個引擎不提供位置 */
      const zeroKinds = new Set<string>();
      let noPositions = false;
      u.onstart = () => {
        if (current()) begin();
      };
      u.onboundary = (e) => {
        // 有回報位置就是已經開始唸了（有些引擎可能不送「開始唸」）
        if (!current()) return;
        begin();
        if (noPositions) return;
        const kind = e.name === "word" ? "word" : "sentence";
        const at = Math.max(0, Math.min(e.charIndex, slide.narration.length));
        if (at === 0) {
          if (zeroKinds.has(kind)) {
            // 同一種單位又回報 0：這個引擎不提供位置，這一次朗讀改回純估計（不設界線）
            noPositions = true;
            anchor(clock());
            limit = durations[index];
            return;
          }
          zeroKinds.add(kind);
        }
        const hit = cueAtChar(cues, at);
        if (!hit) return;
        const now = clock();
        const target = timeAtChar(cues, at);
        // 回報的位置在同一段字幕裡、時鐘已經走在它後面：不往回拉（進度條不會來回跳）；在前面就直接跳過去
        anchor(cueAt(cues, now) === hit && now > target ? now : target);
        // 界線：引擎回報了這一段（詞、句）的長度，就走到它最後一個字所在那段字幕的結尾（照引擎自己的斷句，
        // 例如 Dr. Lee … 整句）；沒回報長度時，以詞回報到這一段字幕的結尾，以句回報（或沒說明單位）到這一句的結尾。
        // 都不超過這一頁的長度
        const len = typeof e.charLength === "number" && e.charLength > 0 ? e.charLength : 0;
        const last = len ? cueAtChar(cues, Math.min(at + len - 1, slide.narration.length - 1)) : undefined;
        const bound = last ? Math.max(last.end, hit.end) : kind === "word" ? hit.end : sentenceEnd(cues, hit);
        limit = Math.min(durations[index], bound - CLOCK_EPSILON);
      };
      u.onend = () => {
        if (!current()) return;
        // 唸完：時鐘一律走到這一頁的結尾（不論唸得比估計快或慢、有沒有回報位置），字幕停在最後一句
        limit = durations[index];
        anchor(durations[index]);
        timers.current.push(window.setTimeout(advance, (PAUSE_BETWEEN / rate) * 1000));
      };
      u.onerror = (e) => {
        // 我們自己停止朗讀（暫停、換頁）會收到「中斷」「取消」，那不是故障
        if (!current() || e.error === "interrupted" || e.error === "canceled") return;
        setVoiceFailed(true); // 重新排定這一頁：從已經播過的秒數繼續依時間停留
      };
      window.speechSynthesis.speak(u);
      timers.current.push(
        window.setTimeout(() => {
          if (current() && !begun) setVoiceFailed(true);
        }, SPEECH_START_TIMEOUT * 1000),
      );
    } else {
      // 沒有語音的頁面：依秒數停留，扣掉已經播過的部分（調速時用新速度重新計算剩下的時間）
      const left = Math.max(0, durations[index] + PAUSE_BETWEEN - from);
      timers.current.push(window.setTimeout(advance, (left / rate) * 1000));
    }
    // 調速也要重新排定（有音檔的頁面只改播放速度，不會重播）；系統語音不能用時改成依時間停留
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, playing, visit, rate, voiceFailed]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = rate;
  }, [rate]);

  useEffect(
    () => () => {
      playReqRef.current++; // 關掉之後，舊的朗讀、播放請求晚到的事件一律不理
      clearTimers();
      if (speechOk) window.speechSynthesis.cancel();
    },
    [speechOk],
  );

  useEffect(() => {
    if (stageRef.current) void hydrate(stageRef.current);
  }, [index, html]);

  // 休息提醒跳出時暫停（休息完不自動繼續；SPEC §7.4）。照一般的暫停走：音檔停下、系統語音停止但不換頁
  useEffect(() => {
    const pause = () => setPlaying(false);
    window.addEventListener(PAUSE_MEDIA_EVENT, pause);
    return () => window.removeEventListener(PAUSE_MEDIA_EVENT, pause);
  }, []);

  const toggle = () => {
    if (finished) {
      goto(0);
      setPlaying(true);
      return;
    }
    setPlaying((p) => !p);
  };

  const onKey = (e: React.KeyboardEvent) => {
    // 表單元件自己的按鍵讓給它們：語速選單的按鍵全部交給選單（Windows 上 ← → 會換選項）；
    // 字幕勾選框的空白鍵是勾選（← → 仍然換頁）。按鈕上的空白鍵維持播放／暫停
    // （滑鼠點過 ⏭ 或進度條後焦點留在按鈕上，空白鍵不該再換一頁；鍵盤可以用 Enter 按按鈕）
    const field = (e.target as Element).closest?.("input, select, textarea");
    if (field && (e.key === " " || !(field instanceof HTMLInputElement && field.type === "checkbox"))) return;
    if (e.key === " " || e.key === "k") {
      e.preventDefault();
      toggle();
    } else if (e.key === "ArrowRight") goto(index + 1);
    else if (e.key === "ArrowLeft") goto(index - 1);
    else if (e.key === "f" || e.key === "F") void shellRef.current?.requestFullscreen?.();
  };

  const paginate = deck.front.paginate === true;

  return (
    <div className="slides-player" ref={shellRef} tabIndex={0} onKeyDown={onKey}>
      <div className="slide-stage">
        <div ref={stageRef} className="slide md" dangerouslySetInnerHTML={{ __html: html[index] }} />
        {paginate && <div className="slide-page">{index + 1}</div>}
      </div>
      {subs && slide.narration && <div className="slide-subtitle">{cue?.text ?? ""}</div>}
      {finished && <div className="slide-finished">{t("video.finished")}</div>}
      {useSpeech && <div className="muted small">{!speechOk ? t("video.noVoice") : voiceFailed ? t("video.voiceFailed") : t("video.systemVoice")}</div>}

      <div className="slides-progress" title={`${formatClock(before + shown)} / ${formatClock(total)}`}>
        {durations.map((d, i) => (
          <button
            key={i}
            type="button"
            className={`seg ${i < index ? "done" : ""} ${i === index ? "on" : ""}`}
            style={{ flexGrow: d }}
            onClick={() => goto(i)}
            aria-label={t("video.page", { n: i + 1, total: n })}
          >
            {i === index && <span className="fill" style={{ width: `${Math.min(100, (shown / d) * 100)}%` }} />}
          </button>
        ))}
      </div>

      <div className="slides-controls">
        <button type="button" className="btn" onClick={() => goto(index - 1)} disabled={index === 0} aria-label={t("video.prev")}>
          ⏮
        </button>
        <button type="button" className="btn primary play-btn" onClick={toggle}>
          {playing ? `⏸ ${t("video.pause")}` : `▶ ${t("video.play")}`}
        </button>
        <button type="button" className="btn" onClick={() => goto(index + 1)} disabled={index >= n - 1} aria-label={t("video.next")}>
          ⏭
        </button>
        <span className="muted small clock">
          {t("video.page", { n: index + 1, total: n })}　{formatClock(before + shown)} / {formatClock(total)}
        </span>
        <span className="spacer" />
        <label className="small">
          {t("video.speed")}{" "}
          <select value={rate} onChange={(e) => setRate(Number(e.target.value))}>
            {RATES.map((r) => (
              <option key={r} value={r}>
                {r}×
              </option>
            ))}
          </select>
        </label>
        <label className="small">
          <input type="checkbox" checked={subs} onChange={(e) => setSubs(e.target.checked)} /> {t("video.subtitles")}
        </label>
        <button type="button" className="btn" onClick={() => void shellRef.current?.requestFullscreen?.()} aria-label={t("video.fullscreen")}>
          ⛶
        </button>
      </div>
      <audio
        ref={audioRef}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onEnded={() => timers.current.push(window.setTimeout(advance, (PAUSE_BETWEEN / rate) * 1000))}
      />
    </div>
  );
}
