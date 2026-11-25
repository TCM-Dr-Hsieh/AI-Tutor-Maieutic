/**
 * 同一時間只播一個有聲音的東西（SPEC §11.6）：動畫的旁白與訊息朗讀。開始播的時候拿走，前一個就停。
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
