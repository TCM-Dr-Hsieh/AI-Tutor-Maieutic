/**
 * 匯出的資料夾結構（SPEC §14.1、§14.2，2026-12-02 使用者定案）：
 * - 一刷一個 md，配一個同名的 assets 資料夾（「第 1 刷.md」＋「第 1 刷.assets/」），assets 裡面平放；
 * - 同一個教學筆記、同一題的各刷放在同一個資料夾；
 * - 完整版另外兩個 md（「第 1 刷 AI 對話.md」「第 1 刷 評分紀錄.md」），共用同一個 assets；
 * - 最外層的資料夾是選取的節點，上面的專案、章、節不建。
 */
import { describe, expect, it } from "vitest";
import type { ProjectIndex } from "../app/nav";
import { wrapFigure } from "../figure/svgFile";
import type { PackJson } from "../pack/types";
import { emptyAttempt } from "../session/attempts";
import type { AssessmentRecord } from "../session/analytics";
import { linkPath, transformNote, type ExportRenderer } from "./markdown";
import { exportRootName, exportUnits, orphanFolder } from "./paths";
import { exportMarkdown, type CollectedAttempt } from "./run";
import type { ExportSink } from "./sinks";

const pack = {
  title: "國中數學：上冊",
  overview: { title: "課程總覽" },
  chapters: [
    {
      id: "ch01",
      title: "第 1 章 整數",
      intro: { title: "第 1 章總論" },
      sections: [
        { id: "s01", number: "1-1", title: "正負數", problems: ["p01", "p02"] },
        { id: "s02", number: "1-2", title: "絕對值" },
      ],
    },
  ],
} as unknown as PackJson;
const index: ProjectIndex = { videos: new Set(), problemTitles: new Map([["ch01/s01/p01", "溫度/高度?"]]) };

const renderer: ExportRenderer = {
  svgToPng: async (svg) => (svg.includes("NOPNG") ? null : new TextEncoder().encode("PNG")),
  blockSvg: async (lang) => `<svg data-lang="${lang}"/>`,
  videoFrame: async () => new Uint8Array([9]),
};

class MemSink implements ExportSink {
  files = new Map<string, Uint8Array | string | Blob>();
  root = "";
  async begin(name: string) {
    this.root = name;
    return name;
  }
  async write(p: string, d: Uint8Array | string | Blob) {
    this.files.set(p, d);
  }
  async finish() {
    return { location: this.root };
  }
}

const fig = wrapFigure('<svg width="10" height="10"/>', { format: "wb-figure", version: 1, origin: "dsl", createdBy: "student", createdAt: "" });

/** 一刷：檔案放在 files（這一刷資料夾裡的路徑 → 內容） */
function item(dirs: string[], name: string, markdown: string, opts: { chat?: CollectedAttempt["attempt"]["chat"]; files?: Record<string, string>; records?: AssessmentRecord[]; figures?: Record<string, string> } = {}): CollectedAttempt {
  const files = opts.files ?? {};
  const read = async (rel: string) => {
    if (!(rel in files)) throw new Error(`沒有 ${rel}`);
    return new TextEncoder().encode(files[rel]);
  };
  return {
    unit: { session: { kind: "problem", node: "ch01/s01", pid: "p01" }, dirs, crumbs: ["第 1 章", "題目"] },
    meta: { id: name, name, createdAt: "" },
    attempt: { ...emptyAttempt(name), markdown, figures: opts.figures ?? {}, chat: opts.chat ?? [] },
    records: opts.records ?? [],
    readFile: read,
    media: {
      exists: async (rel) => rel in files,
      bytes: read,
      url: async () => ({ url: "blob:v", release: () => undefined }),
      blob: async (rel) => new Blob([files[rel] ?? ""]),
    },
  };
}

