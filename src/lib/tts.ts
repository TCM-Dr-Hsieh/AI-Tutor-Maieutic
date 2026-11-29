// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 朗讀 AI 的回覆（SPEC §12.6，2026-11-25 定案）。
 *
 * - 要唸的文字：Markdown 的符號拿掉；連結只唸文字；程式碼、數學式、表格、圖各用一句「（程式碼）」「（數學式）」「（表格）」「（圖）」帶過。
 * - 長回覆分段（照句子切；第一段約 40 字，比較快開始唸；之後一段最多約 200 字）。每一行（標題、清單項目）沒有標點結尾時補「。」，唸的時候有停頓。
 * - 系統語音：瀏覽器的 speechSynthesis（Windows 內建的聲音；桌面版的網頁元件可能還有微軟的線上自然語音）。
 * - API：OpenAI／OpenRouter 相容的 POST {網址}/audio/speech（model、input、voice、instructions；語速不是 1× 時加 speed），回傳音訊位元組。
 *   格式自動判斷：WAV、MP3、Ogg、FLAC 整段收完再播；其他當成 16 位元 PCM，邊收邊交出去播（自己架的 Qwen3-TTS 會串流）。
 *   PCM 的取樣率看 Content-Type 的 rate（Gemini：audio/pcm;rate=24000;channels=1）或 X-Sample-Rate 標頭（audio.cpp），沒寫時 24000 Hz。
 *   不跟隨重新導向（同意的是這個網址）。
 */
import type { Token } from "markdown-it";
import { normalizeNewlines, parseMarkdown } from "./markdown";

/** 一段最多約幾個字 */
export const SPEECH_CHUNK = 200;
/** 第一段最多約幾個字（短一點，比較快開始唸；不串流的服務要整段產生完才開始） */
export const FIRST_SPEECH_CHUNK = 40;

/** Markdown → 要唸的文字 */
export function speechTextFromMarkdown(md: string): string {
  const tokens = parseMarkdown(normalizeNewlines(md));
  const out: string[] = [];
  let inTable = false;
  for (const t of tokens) {
    switch (t.type) {
      case "table_open":
        inTable = true;
        out.push("（表格）");
        break;
      case "table_close":
        inTable = false;
        break;
      case "inline":
        if (!inTable) out.push(inlineSpeech(t.children ?? []));
        break;
      case "fence":
        out.push(/^mermaid\b/i.test(t.info.trim()) ? "（流程圖）" : "（程式碼）");
        break;
      case "code_block":
        out.push("（程式碼）");
        break;
      case "math_block":
        out.push("（數學式）");
        break;
      default:
        break;
    }
  }
  return out
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n");
}

function inlineSpeech(children: Token[]): string {
  let out = "";
  for (const c of children) {
    switch (c.type) {
      case "text":
      case "text_special":
        out += c.content;
        break;
      case "code_inline":
        out += c.content;
        break;
      case "math_inline":
      case "math_display_inline":
        out += "（數學式）";
        break;
      case "image":
        out += "（圖）";
        break;
      case "softbreak":
        out += " "; // 段落裡的換行只是排版，不是停頓
        break;
      case "hardbreak":
        out += "\n";
        break;
      default:
        break;
    }
  }
  return out;
}

const len = (s: string) => [...s].length;
/** 行尾已經有停頓的標點 */
const LINE_END = /[。！？；!?;：:，,、….]$/;
/** 句子（照句尾的標點切） */
const SENTENCE = /[^。！？；!?;]+[。！？；!?;]*/g;
/** 子句（照逗號、頓號、冒號切；句子太長時用） */
const CLAUSE = /[^，、,：:]+[，、,：:]*/g;

/**
 * 照句子切成好幾段：第一段最多約 firstMax 字（第一句太長時在逗號切開），之後每段最多約 max 字（一句太長時先在逗號切，還是太長就硬切）。
 * 每一行（標題、段落、清單項目）沒有標點結尾的補「。」，不會黏在下一行一起唸。
 */
