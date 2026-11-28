/**
 * $$ 公式區塊的開頭與結尾：白板的即時預覽（editor/livePreview.ts 的 scanBlocks）、閱讀模式（lib/markdown.ts 的 math_block）、
 * AI 改白板時的結構檢查與 PDF 每頁的收尾（lib/lineOps.ts）三邊用同一個規則（2026-11-28 子 agent 第三次複查 P2）：
 * - 開頭是 $$ 的行開始（$$\begin{aligned} 這種和公式寫在同一行的也算）；同一行後面還有 $$ 的（$$x$$、$$x$$ 是平方）不算。
 * - 之後第一個結尾是 $$ 的行結束（單獨的 $$、\end{cases}$$ 都算）。
 * 原本即時預覽只認整行剛好是 $$：`$$\begin{aligned}` … 單獨 `$$` 的寫法，最後那行 $$ 被當成新的開頭、找不到結尾，
 * 底下的圖、頁面圖、表格、mermaid 全部不預覽；結構檢查卻放行。
 */
import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { inlineMathSpans, scanBlocks } from "../editor/livePreview";
import { parseBlocks, parseMarkdown, renderMarkdown } from "./markdown";
import { applyLineOps, checkMarkdownStructure } from "./lineOps";
import { mathBlockOpen } from "./mathBlock";

const kinds = (doc: string) => scanBlocks(EditorState.create({ doc, extensions: [markdown()] })).map((b) => [b.kind, b.content]);

describe("即時預覽的行內公式", () => {
  const spans = (doc: string) => inlineMathSpans(EditorState.create({ doc, extensions: [markdown()] })).map((m) => m.tex);

  it("程式碼區塊裡的 $ 不畫成公式（閱讀模式照原樣顯示；原本只跳過開頭結尾那兩行）", () => {
    expect(spans(["```bash", "echo $HOME $PATH", "```", "", "文字 $x$"].join("\n"))).toEqual(["x"]);
    expect(spans(["~~~", "a $b$ c", "~~~"].join("\n"))).toEqual([]);
    expect(spans(["- ```sh", "  echo $A $B", "  ```", "", "$y$"].join("\n"))).toEqual(["y"]);
  });

  it("縮排四格的程式碼裡的 $ 不畫成公式（閱讀模式是程式碼；另一個 AI 第 2 次複查記下的既有差異）", () => {
    expect(spans(["    echo $HOME $PATH", "", "文字 $x$"].join("\n"))).toEqual(["x"]);
    expect(spans(["- 步驟", "", "      echo $A $B", "", "$y$"].join("\n"))).toEqual(["y"]);
    // 空格和 Tab 混用的縮排（兩個空格接一個 Tab）：閱讀模式也是程式碼
    expect(spans(["文字", "", "  \techo $A $B", "", "$y$"].join("\n"))).toEqual(["y"]);
    // 引文、清單項目同一行的縮排程式碼（行首是 > 或 -；另一個 AI 第 3 次複查 P3）
    expect(spans([">     echo $HOME $PATH", "", "$y$"].join("\n"))).toEqual(["y"]);
    expect(spans(["-     echo $HOME $PATH", "", "$y$"].join("\n"))).toEqual(["y"]);
  });

  it("一般段落、清單裡的行內公式照樣畫；有預覽的區塊（圖、單行公式）那一行不畫", () => {
    expect(spans(["文字 $a$", "- 清單 $b$"].join("\n"))).toEqual(["a", "b"]);
    expect(spans(["![圖 $x$](figures/b.svg)", "$$y$$", "後面 $z$"].join("\n"))).toEqual(["z"]);
  });
});

describe("只解析區塊結構（parseBlocks）：程式碼、公式區塊的範圍和完整解析一樣", () => {
  const ranges = (tokens: ReturnType<typeof parseMarkdown>) => tokens.filter((t) => t.type === "fence" || t.type === "math_block").map((t) => [t.type, t.map, t.content, t.markup, t.info]);

  it("各種寫法都一樣", () => {
    for (const doc of [
      ["前言 **粗體** $x$ [連結](a.md)", "", "```python", "print(1)", "```", "", "$$\\begin{aligned}", "a", "\\end{aligned}", "$$", "", "- ```js", "  x", "  ```", "", "> ```", "> y", "", "| a | b |", "| - | - |", "| 1 | 2 |", "", "````md", "```", "z", "```", "````", "", "$$x$$ 是平方", "文字", "$$", "w", "$$"].join("\n"),
      ["```", "沒收尾", "    ```"].join("\n"),
      ["- $$", "  x", "", "$$", "y", "$$"].join("\n"),
    ]) {
      expect(ranges(parseBlocks(doc))).toEqual(ranges(parseMarkdown(doc)));
    }
  });
});

describe("mathBlockOpen", () => {
  it("開頭是 $$、同一行後面沒有 $$：是開頭，回傳那一行剩下的內容", () => {
    expect(mathBlockOpen("$$")).toBe("");
    expect(mathBlockOpen("$$\\begin{aligned}")).toBe("\\begin{aligned}");
    expect(mathBlockOpen("$$x$$")).toBeNull();
    expect(mathBlockOpen("$$x^2$$ 是平方")).toBeNull();
    expect(mathBlockOpen("文字 $$")).toBeNull();
  });
});

