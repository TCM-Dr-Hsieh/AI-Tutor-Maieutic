// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 互動網頁的內附套件：用到時才載入那一塊（scripts/interactiveLibs.ts 打包好的文字），載入一次就留著 */
import type { InteractiveLibId } from "./libIds";
import type { LibLoader } from "./page";

type LibModule = { default: string; css: string };

const LOADERS: Record<InteractiveLibId, () => Promise<LibModule>> = {
  three: () => import("virtual:interactive-lib/three"),
  "three-orbit": () => import("virtual:interactive-lib/three-orbit"),
  "three-css2d": () => import("virtual:interactive-lib/three-css2d"),
  cannon: () => import("virtual:interactive-lib/cannon"),
  matter: () => import("virtual:interactive-lib/matter"),
  jsxgraph: () => import("virtual:interactive-lib/jsxgraph"),
  "3dmol": () => import("virtual:interactive-lib/3dmol"),
  katex: () => import("virtual:interactive-lib/katex"),
};

const cache = new Map<InteractiveLibId, Promise<{ code: string; css: string }>>();

export const loadLib: LibLoader = (id) => {
  let job = cache.get(id);
  if (!job) {
    job = LOADERS[id]().then((m) => ({ code: m.default, css: m.css }));
    job.catch(() => cache.delete(id));
    cache.set(id, job);
  }
  return job;
};
