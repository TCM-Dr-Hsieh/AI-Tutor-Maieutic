import { describe, expect, it } from "vitest";
import { applyLineOps, checkMarkdownStructure, closeOpenBlocks, numberLines } from "./lineOps";
import { renderMarkdown } from "./markdown";

const doc = ["a", "b", "c"].join("\n");

describe("applyLineOps", () => {
  it("uses original line numbers for every operation in one batch", () => {
    const r = applyLineOps(doc, [
      { op: "delete", line: 1 },
      { op: "replace", line: 3, content: "C" },
      { op: "insert", line: 2, content: "x" },
    ]);
    expect(r.ok && r.text).toBe(["x", "b", "C"].join("\n"));
  });

  it("appends with line = total + 1 and keeps the order of inserts at one line", () => {
    const r = applyLineOps(doc, [
      { op: "insert", line: 4, content: "d" },
      { op: "insert", line: 4, content: "e" },
    ]);
    expect(r.ok && r.text).toBe(["a", "b", "c", "d", "e"].join("\n"));
  });

  it("treats an empty board as zero lines", () => {
    const r = applyLineOps("", [{ op: "insert", line: 1, content: "first" }]);
    expect(r.ok && r.text).toBe("first");
    expect(numberLines("")).toContain("空的");
  });

  it("splits multi-line content", () => {
    const r = applyLineOps(doc, [{ op: "replace", line: 2, content: "b1\nb2" }]);
    expect(r.ok && r.text).toBe(["a", "b1", "b2", "c"].join("\n"));
  });

  it("refuses out-of-range lines and double edits of one line", () => {
    expect(applyLineOps(doc, [{ op: "delete", line: 4 }]).ok).toBe(false);
    expect(applyLineOps(doc, [{ op: "insert", line: 5, content: "z" }]).ok).toBe(false);
    expect(
      applyLineOps(doc, [
        { op: "delete", line: 2 },
        { op: "replace", line: 2, content: "q" },
      ]).ok,
    ).toBe(false);
  });

  it("accepts string line numbers from sloppy models", () => {
    const r = applyLineOps(doc, [{ op: "replace", line: "1" as unknown as number, content: "A" }]);
    expect(r.ok && r.text).toBe(["A", "b", "c"].join("\n"));
  });

  it("refuses an edit that leaves a code fence open", () => {
    const r = applyLineOps(doc, [{ op: "insert", line: 2, content: "```mermaid\nflowchart TD" }]);
    expect(r.ok).toBe(false);
  });
});

describe("checkMarkdownStructure", () => {
  it("finds an unclosed $$ block", () => {
    expect(checkMarkdownStructure(["$$", "x^2"].join("\n"))).toHaveLength(1);
    expect(checkMarkdownStructure(["$$", "x^2", "$$"].join("\n"))).toHaveLength(0);
  });

  it("ignores $$ inside code fences", () => {
    expect(checkMarkdownStructure(["```", "$$", "```"].join("\n"))).toHaveLength(0);
  });

  /**
   * 和白板顯示的 $$ 區塊一樣（lib/markdown.ts 的 math_block）：開頭是 $$ 的行開始，之後第一個結尾是 $$ 的行結束
   * （2026-11-28 子 agent 第二次複查 P2：原本只認整行剛好是 $$，下面兩種寫法顯示正常，卻被當成沒收尾）
   */
  it("$$ 和 \\begin、\\end 寫在同一行：和白板顯示一樣算收好", () => {
    const aligned = ["$$\\begin{aligned}", "a &= b \\\\", "c &= d", "\\end{aligned}", "$$"].join("\n");
    const cases = ["$$", "f(x) = \\begin{cases}", "1 & x>0", "\\end{cases}$$"].join("\n");
    for (const md of [aligned, cases]) {
      expect(checkMarkdownStructure(md)).toEqual([]);
      expect(closeOpenBlocks(md)).toBe(md);
    }
    expect(checkMarkdownStructure("$$\\begin{aligned}\na")).toHaveLength(1);
    expect(checkMarkdownStructure("$$x^2$$\n文字")).toEqual([]);
  });

  it("AI 在乾淨的白板上寫這種公式：不會被當成結構壞掉擋下", () => {
    const r = applyLineOps(doc, [{ op: "insert", line: 2, content: "$$\\begin{aligned}\na &= b\n\\end{aligned}\n$$" }]);
    expect(r.ok).toBe(true);
  });

  it("$$ 公式裡的 ``` 不算程式碼區塊", () => {
    expect(checkMarkdownStructure(["$$", "```", "x", "$$"].join("\n"))).toEqual([]);
    expect(closeOpenBlocks(["$$", "```", "x"].join("\n"))).toBe(["$$", "```", "x", "$$"].join("\n"));
  });
});

