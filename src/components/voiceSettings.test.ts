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
import { TTS_NOT_TESTED, ttsModelKey, ttsTestKey } from "../lib/ttsTest";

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

  it("語速（2026-11-28 使用者實測）：朗讀 API 也有語速選單，和系統語音是同一個設定；試聽照選的語速送；儲存帶著語速", async () => {
    vi.stubGlobal("speechSynthesis", { getVoices: () => [], cancel: () => undefined, speak: () => undefined, addEventListener: () => undefined });
    const { onSave } = open({ ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsModel: "qwen/qwen3-tts-1.7b", ttsVoice: "vivian", ttsRate: 1.25 });
    const speechBox = () => [...panel().querySelectorAll("fieldset")].find((f) => f.querySelector("legend")?.textContent?.startsWith("🔊 朗讀"))!;
    const rate = () => [...speechBox().querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith("語速"))?.querySelector("select") as HTMLSelectElement | undefined;
    expect(rate(), "朗讀 API 沒有語速選單").toBeTruthy();
    expect(rate()!.value).toBe("1.25");
    expect(speechBox().textContent).toContain("自己架的服務建議 1.5× 以內");
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)));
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
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(rate()!, "1.5");
      rate()!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => ([...speechBox().querySelectorAll("button")].find((b) => b.textContent === "試聽") as HTMLButtonElement).click());
    await vi.waitFor(() => expect(speechBox().textContent).toContain("產生了"));
    expect(sent[0]).toMatchObject({ model: "qwen/qwen3-tts-1.7b", voice: "vivian", speed: 1.5 });
    // 換成系統語音：還是同一個語速選單、同一個值
    act(() => field("系統語音", "radio").click());
    expect(rate()!.value).toBe("1.5");
    save();
    expect(onSave.mock.calls[0][0]).toMatchObject({ ttsRate: 1.5 });
  });

  it("測試時讀到模型的語速功能（OpenRouter；subagent P2）：沒有語速功能、或超出範圍時，語速選單下面說明朗讀 API 實際照幾倍唸；試聽照範圍內的送", async () => {
    vi.stubGlobal("speechSynthesis", { getVoices: () => [], cancel: () => undefined, speak: () => undefined, addEventListener: () => undefined });
    const base = { ...DEFAULT_SETTINGS, ttsService: "api" as const, apiKey: "主金鑰" };
    const tested = (range: unknown, over: Partial<Settings> = {}) => ({ ...base, ...over, ttsTest: JSON.stringify({ key: ttsTestKey({ ...base, ...over }), at: 1, voices: [{ voice: "Kore", cps: 4, seconds: 3 }], timing: "volume", speed: 1, speedRange: range }) });
    open(tested(null, { ttsRate: 1.5 }));
    expect(text()).toContain("這個模型沒有語速功能（OpenRouter 的模型資料）：朗讀 API 照 1× 唸，系統語音照這個語速。");
    expect(text()).toContain("這個模型沒有語速功能：朗讀 API 照 1× 唸");
    act(() => root!.unmount());
    open(tested({ min: 0.7, max: 1.2 }, { ttsModel: "elevenlabs/eleven-v3", ttsRate: 1.5 }));
    expect(text()).toContain("這個模型的語速是 0.7～1.2×：朗讀 API 照 1.2× 唸。");
    // 試聽也照範圍內的語速送
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)));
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
    await act(async () => ([...panel().querySelectorAll("button")].find((b) => b.textContent === "試聽") as HTMLButtonElement).click());
    await vi.waitFor(() => expect(text()).toContain("產生了"));
    expect(sent[0].speed).toBe(1.2);
    act(() => root!.unmount());
    open(tested({ min: 0.7, max: 1.2 }, { ttsModel: "elevenlabs/eleven-v3", ttsRate: 1 }));
    expect(text()).not.toContain("朗讀 API 照");
    // 另一個 AI 複查 P3：同一個模型換了聲音（要重測）：照樣說明、試聽照範圍內的送
    act(() => root!.unmount());
    const ranged = tested({ min: 0.7, max: 1.2 }, { ttsModel: "elevenlabs/eleven-v3", ttsRate: 1.5 });
    open({ ...ranged, ttsTest: JSON.stringify({ ...JSON.parse(ranged.ttsTest), modelKey: ttsModelKey(ranged) }), ttsVoice: "Puck" });
    expect(text()).toContain(TTS_NOT_TESTED);
    expect(text()).toContain("這個模型的語速是 0.7～1.2×：朗讀 API 照 1.2× 唸。");
    await act(async () => ([...panel().querySelectorAll("button")].find((b) => b.textContent === "試聽") as HTMLButtonElement).click());
    await vi.waitFor(() => expect(text()).toContain("產生了"));
    expect(sent[1]).toMatchObject({ voice: "Puck", speed: 1.2 });
    // 沒有語速功能的模型換了聲音：照樣說明
    act(() => root!.unmount());
    const none = tested(null, { ttsRate: 1.5 });
    open({ ...none, ttsTest: JSON.stringify({ ...JSON.parse(none.ttsTest), modelKey: ttsModelKey(none) }), ttsVoice: "Puck" });
    expect(text()).toContain(TTS_NOT_TESTED);
    expect(text()).toContain("這個模型沒有語速功能（OpenRouter 的模型資料）：朗讀 API 照 1× 唸，系統語音照這個語速。");
    // 另一個 AI 複查 P2：還沒確認語速功能（讀不到模型資料、舊的測試結果）：照測試時的語速，說明要重測
    act(() => root!.unmount());
    open(tested(undefined, { ttsRate: 1.5 }));
    expect(text()).toContain("還沒確認這個模型的語速功能（測試時讀不到 OpenRouter 的模型資料，或是舊的測試結果）：朗讀 API 照測試時的 1× 唸；要照新的語速請重新按「測試」。");
    act(() => root!.unmount());
    open(tested(undefined, { ttsRate: 1 }));
    expect(text()).not.toContain("照測試時的");
  });

  it("測試校稿沒改對：列出還沒改對的詞", async () => {
    open({ speechMode: "asr", proofEnabled: true, proofModel: "m" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "足陽明胃經從承泣穴開始，經過的倉和夾車。" } }] }))));
    await act(async () => ([...panel().querySelectorAll("button")].find((b) => b.textContent === "測試校稿") as HTMLButtonElement).click());
    await vi.waitFor(() => expect(text()).toContain("還沒改對：地倉、頰車"));
  });

  it("系統語音試聽：正在唸的訊息、旁白照正常的方式停（2026-11-25 SPEC 審查：原本直接 cancel，訊息的按鈕卡在 ⏹）", async () => {
    const spoken: string[] = [];
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        text: string;
        voice: unknown = null;
        lang = "";
        rate = 1;
        constructor(text: string) {
          this.text = text;
        }
      },
    );
    vi.stubGlobal("speechSynthesis", { getVoices: () => [{ name: "Microsoft Hanhan", lang: "zh-TW" }], cancel: () => undefined, speak: (u: { text: string }) => void spoken.push(u.text), addEventListener: () => undefined });
    const { takeSound, stopSound } = await import("../lib/soundGate");
    const stop = vi.fn();
    takeSound({ stop });
    open();
    const speechBox = () => [...panel().querySelectorAll("fieldset")].find((f) => f.querySelector("legend")?.textContent?.startsWith("🔊 朗讀"))!;
    await vi.waitFor(() => expect(speechBox().textContent).toContain("Microsoft Hanhan"));
    await act(async () => ([...speechBox().querySelectorAll("button")].find((b) => b.textContent === "試聽") as HTMLButtonElement).click());
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stopSound()).toBe(false);
    expect(spoken).toHaveLength(1); // 試聽照樣唸
  });

  it("免費模式、朗讀 API 用上面的 AI 服務：顯示停用的說明，試聽、測試不能按（會花錢）；填了自己架的網址就能按（SPEC §16.3）", async () => {
    vi.stubGlobal("speechSynthesis", { getVoices: () => [], cancel: () => undefined, speak: () => undefined, addEventListener: () => undefined });
    open({ apiKey: "主金鑰", ttsService: "api", agentModel: "openrouter/free", imageModel: "" });
    const speechBox = () => [...panel().querySelectorAll("fieldset")].find((f) => f.querySelector("legend")?.textContent?.startsWith("🔊 朗讀"))!;
    const button = (label: string) => [...speechBox().querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;
    expect(speechBox().textContent).toContain("免費模式沒有免費的朗讀模型");
    expect(button("試聽").disabled).toBe(true);
    expect(button("測試").disabled).toBe(true);
    type("網址（空白＝用上面的 AI 服務）", "http://127.0.0.1:7500/v1");
    expect(speechBox().textContent).not.toContain("免費模式沒有免費的朗讀模型");
    expect(button("試聽").disabled).toBe(false);
    expect(button("測試").disabled).toBe(false);
  });

  /** 朗讀服務的替身：每個請求等到 release() 才回（或被中止）；已經中止的不算送出 */
  function hangingSpeech() {
    const sent: string[] = [];
    const waiting: Array<() => void> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            if (init.signal?.aborted) return reject(new DOMException("已停止", "AbortError"));
            sent.push(String(JSON.parse(String(init.body)).voice));
            init.signal?.addEventListener("abort", () => reject(new DOMException("已停止", "AbortError")));
            waiting.push(() => resolve(new Response(new Uint8Array(4800), { headers: { "content-type": "audio/pcm;rate=24000" } })));
          }),
      ),
    );
    return { sent, release: () => waiting.splice(0).forEach((r) => r()) };
  }
  const speechButton = (label: string) =>
    [...[...panel().querySelectorAll("fieldset")].find((f) => f.querySelector("legend")?.textContent?.startsWith("🔊 朗讀"))!.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;

  it("測試進行中關掉設定視窗（取消或儲存）：送到一半的中止，下一個聲音不送（2026-11-25 複查：原本儲存成免費模式之後照樣送下一個付費請求）", async () => {
    vi.stubGlobal("speechSynthesis", { getVoices: () => [], cancel: () => undefined, speak: () => undefined, addEventListener: () => undefined });
    const svc = hangingSpeech();
    open({ apiKey: "主金鑰", ttsService: "api", ttsVoice2: "Puck" });
    await act(async () => speechButton("測試").click());
    await vi.waitFor(() => expect(svc.sent).toEqual(["Kore"]));
    act(() => root!.unmount());
    root = null;
    svc.release();
    await new Promise((r) => setTimeout(r, 20));
    expect(svc.sent).toEqual(["Kore"]);
  });

  it("測試進行中把草稿換成免費模式（用上面的 AI 服務）：中止，下一個聲音不送，也不記成測試通過", async () => {
    vi.stubGlobal("speechSynthesis", { getVoices: () => [], cancel: () => undefined, speak: () => undefined, addEventListener: () => undefined });
    const svc = hangingSpeech();
    const { onSave } = open({ apiKey: "主金鑰", ttsService: "api", ttsVoice2: "Puck" });
    await act(async () => speechButton("測試").click());
    await vi.waitFor(() => expect(svc.sent).toEqual(["Kore"]));
    // 產圖模型在「🖼 圖片與動畫」（2026-11-26 從「AI 服務」搬過去）
    const setModel = (label: string, v: string, panel = "service") => {
      const service = document.getElementById(`settings-panel-${panel}`)!;
      const input = [...service.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(label))!.querySelector("input") as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      act(() => {
        setter.call(input, v);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    setModel("家教 agent 模型", "openrouter/free");
    setModel("產圖模型", "", "image");
    svc.release();
    await new Promise((r) => setTimeout(r, 20));
    expect(svc.sent).toEqual(["Kore"]);
    await act(async () => ([...document.querySelectorAll("button")].find((b) => b.textContent === "儲存") as HTMLButtonElement).click());
    expect(onSave.mock.calls[0]?.[0]?.ttsTest ?? "").toBe(DEFAULT_SETTINGS.ttsTest);
  });

  it("試聽在關掉設定視窗之後才回來：不播放，不停掉之後開始的朗讀（2026-11-25 複查）", async () => {
    vi.stubGlobal("speechSynthesis", { getVoices: () => [], cancel: () => undefined, speak: () => undefined, addEventListener: () => undefined });
    const play = vi.fn(async () => undefined);
    vi.stubGlobal(
      "Audio",
      class {
        src: string;
        onended: null | (() => void) = null;
        constructor(src: string) {
          this.src = src;
        }
        play = play;
      },
    );
    vi.stubGlobal("URL", Object.assign(Object.create(URL), { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined }));
    const svc = hangingSpeech();
    open({ apiKey: "主金鑰", ttsService: "api" });
    await act(async () => speechButton("試聽").click());
    await vi.waitFor(() => expect(svc.sent).toEqual(["Kore"]));
    act(() => root!.unmount());
    root = null;
    const { takeSound, stopSound } = await import("../lib/soundGate");
    const stop = vi.fn();
    takeSound({ stop }); // 關掉設定之後開始唸一則訊息
    svc.release();
    await new Promise((r) => setTimeout(r, 20));
    expect(play).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    stopSound();
  });

  it("系統語音試聽還在等聲音清單時關掉設定視窗：清單回來之後不唸、不停掉之後開始的朗讀（2026-11-25 第二次複查）", async () => {
    const listeners: Array<() => void> = [];
    let voices: Array<{ name: string; lang: string }> = [];
    const speak = vi.fn();
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        text: string;
        voice: unknown = null;
        lang = "";
        rate = 1;
        constructor(text: string) {
          this.text = text;
        }
      },
    );
    vi.stubGlobal("speechSynthesis", { getVoices: () => voices, cancel: () => undefined, speak, addEventListener: (_k: string, f: () => void) => void listeners.push(f) });
    open();
    await act(async () => speechButton("試聽").click());
    expect(listeners.length).toBeGreaterThan(0); // 在等聲音清單
    act(() => root!.unmount());
    root = null;
    const { takeSound, stopSound } = await import("../lib/soundGate");
    const stop = vi.fn();
    takeSound({ stop }); // 關掉設定之後開始唸一則訊息
    voices = [{ name: "Microsoft Hanhan", lang: "zh-TW" }];
    listeners.splice(0).forEach((f) => f());
    await new Promise((r) => setTimeout(r, 20));
    expect(speak).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    stopSound();
  });
});
