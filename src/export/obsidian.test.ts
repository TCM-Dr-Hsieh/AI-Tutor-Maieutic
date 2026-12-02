// @vitest-environment jsdom
/**
 * 匯出 Markdown 的「給 Obsidian 用」（SPEC §14.2，2026-11-21 桌面版實測：匯出的影片在 Obsidian 不能在筆記裡播放）。
 * 原本的寫法是標準 Markdown 的「截圖連到影片」：Obsidian 點得開（編碼過的中文檔名也可以），但不會嵌入成播放器。
 * Obsidian 格式的本機路徑以 ./ 開頭，指向筆記旁的資料夾（審查第 1 輪：不加時會找到 Vault 根目錄的同名檔）。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import ExportDialog, { loadObsidianExport } from "../app/ExportDialog";
import { emptyAttempt } from "../session/attempts";
import type { Attachment } from "../attach/types";
import { chatMarkdown, obsidianPath, transformNote, wikiSafe, type ExportRenderer } from "./markdown";
import { appendixNames, exportMarkdown, type CollectedAttempt } from "./run";
import type { ExportSink } from "./sinks";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const VIDEO = "media/有機化合物[1]的定義_720p.mp4";
const media = { exists: async (p: string) => [VIDEO, "media/real.mp4"].includes(p), url: async () => ({ url: "blob:v", release: () => undefined }) };
const videoFrame = vi.fn(async () => new Uint8Array([9]));
const renderer: ExportRenderer = { svgToPng: async () => new Uint8Array([1]), blockSvg: async () => null, videoFrame };
/** 匯出時這一刷的 assets 資料夾（SPEC §14.2） */
const A = "第 1 刷.assets";
const obs = { obsidian: true, assets: A };

beforeEach(() => {
  videoFrame.mockClear();
  localStorage.clear();
});

describe("筆記裡的影片", () => {
  it("給 Obsidian 用：寫成 ![[./第 1 刷.assets/原檔名.mp4]]（不編碼、不截圖）；起訖時間 Obsidian 不支援，寫在後面", async () => {
    const r = await transformNote(`看這段：![講解](${VIDEO}#t=30,45)`, {}, renderer, media, obs);
    // 檔名去掉 Obsidian 連結不能用的 [ ]
    expect(r.text).toBe("看這段：![[./第 1 刷.assets/有機化合物 1 的定義_720p.mp4]] 🎬 講解（只播 0:30–0:45）");
    expect(r.videos.map((v) => v.to)).toEqual(["第 1 刷.assets/有機化合物 1 的定義_720p.mp4"]);
    expect(videoFrame).not.toHaveBeenCalled();
    expect(r.files.some((f) => f.path.includes("video-"))).toBe(false);
  });

  it("沒有說明、沒有起訖：只有嵌入", async () => {
    expect((await transformNote("![](media/real.mp4)", {}, renderer, media, obs)).text).toBe("![[./第 1 刷.assets/real.mp4]]");
  });

  it("不勾：照標準 Markdown（截圖連到影片檔，帶 #t=；路徑只編碼空白、方括號這類會斷掉的字元，中文照原字）", async () => {
    const r = await transformNote(`![講解](${VIDEO}#t=30,45)`, {}, renderer, media, { assets: A });
    expect(r.text).toBe("[![🎬 講解（0:30–0:45）](第%201%20刷.assets/video-1.png)](第%201%20刷.assets/有機化合物%5B1%5D的定義_720p.mp4#t=30,45)");
    expect(videoFrame).toHaveBeenCalledTimes(1);
  });

  it("連到影片的連結：路徑不編碼、用 <…> 包起來，連結文字照留；不帶 #t=", async () => {
    const r = await transformNote(`[看這段](${VIDEO}#t=5,20)`, {}, renderer, media, obs);
    expect(r.text).toBe("[看這段](<./第 1 刷.assets/有機化合物 1 的定義_720p.mp4>)");
    // 寫在連結文字裡的影片：只寫「🎬 說明」，外層連結照常
    const inner = await transformNote("[![選段](media/real.mp4#t=5,20)](media/real.mp4)", {}, renderer, media, obs);
    expect(inner.text).toBe("[🎬 選段（0:05–0:20）](<./第 1 刷.assets/real.mp4>)");
  });

  it("表格裡的影片：嵌入沒有「|」，表格不會斷", async () => {
    const r = await transformNote(["| a | b |", "|---|---|", "| ![x](media/real.mp4) | 2 |"].join("\n"), {}, renderer, media, obs);
    expect(r.text.split("\n")[2]).toBe("| ![[./第 1 刷.assets/real.mp4]] 🎬 x | 2 |");
  });
});

