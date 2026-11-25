// @vitest-environment jsdom
/**
 * 設定頁「🎤 語音與影片」的語音部分（SPEC §12.6、§16.1，2026-11-24）：語音辨識服務（AI 服務／自訂）、
 * 附上前後文、LLM 校稿（開關、外部服務要同意、測試校稿），儲存時帶著這些設定。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import SettingsDialog from "./SettingsDialog";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  localStorage.clear();
  vi.unstubAllGlobals();
});

function open(settings: Partial<Settings> = {}) {
  const onSave = vi.fn();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  localStorage.setItem("wb.settingsTab.v1", "media");
  act(() => root!.render(createElement(SettingsDialog, { settings: { ...DEFAULT_SETTINGS, ...settings }, onSave, onClose: () => undefined })));
  return { onSave };
}
const panel = () => document.getElementById("settings-panel-media")!;
const text = () => panel().textContent ?? "";
/** 文字以 label 開頭（勾選框、選項：包含 label）的那個 label 裡的 input */
const field = (label: string, type?: string) =>
  [...panel().querySelectorAll(`input${type ? `[type="${type}"]` : ""}`)].find((i) => {
    const t = i.closest("label")?.textContent?.trim() ?? "";
    return type ? t.includes(label) : t.startsWith(label);
  }) as HTMLInputElement;
const type = (label: string, v: string) => {
  const input = field(label);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, v);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const save = () => act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "儲存") as HTMLButtonElement).click());

