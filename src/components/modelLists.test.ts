// @vitest-environment jsdom
/**
 * 設定頁的「讀取聲音清單」「讀取模型清單」（2026-11-26 使用者回報）：
 * - 朗讀 API 的第一個聲音讀不到清單，第 2、3 個可以：清單原本用輸入框的 datalist，瀏覽器只列出含有欄位目前內容的選項，
 *   第一個聲音預設是 Kore（自己架的 Qwen3-TTS 沒有這個聲音）就一個都不列；第 2、3 個是空的才看得到全部。
 *   改成讀到之後旁邊出現選單，永遠列出全部；其他「讀取模型清單」一起改。
 * - 朗讀 API 的模型、強制對齊的模型也要能讀取模型清單。
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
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

function open(settings: Partial<Settings> = {}, tab = "media") {
  const onSave = vi.fn();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  localStorage.setItem("wb.settingsTab.v1", tab);
  act(() => root!.render(createElement(SettingsDialog, { settings: { ...DEFAULT_SETTINGS, ...settings }, onSave, onClose: () => undefined })));
  return { onSave, panel: () => document.getElementById(`settings-panel-${tab}`)! };
}
const save = () => act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "儲存") as HTMLButtonElement).click());
const button = (scope: Element, label: string) => [...scope.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement;
/** 讀取清單的按鈕：在 label 開頭是 field 的那個 label 裡 */
const labelOf = (scope: Element, field: string) => [...scope.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(field))!;
const picker = (scope: Element, name: string) => scope.querySelector(`select[aria-label="${name}"]`) as HTMLSelectElement | null;
/** legend 開頭是 legend 的那一組欄位 */
const box = (scope: Element, legend: string) => [...scope.querySelectorAll("fieldset")].find((f) => f.querySelector("legend")?.textContent?.startsWith(legend))!;
const options = (sel: HTMLSelectElement) => [...sel.options].map((o) => o.value).filter(Boolean);
const choose = (sel: HTMLSelectElement, v: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, v);
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });

const QWEN_VOICES = ["vivian", "serena", "uncle_fu", "dylan", "eric", "ryan", "aiden", "ono_anna", "sohee"];
/** 自己架的 Qwen3-TTS（實際的回應格式）、強制對齊、OpenRouter 的朗讀模型清單 */
function servers(urls: string[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      urls.push(url);
      if (url === "http://127.0.0.1:7500/v1/audio/voices") return new Response(JSON.stringify({ voices: QWEN_VOICES }));
      if (url === "http://127.0.0.1:7500/v1/models")
        return new Response(JSON.stringify({ object: "list", data: [{ id: "qwen/qwen3-tts-1.7b", voices: QWEN_VOICES }, { id: "qwen3-tts-1.7b", voices: QWEN_VOICES }] }));
      if (url === "http://127.0.0.1:7200/v1/models") return new Response(JSON.stringify({ object: "list", data: [{ id: "qwen3-forced-aligner-0.6b", task: "align" }] }));
      if (url === "https://openrouter.ai/api/v1/audio/speech/models") return new Response(JSON.stringify({ data: [{ id: "google/gemini-3.8-flash-lite-tts" }, { id: "qwen/qwen3-tts-1.7b" }] }));
      if (url === "http://127.0.0.1:7100/v1/models") return new Response(JSON.stringify({ data: [{ id: "qwen3-asr-1.7b" }, { id: "whisper-large" }] }));
      if (url === "http://127.0.0.1:1234/v1/models") return new Response(JSON.stringify({ data: [{ id: "qwen-4b" }, { id: "qwen-27b" }] }));
      return new Response("not found", { status: 404 });
    }),
  );
}

