// @vitest-environment jsdom
/**
 * 金鑰的存放（桌面版：Windows 認證管理員）與「金鑰跟著網址」（2026-11-26）：
 * - 產圖服務的金鑰（image-key）：不寫進設定；Rust 那邊要允許這個名稱。
 * - 存進認證管理員時連它屬於哪個網址一起存，讀回來時網址對不上就不用（複查 P2：儲存設定時新網址先寫進設定、
 *   舊金鑰之後才刪；刪除失敗時，重開 App 原本會把舊金鑰配到新網址）。
 * - 舊版存的只有金鑰本身：照舊用。舊版存在設定裡的搬進認證管理員（連網址）。
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
const invoke = vi.fn(async (cmd: string, args: { name: string; value?: string }) => {
  if (cmd === "secret_set") store.set(args.name, args.value!);
  if (cmd === "secret_delete") store.delete(args.name);
  if (cmd === "secret_get") return store.get(args.name) ?? null;
  return null;
});
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const { KEY_PAIRS, keysToStore, loadSettingsWithKey, packSecret, storeKey, unpackSecret } = await import("./secrets");
const { DEFAULT_SETTINGS, saveSettings, SETTINGS_KEY } = await import("./settings");
type Settings = import("./settings").Settings;

const A = "http://127.0.0.1:1234/v1";
const B = "http://127.0.0.1:9999/v1";
const pair = (name: string) => KEY_PAIRS.find((p) => p.name === name)!;

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  store.clear();
  localStorage.clear();
  invoke.mockClear();
});
afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe("產圖服務的金鑰", () => {
  it("桌面版：存設定時不寫產圖服務的金鑰；從認證管理員讀回；空字串＝刪除", async () => {
    const s: Settings = { ...DEFAULT_SETTINGS, imageUrl: A, imageKey: "secret-image-key" };
    saveSettings(s);
    expect(localStorage.getItem(SETTINGS_KEY)).not.toContain("secret-image-key");
    await storeKey(pair("image-key"), s);
    expect(JSON.parse(store.get("image-key")!)).toEqual({ url: A, key: "secret-image-key" });
    expect((await loadSettingsWithKey()).imageKey).toBe("secret-image-key");
    await storeKey(pair("image-key"), { ...s, imageKey: "" });
    expect(store.has("image-key")).toBe(false);
  });

  it("Rust 的認證管理員指令允許 image-key", () => {
    expect(readFileSync("src-tauri/src/secrets.rs", "utf8")).toMatch(/const ALLOWED: &\[&str\] = &\[[^\]]*"image-key"/);
  });
});

describe("金鑰跟著網址", () => {
  it("每個金鑰都對到自己的網址欄（7 個）", () => {
    expect(KEY_PAIRS.map((p) => [p.name, p.key, p.url])).toEqual([
      ["api-key", "apiKey", "baseUrl"],
      ["embedding-key", "semanticKey", "semanticUrl"],
      ["rerank-key", "rerankKey", "rerankUrl"],
      ["asr-key", "asrKey", "asrUrl"],
      ["proof-key", "proofKey", "proofUrl"],
      ["tts-key", "ttsKey", "ttsUrl"],
      ["image-key", "imageKey", "imageUrl"],
    ]);
  });

  it("複查 P2：換了網址、刪舊金鑰失敗（認證管理員裡還是舊網址的金鑰）→ 重開 App 不用它，每一個服務都一樣", async () => {
    for (const p of KEY_PAIRS) {
      store.clear();
      localStorage.clear();
      // 舊的設定：網址 A、金鑰存在認證管理員
      await storeKey(p, { ...DEFAULT_SETTINGS, [p.url]: A, [p.key]: "old-key" } as Settings);
      // 儲存了新網址 B（設定先寫好），刪除舊金鑰失敗
      saveSettings({ ...DEFAULT_SETTINGS, [p.url]: B } as Settings);
      const s = await loadSettingsWithKey();
      expect(s[p.key], p.name).toBe("");
    }
  });

  it("網址只差結尾的斜線、前後空白：當成同一個", () => {
    expect(unpackSecret(packSecret("k", `${A}/`), ` ${A} `)).toBe("k");
    expect(unpackSecret(packSecret("k", A), B)).toBe("");
  });

  it("舊版存的只有金鑰本身：照舊用", async () => {
    store.set("api-key", "sk-or-legacy");
    store.set("tts-key", "legacy-tts");
    saveSettings({ ...DEFAULT_SETTINGS, ttsUrl: A });
    const s = await loadSettingsWithKey();
    expect([s.apiKey, s.ttsKey]).toEqual(["sk-or-legacy", "legacy-tts"]);
  });

  it("舊版存在設定裡的金鑰搬進認證管理員（連網址），設定裡不再留著", async () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, imageUrl: A, imageKey: "old-key", apiKey: "main" }));
    const s = await loadSettingsWithKey();
    expect(JSON.parse(store.get("image-key")!)).toEqual({ url: A, key: "old-key" });
    expect(JSON.parse(store.get("api-key")!)).toEqual({ url: DEFAULT_SETTINGS.baseUrl, key: "main" });
    expect([s.imageKey, s.apiKey]).toEqual(["old-key", "main"]);
    expect(localStorage.getItem(SETTINGS_KEY)).not.toContain("old-key");
  });

  it("儲存設定時要重存哪些：金鑰改了、或網址改了（金鑰沒變也要，才會跟新網址配對）；只差結尾的斜線不算", () => {
    const before: Settings = { ...DEFAULT_SETTINGS, apiKey: "main", ttsUrl: A, ttsKey: "k" };
    expect(keysToStore(before, { ...before })).toEqual([]);
    expect(keysToStore(before, { ...before, ttsUrl: B }).map((p) => p.name)).toEqual(["tts-key"]);
    expect(keysToStore(before, { ...before, ttsKey: "k2" }).map((p) => p.name)).toEqual(["tts-key"]);
    expect(keysToStore(before, { ...before, ttsUrl: `${A}/` })).toEqual([]);
    expect(keysToStore(before, { ...before, baseUrl: B, apiKey: "" }).map((p) => p.name)).toEqual(["api-key"]);
  });

  it("App 儲存設定時照 keysToStore 重存（結構檢查）", () => {
    const src = readFileSync("src/app/App.tsx", "utf8");
    expect(src).toContain("const toStore = keysToStore(settingsRef.current, s);");
    expect(src).toContain("for (const p of toStore) void storeKey(p, s).catch(");
  });
});
