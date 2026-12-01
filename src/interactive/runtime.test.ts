// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { interactiveRuntime, type RuntimeBoot } from "./runtime";

type Wb = {
  inApp: boolean;
  params: Record<string, string>;
  saved: unknown;
  report(t: unknown): void;
  save(d: unknown): boolean;
  slider(o: object): HTMLElement & { value: number; input: HTMLInputElement };
  readout(o: object): HTMLElement & { set(v: unknown): void };
  button(o: object): HTMLButtonElement;
  panel(...a: unknown[]): HTMLElement;
};

const boot = (o: Partial<RuntimeBoot> = {}): RuntimeBoot => ({ inApp: true, params: {}, saved: null, theme: null, appOrigin: "http://app", ...o });

/** 假裝在 iframe 裡：上層視窗收訊息 */
function inFrame() {
  const posted: unknown[] = [];
  const parent = { postMessage: (m: unknown) => posted.push(m) };
  Object.defineProperty(window, "parent", { value: parent, configurable: true });
  return posted;
}

afterEach(() => {
  Object.defineProperty(window, "parent", { value: window, configurable: true });
  delete (window as unknown as { wb?: unknown }).wb;
  document.body.innerHTML = "";
});

const wb = () => (window as unknown as { wb: Wb }).wb;

describe("網頁裡的 wb 小模組（SPEC §9.3）", () => {
  it("學生用的那一份不換 requestAnimationFrame（只有試玩用的那一份改用計時器，SPEC §9.3）", () => {
    inFrame();
    const raf = window.requestAnimationFrame;
    const caf = window.cancelAnimationFrame;
    interactiveRuntime(boot());
    expect(window.requestAnimationFrame).toBe(raf);
    expect(window.cancelAnimationFrame).toBe(caf);
  });

  it("在 App 裡：回報、存進度用 postMessage 告訴 App（帶標記）；起始值、上次的進度照 App 給的", () => {
    const posted = inFrame();
    interactiveRuntime(boot({ params: { k: "8" }, saved: { A: 2 } }));
    expect(wb().inApp).toBe(true);
    expect(wb().params).toEqual({ k: "8" });
    expect(wb().saved).toEqual({ A: 2 });
    wb().report("  振幅 2  ");
    wb().report("");
    expect(wb().save({ A: 3 })).toBe(true);
    expect(posted).toEqual([
      { __wbInteractive: 1, type: "report", text: "振幅 2" },
      { __wbInteractive: 1, type: "save", json: '{"A":3}' },
    ]);
    // wb 不能被網頁改掉
    expect(Object.isFrozen(wb())).toBe(true);
  });

  it("轉不成 JSON 的進度：不送，說明錯在哪", () => {
    const posted = inFrame();
    interactiveRuntime(boot());
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(wb().save(loop)).toBe(false);
    expect(posted).toEqual([{ __wbInteractive: 1, type: "console", text: expect.stringContaining("wb.save") }]);
  });

  it("在 App 外（匯出後用瀏覽器開）：回報、存進度不做事；起始值讀網址的 #", () => {
    const spy = vi.spyOn(window, "postMessage");
    window.history.replaceState(null, "", "#k=8&m=2");
    interactiveRuntime(boot({ inApp: false, params: null }));
    expect(wb().inApp).toBe(false);
    expect(wb().params).toEqual({ k: "8", m: "2" });
    wb().report("x");
    expect(wb().save({ A: 1 })).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    window.history.replaceState(null, "", "#");
  });

  it("沒有上層視窗時，boot 說在 App 裡也不送", () => {
    interactiveRuntime(boot({ inApp: true }));
    expect(wb().inApp).toBe(false);
  });

  it("App 的顏色寫成 --wb-* 變數", () => {
    inFrame();
    interactiveRuntime(boot({ theme: { accent: "#123456" } }));
    expect(document.documentElement.style.getPropertyValue("--wb-accent")).toBe("#123456");
  });

  it("滑桿的 param：嵌入那一行、連結帶了而且是數字就從它開始（超出範圍夾在最小最大值），沒帶、不是數字用 value（2026-12-01 使用者定案）", () => {
    inFrame();
    interactiveRuntime(boot({ params: { k: "0.2", big: "9", bad: "x" } }));
    const k = wb().slider({ label: "阻尼係數 k", min: 0, max: 0.5, value: 0.05, param: "k", unit: "1/s" });
    expect(k.value).toBe(0.2);
    expect(k.querySelector("output")?.textContent).toBe("0.2 1/s");
    expect(wb().slider({ min: 0, max: 5, value: 1, param: "big" }).value).toBe(5);
    expect(wb().slider({ min: 0, max: 5, value: 1, param: "bad" }).value).toBe(1);
    expect(wb().slider({ min: 0, max: 5, value: 1, param: "沒有" }).value).toBe(1);
    // 起始值不在刻度上：不限刻度（和 value 一樣）
    expect(wb().slider({ min: 0, max: 0.5, value: 0.05, param: "k" }).input.step).toBe("0.005");
    // 設成不是數字的值（存的進度少了這個鍵：amp.value = wb.saved.A）不做事，不會跳到範圍的中點（子 agent 複查 P3）
    k.value = undefined as unknown as number;
    k.value = Number.NaN;
    k.value = "x" as unknown as number;
    expect(k.value).toBe(0.2);
    k.value = "0.3" as unknown as number;
    expect(k.value).toBe(0.3);
  });

  it("滑桿、讀數、按鈕、面板", () => {
    inFrame();
    interactiveRuntime(boot());
    const seen: number[] = [];
    const s = wb().slider({ label: "振幅", min: 0, max: 2, step: 0.1, value: 1, unit: "m", onInput: (v: number) => seen.push(v) });
    expect(s.querySelector("output")?.textContent).toBe("1 m");
    s.input.value = "1.5";
    s.input.dispatchEvent(new Event("input"));
    expect(seen).toEqual([1.5]);
    expect(s.value).toBe(1.5);
    s.value = 0.3;
    expect(s.querySelector("output")?.textContent).toBe("0.3 m");
    // 沒給 step：範圍的 1/100 附近好讀的 1、2、5 × 10ⁿ；起始值不在刻度上時不限刻度（原本 1～10 設成 4 會被吸到 3.97）
    const k = wb().slider({ label: "k", min: 1, max: 10, value: 4 });
    expect(k.input.step).toBe("0.1");
    expect(k.value).toBe(4);
    expect(wb().slider({ min: 0, max: 7, value: 3.33 }).input.step).toBe("any");
    expect(wb().slider({ min: 0, max: 1 }).input.step).toBe("0.01");
    expect(wb().slider({ min: 0, max: 300, value: 50 }).input.step).toBe("5");
    expect(wb().slider({ min: 1, max: 10, value: 4, step: 0.09 }).input.step).toBe("0.09");
    const r = wb().readout({ label: "週期", unit: "s", digits: 2, value: Math.PI });
    expect(r.textContent).toContain("3.14 s");
    let clicked = 0;
    const b = wb().button({ label: "看結果", onClick: () => clicked++, kind: "primary" });
    b.click();
    expect(clicked).toBe(1);
    expect(b.className).toContain("wb-primary");
    const p = wb().panel({ title: "參數", parent: document.body }, s, r, b);
    expect(p.parentElement).toBe(document.body);
    expect(p.querySelector(".wb-panel-title")?.textContent).toBe("參數");
    expect(p.children.length).toBe(4);
  });
});
