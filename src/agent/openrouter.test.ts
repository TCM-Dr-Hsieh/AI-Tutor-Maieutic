import { afterEach, expect, it, vi } from "vitest";
import { chatCompletion } from "./openrouter";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([429, 503])("等待 HTTP %i 重試時可以立即停止", async (status) => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ error: { message: "稍後再試" } }, { status }));
  // 送出對話前會先查一次模型清單（每次回應的上限要看模型能輸出多少）：回空的清單，不佔用排好的回應、不算次數
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (String(url).endsWith("/models") ? Promise.resolve(Response.json({ data: [] })) : fetch(url, init as never)));
  const failed = vi.fn<(error: Error) => void>();
  const done = chatCompletion(
    { apiKey: "test", baseUrl: "https://example.invalid/v1", signal: controller.signal },
    { model: "test", messages: [] },
  ).catch(failed);

  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(1);
  controller.abort();
  await vi.advanceTimersByTimeAsync(0);
  const errorBeforeRetry = failed.mock.calls[0]?.[0];
  await vi.runAllTimersAsync();
  await done;

  expect(errorBeforeRetry).toMatchObject({ name: "AbortError" });
  expect(fetch).toHaveBeenCalledTimes(1);
});
