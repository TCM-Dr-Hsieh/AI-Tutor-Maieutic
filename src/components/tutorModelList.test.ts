// @vitest-environment jsdom
/**
 * 家教與各角色模型的「讀取模型清單」（2026-11-28 使用者實測 2.3：家教 agent 模型沒有讀取模型清單的按鈕，要上 OpenRouter 找名稱複製；
 * 免費模型也想快速找到目前提供的）：
 * - 家教 agent 模型旁邊一個按鈕，讀 {API 網址}/models；讀到之後家教與 6 個角色欄位旁邊都有選單，角色的選單可以選「用家教的模型」（清空）
 * - 照名稱排序；OpenRouter 的模型標上「👁 看圖」「🔧 工具」；其他服務（自己架的 vLLM、LM Studio）只列名稱，有金鑰就帶上
 * - OpenRouter 的清單有「只列免費模型」（名稱結尾 :free，加上 openrouter/free），預設不勾；「清單上沒有這個模型」照完整的清單判斷
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import SettingsDialog from "./SettingsDialog";
import { listChatModels, chatModelLabel } from "../agent/openrouter";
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

/** OpenRouter 的 /models（實際的欄位：architecture.input_modalities、supported_parameters） */
const OPENROUTER_MODELS = [
  { id: "openai/gpt-5.5", architecture: { input_modalities: ["text", "image"] }, supported_parameters: ["tools", "temperature"] },
  { id: "inclusionai/ling-3.2-flash:free", architecture: { input_modalities: ["text", "image"] }, supported_parameters: ["tools"] },
  { id: "deepseek/deepseek-v4", architecture: { input_modalities: ["text"] }, supported_parameters: ["tools"] },
  { id: "google/gemma-4-31b-it:free", architecture: { input_modalities: ["text", "image"] }, supported_parameters: ["temperature"] },
  { id: "openrouter/free", architecture: { input_modalities: ["text", "image"] }, supported_parameters: ["tools"] },
  { id: "anthropic/claude-opus-5.5", architecture: { input_modalities: ["text", "image"] }, supported_parameters: ["tools"] },
];
const SORTED = ["anthropic/claude-opus-5.5", "deepseek/deepseek-v4", "google/gemma-4-31b-it:free", "inclusionai/ling-3.2-flash:free", "openai/gpt-5.5", "openrouter/free"];
const FREE = ["google/gemma-4-31b-it:free", "inclusionai/ling-3.2-flash:free", "openrouter/free"];

function servers(asked: Array<{ url: string; auth?: string; redirect?: string }>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      asked.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.Authorization, redirect: init?.redirect });
      if (url === "https://openrouter.ai/api/v1/models") return new Response(JSON.stringify({ data: OPENROUTER_MODELS }));
      // 自己架的 vLLM：OpenAI 標準格式，沒有能力欄位
      if (url === "http://127.0.0.1:8000/v1/models") return new Response(JSON.stringify({ object: "list", data: [{ id: "qwen3.8-27b", object: "model", max_model_len: 131072 }, { id: "gemma-4-12b", object: "model" }] }));
      return new Response("not found", { status: 404 });
    }),
  );
}

function open(settings: Partial<Settings> = {}) {
  const onSave = vi.fn();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  localStorage.setItem("wb.settingsTab.v1", "service");
  act(() => root!.render(createElement(SettingsDialog, { settings: { ...DEFAULT_SETTINGS, aiConsent: true, ...settings }, onSave, onClose: () => undefined })));
  return { onSave };
}
const panel = () => document.getElementById("settings-panel-service")!;
const button = (label: string) => [...panel().querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
const picker = (name: string) => panel().querySelector(`select[aria-label="${name}"]`) as HTMLSelectElement | null;
const values = (sel: HTMLSelectElement) => [...sel.options].map((o) => o.value).filter((v) => v && v !== " ");
const texts = (sel: HTMLSelectElement) => [...sel.options].map((o) => o.textContent);
const choose = (sel: HTMLSelectElement, v: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, v);
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });
const input = (labelStart: string) => [...panel().querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(labelStart))!.querySelector("input") as HTMLInputElement;
const freeOnly = () => [...panel().querySelectorAll('input[type="checkbox"]')].find((i) => i.closest("label")?.textContent?.includes("只列免費模型")) as HTMLInputElement | undefined;
const save = () => act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "儲存") as HTMLButtonElement).click());
const ROLES = ["紅筆批改員", "涵蓋度檢查員", "口試官", "評分員", "內容審查員", "學習總導師"];

