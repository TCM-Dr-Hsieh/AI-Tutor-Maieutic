// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { dispatchFrameMessage } from "./frame";
import { checkInteractive, checkReport } from "./check";
import { ProbeSession } from "./probe";

/** 假的網頁：載入時送的訊息、list 列出的元件、每一步送的訊息 */
function fake(load: Array<Record<string, unknown>>, items: unknown[], onStep: (ref: string) => Array<Record<string, unknown>> = () => []) {
  const orig = ProbeSession.open;
  const seen: string[] = [];
  ProbeSession.open = async (...a: Parameters<typeof orig>) => {
    const s = await orig(...a);
    const win = s.frame!.contentWindow!;
    const emit = (m: Record<string, unknown>) => dispatchFrameMessage(win, { __wbInteractive: 1, ...m });
    Object.defineProperty(win, "postMessage", {
      configurable: true,
      value: (msg: { id: number; step: Record<string, unknown> }) =>
        queueMicrotask(() => {
          seen.push(String(msg.step.action));
          if (msg.step.action === "list") return emit({ type: "probe", id: msg.id, ok: true, result: items });
          for (const m of onStep(String(msg.step.ref))) emit(m);
          emit({ type: "probe", id: msg.id, ok: true, result: "ok" });
        }),
    });
    for (const m of load) emit(m);
    emit({ type: "ready" });
    return s;
  };
  return { seen, restore: () => (ProbeSession.open = orig) };
}

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

describe("make_interactive 的背景檢查：載入＋自動試玩（SPEC §9.3）", () => {
  it("載入時有錯誤：不自動試玩；沒有錯誤才試，試玩時被擋下的、console.error 也算進結果", async () => {
    const a = fake([{ type: "error", text: "THREE is not defined" }], [{ ref: "p1", kind: "button", name: "開始" }]);
    restore = a.restore;
    const bad = await checkInteractive("<p>x</p>");
    expect(bad.errors).toEqual(["THREE is not defined"]);
    expect(bad.autoplay).toBeUndefined();
    expect(a.seen).toEqual([]);
    a.restore();
    const b = fake([{ type: "console", text: "載入時的 console" }], [{ ref: "p1", kind: "button", name: "開始" }], () => [
      { type: "blocked", kind: "net", uri: "https://cdn.example.com/x.js" },
      { type: "blocked", kind: "link", uri: "C:\\x.pdf" },
      { type: "console", text: "按了之後的 console" },
    ]);
    restore = b.restore;
    // 網頁裡有連結（# 錨點不算）：告訴 AI 互動網頁裡的連結點不開（SPEC §9.3）
    // 註解裡的、javascript: 的（組網頁時改成 onclick，照樣能用）不算；SVG 的 xlink:href 算（子 agent 複查）
    const ok = await checkInteractive(
      `<p>x</p><a href="next.pdf">下一份</a><a href='#top'>上面</a><A HREF=https://example.com>網站</A><!-- <a href="old.pdf">舊的</a> --><a href=" javascript:go()">走</a><abbr data-href="x.pdf">縮寫</abbr><svg><a xlink:href="fig.pdf"><text>圖</text></a></svg>`,
    );
    expect(ok.errors).toEqual([]);
    expect(ok.autoplay).toMatchObject({ total: 1, done: 1, errors: [] });
    expect(ok.nets).toEqual(["https://cdn.example.com/x.js"]);
    expect(ok.links).toEqual(["next.pdf", "https://example.com", "fig.pdf", "C:\\x.pdf"]);
    expect(checkReport(ok)).toContain("網頁裡有連結（互動網頁裡的連結點不開；要給學生講義、網址，寫成白板上的連結）：next.pdf、https://example.com、fig.pdf、C:\\x.pdf");
    expect(ok.consoles).toEqual(["載入時的 console", "按了之後的 console"]);
    expect(checkReport(ok)).toContain("自動試玩：找到 1 步、試了 1 步，沒有錯誤。");
    // 不要自動試玩時（選項）
    const off = await checkInteractive("<p>x</p>", {}, {}, { autoplay: false });
    expect(off.autoplay).toBeUndefined();
  });
});
