// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 互動網頁可以 import 的內附套件（SPEC §9.3 的「套件」）：網頁裡寫的名稱 → 打包好的套件編號。
 * 打包在 scripts/interactiveLibs.ts（Vite 外掛，虛擬模組 `virtual:interactive-lib/<編號>`），這裡只有名稱，前後端共用。
 */
export const INTERACTIVE_LIB_IDS = ["three", "three-orbit", "three-css2d", "cannon", "matter", "jsxgraph", "3dmol", "katex"] as const;
export type InteractiveLibId = (typeof INTERACTIVE_LIB_IDS)[number];

/** 網頁裡 import 的名稱（同一個套件的別名都列出來） */
export const LIB_SPECIFIERS: Record<string, InteractiveLibId> = {
  three: "three",
  "three/addons/controls/OrbitControls.js": "three-orbit",
  "three/examples/jsm/controls/OrbitControls.js": "three-orbit",
  "three/addons/renderers/CSS2DRenderer.js": "three-css2d",
  "three/examples/jsm/renderers/CSS2DRenderer.js": "three-css2d",
  "cannon-es": "cannon",
  "matter-js": "matter",
  jsxgraph: "jsxgraph",
  "3dmol": "3dmol",
  katex: "katex",
};

/** 套件裡又 import 的（打包時留在外面，由同一張 import map 對到） */
export const LIB_DEPENDS: Partial<Record<InteractiveLibId, InteractiveLibId[]>> = {
  "three-orbit": ["three"],
  "three-css2d": ["three"],
};
