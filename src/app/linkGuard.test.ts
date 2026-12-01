// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { installLinkGuard } from "./linkGuard";

let remove: (() => void) | null = null;
afterEach(() => {
  remove?.();
  remove = null;
  document.body.innerHTML = "";
});

function link(href: string, attrs: Record<string, string> = {}) {
  const a = document.createElement("a");
  a.setAttribute("href", href);
  for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
  a.innerHTML = "<span>點我</span>";
  document.body.appendChild(a);
  return a;
}

function clickOn(el: Element, init: MouseEventInit = {}, type = "click") {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(e);
  return e;
}

describe("全域的連結防護（SPEC §9.4）", () => {
  it("網址：不讓 App 的視窗換頁，交給系統瀏覽器（點到連結裡面的字也一樣）", () => {
    const open = vi.fn(async () => undefined);
    remove = installLinkGuard(window, open);
    const e = clickOn(link("https://example.com/a").querySelector("span")!);
    expect(e.defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledWith("https://example.com/a");
  });

  it("相對路徑、其他寫法：擋下、不打開", () => {
    const open = vi.fn(async () => undefined);
    remove = installLinkGuard(window, open);
    for (const h of ["interactive/a.html", "javascript:alert(1)", "file:///C:/x.exe", "/settings"]) {
      expect(clickOn(link(h)).defaultPrevented).toBe(true);
    }
    expect(open).not.toHaveBeenCalled();
  });

  it("有區塊接手的（自己 preventDefault）、頁內的錨點、下載的連結：不管", () => {
    const open = vi.fn(async () => undefined);
    remove = installLinkGuard(window, open);
    const a = link("https://example.com");
    a.addEventListener("click", (e) => e.preventDefault());
    clickOn(a);
    expect(open).not.toHaveBeenCalled();
    expect(clickOn(link("#top")).defaultPrevented).toBe(false);
    expect(clickOn(link("blob:x", { download: "a.xlsx" })).defaultPrevented).toBe(false);
  });

  it("中鍵也一樣；右鍵不管", () => {
    const open = vi.fn(async () => undefined);
    remove = installLinkGuard(window, open);
    const a = link("https://example.com/m");
    expect(clickOn(a, { button: 1 }, "auxclick").defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(clickOn(a, { button: 2 }, "auxclick").defaultPrevented).toBe(false);
  });
});