it("朗讀 API 的第一個聲音（預設 Kore）讀取聲音清單後，旁邊的選單列出全部聲音；第 2、3 個聲音也有；選了就填進去", async () => {
  const urls: string[] = [];
  servers(urls);
  const { onSave, panel: media } = open({ ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsModel: "qwen3-tts-1.7b" });
  const panel = () => box(media(), "🔊 朗讀");
  expect(picker(panel(), "從清單選聲音")).toBeNull();
  await act(async () => button(panel(), "讀取聲音清單").click());
  const first = picker(panel(), "從清單選聲音")!;
  expect(first, "第一個聲音沒有選單").not.toBeNull();
  // 欄位裡是 Kore（清單上沒有）：選單照樣列出全部，停在「從清單選」
  expect(options(first)).toEqual(QWEN_VOICES);
  expect(first.value).toBe("");
  choose(first, "serena");
  expect((labelOf(panel(), "聲音").querySelector("input") as HTMLInputElement).value).toBe("serena");
  // 欄位的值在清單上：選單停在那一個
  expect(picker(panel(), "從清單選聲音")!.value).toBe("serena");
  choose(picker(panel(), "從清單選第 2 個聲音")!, "uncle_fu");
  expect(options(picker(panel(), "從清單選第 3 個聲音")!)).toEqual(QWEN_VOICES);
  save();
  expect(onSave.mock.calls[0][0]).toMatchObject({ ttsVoice: "serena", ttsVoice2: "uncle_fu", ttsVoice3: "" });
  expect(urls).toEqual(["http://127.0.0.1:7500/v1/audio/voices"]);
  // 不再用 datalist（瀏覽器會照欄位的內容篩掉選項）
  expect(panel().querySelectorAll("datalist")).toHaveLength(0);
});

it("朗讀 API 的模型：讀取模型清單；自己架的服務讀 /models，選了就填進去", async () => {
  const urls: string[] = [];
  servers(urls);
  const { onSave, panel: media } = open({ ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1/" });
  const panel = () => box(media(), "🔊 朗讀");
  const model = labelOf(panel(), "模型");
  await act(async () => button(model, "讀取模型清單").click());
  expect(urls).toEqual(["http://127.0.0.1:7500/v1/models"]);
  const sel = picker(panel(), "從清單選朗讀模型")!;
  expect(options(sel)).toEqual(["qwen/qwen3-tts-1.7b", "qwen3-tts-1.7b"]);
  choose(sel, "qwen/qwen3-tts-1.7b");
  save();
  expect(onSave.mock.calls[0][0]).toMatchObject({ ttsModel: "qwen/qwen3-tts-1.7b" });
});

it("朗讀 API 用上面的 AI 服務（OpenRouter）：模型清單只讀朗讀的模型，帶上面的金鑰", async () => {
  const seen: Array<{ url: string; auth?: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      seen.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
      return new Response(JSON.stringify({ data: [{ id: "google/gemini-3.8-flash-lite-tts" }, { id: "qwen/qwen3-tts-1.7b" }] }));
    }),
  );
  const { panel: media } = open({ ttsService: "api", ttsUrl: "", apiKey: "主金鑰" });
  const panel = () => box(media(), "🔊 朗讀");
  await act(async () => button(labelOf(panel(), "模型"), "讀取模型清單").click());
  expect(seen).toEqual([{ url: "https://openrouter.ai/api/v1/audio/speech/models", auth: "Bearer 主金鑰" }]);
  expect(options(picker(panel(), "從清單選朗讀模型")!)).toEqual(["google/gemini-3.8-flash-lite-tts", "qwen/qwen3-tts-1.7b"]);
});

it("朗讀 API 填了別的網址：模型、聲音清單帶朗讀的金鑰，上面的 AI 服務金鑰不送過去", async () => {
  const seen: Array<{ url: string; auth?: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      seen.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
      return new Response(JSON.stringify({ data: [{ id: "m" }], voices: ["v"] }));
    }),
  );
  const { panel: media } = open({ ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsKey: "朗讀金鑰", apiKey: "主金鑰" });
  const panel = () => box(media(), "🔊 朗讀");
  await act(async () => button(labelOf(panel(), "模型"), "讀取模型清單").click());
  await act(async () => button(panel(), "讀取聲音清單").click());
  expect(seen).toEqual([
    { url: "http://127.0.0.1:7500/v1/models", auth: "Bearer 朗讀金鑰" },
    { url: "http://127.0.0.1:7500/v1/audio/voices", auth: "Bearer 朗讀金鑰" },
  ]);
});

