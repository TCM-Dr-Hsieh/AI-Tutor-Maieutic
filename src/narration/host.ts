// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 動畫旁白接到 App（SPEC §11.6）：這一刷的 voice/、照目前的設定決定用哪些服務、清掉沒有圖用到的聲音。
 * AI 畫動畫（draw_figure）與白板的「🔄 配音」都用這裡。
 */
import { alignTarget, asrTarget, currentVoiceSettings, ttsTarget, voiceGuard } from "../attach/voiceGuard";
import { readFigureMeta, wrapFigure } from "../figure/svgFile";
import { alignConfig, asrCustomConfig, hasAiConsent, ttsCastVoices, ttsFreeBlocked, ttsRate, ttsUsesAiService, voiceServiceConsented, type Settings } from "../lib/settings";
import { currentCps, parseTtsTest, TTS_FREE_MODE, TTS_NOT_TESTED, ttsApiSpeed, ttsEndpoint, ttsReady } from "../lib/ttsTest";
import { isLocalUrl } from "../agent/semantic";
import type { FileStore } from "../storage/fs";
import { figureNarration, type WhiteboardNarration } from "./control";
import { assignVoices, type NarrationLine } from "./spec";
import { loadLine, prepareNarration, wavName, wordsName, type NarrationAudioMeta, type PrepareOptions, type PrepareResult, type VoiceStore } from "./synth";

/** 這一刷資料夾裡的 voice/ */
export function fileVoiceStore(store: FileStore, dir: string): VoiceStore {
  const path = (name: string) => `${dir}/voice/${name}`;
  return {
    read: async (name) => ((await store.exists(path(name))) ? store.readBytes(path(name)) : null),
    write: (name, data) => store.writeBytes(path(name), data),
    list: async () => (await store.list(`${dir}/voice`)).filter((e) => e.kind === "file").map((e) => e.name),
    remove: (name) => store.remove(path(name)),
  };
}

/** 用上面的 AI 服務朗讀時：這一輪連上的網址與金鑰（還在進行中才算） */
export interface AiServiceLink {
  baseUrl: string;
  apiKey?: string;
  active(): boolean;
}

