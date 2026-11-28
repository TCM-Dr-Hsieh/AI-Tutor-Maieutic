// @vitest-environment jsdom
/**
 * 工具做的事比較久時（insert_pdf_pages 一頁一頁轉寫，SPEC §11.5）：對話的「思考中」那一格顯示進度，
 * 取代最後一步的標題；沒有進度時照原本顯示最後一步。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import ChatPanel, { type ChatPanelProps } from "./ChatPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

const props = (extra: Partial<ChatPanelProps>): ChatPanelProps => ({
  title: "t",
  subtitle: "",
  intro: null,
  messages: [],
  busy: true,
  liveTrace: [{ kind: "tool", title: "第 2 步・insert_pdf_pages" }],
  hasKey: true,
  actions: [],
  modeIcon: {},
  onAction: () => undefined,
  onSend: () => undefined,
  onStop: () => undefined,
  ...extra,
});

function bubble(extra: Partial<ChatPanelProps>): string {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(ChatPanel, props(extra))));
  return host.querySelector(".bubble.thinking")!.textContent ?? "";
}

it("有進度時顯示進度，沒有時顯示最後一步", () => {
  expect(bubble({ toolProgress: "插入 PDF（5／20）第 12 頁：轉成文字…" })).toContain("插入 PDF（5／20）第 12 頁：轉成文字…");
  act(() => root!.unmount());
  root = null;
  expect(bubble({})).toContain("第 2 步・insert_pdf_pages");
});
