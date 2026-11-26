/**
 * 白板工具列停用時的樣子（2026-11-26 使用者回報：AI 工作中「🖼 插入圖片」不能按，但沒有變淡，左右的按鈕都正常變淡）。
 * 它是包住選檔 <input> 的 <label>，吃不到 button:disabled 的樣式；停用時加 .disabled，樣式要和 button:disabled 一樣。
 * jsdom 不載入 CSS：這裡直接讀 styles.css 對照
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync("src/styles.css", "utf8");
const rule = (sel: string) => {
  const at = css.indexOf(`\n${sel} {`);
  expect(at, sel).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
};
const decls = (sel: string) =>
  rule(sel)
    .split("{")[1]
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean)
    .sort();

it("停用的 label 工具列按鈕（.tb.disabled）和 button:disabled 一樣變淡、游標一樣", () => {
  expect(decls(".tb.disabled")).toEqual(decls("button:disabled"));
  expect(decls(".tb.disabled")).toContain("opacity: 0.5");
});

it("停用的 label 工具列按鈕滑過時不變色（和停用的按鈕一樣）", () => {
  expect(css).toMatch(/\n\.tb:hover:not\(:disabled\):not\(\.disabled\) \{/);
  expect(css).not.toMatch(/\n\.tb:hover:not\(:disabled\) \{/);
});

it("白板的「🖼 插入圖片」在 AI 工作中（locked）加 .disabled，選檔的 input 也停用", () => {
  const src = readFileSync("src/components/Whiteboard.tsx", "utf8");
  const label = src.slice(src.indexOf("<label className={`tb file"), src.indexOf("🖼 插入圖片"));
  expect(label).toContain('${p.locked ? "disabled" : ""}');
  const input = src.slice(src.indexOf("🖼 插入圖片"), src.indexOf("</label>", src.indexOf("🖼 插入圖片")));
  expect(input).toContain("disabled={p.locked}");
});
