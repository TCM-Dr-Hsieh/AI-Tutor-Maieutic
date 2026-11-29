import { describe, expect, it } from "vitest";
import { fixMermaid, mermaidWithDirective } from "./markdown";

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

describe("ELK 排版不打包（2026-11-29 使用者決定）：改用預設排版，圖照樣畫得出來", () => {
  it("flowchart-elk、frontmatter 的 layout: elk、init 指令的 elk 都改成預設（dagre）；行數不變；別的不動", () => {
    expect(fixMermaid("flowchart-elk TD\n  A --> B")).toBe("flowchart TD\n  A --> B");
    expect(fixMermaid("---\nconfig:\n  layout: elk\n---\nflowchart LR\n  A --> B")).toBe("---\nconfig:\n  layout: dagre\n---\nflowchart LR\n  A --> B");
    // 原本有引號就保留引號
    expect(fixMermaid("---\nconfig:\n  layout: 'elk.stress'\n---\ngraph TD\n  A")).toBe("---\nconfig:\n  layout: 'dagre'\n---\ngraph TD\n  A");
    expect(fixMermaid('%%{init: {"layout": "elk"}}%%\nflowchart TD\n  A')).toBe('%%{init: {"layout": "dagre"}}%%\nflowchart TD\n  A');
    expect(fixMermaid("%%{init: {'flowchart': {'defaultRenderer': 'elk'}}}%%\nflowchart TD\n  A")).toBe("%%{init: {'flowchart': {'defaultRenderer': 'dagre'}}}%%\nflowchart TD\n  A");
    // 節點文字裡的 elk、layout 不動
    const text = "flowchart TD\n  A[layout: elk 是什麼] --> B[elk]";
    expect(fixMermaid(text)).toBe(text);
  });

  it("另一個 AI 第 6 次複查：YAML 行尾的註解、YAML 的 { } 寫法、跨行的 init 指令也改；指令後面的 flowchart-elk 也認得", () => {
    expect(fixMermaid("---\nconfig:\n  layout: elk # 用 ELK\n---\nflowchart TD\n  A")).toBe("---\nconfig:\n  layout: dagre # 用 ELK\n---\nflowchart TD\n  A");
    expect(fixMermaid("---\nconfig: { layout: elk, theme: base }\n---\nflowchart TD\n  A")).toBe("---\nconfig: { layout: dagre, theme: base }\n---\nflowchart TD\n  A");
    // 大括號、逗號後面沒有空格
    expect(fixMermaid("---\nconfig: {theme: base,layout: elk}\n---\nflowchart TD\n  A")).toBe("---\nconfig: {theme: base,layout: dagre}\n---\nflowchart TD\n  A");
    expect(fixMermaid("---\nconfig: {layout: elk}\n---\nflowchart TD\n  A")).toBe("---\nconfig: {layout: dagre}\n---\nflowchart TD\n  A");
    expect(fixMermaid("---\nconfig:\n  flowchart:\n    defaultRenderer: elk\n---\nflowchart TD\n  A")).toBe("---\nconfig:\n  flowchart:\n    defaultRenderer: dagre\n---\nflowchart TD\n  A");
    const multi = '%%{init: {\n  "layout": "elk"\n}}%%\nflowchart-elk TD\n  A';
    expect(fixMermaid(multi)).toBe('%%{init: {\n  "layout": "dagre"\n}}%%\nflowchart TD\n  A');
    expect(fixMermaid(multi).split("\n")).toHaveLength(5);
  });

  it("只改設定區：圖裡的文字（心智圖節點、流程圖節點）就算寫 layout: elk 也不動", () => {
    const mind = "mindmap\n  root\n    layout: elk\n    flowchart-elk";
    expect(fixMermaid(mind)).toBe(mind);
    const flow = 'flowchart TD\n  A["layout: elk"] --> B\n  %% layout: elk';
    expect(fixMermaid(flow)).toBe(flow);
  });

  it("心智圖照舊修括號（先改排版再修括號）", () => {
    expect(fixMermaid("---\nconfig:\n  layout: elk\n---\nmindmap\n  root\n    (n-2)×180°")).toBe('---\nconfig:\n  layout: dagre\n---\nmindmap\n  root\n    ["(n-2)×180°"]');
  });
});

