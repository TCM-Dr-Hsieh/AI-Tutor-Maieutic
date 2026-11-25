// @vitest-environment jsdom
/**
 * 對話框的新按鈕（SPEC §12.6、§12.8，2026-11-25）：每則訊息的 📋 複製（學生與 AI）、🔊 朗讀（只有 AI 的回覆）；
 * 最下面的上下文用量與 🗜 壓縮。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import ChatPanel, { lastPromptAfterTurn, tokensText, type ChatPanelProps, type ContextStatus, type MessageSpeech } from "./ChatPanel";
import { ConsentDeclinedError } from "./ai";
import type { ChatMessage } from "../session/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const MESSAGES: ChatMessage[] = [
  { id: "u1", role: "user", text: "光合作用是什麼？", time: "" },
  { id: "a1", role: "assistant", text: "## 光合作用\n\n**光反應**產生 ATP。", time: "" },
  { id: "a2", role: "assistant", text: "出錯了", time: "", error: true },
];

const panelProps = (extra: Partial<ChatPanelProps>): ChatPanelProps => ({ title: "t", subtitle: "", intro: null, messages: MESSAGES, busy: false, liveTrace: [], hasKey: true, actions: [], modeIcon: {}, onAction: () => undefined, onSend: () => undefined, onStop: () => undefined, ...extra });

function render(extra: Partial<ChatPanelProps> = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(ChatPanel, panelProps(extra))));
  return host;
}
const toolsOf = (host: HTMLElement, i: number) => [...host.querySelectorAll(".msg")[i].querySelectorAll(".msg-tool")].map((b) => b.textContent);

it("口試答題會保留原本等待送出的附件，回到一般對話就可以送出", () => {
  const access = { url: async () => "", text: async () => "" };
  const onSend = vi.fn<ChatPanelProps["onSend"]>((_text, _files, accepted) => accepted());
  const props = { attachments: { access }, onSend };
  const host = render(props);
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File(["原始資料"], "教材.txt", { type: "text/plain" });
  Object.defineProperty(input, "files", { value: [file] });
  act(() => input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(host.querySelector(".pending-name")?.textContent).toBe(file.name);

  act(() => root!.render(createElement(ChatPanel, panelProps({ ...props, attachments: { access, disabled: "口試中" } }))));
  const send = host.querySelector<HTMLButtonElement>(".composer-send .primary")!;
  const emptyDisabled = send.disabled;
  const textarea = host.querySelector("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "我的答案");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => send.click());
  expect(onSend).toHaveBeenCalledWith("我的答案", [], expect.any(Function));
  expect(emptyDisabled).toBe(true);
  expect(host.querySelector(".pending-name")?.textContent).toBe(file.name);

  act(() => root!.render(createElement(ChatPanel, panelProps(props))));
  act(() => send.click());
  expect(onSend).toHaveBeenLastCalledWith("", [expect.objectContaining({ blob: file })], expect.any(Function));
  expect(host.querySelector(".pending-files")).toBeNull();
});

describe("訊息下方的 📋 複製、🔊 朗讀", () => {
  it("學生的訊息只有複製；AI 的回覆有複製與朗讀；出錯的訊息不朗讀", () => {
    const speech: MessageSpeech = { current: null, preparing: null, toggle: vi.fn() };
    const host = render({ speech });
    expect(toolsOf(host, 0)).toEqual(["📋 複製"]);
    expect(toolsOf(host, 1)).toEqual(["📋 複製", "🔊 朗讀"]);
    expect(toolsOf(host, 2)).toEqual(["📋 複製"]);
  });

  it("沒有朗讀（沒給 speech）時只有複製", () => {
    expect(toolsOf(render(), 1)).toEqual(["📋 複製"]);
  });

  it("複製的是 Markdown 原文（含 ** ## 符號），按完顯示「已複製」", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const host = render();
    const btn = host.querySelectorAll(".msg")[1].querySelector(".msg-tool") as HTMLButtonElement;
    await act(async () => btn.click());
    expect(writeText).toHaveBeenCalledWith("## 光合作用\n\n**光反應**產生 ATP。");
    expect(btn.textContent).toBe("✓ 已複製");
  });

  it("朗讀：按下去交出這一則的 Markdown；正在唸的那一則顯示停止，準備中顯示「準備中」", () => {
    const toggle = vi.fn();
    let host = render({ speech: { current: null, preparing: null, toggle } });
    act(() => (host.querySelectorAll(".msg")[1].querySelectorAll(".msg-tool")[1] as HTMLButtonElement).click());
    expect(toggle).toHaveBeenCalledWith("a1", "## 光合作用\n\n**光反應**產生 ATP。");
    act(() => root!.unmount());
    host = render({ speech: { current: "a1", preparing: null, toggle } });
    expect(toolsOf(host, 1)[1]).toBe("⏹ 停止");
    act(() => root!.unmount());
    host = render({ speech: { current: "a1", preparing: "a1", toggle } });
    expect(toolsOf(host, 1)[1]).toBe("⏳ 準備中…");
  });
});

describe("上下文用量與 🗜 壓縮", () => {
  const status = (over: Partial<ContextStatus> = {}): ContextStatus => ({ used: 32000, limit: 128000, compactable: 6, onCompact: vi.fn(), parts: [{ label: "白板", tokens: 1200 }], lastActual: 41234, ...over });

  it("顯示「上下文 3.2 萬 / 12.8 萬 tokens」；滑鼠移上去看得到各部分與上一次實際的量", () => {
    const host = render({ context: status() });
    const bar = host.querySelector(".context-bar")!;
    expect(bar.querySelector("span")!.textContent).toBe("上下文 3.2 萬 / 12.8 萬 tokens");
    const tip = bar.querySelector("span")!.getAttribute("title")!;
    expect(tip).toContain("白板：1,200");
    expect(tip).toContain("上一次請求實際用了 41,234 tokens");
    expect(bar.classList.contains("warn")).toBe(false);
  });

  it("超過自動壓縮門檻的 70%：變色提醒；還在估時顯示「…」", () => {
    expect(render({ context: status({ used: 95000 }) }).querySelector(".context-bar")!.classList.contains("warn")).toBe(true);
    act(() => root!.unmount());
    expect(render({ context: status({ used: null }) }).querySelector(".context-bar span")!.textContent).toBe("上下文 … / 12.8 萬 tokens");
  });

  it("按 🗜 壓縮：呼叫壓縮；沒東西可壓、AI 工作中時停用並說明", () => {
    const onCompact = vi.fn();
    let host = render({ context: status({ onCompact }) });
    const btn = () => host.querySelector(".context-bar button") as HTMLButtonElement;
    expect(btn().title).toContain("6 輪");
    act(() => btn().click());
    expect(onCompact).toHaveBeenCalledTimes(1);
    act(() => root!.unmount());
    host = render({ context: status({ compactable: 0 }) });
    expect(btn().disabled).toBe(true);
    expect(btn().title).toContain("不用壓縮");
    act(() => root!.unmount());
    host = render({ context: status(), busy: true });
    expect(btn().disabled).toBe(true);
    expect(btn().title).toContain("AI 工作中");
  });

  it("token 數的寫法：一萬以上用「萬」", () => {
    expect([tokensText(8400), tokensText(32000), tokensText(128000), tokensText(1_048_576)]).toEqual(["8,400", "3.2 萬", "12.8 萬", "104.9 萬"]);
  });

  it("上一次請求的實際用量：這一輪沒回報就不顯示（不留上一輪的數字；複查）；出錯、停止時也不顯示；拒絕同意時照舊", () => {
    expect(lastPromptAfterTurn(23456, { result: { lastPromptTokens: 30000 } })).toBe(30000);
    expect(lastPromptAfterTurn(23456, { result: {} })).toBeUndefined();
    expect(lastPromptAfterTurn(23456, { error: new Error("服務錯誤") })).toBeUndefined();
    expect(lastPromptAfterTurn(23456, { error: new DOMException("已停止", "AbortError") })).toBeUndefined();
    expect(lastPromptAfterTurn(23456, { error: new ConsentDeclinedError("對話") })).toBe(23456);
  });
});

it("一次選 7 張圖：只留 6 張、多的預覽釋放；離開時待送的預覽也釋放", () => {
  const live = new Set<string>();
  let n = 0;
  const orig = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  URL.createObjectURL = () => {
    const u = `blob:test-${++n}`;
    live.add(u);
    return u;
  };
  URL.revokeObjectURL = (u: string) => void live.delete(u);
  try {
    const host = render({ attachments: { access: { url: async () => "", text: async () => "" } } });
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const files = Array.from({ length: 7 }, (_, i) => new File(["x"], `圖${i + 1}.png`, { type: "image/png" }));
    Object.defineProperty(input, "files", { value: files });
    act(() => input.dispatchEvent(new Event("change", { bubbles: true })));
    expect(host.querySelectorAll(".pending-files > *").length).toBe(6);
    expect(live.size).toBe(6);
    act(() => root!.unmount());
    root = null;
    expect(live.size).toBe(0);
  } finally {
    URL.createObjectURL = orig.create;
    URL.revokeObjectURL = orig.revoke;
  }
});