/** 這一輪連上的 AI 服務（LlmConfig）→ 朗讀用的連結：停止了、撤回同意、換了網址或金鑰就不再有效 */
export function llmLink(llm: { baseUrl: string; apiKey?: string; signal?: AbortSignal; guard?: () => void }): AiServiceLink {
  return {
    baseUrl: llm.baseUrl,
    apiKey: llm.apiKey || undefined,
    active: () => {
      try {
        if (llm.signal?.aborted) return false;
        llm.guard?.();
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** 照目前的設定：朗讀 API（還沒測試、沒有同意時不送，說明原因）、對齊服務、另外的語音辨識服務（有同意才送） */
export function narrationServices(s: Settings, ai?: AiServiceLink): Pick<PrepareOptions, "speech" | "speechBlocked" | "align" | "asr" | "alignGuard" | "asrGuard"> & { signal?: AbortSignal } {
  const align = alignConfig(s);
  const asr = asrCustomConfig(s);
  const alignOk = align && voiceServiceConsented(align.baseUrl, s.alignConsentUrl) ? align : null;
  const asrOk = asr && voiceServiceConsented(asr.baseUrl, s.asrConsentUrl) ? asr : null;
  // 對齊、語音辨識也用版本記：合成到一半撤回同意、換了服務時，送到一半的請求立刻中止、之後的句子不送（第一次複查 P1）
  const alignT = alignOk ? alignTarget(s) : null;
  const asrT = asrOk ? asrTarget(s) : null;
  const services = {
    align: alignOk,
    asr: asrOk,
    ...(alignT ? { alignGuard: voiceGuard("align", alignT) } : {}),
    ...(asrT ? { asrGuard: voiceGuard("asr", asrT) } : {}),
  };
  if (s.ttsService !== "api") return { speech: null, ...services };
  // 免費模式、用上面的 AI 服務：停用（記成還沒配音、用系統語音唸；SPEC §16.3）
  if (ttsFreeBlocked(s)) return { speech: null, speechBlocked: TTS_FREE_MODE, ...services };
  if (!ttsReady(s)) return { speech: null, speechBlocked: TTS_NOT_TESTED, ...services };
  const e = ttsEndpoint(s);
  const target = ttsTarget(s);
  if (e.aiService && (!ai || !hasAiConsent(s))) return { speech: null, speechBlocked: "朗讀 API 用上面的 AI 服務，要先同意使用 AI 服務", ...services };
  if (!target) return { speech: null, speechBlocked: "朗讀服務不是本機的服務：請先到「設定」→「🎤 語音與影片」同意把要朗讀的文字送到這個網址", ...services };
  // 設定改了（換服務、聲音、撤回同意）：送到一半的請求立刻中止、之後的不送（和訊息朗讀同一套版本）
  const guard = voiceGuard("tts", target);
  const allowed = () => guard.allowed() && (!e.aiService || !!ai?.active());
  const base = e.aiService ? { baseUrl: ai!.baseUrl, apiKey: ai!.apiKey } : { baseUrl: e.baseUrl, apiKey: e.apiKey };
  return { speech: { ...base, model: s.ttsModel.trim(), instructions: s.ttsInstructions, speed: ttsApiSpeed(s), allowed }, ...services, signal: guard.signal };
}

/** 圖檔用到的旁白聲音（雜湊） */
export function figureVoiceKeys(svg: string | undefined): string[] {
  const n = svg ? (readFigureMeta(svg) as { narration?: { lines?: Array<{ key?: string | null }> } } | null)?.narration : undefined;
  return (n?.lines ?? []).map((l) => l.key).filter((k): k is string => typeof k === "string");
}

/**
 * 正在準備、還沒存進圖檔的聲音（資料夾 → 雜湊 → 幾次在用）：清檔時不能清（第二次複查 P2：同時補兩張圖的配音，
 * 先做完的那張清檔時清掉了另一張剛存、還沒寫進圖檔的聲音）。存好圖之後呼叫 release 才放開
 */
const busy = new Map<string, Map<string, number>>();
function holdKey(dir: string, key: string): void {
  const m = busy.get(dir) ?? new Map<string, number>();
  m.set(key, (m.get(key) ?? 0) + 1);
  busy.set(dir, m);
}
function releaseKey(dir: string, key: string): void {
  const m = busy.get(dir);
  const n = (m?.get(key) ?? 0) - 1;
  if (!m) return;
  if (n > 0) m.set(key, n);
  else m.delete(key);
  if (!m.size) busy.delete(dir);
}
/** 這個資料夾裡正在用的聲音（測試用） */
export const busyVoiceKeys = (dir: string): string[] => [...(busy.get(dir)?.keys() ?? [])];
const isBusy = (dir: string, key: string) => !!busy.get(dir)?.has(key);

/**
 * 正在刪的聲音（資料夾 → 雜湊 → 刪完）：要讀、寫同一段的先等刪完（第四次複查 P2：已經開始刪的，
 * 別的圖這時照用還讀得到、存好圖之後才被刪掉）
 */
const deleting = new Map<string, Map<string, Promise<void>>>();
const deletingDone = (dir: string, key: string): Promise<void> => deleting.get(dir)?.get(key) ?? Promise.resolve();
/** 每一段的「刪除中」等**所有**正在刪它的清檔都刪完（第五次複查 P2：兩次清檔刪同一段，較快的那次刪完就清掉標記，別的圖重產之後被較慢的那次刪掉） */
function markDeleting(dir: string, key: string, done: Promise<void>): void {
  const m = deleting.get(dir) ?? new Map<string, Promise<void>>();
  const before = m.get(key);
  const all = before ? Promise.all([before, done]).then(() => undefined) : done;
  m.set(key, all);
  deleting.set(dir, m);
  void all.then(() => {
    if (m.get(key) !== all) return;
    m.delete(key);
    if (!m.size && deleting.get(dir) === m) deleting.delete(dir);
  });
}

/**
 * 同一段聲音同一時間只讓一個讀、產生、寫入（資料夾 → 雜湊 → 排在最後的）：兩張圖同時配同一句時，後到的等先到的產好、照用
 * （第五次複查 P2：原本各產生一次，存下 A 批的聲音配 B 批的逐字時間）
 */
const producing = new Map<string, Map<string, Promise<void>>>();
function exclusive<T>(dir: string, key: string, run: () => Promise<T>): Promise<T> {
  const m = producing.get(dir) ?? new Map<string, Promise<void>>();
  producing.set(dir, m);
  const result = (m.get(key) ?? Promise.resolve()).then(run);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  m.set(key, tail);
  void tail.then(() => {
    if (m.get(key) !== tail) return;
    m.delete(key);
    if (!m.size && producing.get(dir) === m) producing.delete(dir);
  });
  return result;
}

/**
 * 清掉 voice/ 裡沒有任何圖用到、也不在準備中的聲音（keep：這次新存的）。一段（.wav、.json）一起刪。
 * 刪之前**當下**再看一次：準備中（isBusy）、圖檔有沒有用到（figures 是函式時每次重讀）——
 * 第三次複查 P2：原本列檔之前就決定好名單，列檔期間別的圖才存的聲音、才存好的圖都沒算到，照舊名單刪掉。
 * 決定要刪的同一刻告訴 removing（記成刪除中），中間沒有 await：別的圖要用這一段時，不是先記成準備中（這裡就不刪），就是等這裡刪完
 */
export async function collectVoiceGarbage(
  vs: VoiceStore,
  figures: Iterable<string> | (() => Iterable<string>),
  keep: Array<string | null> = [],
  isBusy: (key: string) => boolean = () => false,
  removing: (key: string, done: Promise<void>) => void = () => {},
): Promise<void> {
  const kept = new Set(keep.filter((k): k is string => !!k));
  const usedNow = (key: string) => {
    for (const svg of typeof figures === "function" ? figures() : figures) if (figureVoiceKeys(svg).includes(key)) return true;
    return false;
  };
  const byKey = new Map<string, string[]>();
  for (const name of await vs.list().catch(() => [] as string[])) {
    const key = name.replace(/\.(wav|json)$/, "");
    if (name === wavName(key) || name === wordsName(key)) byKey.set(key, [...(byKey.get(key) ?? []), name]);
  }
  for (const [key, names] of byKey) {
    if (kept.has(key) || isBusy(key) || usedNow(key)) continue;
    const done = (async () => {
      for (const name of names) await vs.remove(name).catch(() => undefined);
    })();
    removing(key, done);
    await done;
  }
}

/**
 * 白板用的旁白（SPEC §11.6）：讀這一刷 voice/ 的聲音；「🔄 配音」補上還沒配音的句子（存好的直接用），改寫圖檔的 metadata。
 * 用上面的 AI 服務朗讀時先連上（同意視窗）
 */
export function whiteboardNarration(o: {
  store: FileStore;
  dir: string;
  settings(): Settings;
  figures(): Record<string, string>;
  saveFigure(path: string, svg: string): void;
  /** AI 正在使用白板時不補 */
  locked(): boolean;
  connect?(signal: AbortSignal): Promise<{ baseUrl: string; apiKey?: string; signal?: AbortSignal; guard?: () => void }>;
}): WhiteboardNarration {
  const vs = fileVoiceStore(o.store, o.dir);
  return {
    load: (key) => loadLine(vs, key),
    // 讀得出來才算配好（第四次複查 P3：原本只看檔案在不在，壞掉的檔案播放器讀不到、控制列卻說沒有缺）
    missing: async (keys) => {
      const out: string[] = [];
      for (const k of keys) if (!(await loadLine(vs, k))) out.push(k);
      return out;
    },
    settings: () => currentVoiceSettings() ?? o.settings(),
    redub: async (path) => {
      if (o.locked()) return "AI 正在使用白板，等一下再試。";
      const svg = o.figures()[path];
      const n = figureNarration(svg);
      const meta = svg ? readFigureMeta(svg) : null;
      if (!n || !meta) return "這張圖沒有旁白。";
      const s = currentVoiceSettings() ?? o.settings();
      // 免費模式不能配音：先說明，不跳 AI 服務的同意視窗
      if (ttsFreeBlocked(s)) return TTS_FREE_MODE;
      let ai: AiServiceLink | undefined;
      if (s.ttsService === "api" && ttsUsesAiService(s)) {
        if (!o.connect) return "朗讀 API 用上面的 AI 服務，這裡連不上。";
        ai = llmLink(await o.connect(new AbortController().signal));
      }
      // 現在的設定不能配音（系統語音、還沒測試、沒有同意）：不動圖檔、說明原因（第一次複查 P2：原本會清掉配好的、還說「配好了」）
      const services = narrationServices(s, ai);
      if (!services.speech) return s.ttsService !== "api" ? "朗讀設定是系統語音，不能配音；要配音請到「設定」改用朗讀 API。" : (services.speechBlocked ?? "朗讀服務還不能用。");
      // 只補還沒配音的句子：配好的照用存好的（不管現在的聲音、服務）
      const r = await narrationAccess({ store: o.store, dir: o.dir, settings: o.settings, figures: o.figures, ai }).prepare(n.lines, n.cast, n.audio);
      // 存圖失敗、停止也解除「準備中」（第三次複查 P3）
      try {
        o.saveFigure(path, wrapFigure(svg!, { ...meta, narration: r.meta }));
      } finally {
        r.release?.();
      }
      const left = r.lines.filter((l) => l.status === "pending");
      return left.length ? `還有 ${left.length} 句沒有配音：${left[0].note ?? "朗讀服務連不上"}` : null;
    },
  };
}

/** 指引附上的即時狀態（SPEC §12.10）：朗讀用哪個服務、測試過沒有、可用的聲音與每秒幾字、逐字時間與念錯檢查用哪個服務 */
export function narrationStatus(s: Settings): string {
  const out: string[] = [];
  const cast = ttsCastVoices(s);
  if (s.ttsService !== "api") {
    const names = cast.map((v, i) => (v.voice ? `「${v.voice}」` : i === 0 ? "自動挑的中文聲音" : "")).filter(Boolean);
    out.push(`- 朗讀：系統語音（免費，播放時現唸，不存檔；時間照每秒約 ${Math.round(4.5 * ttsRate(s) * 10) / 10} 字估）。聲音：${names.join("、")}${cast.length < 2 ? "；只有一個聲音，對話時各角色用不同的音高" : ""}。cast 用這些名稱。`);
    return out.join("\n");
  }
  const e = ttsEndpoint(s);
  const test = parseTtsTest(s);
  const ready = ttsReady(s);
  const where = e.aiService ? "上面的 AI 服務（雲端，每次產生都要花錢）" : isLocalUrl(e.baseUrl) ? "這台電腦的朗讀服務（地端，不花錢；放不下、念錯時會自動多產一次）" : "另外的雲端朗讀服務（每次產生都要花錢）";
  const state = ttsFreeBlocked(s)
    ? "現在是免費模式，用上面的 AI 服務的朗讀 API 停用：旁白會先用系統語音（記成還沒配音），之後學生改用自己架的朗讀服務或付費模型，可以按「🔄 配音」補上。"
    : ready
      ? "已測試。"
      : "還沒測試（或改了設定沒重測）：旁白會先用系統語音，之後學生測試好可以按「🔄 配音」補上。";
  out.push(`- 朗讀：朗讀 API，${where}，模型 ${s.ttsModel.trim()}。${state}`);
  // 測試時量的每秒字數，照現在實際用的語速換算（改了語速不用重測；OpenRouter 還沒確認語速功能時照測試時的語速、不換算；2026-11-28）
  const rate = (v: string) => currentCps(test, v, s);
  out.push(
    `- 可用的聲音（cast 只能用這些）：${cast
      .map((v) => {
        const cps = ready ? rate(v.voice) : undefined;
        return `「${v.voice || "預設"}」${v.note ? `${v.note}` : ""}${cps ? `，每秒約 ${cps} 字` : ""}`;
      })
      .join("；")}${ready ? "" : "（每秒字數要測試後才知道，先照每秒 4 字估）"}。`,
  );
  const align = alignConfig(s);
  const asr = asrCustomConfig(s);
  const asrOk = !!asr && voiceServiceConsented(asr.baseUrl, s.asrConsentUrl);
  const alignOk = !!align && voiceServiceConsented(align.baseUrl, s.alignConsentUrl);
  const timing = !alignOk && !asrOk ? "沒有對齊、也沒有另外的語音辨識服務：只能整句對時間（照音量），關鍵詞的位置是估的" : alignOk && test?.timing === "align" ? "對齊服務（逐字時間最準）" : alignOk ? `對齊服務${test?.timingNote ? `（上次測試：${test.timingNote}）` : ""}，連不上時改用語音辨識服務` : "語音辨識服務";
  out.push(`- 逐字時間：${timing}。`);
  out.push(`- 念錯檢查：${asrOk ? "有（另外的語音辨識服務）" : "沒有（語音辨識用上面的 AI 服務要另外花錢，不檢查）"}。`);
  return out.join("\n");
}

export interface NarrationAccess {
  /** 準備一段旁白（合成、對齊、檢查、存檔），清掉沒有圖用到的聲音。keep：圖檔原本的聲音（🔄 配音：配好的照用） */
  prepare(lines: NarrationLine[], cast: Record<string, string>, keep?: NarrationAudioMeta): Promise<PrepareResult>;
  /** 指引附上的即時狀態 */
  status(): string;
}

export function narrationAccess(o: { store: FileStore; dir: string; settings(): Settings; figures(): Record<string, string>; signal?: AbortSignal; ai?: AiServiceLink }): NarrationAccess {
  return {
    async prepare(lines, cast, keep) {
      const s = currentVoiceSettings() ?? o.settings();
      const voices = assignVoices(lines, cast, ttsCastVoices(s));
      const services = narrationServices(s, o.ai);
      const mine: string[] = [];
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        for (const k of mine) releaseKey(o.dir, k);
      };
      // 讀、寫哪一段聲音，同一刻就記成「準備中」：別的圖清檔時不清（存好圖之後 release 才放開）；那一段正在被刪時，先等刪完再讀寫
      // （第四次複查 P2：原本照用的快取要等整張圖配完才記，等第二句時被別的圖清掉；已經開始刪的，照用時還讀得到、存好圖之後才被刪掉）
      const files = fileVoiceStore(o.store, o.dir);
      const touch = <T>(name: string, op: () => Promise<T>): Promise<T> => {
        const key = name.replace(/\.(wav|json)$/, "");
        if (!released && !mine.includes(key)) {
          mine.push(key);
          holdKey(o.dir, key);
        }
        return deletingDone(o.dir, key).then(op);
      };
      const vs: VoiceStore = {
        ...files,
        read: (name) => touch(name, () => files.read(name)),
        write: (name, data) => touch(name, () => files.write(name, data)),
      };
      const signal = AbortSignal.any([o.signal, services.signal].filter((x): x is AbortSignal => !!x));
      try {
        // 配好的句子（聲音檔都還在、讀得出來的）留著當時的聲音與音高順序；檔案不見、壞掉的照現在的設定分配聲音重產
        // （第三次複查 P3：原本照舊的聲音名稱重產，服務已經沒有那個聲音；第四次複查 P3：壞掉的也算）
        const kept = keep?.engine === "api" ? keep.lines : undefined;
        const keptOk = kept ? await Promise.all(kept.map(async (l) => !!l.key && !!(await loadLine(vs, l.key)))) : [];
        const r = await prepareNarration({
          ...services,
          lines,
          voices: lines.map((l, i) => (keptOk[i] ? { voice: kept![i].voice, slot: kept![i].slot } : (voices.get(l.speaker) ?? { voice: "", slot: 0 }))),
          keep: kept?.map((l, i) => (keptOk[i] ? l.key : null)),
          store: vs,
          signal,
          exclusive: (key, run) => exclusive(o.dir, key, run),
        });
        // 這次用到的（照用、存好的）都經過 vs 讀寫，已經記成準備中，直到圖存好
        await collectVoiceGarbage(files, () => Object.values(o.figures()), r.meta.lines.map((l) => l.key), (k) => isBusy(o.dir, k), (k, done) => markDeleting(o.dir, k, done));
        return { ...r, release };
      } catch (e) {
        // 停止、失敗：這次存的聲音不再算準備中（沒有圖用到的，之後清檔會清掉；第三次複查 P3）
        release();
        throw e;
      }
    },
    status: () => narrationStatus(currentVoiceSettings() ?? o.settings()),
  };
}
