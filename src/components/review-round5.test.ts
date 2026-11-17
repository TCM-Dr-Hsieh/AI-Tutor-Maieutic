// @vitest-environment jsdom
/** 第五輪外部審查：別的分頁改設定、同意視窗的焦點。 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import ConsentDialog from "./ConsentDialog";
import { DEFAULT_SETTINGS, hasAiConsent, readStoredSettings, sameSettings } from "../lib/settings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("settings changed in another tab", () => {
  it("reads the withdrawn consent that another tab stored", () => {
    const stored = JSON.stringify({ ...DEFAULT_SETTINGS, aiConsent: false, consentBaseUrl: DEFAULT_SETTINGS.baseUrl });
    const s = readStoredSettings(stored);
    expect(s).not.toBeNull();
    expect(hasAiConsent(s!)).toBe(false);
  });

  it("keeps the in-memory settings when nothing usable is stored", () => {
    expect(readStoredSettings(null)).toBeNull();
    expect(readStoredSettings("{not json")).toBeNull();
  });

  it("compares settings regardless of key order", () => {
    const a = { ...DEFAULT_SETTINGS, aiConsent: true, consentBaseUrl: "u" };
    const b = { consentBaseUrl: "u", ...DEFAULT_SETTINGS, aiConsent: true };
    expect(sameSettings(a, b)).toBe(true);
    expect(sameSettings(a, { ...a, aiConsent: false })).toBe(false);
  });
});

describe("consent dialog focus", () => {
  it("moves focus into the dialog, keeps Tab inside, and gives focus back on close", async () => {
    const tutor = document.createElement("button");
    tutor.textContent = "給我一點提示";
    document.body.appendChild(tutor);
    tutor.focus();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(ConsentDialog, { baseUrl: "https://openrouter.ai/api/v1", onAgree: () => undefined, onClose: () => undefined })));

    const modal = host.querySelector(".modal")!;
    expect(modal.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(tutor);

    // 最後一個按鈕（我同意）再按 Tab 會回到視窗裡的第一個按鈕，不會跑到後面的家教按鈕
    const buttons = [...modal.querySelectorAll("button")];
    buttons[buttons.length - 1].focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(document.activeElement).toBe(buttons[0]);

    await act(async () => root.unmount());
    expect(document.activeElement).toBe(tutor);
  });
});
