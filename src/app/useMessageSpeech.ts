// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 朗讀 AI 的回覆（SPEC §12.6，2026-11-25 定案）：對話框每一則 AI 回覆下方的 🔊。
 *
 * - 同一時間只唸一則；再按一下停止；唸別則時先停掉前一則；離開頁面時停止。
 * - 系統語音（免費）：瀏覽器的 speechSynthesis，照句子分段排進去。
 * - API：分段送，邊收邊播（SpeechPlayer：服務會串流時第一個聲音到了就開始唸；段落之間沒有空隙）。
 *   上一段開始播了才產生下一段（按停止時最多多產生一段，付費的 API 不浪費）。
 *   唸過的聲音在這次開著 App 的期間留在記憶體，再按不用重新產生（付費 API 不重複收費）；不存檔。
 *   網址空白＝上面的 AI 服務（沿用它的金鑰與同意）；別的網址用朗讀的金鑰，不是本機時要先在設定同意。
 *   設定改了（換成系統語音、換了服務或聲音、撤回同意）：送到一半的請求立刻中止，已經收到的照樣播完再說明。
 *   用版本記（voiceGuard）：撤回又重新同意、切到系統語音又切回，舊的朗讀也不會又繼續（第二輪複查）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { AiAccess } from "./ai";
import type { MessageSpeech } from "./ChatPanel";
import { ensureActive } from "../agent/openrouter";
import { currentVoiceSettings, ttsTarget, voiceGuard } from "../attach/voiceGuard";
import { ttsFreeBlocked, ttsRate, ttsUsesAiService, type Settings } from "../lib/settings";
import { SpeechPlayer } from "../lib/speechPlayer";
import { TTS_NOT_TESTED, ttsApiSpeed, ttsReady } from "../lib/ttsTest";
import { takeSound } from "../lib/soundGate";
import { fetchSpeech, pickSystemVoice, SETTINGS_CHANGED, SpeechError, speechTextFromMarkdown, splitSpeech, systemVoices, type SpeechApiConfig, type SpeechAudio } from "../lib/tts";

/** 唸過的聲音（這次開著 App 的期間；最多記幾則、最多多少位元組） */
const CACHE_LIMIT = 30;
const CACHE_BYTES = 64 * 1024 * 1024;
const cache = new Map<string, SpeechAudio[]>();
const sizeOf = (a: SpeechAudio[]) => a.reduce((n, x) => n + x.data.length, 0);
function remember(key: string, audio: SpeechAudio[]): void {
  cache.delete(key);
  cache.set(key, audio);
  let bytes = [...cache.values()].reduce((n, a) => n + sizeOf(a), 0);
  while (cache.size > CACHE_LIMIT || (bytes > CACHE_BYTES && cache.size > 1)) {
    const oldest = cache.keys().next().value as string;
    bytes -= sizeOf(cache.get(oldest)!);
    cache.delete(oldest);
  }
}

/**
 * 播放用的 AudioContext：朗讀服務多半回 24000 Hz（Gemini、Qwen3-TTS），播放器用一樣的取樣率，
 * 一塊一塊接起來時不用各自轉換取樣率（接縫比較不會有雜音）；不支援時用預設的
 */
function speechContext(): AudioContext {
  try {
    return new AudioContext({ sampleRate: 24000 });
  } catch {
    return new AudioContext();
  }
}

/** 清掉唸過的聲音（測試用） */
export function forgetSpeechCache(): void {
  cache.clear();
}

/** 送給朗讀服務的模型、聲音、語氣、語速（和系統語音共用，照模型的語速功能調整；2026-11-28） */
const speechBase = (s: Settings) => ({ model: s.ttsModel.trim(), voice: s.ttsVoice.trim(), instructions: s.ttsInstructions, speed: ttsApiSpeed(s) });

export type MessageSpeechState = MessageSpeech & { error: string | null; clearError(): void };