export function splitSpeech(text: string, max = SPEECH_CHUNK, firstMax = FIRST_SPEECH_CHUNK): string[] {
  const units = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .flatMap((l) => (LINE_END.test(l) ? l : `${l}。`).match(SENTENCE) ?? [])
    .map((u) => u.trim())
    .filter(Boolean)
    .flatMap((u, i) => (len(u) > (i === 0 ? firstMax : max) ? (u.match(CLAUSE) ?? [u]).map((c) => c.trim()).filter(Boolean) : [u]));
  // 第一句沒有逗號又太長：在約 firstMax 字處切開（後半段有空白時切在空白），第一段才會短、比較快開始唸（複查）
  if (units.length && len(units[0]) > firstMax) {
    const cs = [...units[0]];
    const space = cs.lastIndexOf(" ", firstMax);
    const cut = space >= firstMax / 2 ? space : firstMax;
    units.splice(0, 1, ...[cs.slice(0, cut).join("").trim(), cs.slice(cut).join("").trim()].filter(Boolean));
  }
  const out: string[] = [];
  let cur = "";
  const flush = () => {
    if (cur) out.push(cur);
    cur = "";
  };
  for (const u of units) {
    if (cur && len(cur) + len(u) > (out.length ? max : firstMax)) flush();
    if (len(u) > max) {
      flush();
      const cs = [...u];
      for (let i = 0; i < cs.length; i += max) out.push(cs.slice(i, i + max).join(""));
      continue;
    }
    // 英文的句子接英文：中間留一個空白
    cur += cur && /[!-~]$/.test(cur) && /^[!-~]/.test(u) ? ` ${u}` : u;
  }
  flush();
  return out;
}

/** 16 位元 PCM → WAV（加上 44 位元組的檔頭） */
export function pcmToWav(pcm: Uint8Array, rate: number, channels: number): Uint8Array {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + pcm.length, true);
  text(8, "WAVE");
  text(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, channels, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * channels * 2, true);
  v.setUint16(32, channels * 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

/** 收到的聲音：16 位元 PCM（可以邊收邊播），或 WAV、MP3、Ogg、FLAC 這類有格式的檔案 */
export type SpeechAudio = { kind: "pcm"; data: Uint8Array; rate: number; channels: number } | { kind: "encoded"; data: Uint8Array; type: string };
export interface PcmFormat {
  rate: number;
  channels: number;
}

/** Content-Type 說的格式：PCM、有格式的檔案（MIME），或沒說清楚（null：看內容判斷） */
function declaredAudio(contentType: string): { kind: "pcm" } | { kind: "encoded"; type: string } | null {
  const t = contentType.split(";")[0].trim().toLowerCase();
  if (/^audio\/(x-)?pcm$/.test(t)) return { kind: "pcm" };
  if (/^audio\/(mpeg|mp3|mpga|wav|wave|x-wav|vnd\.wave|ogg|opus|flac|x-flac|aac|mp4|webm)$/.test(t)) return { kind: "encoded", type: t };
  return null;
}

/**
 * 這段聲音是不是有格式的檔案（是的話回傳 MIME；PCM 回傳 null）。Content-Type 說是 PCM 時，只認不會巧合的檔頭
 * （WAV 的 RIFF…WAVE、OggS、fLaC）；MP3 的開頭（FF Ex、ID3）很容易是巧合（第一個取樣是 -1 就是 FF FF；複查），不算。
 * 說是有格式的檔案就照它；沒說清楚（octet-stream、沒寫）才全部看開頭的位元組
 */
export function encodedTypeOf(head: Uint8Array, contentType: string): string | null {
  const d = declaredAudio(contentType);
  const type = encodedAudioType(head);
  if (d?.kind === "pcm") return type === "audio/mpeg" ? null : type;
  if (d) return type ?? d.type;
  return type;
}

/** 看開頭的位元組判斷是不是有格式的音訊檔（不是就當成 PCM） */
export function encodedAudioType(head: Uint8Array): string | null {
  const ascii = (from: number, n: number) => String.fromCharCode(...head.slice(from, from + n));
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WAVE") return "audio/wav";
  if (ascii(0, 3) === "ID3" || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) return "audio/mpeg";
  if (ascii(0, 4) === "OggS") return "audio/ogg";
  if (ascii(0, 4) === "fLaC") return "audio/flac";
  return null;
}

/** PCM 的取樣率與聲道：Content-Type 的 rate、channels，或 X-Sample-Rate 標頭；沒寫時 24000 Hz 單聲道 */
export function pcmFormat(contentType: string, sampleRate?: string | null): PcmFormat {
  return {
    rate: Number(/rate=(\d+)/i.exec(contentType)?.[1]) || Number(sampleRate) || 24000,
    channels: Number(/channels=(\d+)/i.exec(contentType)?.[1]) || 1,
  };
}

/** 整段收到的位元組 → 聲音 */
export function speechAudio(bytes: Uint8Array, contentType: string, sampleRate?: string | null): SpeechAudio {
  const type = encodedTypeOf(bytes.subarray(0, 12), contentType);
  if (type) return { kind: "encoded", data: bytes, type };
  const f = pcmFormat(contentType, sampleRate);
  return { kind: "pcm", data: bytes.subarray(0, bytes.length - (bytes.length % (2 * f.channels))), ...f };
}

/** 聲音 → 可以播的 Blob（PCM 加上 WAV 檔頭） */
export function audioBlob(a: SpeechAudio): Blob {
  return a.kind === "encoded" ? new Blob([a.data.slice()], { type: a.type }) : new Blob([pcmToWav(a.data, a.rate, a.channels).slice()], { type: "audio/wav" });
}

export function concatBytes(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export interface SpeechApiConfig {
  baseUrl: string;
  apiKey?: string;
  model: string;
  voice: string;
  /** 語氣指示（選填） */
  instructions?: string;
  /** 語速（和系統語音共用的設定；1 以外才送 OpenAI 標準的 speed，不支援的服務在 1× 時不會出錯；2026-11-28） */
  speed?: number;
}

/** 這次要送的語速：1 以外的正數（沒給、1、壞掉的值都不送） */
export const sentSpeed = (cfg: Pick<SpeechApiConfig, "speed">): number | undefined => (Number.isFinite(cfg.speed) && cfg.speed! > 0 && cfg.speed !== 1 ? cfg.speed : undefined);

/** 有送語速、服務回 400／422 時加在錯誤後面的提示 */
export const SPEED_HINT = "這個服務可能不支援語速，到「設定」→「🎤 語音與影片」把語速改回 1× 試試";

/** 朗讀服務的錯誤（說明給使用者看） */
export class SpeechError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpeechError";
  }
}