describe("最外層的資料夾是選取的節點（SPEC §14.1）", () => {
  const rel = (target: Parameters<typeof exportUnits>[2]) => exportUnits(pack, index, target).map((u) => u.dirs.join("/"));

  it("整個專案：專案名，底下照原本的層", () => {
    expect(exportRootName(pack, index, { kind: "project" })).toBe("國中數學：上冊");
    expect(rel({ kind: "project" })).toEqual([
      "00 課程總覽/教學筆記",
      "01 第 1 章 整數/00 總論/教學筆記",
      "01 第 1 章 整數/01 1-1 正負數/教學筆記",
      "01 第 1 章 整數/01 1-1 正負數/經典題目/01 溫度 高度",
      "01 第 1 章 整數/01 1-1 正負數/經典題目/02 p02",
      "01 第 1 章 整數/02 1-2 絕對值/教學筆記",
    ]);
  });

  it("一章、一講：最外層是那一章、那一講，上面不建", () => {
    expect(exportRootName(pack, index, { kind: "chapter", chapterId: "ch01" })).toBe("01 第 1 章 整數");
    expect(rel({ kind: "chapter", chapterId: "ch01" })).toEqual(["00 總論/教學筆記", "01 1-1 正負數/教學筆記", "01 1-1 正負數/經典題目/01 溫度 高度", "01 1-1 正負數/經典題目/02 p02", "02 1-2 絕對值/教學筆記"]);
    expect(exportRootName(pack, index, { kind: "lecture", node: "ch01/s01" })).toBe("01 1-1 正負數");
    expect(rel({ kind: "lecture", node: "ch01/s01" })).toEqual(["教學筆記", "經典題目/01 溫度 高度", "經典題目/02 p02"]);
  });

  it("某一題（某一刷也一樣）：最外層就是這一題，各刷直接放在裡面", () => {
    expect(exportRootName(pack, index, { kind: "problem", node: "ch01/s01", pid: "p01" })).toBe("01 溫度 高度");
    expect(exportRootName(pack, index, { kind: "problem", node: "ch01/s01", pid: "p01", attempt: "a1" })).toBe("01 溫度 高度");
    expect(rel({ kind: "problem", node: "ch01/s01", pid: "p01" })).toEqual([""]);
  });

  it("通用的名稱（教學筆記、經典題目、00 總論）前面加上一層，直到有一層不是通用的", () => {
    expect(exportRootName(pack, index, { kind: "notes", node: "ch01/s01" })).toBe("01 1-1 正負數 - 教學筆記");
    expect(rel({ kind: "notes", node: "ch01/s01" })).toEqual([""]);
    expect(exportRootName(pack, index, { kind: "problems", node: "ch01/s01" })).toBe("01 1-1 正負數 - 經典題目");
    expect(rel({ kind: "problems", node: "ch01/s01" })).toEqual(["01 溫度 高度", "02 p02"]);
    expect(exportRootName(pack, index, { kind: "lecture", node: "ch01/intro" })).toBe("01 第 1 章 整數 - 00 總論");
    expect(exportRootName(pack, index, { kind: "notes", node: "ch01/intro" })).toBe("01 第 1 章 整數 - 00 總論 - 教學筆記");
    expect(exportRootName(pack, index, { kind: "notes", node: "overview" })).toBe("00 課程總覽 - 教學筆記");
  });

  it("找不到的節點：用專案名；已移除的節點：用它的名稱（/ 換成 -）", () => {
    expect(exportRootName(pack, index, { kind: "lecture", node: "ch09/s01" })).toBe("國中數學：上冊");
    expect(orphanFolder("第 1 章/1-1 舊的一節/教學筆記")).toBe("第 1 章-1-1 舊的一節-教學筆記");
  });
});