export function useMessageSpeech(ai: AiAccess): MessageSpeechState {
  const [current, setCurrent] = useState<string | null>(null);
  const [preparing, setPreparing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const aiRef = useRef(ai);
  aiRef.current = ai;
  /** 正在唸的那一次 */
  const run = useRef<{ id: string; stop(): void } | null>(null);

  const stop = useCallback(() => {
    run.current?.stop();
    run.current = null;
    setCurrent(null);
    setPreparing(null);
  }, []);
  // 離開頁面：停止
  useEffect(() => stop, [stop]);

  const toggle = useCallback(
    (id: string, markdown: string) => {
      if (run.current?.id === id) {
        stop();
        return;
      }
      stop();
      setError(null);
      const chunks = splitSpeech(speechTextFromMarkdown(markdown));
      if (!chunks.length) return;
      const s = currentVoiceSettings() ?? aiRef.current.settings;
      const controller = new AbortController();
      let player: SpeechPlayer | null = null;
      /** 同一時間只播一個有聲音的東西（動畫的旁白開始播時，這裡停；SPEC §11.6） */
      let release = () => {};
      const handle = {
        id,
        stop: () => {
          release();
          controller.abort();
          if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
          player?.close();
        },
      };
      run.current = handle;
      setCurrent(id);
      release = takeSound({
        stop: () => {
          if (run.current === handle) stop();
        },
      });
      const active = () => run.current === handle && !controller.signal.aborted;
      const finish = (message?: string) => {
        release();
        if (run.current !== handle) return;
        run.current = null;
        setCurrent(null);
        setPreparing(null);
        if (message) setError(message);
      };

      // ---- 系統語音 ----
      // 免費模式、朗讀 API 用上面的 AI 服務：停用，改用系統語音（SPEC §16.3）
      if (s.ttsService !== "api" || ttsFreeBlocked(s)) {
        void (async () => {
          if (typeof window === "undefined" || !("speechSynthesis" in window)) return finish("這個環境沒有系統語音，可以到「設定」→「🎤 語音與影片」改用朗讀 API。");
          const voice = pickSystemVoice(await systemVoices(), s.ttsSystemVoice);
          if (!active()) return;
          window.speechSynthesis.cancel();
          chunks.forEach((text, i) => {
            const u = new SpeechSynthesisUtterance(text);
            if (voice) u.voice = voice;
            u.lang = voice?.lang ?? "zh-TW";
            u.rate = ttsRate(s);
            if (i === chunks.length - 1) u.onend = () => finish();
            u.onerror = (e) => {
              if (e.error === "canceled" || e.error === "interrupted") return;
              finish(`系統語音唸不出來（${e.error}），可以到「設定」換一個聲音，或改用朗讀 API。`);
            };
            window.speechSynthesis.speak(u);
          });
        })();
        return;
      }

      // ---- API ----
      // 要先在設定按「測試」通過（網址、模型、金鑰、聲音改了要重測；SPEC §11.6）
      if (!ttsReady(s)) return finish(TTS_NOT_TESTED);
      // 播放器在按下去的當下建立（瀏覽器只讓使用者點了之後的網頁出聲音）
      if (typeof AudioContext === "undefined") return finish("這個環境不能播放聲音，可以改用系統語音。");
      const ctx = speechContext();
      void ctx.resume().catch(() => undefined);
      const p = (player = new SpeechPlayer(ctx));
      p.onStart = () => {
        if (run.current === handle) setPreparing(null);
      };
      /** 送資料的對象（設定改了就失效，撤回又同意也不會再有效）；記下之前是 undefined */
      let guard: { allowed(): boolean; signal: AbortSignal } | undefined;
      void (async () => {
        try {
          let target: string;
          let cfg: SpeechApiConfig;
          let allowed: () => boolean;
          if (ttsUsesAiService(s)) {
            const a = aiRef.current;
            if (!a.hasKey) {
              a.openSettings();
              return finish("朗讀 API 用上面的 AI 服務，要先設定金鑰。");
            }
            setPreparing(id);
            const conn = await a.connect(controller.signal, "朗讀");
            // 連上了（已經同意）才記下對象：第一次使用時按了同意視窗，不能被當成「設定改了」。等同意的時候改成了別的，這次不送
            const now = currentVoiceSettings() ?? s;
            const t = ttsUsesAiService(now) ? ttsTarget(now) : null;
            if (!t) throw new SpeechError(SETTINGS_CHANGED);
            target = t;
            const g = (guard = voiceGuard("tts", target));
            cfg = { ...speechBase(now), baseUrl: conn.llm.baseUrl, apiKey: conn.llm.apiKey };
            allowed = () => {
              try {
                ensureActive(conn.llm);
                return g.allowed();
              } catch {
                return false;
              }
            };
          } else {
            const t = ttsTarget(s);
            if (!t) return finish("朗讀服務不是本機的服務：請先到「設定」→「🎤 語音與影片」同意把要朗讀的文字送到這個網址。");
            target = t;
            guard = voiceGuard("tts", target);
            cfg = { ...speechBase(s), baseUrl: s.ttsUrl.trim(), apiKey: s.ttsKey || undefined };
            allowed = guard.allowed;
          }
          // 停止、或設定改了：送到一半的請求立刻中止
          const signal = AbortSignal.any([controller.signal, guard.signal]);
          // 快取的鍵：哪一則、送給誰（服務、模型、聲音、語氣）、唸的內容
          const key = JSON.stringify([id, target, chunks]);
          const saved = cache.get(key);
          if (saved) {
            for (const a of saved) await p.push(a);
          } else {
            setPreparing(id);
            const got: SpeechAudio[] = [];
            for (let i = 0; i < chunks.length; i++) {
              // 上一段開始播了才產生這一段（按停止時最多多產生一段）
              if (i > 0) await p.reach(p.segmentStart ?? 0, controller.signal);
              if (!active()) return;
              p.beginSegment();
              const a = await fetchSpeech(cfg, chunks[i], { signal, allowed, onPcm: (pcm, f) => p.pushPcm(pcm, f) });
              if (!active()) return;
              if (a.kind === "encoded") await p.pushEncoded(a.data);
              p.flush();
              got.push(a);
            }
            remember(key, got);
          }
          await p.drain(controller.signal);
          finish();
        } catch (e) {
          const err = e as Error;
          // 設定改了（中止了送到一半的請求）：和使用者按停止不一樣，要說明
          const changed = !controller.signal.aborted && !!guard?.signal.aborted;
          if (!changed && (controller.signal.aborted || err.name === "AbortError" || err.name === "ConsentDeclinedError")) return finish();
          // 已經收到的聲音照樣播完，再說明
          await p.drain(controller.signal);
          finish(`朗讀失敗：${changed ? SETTINGS_CHANGED : err.message}`);
        } finally {
          if (run.current !== handle) p.close();
        }
      })();
    },
    [stop],
  );

  return { current, preparing, toggle, error, clearError: () => setError(null) };
}