export const SETTINGS_CHANGED = "朗讀的設定已經變更（或撤回了同意），已停止";

/**
 * API 朗讀一段文字。PCM 邊收邊交給 onPcm（每次都是完整的取樣，不會切在半個取樣上；服務會串流時馬上就有聲音）；
 * 有格式的檔案收完整段才回傳。allowed：送出前、收到每一塊時都確認設定與同意還有效（不行就停止接收、丟出說明）
 */
export async function fetchSpeech(
  cfg: SpeechApiConfig,
  text: string,
  opts: { signal?: AbortSignal; allowed?: () => boolean; onPcm?: (pcm: Uint8Array, format: PcmFormat) => void } = {},
): Promise<SpeechAudio> {
  const stillAllowed = () => !opts.allowed || opts.allowed();
  if (!stillAllowed()) throw new SpeechError(SETTINGS_CHANGED);
  let res: Response;
  const speed = sentSpeed(cfg);
  try {
    res = await fetch(`${cfg.baseUrl.replace(/\/+$/, "")}/audio/speech`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}) },
      body: JSON.stringify({ model: cfg.model, input: text, voice: cfg.voice, ...(cfg.instructions?.trim() ? { instructions: cfg.instructions.trim() } : {}), ...(speed !== undefined ? { speed } : {}) }),
      signal: opts.signal,
      redirect: "error",
    });
  } catch (e) {
    // 停止或逾時（設定頁的試聽、測試）照原樣丟出去：逾時顯示「沒有回應」，不說成連不上（subagent 複查；和下面收資料時一樣）
    if ((e as Error).name === "AbortError" || opts.signal?.aborted) throw e;
    throw new SpeechError(`朗讀服務連不上（${cfg.baseUrl}；服務要允許跨來源請求（CORS）；網址會轉到別的地方時也不送）`);
  }
  if (!res.ok) {
    // 錯誤內文讀到一半停止或逾時：照原樣丟出去（另一個 AI 複查 P3：原本吞掉，試聽 60 秒逾時只說 422）；其他讀不出來時沒有內文
    const body = await res.text().catch((e: unknown) => {
      if ((e as Error).name === "AbortError" || opts.signal?.aborted) throw e;
      return "";
    });
    let msg = body.slice(0, 200);
    try {
      const j = JSON.parse(body) as { error?: { message?: string } | string };
      msg = typeof j.error === "string" ? j.error : (j.error?.message ?? msg);
    } catch {
      /* 不是 JSON */
    }
    // 有送語速、服務說請求的內容不對：可能是不支援語速（OpenRouter 等服務支不支援不一定；2026-11-28）
    const hint = speed !== undefined && (res.status === 400 || res.status === 422) ? `（${SPEED_HINT}）` : "";
    throw new SpeechError(`朗讀服務回傳錯誤 ${res.status}${msg ? `：${msg}` : ""}${hint}`);
  }
  const contentType = res.headers.get("content-type") ?? "";
  const sampleRate = res.headers.get("x-sample-rate");
  const reader = res.body?.getReader();
  if (!reader) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!stillAllowed()) throw new SpeechError(SETTINGS_CHANGED);
    const a = speechAudio(bytes, contentType, sampleRate);
    if (!a.data.length) throw new SpeechError("朗讀服務沒有回傳聲音");
    if (a.kind === "pcm") opts.onPcm?.(a.data, a);
    return a;
  }
  // 停止、或設定改了（signal）：不等下一塊，立刻停止接收（第二輪複查）
  const stopReading = () => void reader.cancel().catch(() => undefined);
  opts.signal?.addEventListener("abort", stopReading, { once: true });
  try {
    return await readSpeech(reader, contentType, sampleRate, opts.signal, stillAllowed, opts.onPcm);
  } finally {
    opts.signal?.removeEventListener("abort", stopReading);
  }
}

