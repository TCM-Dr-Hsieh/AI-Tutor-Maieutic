// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * API 金鑰的存放（SPEC §16.2）：
 * - 桌面版：Windows 認證管理員（Rust 的 secret_* 指令），不寫進設定、不同步。
 * - 瀏覽器開發模式：照舊存在 localStorage 的設定裡（只限開發）。
 *
 * 金鑰跟著網址（2026-11-26 複查 P2）：存進認證管理員時連它屬於哪個網址一起存（{ url, key }），讀回來時網址和設定裡的
 * 對不上就不用。儲存設定時新網址先寫進設定、舊金鑰之後才刪；刪除失敗時，下次開 App 不會把舊金鑰配到新網址。
 */
import { loadSettings, saveSettings, SETTINGS_KEY, type Settings } from "./settings";

/** 每個金鑰在認證管理員裡的名稱、設定裡的欄位、屬於哪個網址欄；label：存失敗時的說明 */
export const KEY_PAIRS = [
  { name: "api-key", key: "apiKey", url: "baseUrl", label: "" },
  { name: "embedding-key", key: "semanticKey", url: "semanticUrl", label: "向量服務的" },
  { name: "rerank-key", key: "rerankKey", url: "rerankUrl", label: "Rerank 服務的" },
  { name: "asr-key", key: "asrKey", url: "asrUrl", label: "語音辨識服務的" },
  { name: "proof-key", key: "proofKey", url: "proofUrl", label: "校稿服務的" },
  { name: "tts-key", key: "ttsKey", url: "ttsUrl", label: "朗讀服務的" },
  { name: "image-key", key: "imageKey", url: "imageUrl", label: "產圖服務的" },
] as const;
export type KeyPair = (typeof KEY_PAIRS)[number];

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function invoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

/** 比對網址：去掉前後空白與結尾的斜線 */
const normUrl = (u: string | undefined) => (u ?? "").trim().replace(/\/+$/, "");

/** 認證管理員裡存的值：金鑰與它屬於的網址 */
export function packSecret(key: string, url: string): string {
  return JSON.stringify({ url: normUrl(url), key });
}

/**
 * 認證管理員裡的值 → 這個網址能用的金鑰：網址對不上時是空的。
 * 舊版存的只有金鑰本身（不是 { url, key }）：照舊用（存下一次設定時就會換成新的格式）
 */
export function unpackSecret(raw: string, url: string): string {
  try {
    const v = JSON.parse(raw) as unknown;
    if (v && typeof v === "object" && typeof (v as { key?: unknown }).key === "string") {
      const saved = v as { key: string; url?: unknown };
      return typeof saved.url === "string" && saved.url === normUrl(url) ? saved.key : "";
    }
  } catch {
    /* 舊版：只有金鑰 */
  }
  return raw;
}

/** 存一個金鑰（空字串＝刪除），連它屬於的網址一起存。 */
export async function storeKey(pair: KeyPair, s: Settings): Promise<void> {
  if (!isTauri()) return; // 瀏覽器：由 saveSettings 一起存
  const key = s[pair.key] ?? "";
  if (key) await invoke("secret_set", { name: pair.name, value: packSecret(key, s[pair.url] ?? "") });
  else await invoke("secret_delete", { name: pair.name });
}

/** 儲存設定時要重新存的金鑰：金鑰或它的網址改了（網址改了、金鑰沒變也要重存，才會跟新網址配對） */
export function keysToStore(before: Settings, after: Settings): KeyPair[] {
  return KEY_PAIRS.filter((p) => (after[p.key] ?? "") !== (before[p.key] ?? "") || normUrl(after[p.url]) !== normUrl(before[p.url]));
}

/**
 * 啟動時讀設定：桌面版從認證管理員讀金鑰（網址對不上的不用）。
 * 舊版存在 localStorage 的金鑰搬進認證管理員，然後從 localStorage 移除。
 */
export async function loadSettingsWithKey(): Promise<Settings> {
  const s = loadSettings();
  if (!isTauri()) return s;
  if (KEY_PAIRS.some((p) => s[p.key])) {
    for (const p of KEY_PAIRS) if (s[p.key]) await storeKey(p, s);
    saveSettings(s); // 桌面版的 saveSettings 不會寫入金鑰
  }
  const out = { ...s };
  for (const p of KEY_PAIRS) {
    // 上面的 AI 服務的金鑰讀不到時照舊報錯；其他的讀不到當成沒有
    const raw = p.name === "api-key" ? await invoke<string | null>("secret_get", { name: p.name }) : await invoke<string | null>("secret_get", { name: p.name }).catch(() => null);
    out[p.key] = raw ? unpackSecret(raw, s[p.url] ?? "") : "";
  }
  return out;
}

/** 設定裡有沒有殘留的金鑰（測試用）。 */
export function storedSettingsHaveKey(): boolean {
  try {
    return !!(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") as Partial<Settings>).apiKey;
  } catch {
    return false;
  }
}
