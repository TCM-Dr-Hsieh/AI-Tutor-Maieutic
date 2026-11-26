// @vitest-environment jsdom
/**
 * 金鑰跟著網址（2026-11-26 使用者：產圖服務複查 P2 之後，其他服務一起改）：語音辨識、朗讀、LLM 校稿、向量模型、
 * LLM Rerank 的網址改了，就清掉那個服務的金鑰，不把原本服務的金鑰帶到新的服務（讀模型清單、之後的請求都不會送出舊金鑰）。
 * 網址沒有真的變（例如多打一個空白）不清。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import SettingsDialog from "./SettingsDialog";
import { changeServiceUrl } from "./SemanticSettings";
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

const A = "http://127.0.0.1:1234/v1";
const B = "http://127.0.0.1:9999/v1";

interface Case {
  name: string;
  tab: string;
  legend: string;
  url: keyof Settings;
  key: keyof Settings;
  extra: Partial<Settings>;
}
const CASES: Case[] = [
  { name: "語音辨識", tab: "media", legend: "語音辨識服務", url: "asrUrl", key: "asrKey", extra: { speechMode: "asr" } },
  { name: "朗讀", tab: "media", legend: "🔊 朗讀", url: "ttsUrl", key: "ttsKey", extra: { ttsService: "api" } },
  { name: "LLM 校稿", tab: "media", legend: "LLM 校稿", url: "proofUrl", key: "proofKey", extra: { speechMode: "asr", proofEnabled: true } },
  { name: "向量模型", tab: "semantic", legend: "向量模型", url: "semanticUrl", key: "semanticKey", extra: { semanticEnabled: true } },
  { name: "LLM Rerank", tab: "semantic", legend: "LLM Rerank", url: "rerankUrl", key: "rerankKey", extra: { semanticEnabled: true, rerankEnabled: true } },
];

function open(c: Case) {
  const onSave = vi.fn();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  localStorage.setItem("wb.settingsTab.v1", c.tab);
  const settings = { ...DEFAULT_SETTINGS, apiKey: "main-key", ...c.extra, [c.url]: A, [c.key]: "old-key" } as Settings;
  act(() => root!.render(createElement(SettingsDialog, { settings, onSave, onClose: () => undefined })));
  const box = () => [...document.getElementById(`settings-panel-${c.tab}`)!.querySelectorAll("fieldset")].find((f) => f.querySelector("legend")?.textContent?.startsWith(c.legend))!;
  return { onSave, box };
}
const setInput = (el: HTMLInputElement, v: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("換了服務的網址，清掉那個服務的金鑰", () => {
  for (const c of CASES)
    it(`${c.name}：金鑰欄變空；讀模型清單不帶舊金鑰；儲存時金鑰是空的`, async () => {
      const seen: Array<string | undefined> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init?: RequestInit) => {
          seen.push((init?.headers as Record<string, string> | undefined)?.Authorization);
          return new Response(JSON.stringify({ data: [{ id: "m" }], voices: ["v"] }));
        }),
      );
      const { onSave, box } = open(c);
      const key = () => box().querySelector('input[type="password"]') as HTMLInputElement;
      expect(key().value, "原本的金鑰").toBe("old-key");
      const url = [...box().querySelectorAll("input")].find((i) => i.value === A) as HTMLInputElement;
      setInput(url, B);
      expect(key().value).toBe("");
      const read = [...box().querySelectorAll("button")].find((b) => b.textContent?.trim() === "讀取模型清單") as HTMLButtonElement;
      await act(async () => read.click());
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((a) => a !== "Bearer old-key"), JSON.stringify(seen)).toBe(true);
      act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "儲存") as HTMLButtonElement).click());
      expect(onSave.mock.calls[0][0]).toMatchObject({ [c.url]: B, [c.key]: "" });
    });

  for (const c of CASES)
    it(`${c.name}：網址沒有真的變（多打一個空白）不清金鑰`, () => {
      const { box } = open(c);
      const url = [...box().querySelectorAll("input")].find((i) => i.value === A) as HTMLInputElement;
      setInput(url, `${A} `);
      expect((box().querySelector('input[type="password"]') as HTMLInputElement).value).toBe("old-key");
    });
});

it("changeServiceUrl：網址真的變了才清金鑰；沒有金鑰時不多改一次", () => {
  const calls: Array<[string, unknown]> = [];
  const up = ((k: string, v: unknown) => calls.push([k, v])) as never;
  const s = { ...DEFAULT_SETTINGS, ttsUrl: A, ttsKey: "k" };
  changeServiceUrl(s, up, "ttsUrl", "ttsKey", ` ${B} `);
  expect(calls).toEqual([["ttsKey", ""], ["ttsUrl", B]]);
  calls.length = 0;
  changeServiceUrl(s, up, "ttsUrl", "ttsKey", `${A}  `);
  expect(calls).toEqual([["ttsUrl", A]]);
  calls.length = 0;
  changeServiceUrl({ ...s, ttsKey: "" }, up, "ttsUrl", "ttsKey", B);
  expect(calls).toEqual([["ttsUrl", B]]);
});

it("複查 P2：上面的 AI 服務換了網址也清掉金鑰；產圖、朗讀用上面的 AI 服務時，讀清單不會把舊主金鑰送到新網址", async () => {
  const seen: Array<[string, string | undefined]> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      seen.push([url, (init?.headers as Record<string, string> | undefined)?.Authorization]);
      return new Response(JSON.stringify({ data: [{ id: "m" }] }));
    }),
  );
  const onSave = vi.fn();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  localStorage.setItem("wb.settingsTab.v1", "service");
  act(() => root!.render(createElement(SettingsDialog, { settings: { ...DEFAULT_SETTINGS, apiKey: "old-main-key", aiConsent: true, consentBaseUrl: DEFAULT_SETTINGS.baseUrl }, onSave, onClose: () => undefined })));
  const service = document.getElementById("settings-panel-service")!;
  const label = (start: string) => [...service.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(start))!;
  const apiKey = () => label("API 金鑰").querySelector("input") as HTMLInputElement;
  expect(apiKey().value).toBe("old-main-key");
  setInput(label("API 網址").querySelector("input") as HTMLInputElement, B);
  expect(apiKey().value).toBe("");
  // 產圖（網址空白＝上面的 AI 服務）讀模型清單
  const image = document.getElementById("settings-panel-image")!;
  await act(async () => ([...image.querySelectorAll("button")].find((b) => b.textContent?.trim() === "讀取模型清單") as HTMLButtonElement).click());
  expect(seen).toEqual([[`${B}/models`, undefined]]);
  act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "儲存") as HTMLButtonElement).click());
  expect(onSave.mock.calls[0][0]).toMatchObject({ baseUrl: B, apiKey: "", aiConsent: false });
});

it("上面的 AI 服務的網址沒有真的變（多打一個空白）：不清金鑰", () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  localStorage.setItem("wb.settingsTab.v1", "service");
  act(() => root!.render(createElement(SettingsDialog, { settings: { ...DEFAULT_SETTINGS, apiKey: "main" }, onSave: vi.fn(), onClose: () => undefined })));
  const service = document.getElementById("settings-panel-service")!;
  const label = (start: string) => [...service.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(start))!;
  setInput(label("API 網址").querySelector("input") as HTMLInputElement, `${DEFAULT_SETTINGS.baseUrl} `);
  expect((label("API 金鑰").querySelector("input") as HTMLInputElement).value).toBe("main");
});

it("subagent 第三輪 P2：「還原預設模型」把別家的網址改回 OpenRouter 時，金鑰也清掉；原本就是預設網址的照舊保留", () => {
  const openWith = (settings: Partial<Settings>) => {
    const onSave = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    localStorage.setItem("wb.settingsTab.v1", "service");
    act(() => root!.render(createElement(SettingsDialog, { settings: { ...DEFAULT_SETTINGS, ...settings }, onSave, onClose: () => undefined })));
    act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "還原預設模型") as HTMLButtonElement).click());
    act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "儲存") as HTMLButtonElement).click());
    return onSave.mock.calls[0][0] as Settings;
  };
  expect(openWith({ baseUrl: B, apiKey: "other-key" })).toMatchObject({ baseUrl: DEFAULT_SETTINGS.baseUrl, apiKey: "" });
  act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  expect(openWith({ baseUrl: `${DEFAULT_SETTINGS.baseUrl}/`, apiKey: "main" })).toMatchObject({ apiKey: "main" });
});

it("第四次複查 P2：「還原預設模型」只換模型（家教、各角色、上面的 AI 服務的網址；產圖用上面的 AI 服務時的產圖模型），自己架的服務、金鑰、上限等其他設定不動", async () => {
  const { keysToStore } = await import("../lib/secrets");
  const before: Settings = {
    ...DEFAULT_SETTINGS,
    apiKey: "main",
    agentModel: "x/tutor:free",
    redPenModel: "x/red:free",
    mentorModel: "x/mentor:free",
    imageUrl: A,
    imageKey: "image-key",
    imageModel: "sdxl",
    imageFormat: "openai",
    ttsService: "api",
    ttsUrl: "http://127.0.0.1:7500/v1",
    ttsKey: "tts-key",
    drawLimit: 9,
    imageLimit: 2,
    animLimit: 30,
    semanticEnabled: true,
    semanticUrl: "http://127.0.0.1:1234/v1",
    maxSteps: 20,
  };
  const onSave = vi.fn();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  localStorage.setItem("wb.settingsTab.v1", "service");
  act(() => root!.render(createElement(SettingsDialog, { settings: before, onSave, onClose: () => undefined })));
  act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "還原預設模型") as HTMLButtonElement).click());
  act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "儲存") as HTMLButtonElement).click());
  const after = onSave.mock.calls[0][0] as Settings;
  // 換回付費的預設模型
  expect(after).toMatchObject({ agentModel: DEFAULT_SETTINGS.agentModel, redPenModel: "", mentorModel: "", baseUrl: DEFAULT_SETTINGS.baseUrl, apiKey: "main" });
  // 其他不動：自己架的產圖服務（含它的模型）、朗讀服務、金鑰、上限、語意搜尋、每輪最多步驟
  expect(after).toMatchObject({ imageUrl: A, imageKey: "image-key", imageModel: "sdxl", imageFormat: "openai", ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsKey: "tts-key", drawLimit: 9, imageLimit: 2, animLimit: 30, semanticEnabled: true, semanticUrl: "http://127.0.0.1:1234/v1", maxSteps: 20 });
  // 不會刪掉自己架的服務的金鑰
  expect(keysToStore(before, after)).toEqual([]);
});

it("第四次複查 P2：「還原預設模型」時產圖用上面的 AI 服務：產圖模型換回預設", () => {
  const onSave = vi.fn();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  localStorage.setItem("wb.settingsTab.v1", "service");
  act(() => root!.render(createElement(SettingsDialog, { settings: { ...DEFAULT_SETTINGS, imageModel: "" }, onSave, onClose: () => undefined })));
  act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "還原預設模型") as HTMLButtonElement).click());
  act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "儲存") as HTMLButtonElement).click());
  expect(onSave.mock.calls[0][0]).toMatchObject({ imageModel: DEFAULT_SETTINGS.imageModel });
});

describe("第五次複查：還原預設模型前先看每個服務原本怎麼連", () => {
  const reset = async (settings: Partial<Settings>) => {
    const { withDefaultModels } = await import("./SettingsDialog");
    return withDefaultModels({ ...DEFAULT_SETTINGS, ...settings });
  };

  it("P2：語音辨識、朗讀、產圖的網址填成和上面的 AI 服務一樣（＝用上面的服務）：還原後網址留空，照樣跟著上面的服務", async () => {
    const after = await reset({ baseUrl: B, apiKey: "b-key", asrUrl: B, ttsUrl: `${B}/`, imageUrl: B, imageKey: "stale", imageModel: "b-image" });
    expect([after.asrUrl, after.ttsUrl, after.imageUrl]).toEqual(["", "", ""]);
    // 金鑰跟著網址一起清
    expect(after.imageKey).toBe("");
    expect(after.imageModel).toBe(DEFAULT_SETTINGS.imageModel);
  });

  it("P2：自己架的產圖服務剛好在 OpenRouter（上面的 AI 服務原本是別家）：還原後選好的產圖模型、格式不換掉", async () => {
    const after = await reset({ baseUrl: B, imageUrl: DEFAULT_SETTINGS.baseUrl, imageKey: "or-key", imageModel: "x/my-image", imageFormat: "openai" });
    expect([after.imageUrl, after.imageModel, after.imageFormat]).toEqual([DEFAULT_SETTINGS.baseUrl, "x/my-image", "openai"]);
  });

  it("P2：產圖用上面的 AI 服務、格式是 OpenAI：還原時格式也換回 OpenRouter（預設的產圖模型在 OpenRouter）", async () => {
    const after = await reset({ baseUrl: B, imageUrl: "", imageFormat: "openai", imageModel: "b-image" });
    expect([after.imageFormat, after.imageModel]).toEqual(["openrouter", DEFAULT_SETTINGS.imageModel]);
  });

  it("自己架的服務（網址和上面的不一樣）照舊不動", async () => {
    const after = await reset({ baseUrl: B, asrUrl: A, asrKey: "asr", ttsUrl: A, ttsKey: "tts", imageUrl: A, imageKey: "img", imageModel: "sdxl", imageFormat: "openai" });
    expect(after).toMatchObject({ asrUrl: A, asrKey: "asr", ttsUrl: A, ttsKey: "tts", imageUrl: A, imageKey: "img", imageModel: "sdxl", imageFormat: "openai" });
  });

  it("P3：上面的 AI 服務是 OpenRouter、只差結尾的斜線：同意和金鑰一樣保留", async () => {
    const after = await reset({ baseUrl: `${DEFAULT_SETTINGS.baseUrl}/`, apiKey: "main", aiConsent: true });
    expect([after.apiKey, after.aiConsent]).toEqual(["main", true]);
  });
});
