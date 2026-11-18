/**
 * 旁白投影片播放器（SPEC §5.5）。
 * - 每頁播放自己的音檔，播完停一下自動翻頁
 * - 沒有語音的頁面依 timing 的秒數停留；整組沒有 timing.json 時改用系統語音朗讀旁白
 * - 語速、字幕、頁碼跳轉、總進度、全螢幕、鍵盤（空白鍵、← →、F）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../i18n";
import { hydrate, renderMarkdown } from "../lib/markdown";
import { findImages, isExternal, resolveInside } from "../pack/markdown";
import { packPath } from "../projects/projects";
import { mediaUrl, type FileStore } from "../storage/fs";
import { mimeOf } from "./usePackMarkdown";
import { cueAt, formatClock, narrationCues, type SlidesDeck } from "./video";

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

function audioMime(path: string): string {
  if (path.endsWith(".wav")) return "audio/wav";
  if (path.endsWith(".m4a")) return "audio/mp4";
  if (path.endsWith(".ogg") || path.endsWith(".opus")) return "audio/ogg";
  return "audio/mpeg";
}

export default function SlidesPlayer(props: { store: FileStore; projectId: string; deck: SlidesDeck; language: string }) {
  const { store, projectId, deck } = props;
  const [assets, setAssets] = useState<{ images: Map<string, string>; audio: Map<string, string> } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 圖片與音檔轉成 object URL
  useEffect(() => {
    let cancelled = false;
    const releases: Array<() => void> = [];
    (async () => {
      const slidesDir = deck.slidesPath.includes("/") ? deck.slidesPath.slice(0, deck.slidesPath.lastIndexOf("/")) : "";
      const images = new Map<string, string>();
      for (const s of deck.slides) {
        for (const [, target] of findImages(s.markdown)) {
          if (isExternal(target) || images.has(target)) continue;
          const rel = resolveInside(slidesDir, target);
          if (!rel) continue;
          try {
            const m = await mediaUrl(store, packPath(projectId, rel), mimeOf(rel));
            releases.push(m.release);
            images.set(target, m.url);
          } catch {
            /* 找不到的圖片顯示為破圖 */
          }
        }
      }
      const audio = new Map<string, string>();
      for (const tm of deck.timing ?? []) {
        if (!tm.audio || audio.has(tm.audio)) continue;
        try {
          const m = await mediaUrl(store, packPath(projectId, tm.audio), audioMime(tm.audio));
          releases.push(m.release);
          audio.set(tm.audio, m.url);
        } catch {
          /* 找不到音檔：該頁改為計時停留 */
        }
      }
      if (!cancelled) setAssets({ images, audio });
    })().catch((e: unknown) => !cancelled && setError((e as Error).message));
    return () => {
      cancelled = true;
      releases.forEach((r) => r());
    };
  }, [store, projectId, deck]);

  if (error) return <p className="warn">{t("video.error", { message: error })}</p>;
  if (!assets) return <p className="muted">{t("video.loading")}</p>;
  return <Player deck={deck} assets={assets} language={props.language} />;
}

function Player(props: { deck: SlidesDeck; assets: { images: Map<string, string>; audio: Map<string, string> }; language: string }) {
  const { deck, assets } = props;
  const n = deck.slides.length;
  const useSpeech = !deck.timing;
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  /** 點目前這一頁時遞增：讓播放的 effect 重新開始計時 */
  const [restart, setRestart] = useState(0);
  const [finished, setFinished] = useState(false);
  const [rate, setRate] = useState(() => loadPrefs().rate);
  const [subs, setSubs] = useState(() => loadPrefs().subs);
  useEffect(() => savePrefs({ rate, subs }), [rate, subs]);
  const [time, setTime] = useState(0);
  const audioRef = useRef<HTMLAudioElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);
  const indexRef = useRef(0);
  useEffect(() => {
    indexRef.current = index;
  }, [index]);

  const speechOk = typeof window !== "undefined" && "speechSynthesis" in window;
  const html = useMemo(() => deck.slides.map((s) => renderMarkdown(s.markdown, (p) => assets.images.get(p))), [deck, assets]);
  const durations = useMemo(
    () => deck.slides.map((s, i) => deck.timing?.[i]?.duration ?? Math.max(3, s.narration.length / CHARS_PER_SECOND)),
    [deck],
  );
  const total = durations.reduce((a, b) => a + b, 0);
  const before = durations.slice(0, index).reduce((a, b) => a + b, 0);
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
      // 點目前這一頁：從頭重播（頁碼沒變，用 restart 讓播放的 effect 重新開始計時）
      if (next === indexRef.current) {
        if (audioRef.current) audioRef.current.currentTime = 0;
        setRestart((r) => r + 1);
      }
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
      setIndex(i + 1);
    }
  }, [n]);

  // 播放目前這一頁
  useEffect(() => {
    const a = audioRef.current;
    clearTimers();
    if (speechOk) window.speechSynthesis.cancel();
    const tm = deck.timing?.[index];
    const url = tm?.audio ? assets.audio.get(tm.audio) : undefined;
    if (!a) return;
    if (url) {
      if (a.getAttribute("src") !== url) a.src = url;
      a.playbackRate = rate;
      if (playing) {
        a.play().catch(() => setPlaying(false));
      } else a.pause();
      return;
    }
    a.pause();
    if (!playing) return;
    const started = performance.now();
    const tick = () => {
      setTime(((performance.now() - started) / 1000) * rate);
      timers.current.push(window.setTimeout(tick, 200));
    };
    tick();
    if (useSpeech && speechOk && slide.narration) {
      // 系統語音朗讀旁白
      const u = new SpeechSynthesisUtterance(slide.narration);
      u.lang = props.language;
      u.rate = rate;
      const voice = window.speechSynthesis.getVoices().find((v) => v.lang.replace("_", "-").toLowerCase().startsWith(props.language.toLowerCase()));
      if (voice) u.voice = voice;
      u.onend = () => timers.current.push(window.setTimeout(advance, (PAUSE_BETWEEN / rate) * 1000));
      window.speechSynthesis.speak(u);
    } else {
      // 沒有語音的頁面：依秒數停留
      timers.current.push(window.setTimeout(advance, ((durations[index] + PAUSE_BETWEEN) / rate) * 1000));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, playing, restart]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = rate;
  }, [rate]);

  useEffect(
    () => () => {
      clearTimers();
      if (speechOk) window.speechSynthesis.cancel();
    },
    [speechOk],
  );

  useEffect(() => {
    if (stageRef.current) void hydrate(stageRef.current);
  }, [index, html]);

  const toggle = () => {
    if (finished) {
      goto(0);
      setPlaying(true);
      return;
    }
    setPlaying((p) => !p);
  };

  const onKey = (e: React.KeyboardEvent) => {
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
      {useSpeech && <div className="muted small">{speechOk ? t("video.systemVoice") : t("video.noVoice")}</div>}

      <div className="slides-progress" title={`${formatClock(before + time)} / ${formatClock(total)}`}>
        {durations.map((d, i) => (
          <button
            key={i}
            type="button"
            className={`seg ${i < index ? "done" : ""} ${i === index ? "on" : ""}`}
            style={{ flexGrow: d }}
            onClick={() => goto(i)}
            aria-label={t("video.page", { n: i + 1, total: n })}
          >
            {i === index && <span className="fill" style={{ width: `${Math.min(100, (time / d) * 100)}%` }} />}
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
          {t("video.page", { n: index + 1, total: n })}　{formatClock(before + time)} / {formatClock(total)}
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
