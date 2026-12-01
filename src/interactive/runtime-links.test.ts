// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { interactiveRuntime } from "./runtime";

// 這一份單獨一個檔案：wb 在網頁裡只跑一次（document 上的 click 監聽不會疊好幾份）
const posted: Array<Record<string, unknown>> = [];
Object.defineProperty(window, "parent", { value: { postMessage: (m: unknown) => void posted.push(m as Record<string, unknown>) }, configurable: true });
// 模擬 opener 外掛注入每一個 frame 的程式：在 wb 之前登記、聽 window 的 click（冒泡），看到已經取消就不動作
const openerSaw: boolean[] = [];
window.addEventListener("click", (e) => void openerSaw.push(e.defaultPrevented));
interactiveRuntime({ inApp: true, params: {}, saved: null, theme: null, appOrigin: "http://app" });

describe("互動網頁裡的連結點了不會開（SPEC §9.3；2026-12-01 使用者定案：只說明、不開）", () => {
  it("取消導覽、送「被擋下：連結」（連結原本寫的 href）；點到連結裡面的字也算；同一頁的 # 錨點、網頁自己處理的不管；opener 看到已經取消", () => {
    document.body.innerHTML = `
      <a id="pdf" href="C:\\Users\\User\\x.pdf">講義</a>
      <a id="web" href="https://example.com/" target="_blank"><b id="inner">網站</b></a>
      <a id="top" href="#sec">回到上面</a>
      <a id="own" href="next.html">網頁自己處理</a>
      <map name="m"><area id="ar" href="D:\\ASR-Server" alt="資料夾"></map>
      <p id="sec">內容</p>`;
    document.getElementById("own")!.addEventListener("click", (e) => e.preventDefault());
    const click = (id: string) => {
      const e = new MouseEvent("click", { bubbles: true, cancelable: true });
      document.getElementById(id)!.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(["pdf", "inner", "top", "own", "ar"].map(click)).toEqual([true, true, false, true, true]);
    const links = posted.filter((m) => m.type === "blocked" && m.kind === "link").map((m) => m.uri);
    expect(links).toEqual(["C:\\Users\\User\\x.pdf", "https://example.com/", "D:\\ASR-Server"]);
    // opener 在 window 上、比 wb 晚收到：連結都已經取消（不會用 App 的通道開網址），# 錨點照常
    expect(openerSaw).toEqual([true, true, false, true, true]);
  });

  it("javascript: 連結不算（交給 CSP 擋、照原本的說明）；# 錨點用 Ctrl、Shift 點或 target=_blank 時取消（opener 會接走）、不說明；中鍵也算；SVG 的 xlink:href 也算（子 agent 複查）", () => {
    const from = posted.length;
    document.body.innerHTML = `
      <a id="top" href="#sec" target="_blank">錨點（新視窗）</a>
      <a id="top2" href=" #sec">錨點</a>
      <a id="pdf" href="C:/x.pdf">講義</a>
      <svg><a id="fig" xlink:href="fig.pdf"><text>圖</text></a></svg>
      <p id="sec">內容</p>`;
    // 網頁執行時才建的 javascript: 連結（組網頁時改寫不到的）
    const js = document.createElement("a");
    js.id = "js";
    js.href = " javascript:void 0";
    js.textContent = "加連結";
    document.body.append(js);
    const fire = (id: string, type = "click", init: MouseEventInit = {}) => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
      document.getElementById(id)!.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(fire("js")).toBe(false);
    expect(fire("top")).toBe(true);
    expect(fire("top2", "click", { ctrlKey: true })).toBe(true);
    expect(fire("top2")).toBe(false);
    expect(fire("pdf", "auxclick", { button: 1 })).toBe(true);
    expect(fire("pdf", "auxclick", { button: 2 })).toBe(false);
    expect(fire("fig")).toBe(true);
    const links = posted.slice(from).filter((m) => m.type === "blocked" && m.kind === "link").map((m) => m.uri);
    expect(links).toEqual(["C:/x.pdf", "fig.pdf"]);
  });
});
