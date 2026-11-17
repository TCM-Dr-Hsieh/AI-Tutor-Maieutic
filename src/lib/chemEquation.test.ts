import { describe, expect, it } from "vitest";
import { arrowCode, buildChemTex, insertAt, parseChemTex, wrapCjk } from "./chemEquation";

describe("化學方程式", () => {
  it("箭頭與條件", () => {
    expect(arrowCode("->")).toBe(" -> ");
    expect(arrowCode("<=>", "Fe", "\\Delta")).toBe(" <=>[Fe][\\Delta] ");
    expect(arrowCode("<=>>", "", "H2O")).toBe(" <=>>[][H2O] ");
    expect(arrowCode("->", "Pt")).toBe(" ->[Pt] ");
  });
  it("中文條件包成 \\text；方括號換成圓括號", () => {
    expect(wrapCjk("500°C、高壓")).toBe("500°C{\\text{、高壓}}");
    expect(arrowCode("->", "催化劑 [Ni]")).toBe(" ->[{\\text{催化劑}} (Ni)] ");
  });
  it("反應熱：寫出與讀回", () => {
    const tex = buildChemTex({ equation: "N2 + 3H2 -> 2NH3", deltaH: "-92 kJ/mol" });
    expect(tex).toBe("\\ce{N2 + 3H2 -> 2NH3} \\quad \\Delta H = \\pu{-92 kJ/mol}");
    expect(parseChemTex(tex)).toEqual({ equation: "N2 + 3H2 -> 2NH3", deltaH: "-92 kJ/mol" });
    expect(parseChemTex("\\ce{A ->[{\\text{加熱}}] B}")).toEqual({ equation: "A ->[{\\text{加熱}}] B", deltaH: "" });
    expect(parseChemTex("x^2")).toBeNull();
    expect(buildChemTex({ equation: "  ", deltaH: "1" })).toBe("");
  });
  it("在游標處插入，不重複空白", () => {
    expect(insertAt("A", 1, 1, " -> ")).toEqual({ text: "A -> ", cursor: 5 });
    expect(insertAt("A  B", 2, 2, " -> ")).toEqual({ text: "A -> B", cursor: 4 });
    expect(insertAt("H2O", 3, 3, "(l)")).toEqual({ text: "H2O(l)", cursor: 6 });
    expect(insertAt("", 0, 0, " + ")).toEqual({ text: "+ ", cursor: 2 });
  });
});
