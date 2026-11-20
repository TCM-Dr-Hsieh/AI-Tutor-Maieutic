/** 語音輸入的 React hook（白板與對話框共用，SPEC §12.6） */
import { useCallback, useEffect, useRef, useState } from "react";
import { holdActivity } from "../lib/activity";
import { startAsrSpeech, startBrowserSpeech, type SpeechSession } from "../lib/speech";

/** 語音輸入用哪一層：瀏覽器內建，或 AI 語音辨識（transcribe 把 WAV 送 ASR 模型） */
export interface VoiceAccess {
  mode: "browser" | "asr";
  /** signal：取消（離開頁面、再按一下 🎤）時中止辨識請求 */
  transcribe?(wav: Uint8Array, signal: AbortSignal): Promise<string>;
}

export type VoiceState = "idle" | "listening" | "transcribing";

export function useVoice(access: VoiceAccess | undefined, onText: (text: string) => void) {
  const [state, setState] = useState<VoiceState>("idle");
  const [error, setError] = useState<string | null>(null);
  const session = useRef<SpeechSession | null>(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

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

  const start = useCallback(async () => {
    if (session.current) return;
    const gen = ++generation.current;
    setError(null);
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
    };
    setState("listening");
    const s =
      access?.mode === "asr" && access.transcribe
        ? await startAsrSpeech(handlers, (wav, signal) => access.transcribe!(wav, signal))
        : startBrowserSpeech(handlers);
    if (!s) {
      if (gen === generation.current) setState("idle");
      return;
    }
    // 等權限的時候已經取消，或這一頁已經離開：立刻停掉（不錄音、不送辨識）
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

  return { state, error, clearError: () => setError(null), toggle, stop, cancel, mode: access?.mode ?? "browser" };
}
