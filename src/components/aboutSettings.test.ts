// @vitest-environment jsdom
/**
 * 設定的「ℹ 關於」標籤（SPEC §16.1，2026-11-29）：版本與提交、版權、原始碼與回報問題、GPL-3.0 的白話說明與全文、
 * AI 產生的內容、第三方開源套件清單（打包時產生；開發模式沒有）。
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../platform/openExternal", () => ({ openExternal: vi.fn(async () => undefined) }));
import { openExternal } from "../platform/openExternal";
import AboutSettings from "./AboutSettings";
import type { LicenseList } from "../lib/thirdPartyLicenses";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const REPO = "https://github.com/TCM-Dr-Hsieh/AI-Tutor-Maieutic";
const version = (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version;
const LIST: LicenseList = {
  texts: ["MIT text of react", "Apache text"],
  npm: [
    { name: "pdfjs-dist", version: "5.0.0", license: "Apache-2.0", files: [{ name: "LICENSE", text: 1 }] },
    { name: "react", version: "19.3.1", license: "MIT", files: [{ name: "LICENSE", text: 0 }], source: ["https://github.com/facebook/react", "https://www.npmjs.com/package/react/v/19.3.1"] },
  ],
  cargo: [
    { name: "tauri", version: "2.9.0", license: "Apache-2.0 OR MIT", files: [{ name: "LICENSE_APACHE-2.0", text: 1 }] },
    { name: "ring", version: "0.17.0", license: "", files: [] },
  ],
};

let root: Root | null = null;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify(LIST), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.mocked(openExternal).mockClear();
});

async function open(props: Parameters<typeof AboutSettings>[0] = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(AboutSettings, props)));
  await act(async () => undefined);
}
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label)) as HTMLButtonElement;
const details = (label: string) => [...document.querySelectorAll("details")].find((d) => d.querySelector("summary")?.textContent?.includes(label)) as HTMLDetailsElement;
/** 等非同步載入（例如授權全文的動態載入）畫上去 */
async function until(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i++) await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
}
async function toggle(d: HTMLDetailsElement) {
  await act(async () => {
    d.open = !d.open;
    d.dispatchEvent(new Event("toggle"));
  });
  await act(async () => undefined);
}

