import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown";

describe("中文粗體", () => {
  it("粗體結尾緊接全形標點或中文字時仍能結束", () => {
    const html = renderMarkdown("**第 1 章「再生不良性貧血」**是本課的核心。");
    expect(html).toContain("<strong>第 1 章「再生不良性貧血」</strong>是本課的核心");
  });

  it("一般英文粗體不受影響", () => {
    expect(renderMarkdown("a **bold** word")).toContain("<strong>bold</strong>");
  });
});
