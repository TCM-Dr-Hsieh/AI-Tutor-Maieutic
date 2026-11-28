// @vitest-environment jsdom
/**
 * 全域的拖放防護（2026-11-28）：桌面版把檔案拖放交給網頁之後（tauri.conf.json 的 dragDropEnabled: false），
 * 檔案拖到沒有處理拖放的地方（左欄、標題列…）放開時，WebView2 的預設動作是打開那個檔案、整個 App 畫面被換掉。
 * 沒有區塊接手的檔案拖放：取消預設動作、不准放下；白板、對話框、共用資源接手的照常；拖的不是檔案（白板裡拖文字）不管。
 */
import { afterEach, describe, expect, it } from "vitest";
import { installDropGuard } from "./dropGuard";

function dragEvent(type: "dragover" | "drop", types: string[]) {
  const e = new Event(type, { bubbles: true, cancelable: true });
  const dataTransfer = { types, dropEffect: "copy" as string };
  Object.defineProperty(e, "dataTransfer", { value: dataTransfer });
  return { e, dataTransfer };
}

let remove: (() => void) | null = null;
afterEach(() => {
  remove?.();
  remove = null;
  document.body.innerHTML = "";
});

describe("全域的拖放防護", () => {
  it("檔案拖到沒有接手的地方：取消預設動作（不會打開檔案）、不准放下", () => {
    remove = installDropGuard(window);
    const over = dragEvent("dragover", ["Files"]);
    document.body.dispatchEvent(over.e);
    expect(over.e.defaultPrevented).toBe(true);
    expect(over.dataTransfer.dropEffect).toBe("none");
    const drop = dragEvent("drop", ["Files"]);
    document.body.dispatchEvent(drop.e);
    expect(drop.e.defaultPrevented).toBe(true);
  });

  it("有區塊接手的（白板、對話框）：不改它設定的放下方式", () => {
    remove = installDropGuard(window);
    const zone = document.createElement("div");
    document.body.appendChild(zone);
    zone.addEventListener("dragover", (e) => {
      e.preventDefault();
      (e as unknown as { dataTransfer: { dropEffect: string } }).dataTransfer.dropEffect = "copy";
    });
    const over = dragEvent("dragover", ["Files"]);
    zone.dispatchEvent(over.e);
    expect(over.dataTransfer.dropEffect).toBe("copy");
  });

  it("拖的不是檔案（白板裡拖文字）：不管", () => {
    remove = installDropGuard(window);
    const over = dragEvent("dragover", ["text/plain"]);
    document.body.dispatchEvent(over.e);
    expect(over.e.defaultPrevented).toBe(false);
    const drop = dragEvent("drop", ["text/plain"]);
    document.body.dispatchEvent(drop.e);
    expect(drop.e.defaultPrevented).toBe(false);
  });

  const LINK = ["text/uri-list", "text/plain", "text/html"];

  it("從瀏覽器拖連結到不能輸入的地方（左欄、對話訊息區）：不准放下、取消預設動作（不會把 App 換成那個網頁）", () => {
    remove = installDropGuard(window);
    document.body.innerHTML = `<nav><div class="msg">訊息</div></nav>`;
    const target = document.querySelector(".msg")!;
    const over = dragEvent("dragover", LINK);
    target.dispatchEvent(over.e);
    expect(over.e.defaultPrevented).toBe(true);
    expect(over.dataTransfer.dropEffect).toBe("none");
    const drop = dragEvent("drop", LINK);
    target.dispatchEvent(drop.e);
    expect(drop.e.defaultPrevented).toBe(true);
  });

  it("連結拖進輸入框、白板文字：照常插入網址", () => {
    remove = installDropGuard(window);
    document.body.innerHTML = `<textarea></textarea><input type="text"><input type="search"><div class="cm-content" contenteditable="true"><div class="cm-line"><span>x</span></div></div>`;
    for (const sel of ["textarea", "input[type=text]", "input[type=search]", ".cm-line span"]) {
      const el = document.querySelector(sel)!;
      const over = dragEvent("dragover", LINK);
      el.dispatchEvent(over.e);
      expect(over.e.defaultPrevented, sel).toBe(false);
      expect(over.dataTransfer.dropEffect, sel).toBe("copy");
      const drop = dragEvent("drop", LINK);
      el.dispatchEvent(drop.e);
      expect(drop.e.defaultPrevented, sel).toBe(false);
    }
  });

  it("連結拖到不能輸入的欄位（勾選框、數字欄、唯讀、停用、contenteditable=false 的區塊）：一樣擋下", () => {
    remove = installDropGuard(window);
    // 數字欄（設定的「每輪最多步驟」）：網址放進去沒有意義，WebView2 放開後的行為也不確定，一律擋下
    document.body.innerHTML = `<input type="checkbox"><input type="number"><textarea readonly></textarea><input type="text" disabled><div contenteditable="true"><span contenteditable="false"><b>圖</b></span></div>`;
    for (const sel of ["input[type=checkbox]", "input[type=number]", "textarea", "input[type=text]", "b"]) {
      const el = document.querySelector(sel)!;
      const over = dragEvent("dragover", LINK);
      el.dispatchEvent(over.e);
      expect(over.e.defaultPrevented, sel).toBe(true);
      const drop = dragEvent("drop", LINK);
      el.dispatchEvent(drop.e);
      expect(drop.e.defaultPrevented, sel).toBe(true);
    }
  });

  it("檔案拖到沒有區塊接手的輸入框：還是擋下（輸入框照常的只有連結）", () => {
    remove = installDropGuard(window);
    document.body.innerHTML = `<textarea></textarea>`;
    const el = document.querySelector("textarea")!;
    const over = dragEvent("dragover", ["Files"]);
    el.dispatchEvent(over.e);
    expect(over.e.defaultPrevented).toBe(true);
    const drop = dragEvent("drop", ["Files"]);
    el.dispatchEvent(drop.e);
    expect(drop.e.defaultPrevented).toBe(true);
  });

  it("移除之後不再攔", () => {
    installDropGuard(window)();
    const drop = dragEvent("drop", ["Files"]);
    document.body.dispatchEvent(drop.e);
    expect(drop.e.defaultPrevented).toBe(false);
  });
});
