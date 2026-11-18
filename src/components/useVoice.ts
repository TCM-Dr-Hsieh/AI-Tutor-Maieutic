/** 語音輸入的 React hook（白板與對話框共用，SPEC §12.6） */
import { useCallback, useEffect, useRef, useState } from "react";
import { startAsrSpeech, startBrowserSpeech, type SpeechSession } from "../lib/speech";

/** 語音輸入用哪一層：瀏覽器內建，或 AI 語音辨識（transcribe 把 WAV 送 ASR 模型） */
export interface VoiceAccess {
  mode: "browser" | "asr";
  transcribe?(wav: Uint8Array): Promise<string>;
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

  const cancel = useCallback(() => {
    session.current?.cancel();
    session.current = null;
    setState("idle");
  }, []);

  useEffect(() => () => session.current?.cancel(), []);

  const start = useCallback(async () => {
    if (session.current) return;
    setError(null);
    const handlers = {
      onText: (t: string) => onTextRef.current(t),
      onEnd: () => {
        session.current = null;
        setState("idle");
      },
      onError: (_kind: string, message: string) => setError(message),
      onTranscribing: () => setState("transcribing"),
    };
    setState("listening");
    const s =
      access?.mode === "asr" && access.transcribe
        ? await startAsrSpeech(handlers, (wav) => access.transcribe!(wav))
        : startBrowserSpeech(handlers);
    if (!s) {
      setState("idle");
      return;
    }
    session.current = s;
  }, [access]);

  const toggle = useCallback(() => {
    if (state === "listening") stop();
    else if (state === "idle") void start();
  }, [state, start, stop]);

  return { state, error, clearError: () => setError(null), toggle, stop, cancel, mode: access?.mode ?? "browser" };
}