describe("匯出時加的 Mermaid 指令（另一個 AI 第 6 次複查，既有的問題）", () => {
  it("有 YAML 設定（frontmatter）時加在它後面：frontmatter 一定要在第一行，加在前面整張圖會解析失敗", () => {
    const d = '%%{init: {"htmlLabels": false}}%%';
    expect(mermaidWithDirective("flowchart TD\n  A", d)).toBe(`${d}\nflowchart TD\n  A`);
    expect(mermaidWithDirective("---\nconfig:\n  theme: base\n---\nflowchart TD\n  A", d)).toBe(`---\nconfig:\n  theme: base\n---\n${d}\nflowchart TD\n  A`);
    // 沒有收尾的 --- 不是 frontmatter
    expect(mermaidWithDirective("---\nflowchart TD", d)).toBe(`${d}\n---\nflowchart TD`);
  });

  it("src/export/render.ts 用這個函式加指令", async () => {
    const src = (await import("node:fs")).readFileSync("src/export/render.ts", "utf8");
    expect(src).toContain("mermaidWithDirective(code,");
    expect(src).not.toContain("}}%%\\n${code}");
  });
});

describe("YAML 設定照 Mermaid 的規則（另一個 AI 第 7 次複查）", () => {
  it("只改 config 裡的 layout、defaultRenderer：標題裡的文字不動；值寫在下一行、在狀態圖的設定裡也改", () => {
    const title = '---\ntitle: "Compare layout: elk, and Dagre"\nconfig:\n  theme: base\n---\nflowchart TD\n  A';
    expect(fixMermaid(title)).toBe(title);
    expect(fixMermaid("---\ntitle: Compare\nconfig:\n  layout:\n    elk\n---\nflowchart TD\n  A")).toBe("---\ntitle: Compare\nconfig:\n  layout:\n    dagre\n---\nflowchart TD\n  A");
    expect(fixMermaid("---\nconfig:\n  state:\n    layout: elk\n---\nstateDiagram-v2\n  [*] --> A")).toBe("---\nconfig:\n  state:\n    layout: dagre\n---\nstateDiagram-v2\n  [*] --> A");
    // 值只是含有 elk（不是 elk 或 elk.xxx）不動
    const notElk = "---\nconfig:\n  layout: notelk\n---\nflowchart TD\n  A";
    expect(fixMermaid(notElk)).toBe(notElk);
    // 不在 config 底下的 layout 不是 Mermaid 的設定
    const notConfig = "---\nlayout: elk\n---\nflowchart TD\n  A";
    expect(fixMermaid(notConfig)).toBe(notConfig);
    // YAML 寫錯：不動（交給 Mermaid 報錯）
    const bad = "---\nconfig: [\n---\nflowchart TD\n  A";
    expect(fixMermaid(bad)).toBe(bad);
  });

  it("多行標題裡有縮排的 --- 不是設定的結尾：轉換照樣改到真正的設定、匯出的指令加在真正的結尾後面", () => {
    const code = "---\ntitle: |\n  第一段\n  ---\n  第二段\nconfig:\n  layout: elk\n---\nflowchart TD\n  A";
    expect(fixMermaid(code)).toBe(code.replace("layout: elk", "layout: dagre"));
    const d = "%%{init: {}}%%";
    expect(mermaidWithDirective(code, d)).toBe(code.replace("---\nflowchart", `---\n${d}\nflowchart`));
  });

  it("結尾要和開頭一樣的縮排、後面只能有空白而且要換行；開頭的 --- 後面不能有別的字", () => {
    const d = "%%{init: {}}%%";
    // 開頭有縮排：結尾也要一樣的縮排
    expect(mermaidWithDirective("  ---\n  config: {}\n  ---\nflowchart TD", d)).toBe(`  ---\n  config: {}\n  ---\n${d}\nflowchart TD`);
    expect(mermaidWithDirective("  ---\n  config: {}\n---\nflowchart TD", d)).toBe(`${d}\n  ---\n  config: {}\n---\nflowchart TD`);
    // 結尾後面可以有空白
    expect(mermaidWithDirective("---\nconfig: {}\n---  \nflowchart TD", d)).toBe(`---\nconfig: {}\n---  \n${d}\nflowchart TD`);
    // 結尾 --- 後面有別的字、或沒有換行：不是 frontmatter
    expect(mermaidWithDirective("---\nconfig: {}\n---x\nflowchart TD", d)).toBe(`${d}\n---\nconfig: {}\n---x\nflowchart TD`);
    expect(mermaidWithDirective("---\nconfig: {}\n---", d)).toBe(`${d}\n---\nconfig: {}\n---`);
    // 結尾最早在開頭後面第二行（Mermaid 的規則）：--- 緊接著 --- 不是 frontmatter
    expect(mermaidWithDirective("---\n---\nflowchart TD", d)).toBe(`${d}\n---\n---\nflowchart TD`);
    expect(mermaidWithDirective("---\n---\nconfig: {}\n---\nflowchart TD", d)).toBe(`---\n---\nconfig: {}\n---\n${d}\nflowchart TD`);
    // 開頭後面有空白行：照 Mermaid 選開頭的位置，結尾是最後那個 ---
    expect(mermaidWithDirective("---\n\n---\n---\nflowchart TD", d)).toBe(`---\n\n---\n---\n${d}\nflowchart TD`);
    // 開頭 --- 後面有別的字：不是 frontmatter
    expect(mermaidWithDirective("---x\nconfig: {}\n---\nflowchart TD", d)).toBe(`${d}\n---x\nconfig: {}\n---\nflowchart TD`);
    // 縮排的設定裡改 layout，縮排保留
    expect(fixMermaid("  ---\n  config:\n    layout: elk\n  ---\nflowchart TD")).toBe("  ---\n  config:\n    layout: dagre\n  ---\nflowchart TD");
  });
});

