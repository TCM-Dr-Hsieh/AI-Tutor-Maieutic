import { afterEach, expect, it, vi } from "vitest";
import { chatCompletion } from "./openrouter";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([429, 503])("等待 HTTP %i 重試時可以立即停止", async (status) => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const fetch = vi.fn(async () => Response.json({ error: { message: "稍後再試" } }, { status }));
  vi.stubGlobal("fetch", fetch);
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
