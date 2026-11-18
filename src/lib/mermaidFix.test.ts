import { describe, expect, it } from "vitest";
import { fixMermaid } from "./markdown";

describe("心智圖的括號修正（SPEC §11.1）", () => {
  it("含半形括號、但不是形狀語法的節點自動加上引號；行數不變", () => {
    const code = ["mindmap", "  root((多邊形))", "    內角和", "      (n-2)×180°", "      每個外角 = 360°/n", "    a[方形]", "    b(圓角)", '    說 "你好" (x)'].join("\n");
    const out = fixMermaid(code).split("\n");
    expect(out).toHaveLength(8);
    expect(out[1]).toBe("  root((多邊形))");
    expect(out[3]).toBe('      ["(n-2)×180°"]');
    expect(out[4]).toBe("      每個外角 = 360°/n");
    expect(out[5]).toBe("    a[方形]");
    expect(out[6]).toBe("    b(圓角)");
    expect(out[7]).toBe('    ["說 ＂你好＂ (x)"]');
  });
  it("圖示、樣式、註解行不動；不是心智圖不動", () => {
    const code = "%%{init: {}}%%\nmindmap\n  root\n    ::icon(fa fa-book)\n    :::urgent\n    %% (註解)";
    expect(fixMermaid(code)).toBe(code);
    const flow = "flowchart TD\n  A[(資料庫)] --> B";
    expect(fixMermaid(flow)).toBe(flow);
  });
});