describe("closeOpenBlocks（PDF 轉成文字的每一頁自己收尾，SPEC §11.5）", () => {
  it("沒收尾的補上，補完和白板顯示的一致：後面的內容不會被吞進去", () => {
    const after = "\n\n[📄 下一頁](documents/a.pdf#page=2)";
    for (const md of ["$$\na = b", "```python\nprint(1)", "~~~\nx", "$$\\begin{cases}\n1"]) {
      const closed = closeOpenBlocks(md);
      expect(checkMarkdownStructure(closed)).toEqual([]);
      // 下一頁的連結照樣是一般的段落（沒有被吞進公式或程式碼）
      const html = renderMarkdown(closed + after);
      expect(html).toContain('href="documents/a.pdf#page=2"');
    }
  });

  it("程式碼區塊的結尾照開頭的長度（外層四個 ` 包住三個 ` 的）；清單裡沒收尾的程式碼在清單結束時就結束，不補", () => {
    const listed = ["1. 程式：", "   ```python", "   code"].join("\n");
    expect(closeOpenBlocks(listed)).toBe(listed);
    nextPageIntact(listed);
    const nested = ["````md", "```python", "x", "```"].join("\n");
    expect(checkMarkdownStructure(nested)).toHaveLength(1);
    expect(closeOpenBlocks(nested)).toBe(nested + "\n````");
    expect(checkMarkdownStructure(nested + "\n````")).toEqual([]);
  });

  it("清單裡縮排的 $$ 沒收尾：閱讀模式會一路往後找結尾（吞掉下一頁），照縮排補", () => {
    const md = ["- 公式：", "  $$", "  a = b"].join("\n");
    expect(closeOpenBlocks(md)).toBe(`${md}\n  $$`);
    nextPageIntact(closeOpenBlocks(md) + "\n\n$$\ny\n$$");
  });

  it("同一行裡的公式後面接文字（$$x^2$$ 是平方）：不算沒收尾、不補（補了會把後面的行吞進公式）", () => {
    const md = ["$$x^2$$ 是平方", "下一行的文字"].join("\n");
    expect(checkMarkdownStructure(md)).toEqual([]);
    expect(closeOpenBlocks(md)).toBe(md);
    expect(applyLineOps(doc, [{ op: "insert", line: 2, content: "$$x^2$$ 是平方" }]).ok).toBe(true);
  });

  /**
   * 2026-11-28 另一個 AI 複查 P2：照行掃描不懂清單、縮排四格這些容器的規則。清單項目同一行開頭的 ``` 認不出來，
   * 把它的結尾當成新的開頭、在頁尾多補一個，把下一頁吞進程式碼；縮排四格的 ``` 被當成結尾（CommonMark 不算），
   * 沒收尾的沒補。改用閱讀模式的解析器判斷：哪個區塊沒收尾、會吞掉後面的內容
   */
  const nextPage = "\n\n[📄 講義.pdf 第 2 頁](documents/a.pdf#page=2)\n\n第二頁的文字";
  const nextPageIntact = (md: string) => {
    const html = renderMarkdown(md + nextPage);
    expect(html).toContain('href="documents/a.pdf#page=2"');
    expect(html).toMatch(/<p>第二頁的文字<\/p>/);
  };

  it("清單項目同一行開頭的程式碼區塊（收好的）：不補、結構檢查通過、下一頁照常", () => {
    const md = ["- ```python", "  print(1)", "  ```", "", "後面的段落"].join("\n");
    expect(checkMarkdownStructure(md)).toEqual([]);
    expect(closeOpenBlocks(md)).toBe(md);
    nextPageIntact(closeOpenBlocks(md));
  });

  it("縮排四格的 ``` 不是結尾：算沒收尾、補上之後下一頁照常", () => {
    const md = ["```", "code", "    ```", "後面"].join("\n");
    expect(checkMarkdownStructure(md)).toHaveLength(1);
    expect(closeOpenBlocks(md)).not.toBe(md);
    nextPageIntact(closeOpenBlocks(md));
  });

  it("引文、清單裡沒收尾的程式碼區塊在容器結束時就結束（不會吞到下一頁）：不補", () => {
    for (const md of [["> ```", "> code"].join("\n"), ["- ```", "  code"].join("\n")]) {
      expect(checkMarkdownStructure(md)).toEqual([]);
      expect(closeOpenBlocks(md)).toBe(md);
      nextPageIntact(md);
    }
  });

  it("清單項目同一行開頭的 $$ 沒收尾：會吞掉後面（下一頁的公式和它配成一對），要補", () => {
    const md = ["- $$", "  x"].join("\n");
    expect(checkMarkdownStructure(md)).toHaveLength(1);
    const closed = closeOpenBlocks(md);
    expect(checkMarkdownStructure(closed)).toEqual([]);
    // 下一頁有公式時，原本會從這裡一路吞到那個公式
    const html = renderMarkdown(closed + nextPage + "\n\n$$\ny\n$$");
    expect(html).toContain('href="documents/a.pdf#page=2"');
  });

  it("各種沒收尾的頁補完都不吞下一頁", () => {
    for (const md of ["$$\na = b", "```python\nprint(1)", "~~~~\n~~~\nx", "$$\\begin{cases}\n1", "  ```js\n  x", "前言\n\n$$\nx\n```\ny"]) {
      const closed = closeOpenBlocks(md);
      expect(checkMarkdownStructure(closed)).toEqual([]);
      nextPageIntact(closed);
    }
  });

  it("正文剛好有探測用的字串（WB-PROBE-7F3Q）：收好的照樣算收好、不補（另一個 AI 第 2 次複查 P3）", () => {
    for (const md of [["```", "WB-PROBE-7F3Q", "```"].join("\n"), ["$$", "WB-PROBE-7F3Q", "$$"].join("\n"), "文字 WB-PROBE-7F3Q"]) {
      expect(checkMarkdownStructure(md)).toEqual([]);
      expect(closeOpenBlocks(md)).toBe(md);
      expect(applyLineOps("a\nb", [{ op: "insert", line: 2, content: md }]).ok).toBe(true);
      nextPageIntact(md);
    }
    // 沒收尾的照樣抓得到（CRLF、結尾有換行也一樣）
    for (const md of ["```\r\nWB-PROBE-7F3Q", "$$\nx\n", "```js\nx\n\n"]) expect(checkMarkdownStructure(md)).toHaveLength(1);
  });

  it("原文以單獨的 \\r 結尾：沒收尾的照樣抓得到、補上之後收好（另一個 AI 第 3 次複查 P3）", () => {
    for (const md of ["```\r", "```js\rx\r", "$$\rx\r", "$$\nx\r"]) {
      expect(checkMarkdownStructure(md)).toHaveLength(1);
      expect(checkMarkdownStructure(closeOpenBlocks(md))).toEqual([]);
    }
    for (const md of ["```\rx\r```\r", "$$\rx\r$$\r"]) expect(checkMarkdownStructure(md)).toEqual([]);
  });

  it("收好的不動", () => {
    for (const md of ["文字", "$$\na\n$$", "```\n$$\n```", "````\n```\n````"]) expect(closeOpenBlocks(md)).toBe(md);
  });
});