describe("路徑以 ./ 開頭（審查第 1 輪）", () => {
  it("Obsidian 格式的本機路徑都指向筆記旁的資料夾：Vault 根目錄有同名的檔案也不會開錯", async () => {
    expect(obsidianPath("media/a.mp4")).toBe("./media/a.mp4");
    expect(obsidianPath("./media/a.mp4")).toBe("./media/a.mp4");
    const r = await transformNote("![x](media/real.mp4) [看](media/real.mp4)", {}, renderer, media, obs);
    const paths = [...r.text.matchAll(/!\[\[([^\]|]+)|\]\(<([^>]+)>\)/g)].map((m) => m[1] ?? m[2]);
    expect(paths).toEqual(["./第 1 刷.assets/real.mp4", "./第 1 刷.assets/real.mp4"]);
    // 要複製的影片檔照舊是相對於 md 的路徑（不含 ./）
    expect(r.videos.map((v) => v.to)).toEqual(["第 1 刷.assets/real.mp4"]);
  });
});

describe("白板圖檔、原始 SVG 的連結、工具圖也以 ./ 開頭（審查第 2 輪）", () => {
  const figures = { "figures/f1.svg": '<svg width="10" height="10"/>' };
  const blockRenderer: ExportRenderer = { ...renderer, blockSvg: async (lang) => `<svg data-lang="${lang}"/>` };
  const md = ["![三角形](figures/f1.svg)", "[原始圖](figures/f1.svg)", "```mermaid", "graph TD; A-->B", "```"].join("\n");

  it("給 Obsidian 用：圖片、連結照標準 Markdown 的寫法，路徑加上 ./、用 <…> 包起來（assets 的名稱有空白）；實際寫出的檔案位置不變", async () => {
    const r = await transformNote(md, figures, blockRenderer, media, obs);
    const lines = r.text.split("\n");
    expect(lines[0]).toBe("![三角形](<./第 1 刷.assets/f1.png>)");
    expect(lines[1]).toBe("[原始圖](<./第 1 刷.assets/f1.svg>)");
    expect(lines[2]).toBe("![工具圖](<./第 1 刷.assets/block-1.png>)");
    expect(r.files.map((f) => f.path)).toEqual(expect.arrayContaining(["第 1 刷.assets/f1.png", "第 1 刷.assets/f1.svg", "第 1 刷.assets/block-1.png"]));
  });

  it("不勾：不加 ./，空白編碼成 %20", async () => {
    const lines = (await transformNote(md, figures, blockRenderer, media, { assets: A })).text.split("\n");
    expect(lines.slice(0, 3)).toEqual(["![三角形](第%201%20刷.assets/f1.png)", "[原始圖](第%201%20刷.assets/f1.svg)", "![工具圖](第%201%20刷.assets/block-1.png)"]);
  });
});

describe("AI 對話的附件（完整版）", () => {
  const att = (p: Partial<Attachment>): Attachment => ({ id: "a", name: "報告.pdf", kind: "pdf", mime: "application/pdf", size: 1, path: "attachments/a.pdf", ...p }) as Attachment;
  const chat = [
    {
      id: "m",
      role: "user" as const,
      text: "請看",
      time: "2026-11-21T10:00:00Z",
      attachments: [att({ id: "i", name: "圖 1.png", kind: "image", path: "attachments/i.png" }), att({ id: "p", name: "報告|第一版].pdf" }), att({ id: "x", name: "不見了.pdf" })],
    },
  ];
  const links = new Map([
    ["i", "第 1 刷.assets/圖 1.png"],
    ["p", "第 1 刷.assets/報告 第一版.pdf"],
  ]);

  it("給 Obsidian 用：圖片 ![[…]]、其他附件 [[…|名稱]]（路徑不編碼；名稱裡的 | ] 拿掉）", () => {
    const md = chatMarkdown("t", chat, links, { obsidian: true });
    expect(md).toContain("![[./第 1 刷.assets/圖 1.png]]");
    expect(md).toContain("📎 [[./第 1 刷.assets/報告 第一版.pdf|報告 第一版 .pdf]]");
    expect(md).toContain("📎 不見了.pdf（檔案不見了）");
  });

  it("不勾：標準 Markdown（路徑只編碼空白這類會斷掉的字元，中文照原字）", () => {
    const md = chatMarkdown("t", chat, links);
    expect(md).toContain("![圖 1.png](第%201%20刷.assets/圖%201.png)");
    expect(md).toContain("📎 [報告|第一版\\].pdf](第%201%20刷.assets/報告%20第一版.pdf)");
  });

  it("附件的檔名：給 Obsidian 用時去掉 [ ] # ^ |", () => {
    const list = [{ attachments: [att({ id: "1", name: "a[1]#b^c.pdf" })] }];
    expect(appendixNames(list, true)[0].file).toBe("a 1 b c.pdf");
    expect(appendixNames(list)[0].file).toBe("a[1]#b^c.pdf");
    expect(wikiSafe("x [1] # y")).toBe("x 1 y");
  });
});