describe("一刷一個 md，配一個同名的 assets 資料夾（SPEC §14.2）", () => {
  it("同一題的兩刷放在同一個資料夾；assets 裡面平放（PNG 與原始 SVG 同名）；最外層用 root", async () => {
    const sink = new MemSink();
    const r = await exportMarkdown({
      pack,
      root: "01 溫度 高度",
      items: [item([], "第 1 刷", "![圖](figures/f1.svg)", { figures: { "figures/f1.svg": fig } }), item([], "第 2 刷", "答案是 3")],
      full: false,
      sink,
      renderer,
    });
    expect(r.rootName).toBe("01 溫度 高度");
    expect([...sink.files.keys()].sort()).toEqual(["第 1 刷.assets/f1.png", "第 1 刷.assets/f1.svg", "第 1 刷.md", "第 2 刷.md"]);
    expect(sink.files.get("第 1 刷.md")).toBe("![圖](第%201%20刷.assets/f1.png)");
    expect(sink.files.get("第 1 刷.assets/f1.svg")).toBe(fig);
  });

  it("資料夾照 dirs（整個專案）；不再有 note.md、images/、media/、pdf/、appendix/", async () => {
    const sink = new MemSink();
    await exportMarkdown({ pack, items: [item(["教學筆記"], "第 1 刷", "![圖](figures/f1.svg)", { figures: { "figures/f1.svg": fig } })], full: false, sink, renderer });
    expect(sink.root).toBe("國中數學：上冊");
    expect([...sink.files.keys()].sort()).toEqual(["教學筆記/第 1 刷.assets/f1.png", "教學筆記/第 1 刷.assets/f1.svg", "教學筆記/第 1 刷.md"]);
  });

  it("完整版：AI 對話、評分紀錄兩個 md，附件放進同一個 assets；白板也用到的 PDF 只放一份", async () => {
    const files = { "attachments/講義.pdf": "PDF", "attachments/手寫.png": "PNG", "media/實驗.mp4": "MP4" };
    const chat = [
      {
        id: "m1",
        role: "user" as const,
        text: "看這份",
        time: "2026-12-02T10:00:00Z",
        attachments: [
          { id: "a1", kind: "pdf", name: "講義.pdf", path: "attachments/講義.pdf" },
          { id: "a2", kind: "image", name: "手寫.png", path: "attachments/手寫.png" },
        ] as never,
      },
      { id: "m2", role: "assistant" as const, text: "好", time: "2026-12-02T10:00:05Z", assessment: { score: 8 } as never },
    ];
    const md = ["[講義](attachments/講義.pdf#page=2)", "![實驗](media/實驗.mp4#t=5)"].join("\n");
    const sink = new MemSink();
    const r = await exportMarkdown({ pack, root: "x", items: [item([], "第 1 刷", md, { files, chat })], full: true, sink, renderer });
    expect(r.warnings).toEqual([]);
    expect([...sink.files.keys()].sort()).toEqual([
      "analytics.jsonl",
      "第 1 刷 AI 對話.md",
      "第 1 刷 評分紀錄.md",
      "第 1 刷.assets/video-1.png",
      "第 1 刷.assets/實驗.mp4",
      "第 1 刷.assets/手寫.png",
      "第 1 刷.assets/講義.pdf",
      "第 1 刷.md",
    ]);
    expect(sink.files.get("第 1 刷.md")).toBe(["[講義](第%201%20刷.assets/講義.pdf#page=2)", "[![🎬 實驗（從 0:05 開始）](第%201%20刷.assets/video-1.png)](第%201%20刷.assets/實驗.mp4#t=5)"].join("\n"));
    const talk = String(sink.files.get("第 1 刷 AI 對話.md"));
    expect(talk).toContain("📎 [講義.pdf](第%201%20刷.assets/講義.pdf)");
    expect(talk).toContain("![手寫.png](第%201%20刷.assets/手寫.png)");
    expect(talk).toContain("8／10（詳見「第 1 刷 評分紀錄.md」）");
    expect(String(sink.files.get("第 1 刷 評分紀錄.md"))).toContain("學習成效分析");
  });

  it("assets 裡撞名（不分大小寫）加編號：不同的附件和白板的 PDF 同名、兩刷同名", async () => {
    const files = { "documents/a.pdf": "PDF1", "attachments/x.pdf": "PDF2" };
    const chat = [{ id: "m", role: "user" as const, text: "t", time: "2026-12-02T10:00:00Z", attachments: [{ id: "a", kind: "pdf", name: "講義.pdf", path: "attachments/x.pdf" }] as never }];
    const sink = new MemSink();
    // 白板的 PDF（documents/a.pdf）原本叫「講義.PDF」；附件也叫「講義.pdf」但是另一個檔案
    const one = item([], "Review", "[a](documents/a.pdf)", { files: { ...files, "documents/index.json": JSON.stringify([{ path: "documents/a.pdf", name: "講義.PDF" }]) }, chat });
    const two = item([], "review", "第二刷");
    await exportMarkdown({ pack, root: "x", items: [one, two], full: true, sink, renderer });
    const keys = [...sink.files.keys()].filter((k) => k !== "analytics.jsonl").sort();
    expect(keys).toEqual([
      "Review AI 對話.md",
      "Review 評分紀錄.md",
      "Review.assets/講義.pdf",
      "Review.assets/講義（2）.pdf",
      "Review.md",
      "review（2） AI 對話.md",
      "review（2） 評分紀錄.md",
      "review（2）.md",
    ]);
    // 白板的 PDF 用原本的名稱；附件是另一個檔案，加編號
    expect(await (sink.files.get("Review.assets/講義.pdf") as Blob).text()).toBe("PDF1");
    expect(new TextDecoder().decode(sink.files.get("Review.assets/講義（2）.pdf") as Uint8Array)).toBe("PDF2");
    expect(String(sink.files.get("Review AI 對話.md"))).toContain("(Review.assets/講義（2）.pdf)");
  });

  it("附件的名稱剛好和 App 產生的檔案一樣（白板圖檔 f1.png）：附件加編號，不蓋掉圖", async () => {
    const chat = [{ id: "m", role: "user" as const, text: "t", time: "2026-12-02T10:00:00Z", attachments: [{ id: "a", kind: "image", name: "F1.png", path: "attachments/a.png" }] as never }];
    const sink = new MemSink();
    await exportMarkdown({ pack, root: "x", items: [item([], "第 1 刷", "![圖](figures/f1.svg)", { figures: { "figures/f1.svg": fig }, files: { "attachments/a.png": "附件" }, chat })], full: true, sink, renderer });
    expect(new TextDecoder().decode(sink.files.get("第 1 刷.assets/f1.png") as Uint8Array)).toBe("PNG");
    expect(new TextDecoder().decode(sink.files.get("第 1 刷.assets/F1（2）.png") as Uint8Array)).toBe("附件");
  });

  it("刷名剛好是另一刷的 AI 對話檔名：加編號，不會互相覆蓋（「第 1 刷.assets.md」和資料夾「第 1 刷.assets」不衝突）", async () => {
    const sink = new MemSink();
    await exportMarkdown({ pack, root: "x", items: [item([], "第 1 刷", "一"), item([], "第 1 刷 AI 對話", "二"), item([], "第 1 刷.assets", "三")], full: true, sink, renderer });
    expect([...sink.files.keys()].sort()).toEqual([
      "analytics.jsonl",
      "第 1 刷 AI 對話.md",
      "第 1 刷 AI 對話（2） AI 對話.md",
      "第 1 刷 AI 對話（2） 評分紀錄.md",
      "第 1 刷 AI 對話（2）.md",
      "第 1 刷 評分紀錄.md",
      "第 1 刷.assets AI 對話.md",
      "第 1 刷.assets 評分紀錄.md",
      "第 1 刷.assets.md",
      "第 1 刷.md",
    ]);
    expect(sink.files.get("第 1 刷 AI 對話.md")).toContain("：AI 對話");
    expect(sink.files.get("第 1 刷 AI 對話（2）.md")).toBe("二");
    expect(sink.files.get("第 1 刷.assets.md")).toBe("三");
  });

  it("已移除的節點：匯出整個專案時在「已移除的節點/<名稱>/」；單獨匯出時各刷直接放在最外層", async () => {
    const { MemoryStore } = await import("../storage/memory");
    const { createAttempt, loadAttempt, saveAttempt } = await import("../session/attempts");
    const { collectOrphan } = await import("./run");
    const s = new MemoryStore();
    const ref = { kind: "problem" as const, node: "ch09/s01", pid: "p01" };
    const a = await createAttempt(s, "p", ref);
    await saveAttempt(s, "p", ref, { ...(await loadAttempt(s, "p", ref, a.id)), markdown: "作答" }, new Set());
    const o = { ref, label: "ch09/s01・題目 p01", attempts: [a] };
    expect((await collectOrphan(s, "p", "t", o, []))[0].unit.dirs).toEqual([]);
    expect((await collectOrphan(s, "p", "t", o, [], undefined, true))[0].unit.dirs).toEqual(["已移除的節點", "ch09-s01・題目 p01"]);
    const { collectAttempts } = await import("./run");
    const all = await collectAttempts(s, "p", pack, index, { kind: "project" }, []);
    expect(all.map((x) => x.unit.dirs.join("/"))).toEqual(["已移除的節點/ch09-s01・題目 p01"]);
  });

  it("顯示用的本來就是 SVG（PNG 畫不出來、動畫）：只放原始 SVG 一份，筆記直接顯示它", async () => {
    const r = await transformNote("![x](figures/a.svg)\n![原圖](figures/a.svg)", { "figures/a.svg": "<svg>NOPNG</svg>" }, renderer, undefined, { assets: "第 1 刷.assets" });
    expect(r.text).toBe("![x](第%201%20刷.assets/a.svg)\n![原圖](第%201%20刷.assets/a.svg)");
    expect(r.files).toEqual([{ path: "第 1 刷.assets/a.svg", data: "<svg>NOPNG</svg>" }]);
  });

  it("工具圖：圖片與原始碼放在一起，註解寫出原始碼的路徑", async () => {
    const r = await transformNote(["```mermaid", "graph TD; A-->B", "```"].join("\n"), {}, renderer, undefined, { assets: "第 1 刷.assets" });
    expect(r.text).toBe(["![工具圖](第%201%20刷.assets/block-1.png)", "<!-- 工具圖的原始碼：第 1 刷.assets/block-1.mermaid -->"].join("\n"));
    expect(r.files.map((f) => f.path)).toEqual(["第 1 刷.assets/block-1.mermaid", "第 1 刷.assets/block-1.png"]);
  });

  it("給 Obsidian 用：路徑以 ./ 開頭、不編碼；標準圖片用 <…> 包起來（assets 的名稱有空白）；刷名去掉 [ ] # ^ |", async () => {
    const files = { "media/v.mp4": "MP4" };
    const sink = new MemSink();
    await exportMarkdown({ pack, root: "x", items: [item([], "第 #1 刷", "![圖](figures/f1.svg)\n![](media/v.mp4)\n[原圖](figures/f1.svg)", { files, figures: { "figures/f1.svg": fig } })], full: false, sink, renderer, obsidian: true });
    expect([...sink.files.keys()].sort()).toEqual(["第 1 刷.assets/f1.png", "第 1 刷.assets/f1.svg", "第 1 刷.assets/v.mp4", "第 1 刷.md"]);
    expect(sink.files.get("第 1 刷.md")).toBe(["![圖](<./第 1 刷.assets/f1.png>)", "![[./第 1 刷.assets/v.mp4]]", "[原圖](<./第 1 刷.assets/f1.svg>)"].join("\n"));
  });
});

