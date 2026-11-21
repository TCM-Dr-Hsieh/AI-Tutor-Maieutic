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

beforeEach(() => {
  videoFrame.mockClear();
  localStorage.clear();
});

describe("note.md 裡的影片", () => {
  it("給 Obsidian 用：寫成 ![[media/原檔名.mp4]]（不編碼、不截圖）；起訖時間 Obsidian 不支援，寫在後面", async () => {
    const r = await transformNote(`看這段：![講解](${VIDEO}#t=30,45)`, {}, renderer, media, { obsidian: true });
    // 檔名去掉 Obsidian 連結不能用的 [ ]
    expect(r.text).toBe("看這段：![[./media/有機化合物 1 的定義_720p.mp4]] 🎬 講解（只播 0:30–0:45）");
    expect(r.videos.map((v) => v.to)).toEqual(["media/有機化合物 1 的定義_720p.mp4"]);
    expect(videoFrame).not.toHaveBeenCalled();
    expect(r.files.some((f) => f.path.startsWith("images/video-"))).toBe(false);
  });

  it("沒有說明、沒有起訖：只有嵌入", async () => {
    expect((await transformNote("![](media/real.mp4)", {}, renderer, media, { obsidian: true })).text).toBe("![[./media/real.mp4]]");
  });

  it("不勾：照原本的標準 Markdown（截圖連到編碼過的影片檔，帶 #t=）", async () => {
    const r = await transformNote(`![講解](${VIDEO}#t=30,45)`, {}, renderer, media);
    expect(r.text).toMatch(/^\[!\[🎬 講解（0:30–0:45）\]\(images\/video-1\.png\)\]\(media\/%E6%9C%89.*\.mp4#t=30,45\)$/);
    expect(videoFrame).toHaveBeenCalledTimes(1);
  });

  it("連到影片的連結：路徑不編碼、用 <…> 包起來，連結文字照留；不帶 #t=", async () => {
    const r = await transformNote(`[看這段](${VIDEO}#t=5,20)`, {}, renderer, media, { obsidian: true });
    expect(r.text).toBe("[看這段](<./media/有機化合物 1 的定義_720p.mp4>)");
    // 寫在連結文字裡的影片：只寫「🎬 說明」，外層連結照常
    const inner = await transformNote("[![選段](media/real.mp4#t=5,20)](media/real.mp4)", {}, renderer, media, { obsidian: true });
    expect(inner.text).toBe("[🎬 選段（0:05–0:20）](<./media/real.mp4>)");
  });

  it("表格裡的影片：嵌入沒有「|」，表格不會斷", async () => {
    const r = await transformNote(["| a | b |", "|---|---|", "| ![x](media/real.mp4) | 2 |"].join("\n"), {}, renderer, media, { obsidian: true });
    expect(r.text.split("\n")[2]).toBe("| ![[./media/real.mp4]] 🎬 x | 2 |");
  });
});

describe("路徑以 ./ 開頭（審查第 1 輪）", () => {
  it("Obsidian 格式的本機路徑都指向筆記旁的資料夾：Vault 根目錄有同名的 media/、appendix/ 也不會開錯", async () => {
    expect(obsidianPath("media/a.mp4")).toBe("./media/a.mp4");
    expect(obsidianPath("./media/a.mp4")).toBe("./media/a.mp4");
    const r = await transformNote("![x](media/real.mp4) [看](media/real.mp4)", {}, renderer, media, { obsidian: true });
    const paths = [...r.text.matchAll(/!\[\[([^\]|]+)|\]\(<([^>]+)>\)/g)].map((m) => m[1] ?? m[2]);
    expect(paths).toEqual(["./media/real.mp4", "./media/real.mp4"]);
    // 要複製的影片檔照舊是相對於這一刷資料夾的 media/…（不含 ./）
    expect(r.videos.map((v) => v.to)).toEqual(["media/real.mp4"]);
  });
});

describe("白板圖檔、原始 SVG 的連結、工具圖也以 ./ 開頭（審查第 2 輪）", () => {
  const figures = { "figures/f1.svg": '<svg width="10" height="10"/>' };
  const blockRenderer: ExportRenderer = { ...renderer, blockSvg: async (lang) => `<svg data-lang="${lang}"/>` };
  const md = ["![三角形](figures/f1.svg)", "[原始圖](figures/f1.svg)", "```mermaid", "graph TD; A-->B", "```"].join("\n");

  it("給 Obsidian 用：圖片、連結照標準 Markdown 的寫法，路徑加上 ./；實際寫出的檔案位置不變", async () => {
    const r = await transformNote(md, figures, blockRenderer, media, { obsidian: true });
    const lines = r.text.split("\n");
    expect(lines[0]).toBe("![三角形](./images/f1.png)");
    expect(lines[1]).toBe("[原始圖](./images/_source/f1.svg)");
    expect(lines[2]).toBe("![工具圖](./images/block-1.png)");
    expect(r.files.map((f) => f.path)).toEqual(expect.arrayContaining(["images/f1.png", "images/_source/f1.svg", "images/block-1.png"]));
  });

  it("不勾：照原本（不加 ./）", async () => {
    const lines = (await transformNote(md, figures, blockRenderer, media)).text.split("\n");
    expect(lines.slice(0, 3)).toEqual(["![三角形](images/f1.png)", "[原始圖](images/_source/f1.svg)", "![工具圖](images/block-1.png)"]);
  });
});

describe("chat.md 的附件（完整版）", () => {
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
    ["i", "appendix/圖 1.png"],
    ["p", "appendix/報告 第一版.pdf"],
  ]);

  it("給 Obsidian 用：圖片 ![[…]]、其他附件 [[…|名稱]]（路徑不編碼；名稱裡的 | ] 拿掉）", () => {
    const md = chatMarkdown("t", chat, links, { obsidian: true });
    expect(md).toContain("![[./appendix/圖 1.png]]");
    expect(md).toContain("📎 [[./appendix/報告 第一版.pdf|報告 第一版 .pdf]]");
    expect(md).toContain("📎 不見了.pdf（檔案不見了）");
  });

  it("不勾：照原本的標準 Markdown（路徑編碼）", () => {
    const md = chatMarkdown("t", chat, links);
    expect(md).toContain("![圖 1.png](appendix/%E5%9C%96%201.png)");
    expect(md).toContain("📎 [報告|第一版\\].pdf](appendix/%E5%A0%B1%E5%91%8A%20%E7%AC%AC%E4%B8%80%E7%89%88.pdf)");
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

  it("勾選時：note.md 用 Obsidian 的嵌入，影片複製到 media/（檔名就是嵌入寫的那個）", async () => {
    const sink = new MemSink();
    await exportMarkdown({ pack: { title: "課" }, items: [item(`![講解](${VIDEO})`, async () => new Blob(["v"]))], full: false, sink, renderer, obsidian: true });
    expect(sink.files.get("00 課程總覽/教學筆記/第 1 刷/note.md")).toBe("![[./media/有機化合物 1 的定義_720p.mp4]] 🎬 講解");
    expect(sink.files.has("00 課程總覽/教學筆記/第 1 刷/media/有機化合物 1 的定義_720p.mp4")).toBe(true);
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
    expect(sink.files.get("00 課程總覽/教學筆記/第 1 刷/note.md")).toBe("🎬 講解（影片沒有匯出：磁碟滿了）");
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
