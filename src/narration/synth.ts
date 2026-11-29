// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 旁白的合成、逐字時間、念錯檢查與存檔（SPEC §11.6）。AI 畫完動畫時就做，結果回報給 AI。
 *
 * - 每句送一次朗讀服務；逐字時間送對齊服務，沒有時用另外的語音辨識服務（verbose_json）；都沒有時照音量。
 * - 念錯檢查：語音辨識服務是另外的服務（不是上面的 AI 服務，不另外花錢）時，轉回文字和原稿比，差異超過 15% 才算念錯。
 * - 地端的朗讀服務（本機）：念錯、或放不下（要讓動畫等）時重產一次，挑比較好的；雲端不重產（要花錢），回報給 AI。
 * - 存檔：這一刷的 voice/ 裡，每句的原始聲音 `<雜湊>.wav` 與逐字時間 `<雜湊>.json`；雜湊照文字、服務、模型、聲音、語氣。
 *   一樣的句子（改圖時沒改的）直接用存好的，不呼叫服務。圖檔的 metadata 記下每句的雜湊（之後改了設定，這張圖照樣播當時的聲音）。
 *   逐字時間記著聲音檔的雜湊（對不上就當成壞掉）；地端重產較短的一版存成新的一段 `<雜湊>-<內容的雜湊>`，不覆寫已經存好的；
 *   之後同一句照用時挑最短的版本。
 */
import { isLocalUrl } from "../agent/semantic";
import { type VoiceServiceConfig } from "../agent/voiceServices";
import { fetchSpeech, sentSpeed, type SpeechApiConfig } from "../lib/tts";
import { hash53, PAUSE_CAP, type TimingSource } from "../lib/ttsTest";
import { pcmToWavFile, speechToPcm, wavToPcm, type Pcm } from "./audio";
import { cleanAndPlan } from "./render";
import { charsFit, cleanLine } from "./clean";
import type { Plan } from "./fit";
import type { NarrationLine } from "./spec";
import { charTimes, isSpoken, mismatchRatio, MISMATCH_LIMIT, requestAlignment, requestAsrWords, type CharTime } from "./words";

/** 這一刷的 voice/ 資料夾 */
export interface VoiceStore {
  read(name: string): Promise<Uint8Array | null>;
  write(name: string, data: Uint8Array): Promise<void>;
  list(): Promise<string[]>;
  remove(name: string): Promise<void>;
}

/** 圖檔 metadata 記的旁白聲音（SPEC §11.6） */
export interface NarrationAudioMeta {
  /** api：朗讀 API 的聲音存在 voice/；system：系統語音（播放時現唸） */
  engine: "api" | "system";
  /** 每句（照 narration 排序後的順序）：雜湊（null＝還沒配音）、聲音、角色的出場順序（音高用） */
  lines: Array<{ key: string | null; voice: string; slot: number }>;
}

/** 逐字時間檔（voice/<雜湊>.json） */
export interface WordsFile {
  v: 1;
  text: string;
  chars: CharTime[];
  timing: TimingSource;
  /** 念錯的比例（有檢查時） */
  mismatch?: number;
  /** 語音辨識轉回的文字（有檢查時） */
  heard?: string;
  /**
   * 這份逐字時間是哪一個聲音檔的（WAV 的雜湊）。讀的時候和聲音檔對不上（寫到一半、寫失敗）就當成壞掉：
   * 第六次複查 P2：原本留下新的聲音配舊的逐字時間，型別都對、看不出來
   */
  wav: string;
}
/** 產生出來、還沒存的逐字時間（存的時候才記聲音的雜湊） */
export type Words = Omit<WordsFile, "wav">;

export const wavName = (key: string) => `${key}.wav`;
export const wordsName = (key: string) => `${key}.json`;

/** 逐字時間檔的內容：記著聲音的雜湊 */
const wordsJson = (wav: Uint8Array, words: Words): string => JSON.stringify({ ...words, wav: hash53(wav) } satisfies WordsFile);