it("強制對齊：填了網址才有模型欄與讀取模型清單；讀 /models，選了就填進去", async () => {
  const urls: string[] = [];
  servers(urls);
  const { onSave, panel } = open({ ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", alignUrl: "" });
  const alignBox = () => box(panel(), "動畫旁白的逐字時間");
  expect(button(alignBox(), "讀取模型清單")).toBeUndefined();
  const url = alignBox().querySelector("input") as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(url, "http://127.0.0.1:7200/v1");
    url.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button(alignBox(), "讀取模型清單").click());
  expect(urls).toEqual(["http://127.0.0.1:7200/v1/models"]);
  const sel = picker(alignBox(), "從清單選對齊模型")!;
  expect(options(sel)).toEqual(["qwen3-forced-aligner-0.6b"]);
  choose(sel, "qwen3-forced-aligner-0.6b");
  save();
  expect(onSave.mock.calls[0][0]).toMatchObject({ alignUrl: "http://127.0.0.1:7200/v1", alignModel: "qwen3-forced-aligner-0.6b" });
});

it("讀不到清單、清單是空的：說明讀的是聲音還是模型", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.endsWith("/audio/voices") ? new Response(JSON.stringify({ voices: [] })) : new Response("x", { status: 500 }))));
  const { panel: media } = open({ ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1" });
  const panel = () => box(media(), "🔊 朗讀");
  await act(async () => button(panel(), "讀取聲音清單").click());
  expect(labelOf(panel(), "聲音").textContent).toContain("服務沒有回傳任何聲音。");
  await act(async () => button(labelOf(panel(), "模型"), "讀取模型清單").click());
  expect(labelOf(panel(), "模型").textContent).toContain("讀不到模型清單：服務回應 500");
});

it("服務回傳重複的名稱：選單只列一次", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ voices: ["vivian", "serena", "vivian"] }))));
  const { panel: media } = open({ ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1" });
  await act(async () => button(box(media(), "🔊 朗讀"), "讀取聲音清單").click());
  const sel = picker(media(), "從清單選聲音")!;
  expect(options(sel)).toEqual(["vivian", "serena"]);
  expect(sel.options[0].textContent).toBe("從清單選（2 個）");
});

it("其他讀取模型清單（語音辨識、LLM 校稿）也用選單：欄位已經有值時照樣列出全部", async () => {
  const urls: string[] = [];
  servers(urls);
  const { onSave, panel } = open({ speechMode: "asr", asrUrl: "http://127.0.0.1:7100/v1", asrModel: "qwen3-asr-1.7b", proofEnabled: true, proofUrl: "http://127.0.0.1:1234/v1", proofModel: "qwen-4b" });
  await act(async () => button(labelOf(box(panel(), "語音辨識服務"), "模型"), "讀取模型清單").click());
  const asr = picker(panel(), "從清單選語音辨識模型")!;
  expect(options(asr)).toEqual(["qwen3-asr-1.7b", "whisper-large"]);
  expect(asr.value).toBe("qwen3-asr-1.7b");
  choose(asr, "whisper-large");
  await act(async () => button(labelOf(panel(), "模型（建議用 instruct"), "讀取模型清單").click());
  const proof = picker(panel(), "從清單選校稿模型")!;
  expect(options(proof)).toEqual(["qwen-4b", "qwen-27b"]);
  choose(proof, "qwen-27b");
  save();
  expect(onSave.mock.calls[0][0]).toMatchObject({ asrModel: "whisper-large", proofModel: "qwen-27b" });
});

it("語意搜尋的向量模型、Rerank 模型也用選單", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "embed-a" }, { id: "embed-b" }] }))));
  const { onSave, panel } = open(
    { semanticEnabled: true, semanticUrl: "http://127.0.0.1:1234/v1", semanticModel: "embed-a", rerankEnabled: true, rerankUrl: "http://127.0.0.1:1234/v1", rerankModel: "x" },
    "semantic",
  );
  await act(async () => button(labelOf(panel(), "模型"), "讀取模型清單").click());
  choose(picker(panel(), "從清單選向量模型")!, "embed-b");
  await act(async () => button(labelOf(panel(), "模型（建議用 instruct"), "讀取模型清單").click());
  choose(picker(panel(), "從清單選 Rerank 模型")!, "embed-a");
  save();
  expect(onSave.mock.calls[0][0]).toMatchObject({ semanticModel: "embed-b", rerankModel: "embed-a" });
  expect(panel().querySelectorAll("datalist")).toHaveLength(0);
});

// ---------------------------------------------------------------------------
// 第一次複查（2026-11-26）
// ---------------------------------------------------------------------------

