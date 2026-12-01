// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { BlockRegistry, buildInteractiveBlock, RunLimiter, type InteractiveHost } from "./block";
import { dispatchFrameMessage } from "./frame";
import { InteractiveStates } from "./state";
import type { InteractiveRef } from "./paths";

const ref = (path = "interactive/a.html", paramsKey = ""): InteractiveRef => ({ path, params: {}, paramsKey });

function makeHost(o: Partial<InteractiveHost> & { files?: Record<string, string> } = {}) {
  const files: Record<string, string> = { "interactive/a.html": "<p>彈簧</p>", "interactive/b.html": "<p>單擺</p>", ...(o.files ?? {}) };
  const reports: string[] = [];
  const host: InteractiveHost = {
    html: async (p) => files[p] ?? null,
    preview: async () => null,
    states: new InteractiveStates({ read: async () => null, write: async () => undefined }),
    report: (c, p, t) => reports.push(`${c}|${p}|${t}`),
    confirm: async () => true,
    limiter: new RunLimiter(),
    ...o,
  };
  return { host, reports };
}

const frameOf = (el: HTMLElement) => el.querySelector("iframe");
const msg = (o: Record<string, unknown>) => ({ __wbInteractive: 1, ...o });
const click = (el: HTMLElement, text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!.click();

describe("白板上的互動網頁區塊（SPEC §9.3）", () => {
  it("同時最多幾個在跑：超過時停掉最久沒看到的那一個（看不到的先停，不會停掉自己）", () => {
    const lim = new RunLimiter(2);
    const stopped: string[] = [];
    const e = (name: string, seen: number, visible = false) => ({ seen, visible, stop: () => void stopped.push(name) });
    const a = e("a", 1);
    const b = e("b", 5);
    const c = e("c", 3);
    lim.acquire(a);
    lim.acquire(b);
    lim.acquire(c);
    expect(stopped).toEqual(["a"]);
    expect(lim.count).toBe(2);
    lim.acquire(c);
    expect(lim.count).toBe(2);
    lim.release(b);
    expect(lim.count).toBe(1);
    // 一直停在畫面上的（進入畫面最早）不先停：先停剛捲走的（子 agent 複查 P3）
    const lim2 = new RunLimiter(2);
    const stay = e("stay", 1, true);
    const gone = e("gone", 9, false);
    lim2.acquire(stay);
    lim2.acquire(gone);
    lim2.acquire(e("new", 10, true));
    expect(stopped.slice(1)).toEqual(["gone"]);
  });

  it("大視窗一開始就跑：隔離的 iframe、比較高；沒有「⛶ 放大」", async () => {
    const { host } = makeHost({ enlarge: vi.fn() });
    const b = buildInteractiveBlock(ref(), "彈簧", host, { mode: "large" });
    document.body.appendChild(b.el);
    await vi.waitFor(() => expect(frameOf(b.el)).not.toBeNull());
    expect(frameOf(b.el)!.getAttribute("sandbox")).toBe("allow-scripts allow-pointer-lock");
    expect(frameOf(b.el)!.srcdoc).toContain("<p>彈簧</p>");
    expect(frameOf(b.el)!.style.height).toBe(`${Math.round(window.innerHeight * 0.7)}px`);
    expect(b.el.textContent).not.toContain("放大");
    b.destroy();
    expect(frameOf(b.el)).toBeNull();
  });

  it("白板上：還沒看到時是預覽圖加「▶ 開始」；點了才跑；找不到網頁時說明", async () => {
    const { host } = makeHost();
    const b = buildInteractiveBlock(ref("interactive/沒有.html"), "x", host, { mode: "inline" });
    document.body.appendChild(b.el);
    expect(b.el.querySelector(".interactive-poster")).not.toBeNull();
    click(b.el, "▶ 開始");
    await vi.waitFor(() => expect(b.el.querySelector(".interactive-notes")?.textContent).toContain("找不到這個互動網頁：interactive/沒有.html"));
    expect(frameOf(b.el)).toBeNull();
    expect(host.limiter.count).toBe(0);
    b.destroy();
  });

  it("同時太多：最久沒看到的停下、換成預覽圖加說明，要點 ▶ 才再開始", async () => {
    const { host } = makeHost({ limiter: new RunLimiter(1) });
    const a = buildInteractiveBlock(ref("interactive/a.html"), "彈簧", host, { mode: "inline" });
    const b = buildInteractiveBlock(ref("interactive/b.html"), "單擺", host, { mode: "inline" });
    document.body.append(a.el, b.el);
    click(a.el, "▶ 開始");
    await vi.waitFor(() => expect(frameOf(a.el)).not.toBeNull());
    click(b.el, "▶ 開始");
    await vi.waitFor(() => expect(frameOf(b.el)).not.toBeNull());
    expect(frameOf(a.el)).toBeNull();
    expect(a.el.querySelector(".interactive-card")?.textContent).toBe("同時在跑的模擬太多，先停下這一個");
    a.destroy();
    b.destroy();
  });

  it("網頁送來的：回報交給對話框（圖說、路徑）；進度存下；錯誤、旁邊的檔案、連網、進度太大寫在下方", async () => {
    const { host, reports } = makeHost();
    const save = vi.spyOn(host.states!, "save");
    const b = buildInteractiveBlock(ref("interactive/a.html", "k=8"), "彈簧", host, { mode: "large" });
    document.body.appendChild(b.el);
    await vi.waitFor(() => expect(frameOf(b.el)).not.toBeNull());
    const src = frameOf(b.el)!.contentWindow;
    dispatchFrameMessage(src, msg({ type: "report", text: "振幅 2" }));
    dispatchFrameMessage(src, msg({ type: "save", json: '{"A":2}' }));
    dispatchFrameMessage(src, msg({ type: "error", text: "x is not defined" }));
    dispatchFrameMessage(src, msg({ type: "error", text: "y is not defined" }));
    dispatchFrameMessage(src, msg({ type: "blocked", kind: "file", uri: "ball.png" }));
    dispatchFrameMessage(src, msg({ type: "blocked", kind: "net", uri: "https://cdn.example.com/three.js" }));
    dispatchFrameMessage(src, msg({ type: "blocked", kind: "link", uri: "C:\\Users\\User\\x.pdf" }));
    dispatchFrameMessage(src, msg({ type: "save", json: "x".repeat(300 * 1024) }));
    expect(reports).toEqual(["彈簧|interactive/a.html|振幅 2"]);
    expect(save).toHaveBeenCalledWith("interactive/a.html", "k=8", '{"A":2}');
    await vi.waitFor(() => expect(b.el.querySelector(".interactive-notes")?.textContent).toContain("進度太大"));
    const notes = b.el.querySelector(".interactive-notes")!.textContent!;
    expect(notes).toContain("執行錯誤：x is not defined（另有 1 個）");
    expect(notes).toContain("引用了 ball.png，沒有載入");
    expect(notes).toContain("想連網（cdn.example.com），已擋下");
    // 點了的連結（SPEC §9.3：互動網頁裡的連結不會開）
    expect(notes).toContain("互動網頁裡的連結不會開（C:\\Users\\User\\x.pdf）；要開檔案、網址，請用白板上的連結");
    b.destroy();
  });

  it("⛶ 放大：大視窗登記這個嵌入，白板上同一個嵌入（即時預覽、閱讀模式）都停下、顯示「在大視窗裡」（沒有 ▶）；關掉後在跑的接著跑", async () => {
    const registry = new BlockRegistry();
    const enlarge = vi.fn((r: InteractiveRef) => registry.enter(BlockRegistry.keyOf(r)));
    const { host } = makeHost({ registry, enlarge });
    const a = buildInteractiveBlock(ref("interactive/a.html", "k=8"), "彈簧", host, { mode: "inline", scope: "board" });
    const b = buildInteractiveBlock(ref("interactive/a.html", "k=8"), "彈簧", host, { mode: "inline", scope: "read" });
    const other = buildInteractiveBlock(ref("interactive/a.html", "k=4"), "彈簧", host, { mode: "inline" });
    document.body.append(a.el, b.el, other.el);
    for (const x of [a, b, other]) click(x.el, "▶ 開始");
    await vi.waitFor(() => expect([a, b, other].every((x) => frameOf(x.el))).toBe(true));
    click(a.el, "⛶ 放大");
    expect(enlarge).toHaveBeenCalledTimes(1);
    for (const x of [a, b]) {
      expect(frameOf(x.el)).toBeNull();
      expect(x.el.querySelector(".interactive-card")?.textContent).toBe("在大視窗裡");
      expect(x.el.textContent).not.toContain("▶ 開始");
    }
    // 起始值不同的是另一個嵌入：照跑
    expect(frameOf(other.el)).not.toBeNull();
    // 大視窗開著時按 ↻、⛶ 不動作；這時 CodeMirror 重建的區塊也停著
    click(a.el, "↻ 重新開始");
    await Promise.resolve();
    expect(frameOf(a.el)).toBeNull();
    const rebuilt = buildInteractiveBlock(ref("interactive/a.html", "k=8"), "彈簧", host, { mode: "inline" });
    document.body.append(rebuilt.el);
    expect(rebuilt.el.querySelector(".interactive-card")?.textContent).toBe("在大視窗裡");
    // 關掉大視窗：原本在跑的接著跑；沒跑過、看不到的（jsdom 沒有 IntersectionObserver）回到預覽圖
    registry.leave(BlockRegistry.keyOf(ref("interactive/a.html", "k=8")));
    await vi.waitFor(() => expect(frameOf(a.el) && frameOf(b.el)).toBeTruthy());
    expect(frameOf(rebuilt.el)).toBeNull();
    expect(rebuilt.el.textContent).toContain("▶ 開始");
    for (const x of [a, b, other, rebuilt]) x.destroy();
  });

  it("還沒開始過的：進出閱讀模式、大視窗開關過之後，捲到時照樣自動開始（子 agent 第 2 次複查 P3）", async () => {
    const seen: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
          seen.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    try {
      const registry = new BlockRegistry();
      const { host } = makeHost({ registry });
      const b = buildInteractiveBlock(ref(), "彈簧", host, { mode: "inline", scope: "board" });
      document.body.append(b.el);
      registry.setReading(true);
      expect(b.el.querySelector(".interactive-card")?.textContent).toBe("在閱讀模式裡");
      registry.setReading(false);
      registry.enter(BlockRegistry.keyOf(ref()));
      registry.leave(BlockRegistry.keyOf(ref()));
      expect(frameOf(b.el)).toBeNull();
      seen[0]([{ isIntersecting: true }]);
      await vi.waitFor(() => expect(frameOf(b.el)).not.toBeNull());
      b.destroy();
      // 開始過的（這裡是找不到檔案）：捲走再捲回來不再自動開始（不會一直重讀）；要按 ▶
      const html = vi.fn(async () => null);
      const missing = buildInteractiveBlock(ref("interactive/none.html"), "沒有", { ...makeHost().host, html }, { mode: "inline", scope: "board" });
      document.body.append(missing.el);
      seen[1]([{ isIntersecting: true }]);
      await vi.waitFor(() => expect(missing.el.textContent).toContain("找不到"));
      seen[1]([{ isIntersecting: false }]);
      seen[1]([{ isIntersecting: true }]);
      await Promise.resolve();
      expect(html).toHaveBeenCalledTimes(1);
      missing.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("閱讀模式：即時預覽裡的停下（閱讀模式裡的照跑），回到編輯時接著跑；拿掉的區塊不再登記", async () => {
    const registry = new BlockRegistry();
    const { host } = makeHost({ registry });
    const board = buildInteractiveBlock(ref(), "彈簧", host, { mode: "inline", scope: "board" });
    document.body.append(board.el);
    click(board.el, "▶ 開始");
    await vi.waitFor(() => expect(frameOf(board.el)).not.toBeNull());
    registry.setReading(true);
    expect(frameOf(board.el)).toBeNull();
    expect(board.el.querySelector(".interactive-card")?.textContent).toBe("在閱讀模式裡");
    const read = buildInteractiveBlock(ref(), "彈簧", host, { mode: "inline", scope: "read" });
    document.body.append(read.el);
    click(read.el, "▶ 開始");
    await vi.waitFor(() => expect(frameOf(read.el)).not.toBeNull());
    read.destroy();
    registry.setReading(false);
    await vi.waitFor(() => expect(frameOf(board.el)).not.toBeNull());
    board.destroy();
    // 拿掉之後：進出閱讀模式都不會再動它
    registry.setReading(true);
    registry.setReading(false);
    expect(frameOf(board.el)).toBeNull();
  });

  it("↻ 重新開始：有存過進度時先確認；按取消不動、確定就清掉這一個嵌入的進度再重來", async () => {
    const confirm = vi.fn(async () => false);
    const { host } = makeHost({ confirm });
    await host.states!.save("interactive/a.html", "", '{"A":5}');
    const b = buildInteractiveBlock(ref(), "彈簧", host, { mode: "large" });
    document.body.appendChild(b.el);
    await vi.waitFor(() => expect(frameOf(b.el)).not.toBeNull());
    const first = frameOf(b.el);
    click(b.el, "↻ 重新開始");
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(frameOf(b.el)).toBe(first);
    expect(await host.states!.load("interactive/a.html", "")).toEqual({ A: 5 });
    confirm.mockResolvedValue(true);
    const oldSrc = first!.contentWindow;
    // 清掉進度要一點時間：這段時間舊的網頁送來的進度不收（確定之後先停下網頁；子 agent 複查 P3）
    let finishClear: () => void = () => undefined;
    const realClear = host.states!.clear.bind(host.states!);
    const clearing = vi.spyOn(host.states!, "clear").mockImplementation(async (p, k) => {
      await new Promise<void>((r) => (finishClear = r));
      return realClear(p, k);
    });
    click(b.el, "↻ 重新開始");
    await vi.waitFor(() => expect(clearing).toHaveBeenCalled());
    expect(dispatchFrameMessage(oldSrc, msg({ type: "save", json: '{"A":6}' }))).toBe(false);
    finishClear();
    await vi.waitFor(() => expect(frameOf(b.el)).not.toBe(first));
    await vi.waitFor(() => expect(frameOf(b.el)).not.toBeNull());
    clearing.mockRestore();
    expect(await host.states!.load("interactive/a.html", "")).toBeNull();
    // 沒有存過進度：不用確認
    click(b.el, "↻ 重新開始");
    await Promise.resolve();
    expect(confirm).toHaveBeenCalledTimes(2);
    b.destroy();
  });

  it("桌面版：組好的網頁存成暫存檔、用網址載入（不是 srcdoc）；引用旁邊的檔案照暫存檔的 origin 認；拿掉時刪暫存檔", async () => {
    const released: string[] = [];
    const pages: string[] = [];
    const server = {
      origin: async () => "http://asset.localhost",
      put: async (html: string) => {
        pages.push(html);
        const url = `http://asset.localhost/run-${pages.length}.html`;
        return { url, release: () => released.push(url) };
      },
    };
    const { host } = makeHost({ server });
    const b = buildInteractiveBlock(ref(), "彈簧", host, { mode: "large" });
    document.body.appendChild(b.el);
    await vi.waitFor(() => expect(frameOf(b.el)).not.toBeNull());
    expect(frameOf(b.el)!.getAttribute("src")).toBe("http://asset.localhost/run-1.html");
    expect(frameOf(b.el)!.hasAttribute("srcdoc")).toBe(false);
    expect(pages[0]).toContain("<p>彈簧</p>");
    const doc = new DOMParser().parseFromString(pages[0], "text/html");
    const src = doc.querySelector('script[src^="data:text/javascript;base64,"]')!.getAttribute("src")!;
    expect(new TextDecoder().decode(Uint8Array.from(atob(src.split(",")[1]), (c) => c.charCodeAt(0)))).toContain('"appOrigin":"http://asset.localhost"');
    // 重新開始：舊的暫存檔刪掉、換新的
    click(b.el, "↻ 重新開始");
    await vi.waitFor(() => expect(frameOf(b.el)?.getAttribute("src")).toBe("http://asset.localhost/run-2.html"));
    expect(released).toEqual(["http://asset.localhost/run-1.html"]);
    b.destroy();
    expect(released).toEqual(["http://asset.localhost/run-1.html", "http://asset.localhost/run-2.html"]);
  });

  it("載入時帶上次存的進度（網頁的 wb.saved）", async () => {
    const { host } = makeHost();
    await host.states!.save("interactive/a.html", "", '{"A":7}');
    const b = buildInteractiveBlock(ref(), "彈簧", host, { mode: "large" });
    document.body.appendChild(b.el);
    await vi.waitFor(() => expect(frameOf(b.el)).not.toBeNull());
    // wb 的程式（含上次的進度）用 data 網址放進網頁
    const doc = new DOMParser().parseFromString(frameOf(b.el)!.srcdoc, "text/html");
    const src = doc.querySelector('script[src^="data:text/javascript;base64,"]')!.getAttribute("src")!;
    expect(new TextDecoder().decode(Uint8Array.from(atob(src.split(",")[1]), (c) => c.charCodeAt(0)))).toContain('"saved":{"A":7}');
    b.destroy();
  });
});