describe("App 把選取的節點當成最外層的資料夾", () => {
  it("專案、已移除的節點的匯出來源帶 folder；匯出視窗傳給 exportMarkdown 的 root", async () => {
    const { readFileSync } = await import("node:fs");
    const app = readFileSync("src/app/App.tsx", "utf8");
    expect(app).toMatch(/folder: orphanFolder\(orphanOpen\.o\.label\)/);
    expect(app).toMatch(/folder: exportRootName\(pack, index, target\)/);
    expect(readFileSync("src/app/ExportDialog.tsx", "utf8")).toMatch(/exportMarkdown\(\{\s+pack,\s+root: source\.folder,/);
  });
});

describe("連結的路徑只編碼會讓連結斷掉的字元（SPEC §14.2）", () => {
  it("中文照原字；空白、%、#、?、括號、< >、方括號、反斜線、引號、&、控制字元編碼", () => {
    expect(linkPath("第 1 刷.assets/講義.pdf")).toBe("第%201%20刷.assets/講義.pdf");
    expect(linkPath("a/Homework #1?(x)<y>[z]\\\"`&%.txt")).toBe("a/Homework%20%231%3F%28x%29%3Cy%3E%5Bz%5D%5C%22%60%26%25.txt");
    expect(linkPath("全形　空白\t.png")).toBe("全形%E3%80%80空白%09.png");
    // $ 也編碼：有的軟體先抓行內數學式（子 agent 複查 F6）
    expect(linkPath("a$b$.png")).toBe("a%24b%24.png");
  });

  it("給 Obsidian 用：<./…> 裡像 HTML 實體的 &（&amp;、&#38;）加反斜線，解析後還是原本的檔名；一般的 & 照留（外部審查 P3）", async () => {
    const { markdownSpans } = await import("../lib/markdown");
    const files = { "documents/a.pdf": "PDF", "media/v.mp4": "MP4" };
    for (const name of ["甲&amp;乙", "丙&#38;丁", "A&B"]) {
      const sink = new MemSink();
      const md = ["![圖](figures/f1.svg)", "[原圖](figures/f1.svg)", "[講義](documents/a.pdf#page=2)", "[影片](media/v.mp4)"].join("\n");
      await exportMarkdown({ pack, root: "x", items: [item([], name, md, { files, figures: { "figures/f1.svg": fig } })], full: false, sink, renderer, obsidian: true });
      // 「丙&#38;丁」的 # 在 Obsidian 用時換成空白，md 的檔名照寫出來的找
      const text = String(sink.files.get([...sink.files.keys()].find((k) => k.endsWith(".md"))!));
      // markdown-it（和閱讀模式同一個解析器）解出來的網址，要對得到寫出來的檔案
      // markdown-it 會把網址正規化（中文編碼成 %XX），解碼回來再比
      const hrefs = markdownSpans(text).map((sp) => decodeURIComponent(String(sp.token.attrGet(sp.kind === "image" ? "src" : "href")).split("#")[0]).replace(/^\.\//, ""));
      expect(hrefs, name).toHaveLength(4);
      for (const h of hrefs) expect(sink.files.has(h), `${name}：${h}`).toBe(true);
    }
    const sink = new MemSink();
    await exportMarkdown({ pack, root: "x", items: [item([], "A&B", "![圖](figures/f1.svg)", { figures: { "figures/f1.svg": fig } })], full: false, sink, renderer, obsidian: true });
    expect(sink.files.get("A&B.md")).toBe("![圖](<./A&B.assets/f1.png>)");
  });

  it("給 Obsidian 用：刷名的 % 換成空白（<./…> 裡的 %20 會被當成編碼；子 agent 複查 F1）", async () => {
    const sink = new MemSink();
    await exportMarkdown({ pack, root: "x", items: [item([], "a%20b", "![圖](figures/f1.svg)", { figures: { "figures/f1.svg": fig } })], full: false, sink, renderer, obsidian: true });
    expect([...sink.files.keys()].sort()).toEqual(["a 20b.assets/f1.png", "a 20b.assets/f1.svg", "a 20b.md"]);
    expect(sink.files.get("a 20b.md")).toBe("![圖](<./a 20b.assets/f1.png>)");
    // 標準寫法：% 照留，連結裡編碼成 %25
    const std = new MemSink();
    await exportMarkdown({ pack, root: "x", items: [item([], "a%20b", "![圖](figures/f1.svg)", { figures: { "figures/f1.svg": fig } })], full: false, sink: std, renderer });
    expect(std.files.get("a%20b.md")).toBe("![圖](a%2520b.assets/f1.png)");
  });
});