describe("讀清單", () => {
  it("OpenRouter：照名稱排序；看圖、工具照清單的欄位；免費照名稱；不跟隨重新導向、有金鑰就帶上", async () => {
    const asked: Array<{ url: string; auth?: string; redirect?: string }> = [];
    servers(asked);
    const list = await listChatModels("https://openrouter.ai/api/v1/", "sk-or-1");
    expect(list.map((m) => m.id)).toEqual(SORTED);
    expect(list.find((m) => m.id === "deepseek/deepseek-v4")).toEqual({ id: "deepseek/deepseek-v4", free: false, images: false, tools: true });
    expect(list.find((m) => m.id === "google/gemma-4-31b-it:free")).toEqual({ id: "google/gemma-4-31b-it:free", free: true, images: true, tools: false });
    expect(list.filter((m) => m.free).map((m) => m.id)).toEqual(FREE);
    expect(asked).toEqual([{ url: "https://openrouter.ai/api/v1/models", auth: "Bearer sk-or-1", redirect: "error" }]);
  });

  it("自己架的服務（OpenAI 標準格式，沒有能力欄位）：只有名稱，看圖、工具不知道；沒有金鑰不帶", async () => {
    const asked: Array<{ url: string; auth?: string; redirect?: string }> = [];
    servers(asked);
    const list = await listChatModels("http://127.0.0.1:8000/v1");
    expect(list).toEqual([
      { id: "gemma-4-12b", free: false },
      { id: "qwen3.8-27b", free: false },
    ]);
    expect(asked[0].auth).toBeUndefined();
  });

  it("選項的文字：看圖、工具照知道的標；不知道的不標", () => {
    expect(chatModelLabel({ id: "a", free: false, images: true, tools: true })).toBe("a（👁 看圖・🔧 工具）");
    expect(chatModelLabel({ id: "b", free: true, images: true, tools: false })).toBe("b（👁 看圖）");
    expect(chatModelLabel({ id: "c", free: false, images: false, tools: true })).toBe("c（🔧 工具）");
    expect(chatModelLabel({ id: "d", free: false, images: false, tools: false })).toBe("d");
    expect(chatModelLabel({ id: "e", free: false })).toBe("e");
  });

  it("服務回錯誤：丟出說明；不是清單時是空的", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 401 })));
    await expect(listChatModels("https://openrouter.ai/api/v1")).rejects.toThrow(/服務回應 401/);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "x" }))));
    expect(await listChatModels("https://openrouter.ai/api/v1")).toEqual([]);
  });
});