/** 改欄位（React 受控的 input） */
const typeInto = (input: HTMLInputElement, v: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, v);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

/** 可以控制每個請求什麼時候回來的假服務：OpenRouter 的模型資料（聲音照模型不同） */
function slowServer() {
  const waiting: Array<{ url: string; resolve: () => void }> = [];
  const voicesOf = (url: string) => (url.endsWith("/a-tts") ? ["A1", "A2"] : ["B1", "B2", "B3"]);
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (url: string) =>
        new Promise<Response>((done) => waiting.push({ url, resolve: () => done(new Response(JSON.stringify({ output_modalities: [{ type: "speech", supported_parameters: { voice: { type: "enum", values: voicesOf(url) } } }] }))) })),
    ),
  );
  return {
    /** 讓網址結尾是 tail 的請求回來 */
    finish: async (tail: string) => {
      const at = waiting.findIndex((w) => w.url.endsWith(tail));
      expect(at, tail).toBeGreaterThanOrEqual(0);
      const [w] = waiting.splice(at, 1);
      await act(async () => w.resolve());
    },
  };
}

it("第一次複查 P2：換了朗讀模型，舊模型的聲音清單不顯示、不能選（要重新讀）", async () => {
  const srv = slowServer();
  const { panel: media } = open({ ttsService: "api", ttsUrl: "", apiKey: "主金鑰", ttsModel: "x/a-tts" });
  const panel = () => box(media(), "🔊 朗讀");
  await act(async () => button(panel(), "讀取聲音清單").click());
  await srv.finish("/a-tts");
  expect(options(picker(panel(), "從清單選聲音")!)).toEqual(["A1", "A2"]);
  typeInto(labelOf(panel(), "模型").querySelector("input") as HTMLInputElement, "x/b-tts");
  expect(picker(panel(), "從清單選聲音"), "換了模型還留著舊模型的聲音").toBeNull();
  expect(picker(panel(), "從清單選第 2 個聲音")).toBeNull();
  // 換回原本的模型：那份清單還是對的，照樣顯示
  typeInto(labelOf(panel(), "模型").querySelector("input") as HTMLInputElement, "x/a-tts");
  expect(options(picker(panel(), "從清單選聲音")!)).toEqual(["A1", "A2"]);
});

it("第一次複查 P2：先讀模型 A 的聲音、換成 B 再讀，A 晚回來不蓋掉 B 的清單", async () => {
  const srv = slowServer();
  const { onSave, panel: media } = open({ ttsService: "api", ttsUrl: "", apiKey: "主金鑰", ttsModel: "x/a-tts" });
  const panel = () => box(media(), "🔊 朗讀");
  await act(async () => button(panel(), "讀取聲音清單").click());
  await srv.finish("/a-tts");
  typeInto(labelOf(panel(), "模型").querySelector("input") as HTMLInputElement, "x/b-tts");
  await act(async () => button(panel(), "讀取聲音清單").click());
  // B 還在讀：不顯示 A 的清單（不能當成 B 的）
  expect(picker(panel(), "從清單選聲音"), "讀 B 的時候顯示 A 的清單").toBeNull();
  // 換回 A 再讀一次（還沒回來），又換成 B：之後 A 這次的回應晚到也不蓋掉 B
  typeInto(labelOf(panel(), "模型").querySelector("input") as HTMLInputElement, "x/a-tts");
  await act(async () => button(panel(), "讀取聲音清單").click());
  typeInto(labelOf(panel(), "模型").querySelector("input") as HTMLInputElement, "x/b-tts");
  await act(async () => button(panel(), "讀取聲音清單").click());
  await srv.finish("/b-tts");
  await srv.finish("/b-tts");
  expect(options(picker(panel(), "從清單選聲音")!)).toEqual(["B1", "B2", "B3"]);
  await srv.finish("/a-tts");
  expect(options(picker(panel(), "從清單選聲音")!), "A 晚回來蓋掉了 B").toEqual(["B1", "B2", "B3"]);
  choose(picker(panel(), "從清單選聲音")!, "B2");
  save();
  expect(onSave.mock.calls[0][0]).toMatchObject({ ttsModel: "x/b-tts", ttsVoice: "B2" });
});

