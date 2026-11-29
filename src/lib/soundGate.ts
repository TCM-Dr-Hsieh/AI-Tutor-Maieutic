// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 同一時間只播一個有聲音的東西（SPEC §11.6）：動畫的旁白與訊息朗讀。開始播的時候拿走，前一個就停；開始休息時全部停（§7.4）。
 */
let owner: { stop(): void } | null = null;

/** 拿走（前一個停止）；回傳「放開」：播完或停止時呼叫 */
export function takeSound(o: { stop(): void }): () => void {
  if (owner && owner !== o) {
    const prev = owner;
    owner = null;
    prev.stop();
  }
  owner = o;
  return () => {
    if (owner === o) owner = null;
  };
}

/** 停掉正在播的（休息提醒的「開始休息」，SPEC §7.4）；有在播的時候回傳 true */
export function stopSound(): boolean {
  const prev = owner;
  owner = null;
  try {
    prev?.stop();
  } catch {
    // 停不掉也照樣往下（休息提醒還要暫停影片、換成休息中）
  }
  return !!prev;
}