describe("關於：版本、版權、原始碼", () => {
  it("版本照 package.json、提交編號（連到 GitHub），沒有打包時間；版權寫上全名", async () => {
    await open({ commit: "abc1234" });
    expect(text()).toContain(`版本 ${version}`);
    expect(text()).toContain("提交 abc1234");
    expect(text()).toContain("© 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)");
    expect(text()).not.toContain("打包");
    act(() => button("abc1234").click());
    expect(openExternal).toHaveBeenLastCalledWith(`${REPO}/commit/abc1234`);
    // 連結會開系統瀏覽器：滑鼠移上去有說明
    expect(button("abc1234").title).toBe("用瀏覽器開啟");
    act(() => button("原始碼").click());
    expect(openExternal).toHaveBeenLastCalledWith(REPO);
    act(() => button("回報問題").click());
    expect(openExternal).toHaveBeenLastCalledWith(`${REPO}/issues`);
  });

  it("沒有提交編號（不在 git 裡打包，例如原始碼壓縮檔）：只顯示版本", async () => {
    await open({ commit: "" });
    expect(text()).toContain(`版本 ${version}`);
    expect(text()).not.toContain("提交");
    expect([...document.querySelectorAll("button.link-btn")].map((b) => b.textContent)).toEqual(["原始碼（GitHub）", "回報問題"]);
  });

  it.skipIf(!__APP_COMMIT__)("預設用打包時的提交編號（vite.config.ts 的 define）", async () => {
    await open();
    expect(__APP_COMMIT__).toMatch(/^[0-9a-f]{7,}$/);
    expect(text()).toContain(`提交 ${__APP_COMMIT__}`);
  });

  it("開不了瀏覽器：錯誤訊息唸得出來（role=alert）", async () => {
    vi.mocked(openExternal).mockRejectedValueOnce(new Error("開不了"));
    await open({ commit: "abc1234" });
    await act(async () => button("原始碼").click());
    await act(async () => undefined);
    const alert = document.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe("開不了");
  });

  it("授權：GPL-3.0 的白話說明、不提供任何保證、名稱與圖示不在授權內、學習包格式是 MIT；全文內建在 App 裡", async () => {
    await open();
    expect(text()).toContain("GPL-3.0");
    expect(text()).toContain("可以免費使用、修改、轉送");
    // GPL-3.0 第 6 條：轉送執行檔，不論有沒有修改都要讓對方取得原始碼（子 agent 複查 P3）
    expect(text()).toContain("轉送時（不論有沒有修改）都要照 GPL-3.0，並讓對方取得原始碼");
    expect(text()).not.toContain("轉送修改過的版本時");
    expect(text()).toContain("在法律允許的範圍內，本程式不提供任何保證，作者也不負損害賠償責任（授權條款第 15、16 條）");
    expect(text()).toContain("「AI-Tutor-Maieutic」名稱與圖示不在開源授權範圍內");
    expect(text()).toContain("學習包格式與 AI 家教 skill：MIT 授權");
    const full = details("看完整授權條款");
    expect(full.textContent).not.toContain("GNU GENERAL PUBLIC LICENSE");
    await toggle(full);
    await until(() => !full.textContent?.includes("載入中"));
    expect(full.textContent).toContain("Copyright (C) 2026 TCM-Dr-Hsieh (Hong-Wen Hsieh)");
    expect(full.textContent).toContain("GNU GENERAL PUBLIC LICENSE");
    expect(full.textContent).toContain("THERE IS NO WARRANTY FOR THE PROGRAM");
  });

  it("AI 產生的內容：可能有錯；送到選的服務商、依服務商的條款", async () => {
    await open();
    expect(text()).toContain("AI 的講解、批改、評分可能有錯，請對照講義自己判斷。");
    expect(text()).toContain("白板與對話會送到你在「🤖 AI 服務」選的服務商處理，費用與資料的處理方式依該服務商的條款。");
  });
});

it("GPL 第 7 條的額外許可（2026-11-29 使用者決定）：說明允許和哪些只有二進位檔的元件結合；全文內建在 App 裡", async () => {
  await open();
  expect(text()).toContain("另外附有 GPL-3.0 第 7 條的額外許可：允許本程式和 Microsoft WebView2 SDK 的載入器、pdf.js 附的預先編譯圖片解碼器（JBIG2、OpenJPEG、QCMS）結合後散佈，不必提供這幾個元件的原始碼");
  const ex = details("看額外許可全文");
  expect(ex.textContent).not.toContain("Additional permission under GNU GPL version 3 section 7");
  await toggle(ex);
  await until(() => !ex.textContent?.includes("載入中"));
  expect(ex.textContent).toContain("Additional permission under GNU GPL version 3 section 7");
  expect(ex.textContent).toContain("WebView2");
});

it("授權全文讀不到：說明，不會一直顯示「載入中」", async () => {
  await open({ loadLicense: () => Promise.reject(new Error("壞了")) });
  const full = details("看完整授權條款");
  await toggle(full);
  await until(() => !full.textContent?.includes("載入中"));
  expect(full.textContent).toContain("讀不到授權全文");
});

