// @vitest-environment jsdom
/**
 * 設定頁分標籤（SPEC §16.1，2026-11-24）：8 個標籤（2026-11-29 加「ℹ 關於」）、記住上次的標籤、方向鍵切換、每一項都在某個標籤裡；
 * 語意搜尋標籤的 LLM Rerank：Rerank 數量的提醒與儲存時的調整。
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import SettingsDialog, { loadSettingsTab, SETTINGS_TABS } from "./SettingsDialog";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  localStorage.clear();
});

function open(settings: Partial<Settings> = {}, onSave = vi.fn()) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(SettingsDialog, { settings: { ...DEFAULT_SETTINGS, ...settings }, onSave, onClose: () => undefined })));
  return { onSave };
}
const tab = (label: string) => [...document.querySelectorAll('[role="tab"]')].find((b) => b.textContent?.includes(label)) as HTMLButtonElement;
const panelText = () => document.querySelector('[role="tabpanel"]:not([hidden])')?.textContent ?? "";
const setNumber = (label: string, v: string) => {
  const input = [...document.querySelectorAll('[role="tabpanel"]:not([hidden]) input[type="number"]')].find((i) => i.closest("label")?.textContent?.includes(label)) as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, v);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("設定頁的標籤", () => {
  it("8 個標籤；第一次打開是 AI 服務；每個標籤只顯示自己的內容", () => {
    open();
    expect([...document.querySelectorAll('[role="tab"]')].map((b) => b.textContent)).toEqual(SETTINGS_TABS.map((x) => x.label));
    expect(tab("AI 服務").getAttribute("aria-selected")).toBe("true");
    expect(panelText()).toContain("API 金鑰");
    expect(panelText()).toContain("我同意把題目、白板內容與對話送到上面的 AI 服務處理");
    expect(panelText()).not.toContain("語音輸入");
    const want: Record<string, string[]> = {
      "AI 行為": ["嚴格模式", "工具呼叫協定", "每輪最多步驟", "AI 每次讀取的字數上限", "上下文壓縮門檻", "PubChem"],
      // 2026-11-26：產圖模型從「AI 服務」搬過來，加上每一輪的次數上限與產圖服務
      圖片與動畫: ["每一輪的次數上限", "畫圖（1～50）", "AI 產圖（1～50）", "動畫（1～50）", "產圖模型", "讀取模型清單"],
      語意搜尋: ["開啟語意搜尋"],
      語音與影片: ["語音輸入", "AI 看影片"],
      Python: ["Python 資料分析"],
      外觀與休息: ["外觀", "休息提醒"],
      // 2026-11-29：版本、版權、授權、第三方開源套件
      關於: ["© 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)", "GPL-3.0", "第三方開源套件"],
      "AI 服務": ["API 金鑰", "API 網址", "家教 agent 模型", "使用免費模型", "各角色模型"],
    };
    for (const [label, texts] of Object.entries(want)) {
      act(() => tab(label).click());
      expect(tab(label).getAttribute("aria-selected")).toBe("true");
      for (const t of texts) expect(panelText(), `${label}：${t}`).toContain(t);
    }
    // 產圖模型不在「AI 服務」了
    expect(panelText()).not.toContain("產圖模型");
  });

  it("記住上次看的標籤（這台裝置）；方向鍵、Home、End 切換", () => {
    open();
    act(() => tab("語意搜尋").click());
    expect(loadSettingsTab()).toBe("semantic");
    act(() => root!.unmount());
    root = null;
    open();
    expect(tab("語意搜尋").getAttribute("aria-selected")).toBe("true");
    act(() => tab("語意搜尋").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    expect(tab("語音與影片").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tab("語音與影片"));
    act(() => tab("語音與影片").dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })));
    expect(tab("關於").getAttribute("aria-selected")).toBe("true");
    act(() => tab("關於").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    expect(tab("AI 服務").getAttribute("aria-selected")).toBe("true");
    localStorage.setItem("wb.settingsTab.v1", "不存在的");
    expect(loadSettingsTab()).toBe("service");
  });

  it("每一項原本的設定都還在某個標籤裡（只搬位置）", () => {
    const src = readFileSync("src/components/SettingsDialog.tsx", "utf8");
    for (const key of ["apiKey", "agentModel", "redPenModel", "mentorModel", "protocol", "maxSteps", "readLimit", "contextLimit", "aiConsent", "pubchem", "videoInput", "videoAsr", "breakEnabled", "strictMode"])
      expect(src, key).toMatch(new RegExp(`up\\("${key}"`));
    expect(src).toContain("setBaseUrl(e.target.value.trim())");
    expect(src).toContain("<SemanticSettings s={s} up={up} />");
    // 語音的設定搬到 VoiceSettings（2026-11-24：語音辨識服務、LLM 校稿）
    expect(src).toContain("<VoiceSettings s={s} up={up} />");
    const voice = readFileSync("src/components/VoiceSettings.tsx", "utf8");
    // 網址欄改用 changeServiceUrl（換網址清掉金鑰，2026-11-26）
    const sets = (key: string) => new RegExp(`(up\\(|changeServiceUrl\\(s, up, )"${key}"`);
    for (const key of ["speechMode", "asrUrl", "asrModel", "asrKey", "asrContext", "proofEnabled"]) expect(voice, key).toMatch(sets(key));
    expect(src).toContain("<PythonSettings");
    expect(src).toContain("<AppearanceSettings");
    // 產圖模型搬到「🖼 圖片與動畫」（2026-11-26）
    expect(src).toContain("<ImageSettings s={s} up={up} />");
    const image = readFileSync("src/components/ImageSettings.tsx", "utf8");
    for (const key of ["imageModel", "imageUrl", "imageFormat", "imageKey", "imageConsentUrl"]) expect(image, key).toMatch(sets(key));
  });

  it("勾選框在說明的左邊：.form 裡的 inline-check 改回橫排；沒選到的標籤藏起來", () => {
    const css = readFileSync("src/app/app.css", "utf8");
    expect(css).toMatch(/\.form label\.inline-check \{\s+flex-direction: row;/);
    expect(css).toMatch(/\.settings-panel > \[role="tabpanel"\]\[hidden\] \{\s+display: none;/);
  });

  it("第一輪複查：切標籤不卸載內容（Python 的預先下載不會被中止）；只有目前的標籤顯示", () => {
    open();
    const panels = () => [...document.querySelectorAll('[role="tabpanel"]')];
    expect(panels()).toHaveLength(8);
    expect(panels().filter((p) => !(p as HTMLElement).hidden)).toHaveLength(1);
    const python = document.getElementById("settings-panel-python")!;
    act(() => tab("Python").click());
    expect(python.hidden).toBe(false);
    act(() => tab("外觀與休息").click());
    // 同一個元素還在（沒有卸載），只是藏起來
    expect(document.getElementById("settings-panel-python")).toBe(python);
    expect(python.hidden).toBe(true);
    expect(python.textContent).toContain("Python 資料分析");
  });
});

describe("語意搜尋標籤的 LLM Rerank", () => {
  it("開關在說明的前面；Rerank 數量不大於匯入片段數量時提醒，儲存時調成匯入片段數量 + 1", () => {
    localStorage.setItem("wb.settingsTab.v1", "semantic");
    const { onSave } = open({ semanticEnabled: true, semanticModel: "e", rerankEnabled: true, rerankModel: "r" });
    const sw = [...document.querySelectorAll(".feature-switch")].map((l) => l.firstElementChild?.tagName);
    expect(sw).toEqual(["INPUT", "INPUT"]);
    expect(panelText()).toContain("Rerank 數量（11～100）");
    expect(panelText()).not.toContain("儲存時會調成");
    setNumber("Rerank 數量", "8");
    expect(panelText()).toContain("Rerank 數量要大於匯入片段數量（10），儲存時會調成 11。");
    setNumber("並行數", "50");
    act(() => ([...document.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "儲存") as HTMLButtonElement).click());
    const saved = onSave.mock.calls[0][0] as Settings;
    expect(saved.rerankCount).toBe(11);
    expect(saved.rerankConcurrency).toBe(20);
    expect(saved.rerankEnabled).toBe(true);
  });

  it("Rerank 關閉時細項收起來；外部服務要另外同意", () => {
    localStorage.setItem("wb.settingsTab.v1", "semantic");
    open({ semanticEnabled: true, semanticModel: "e" });
    expect(panelText()).toContain("開啟 LLM Rerank");
    expect(panelText()).not.toContain("Rerank 數量（");
    act(() => root!.unmount());
    root = null;
    open({ semanticEnabled: true, semanticModel: "e", rerankEnabled: true, rerankModel: "r", rerankUrl: "https://example.com/v1" });
    expect(panelText()).toContain("送到這個 Rerank 服務（不是本機的服務）");
  });
});
