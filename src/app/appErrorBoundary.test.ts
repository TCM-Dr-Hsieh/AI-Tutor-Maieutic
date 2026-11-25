// @vitest-environment jsdom
/**
 * 最外層的錯誤邊界（2026-11-25 程式複查）：沒預料到的畫面錯誤顯示說明與「重新載入」，不是整個白畫面；
 * 重新載入前先把還沒存的內容存好（和關窗前同一套），存不好時讓使用者決定。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import AppErrorBoundary from "./AppErrorBoundary";
import { saveAfterCrash } from "./crashSave";
import { emptyAttempt, loadAttemptAt, saveAttemptAt } from "../session/attempts";
import { forgetUnsavedUnder, leftUnsavedEntries } from "../session/unsaved";
import { MemoryStore } from "../storage/memory";
import { enqueueSave } from "../storage/saveQueue";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  forgetUnsavedUnder("crash");
  vi.restoreAllMocks();
});

const boom = () => {
  throw new Error("Objects are not valid as a React child");
};

function render(child: () => unknown, props: { reload?: () => void; saveAll?: () => Promise<string | null> } = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(AppErrorBoundary, props, createElement(child as () => null))));
  return host;
}
const buttons = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>(".app-crash button")];
const tick = () => new Promise((r) => setTimeout(r, 0));

/** 存檔時 saving.json 寫不進去（fail 為 true 時） */
function flakyStore() {
  const store = new MemoryStore();
  const ctl = { fail: false };
  const write = store.writeBytes.bind(store);
  store.writeBytes = async (p, d) => {
    if (ctl.fail && p.endsWith("saving.json")) throw new Error("saving.json 寫入失敗");
    return write(p, d);
  };
  return { store, ctl };
}

it("裡面的元件出錯：顯示說明、錯誤訊息與「重新載入」，不是白畫面", () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const host = render(boom);
  expect(host.querySelector(".app-crash h2")?.textContent).toBe("畫面出了問題");
  expect(host.textContent).toContain("Objects are not valid as a React child");
  expect(buttons(host).map((b) => b.textContent)).toEqual(["重新載入"]);
});

it("沒有出錯：照常顯示裡面的內容", () => {
  const host = render(() => createElement("p", null, "正常的畫面"));
  expect(host.textContent).toBe("正常的畫面");
  expect(host.querySelector(".app-crash")).toBeNull();
});

it("按「重新載入」先等存檔寫完才重新載入（等待時按鈕顯示「存檔中…」）", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  let finish!: () => void;
  const saving = enqueueSave("crash/a", () => new Promise<void>((r) => (finish = r)));
  const reload = vi.fn();
  const host = render(boom, { reload, saveAll: () => saveAfterCrash(new MemoryStore()) });
  await act(async () => buttons(host)[0].click());
  expect(buttons(host)[0].textContent).toBe("存檔中…");
  expect(buttons(host)[0].disabled).toBe(true);
  expect(reload).not.toHaveBeenCalled();
  await act(async () => {
    finish();
    await saving;
    for (let i = 0; i < 5; i++) await tick();
  });
  expect(reload).toHaveBeenCalledTimes(1);
});

it("離開時存檔失敗、留在記憶體的修改：按「重新載入」先補存，存好才重新載入", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { store, ctl } = flakyStore();
  ctl.fail = true;
  await expect(saveAttemptAt(store, "crash/a1", { ...emptyAttempt("a1"), markdown: "出錯前寫的\n" }, new Set(), { rev: { current: 0 }, closed: () => true })).rejects.toThrow();
  expect(leftUnsavedEntries()).toHaveLength(1);
  ctl.fail = false;
  const reload = vi.fn();
  const host = render(boom, { reload, saveAll: () => saveAfterCrash(store) });
  await act(async () => {
    buttons(host)[0].click();
    for (let i = 0; i < 20 && !reload.mock.calls.length; i++) await new Promise((r) => setTimeout(r, 20));
  });
  expect(reload).toHaveBeenCalledTimes(1);
  expect((await loadAttemptAt(store, "crash/a1", "a1")).markdown).toBe("出錯前寫的\n");
});

it("補存還是失敗：不重新載入，說明還有修改沒存好；「再試一次」恢復後存好才重新載入，「不存，直接重新載入」才放棄", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { store, ctl } = flakyStore();
  ctl.fail = true;
  await expect(saveAttemptAt(store, "crash/a1", { ...emptyAttempt("a1"), markdown: "出錯前寫的\n" }, new Set(), { rev: { current: 0 }, closed: () => true })).rejects.toThrow();
  const reload = vi.fn();
  const host = render(boom, { reload, saveAll: () => saveAfterCrash(store, 500) });
  await act(async () => {
    buttons(host)[0].click();
    for (let i = 0; i < 40 && !host.querySelector(".app-crash .warn"); i++) await new Promise((r) => setTimeout(r, 25));
  });
  expect(reload).not.toHaveBeenCalled();
  expect(host.querySelector(".app-crash .warn")?.textContent).toMatch(/還有修改沒存好（.*saving\.json 寫入失敗.*）/);
  expect(buttons(host).map((b) => b.textContent)).toEqual(["再試一次", "不存，直接重新載入"]);
  // 恢復之後再試一次：存好才重新載入
  ctl.fail = false;
  await act(async () => {
    buttons(host)[0].click();
    for (let i = 0; i < 20 && !reload.mock.calls.length; i++) await new Promise((r) => setTimeout(r, 20));
  });
  expect(reload).toHaveBeenCalledTimes(1);
  expect((await loadAttemptAt(store, "crash/a1", "a1")).markdown).toBe("出錯前寫的\n");
});

it("存不好時選「不存，直接重新載入」：直接重新載入", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const reload = vi.fn();
  const host = render(boom, { reload, saveAll: async () => "存檔超過 10 秒還沒完成" });
  await act(async () => {
    buttons(host)[0].click();
    await tick();
  });
  expect(reload).not.toHaveBeenCalled();
  await act(async () => buttons(host)[1].click());
  expect(reload).toHaveBeenCalledTimes(1);
});