/** 存一句：先存聲音，再存記著這個聲音雜湊的逐字時間 */
export async function saveLine(store: VoiceStore, key: string, wav: Uint8Array, words: Words): Promise<void> {
  await store.write(wavName(key), wav);
  await store.write(wordsName(key), new TextEncoder().encode(wordsJson(wav, words)));
}

/**
 * 地端重產的較短一版存成的那一段：`<這一句的雜湊>-<內容的雜湊>`，內容（聲音＋逐字時間）一樣才同名
 * （第七次複查 P3：原本只照聲音的雜湊，一樣的聲音配不同的逐字時間時同名，改到舊圖那一段的逐字時間）。
 * 用 `-` 分開：這一句的雜湊裡不會有 `-`，找版本時不會把別句當成這一句的
 */
export const shorterKey = (key: string, wav: Uint8Array, words: Words): string => `${key}-${hash53(wordsJson(wav, words))}`;

/**
 * 播放時的長度（切掉頭尾、縮短停頓之後，秒）：挑版本、重產後換不換都照這個
 * （第八次複查 P3：原本挑版本照原始檔的長度，頭尾靜音多的較短版本反而沒被挑到）
 */
const spokenLength = (pcm: Pcm, chars: CharTime[]): number => cleanLine(pcm, chars).length;

/** 回報給 AI 的「可能念錯」：念錯超過門檻才有 */
const heardOf = (words: Words): string | undefined => ((words.mismatch ?? 0) > MISMATCH_LIMIT ? words.heard : undefined);

/**
 * 這一句存好的版本：原本的一段，加上地端重產的較短版本，挑播放時最短的
 * （第七次複查 P3：原本只看原本的一段，照用較長的；之前已經重產過較短的，這張圖照樣要等）
 */
async function loadShortest(store: VoiceStore, key: string): Promise<{ key: string; line: { pcm: Pcm; words: WordsFile }; length: number } | null> {
  const names = await store.list().catch(() => [] as string[]);
  const keys = [key, ...names.filter((n) => n.startsWith(`${key}-`) && n.endsWith(".wav")).map((n) => n.slice(0, -".wav".length))];
  let best: { key: string; line: { pcm: Pcm; words: WordsFile }; length: number } | null = null;
  for (const k of keys) {
    const line = await loadLine(store, k);
    const length = line ? spokenLength(line.pcm, line.words.chars) : Infinity;
    if (line && (!best || length < best.length)) best = { key: k, line, length };
  }
  return best;
}

/** 一句的雜湊：文字、服務、模型、聲音、語氣、語速（1× 以外才算進去，1× 和原本一樣；2026-11-28） */
export function lineKey(text: string, cfg: Pick<SpeechApiConfig, "baseUrl" | "model" | "voice" | "instructions" | "speed">): string {
  const speed = sentSpeed(cfg);
  return `n${hash53(JSON.stringify([text, cfg.baseUrl.trim().replace(/\/+$/, ""), cfg.model.trim(), cfg.voice.trim(), (cfg.instructions ?? "").trim(), ...(speed !== undefined ? [speed] : [])]))}`;
}

const TIMINGS: readonly TimingSource[] = ["align", "asr", "volume"];
const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** 逐字時間檔的內容對不對（第五次複查 P3：原本只看 chars 是不是陣列，裡面有 null 時播放才出錯） */
function validWords(w: unknown): w is WordsFile {
  if (!w || typeof w !== "object") return false;
  const f = w as Partial<WordsFile>;
  if (f.v !== 1 || typeof f.text !== "string" || !TIMINGS.includes(f.timing as TimingSource) || !Array.isArray(f.chars)) return false;
  if (f.mismatch !== undefined && !finite(f.mismatch)) return false;
  if (f.heard !== undefined && typeof f.heard !== "string") return false;
  if (typeof f.wav !== "string") return false;
  // 只看型別，不看先後：時間對不上聲音（倒退、超出）的檔案不算壞掉，整理時照音量（clean.ts 的 charsFit）
  return f.chars.every((c) => !!c && typeof c === "object" && Number.isInteger(c.index) && c.index >= 0 && finite(c.start) && finite(c.end));
}

