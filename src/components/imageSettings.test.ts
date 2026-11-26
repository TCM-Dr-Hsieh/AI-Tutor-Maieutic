// @vitest-environment jsdom
/**
 * 設定頁的「🖼 圖片與動畫」（2026-11-26 使用者定案）：每一輪的次數上限（1～50）、產圖服務（網址、格式、金鑰、同意）、
 * 產圖模型（讀取模型清單）；「🆓 使用免費模型」不清掉另外的產圖服務的模型。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import SettingsDialog, { withFreePreset } from "./SettingsDialog";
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
  localStorage.setItem("wb.settingsTab.v1", "image");
  act(() => root!.render(createElement(SettingsDialog, { settings: { ...DEFAULT_SETTINGS, apiKey: "main-key", ...settings }, onSave, onClose: () => undefined })));
  return { onSave };
}
const panel = () => document.getElementById("settings-panel-image")!;
const text = () => panel().textContent ?? "";
const labelOf = (start: string) => [...panel().querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(start))!;
const input = (start: string) => labelOf(start).querySelector("input") as HTMLInputElement;
const setInput = (el: HTMLInputElement, v: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const setSelect = (el: HTMLSelectElement, v: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
const blur = (el: HTMLElement) => act(() => el.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
const save = () => act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "儲存") as HTMLButtonElement).click());
const button = (label: string) => [...panel().querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement;
const picker = () => panel().querySelector('select[aria-label="從清單選產圖模型"]') as HTMLSelectElement | null;

it("每一輪的次數上限：預設 4、4、10；超出 1～50 時離開欄位就收回範圍，清空或填 0 回到預設；儲存帶著", () => {
  const { onSave } = open();
  expect([input("畫圖").value, input("AI 產圖（").value, input("動畫").value]).toEqual(["4", "4", "10"]);
  setInput(input("畫圖"), "60");
  blur(input("畫圖"));
  // 清空（第一次檢查 P3：原本變成 1）
  setInput(input("AI 產圖（"), "");
  blur(input("AI 產圖（"));
  setInput(input("動畫"), "0");
  blur(input("動畫"));
  expect([input("畫圖").value, input("AI 產圖（").value, input("動畫").value]).toEqual(["50", "4", "10"]);
  save();
  expect(onSave.mock.calls[0][0]).toMatchObject({ drawLimit: 50, imageLimit: 4, animLimit: 10 });
});

it("網址空白：用上面的 AI 服務（沒有金鑰欄）；讀取模型清單只列 OpenRouter 的產圖模型、帶上面的金鑰；選了就填進去", async () => {
  const seen: Array<[string, string | undefined]> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      seen.push([url, (init?.headers as Record<string, string> | undefined)?.Authorization]);
      return new Response(JSON.stringify({ data: [{ id: "bytedance-seed/seedream-5-5" }, { id: "qwen/qwen-image-2.1-turbo" }] }));
    }),
  );
  const { onSave } = open();
  expect(text()).toContain("用上面的 AI 服務的金鑰與同意");
  expect(panel().querySelector('input[type="password"]')).toBeNull();
  await act(async () => button("讀取模型清單").click());
  expect(seen).toEqual([["https://openrouter.ai/api/v1/models?output_modalities=image", "Bearer main-key"]]);
  setSelect(picker()!, "qwen/qwen-image-2.1-turbo");
  save();
  expect(onSave.mock.calls[0][0]).toMatchObject({ imageModel: "qwen/qwen-image-2.1-turbo", imageUrl: "", imageFormat: "openrouter" });
});

it("另外的本機服務：出現金鑰欄、不用同意；格式選 OpenAI；讀 /models、帶產圖的金鑰；儲存帶著這些設定", async () => {
  const seen: Array<[string, string | undefined]> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      seen.push([url, (init?.headers as Record<string, string> | undefined)?.Authorization]);
      return new Response(JSON.stringify({ data: [{ id: "sdxl" }] }));
    }),
  );
  const { onSave } = open();
  setInput(input("網址（空白＝用上面的 AI 服務）"), "http://127.0.0.1:7860/v1");
  setInput(panel().querySelector('input[type="password"]') as HTMLInputElement, "image-key");
  expect(text()).not.toContain("我同意把產圖的描述");
  setSelect(labelOf("格式").querySelector("select")!, "openai");
  await act(async () => button("讀取模型清單").click());
  expect(seen).toEqual([["http://127.0.0.1:7860/v1/models", "Bearer image-key"]]);
  setSelect(picker()!, "sdxl");
  save();
  expect(onSave.mock.calls[0][0]).toMatchObject({ imageUrl: "http://127.0.0.1:7860/v1", imageKey: "image-key", imageFormat: "openai", imageModel: "sdxl" });
});

it("另外的外部服務：要打勾同意（綁網址）", () => {
  const { onSave } = open();
  setInput(input("網址（空白＝用上面的 AI 服務）"), "https://images.example.com/v1");
  const consent = [...panel().querySelectorAll('input[type="checkbox"]')].find((c) => c.closest("label")?.textContent?.includes("我同意把產圖的描述與參考圖")) as HTMLInputElement;
  expect(consent.checked).toBe(false);
  act(() => consent.click());
  save();
  expect(onSave.mock.calls[0][0]).toMatchObject({ imageUrl: "https://images.example.com/v1", imageConsentUrl: "https://images.example.com/v1" });
});

it("免費模式、用上面的 AI 服務：說明不能用上面 AI 服務的產圖，填自己架的網址就能用", () => {
  open({ agentModel: "x/y:free", imageModel: "" });
  expect(text()).toContain("免費模式不能用上面 AI 服務的產圖");
});

it("「🆓 使用免費模型」：用上面的 AI 服務時清掉產圖模型；另外的產圖服務照舊", () => {
  const preset = { agentModel: "x/y:free", roles: {} } as Parameters<typeof withFreePreset>[1];
  expect(withFreePreset({ ...DEFAULT_SETTINGS, imageModel: "seedream" }, preset).imageModel).toBe("");
  expect(withFreePreset({ ...DEFAULT_SETTINGS, imageModel: "sdxl", imageUrl: "http://127.0.0.1:7860/v1" }, preset).imageModel).toBe("sdxl");
});

it("複查 P2：換了產圖服務的網址，原本的金鑰清掉（不帶到新的服務：讀模型清單、產圖都不會送出舊金鑰）", async () => {
  const seen: Array<[string, string | undefined]> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      seen.push([url, (init?.headers as Record<string, string> | undefined)?.Authorization]);
      return new Response(JSON.stringify({ data: [{ id: "m" }] }));
    }),
  );
  const { onSave } = open({ imageUrl: "http://127.0.0.1:7860/v1", imageKey: "key-for-a" });
  expect((panel().querySelector('input[type="password"]') as HTMLInputElement).value).toBe("key-for-a");
  setInput(input("網址（空白＝用上面的 AI 服務）"), "https://images-b.example.com/v1");
  expect((panel().querySelector('input[type="password"]') as HTMLInputElement).value).toBe("");
  await act(async () => button("讀取模型清單").click());
  expect(seen).toEqual([["https://images-b.example.com/v1/models", undefined]]);
  save();
  expect(onSave.mock.calls[0][0]).toMatchObject({ imageUrl: "https://images-b.example.com/v1", imageKey: "" });
});

it("複查 P2：網址沒有真的變（例如多打一個空白）不清金鑰", () => {
  open({ imageUrl: "http://127.0.0.1:7860/v1", imageKey: "key-for-a" });
  setInput(input("網址（空白＝用上面的 AI 服務）"), "http://127.0.0.1:7860/v1 ");
  expect((panel().querySelector('input[type="password"]') as HTMLInputElement).value).toBe("key-for-a");
});

it("「🆓 使用免費模型」的確認視窗：只說上面 AI 服務的產圖不能用，另外的產圖服務照常（第二次檢查 P3）", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/components/SettingsDialog.tsx", "utf8");
  expect(src).toContain("不能用的功能：用上面的 AI 服務的 AI 產圖、AI 美化、AI 微調（沒有免費的產圖模型；另外填網址的產圖服務照常）");
  expect(src).not.toContain("<li>不能用的功能：AI 產圖、");
});
