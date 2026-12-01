// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/// <reference types="vite/client" />

/** package.json 的版本（vite.config.ts 的 define） */
declare const __APP_VERSION__: string;
/** 打包時的 git 提交短編號；不在 git 裡就是空字串 */
declare const __APP_COMMIT__: string;

declare module "nerdamer/Algebra.js";
declare module "nerdamer/Calculus.js";
declare module "nerdamer/Solve.js";
declare module "mathjax-full/js/input/tex/AllPackages.js";

/** 互動網頁的內附套件（scripts/interactiveLibs.ts）：壓縮過的 ES module 文字與要一起放進網頁的樣式 */
declare module "virtual:interactive-lib/*" {
  const code: string;
  export default code;
  export const css: string;
}