describe("設定頁：語音辨識服務、前後文、LLM 校稿", () => {
  it("瀏覽器內建時：只顯示 AI 看影片要用的語音辨識服務，沒有前後文、校稿", () => {
    open();
    expect(text()).toContain("語音辨識服務（語音輸入、AI 看影片共用）");
    expect(text()).not.toContain("附上前後文");
    expect(text()).not.toContain("LLM 校稿");
    // AI 看影片也關掉：不顯示語音辨識服務
    act(() => field("沒有字幕時", "checkbox").click());
    expect(text()).not.toContain("語音辨識服務（語音輸入、AI 看影片共用）");
  });

  it("選 AI 語音辨識：附上前後文預設打勾；LLM 校稿預設關閉，開關在說明前面", () => {
    open();
    act(() => field("AI 語音辨識", "radio").click());
    expect(field("附上前後文", "checkbox").checked).toBe(true);
    const sw = field("開啟 LLM 校稿", "checkbox");
    expect(sw.checked).toBe(false);
    expect(sw.closest("label")!.classList.contains("feature-switch")).toBe(true);
    expect(sw.closest("label")!.firstElementChild).toBe(sw);
    expect(text()).not.toContain("校稿服務網址");
  });

  it("語音辨識服務是一組欄位：網址空白＝上面的 AI 服務，不顯示金鑰欄；填了別的網址才出現金鑰欄", () => {
    open({ speechMode: "asr" });
    // 沒有「上面的 AI 服務／自訂服務」的單選
    expect(text()).not.toContain("自訂服務");
    const asrBox = [...panel().querySelectorAll("fieldset")].find((f) => f.querySelector("legend")?.textContent?.startsWith("語音辨識服務"))!;
    expect(asrBox.querySelectorAll('input[type="radio"]')).toHaveLength(0);
    expect(field("網址").value).toBe("");
    expect(text()).toContain("用上面的 AI 服務的金鑰與同意");
    expect(field("金鑰（選填；本機的服務通常不用。上面")).toBeUndefined();
    type("網址", "http://127.0.0.1:7100/v1");
    expect(field("金鑰（選填；本機的服務通常不用。上面")).toBeDefined();
    expect(text()).not.toContain("用上面的 AI 服務的金鑰與同意");
    // 填的和上面的 AI 服務一樣：當作空白
    type("網址", `${DEFAULT_SETTINGS.baseUrl}/`);
    expect(text()).toContain("用上面的 AI 服務的金鑰與同意");
    expect(field("金鑰（選填；本機的服務通常不用。上面")).toBeUndefined();
  });

  it("另外的語音辨識服務：填網址、模型；外部網址要打勾同意；儲存時帶著這些設定", () => {
    const { onSave } = open({ speechMode: "asr" });
    type("網址", "http://127.0.0.1:7100/v1");
    type("模型", "qwen3-asr-1.7b");
    expect(text()).not.toContain("我同意把錄音和前後文"); // 本機的服務不用同意
    type("網址", "http://192.168.125.101:7100/v1");
    type("金鑰（選填；本機的服務通常不用。上面", "k2");
    act(() => field("我同意把錄音和前後文", "checkbox").click());
    act(() => field("附上前後文", "checkbox").click());
    save();
    expect(onSave.mock.calls[0][0]).toMatchObject({
      asrUrl: "http://192.168.125.101:7100/v1",
      asrModel: "qwen3-asr-1.7b",
      asrKey: "k2",
      asrConsentUrl: "http://192.168.125.101:7100/v1",
      asrContext: false,
    });
  });

  it("LLM 校稿：開啟後填服務；外部服務要同意；測試校稿用內建的範例，說明有沒有改對", async () => {
    const { onSave } = open({ speechMode: "asr" });
    act(() => field("開啟 LLM 校稿", "checkbox").click());
    type("校稿服務網址", "http://100.85.255.46:8080/v1");
    type("模型（建議用 instruct", "qwen3.8-27b");
    expect(text()).toContain("我同意把前後文（白板、對話的內容）和辨識結果送到這個校稿服務");
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ choices: [{ message: { content: "足陽明胃經從承泣穴開始，經過地倉和頰車，往下走到足三里。" } }] }));
      }),
    );
    await act(async () => ([...panel().querySelectorAll("button")].find((b) => b.textContent === "測試校稿") as HTMLButtonElement).click());
    await vi.waitFor(() => expect(text()).toContain("承泣、地倉、頰車都改對了"));
    expect(sent[0].model).toBe("qwen3.8-27b");
    act(() => field("我同意把前後文", "checkbox").click());
    save();
    expect(onSave.mock.calls[0][0]).toMatchObject({ proofEnabled: true, proofUrl: "http://100.85.255.46:8080/v1", proofModel: "qwen3.8-27b", proofConsentUrl: "http://100.85.255.46:8080/v1" });
  });

  it("朗讀：預設系統語音；改成 API 後網址空白用上面的 AI 服務，填外部網址要同意；試聽送一句範例；儲存帶著這些設定", async () => {
    vi.stubGlobal("speechSynthesis", { getVoices: () => [{ name: "Microsoft Hanhan", lang: "zh-TW" }], cancel: () => undefined, speak: () => undefined, addEventListener: () => undefined });
    const { onSave } = open({ apiKey: "主金鑰" });
    const speechBox = () => [...panel().querySelectorAll("fieldset")].find((f) => f.querySelector("legend")?.textContent?.startsWith("🔊 朗讀"))!;
    expect((speechBox().querySelector('input[type="radio"]') as HTMLInputElement).checked).toBe(true);
    await vi.waitFor(() => expect(speechBox().textContent).toContain("Microsoft Hanhan"));
    act(() => field("朗讀 API", "radio").click());
    expect(speechBox().textContent).toContain("用上面的 AI 服務的金鑰與同意");
    // 試聽：網址空白時用上面的 AI 服務與它的金鑰
    const sent: Array<{ url: string; auth?: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        sent.push({ url, auth: (init.headers as Record<string, string>).Authorization, body: JSON.parse(String(init.body)) });
        return new Response(new Uint8Array(4800), { headers: { "content-type": "audio/pcm;rate=24000;channels=1" } });
      }),
    );
    class TestURL extends URL {
      static createObjectURL = () => "blob:x";
      static revokeObjectURL = () => undefined;
    }
    vi.stubGlobal("URL", TestURL);
    vi.stubGlobal("Audio", class {
      onended = null;
      play = async () => undefined;
    });
    await act(async () => ([...speechBox().querySelectorAll("button")].find((b) => b.textContent === "試聽") as HTMLButtonElement).click());
    await vi.waitFor(() => expect(speechBox().textContent).toContain("產生了"));
    expect(sent[0]).toMatchObject({ url: "https://openrouter.ai/api/v1/audio/speech", auth: "Bearer 主金鑰", body: { model: "google/gemini-3.8-flash-lite-tts", voice: "Kore" } });
    type("網址（空白＝用上面的 AI 服務）", "http://192.168.125.101:7300/v1");
    expect(speechBox().textContent).toContain("我同意把要朗讀的 AI 回覆送到這個朗讀服務");
    act(() => field("我同意把要朗讀的 AI 回覆", "checkbox").click());
    save();
    expect(onSave.mock.calls[0][0]).toMatchObject({ ttsService: "api", ttsUrl: "http://192.168.125.101:7300/v1", ttsConsentUrl: "http://192.168.125.101:7300/v1" });
  });

  it("測試校稿沒改對：列出還沒改對的詞", async () => {
    open({ speechMode: "asr", proofEnabled: true, proofModel: "m" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "足陽明胃經從承泣穴開始，經過的倉和夾車。" } }] }))));
    await act(async () => ([...panel().querySelectorAll("button")].find((b) => b.textContent === "測試校稿") as HTMLButtonElement).click());
    await vi.waitFor(() => expect(text()).toContain("還沒改對：地倉、頰車"));
  });
});