describe("關於：第三方開源套件", () => {
  it("讀打包時產生的清單：分網頁介面與桌面程式、各幾個；展開看授權全文；可以搜尋", async () => {
    await open();
    expect(fetchMock).toHaveBeenCalledWith("/third-party-licenses.json");
    expect(text()).toContain("網頁介面（JavaScript）2 個");
    expect(text()).toContain("桌面程式（Rust）2 個");
    const react = details("react 19.3.1");
    expect(react.querySelector("summary")!.textContent).toContain("MIT");
    expect(react.textContent).not.toContain("MIT text of react");
    await toggle(react);
    expect(react.textContent).toContain("MIT text of react");
    // 沒有寫授權名稱、也沒有附全文的套件
    await toggle(details("ring 0.17.0"));
    expect(details("ring 0.17.0").textContent).toContain("沒有附授權全文");
    const search = document.querySelector('input[type="search"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(search, "apache");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const shown = [...document.querySelectorAll("details summary")].map((s) => s.textContent ?? "").filter((s) => !s.includes("看完整授權條款") && !s.includes("看額外許可全文"));
    expect(shown.map((s) => s.split(" ")[0])).toEqual(["pdfjs-dist", "tauri"]);
  });

  it("第三方套件的原始碼怎麼取得（GPL-3.0 §6 的對應原始碼）：說明；每個套件展開後有原始碼連結", async () => {
    await open();
    expect(text()).toContain("每個套件展開後有原始碼的連結");
    expect(text()).toContain("版本照本程式原始碼裡的 package-lock.json、src-tauri/Cargo.lock");
    expect(text()).toContain("轉譯或預先編譯的元件（openchemlib、RDKit、ketcher 附的 Indigo、pdf.js 的 wasm）連到對應版本的上游原始碼與建置方式，清單也在 README");
    const react = details("react 19.3.1");
    expect(react.textContent).not.toContain("原始碼：");
    await toggle(react);
    expect(react.textContent).toContain("原始碼：");
    act(() => button("github.com/facebook/react").click());
    expect(openExternal).toHaveBeenLastCalledWith("https://github.com/facebook/react");
    act(() => button("npmjs.com/package/react/v/19.3.1").click());
    expect(openExternal).toHaveBeenLastCalledWith("https://www.npmjs.com/package/react/v/19.3.1");
    // 沒有原始碼連結的（Microsoft 只提供二進位檔的 WebView2 SDK）不顯示這一行
    await toggle(details("ring 0.17.0"));
    expect(details("ring 0.17.0").textContent).not.toContain("原始碼：");
  });

  it("使用時才下載的（Pyodide 與 Python 套件）另外說明，不在清單裡", async () => {
    await open();
    expect(text()).toContain("使用時才從網路下載，不包含在安裝檔裡：Pyodide（MPL-2.0）");
  });

  it("只有網頁介面的清單（網頁版）：不顯示空的「桌面程式（Rust）」；沒有版本的（Rust 標準函式庫）名稱後面直接接授權", async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ...LIST, npm: [{ name: "Rust 標準函式庫（std）", version: "", license: "MIT OR Apache-2.0", files: [] }], cargo: [] }), { status: 200 }));
    await open();
    expect(text()).toContain("網頁介面（JavaScript）1 個");
    expect(text()).not.toContain("桌面程式（Rust）");
    expect(details("Rust 標準函式庫").querySelector("summary")!.textContent).toBe("Rust 標準函式庫（std） — MIT OR Apache-2.0");
  });

  it("打包後讀不到清單、或格式不對：說讀不到（不是說開發模式）", async () => {
    vi.stubEnv("DEV", false);
    fetchMock.mockImplementation(async () => new Response("{}", { status: 200 }));
    await open();
    expect(text()).toContain("讀不到第三方套件清單。");
    expect(text()).not.toContain("開發模式");
  });

  it("開發模式沒有清單（打包時才產生）：說明，不是錯誤", async () => {
    fetchMock.mockImplementation(async () => new Response("", { status: 404 }));
    await open();
    expect(text()).toContain("開發模式沒有這份清單（打包時才產生）");
    fetchMock.mockImplementation(async () => new Response("<!doctype html>", { status: 200, headers: { "Content-Type": "text/html" } }));
    act(() => root!.unmount());
    root = null;
    await open();
    expect(text()).toContain("開發模式沒有這份清單（打包時才產生）");
  });
});
