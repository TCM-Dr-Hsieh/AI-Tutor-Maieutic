// @vitest-environment jsdom
/**
 * 第六次複查 P2：換上面的 AI 服務的網址時，語音辨識、朗讀、產圖原本跟著上面的服務的（網址空白或填成和上面一樣），
 * 照樣跟著新的網址（網址留空、金鑰跟著清）；自己架的不動。手動改網址、一鍵連結 OpenRouter、還原預設模型三條路共用。
 * 原本只有還原預設模型這樣處理；另外兩條路換了上面的網址後，填成和舊網址一樣的欄位被當成「另外的服務」，沒有同意而停用。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";

vi.mock("../lib/openrouterConnect", () => ({ connectOpenRouter: async () => "new-or-key", cancelDesktop: async () => undefined }));
const { default: SettingsDialog, withBaseUrl } = await import("./SettingsDialog");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  localStorage.clear();
});

const B = "http://127.0.0.1:8000/v1";
const C = "http://127.0.0.1:8001/v1";
const CUSTOM = "http://127.0.0.1:7500/v1";
/** 上面的 AI 服務是 B；語音辨識、朗讀、產圖填成和 B 一樣（＝用上面的服務）；校稿是自己架的 */
const followingB: Partial<Settings> = { baseUrl: B, apiKey: "b-key", asrUrl: B, asrKey: "x", ttsUrl: `${B}/`, ttsKey: "y", imageUrl: B, imageKey: "z", imageModel: "b-image", proofUrl: CUSTOM, proofKey: "proof" };

