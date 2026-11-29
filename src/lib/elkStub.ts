// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * elkjs 的空殼（2026-11-29 使用者決定：ELK 排版不打包）。
 *
 * elkjs 是 EPL-2.0 OR GPL-3.0-or-later：和本程式 GPL-3.0 第 7 條的額外許可（LICENSE-EXCEPTION.md）不相容
 * （另一個 AI 第 5 次複查）。Mermaid 12 的預設排版就是 ELK（最上層與狀態圖），所以 lib/markdown.ts 初始化時改成
 * 傳統的 dagre，fixMermaid 也把圖表自己指定的 ELK 排版（layout: elk、flowchart-elk）改成 dagre；vite.config.ts 把 elkjs
 * 換成這個空殼，只有漏網的寫法才會用到：回傳錯誤，說明怎麼改。
 */

export const ELK_UNAVAILABLE = "這個 App 沒有包含 ELK 排版（授權的關係），請改用預設排版：拿掉 layout: elk，或把 flowchart-elk 改成 flowchart。";

export default class ELK {
  layout(): Promise<never> {
    return Promise.reject(new Error(ELK_UNAVAILABLE));
  }
}
