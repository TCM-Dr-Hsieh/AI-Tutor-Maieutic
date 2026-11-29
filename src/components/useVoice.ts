// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 語音輸入的 React hook（白板與對話框共用，SPEC §12.6） */
import { useCallback, useEffect, useRef, useState } from "react";
import { holdActivity } from "../lib/activity";
import { startAsrSpeech, startBrowserSpeech, type SpeechSession, type VoiceText } from "../lib/speech";

/** 語音輸入用哪一層：瀏覽器內建，或 AI 語音辨識（transcribe 把 WAV 送 ASR 模型） */
export interface VoiceAccess {
  mode: "browser" | "asr";
  /**
   * signal：取消（離開頁面、再按一下 🎤）時中止辨識請求。
   * context：前後文（白板插入位置前後的字、最近兩輪對話），送出辨識的那一刻取得；沒有時 undefined
   */
  transcribe?(wav: Uint8Array, signal: AbortSignal, context?: string): Promise<string | VoiceText>;
}

export type VoiceState = "idle" | "listening" | "transcribing";

/**
 * getContext：AI 語音辨識要送出時呼叫，取得前後文（白板、對話框各自提供；出錯時當作沒有）
 */
export function useVoice(access: VoiceAccess | undefined, onText: (text: string) => void, getContext?: () => string | undefined) {
  const [state, setState] = useState<VoiceState>("idle");
  const [error, setError] = useState<string | null>(null);
  /** 不是錯誤的提醒（例如「校稿沒有完成，先用原本的辨識結果」） */
  const [notice, setNotice] = useState<string | null>(null);
  const session = useRef<SpeechSession | null>(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;
  const getContextRef = useRef(getContext);
  getContextRef.current = getContext;
  /** 目前的語音輸入方式；這一次開始時的方式；正在等麥克風權限（或其他準備）的那一次（generation；0 = 沒有） */
  const mode = access?.mode ?? "browser";
  const startedMode = useRef(mode);
  const starting = useRef(0);

  const stop = useCallback(() => {
    session.current?.stop();
  }, []);

  /**
   * 每次開始或取消都加 1：等麥克風權限（或其他非同步準備）時如果已經取消、或這一頁已經離開，
   * 權限回來後就立刻停掉，不能在背景錄音、送辨識。
   */
  const generation = useRef(0);

  const cancel = useCallback(() => {
    generation.current++;
    session.current?.cancel();
    session.current = null;
    setState("idle");
  }, []);

  useEffect(
    () => () => {
      generation.current++;
      session.current?.cancel();
      session.current = null;
    },
    [],
  );

  // 錄音、辨識中：休息提醒先等（SPEC §7.4）
  useEffect(() => (state === "idle" ? undefined : holdActivity()), [state]);

  // 錄音中（或等麥克風權限時）改了語音輸入的方式（例如 AI 語音辨識改成瀏覽器內建）：這一次作廢，不錄音、不送出。
  // cancel 讓 generation 加 1，權限回來時這一次就停掉；之後再切回原本的方式也一樣（第一、二輪複查）
  useEffect(() => {
    if ((session.current || starting.current) && startedMode.current !== mode) cancel();
  }, [mode, cancel]);

  const start = useCallback(async () => {
    if (session.current) return;
    const gen = ++generation.current;
    setError(null);
    setNotice(null);
    const handlers = {
      // 舊的一次（已經取消）晚到的結果不要寫進來
      onText: (t: string) => gen === generation.current && onTextRef.current(t),
      onEnd: () => {
        if (gen !== generation.current) return;
        session.current = null;
        setState("idle");
      },
      onError: (_kind: string, message: string) => gen === generation.current && setError(message),
      onTranscribing: () => gen === generation.current && setState("transcribing"),
      onNotice: (t: string) => gen === generation.current && setNotice(t),
    };
    /** 前後文：送出辨識的那一刻才取（錄音時游標、輸入框可能變了）；取不到就不附 */
    const context = () => {
      try {
        return getContextRef.current?.() || undefined;
      } catch {
        return undefined;
      }
    };
    setState("listening");
    startedMode.current = access?.mode ?? "browser";
    starting.current = gen;
    let s: SpeechSession | null;
    try {
      s =
        access?.mode === "asr" && access.transcribe
          ? // 權限回來時這一次已經作廢（取消、改了方式、離開頁面）：不開始錄音（第三輪複查：原本會先開麥克風再停掉）
            await startAsrSpeech(handlers, (wav, signal) => access.transcribe!(wav, signal, context()), undefined, () => gen === generation.current)
          : startBrowserSpeech(handlers);
    } finally {
      // 只清自己的：比較早的一次較晚結束時，不能清掉後來那一次的等待（第三輪複查）
      if (starting.current === gen) starting.current = 0;
    }
    if (!s) {
      if (gen === generation.current) setState("idle");
      return;
    }
    // 等權限的時候已經取消、改了語音輸入的方式，或這一頁已經離開：立刻停掉（不錄音、不送辨識）
    if (gen !== generation.current) {
      s.cancel();
      return;
    }
    session.current = s;
  }, [access]);

  const toggle = useCallback(() => {
    if (state === "listening") stop();
    else if (state === "transcribing") cancel(); // 辨識中再按一下：取消，不送出結果
    else void start();
  }, [state, start, stop, cancel]);

  return {
    state,
    error,
    clearError: () => setError(null),
    notice,
    clearNotice: () => setNotice(null),
    toggle,
    stop,
    cancel,
    mode,
  };
}