describe("另一個 AI 第 8 次複查：設定區的邊界", () => {
  it("YAML 標題裡的指令範例不動（指令只看設定結束之後，和 Mermaid 一樣）；設定後面真的指令照樣改", () => {
    const code = "---\ntitle: '%%{init: {\"layout\": \"elk\"}}%%'\n---\nflowchart TD\n  A";
    expect(fixMermaid(code)).toBe(code);
    const after = "---\ntitle: '%%{init: {\"layout\": \"elk\"}}%%'\n---\n%%{init: {\"layout\": \"elk\"}}%%\nflowchart TD\n  A";
    expect(fixMermaid(after)).toBe("---\ntitle: '%%{init: {\"layout\": \"elk\"}}%%'\n---\n%%{init: {\"layout\": \"dagre\"}}%%\nflowchart TD\n  A");
  });

  it("多行的值（|-）同一行有註解：只改下一行的值，註解不動", () => {
    const code = "---\nconfig:\n  layout: |- # formerly elk\n    elk\n---\nflowchart TD\n  A";
    expect(fixMermaid(code)).toBe("---\nconfig:\n  layout: |- # formerly elk\n    dagre\n---\nflowchart TD\n  A");
  });

  it("全形空格縮排的設定（Mermaid 認得任何不是換行的空白）：匯出的指令加在結尾後面，layout 照樣改、縮排保留", () => {
    // YAML \u5167\u5c64\u7684\u7e2e\u6392\u7167\u820a\u662f\u534a\u5f62\u7a7a\u683c\uff08YAML \u4e0d\u628a\u5168\u5f62\u7a7a\u683c\u7576\u7e2e\u6392\uff09\uff1b\u6574\u6bb5\u524d\u9762\u7d71\u4e00\u52a0\u5168\u5f62\u7a7a\u683c
    const code = "\u3000---\n\u3000config:\n\u3000  layout: elk\n\u3000---\nflowchart TD\n  A";
    const d = "%%{init: {}}%%";
    expect(mermaidWithDirective(code, d)).toBe(`\u3000---\n\u3000config:\n\u3000  layout: elk\n\u3000---\n${d}\nflowchart TD\n  A`);
    expect(fixMermaid(code)).toBe("\u3000---\n\u3000config:\n\u3000  layout: dagre\n\u3000---\nflowchart TD\n  A");
  });
});