/** 讀存好的一句（聲音與逐字時間）；沒有或壞掉（聲音解不開、是空的，逐字時間的格式不對、不是這個聲音檔的）時 null */
export async function loadLine(store: VoiceStore, key: string): Promise<{ pcm: Pcm; words: WordsFile } | null> {
  try {
    const [wav, json] = await Promise.all([store.read(wavName(key)), store.read(wordsName(key))]);
    if (!wav || !json) return null;
    const pcm = wavToPcm(wav);
    const words: unknown = JSON.parse(new TextDecoder().decode(json));
    return pcm && pcm.data.length && validWords(words) && words.wav === hash53(wav) ? { pcm, words } : null;
  } catch {
    return null;
  }
}

export interface PrepareOptions {
  lines: NarrationLine[];
  /** 每句用的聲音與角色的出場順序 */
  voices: Array<{ voice: string; slot: number }>;
  /** 朗讀 API（不含聲音）；null＝系統語音（不合成） */
  speech: (Omit<SpeechApiConfig, "voice"> & { allowed?: () => boolean }) | null;
  /** 朗讀 API 不能用的原因（還沒測試、沒有同意…）：每句都當成還沒配音 */
  speechBlocked?: string;
  align: VoiceServiceConfig | null;
  asr: VoiceServiceConfig | null;
  /**
   * 對齊、語音辨識服務的設定版本（attach/voiceGuard.ts）：設定改了、撤回同意時 allowed() 變 false、signal 中止送到一半的請求，
   * 之後的句子不再送（動畫旁白第一次複查 P1）。沒有時不檢查（測試）
   */
  alignGuard?: { allowed(): boolean; signal: AbortSignal };
  asrGuard?: { allowed(): boolean; signal: AbortSignal };
  /** 已經配好音的句子（🔄 配音）：照用存好的，不管現在的設定（動畫旁白第一次複查 P2） */
  keep?: Array<string | null>;
  store: VoiceStore;
  signal?: AbortSignal;
  /**
   * 同一段聲音（雜湊）同一時間只讓一個讀、產生、寫入（host 給，跨圖共用；沒有時不鎖）。
   * 第五次複查 P2：兩張圖同時配同一句，各產生一次，存下的聲音與逐字時間不是同一批
   */
  exclusive?: <T>(key: string, run: () => Promise<T>) => Promise<T>;
}

/** 這一段（對齊、語音辨識）的設定改了：說明一次，之後不再送 */
const REVOKED_NOTE = { align: "對齊服務的設定已經變更（或撤回了同意），之後的句子不送，改用語音辨識的逐字時間或音量", asr: "語音辨識服務的設定已經變更（或撤回了同意），之後的句子不送、不檢查念錯" } as const;

/**
 * 送一個對齊或辨識的請求：設定改了（版本換了）就不送；送到一半被版本中止時不算整段停止，記下說明、回傳 null。
 * 整段停止（signal）、其他錯誤照樣往外丟
 */
async function guarded<T>(o: PrepareOptions, which: "align" | "asr", notes: Set<string>, send: (signal: AbortSignal | undefined, allowed: (() => boolean) | undefined) => Promise<T>): Promise<T | null> {
  const g = which === "align" ? o.alignGuard : o.asrGuard;
  if (g && !g.allowed()) {
    notes.add(REVOKED_NOTE[which]);
    return null;
  }
  const signal = g ? AbortSignal.any([o.signal, g.signal].filter((x): x is AbortSignal => !!x)) : o.signal;
  try {
    return await send(signal, g?.allowed);
  } catch (e) {
    if (o.signal?.aborted) throw e;
    if (g && (g.signal.aborted || !g.allowed())) {
      notes.add(REVOKED_NOTE[which]);
      return null;
    }
    throw e;
  }
}