/** 可能是有格式的檔案的檔頭開頭（WAV 的 RIFF、OggS、fLaC）：說是 PCM 時也要等到看得出來再判斷 */
const HEADERS = ["RIFF", "OggS", "fLaC"].map((h) => [...h].map((c) => c.charCodeAt(0)));
const maybeHeader = (head: Uint8Array) => HEADERS.some((h) => h.slice(0, Math.min(4, head.length)).every((b, i) => head[i] === b));

/** 讀回應的聲音：PCM 邊收邊交出去（onPcm），收完回傳整段 */
async function readSpeech(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  contentType: string,
  sampleRate: string | null,
  signal: AbortSignal | undefined,
  stillAllowed: () => boolean,
  onPcm: ((pcm: Uint8Array, format: PcmFormat) => void) | undefined,
): Promise<SpeechAudio> {
  /** Content-Type 說是 PCM：開頭不像檔頭時不用等 12 個位元組 */
  const declaredPcm = declaredAudio(contentType)?.kind === "pcm";
  const parts: Uint8Array[] = [];
  let size = 0;
  /** 收到開頭的 12 個位元組才知道格式（undefined：還不知道；null：有格式的檔案）；PCM 時每次交出完整的取樣，剩下的半個取樣留到下一次 */
  let pcm: PcmFormat | null | undefined;
  let carry = new Uint8Array(0);
  const feed = (bytes: Uint8Array) => {
    if (!pcm || !onPcm) return;
    const all = carry.length ? concatBytes([carry, bytes]) : bytes;
    const cut = all.length - (all.length % (2 * pcm.channels));
    if (cut) onPcm(all.slice(0, cut), pcm);
    carry = all.slice(cut);
  };
  for (;;) {
    let r: ReadableStreamReadResult<Uint8Array>;
    try {
      r = await reader.read();
    } catch (e) {
      if ((e as Error).name === "AbortError" || signal?.aborted) throw e;
      throw new SpeechError("朗讀服務的聲音傳到一半中斷了");
    }
    // 停止了（取消接收後 read 會回傳「結束」）：不是收完
    if (signal?.aborted) throw new DOMException("已停止", "AbortError");
    // 收到的每一塊都再確認設定與同意（換成系統語音、撤回同意之後收到的不播，也不再收；複查）
    if (!stillAllowed()) {
      void reader.cancel().catch(() => undefined);
      throw new SpeechError(SETTINGS_CHANGED);
    }
    if (r.value?.length) {
      parts.push(r.value);
      size += r.value.length;
      if (pcm !== undefined) feed(r.value);
    }
    if (pcm === undefined && size) {
      const head = concatBytes(parts).subarray(0, 12);
      // 說是 PCM、開頭也不像檔頭：馬上交；開頭像檔頭（標成 PCM 的 WAV 被拆開送）就等到 12 個位元組再判斷（第二輪複查：原本先當成 PCM 播、收完又當成檔案播）
      if (size >= 12 || r.done || (declaredPcm && !maybeHeader(head))) {
        pcm = encodedTypeOf(head, contentType) ? null : pcmFormat(contentType, sampleRate);
        feed(concatBytes(parts));
      }
    }
    if (r.done) break;
  }
  if (!size) throw new SpeechError("朗讀服務沒有回傳聲音");
  const all = concatBytes(parts);
  // 照收的時候判斷的格式回傳：邊收邊交出去的 PCM 不會又被當成檔案再播一次
  if (pcm) return { kind: "pcm", data: all.subarray(0, all.length - (all.length % (2 * pcm.channels))), ...pcm };
  return speechAudio(all, contentType, sampleRate);
}

