// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 🏷 請 AI 重新標註（SPEC §11）：AI 微調或裁切之後，標籤文字不變，請能看圖的模型把每個標籤重新放到正確的位置。
 * 一次專用的 AI 呼叫，輸出 JSON；標籤文字對不上、格式錯就重試一次，再失敗就不改圖（fail-closed）。
 */
import { chatCompletion, ensureActive, MediaRejectedError, type LlmConfig } from "../agent/openrouter";
import { extractJson } from "../session/assess";
import { cleanLabels, type Label } from "./imageFigure";

const SYSTEM = `你是教科書插圖的標註員。圖上原本有一些中文標籤，但圖改過了，標籤的位置可能不對。請看附上的圖，把每一個標籤重新放到正確的位置。

座標一律是 0～1 的比例，原點在圖的左上角（x 向右、y 向下）。
- pointTo：標籤要指的構造位置（指引線的終點），一定要落在那個構造上。
- at：標籤文字的位置，放在構造旁邊的空白處，不要蓋住重點，也不要和其他標籤重疊；離 pointTo 不要太遠。
- 標籤文字必須和原本完全一樣，不可以增加、刪除或改字。圖上真的找不到某個構造時，pointTo 指向最接近的位置，並把那個標籤放在最後。

只輸出一個 JSON 物件：{"labels":[{"text":"…","at":[0.1,0.2],"pointTo":[0.3,0.4]}]}`;

/** 檢查模型的輸出：文字要和原本的標籤一一對應 */
export function parseRelabel(raw: unknown, original: Label[]): Label[] {
  const list = cleanLabels((raw as { labels?: unknown })?.labels);
  const want = original.map((l) => l.text);
  const got = list.map((l) => l.text);
  const missing = want.filter((t) => !got.includes(t));
  if (missing.length) throw new Error(`少了標籤：${missing.join("、")}`);
  // 依原本的順序，每個文字取第一筆；原本有指引線的保留指引線
  return original.map((o) => {
    const hit = list.find((l) => l.text === o.text)!;
    return { text: o.text, at: hit.at, ...(hit.pointTo ? { pointTo: hit.pointTo } : o.pointTo ? { pointTo: o.pointTo } : {}) };
  });
}

export async function relabelImage(llm: LlmConfig, model: string, imageDataUrl: string, labels: Label[]): Promise<Label[]> {
  const list = labels.map((l, i) => `${i + 1}. 「${l.text}」（原本：文字 [${l.at.join(", ")}]${l.pointTo ? `，指向 [${l.pointTo.join(", ")}]` : ""}）`).join("\n");
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const messages = [
      { role: "system" as const, content: SYSTEM },
      {
        role: "user" as const,
        content: [
          { type: "text" as const, text: `要重新放置的標籤：\n${list}${lastError ? `\n\n上一次的輸出無法使用（${lastError.message}）。請只輸出符合格式的 JSON，標籤文字要和上面完全一樣。` : ""}` },
          { type: "image_url" as const, image_url: { url: imageDataUrl } },
        ],
      },
    ];
    let res: Awaited<ReturnType<typeof chatCompletion>>;
    try {
      res = await chatCompletion(llm, { model, temperature: 0.2, messages }, { media: "required" });
    } catch (e) {
      // 沒有圖就沒意義：不拿掉圖重送（SPEC §12.6）
      if (e instanceof MediaRejectedError) throw new Error("重新標註失敗：這個模型看不到圖，沒辦法重新放標籤。可以到「設定」換成能讀圖的模型。圖沒有改變。");
      throw e;
    }
    ensureActive(llm);
    try {
      return parseRelabel(extractJson(res.message.content ?? "", "標註員"), labels);
    } catch (e) {
      lastError = e as Error;
    }
  }
  throw new Error(`重新標註失敗：${lastError?.message ?? "未知錯誤"}。圖沒有改變，請稍後再試。`);
}
