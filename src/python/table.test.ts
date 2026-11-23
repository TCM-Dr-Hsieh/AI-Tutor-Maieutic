/**
 * Python 結果的表格（SPEC §12.9）：App 依表頭與儲存格的文字產生 Markdown 表格，
 * 儲存格放什麼文字，白板顯示出來就是那段文字（不會變成圖片、連結、HTML、公式、強調，也不會切開表格）。
 */
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../lib/markdown";
import { escapeCell, markdownTable } from "./table";

/**
 * 白板顯示出來的每一格（表頭、內容）的文字。看起來像網域的部分會變成連結（不會自動連線），拿掉連結的標籤再比；
 * 格子裡有其他標籤（圖片、公式、程式碼、強調……）就整個不算
 */
export function shownCells(md: string): string[] {
  const html = renderMarkdown(md);
  return [...html.matchAll(/<t[dh](?:\s[^>]*)?>([\s\S]*?)<\/t[dh]>/g)].map((m) => {
    const text = m[1].replace(/<a href="[^"<>]*">|<\/a>/g, "");
    return /</.test(text) ? `（有標籤：${m[1]}）` : text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  });
}

/** 固定種子的亂數（每次跑都一樣） */
function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed / 2 ** 31;
  };
}

describe("Python 結果的表格", () => {
  it("一般的數字、文字照原樣（不多加反斜線）", () => {
    expect(markdownTable(["班", "平均", "比例"], [["甲", "80.25", "-1.5e+10"], ["乙", "", "12%"]])).toBe(
      ["| 班 | 平均 | 比例 |", "| --- | --- | --- |", "| 甲 | 80.25 | -1.5e+10 |", "| 乙 |  | 12% |"].join("\n"),
    );
  });

  it("會被當成語法的符號都跳脫；換行變空格", () => {
    expect(escapeCell("![a](https://x/y.png)")).toBe("\\!\\[a\\](https\\://x/y.png)");
    expect(escapeCell("12:30")).toBe("12:30");
    expect(escapeCell("a|b\\c")).toBe("a\\|b\\\\c");
    expect(escapeCell("第一行\n第二行\r\n第三行")).toBe("第一行 第二行 第三行");
  });

  it("每一列補齊或截到表頭的欄數；沒有欄時是一個空欄", () => {
    expect(markdownTable(["a", "b"], [["1"], ["1", "2", "3"]])).toBe("| a | b |\n| --- | --- |\n| 1 |  |\n| 1 | 2 |");
    expect(markdownTable([], [[]])).toBe("|  |\n| --- |\n|  |");
  });

  it("網址照原樣顯示（底線、星號不會多出反斜線）", () => {
    const urls = ["https://example.com/my_page", "http://a.b/x*y*z", "見 https://evil.example/x.png>", "www.example.com/a_b_c", "mailto:a_b@example.com"];
    expect(shownCells(markdownTable(["網址"], urls.map((u) => [u])))).toEqual(["網址", ...urls]);
  });

  it("隨機的符號組合（含網址）：白板顯示的每一格都和原本的文字一樣，除了連結沒有任何標籤", () => {
    const alphabet = [..."![]()<>|\\`*_~$&#:/.-+=^{}\"' ", "a", "甲", "1", "http://", "https://x.y/", "www.", ".com", "@", "&amp;", "$$", "**", "~~", "\\$", "<img src=x>", "![x](y)"];
    const rand = rng(42);
    for (let n = 0; n < 500; n++) {
      const cell = () =>
        Array.from({ length: 1 + Math.floor(rand() * 8) }, () => alphabet[Math.floor(rand() * alphabet.length)])
          .join("")
          .trim();
      const header = [cell(), cell()];
      const rows = [[cell(), cell()], [cell(), cell()]];
      expect(shownCells(markdownTable(header, rows))).toEqual([...header, ...rows.flat()]);
    }
  });
});