export interface PreparedLine {
  key: string | null;
  /** saved：剛產生存下；reused：用存好的；pending：還沒配音；system：系統語音 */
  status: "saved" | "reused" | "pending" | "system";
  note?: string;
  timing?: TimingSource;
  regenerated?: boolean;
  /** 檢查後還是可能念錯：辨識成什麼 */
  heard?: string;
  pcm?: Pcm;
  chars?: CharTime[];
}

export interface PrepareResult {
  meta: NarrationAudioMeta;
  lines: PreparedLine[];
  /** 全部都有聲音時的時間表（給 AI 的回報）；系統語音或還沒配音時用估計的 */
  plan: Plan;
  estimated: boolean;
  /** 服務的狀況（連不上、改用別的） */
  notes: string[];
  /** 圖存好之後呼叫：這次的聲音不再算「準備中」，之後清檔時沒有圖用到才清（host.ts；第二次複查） */
  release?: () => void;
}

/** 系統語音（或還沒配音）時的估計：每秒約 4.5 字 */
export const ESTIMATED_CPS = 4.5;

async function synthOnce(o: PrepareOptions, text: string, voice: string, notes: Set<string>): Promise<{ pcm: Pcm; words: Words }> {
  const cfg = { ...o.speech!, voice };
  const pcm = await speechToPcm(await fetchSpeech(cfg, text, { signal: o.signal, allowed: o.speech!.allowed }));
  if (!pcm.data.length) throw new Error("朗讀服務沒有回傳聲音");
  const wav = pcmToWavFile(pcm);
  let chars: CharTime[] = [];
  let timing: TimingSource = "volume";
  let heard: string | undefined;
  // 服務回傳的時間對不上這個聲音（超出聲音的長度、順序倒退）：不用，說明原因（第九、十次複查 P3）
  const fitted = (got: CharTime[], who: string): CharTime[] => {
    if (!got.length || charsFit(got, pcm.data.length / pcm.rate)) return got;
    notes.add(`${who}回傳的時間對不上聲音（超出聲音的長度或順序倒退），不用這份逐字時間`);
    return [];
  };
  if (o.align) {
    try {
      const words = await guarded(o, "align", notes, (signal, allowed) => requestAlignment(o.align!, wav, text, { signal, allowed }));
      if (words) chars = fitted(charTimes(text, words), "對齊服務");
      if (chars.length) timing = "align";
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      notes.add(`對齊服務：${(e as Error).message}；改用${o.asr ? "語音辨識服務的逐字時間" : "音量處理"}`);
    }
  }
  if (o.asr) {
    try {
      const r = await guarded(o, "asr", notes, (signal, allowed) => requestAsrWords(o.asr!, wav, { signal, allowed }));
      if (r) {
        heard = r.text;
        if (!chars.length) {
          chars = fitted(charTimes(text, r.words), "語音辨識服務");
          if (chars.length) timing = "asr";
        }
      }
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      notes.add(`語音辨識服務：${(e as Error).message}；沒有檢查念錯`);
    }
  }
  return { pcm, words: { v: 1, text, chars, timing, ...(heard !== undefined ? { heard, mismatch: mismatchRatio(text, heard) } : {}) } };
}

/** 估計的長度（系統語音、還沒配音）：每秒 4.5 字（扣掉標點） */
export function estimatedSeconds(text: string, rate = 1): number {
  return Math.max(0.5, [...text].filter(isSpoken).length / (ESTIMATED_CPS * rate));
}

/** 一段估計長度的「聲音」（全是靜音；只拿來對時間） */
const estimatePcm = (text: string): Pcm => ({ rate: 1000, data: new Float32Array(Math.round(estimatedSeconds(text) * 1000)) });

/**
 * 準備一段旁白：合成（或用存好的）、逐字時間、念錯檢查、存檔，算出時間表。
 * 朗讀服務出錯的句子當成「還沒配音」（播放時先用系統語音），不中斷其他句子；中止（signal）時往外丟
 */