it("第一次複查 P2：同一個來源讀兩次，先送出的晚回來也不蓋掉後來的", async () => {
  const waiting: Array<(r: Response) => void> = [];
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((done) => waiting.push(done))));
  const { panel } = open({ speechMode: "asr", asrUrl: "http://127.0.0.1:7100/v1" });
  const asrBox = () => box(panel(), "語音辨識服務");
  await act(async () => button(labelOf(asrBox(), "模型"), "讀取模型清單").click());
  await act(async () => button(labelOf(asrBox(), "模型"), "讀取模型清單").click());
  await act(async () => waiting[1](new Response(JSON.stringify({ data: [{ id: "new" }] }))));
  await act(async () => waiting[0](new Response(JSON.stringify({ data: [{ id: "old" }] }))));
  expect(options(picker(asrBox(), "從清單選語音辨識模型")!)).toEqual(["new"]);
  // 先送出的失敗晚回來：也不蓋掉
  await act(async () => button(labelOf(asrBox(), "模型"), "讀取模型清單").click());
  await act(async () => button(labelOf(asrBox(), "模型"), "讀取模型清單").click());
  await act(async () => waiting[3](new Response(JSON.stringify({ data: [{ id: "newer" }] }))));
  await act(async () => waiting[2](new Response("x", { status: 500 })));
  expect(options(picker(asrBox(), "從清單選語音辨識模型")!)).toEqual(["newer"]);
  expect(labelOf(asrBox(), "模型").textContent).not.toContain("讀不到");
});

it("第一次複查 P2：換了金鑰，讀到的清單也不顯示（要重新讀）", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "m1" }], voices: ["v1"] }))));
  const { panel: media } = open({ ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", ttsKey: "k1" });
  const panel = () => box(media(), "🔊 朗讀");
  await act(async () => button(labelOf(panel(), "模型"), "讀取模型清單").click());
  await act(async () => button(panel(), "讀取聲音清單").click());
  expect(picker(panel(), "從清單選朗讀模型")).not.toBeNull();
  expect(picker(panel(), "從清單選聲音")).not.toBeNull();
  typeInto(panel().querySelector('input[type="password"]') as HTMLInputElement, "k2");
  expect(picker(panel(), "從清單選朗讀模型")).toBeNull();
  expect(picker(panel(), "從清單選聲音")).toBeNull();
});

it("第一次複查 P2：其他清單換了網址也不留舊的（對齊服務、語音辨識、校稿、朗讀模型）", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "m1" }] }))));
  const { panel } = open({ speechMode: "asr", asrUrl: "http://127.0.0.1:7100/v1", proofEnabled: true, proofUrl: "http://127.0.0.1:1234/v1", ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", alignUrl: "http://127.0.0.1:7200/v1" });
  const cases: Array<[string, () => Element, string, string]> = [
    ["語音辨識", () => box(panel(), "語音辨識服務"), "從清單選語音辨識模型", "網址"],
    ["校稿", () => box(panel(), "LLM 校稿"), "從清單選校稿模型", "校稿服務網址"],
    ["朗讀模型", () => box(panel(), "🔊 朗讀"), "從清單選朗讀模型", "網址（空白＝用上面的 AI 服務）"],
    ["對齊", () => box(panel(), "動畫旁白的逐字時間"), "從清單選對齊模型", "網址（強制對齊"],
  ];
  for (const [name, scope, pick, urlLabel] of cases) {
    const readBtn = [...scope().querySelectorAll("label")].filter((l) => l.textContent?.trim().startsWith("模型")).map((l) => button(l, "讀取模型清單")).find(Boolean)!;
    await act(async () => readBtn.click());
    expect(picker(scope(), pick), name).not.toBeNull();
    typeInto(labelOf(scope(), urlLabel).querySelector("input") as HTMLInputElement, "http://127.0.0.1:9999/v1");
    expect(picker(scope(), pick), `${name}：換了網址還留著舊的清單`).toBeNull();
  }
});

