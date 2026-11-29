// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 一鍵連結 OpenRouter（SPEC §16.2，OAuth PKCE）：使用者在系統瀏覽器登入 OpenRouter、授權，
 * App 取得「使用者自己帳號」的金鑰。
 *
 * - 桌面版：本機回呼網址 http://localhost:<隨機埠>/callback（Rust 的 oauth_* 指令接住），用系統瀏覽器開授權頁。
 * - 瀏覽器開發模式：回呼到目前的網址，頁面回來後由 App 完成交換（finishBrowserConnect）。
 * 預填：金鑰名稱「AI-Tutor-Maieutic」、額度上限 5 美元（使用者可以在授權頁修改）。
 */
import { isTauri } from "./secrets";

const AUTH_URL = "https://openrouter.ai/auth";
const KEYS_URL = "https://openrouter.ai/api/v1/auth/keys";
const STORE = "ait.openrouter.pkce";

function b64url(bytes: Uint8Array): string {
  let s = "";
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function random(n = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(n)));
}

export async function challengeOf(verifier: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

export function authUrl(callback: string, challenge: string, state: string): string {
  const q = new URLSearchParams({
    callback_url: callback,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    key_label: "AI-Tutor-Maieutic",
    limit: "5",
  });
  return `${AUTH_URL}?${q.toString()}`;
}

/** 授權碼 → 金鑰。 */
export async function exchangeCode(code: string, verifier: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(KEYS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }),
  });
  if (!res.ok) {
    if (res.status === 403) throw new Error("授權碼無效或已過期（10 分鐘內要完成），請再試一次。");
    throw new Error(`換取金鑰失敗（HTTP ${res.status}）`);
  }
  const data = (await res.json()) as { key?: string };
  if (!data.key) throw new Error("OpenRouter 沒有回傳金鑰");
  return data.key;
}

/** 桌面版：開系統瀏覽器、等回呼、換金鑰。回傳金鑰。 */
export async function connectDesktop(): Promise<string> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  const verifier = random(48);
  const state = random(16);
  const port = await invoke<number>("oauth_listen");
  await openUrl(authUrl(`http://localhost:${port}/callback`, await challengeOf(verifier), state));
  const cb = await invoke<{ code: string | null; state: string | null; error: string | null }>("oauth_wait");
  if (!cb.code) throw new Error(cb.error ? `OpenRouter 沒有授權：${cb.error}` : "沒有收到授權碼");
  if (cb.state !== state) throw new Error("回呼的 state 不符，為了安全已停止。請再試一次。");
  return exchangeCode(cb.code, verifier);
}

export async function cancelDesktop(): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("oauth_cancel");
}

/** 瀏覽器開發模式：記下 verifier，整頁轉到 OpenRouter。 */
export async function startBrowserConnect(): Promise<void> {
  const verifier = random(48);
  const state = random(16);
  sessionStorage.setItem(STORE, JSON.stringify({ verifier, state }));
  const callback = `${location.origin}${location.pathname}`;
  location.href = authUrl(callback, await challengeOf(verifier), state);
}

/** 瀏覽器開發模式：頁面從 OpenRouter 回來時（網址有 code）完成交換。不是回呼時回傳 null。 */
export async function finishBrowserConnect(): Promise<string | null> {
  const params = new URLSearchParams(location.search);
  const code = params.get("code");
  const raw = sessionStorage.getItem(STORE);
  if (!code || !raw) return null;
  sessionStorage.removeItem(STORE);
  history.replaceState(null, "", location.pathname);
  const { verifier, state } = JSON.parse(raw) as { verifier: string; state: string };
  if (params.get("state") !== state) throw new Error("回呼的 state 不符，為了安全已停止。");
  return exchangeCode(code, verifier);
}

export async function connectOpenRouter(): Promise<string | null> {
  if (isTauri()) return connectDesktop();
  await startBrowserConnect();
  return null; // 頁面會離開
}