function open(settings: Partial<Settings>) {
  const onSave = vi.fn();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  localStorage.setItem("wb.settingsTab.v1", "service");
  act(() => root!.render(createElement(SettingsDialog, { settings: { ...DEFAULT_SETTINGS, ...settings }, onSave, onClose: () => undefined })));
  const service = document.getElementById("settings-panel-service")!;
  const label = (start: string) => [...service.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(start))!;
  const save = () => {
    act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "儲存") as HTMLButtonElement).click());
    return onSave.mock.calls[0][0] as Settings;
  };
  return { service, label, save };
}
const focus = (el: HTMLElement) => act(() => el.dispatchEvent(new FocusEvent("focusin", { bubbles: true })));
const blur = (el: HTMLElement) => act(() => el.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
const setInput = (el: HTMLInputElement, v: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("手動改上面的網址：跟著上面的三個服務網址留空（照樣跟著新的）、金鑰清掉；自己架的校稿不動", () => {
  const d = open(followingB);
  setInput(d.label("API 網址").querySelector("input") as HTMLInputElement, C);
  const after = d.save();
  expect(after).toMatchObject({ baseUrl: C, asrUrl: "", asrKey: "", ttsUrl: "", ttsKey: "", imageUrl: "", imageKey: "", proofUrl: CUSTOM, proofKey: "proof" });
  // 產圖模型不換（只有還原預設模型才換回預設）
  expect(after.imageModel).toBe("b-image");
});

it("一鍵連結 OpenRouter：跟著上面的三個服務照樣跟著（OpenRouter）；自己架的不動", async () => {
  const d = open(followingB);
  await act(async () => ([...d.service.querySelectorAll("button")].find((b) => b.textContent?.includes("一鍵連結 OpenRouter")) as HTMLButtonElement).click());
  const after = d.save();
  expect(after).toMatchObject({ baseUrl: DEFAULT_SETTINGS.baseUrl, apiKey: "new-or-key", asrUrl: "", ttsUrl: "", imageUrl: "", proofUrl: CUSTOM, proofKey: "proof" });
});

it("withBaseUrl：只差結尾的斜線不算換網址（不動那些欄位）；自己架的（網址不一樣）不動；本來就空白的不動", () => {
  const x = { ...DEFAULT_SETTINGS, ...followingB } as Settings;
  expect(withBaseUrl(x, `${B}/`)).toMatchObject({ asrUrl: B, asrKey: "x", ttsUrl: `${B}/`, imageUrl: B });
  const custom = { ...DEFAULT_SETTINGS, baseUrl: B, asrUrl: CUSTOM, asrKey: "k", ttsUrl: "" } as Settings;
  expect(withBaseUrl(custom, C)).toMatchObject({ baseUrl: C, asrUrl: CUSTOM, asrKey: "k", ttsUrl: "" });
});

it("只差結尾的斜線算同一個服務：上面的 AI 服務的金鑰與同意、另外的服務的金鑰都不清", () => {
  const d = open({ apiKey: "main", aiConsent: true, consentBaseUrl: DEFAULT_SETTINGS.baseUrl, ttsService: "api", ttsUrl: CUSTOM, ttsKey: "tts" });
  setInput(d.label("API 網址").querySelector("input") as HTMLInputElement, `${DEFAULT_SETTINGS.baseUrl}/`);
  expect((d.label("API 金鑰").querySelector("input") as HTMLInputElement).value).toBe("main");
  const media = document.getElementById("settings-panel-media")!;
  const tts = [...media.querySelectorAll("input")].find((i) => i.value === CUSTOM) as HTMLInputElement;
  setInput(tts, `${CUSTOM}/`);
  const after = d.save();
  expect(after).toMatchObject({ apiKey: "main", aiConsent: true, ttsKey: "tts" });
});

it("subagent P3：一個字一個字打上面的網址，打到一半剛好和自己架的服務一樣，那個服務也不會被清掉（照打開設定時的網址判斷誰跟著上面）", () => {
  const d = open({ baseUrl: B, apiKey: "b-key", ttsService: "api", ttsUrl: CUSTOM, ttsKey: "tts", asrUrl: B });
  const target = `${CUSTOM}beta`;
  const input = d.label("API 網址").querySelector("input") as HTMLInputElement;
  // 點進欄位、先清空再逐字打（打到 CUSTOM 那一刻和朗讀的網址一樣）、離開欄位
  focus(input);
  setInput(input, "");
  for (let i = 1; i <= target.length; i++) setInput(input, target.slice(0, i));
  blur(input);
  const after = d.save();
  expect(after).toMatchObject({ baseUrl: target, ttsUrl: CUSTOM, ttsKey: "tts", asrUrl: "" });
});

it("subagent P3：瀏覽器開發模式的一鍵連結（授權頁回來）也用 withBaseUrl（結構檢查）", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/app/App.tsx", "utf8");
  // 第八次複查起抽成 withOpenRouterKey（裡面用 withBaseUrl；行為見下面的測試）
  expect(src).toContain("const s: Settings = withOpenRouterKey(settingsRef.current, key);");
});

it("第七次複查 P2：取消同意之後，替主網址加上結尾的斜線，不會把同意恢復（保留草稿裡的選擇）", () => {
  const d = open({ apiKey: "main", aiConsent: true, consentBaseUrl: DEFAULT_SETTINGS.baseUrl });
  const consent = [...d.service.querySelectorAll('input[type="checkbox"]')].find((c) => c.closest("label")?.textContent?.includes("我同意把題目、白板內容與對話")) as HTMLInputElement;
  expect(consent.checked).toBe(true);
  act(() => consent.click());
  expect(consent.checked).toBe(false);
  setInput(d.label("API 網址").querySelector("input") as HTMLInputElement, `${DEFAULT_SETTINGS.baseUrl}/`);
  expect(consent.checked).toBe(false);
  expect(d.save()).toMatchObject({ aiConsent: false, apiKey: "main" });
});

it("第七次複查 P2：同一個視窗裡先把主網址從 A 改成 B、再把朗讀設成自己架在 A，之後只替 B 加上斜線：朗讀照舊（照這次開始編輯主網址時的網址判斷）", () => {
  const d = open({ baseUrl: B, apiKey: "b-key", ttsService: "api", ttsUrl: "" });
  const main = d.label("API 網址").querySelector("input") as HTMLInputElement;
  focus(main);
  setInput(main, C);
  blur(main);
  const media = document.getElementById("settings-panel-media")!;
  const ttsBox = [...media.querySelectorAll("fieldset")].find((f) => f.querySelector("legend")?.textContent?.startsWith("🔊 朗讀"))!;
  const ttsUrl = [...ttsBox.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith("網址（空白＝用上面的 AI 服務）"))!.querySelector("input") as HTMLInputElement;
  setInput(ttsUrl, B);
  setInput(ttsBox.querySelector('input[type="password"]') as HTMLInputElement, "tts-key");
  focus(main);
  setInput(main, `${C}/`);
  blur(main);
  expect(d.save()).toMatchObject({ baseUrl: `${C}/`, ttsUrl: B, ttsKey: "tts-key" });
});

it("一鍵連結：原本就是 OpenRouter（只差結尾的斜線）時，草稿裡的同意保留", async () => {
  const d = open({ baseUrl: `${DEFAULT_SETTINGS.baseUrl}/`, apiKey: "old", aiConsent: true, consentBaseUrl: `${DEFAULT_SETTINGS.baseUrl}/` });
  await act(async () => ([...d.service.querySelectorAll("button")].find((b) => b.textContent?.includes("一鍵連結 OpenRouter")) as HTMLButtonElement).click());
  expect(d.save()).toMatchObject({ baseUrl: DEFAULT_SETTINGS.baseUrl, apiKey: "new-or-key", aiConsent: true });
});

it("第八次複查 P3：瀏覽器開發模式的一鍵連結（授權頁回來），原本同意的是只差結尾斜線的 OpenRouter：同意改綁新網址，不會再問", async () => {
  const { withOpenRouterKey } = await import("./SettingsDialog");
  const { hasAiConsent } = await import("../lib/settings");
  const slash = `${DEFAULT_SETTINGS.baseUrl}/`;
  const after = withOpenRouterKey({ ...DEFAULT_SETTINGS, baseUrl: slash, aiConsent: true, consentBaseUrl: slash }, "new-key");
  expect(after).toMatchObject({ baseUrl: DEFAULT_SETTINGS.baseUrl, apiKey: "new-key" });
  expect(hasAiConsent(after)).toBe(true);
  // 原本是別家：同意要重來；跟著上面的照樣跟著
  const other = withOpenRouterKey({ ...DEFAULT_SETTINGS, baseUrl: B, aiConsent: true, consentBaseUrl: B, ttsUrl: B }, "k");
  expect([hasAiConsent(other), other.consentBaseUrl, other.ttsUrl]).toEqual([false, undefined, ""]);
  // 原本是 OpenRouter 但沒有同意：照樣沒有
  expect(hasAiConsent(withOpenRouterKey({ ...DEFAULT_SETTINGS, aiConsent: false }, "k"))).toBe(false);
});

it("第八次複查 P3：App 的授權頁回呼用 withOpenRouterKey（結構檢查）", async () => {
  const { readFileSync } = await import("node:fs");
  expect(readFileSync("src/app/App.tsx", "utf8")).toContain("const s: Settings = withOpenRouterKey(settingsRef.current, key);");
});
