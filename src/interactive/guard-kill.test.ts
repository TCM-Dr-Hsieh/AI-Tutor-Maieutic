// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchFrameMessage, killAllFrames, mountFrame } from "./frame";
import { checkInteractive } from "./check";
import { ProbeSession, runProbeSteps } from "./probe";
import { buildInteractiveBlock, RunLimiter, type InteractiveHost } from "./block";
import { InteractiveStates } from "./state";
import { frameGuardMessage, watchFrameGuard } from "../platform/frameGuard";

/**
 * 原生防護在執行中失效（外部審查 P2；使用者定案）：所有正在跑的互動網頁（白板上的區塊、大視窗、AI 的試玩與檢查）
 * 立刻停掉、拿掉 iframe，說明原因
 */

afterEach(() => {
  document.body.innerHTML = "";
});

/** 假的試玩網頁：說準備好了，步驟照回 */
function fakeProbe(ready = true) {
  const orig = ProbeSession.open;
  ProbeSession.open = async (...a: Parameters<typeof orig>) => {
    const s = await orig(...a);
    const win = s.frame!.contentWindow!;
    const emit = (m: Record<string, unknown>) => dispatchFrameMessage(win, { __wbInteractive: 1, ...m });
    Object.defineProperty(win, "postMessage", {
      configurable: true,
      value: (msg: { id: number; step: Record<string, unknown> }) => queueMicrotask(() => emit({ type: "probe", id: msg.id, ok: true, result: msg.step.action === "list" ? [] : "ok" })),
    });
    if (ready) emit({ type: "ready" });
    return s;
  };
  return () => {
    ProbeSession.open = orig;
  };
}

describe("防護在執行中失效：停掉所有正在跑的互動網頁（外部審查 P2）", () => {
  it("killAllFrames：拿掉每一個互動網頁的 iframe、通知它們原因；之後那些網頁送來的訊息不收", () => {
    const killed: string[] = [];
    const errors: string[] = [];
    const a = mountFrame(document.body, { srcdoc: "<p>a</p>" }, { killed: (r) => killed.push(`a:${r}`), error: (t) => errors.push(t) }, { title: "a" });
    const b = mountFrame(document.body, { srcdoc: "<p>b</p>" }, { killed: (r) => killed.push(`b:${r}`) }, { title: "b" });
    const winA = a.frame.contentWindow!;
    killAllFrames("防護失效");
    expect(document.querySelectorAll("iframe").length).toBe(0);
    expect(killed.sort()).toEqual(["a:防護失效", "b:防護失效"]);
    dispatchFrameMessage(winA, { __wbInteractive: 1, type: "error", text: "晚到的" });
    expect(errors).toEqual([]);
    // 已經拿掉的再 destroy 不出錯；之後新開的照常
    a.destroy();
    b.destroy();
    const c = mountFrame(document.body, { srcdoc: "<p>c</p>" }, {}, { title: "c" });
    expect(document.querySelectorAll("iframe").length).toBe(1);
    c.destroy();
  });

  it("AI 的試玩：馬上結束，回報原因（不是「已停止」）", async () => {
    const restore = fakeProbe();
    try {
      setTimeout(() => killAllFrames(frameGuardMessage("拿不到子框架")), 400);
      const t0 = Date.now();
      await expect(runProbeSteps("<p>x</p>", [{ action: "wait", ms: 5000 }, { action: "read", target: "a" }], { params: {}, saved: null, env: {}, title: "t", images: true })).rejects.toThrow("拿不到子框架");
      expect(Date.now() - t0).toBeLessThan(1500);
    } finally {
      restore();
    }
  });

  it("AI 的背景檢查：馬上結束，回報原因", async () => {
    const restore = fakeProbe(false);
    try {
      setTimeout(() => killAllFrames(frameGuardMessage("拿不到子框架")), 100);
      const t0 = Date.now();
      await expect(checkInteractive("<p>x</p>")).rejects.toThrow("拿不到子框架");
      expect(Date.now() - t0).toBeLessThan(1000);
    } finally {
      restore();
    }
  });

  it("白板上的區塊：iframe 拿掉、暫存檔刪掉，寫明原因", async () => {
    let released = 0;
    const host: InteractiveHost = {
      html: async () => "<p>彈簧</p>",
      preview: async () => null,
      states: new InteractiveStates({ read: async () => null, write: async () => undefined }),
      confirm: async () => true,
      limiter: new RunLimiter(),
      server: { origin: async () => "http://asset.localhost", put: async () => ({ url: "about:blank", release: () => void released++ }) },
    };
    // 白板上的一般區塊（佔同時在跑的名額）：按 ▶ 開始
    const b = buildInteractiveBlock({ path: "interactive/a.html", params: {}, paramsKey: "" }, "彈簧", host, { mode: "inline" });
    document.body.appendChild(b.el);
    await vi.waitFor(() => expect([...b.el.querySelectorAll("button")].some((x) => x.textContent?.includes("開始"))).toBe(true));
    [...b.el.querySelectorAll("button")].find((x) => x.textContent?.includes("開始"))!.click();
    await vi.waitFor(() => expect(b.el.querySelector("iframe")).not.toBeNull());
    expect(host.limiter.count).toBe(1);
    killAllFrames(frameGuardMessage("拿不到子框架"));
    expect(b.el.querySelector("iframe")).toBeNull();
    expect(released).toBe(1);
    expect(b.el.textContent).toContain("拿不到子框架");
    expect(b.el.textContent).toContain("更新 Microsoft Edge WebView2 Runtime");
    expect(host.limiter.count).toBe(0);
    b.destroy();
    expect(released).toBe(1);
  });

  it("聽 Rust 的通知（interactive-guard-failed）：收到就交出說明", async () => {
    let handler: ((e: { payload: unknown }) => void) | null = null;
    let event = "";
    const got: string[] = [];
    await watchFrameGuard((m) => got.push(m), async (name, h) => {
      event = name;
      handler = h;
      return () => undefined;
    });
    expect(event).toBe("interactive-guard-failed");
    handler!({ payload: "拿不到子框架" });
    expect(got).toEqual([frameGuardMessage("拿不到子框架")]);
  });

  it("App 啟動時（桌面版）接上：收到通知就停掉所有互動網頁", () => {
    const main = readFileSync("src/main.tsx", "utf8");
    expect(main).toContain("watchFrameGuard((message) => killAllFrames(message))");
  });
});
