/** 第十四輪審查（提交 7a59ee8 後，日常操作）：每一條對應一個回歸測試。 */
import { describe, expect, it } from "vitest";
import { chatMarkdown, linkPath } from "../export/markdown";
import { collectReferences, renderMarkdown } from "../lib/markdown";
import { findImages, parseSlides } from "../pack/markdown";
import type { ChatMessage } from "../session/types";

describe("#1 附件檔名含 # 的匯出連結", () => {
  it("每一段路徑各自編碼：# 不會被當成頁內錨點（2026-12-02 起中文照原字，只編碼會斷掉的字元）", () => {
    expect(linkPath("appendix/Homework #1.txt")).toBe("appendix/Homework%20%231.txt");
    expect(linkPath("appendix/問題?.pdf")).toBe("appendix/問題%3F.pdf");
  });

  it("對話紀錄裡的附件連結與連結文字", () => {
    const chat = [
      {
        role: "user",
        text: "請看作業",
        time: "2026-11-19T10:00:00Z",
        attachments: [{ id: "a1", name: "Homework #1 [final].txt", kind: "text", mime: "text/plain", size: 1, path: "attachments/a1.txt" }],
      },
    ] as unknown as ChatMessage[];
    const md = chatMarkdown("第 1 刷", chat, new Map([["a1", "appendix/Homework #1 [final].txt"]]));
    expect(md).toContain("📎 [Homework #1 \\[final\\].txt](appendix/Homework%20%231%20%5Bfinal%5D.txt)");
  });
});

describe("#2 投影片共用的參照式圖片", () => {
  const deck = ["# 第一頁", "", "![教學圖][fig]", "", "---", "", "# 最後一頁", "", "[fig]: images/fig.png", ""].join("\n");

  it("定義寫在最後一頁，第一頁也找得到圖、顯示得出來", () => {
    const { slides } = parseSlides(deck);
    expect(slides).toHaveLength(2);
    // 逐頁單獨解析：第一頁看不到定義（原本的問題）
    expect(findImages(slides[0].markdown)).toEqual([]);
    // 帶著整份投影片的定義
    const refs = collectReferences(slides.map((s) => s.markdown).join("\n\n"));
    expect(findImages(slides[0].markdown, refs)).toEqual([["教學圖", "images/fig.png"]]);
    const html = renderMarkdown(slides[0].markdown, (p) => (p === "images/fig.png" ? "blob:fig" : undefined), refs);
    expect(html).toContain('src="blob:fig"');
    expect(html).not.toContain("![教學圖]");
  });

  it("同名的定義以先出現的為準（和整份文件一起解析時一樣）；顯示不會改到收集好的定義", () => {
    const refs = collectReferences("[fig]: images/a.png\n\n[fig]: images/b.png\n");
    expect(findImages("![圖][fig]\n\n[fig]: images/c.png", refs)).toEqual([["圖", "images/a.png"]]);
    renderMarkdown("[other]: x.png\n", undefined, refs);
    expect(Object.keys(refs)).toEqual(["FIG"]);
  });
});