/** API 朗讀一段文字 → 可以播的音訊（設定頁的試聽用；整段收完） */
export async function httpSpeech(cfg: SpeechApiConfig, text: string, opts: { signal?: AbortSignal; allowed?: () => boolean } = {}): Promise<Blob> {
  return audioBlob(await fetchSpeech(cfg, text, opts));
}

/**
 * 模型有語速功能（OpenRouter 的模型資料寫的）：寫了範圍時是範圍（例如 ElevenLabs 0.7～1.2）；有語速、但沒寫範圍時 {}
 * （另一個 AI 複查 P2：OpenRouter 沒寫語速時照測試時的語速，所以「有語速」要和「不知道」分開記）
 */
export type SpeedRange = { min?: number; max?: number };

/** 是不是 OpenRouter（模型資料寫了每個朗讀模型支援的參數） */
export const isOpenRouter = (baseUrl: string): boolean => /openrouter\.ai/i.test(baseUrl);

/**
 * 朗讀模型的資料（設定頁的聲音清單、測試用）：
 * - OpenRouter 讀 /audio/speech/models/{模型}：聲音在 output_modalities[].supported_parameters.voice.values（2026-11-28 subagent 實查：
 *   回傳的就是模型本身，外面沒有 data；原本讀的 supported_voices 已經沒有，聲音清單一直是空的）；舊的 supported_voices 照樣認。
 *   語速：supported_parameters 有 speed 而且寫了範圍（type range）時是它的範圍；有 speed 但沒寫範圍時 {}（有語速功能，照設定送）；
 *   有寫支援的參數、但沒有 speed 時 null（這個模型沒有語速功能，例如預設的 Gemini 朗讀）；沒寫支援的參數時 undefined（不知道）
 * - 其他服務讀 /audio/voices；語速 undefined（不知道，照設定送）
 */
export async function speechModelInfo(baseUrl: string, model: string, apiKey?: string, signal?: AbortSignal): Promise<{ voices: string[]; speed?: SpeedRange | null }> {
  const base = baseUrl.replace(/\/+$/, "");
  const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined;
  const openrouter = isOpenRouter(base);
  const res = await fetch(openrouter ? `${base}/audio/speech/models/${model.split("/").map(encodeURIComponent).join("/")}` : `${base}/audio/voices`, { headers, redirect: "error", signal });
  if (!res.ok) throw new Error(`服務回應 ${res.status}`);
  const json = (await res.json()) as Record<string, unknown>;
  const data = (json.data && !Array.isArray(json.data) ? json.data : json) as Record<string, unknown>;
  const outputs = Array.isArray(data.output_modalities) ? (data.output_modalities as Array<Record<string, unknown> | null>) : [];
  const params = outputs.map((o) => o?.supported_parameters).find((p): p is Record<string, unknown> => !!p && typeof p === "object");
  const listed = (params?.voice as { values?: unknown } | undefined)?.values;
  const raw = (Array.isArray(listed) ? listed : (data.supported_voices ?? data.voices ?? json.voices ?? (Array.isArray(json.data) ? json.data : []))) as unknown[];
  const voices = (Array.isArray(raw) ? raw : []).map((v) => (typeof v === "string" ? v : String((v as Record<string, unknown>)?.id ?? (v as Record<string, unknown>)?.name ?? (v as Record<string, unknown>)?.voice_id ?? ""))).filter(Boolean);
  if (!openrouter || !params) return { voices };
  const sp = params.speed as { min?: unknown; max?: unknown } | undefined;
  if (!sp || typeof sp !== "object") return { voices, speed: null };
  // 有 speed、但沒寫範圍（例如 type unknown，像 instructions 那樣）：支援，照設定送
  const ok = typeof sp.min === "number" && typeof sp.max === "number" && Number.isFinite(sp.min) && Number.isFinite(sp.max) && sp.min > 0 && sp.min <= sp.max;
  return { voices, speed: ok ? { min: sp.min as number, max: sp.max as number } : {} };
}