describe("即時預覽、閱讀模式、結構檢查一致", () => {
  const aligned = ["前言", "$$\\begin{aligned}", "a &= b", "\\end{aligned}", "$$", "![圖](figures/b.svg)"].join("\n");
  const cases = ["前言", "$$", "f = \\begin{cases}", "1", "\\end{cases}$$", "![圖](figures/b.svg)"].join("\n");

  it("即時預覽：$$\\begin{aligned} … 單獨 $$ 是一個公式，後面的圖照樣預覽", () => {
    expect(kinds(aligned)).toEqual([
      ["math", "\\begin{aligned}\na &= b\n\\end{aligned}"],
      ["figure", "圖"],
    ]);
    expect(kinds(cases)).toEqual([
      ["math", "f = \\begin{cases}\n1\n\\end{cases}"],
      ["figure", "圖"],
    ]);
  });

  it("即時預覽：同一行的公式接文字不算開頭，後面的公式照樣配對", () => {
    expect(kinds(["$$x^2$$ 是平方", "文字", "$$", "a", "$$", "![圖](figures/b.svg)"].join("\n"))).toEqual([
      ["math", "a"],
      ["figure", "圖"],
    ]);
  });

  it("即時預覽：開頭是 $$ 卻沒有結尾（打到一半、忘了收尾）：那一行當成一般文字，後面照樣預覽（和閱讀模式一樣；第四次複查 P3）", () => {
    expect(kinds(["$$E = mc^2 是質能", "![圖](figures/b.svg)"].join("\n"))).toEqual([["figure", "圖"]]);
    expect(kinds(["$$", "x^2", "![圖](figures/b.svg)"].join("\n"))).toEqual([["figure", "圖"]]);
  });

  /**
   * 2026-11-28 子 agent 複查（另一個 AI 第 1 次之後）P2：即時預覽照行判斷程式碼區塊，不懂清單、縮排四格的規則，
   * 和閱讀模式（結構檢查、每頁收尾也照它）不一致，底下的預覽整片失效。改成程式碼、公式區塊的範圍照閱讀模式的解析器
   */
  it("即時預覽：清單項目同一行開頭的程式碼區塊（收好的）照閱讀模式配對，後面的圖照樣預覽", () => {
    expect(kinds(["- ```python", "  print(1)", "  ```", "", "![圖](figures/b.svg)"].join("\n"))).toEqual([["figure", "圖"]]);
  });

  it("即時預覽：清單裡沒收尾的程式碼區塊在清單結束時就結束，後面的圖照樣預覽", () => {
    expect(kinds(["1. 步驟：", "   ```bash", "   pip install x", "", "![圖](figures/b.svg)"].join("\n"))).toEqual([["figure", "圖"]]);
  });

  it("即時預覽：縮排四格的 ``` 不是結尾（補上結尾之後），後面的圖照樣預覽", () => {
    expect(kinds(["```", "code", "    ```", "```", "", "![圖](figures/b.svg)"].join("\n"))).toEqual([["figure", "圖"]]);
  });

  it("即時預覽：最外層的 mermaid 照樣預覽；清單、引文裡的照原樣顯示（和原本一樣）", () => {
    expect(kinds(["```mermaid", "graph TD", "A-->B", "```"].join("\n"))).toEqual([["mermaid", "graph TD\nA-->B"]]);
    expect(kinds(["- ```mermaid", "  graph TD", "  ```", "", "> ```mermaid", "> graph TD", "> ```"].join("\n"))).toEqual([]);
    // 沒收尾、結尾比開頭短（```` 開頭、``` 結尾）：閱讀模式到文件結束都是程式碼，不預覽
    expect(kinds(["```mermaid", "graph TD"].join("\n"))).toEqual([]);
    expect(kinds(["````mermaid", "graph TD", "```"].join("\n"))).toEqual([]);
    expect(kinds(["```mermaid", "graph TD", "~~~"].join("\n"))).toEqual([]);
    // 縮排四格的那一行停在文件最後：閱讀模式不算結尾（子 agent 第七次複查 P3）
    expect(kinds(["```mermaid", "graph TD", "    ```"].join("\n"))).toEqual([]);
    // 清單裡的 $$ 公式：閱讀模式是公式，照原樣顯示（只預覽獨立一行開頭的），裡面的圖不當成圖
    expect(kinds(["- $$", "  ![圖](figures/b.svg)", "  $$", "", "$$", "x", "$$"].join("\n"))).toEqual([["math", "x"]]);
  });

  it("閱讀模式：同一行的公式接文字不會把後面的行吞進公式", () => {
    const html = renderMarkdown(["$$x^2$$ 是平方", "", "中間的文字", "", "$$", "a", "$$"].join("\n"));
    expect(html).toContain("中間的文字");
    expect(html).not.toMatch(/math-block[^]*中間的文字/);
    expect((html.match(/class="math-block"/g) ?? []).length).toBe(1);
  });

  it("結構檢查：兩種寫法都算收好；在乾淨的白板寫進去不會被擋", () => {
    for (const md of [aligned, cases]) {
      expect(checkMarkdownStructure(md)).toEqual([]);
      expect(applyLineOps("a\nb", [{ op: "insert", line: 2, content: md }]).ok).toBe(true);
    }
  });
});