describe("設定頁", () => {
  it("家教 agent 模型旁邊有「讀取模型清單」；讀到之後家教與 6 個角色都有選單；選了就填進去，儲存帶著", async () => {
    const asked: Array<{ url: string; auth?: string; redirect?: string }> = [];
    servers(asked);
    const { onSave } = open({ apiKey: "sk-or-1" });
    expect(picker("從清單選家教模型")).toBeNull();
    const read = [...panel().querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith("家教 agent 模型"))!.querySelector("button");
    expect(read?.textContent?.trim(), "家教 agent 模型旁邊沒有讀取的按鈕").toBe("讀取模型清單");
    await act(async () => read!.click());
    expect(asked.map((a) => [a.url, a.auth])).toEqual([["https://openrouter.ai/api/v1/models", "Bearer sk-or-1"]]);
    const tutor = picker("從清單選家教模型")!;
    expect(values(tutor)).toEqual(SORTED);
    expect(texts(tutor)).toContain("deepseek/deepseek-v4（🔧 工具）");
    expect(texts(tutor)).toContain("anthropic/claude-opus-5.5（👁 看圖・🔧 工具）");
    choose(tutor, "anthropic/claude-opus-5.5");
    expect(input("家教 agent 模型").value).toBe("anthropic/claude-opus-5.5");
    for (const role of ROLES) expect(picker(`從清單選${role}的模型`), role).not.toBeNull();
    choose(picker("從清單選評分員的模型")!, "openai/gpt-5.5");
    expect(input("📝 評分員").value).toBe("openai/gpt-5.5");
    save();
    expect(onSave.mock.calls[0][0]).toMatchObject({ agentModel: "anthropic/claude-opus-5.5", assessModel: "openai/gpt-5.5" });
  });

  it("角色的選單可以選「（用家教的模型）」：清空欄位", async () => {
    servers([]);
    const { onSave } = open({ redPenModel: "deepseek/deepseek-v4" });
    await act(async () => button("讀取模型清單")!.click());
    const red = picker("從清單選紅筆批改員的模型")!;
    expect(red.value).toBe("deepseek/deepseek-v4");
    expect(texts(red)).toContain("（用家教的模型）");
    choose(red, " ");
    expect(input("🖍 紅筆批改員").value).toBe("");
    save();
    expect(onSave.mock.calls[0][0].redPenModel).toBe("");
  });

  it("OpenRouter：「只列免費模型」預設不勾；勾了家教與角色的選單都只列免費的；目前的模型不是免費的也不提示「清單上沒有這個模型」", async () => {
    servers([]);
    open({ agentModel: "openai/gpt-5.5", mentorModel: "anthropic/claude-opus-5.5" });
    expect(freeOnly()).toBeUndefined(); // 還沒讀清單
    await act(async () => button("讀取模型清單")!.click());
    expect(freeOnly()!.checked).toBe(false);
    act(() => freeOnly()!.click());
    expect(values(picker("從清單選家教模型")!)).toEqual(FREE);
    expect(values(picker("從清單選學習總導師的模型")!)).toEqual(FREE);
    expect(panel().textContent).not.toContain("清單上沒有這個模型");
    // 不在清單上的名稱照樣提示
    act(() => {
      const el = input("家教 agent 模型");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "no/such-model");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(panel().textContent).toContain("清單上沒有這個模型");
    choose(picker("從清單選家教模型")!, "inclusionai/ling-3.2-flash:free");
    expect(input("家教 agent 模型").value).toBe("inclusionai/ling-3.2-flash:free");
  });

  it("自己架的服務（例如本機的 vLLM）：讀 {API 網址}/models、帶上金鑰；只列名稱，沒有「只列免費模型」", async () => {
    const asked: Array<{ url: string; auth?: string; redirect?: string }> = [];
    servers(asked);
    open({ baseUrl: "http://127.0.0.1:8000/v1", apiKey: "local-key", agentModel: "qwen3.8-27b" });
    await act(async () => button("讀取模型清單")!.click());
    expect(asked.map((a) => [a.url, a.auth])).toEqual([["http://127.0.0.1:8000/v1/models", "Bearer local-key"]]);
    const tutor = picker("從清單選家教模型")!;
    expect(values(tutor)).toEqual(["gemma-4-12b", "qwen3.8-27b"]);
    expect(texts(tutor)).toContain("qwen3.8-27b");
    expect(tutor.value).toBe("qwen3.8-27b");
    expect(freeOnly()).toBeUndefined();
  });

  it("讀不到：說明原因；換了 API 網址，舊的清單不顯示", async () => {
    servers([]);
    open({ baseUrl: "http://127.0.0.1:9999/v1" });
    await act(async () => button("讀取模型清單")!.click());
    expect(panel().textContent).toContain("讀不到模型清單：服務回應 404");
    act(() => {
      const el = input("API 網址");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "https://openrouter.ai/api/v1");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(panel().textContent).not.toContain("讀不到模型清單");
    await act(async () => button("讀取模型清單")!.click());
    expect(picker("從清單選家教模型")).not.toBeNull();
    act(() => {
      const el = input("API 網址");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "http://127.0.0.1:8000/v1");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(picker("從清單選家教模型")).toBeNull();
  });
});
