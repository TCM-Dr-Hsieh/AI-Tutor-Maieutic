/**
 * API 金鑰的存放（SPEC §16.2）：
 * - 桌面版：Windows 認證管理員（Rust 的 secret_* 指令），不寫進設定、不同步。
 * - 瀏覽器開發模式：照舊存在 localStorage 的設定裡（只限開發）。
 */
import { loadSettings, saveSettings, SETTINGS_KEY, type Settings } from "./settings";

const NAME = "api-key";
/** 語意搜尋的向量服務金鑰（選填） */
const EMBEDDING_NAME = "embedding-key";
/** LLM Rerank 服務的金鑰（選填） */
const RERANK_NAME = "rerank-key";
/** 自訂語音辨識服務、LLM 校稿服務的金鑰（選填） */
const ASR_NAME = "asr-key";
const PROOF_NAME = "proof-key";
/** 朗讀服務的金鑰（選填） */
const TTS_NAME = "tts-key";

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function invoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

/** 存金鑰（空字串＝刪除）。 */
export async function storeApiKey(key: string, name = NAME): Promise<void> {
  if (!isTauri()) return; // 瀏覽器：由 saveSettings 一起存
  if (key) await invoke("secret_set", { name, value: key });
  else await invoke("secret_delete", { name });
}

/** 存向量服務的金鑰（空字串＝刪除）。 */
export function storeEmbeddingKey(key: string): Promise<void> {
  return storeApiKey(key, EMBEDDING_NAME);
}

/** 存 Rerank 服務的金鑰（空字串＝刪除）。 */
export function storeRerankKey(key: string): Promise<void> {
  return storeApiKey(key, RERANK_NAME);
}

/** 存自訂語音辨識服務的金鑰（空字串＝刪除）。 */
export function storeAsrKey(key: string): Promise<void> {
  return storeApiKey(key, ASR_NAME);
}

/** 存朗讀服務的金鑰（空字串＝刪除）。 */
export function storeTtsKey(key: string): Promise<void> {
  return storeApiKey(key, TTS_NAME);
}

/** 存校稿服務的金鑰（空字串＝刪除）。 */
export function storeProofKey(key: string): Promise<void> {
  return storeApiKey(key, PROOF_NAME);
}

/**
 * 啟動時讀設定：桌面版從認證管理員讀金鑰。
 * 舊版存在 localStorage 的金鑰搬進認證管理員，然後從 localStorage 移除。
 */
export async function loadSettingsWithKey(): Promise<Settings> {
  const s = loadSettings();
  if (!isTauri()) return s;
  if (s.apiKey || s.semanticKey || s.rerankKey || s.asrKey || s.proofKey || s.ttsKey) {
    if (s.apiKey) await storeApiKey(s.apiKey);
    if (s.semanticKey) await storeEmbeddingKey(s.semanticKey);
    if (s.rerankKey) await storeRerankKey(s.rerankKey);
    if (s.asrKey) await storeAsrKey(s.asrKey);
    if (s.proofKey) await storeProofKey(s.proofKey);
    if (s.ttsKey) await storeTtsKey(s.ttsKey);
    saveSettings(s); // 桌面版的 saveSettings 不會寫入金鑰
  }
  const key = (await invoke<string | null>("secret_get", { name: NAME })) ?? "";
  const optional = async (name: string) => (await invoke<string | null>("secret_get", { name }).catch(() => null)) ?? "";
  const embeddingKey = await optional(EMBEDDING_NAME);
  const rerankKey = await optional(RERANK_NAME);
  const asrKey = await optional(ASR_NAME);
  const proofKey = await optional(PROOF_NAME);
  const ttsKey = await optional(TTS_NAME);
  return { ...s, apiKey: key, semanticKey: embeddingKey, rerankKey, asrKey, proofKey, ttsKey };
}

/** 設定裡有沒有殘留的金鑰（測試用）。 */
export function storedSettingsHaveKey(): boolean {
  try {
    return !!(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") as Partial<Settings>).apiKey;
  } catch {
    return false;
  }
}
