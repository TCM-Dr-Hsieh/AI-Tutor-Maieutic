/**
 * 對話視窗不繼承外層的文字樣式（2026-11-29 手動測試 11.6）：視窗不是 portal，訊息裡附件的檢視視窗放在學生訊息的
 * 藍色泡泡裡（白字、保留換行），打開後「AI 讀到的內容」也是白字，放在淺色背景上幾乎看不見。
 * 視窗自己設定文字顏色、換行；附件文字框、說明文字有自己的設定照舊。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/styles.css", "utf-8");
const rule = (selector: string) => {
  const m = new RegExp(`(^|\\n)${selector.replace(/\./g, "\\.")} \\{([^}]*)\\}`).exec(css);
  return m ? m[2] : "";
};

describe("對話視窗的文字樣式", () => {
  it("視窗自己設定文字顏色（不繼承訊息泡泡的白字）、換行方式", () => {
    const modal = rule(".modal");
    expect(modal).toMatch(/background: var\(--panel\);/);
    expect(modal).toMatch(/\bcolor: var\(--ink\);/);
    expect(modal).toMatch(/white-space: normal;/);
    // 很長、沒有空格的字串（網址、長檔名）在視窗寬度內斷行
    expect(modal).toMatch(/overflow-wrap: break-word;/);
  });

  it("很長、沒有空格的檔名或內文不會把視窗推出畫面（另一個 AI 複查 P2）：視窗可以縮窄，標題可以斷行，關閉鈕保留寬度", () => {
    // 背景是 grid 置中：視窗的最小寬度預設是內容的最小寬度，一長串字會撐寬整欄
    expect(rule(".modal-backdrop")).toMatch(/display: grid;/);
    expect(rule(".modal")).toMatch(/min-width: 0;/);
    const h3 = rule(".modal-head h3");
    expect(h3).toMatch(/min-width: 0;/);
    expect(h3).toMatch(/overflow-wrap: anywhere;/);
    expect(rule(".modal-head > button")).toMatch(/flex-shrink: 0;/);
  });

  it("學生訊息的泡泡照舊是白字（視窗要自己蓋過去）", () => {
    expect(rule(".msg-user .bubble")).toMatch(/color: #fff;/);
  });
});