export async function prepareNarration(o: PrepareOptions): Promise<PrepareResult> {
  const notes = new Set<string>();
  const out: PreparedLine[] = [];
  /** 每句這一次合成用的雜湊（照用 🔄 配音配好的、沒有合成的是 undefined）：較短的版本照這個命名 */
  const base: Array<string | undefined> = [];
  const local = !!o.speech && isLocalUrl(o.speech.baseUrl);
  const exclusive = o.exclusive ?? (<T>(_key: string, run: () => Promise<T>) => run());
  const reused = (key: string, s: { pcm: Pcm; words: WordsFile }): PreparedLine => ({ key, status: "reused", timing: s.words.timing, pcm: s.pcm, chars: s.words.chars, heard: heardOf(s.words) });
  /** 停止（不是服務出錯）：照樣往外丟 */
  const stopped = (e: unknown) => (e as Error).name === "AbortError" || !!o.signal?.aborted;
  for (const [i, l] of o.lines.entries()) {
    const voice = o.voices[i]?.voice ?? "";
    // 已經配好音的句子（🔄 配音）：照用存好的，不管現在的設定（第一次複查 P2：原本換了聲音後按，配好的也重產、被換掉）
    const keepKey = o.keep?.[i];
    const kept = keepKey ? await exclusive(keepKey, () => loadLine(o.store, keepKey)) : null;
    if (kept) {
      out.push(reused(keepKey!, kept));
      continue;
    }
    if (!o.speech) {
      out.push({ key: null, status: o.speechBlocked ? "pending" : "system", note: o.speechBlocked });
      continue;
    }
    const key = lineKey(l.display, { ...o.speech, voice });
    base[i] = key;
    try {
      // 輪到這一段時才看存好了沒有：別的圖剛產好的照用（有較短的版本時用最短的），不再產生一次
      const line = await exclusive(key, async (): Promise<PreparedLine> => {
        const saved = await loadShortest(o.store, key);
        if (saved) return reused(saved.key, saved.line);
        let got = await synthOnce(o, l.display, voice, notes);
        let regenerated = false;
        if ((got.words.mismatch ?? 0) > MISMATCH_LIMIT && local) {
          // 念錯重產時服務出錯：留著第一次的聲音與念錯的提示（第十二次複查 P3：原本整句丟掉，改用系統語音）；停止照樣停。
          // 試過就算一次（每句最多產生兩次）
          const again = await synthOnce(o, l.display, voice, notes).catch((e: unknown) => {
            if (stopped(e)) throw e;
            notes.add(`念錯重產時朗讀服務出錯（${(e as Error).message}），用第一次的聲音`);
            return null;
          });
          regenerated = true;
          if (again && (again.words.mismatch ?? 0) < (got.words.mismatch ?? 0)) got = again;
        }
        await saveLine(o.store, key, pcmToWavFile(got.pcm), got.words);
        return { key, status: "saved", timing: got.words.timing, regenerated, pcm: got.pcm, chars: got.words.chars, heard: heardOf(got.words) };
      });
      out.push(line);
    } catch (e) {
      if (stopped(e)) throw e;
      out.push({ key: null, status: "pending", note: (e as Error).message });
    }
  }
  const allAudio = out.every((l) => l.pcm);
  const audio = () => out.map((l, i) => (l.pcm ? { pcm: l.pcm, chars: l.chars ?? [] } : { pcm: estimatePcm(o.lines[i].display), chars: [] }));
  let { plan } = cleanAndPlan(o.lines, audio());
  // 地端：放不下（要讓動畫等）的句子重產一次，比較短就換（雲端不重產）。剛產生的、照用快取的都算
  // （第七次複查 P3：原本照用快取的不重產）；🔄 配音照用配好的不算
  if (local && allAudio) {
    /**
     * 送過重產請求的句子（每句最多送一次，不管有沒有換、有沒有出錯）。照用別的圖剛存的較短版本沒送請求，不算
     * （第十三次複查 P3：原本一看就算試過，照用之後等待轉回這一句時不能重產）；照用一定比現在的短，不會一直重來
     */
    const tried = new Set<number>();
    for (let i = 0; i < out.length; i++) {
      const l = out[i];
      const key = base[i];
      if (plan.lines[i].overflow <= PAUSE_CAP || l.regenerated || !key || tried.has(i)) continue;
      try {
        const now = spokenLength(l.pcm!, l.chars ?? []);
        // 在這一句的鎖內：先重查快取（別的圖可能剛重產好較短的），比現在的短就照用、不再送；沒有才重產
        // （第八次複查 P3：兩張圖同時縮短同一句，各送一次）
        const better = await exclusive(key, async (): Promise<{ key: string; pcm: Pcm; words: Words } | null> => {
          const cached = await loadShortest(o.store, key);
          const found = cached && cached.key !== l.key && cached.length < now ? { key: cached.key, pcm: cached.line.pcm, words: cached.line.words } : null;
          // 這張也放得下才照用、不再送；還是放不下時再重產一次，挑最短的
          // （第九次複查 P3：原本照用別的圖剛重產好的，那個版本對那張夠用、這張還是要等）
          const fits = (c: { pcm: Pcm; words: Words }) => cleanAndPlan(o.lines, audio().map((a, j) => (j === i ? { pcm: c.pcm, chars: c.words.chars } : a))).plan.lines[i].overflow <= PAUSE_CAP;
          if (found && fits(found)) return found;
          // 重產失敗（服務出錯）時照用找到的那一版（第十次複查 P3：原本丟掉找到的較短版本，退回原本最長的）；停止照樣停
          tried.add(i);
          const again = await synthOnce(o, o.lines[i].display, o.voices[i]?.voice ?? "", notes).catch((e: unknown) => {
            if (stopped(e)) throw e;
            return null;
          });
          if (!again) return found;
          l.regenerated = true;
          if ((again.words.mismatch ?? 0) > MISMATCH_LIMIT || spokenLength(again.pcm, again.words.chars) >= (found ? cached!.length : now)) return found;
          // 較短的一版存成**新的一段**（shorterKey），不覆寫：別的圖照用的那一段不動；
          // 寫到一半、寫失敗時這張圖照用原本的那一段（第六次複查 P2：原本原地覆寫，播放、匯出讀到新的聲音配舊的逐字時間）。
          // 同名的已經存好了就是一樣的內容，不再寫。較短的版本都在這一句的鎖內寫
          const wav = pcmToWavFile(again.pcm);
          const shorter = shorterKey(key, wav, again.words);
          try {
            if (!(await loadLine(o.store, shorter))) await saveLine(o.store, shorter, wav, again.words);
          } catch (e) {
            // 寫檔失敗時照用找到的那一版（第十一次複查 P3：原本丟掉找到的較短版本，退回原本最長的）
            if (stopped(e)) throw e;
            return found;
          }
          return { key: shorter, pcm: again.pcm, words: again.words };
        });
        if (better) {
          // 換版本時念錯的回報也跟著換（第八次複查 P3：原本換上念對的版本，回報還說念錯）
          Object.assign(l, { key: better.key, pcm: better.pcm, chars: better.words.chars, timing: better.words.timing, heard: heardOf(better.words) });
          // 馬上重算排程，從第一句再看一次（還沒試過的）放不放得下：換了一句之後，跨句的等待可能改算在前一句或後一句
          // （第十一次複查 P3：原本照舊的排程，前一句縮短後等待改算在下一句，下一句被跳過；
          // 第十二次複查 P3：後一句縮短後等待改算在已經看過的前一句）
          plan = cleanAndPlan(o.lines, audio()).plan;
          i = -1;
        }
      } catch (e) {
        if (stopped(e)) throw e;
      }
    }
  }
  return {
    // 朗讀 API 暫時不能用（還沒測試、沒有同意）：記成 API、每句還沒配音，之後按「🔄 配音」補上
    meta: { engine: o.speech || o.speechBlocked ? "api" : "system", lines: out.map((l, i) => ({ key: l.key, voice: o.voices[i]?.voice ?? "", slot: o.voices[i]?.slot ?? 0 })) },
    lines: out.map(({ pcm: _pcm, chars: _chars, ...rest }) => rest),
    plan,
    estimated: !allAudio,
    notes: [...notes],
  };
}

