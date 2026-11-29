// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板上有旁白的動畫（SPEC §11.6）：從圖檔的 metadata 讀出旁白與存好的聲音，做成控制列用的 NarrationControl。
 * 編輯畫面與閱讀模式共用。播放時拿走「聲音」（同一時間只播一個：訊息朗讀會停）。
 */
import type { NarrationControl } from "../figure/animPlayer";
import { animationSettings, isAnimatedSpec } from "../figure/animate";
import { readFigureMeta } from "../figure/svgFile";
import { takeSound } from "../lib/soundGate";
import type { Settings } from "../lib/settings";
import type { Pcm } from "./audio";
import { playNarration } from "./player";
import { parseNarration } from "./spec";
import type { WordsFile } from "./synth";

/** 白板讀旁白聲音、補配音的地方（這一刷的 voice/） */
export interface WhiteboardNarration {
  load(key: string): Promise<{ pcm: Pcm; words: WordsFile } | null>;
  settings(): Settings;
  /** 補上還沒配音的句子（改寫圖檔的 metadata）；回傳說明（null＝都補上了） */
  redub?(path: string): Promise<string | null>;
  /** 這些雜湊裡，哪些的聲音檔不見了（被清掉、復原回舊圖） */
  missing?(keys: string[]): Promise<string[]>;
}

/** 圖檔裡的旁白（動畫、格式正確、有句子才有） */
export function figureNarration(svg: string | undefined) {
  const meta = svg ? readFigureMeta(svg) : null;
  const spec = meta?.spec;
  if (!spec || !isAnimatedSpec(spec)) return null;
  const duration = animationSettings(spec, []).duration;
  const { lines, cast, errors } = parseNarration(spec, duration);
  if (errors.length || !lines.length) return null;
  return { lines, cast, duration, audio: meta.narration };
}

export function narrationControl(path: string, getFigure: (path: string) => string | undefined, access: WhiteboardNarration | undefined, defaults: Settings): NarrationControl | null {
  const n = figureNarration(getFigure(path));
  if (!n) return null;
  const pending = n.audio?.engine === "api" ? n.audio.lines.filter((l) => !l.key).length : 0;
  const keys = n.audio?.engine === "api" ? n.audio.lines.map((l) => l.key).filter((k): k is string => !!k) : [];
  return {
    pending,
    checkPending: access?.missing && keys.length ? async () => pending + (await access.missing!(keys)).length : undefined,
    play(svg, ui) {
      // 補過配音的話 metadata 換了：播的時候照現在的圖檔
      const now = figureNarration(getFigure(path)) ?? n;
      let run: { stop(): void } | null = null;
      const release = takeSound({ stop: () => run?.stop() });
      const r = playNarration(
        svg,
        { lines: now.lines, meta: now.audio, duration: now.duration, loadLine: (k) => (access ? access.load(k) : Promise.resolve(null)), settings: () => access?.settings() ?? defaults },
        {
          caption: ui.caption,
          ended: (message, held) => {
            release();
            ui.ended(message, held);
          },
        },
      );
      run = r;
      return r;
    },
    redub: access?.redub ? () => access.redub!(path) : undefined,
  };
}
