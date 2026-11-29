// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 語音辨識、LLM 校稿、朗讀、對齊服務的「目前設定」（SPEC §12.6；比照 LLM Rerank 的 session/indexJobs.ts）。
 *
 * App 在設定改變時呼叫 setCurrentVoice：送資料的對象改了，就換一個版本，中止舊版本送到一半的請求；
 * 送出前（含逾時重送）、拿到結果後都再確認版本沒變，結果才採用。
 * 撤回後用同樣的設定再同意，是新的版本：撤回前開始的請求不會因此又有效。
 *
 * - 語音辨識：用上面的 AI 服務時記「哪個模型」（網址、金鑰、同意由 connect 的 guard 管）；另外的服務記網址、模型、金鑰，
 *   而且要有同意。兩者互換也算改了（第一輪複查：換服務後原服務的結果還會被採用、逾時還會重送給原服務）。
 * - 校稿：網址、模型、金鑰，而且要開啟、有同意。
 * - 朗讀（API）：服務、模型、聲音、語氣、語速；用上面的 AI 服務時也記主 API 的網址、金鑰與同意。換成系統語音也算改了
 *   （第二輪複查：撤回同意又重新同意、切到系統語音又切回，舊的朗讀原本會又繼續送）。
 * - 對齊（動畫旁白的逐字時間）：網址、模型，而且要有同意（動畫旁白第一次複查：撤回同意後，合成到一半的旁白還會送）。
 */
import { alignConfig, asrCustomConfig, asrModel, hasAiConsent, proofConfig, ttsFreeBlocked, ttsUsesAiService, voiceServiceConsented, type Settings } from "../lib/settings";
import { ttsApiSpeed } from "../lib/ttsTest";
import type { VoiceServiceConfig } from "../agent/voiceServices";

type Kind = "asr" | "proof" | "tts" | "align";

const serviceOf = (cfg: VoiceServiceConfig) => `${cfg.baseUrl.trim().replace(/\/+$/, "")}|${cfg.model.trim()}|${cfg.apiKey ?? ""}`;

/**
 * 語音辨識送資料的對象；另外的服務沒有同意時 null。
 * 用上面的 AI 服務時也記主 API 的網址、金鑰（第二輪複查：辨識中換了主 API，舊錄音不能重送到新網址）
 * 與同意（第三輪複查：撤回同意時立刻中止送到一半的請求，不等 20 秒逾時）。撤回又同意也是新的版本
 */
export function asrTarget(s: Settings): string | null {
  const cfg = asrCustomConfig(s);
  if (cfg) return voiceServiceConsented(cfg.baseUrl, s.asrConsentUrl) ? `custom|${serviceOf(cfg)}` : null;
  return `ai|${serviceOf({ baseUrl: s.baseUrl ?? "", model: asrModel(s), apiKey: s.apiKey || undefined })}|${hasAiConsent(s) ? "同意" : "沒有同意"}`;
}

/** 校稿送資料的對象；沒有開啟、沒有填好或沒有同意時 null */
export function proofTarget(s: Settings): string | null {
  const cfg = proofConfig(s);
  return cfg && voiceServiceConsented(cfg.baseUrl, s.proofConsentUrl) ? serviceOf(cfg) : null;
}

/**
 * 朗讀（API）送資料的對象；系統語音、另外的服務沒有同意、免費模式用上面的 AI 服務（SPEC §16.3）時 null：
 * 唸到一半換成免費模式並儲存，送到一半的請求立刻中止、之後的段落不送（2026-11-25 審查）
 */
export function ttsTarget(s: Settings): string | null {
  if (s.ttsService !== "api" || ttsFreeBlocked(s)) return null;
  // 語速也算：唸到一半改了語速，送到一半的停下，唸過的快取（照這個對象記）也要重新產生（2026-11-28）
  const voice = [s.ttsModel.trim(), s.ttsVoice.trim(), s.ttsInstructions.trim(), ttsApiSpeed(s)];
  if (ttsUsesAiService(s)) return JSON.stringify(["ai", s.baseUrl ?? "", s.apiKey ?? "", hasAiConsent(s), ...voice]);
  const url = s.ttsUrl.trim();
  return voiceServiceConsented(url, s.ttsConsentUrl) ? JSON.stringify(["custom", url, s.ttsKey ?? "", ...voice]) : null;
}

/** 對齊服務（動畫旁白的逐字時間，SPEC §11.6）送資料的對象；沒有設定、沒有同意時 null */
export function alignTarget(s: Settings): string | null {
  const cfg = alignConfig(s);
  return cfg && voiceServiceConsented(cfg.baseUrl, s.alignConsentUrl) ? serviceOf(cfg) : null;
}

interface Slot {
  /** 目前的對象；undefined = App 還沒設定（測試、腳本：不限制），null = 不能送 */
  current: string | null | undefined;
  version: number;
  stop: AbortController;
}

const slots: Record<Kind, Slot> = {
  asr: { current: undefined, version: 0, stop: new AbortController() },
  proof: { current: undefined, version: 0, stop: new AbortController() },
  tts: { current: undefined, version: 0, stop: new AbortController() },
  align: { current: undefined, version: 0, stop: new AbortController() },
};
let latest: Settings | undefined;

/** App 在設定改變時呼叫（undefined：不限制，測試用） */
export function setCurrentVoice(s: Settings | undefined): void {
  latest = s;
  const next: Record<Kind, string | null | undefined> = s ? { asr: asrTarget(s), proof: proofTarget(s), tts: ttsTarget(s), align: alignTarget(s) } : { asr: undefined, proof: undefined, tts: undefined, align: undefined };
  for (const kind of ["asr", "proof", "tts", "align"] as const) {
    const slot = slots[kind];
    if (next[kind] !== slot.current) {
      slot.version++;
      slot.stop.abort();
      slot.stop = new AbortController();
    }
    slot.current = next[kind];
  }
}

/** App 目前的設定；App 還沒設定時 undefined（測試、腳本） */
export function currentVoiceSettings(): Settings | undefined {
  return latest;
}

/**
 * 用這個對象（asrTarget／proofTarget／ttsTarget 算出來的）送請求：allowed() 在送出前、拿到結果後確認版本沒變、對象還是同一個；
 * signal 在對象改變（換服務、換模型、撤回同意）時中止送到一半的請求
 */
export function voiceGuard(kind: Kind, target: string): { allowed: () => boolean; signal: AbortSignal } {
  const slot = slots[kind];
  const born = slot.version;
  return { allowed: () => slot.version === born && (slot.current === undefined || slot.current === target), signal: slot.stop.signal };
}