describe("exportMarkdown", () => {
  class MemSink implements ExportSink {
    files = new Map<string, Uint8Array | string | Blob>();
    async begin(name: string) {
      return name;
    }
    async write(p: string, d: Uint8Array | string | Blob) {
      this.files.set(p, d);
    }
    async finish() {
      return { location: "x" };
    }
  }
  const item = (markdown: string, blob: (rel: string) => Promise<Blob>): CollectedAttempt =>
    ({
      unit: { dirs: ["00 課程總覽/教學筆記"], crumbs: ["課程總覽"] },
      meta: { id: "a1", name: "第 1 刷" },
      attempt: { ...emptyAttempt("a1"), markdown },
      records: [],
      readFile: async () => new Uint8Array([1]),
      media: { ...media, blob },
    }) as unknown as CollectedAttempt;

  it("勾選時：筆記用 Obsidian 的嵌入，影片複製到 assets（檔名就是嵌入寫的那個）", async () => {
    const sink = new MemSink();
    await exportMarkdown({ pack: { title: "課" }, items: [item(`![講解](${VIDEO})`, async () => new Blob(["v"]))], full: false, sink, renderer, obsidian: true });
    expect(sink.files.get("00 課程總覽/教學筆記/第 1 刷.md")).toBe("![[./第 1 刷.assets/有機化合物 1 的定義_720p.mp4]] 🎬 講解");
    expect(sink.files.has("00 課程總覽/教學筆記/第 1 刷.assets/有機化合物 1 的定義_720p.mp4")).toBe(true);
  });

  it("影片複製失敗：嵌入換成文字說明（和標準寫法一樣）", async () => {
    const sink = new MemSink();
    const r = await exportMarkdown({
      pack: { title: "課" },
      items: [item(`![講解](${VIDEO})`, async () => Promise.reject(new Error("磁碟滿了")))],
      full: false,
      sink,
      renderer,
      obsidian: true,
    });
    expect(sink.files.get("00 課程總覽/教學筆記/第 1 刷.md")).toBe("🎬 講解（影片沒有匯出：磁碟滿了）");
    expect(r.warnings.join("")).toContain("沒有匯出");
  });
});

describe("匯出視窗", () => {
  let root: Root | null = null;
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  it("Markdown 才有「給 Obsidian 用」；勾了會記住，傳給匯出", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const source = { title: "課", scope: "第 1 刷", collect: async () => [] };
    await act(async () => root!.render(createElement(ExportDialog, { source, onClose() {} })));
    const box = () => [...document.querySelectorAll<HTMLLabelElement>(".modal label")].find((l) => l.textContent?.includes("Obsidian"))?.querySelector("input");
    expect(box()).toBeTruthy();
    expect(box()!.checked).toBe(false);
    await act(async () => box()!.click());
    expect(loadObsidianExport()).toBe(true);
    // 換成 PDF：不顯示
    const pdf = [...document.querySelectorAll<HTMLLabelElement>(".modal label")].find((l) => l.textContent?.includes("PDF"))!.querySelector("input")!;
    await act(async () => pdf.click());
    expect(box()).toBeUndefined();
    // 傳給匯出
    expect(readFileSync("src/app/ExportDialog.tsx", "utf8")).toMatch(/renderer: browserRenderer,\n\s+obsidian,/);
  });
});