/** 沒有存聲音的地方（開發入口、測試）：當成系統語音，時間照估的 */
export function systemNarration(lines: NarrationLine[]): Promise<PrepareResult> {
  const order: string[] = [];
  for (const l of lines) if (!order.includes(l.speaker)) order.push(l.speaker);
  const none: VoiceStore = { read: async () => null, write: async () => undefined, list: async () => [], remove: async () => undefined };
  return prepareNarration({ lines, voices: lines.map((l) => ({ voice: "", slot: order.indexOf(l.speaker) })), speech: null, align: null, asr: null, store: none });
}

/** 給 AI 的回報（draw_figure 的結果） */
export function narrationReport(lines: NarrationLine[], r: Pick<PrepareResult, "lines" | "plan" | "estimated" | "notes" | "meta">, duration: number): string {
  const fmt = (x: number) => `${Math.round(x * 10) / 10}`;
  // 每句都因為同一個原因還沒配音（朗讀 API 還沒測試、沒有同意）：開頭說一次就好
  const pendingNotes = new Set(r.lines.map((l) => (l.status === "pending" ? (l.note ?? "") : null)));
  const allBlocked = r.lines.length > 0 && r.lines.every((l) => l.status === "pending") && pendingNotes.size === 1;
  const rows = lines.map((l, i) => {
    const p = r.plan.lines[i];
    const who = [l.speaker || "旁白", r.meta.lines[i]?.voice || (r.meta.engine === "system" ? "系統語音" : "預設的聲音")].join("／");
    const parts = [`${fmt(p.start)}～${fmt(p.end)} 秒`];
    if (p.rate > 1.001) parts.push(`加快 ${Math.round(p.rate * 100) / 100} 倍`);
    if (p.overflow > 0.02) parts.push(`太長：動畫要停下來等 ${fmt(p.overflow)} 秒`);
    else if (p.waited > 0.02) parts.push(`前一句太長，動畫在這句的同步點等了 ${fmt(p.waited)} 秒`);
    const s = r.lines[i];
    if (s.status === "pending" && !allBlocked) parts.push(`還沒配音（${s.note ?? "朗讀服務連不上"}），播放時先用系統語音`);
    if (s.regenerated) parts.push("重產過一次");
    if (s.heard) parts.push(`可能念錯：語音辨識聽成「${s.heard}」`);
    return `- 第 ${i + 1} 句（${who}）：${parts.join("；")}`;
  });
  const waits = r.plan.waits.reduce((n, w) => n + w.seconds, 0);
  const head =
    r.meta.engine === "system"
      ? "旁白（系統語音，播放時現唸；時間是照每秒約 4.5 字估的）"
      : allBlocked
        ? `旁白（還沒配音：${(r.lines[0].note ?? "朗讀服務連不上").replace(/。$/, "")}。播放時先用系統語音，時間是照每秒約 4.5 字估的；之後可以在白板按「🔄 配音」補上）`
        : r.estimated
          ? "旁白（有些句子還沒配音，那些句子的時間是估的）"
          : "旁白（朗讀 API，聲音已經存好）";
  const advice = waits > 0.3 ? `\n動畫總共要停下來等 ${fmt(waits)} 秒：請縮短太長的句子、把 at 或關鍵詞的時間往後挪，或加長動畫（animation.duration），用 replace_path 重畫。` : "";
  const notes = r.notes.length ? `\n服務：${r.notes.join("；")}` : "";
  return `${head}：\n${rows.join("\n")}\n全部說完約 ${fmt(r.plan.end)} 秒（動畫一輪 ${duration} 秒；有旁白時播一次、停在最後一格）。${advice}${notes}`;
}
