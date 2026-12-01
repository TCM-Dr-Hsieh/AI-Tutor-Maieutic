// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { clampFrameHeight, dispatchFrameMessage, FRAME_SANDBOX, mountFrame } from "./frame";

const msg = (o: Record<string, unknown>) => ({ __wbInteractive: 1, ...o });

describe("隔離的 iframe（SPEC §9.3）", () => {
  it("sandbox 只給 allow-scripts、allow-pointer-lock；srcdoc 放組好的網頁；拿掉時 iframe 不見", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const m = mountFrame(host, { srcdoc: "<p>x</p>" }, {}, { title: "彈簧", height: 200 });
    expect(m.frame.getAttribute("sandbox")).toBe(FRAME_SANDBOX);
    expect(FRAME_SANDBOX.split(" ").sort()).toEqual(["allow-pointer-lock", "allow-scripts"]);
    expect(m.frame.srcdoc).toBe("<p>x</p>");
    expect(m.frame.title).toBe("彈簧");
    expect(m.frame.style.height).toBe("200px");
    m.destroy();
    expect(host.querySelector("iframe")).toBeNull();
  });

  it("只收這個 iframe 送來的、帶標記的訊息；形狀、長度不對的丟掉", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const got: string[] = [];
    const m = mountFrame(
      host,
      { srcdoc: "" },
      {
        ready: () => got.push("ready"),
        height: (h) => got.push(`h:${h}`),
        report: (t) => got.push(`r:${t}`),
        save: (j) => got.push(`s:${j.slice(0, 20)}`),
        error: (t) => got.push(`e:${t.length}`),
        blocked: (k, u) => got.push(`b:${k}:${u}`),
      },
      { title: "t" },
    );
    const src = m.frame.contentWindow;
    // 別的來源、沒有標記的不收
    expect(dispatchFrameMessage(window, msg({ type: "report", text: "x" }))).toBe(false);
    expect(dispatchFrameMessage(src, { type: "report", text: "x" })).toBe(false);
    expect(dispatchFrameMessage(src, msg({ type: "不認得" }))).toBe(false);
    dispatchFrameMessage(src, msg({ type: "ready" }));
    dispatchFrameMessage(src, msg({ type: "height", h: 320 }));
    dispatchFrameMessage(src, msg({ type: "height", h: "320" }));
    dispatchFrameMessage(src, msg({ type: "height", h: -1 }));
    dispatchFrameMessage(src, msg({ type: "report", text: 5 }));
    dispatchFrameMessage(src, msg({ type: "report", text: "振幅 2" }));
    dispatchFrameMessage(src, msg({ type: "error", text: "e".repeat(1000) }));
    dispatchFrameMessage(src, msg({ type: "blocked", kind: "net", uri: "https://cdn.example.com/x.js" }));
    dispatchFrameMessage(src, msg({ type: "blocked", kind: "奇怪", uri: "x" }));
    dispatchFrameMessage(src, msg({ type: "blocked", kind: "link", uri: "C:\\x.pdf" }));
    dispatchFrameMessage(src, msg({ type: "save", json: '{"A":1}' }));
    // 太大的進度：整個交給 App 判斷（說明「進度太大」），不截成壞掉的 JSON
    dispatchFrameMessage(src, msg({ type: "save", json: "x".repeat(300 * 1024) }));
    expect(got).toEqual(["ready", "h:320", "r:振幅 2", "e:300", "b:net:https://cdn.example.com/x.js", "b:other:x", "b:link:C:\\x.pdf", 's:{"A":1}', `s:${String.fromCharCode(0)}too-large`]);
    m.destroy();
    // 拿掉之後不收
    expect(dispatchFrameMessage(src, msg({ type: "ready" }))).toBe(false);
  });

  it("高度：最低 120px、最高約一個畫面高（預設 80vh）", () => {
    expect(clampFrameHeight(10, 1000)).toBe(120);
    expect(clampFrameHeight(500.2, 1000)).toBe(501);
    expect(clampFrameHeight(5000, 1000)).toBe(800);
    expect(clampFrameHeight(5000, 1000, 0.85)).toBe(850);
  });
});