it("第一次複查 P3：讀模型清單時服務回應錯誤（例如 404 加 JSON 的錯誤說明）：說讀不到與狀態碼，不說清單是空的", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "not found" } }), { status: 404 })));
  const { panel } = open({ ttsService: "api", ttsUrl: "http://127.0.0.1:7500/v1", alignUrl: "http://127.0.0.1:7200/v1", speechMode: "asr", asrUrl: "http://127.0.0.1:7100/v1" });
  const align = () => labelOf(box(panel(), "動畫旁白的逐字時間"), "模型");
  await act(async () => button(align(), "讀取模型清單").click());
  expect(align().textContent).toContain("讀不到模型清單：服務回應 404");
  expect(align().textContent).not.toContain("沒有回傳任何模型");
  const asr = () => labelOf(box(panel(), "語音辨識服務"), "模型");
  await act(async () => button(asr(), "讀取模型清單").click());
  expect(asr().textContent).toContain("讀不到模型清單：服務回應 404");
});

it("第一次複查 P3：向量模型的清單一樣看狀態碼", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })));
  const { panel } = open({ semanticEnabled: true, semanticUrl: "http://127.0.0.1:1234/v1" }, "semantic");
  const model = () => labelOf(panel(), "模型");
  await act(async () => button(model(), "讀取模型清單").click());
  expect(model().textContent).toContain("讀不到模型清單：服務回應 401");
});

// ---------------------------------------------------------------------------
// 第二次複查（2026-11-26）
// ---------------------------------------------------------------------------

/** 欄位下面「清單上沒有這個…」的提示 */
const missingHint = (scope: Element) => scope.querySelector(".list-missing")?.textContent ?? null;

it("第二次複查 P3：讀到清單後，欄位的名稱不在清單上時提示（例如預設的 Kore、換模型前選的角色聲音）；空白的不提示", async () => {
  const srv = slowServer();
  const { panel: media } = open({ ttsService: "api", ttsUrl: "", apiKey: "主金鑰", ttsModel: "x/b-tts", ttsVoice: "Kore", ttsVoice2: "A2", ttsVoice3: "" });
  const panel = () => box(media(), "🔊 朗讀");
  const voice1 = () => labelOf(panel(), "聲音");
  const voiceRow = (n: number) => picker(panel(), `從清單選第 ${n} 個聲音`)?.parentElement ?? null;
  // 還沒讀：不提示
  expect(missingHint(voice1())).toBeNull();
  await act(async () => button(panel(), "讀取聲音清單").click());
  await srv.finish("/b-tts");
  expect(missingHint(voice1())).toBe("清單上沒有這個聲音");
  expect(missingHint(voiceRow(2)!)).toBe("清單上沒有這個聲音");
  expect(missingHint(voiceRow(3)!), "空白（不用）的不提示").toBeNull();
  // 選了清單上的：提示消失；手動打清單上沒有的照樣可以，只是提示
  choose(picker(panel(), "從清單選聲音")!, "B1");
  expect(missingHint(voice1())).toBeNull();
  choose(picker(panel(), "從清單選第 2 個聲音")!, "B3");
  expect(missingHint(voiceRow(2)!)).toBeNull();
  typeInto(voice1().querySelector("input") as HTMLInputElement, "my-clone");
  expect(missingHint(voice1())).toBe("清單上沒有這個聲音");
  expect((voice1().querySelector("input") as HTMLInputElement).value).toBe("my-clone");
});

it("第二次複查 P3：模型欄位也一樣（清單上沒有這個模型）", async () => {
  const urls: string[] = [];
  servers(urls);
  const { panel } = open({ speechMode: "asr", asrUrl: "http://127.0.0.1:7100/v1", asrModel: "qwen3-asr-1.7b" });
  const model = () => labelOf(box(panel(), "語音辨識服務"), "模型");
  await act(async () => button(model(), "讀取模型清單").click());
  expect(missingHint(model())).toBeNull();
  typeInto(model().querySelector("input") as HTMLInputElement, "qwen3-asr-0.6b");
  expect(missingHint(model())).toBe("清單上沒有這個模型");
  typeInto(model().querySelector("input") as HTMLInputElement, "");
  expect(missingHint(model()), "空白（用預設）的不提示").toBeNull();
});

it("第二次複查 P3：提示自己一行（不把按鈕擠到下一行）", () => {
  const css = readFileSync("src/styles.css", "utf8");
  const at = css.indexOf("\n.form .row .list-missing {");
  expect(at).toBeGreaterThanOrEqual(0);
  const rule = css.slice(at, css.indexOf("}", at));
  expect(rule).toMatch(/flex-basis: 100%;/);
  expect(rule).toMatch(/order: 1;/);
});
