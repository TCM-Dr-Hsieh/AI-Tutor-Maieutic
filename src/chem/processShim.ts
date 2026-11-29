// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * Ketcher 的相依套件（Node 的 util 替代品）會讀 process.env.NODE_DEBUG，介面程式用到 global。瀏覽器沒有這兩個，
 * 在載入 Ketcher 之前補上（只在化學編輯視窗這個延遲載入的區塊用到）。
 */
const g = globalThis as unknown as { process?: { env: Record<string, string | undefined> }; global?: unknown };
g.process ??= { env: {} };
g.process.env ??= {};
// Ketcher 的介面程式也用到 Node 的 global
g.global ??= globalThis;

export {};
