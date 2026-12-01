// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { interactiveRuntime } from "./runtime";

// 這一份單獨一個檔案：不在 App 裡（匯出的 .html 直接用瀏覽器開，沒有上層的 App），wb 只跑一次
interactiveRuntime({ inApp: false, params: {}, saved: null, theme: null, appOrigin: "" });

describe("匯出的互動網頁（不在 App 裡）的連結照常（SPEC §9.3；外部審查 P3）", () => {
  it("不取消連結：在瀏覽器裡沒有 App 的隔離、也沒有地方顯示說明，原本會被取消又沒有任何回饋", () => {
    document.body.innerHTML = `<a id="pdf" href="講義.pdf">講義</a><a id="web" href="https://example.com/" target="_blank">網站</a>`;
    for (const id of ["pdf", "web"]) {
      const e = new MouseEvent("click", { bubbles: true, cancelable: true });
      document.getElementById(id)!.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(false);
    }
  });
});
