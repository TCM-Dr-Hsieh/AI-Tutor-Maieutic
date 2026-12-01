// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { interactiveRuntime } from "./runtime";

// 這一份單獨一個檔案：wb 在網頁裡只跑一次，事件的處理也只掛一次（同一個 jsdom 跑好幾次會重複收到）
function inFrame() {
  const posted: unknown[] = [];
  Object.defineProperty(window, "parent", { value: { postMessage: (m: unknown) => posted.push(m) }, configurable: true });
  return posted;
}
const boot = () => ({ inApp: true, params: {}, saved: null, theme: null, appOrigin: "http://app" });

describe("網頁裡的 wb 小模組：錯誤與被擋下的（SPEC §9.3）", () => {
  it("錯誤、被擋下的（旁邊的檔案、網路）、console.error 都告訴 App", () => {
    const posted = inFrame();
    interactiveRuntime(boot());
    window.dispatchEvent(new ErrorEvent("error", { message: "THREE is not defined", lineno: 12 }));
    const v = new Event("securitypolicyviolation") as Event & { blockedURI: string };
    Object.defineProperty(v, "blockedURI", { value: "http://app/ball.png" });
    document.dispatchEvent(v);
    const n = new Event("securitypolicyviolation");
    Object.defineProperty(n, "blockedURI", { value: "https://cdn.example.com/x.js" });
    document.dispatchEvent(n);
    // javascript: 網址、執行時才建的 <script>：CSP 的 script-src-elem 擋下（blockedURI 是 inline），說明給學生、AI
    const js = new Event("securitypolicyviolation");
    Object.defineProperty(js, "blockedURI", { value: "inline" });
    Object.defineProperty(js, "effectiveDirective", { value: "script-src-elem" });
    document.dispatchEvent(js);
    console.error("壞了", new Error("原因"));
    expect(posted).toEqual([
      { __wbInteractive: 1, type: "error", text: "THREE is not defined（第 12 行）" },
      { __wbInteractive: 1, type: "blocked", kind: "file", uri: "ball.png" },
      { __wbInteractive: 1, type: "blocked", kind: "net", uri: "https://cdn.example.com/x.js" },
      { __wbInteractive: 1, type: "blocked", kind: "frame", uri: "javascript: 網址或執行時才建的 <script>" },
      { __wbInteractive: 1, type: "console", text: "壞了 原因" },
    ]);
  });
});
