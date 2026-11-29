// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/// <reference lib="webworker" />
/** 正規表示式搜尋放在背景執行緒（SPEC §12.8）：主執行緒超過 2 秒沒收到結果就結束這個執行緒。 */
import { findHits, type SearchQuery } from "./search";

self.onmessage = (e: MessageEvent<{ docs: string[][]; query: SearchQuery }>) => {
  try {
    self.postMessage(findHits(e.data.docs, e.data.query));
  } catch (err) {
    self.postMessage({ error: (err as Error).message });
  }
};