/** 朗讀服務的聲音清單（設定頁用）：見 speechModelInfo */
export async function listSpeechVoices(baseUrl: string, model: string, apiKey?: string): Promise<string[]> {
  return (await speechModelInfo(baseUrl, model, apiKey)).voices;
}

/**
 * 實際送的語速（2026-11-28 subagent P2）：模型資料寫了範圍就限制在範圍內；寫了支援的參數、但沒有語速（null）時 1×（不送，
 * 預設的 Gemini 朗讀送了也會被忽略，不能讓 AI 以為變快了）；有語速、沒寫範圍（{}）和不知道（undefined）照設定。
 * OpenRouter 不知道時，測試之後照測試時的語速（見 ttsTest.ts 的 ttsApiSpeed）
 */
export function speedFor(rate: number, range: SpeedRange | null | undefined): number {
  if (range === null) return 1;
  return range ? Math.min(range.max ?? rate, Math.max(range.min ?? rate, rate)) : rate;
}

/**
 * 朗讀服務的模型清單（設定頁用，2026-11-26 使用者）：OpenRouter 讀朗讀模型的清單（/audio/speech/models，只列朗讀的模型；
 * /models 有幾百個聊天模型）；其他服務讀 /models（自己架的 Qwen3-TTS 也有）
 */
export async function listSpeechModels(baseUrl: string, apiKey?: string): Promise<string[]> {
  const base = baseUrl.replace(/\/+$/, "");
  const openrouter = isOpenRouter(base);
  const res = await fetch(openrouter ? `${base}/audio/speech/models` : `${base}/models`, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined, redirect: "error" });
  if (!res.ok) throw new Error(`服務回應 ${res.status}`);
  const json = (await res.json()) as { data?: unknown };
  return (Array.isArray(json.data) ? json.data : []).map((m) => String((m as Record<string, unknown> | null)?.id ?? "")).filter(Boolean);
}

/** 系統語音：照名字找；沒有指定（或找不到）時挑中文（台灣）的，微軟的線上自然語音優先 */
export function pickSystemVoice(voices: SpeechSynthesisVoice[], name: string): SpeechSynthesisVoice | null {
  if (name) {
    const v = voices.find((x) => x.name === name);
    if (v) return v;
  }
  const lang = (v: SpeechSynthesisVoice) => v.lang.replace("_", "-").toLowerCase();
  const natural = (v: SpeechSynthesisVoice) => /natural|online/i.test(v.name);
  const tw = voices.filter((v) => lang(v) === "zh-tw");
  const zh = voices.filter((v) => lang(v).startsWith("zh") || lang(v).startsWith("cmn"));
  return tw.find(natural) ?? tw[0] ?? zh.find(natural) ?? zh[0] ?? null;
}

/** 系統語音清單（中文在前）；還沒載入時等 voiceschanged，最多等 2 秒 */
export async function systemVoices(): Promise<SpeechSynthesisVoice[]> {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return [];
  const now = window.speechSynthesis.getVoices();
  const list = now.length
    ? now
    : await new Promise<SpeechSynthesisVoice[]>((resolve) => {
        const done = () => resolve(window.speechSynthesis.getVoices());
        window.speechSynthesis.addEventListener("voiceschanged", done, { once: true });
        setTimeout(done, 2000);
      });
  const zh = (v: SpeechSynthesisVoice) => /^(zh|cmn)/i.test(v.lang);
  return [...list.filter(zh), ...list.filter((v) => !zh(v))];
}
