// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { dispatchFrameMessage } from "./frame";
import { checkInteractive } from "./check";
import { ProbeSession, runProbeSteps } from "./probe";
import { MemoryStore } from "../storage/memory";
import { boardInteractive, interactiveToolAccess } from "../session/boardInteractive";
import { SimReports } from "./reports";
import { enqueueSave } from "../storage/saveQueue";

/** 假的網頁：會不會說準備好了、步驟回不回 */
function fake(o: { ready: boolean; reply: boolean }) {
  const orig = ProbeSession.open;
  ProbeSession.open = async (...a: Parameters<typeof orig>) => {
    const s = await orig(...a);
    const win = s.frame!.contentWindow!;
    const emit = (m: Record<string, unknown>) => dispatchFrameMessage(win, { __wbInteractive: 1, ...m });
    Object.defineProperty(win, "postMessage", {
      configurable: true,
      value: (msg: { id: number; step: Record<string, unknown> }) => {
        if (o.reply) queueMicrotask(() => emit({ type: "probe", id: msg.id, ok: true, result: msg.step.action === "list" ? [] : "ok" }));
      },
    });
    if (o.ready) emit({ type: "ready" });
    return s;
  };
  return () => {
    ProbeSession.open = orig;
  };
}

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
  document.body.innerHTML = "";
});

const stopAfter = (ms: number) => {
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
};
const frames = () => document.querySelectorAll("iframe").length;
const hosts = () => document.body.children.length;

describe("按停止：檢查、試玩立刻結束（外部審查 P2：原本照樣跑完，接著寫檔）", () => {
  it("檢查：網頁還沒準備好時按停止 → 立刻結束（AbortError），看不見的那一份拿掉", async () => {
    restore = fake({ ready: false, reply: false });
    const t0 = Date.now();
    await expect(checkInteractive("<p>x</p>", {}, { signal: stopAfter(50) })).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(frames()).toBe(0);
    expect(hosts()).toBe(0);
  });

  it("檢查：自動試玩時網頁不回應，按停止 → 立刻結束", async () => {
    restore = fake({ ready: true, reply: false });
    const t0 = Date.now();
    // 準備好之後等 0.8 秒，接著列出元件（網頁不回、要等 3 秒）：1.2 秒時按停止
    await expect(checkInteractive("<p>x</p>", {}, { signal: stopAfter(1200) })).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(frames()).toBe(0);
  });

  it("試玩：等待的步驟中按停止 → 立刻結束，後面的步驟不做", async () => {
    restore = fake({ ready: true, reply: true });
    const t0 = Date.now();
    const steps = [{ action: "wait" as const, ms: 5000 }, { action: "read" as const, target: "a" }];
    await expect(runProbeSteps("<p>x</p>", steps, { params: {}, saved: null, env: { signal: stopAfter(500) }, title: "t", images: true })).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(frames()).toBe(0);
  });

  it("一開始就停止了：不組網頁、不寫暫存檔、不載入", async () => {
    let puts = 0;
    const server = { origin: async () => "http://asset.localhost", put: async () => (puts++, { url: "about:blank", release() {} }) };
    await expect(checkInteractive("<p>x</p>", {}, { server, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
    await expect(runProbeSteps("<p>x</p>", [{ action: "read", target: "a" }], { params: {}, saved: null, env: { server, signal: AbortSignal.abort() }, title: "t", images: true })).rejects.toMatchObject({ name: "AbortError" });
    expect(puts).toBe(0);
    expect(frames()).toBe(0);
  });

  it("寫暫存檔時把停止訊號交給它（等防護裝好時也能停；子 agent 複查 P3）", async () => {
    const stop = new AbortController();
    const got: unknown[] = [];
    const server = {
      origin: async () => "http://asset.localhost",
      put: async (_html: string, signal?: AbortSignal) => {
        got.push(signal);
        throw new DOMException("已停止", "AbortError");
      },
    };
    await expect(checkInteractive("<p>x</p>", {}, { server, signal: stop.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(got).toEqual([stop.signal]);
  });

  it("寫暫存檔時按停止：暫存檔放掉、不載入", async () => {
    const stop = new AbortController();
    let released = 0;
    const server = {
      origin: async () => "http://asset.localhost",
      put: async () => {
        stop.abort();
        return { url: "about:blank", release: () => void released++ };
      },
    };
    // 有沒有放過 iframe（載入過）
    const added: string[] = [];
    const watch = new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => added.push((n as Element).tagName))));
    watch.observe(document.body, { childList: true, subtree: true });
    const t0 = Date.now();
    await expect(checkInteractive("<p>x</p>", {}, { server, signal: stop.signal })).rejects.toMatchObject({ name: "AbortError" });
    await Promise.resolve();
    watch.disconnect();
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(released).toBe(1);
    expect(added).toEqual([]);
    expect(frames()).toBe(0);
  });
});

describe("按停止時不留下網頁檔（外部審查 P2）", () => {
  const setup = () => {
    const store = new MemoryStore();
    const stop = new AbortController();
    const access = interactiveToolAccess(boardInteractive({ store, dir: "s/1", reports: new SimReports() }), () => stop.signal);
    const files = async () => (await store.list("s/1/interactive").catch(() => [])).map((e) => e.name);
    return { store, stop, access, files };
  };

  it("寫之前已經停止：不寫", async () => {
    const { stop, access, files } = setup();
    stop.abort();
    await expect(access.write("彈簧", "<p>1</p>", "<svg/>")).rejects.toMatchObject({ name: "AbortError" });
    expect(await files()).toEqual([]);
  });

  it("寫的時候按停止：已經寫好的網頁和預覽圖刪掉", async () => {
    const { store, stop, access, files } = setup();
    const orig = store.writeBytes.bind(store);
    store.writeBytes = async (p: string, b: Uint8Array) => {
      await orig(p, b);
      if (p.endsWith(".html")) stop.abort();
    };
    await expect(access.write("彈簧", "<p>1</p>", "<svg/>")).rejects.toMatchObject({ name: "AbortError" });
    expect(await files()).toEqual([]);
  });

  it("排隊等著寫的時候按停止：輪到它時不寫（不是寫了再刪）", async () => {
    const { store, stop, access, files } = setup();
    const writes: string[] = [];
    const orig = store.writeBytes.bind(store);
    store.writeBytes = async (p: string, b: Uint8Array) => {
      writes.push(p);
      await orig(p, b);
    };
    // 同一個佇列前面有一個慢的工作（存進度這類）
    void enqueueSave("s/1/interactive", () => new Promise((r) => setTimeout(r, 80)));
    const pending = access.write("彈簧", "<p>1</p>", "<svg/>");
    setTimeout(() => stop.abort(), 20);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(writes).toEqual([]);
    expect(await files()).toEqual([]);
  });

  it("沒有停止：照常寫", async () => {
    const { access, files } = setup();
    const p = await access.write("彈簧", "<p>1</p>", "<svg/>");
    expect((await files()).sort()).toEqual([p.split("/")[1], p.split("/")[1].replace(/\.html$/, ".preview.svg")].sort());
  });
});
