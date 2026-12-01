import { describe, expect, it } from "vitest";
import { cleanCaption, interactiveMarkdown, newInteractivePath, paramsKeyOf, parseInteractiveLine, parseInteractiveRef, previewPathOf, safeInteractivePath, statePathOf, titleSlug } from "./paths";

describe("互動網頁的路徑（SPEC §9.3）", () => {
  it("只認 interactive/ 底下一層的 .html：不是網址、沒有 ..、不是預覽圖與存的進度", () => {
    expect(safeInteractivePath("interactive/彈簧-ab12.html")).toBe("interactive/彈簧-ab12.html");
    expect(safeInteractivePath("./interactive/a.htm")).toBe("interactive/a.htm");
    // markdown-it 會把中文編碼：解碼後照樣認得
    expect(safeInteractivePath("interactive/%E5%BD%88%E7%B0%A7.html")).toBe("interactive/彈簧.html");
    for (const bad of ["interactive/../x.html", "interactive/sub/x.html", "attachments/x.html", "/interactive/x.html", "https://x.com/interactive/a.html", "interactive/x.svg", "interactive/", "interactive/..", "interactive/a\\b.html"]) {
      expect(safeInteractivePath(bad)).toBeNull();
    }
  });

  it("# 後面是起始值：照固定的順序整理成存進度的鍵", () => {
    const r = parseInteractiveRef("interactive/a.html#m=2&k=8");
    expect(r).toEqual({ path: "interactive/a.html", params: { m: "2", k: "8" }, paramsKey: "k=8&m=2" });
    expect(parseInteractiveRef("interactive/a.html#k=8&m=2")?.paramsKey).toBe("k=8&m=2");
    expect(parseInteractiveRef("interactive/a.html")?.paramsKey).toBe("");
    expect(paramsKeyOf({ b: "x y", a: "1" })).toBe("a=1&b=x+y");
  });

  it("自成一行的嵌入：圖說、括號裡的寫法（含起始值）", () => {
    expect(parseInteractiveLine("![彈簧模擬](interactive/a-ab12.html#k=4)")).toEqual({ caption: "彈簧模擬", target: "interactive/a-ab12.html#k=4", ref: { path: "interactive/a-ab12.html", params: { k: "4" }, paramsKey: "k=4" } });
    expect(parseInteractiveLine("文字 ![a](interactive/a.html)")).toBeNull();
    expect(parseInteractiveLine("![a](figures/a.svg)")).toBeNull();
  });

  it("預覽圖與存的進度在網頁旁邊", () => {
    expect(previewPathOf("interactive/a.html")).toBe("interactive/a.preview.svg");
    expect(statePathOf("interactive/a.htm")).toBe("interactive/a.state.json");
  });

  it("嵌入的那一行：圖說的方括號、換行換成空格；有起始值時帶 #", () => {
    expect(interactiveMarkdown("interactive/a.html", "振幅[與]週期\n實驗", { k: "8" })).toBe("![振幅 與 週期 實驗](interactive/a.html#k=8)");
    expect(interactiveMarkdown("interactive/a.html", "  ")).toBe("![互動模擬](interactive/a.html)");
    expect(cleanCaption("a]b")).toBe("a b");
  });

  it("檔名：標題去掉不能用的字元加 4 碼；碰到已經有的換一個", async () => {
    expect(titleSlug("簡諧運動 (振幅) #1?")).toBe("簡諧運動-振幅-1");
    expect(titleSlug("!!!")).toBe("interactive");
    const seq = [0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5];
    let i = 0;
    const taken = new Set(["interactive/簡諧運動-aaaa.html"]);
    const p = await newInteractivePath("簡諧運動", async (x) => taken.has(x), () => seq[i++ % seq.length]);
    expect(p).toMatch(/^interactive\/簡諧運動-[a-z2-9]{4}\.html$/);
    expect(p).not.toBe("interactive/簡諧運動-aaaa.html");
    expect(safeInteractivePath(p)).toBe(p);
  });
});
