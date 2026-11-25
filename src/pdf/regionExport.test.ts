/**
 * AI 從檔案裁出一塊放上白板（insert_image_region、看圖的格線；SPEC §11.5）與匯出白板上的 PDF（SPEC §14.2）。
 * 畫圖（裁切、截圖、畫 PDF 的頁）用假的；實際的畫圖在瀏覽器實測。
 */
import { describe, expect, it, vi } from "vitest";
import { executeTool, MAX_RECROPS, toolsForMode, type ImageRegionAccess, type TurnState, type WhiteboardHost } from "../agent/tools";
import { Vfs, type MountLoader } from "../agent/vfs";
import { readFigureMeta } from "../figure/svgFile";
import { transformNote, type ExportRenderer } from "../export/markdown";
import { pageFigure } from "./pageFigure";

function region(): ImageRegionAccess & { [K in keyof ImageRegionAccess]: ReturnType<typeof vi.fn> } {
  return {
    size: vi.fn(async () => ({ width: 800, height: 600 })),
    crop: vi.fn(async (_d: string, size: { width: number; height: number }, box: number[]) => ({ dataUrl: `data:image/jpeg;base64,CROP-${box.join(",")}`, width: Math.round(size.width * box[2]), height: Math.round(size.height * box[3]) })),
    grid: vi.fn(async (d: string) => `${d}#grid`),
    pdfPage: vi.fn(async (_b: Uint8Array, page: number) => ({ dataUrl: `data:image/jpeg;base64,PAGE${page}`, width: 1000, height: 1400 })),
    frame: vi.fn(async (_s: string, t: number) => ({ dataUrl: `data:image/jpeg;base64,FRAME${t}`, width: 1280, height: 720 })),
  } as never;
}

const mount: MountLoader = async () => ({
  files: [
    { path: "/this/documents/講義.pdf", title: "講義", bytes: async () => new Uint8Array([37, 80, 68, 70, 45]), view: async () => ({ label: "p", dataUrl: "data:,P" }), local: "documents/a.pdf" },
    { path: "/course/ch1/images/心臟.png", title: "心臟", view: async () => ({ label: "心臟", dataUrl: "data:image/png;base64,HEART" }) },
    { path: "/this/attachments/示範.mp4", title: "示範", video: { kind: "file", store: "S/attachments/v.mp4" }, local: "attachments/v.mp4" },
    { path: "/course/ch1/videos/1.txt", title: "線上", video: { kind: "online", url: "https://youtu.be/x" }, text: async () => "" },
  ],
  dirs: [],
});

function host(initial = "說明") {
  const h = {
    board: initial,
    figures: new Map<string, string>(),
    getMarkdown: () => h.board,
    applyAgentEdit(md: string) {
      h.board = md;
    },
    saveFigure(path: string, svg: string) {
      h.figures.set(path, svg);
    },
    getFigure: (path: string) => h.figures.get(path),
    svgToPng: async () => "data:image/png;base64,FIG",
    generateImage: async () => ({ dataUrl: "", width: 1, height: 1 }),
    vfs: new Vfs([mount], 8000),
    imageRegion: region(),
    boardVideoPath: (rel: string) => (rel === "media/x.mp4" ? "S/media/x.mp4" : null),
  };
  return h as typeof h & WhiteboardHost;
}

const turn = (mode: TurnState["mode"] = "chat"): TurnState => ({ mode, boardEdits: 0, imageRegion: true, vfs: true });
const metaOf = (h: ReturnType<typeof host>, path: string) => readFigureMeta(h.figures.get(path)!)!;
const pathIn = (content: string) => /存成 (figures\/img-[\w]+\.svg)/.exec(content)![1];

describe("insert_image_region：從檔案裁出一塊放上白板", () => {
  it("PDF 的某一頁：畫成整頁再裁；記下來源（資料夾裡的路徑、頁碼、範圍），裁好的圖附給 AI 檢查", async () => {
    const h = host();
    const out = await executeTool("insert_image_region", { source: "/this/documents/講義.pdf", page: 3, box: [0.1, 0.2, 0.5, 0.3], caption: "圖 2", insert_before_line: 2 }, h, turn());
    expect(out.ok).toBe(true);
    expect(h.imageRegion.pdfPage).toHaveBeenCalledWith(expect.any(Uint8Array), 3);
    const path = pathIn(out.content);
    expect(h.board).toBe(`說明\n\n![圖 2](${path})`);
    const meta = metaOf(h, path);
    expect(meta.origin).toBe("import");
    expect(meta.createdBy).toBe("agent");
    expect(meta.from).toEqual({ kind: "pdf", path: "documents/a.pdf", page: 3, name: "講義.pdf", box: [0.1, 0.2, 0.5, 0.3] });
    expect(out.images?.[0].dataUrl).toBe("data:image/jpeg;base64,CROP-0.1,0.2,0.5,0.3");
    expect(out.content).toContain(`replace_path: "${path}"`);
  });

  it("講義的圖片（view 看得到的）、影片的某個時間點、白板上的圖與影片", async () => {
    const h = host();
    const img = await executeTool("insert_image_region", { source: "/course/ch1/images/心臟.png", box: [0, 0, 0.5, 0.5], insert_before_line: 2 }, h, turn());
    expect(metaOf(h, pathIn(img.content)).from).toEqual({ kind: "image", path: "/course/ch1/images/心臟.png", name: "心臟.png", box: [0, 0, 0.5, 0.5] });
    expect(h.imageRegion.size).toHaveBeenCalledWith("data:image/png;base64,HEART");
    const vid = await executeTool("insert_image_region", { source: "/this/attachments/示範.mp4", time: "1:05.5", box: [0.2, 0.2, 0.6, 0.6], insert_before_line: 1 }, h, turn());
    expect(h.imageRegion.frame).toHaveBeenCalledWith("S/attachments/v.mp4", 65.5);
    expect(metaOf(h, pathIn(vid.content)).from).toMatchObject({ kind: "video", path: "attachments/v.mp4", time: 65.5 });
    expect(metaOf(h, pathIn(vid.content)).caption).toBe("示範 1:05");
    const firstFig = pathIn(img.content);
    const fig = await executeTool("insert_image_region", { source: firstFig, box: [0.1, 0.1, 0.8, 0.8], insert_before_line: 1 }, h, turn());
    expect(metaOf(h, pathIn(fig.content)).from).toMatchObject({ kind: "figure", path: firstFig });
    const board = await executeTool("insert_image_region", { source: "media/x.mp4", time: 3, box: [0, 0, 1, 1], insert_before_line: 1 }, h, turn());
    expect(h.imageRegion.frame).toHaveBeenCalledWith("S/media/x.mp4", 3);
    expect(metaOf(h, pathIn(board.content)).from).toMatchObject({ kind: "video", path: "media/x.mp4", time: 3 });
  });

  it("參數錯了、找不到、不能截圖的：說明原因，白板不變", async () => {
    const h = host();
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ source: "/this/documents/講義.pdf", page: 1, box: [0.1, 0.1, 0.01, 0.5], insert_before_line: 1 }, /box 要是/],
      [{ source: "/this/documents/講義.pdf", page: 1, box: "0,0,1,1", insert_before_line: 1 }, /box 要是/],
      [{ source: "/this/documents/講義.pdf", box: [0, 0, 1, 1], insert_before_line: 1 }, /要給 page/],
      [{ source: "/this/attachments/示範.mp4", box: [0, 0, 1, 1], insert_before_line: 1 }, /要給 time/],
      [{ source: "/this/attachments/示範.mp4", time: "abc", box: [0, 0, 1, 1], insert_before_line: 1 }, /time 要寫秒數/],
      [{ source: "/course/ch1/videos/1.txt", time: 1, box: [0, 0, 1, 1], insert_before_line: 1 }, /線上影片或旁白投影片/],
      [{ source: "/this/沒有.pdf", page: 1, box: [0, 0, 1, 1], insert_before_line: 1 }, /找不到/],
      [{ source: "media/y.mp4", time: 1, box: [0, 0, 1, 1], insert_before_line: 1 }, /不是虛擬檔案系統的路徑/],
      [{ source: "/this/documents/講義.pdf", page: 1, box: [0, 0, 1, 1] }, /insert_before_line/],
    ];
    for (const [args, msg] of cases) {
      const out = await executeTool("insert_image_region", args, h, turn());
      expect(out.ok, JSON.stringify(args)).toBe(false);
      expect(out.content).toMatch(msg);
    }
    expect(h.board).toBe("說明");
  });

  it(`同一張這一輪最多重裁 ${MAX_RECROPS} 次`, async () => {
    const h = host();
    const args = { source: "/this/documents/講義.pdf", page: 1, box: [0.1, 0.1, 0.5, 0.5] };
    // 同一輪：先裁一次，再重裁
    const t = turn();
    let path = pathIn((await executeTool("insert_image_region", { ...args, insert_before_line: 2 }, h, t)).content);
    for (let i = 1; i <= MAX_RECROPS; i++) {
      const out = await executeTool("insert_image_region", { ...args, replace_path: path }, h, t);
      expect(out.ok).toBe(true);
      expect(h.board).not.toContain(path);
      path = pathIn(out.content);
    }
    const tooMany = await executeTool("insert_image_region", { ...args, replace_path: path }, h, t);
    expect(tooMany.ok).toBe(false);
    expect(tooMany.content).toContain(`已經重裁 ${MAX_RECROPS} 次`);
    expect(h.board).toContain(path);
    // 下一輪重新算
    expect((await executeTool("insert_image_region", { ...args, replace_path: path }, h, turn())).ok).toBe(true);
  });

  it("可以寫白板的模式才有這個工具（提示、費曼沒有）；總導師也有", () => {
    const names = (mode: TurnState["mode"], o: Record<string, unknown> = {}) => toolsForMode(mode, { imageRegion: true, vfs: true, ...o }).map((t) => t.function.name);
    expect(names("chat")).toContain("insert_image_region");
    expect(names("hint")).not.toContain("insert_image_region");
    expect(names("feynman")).not.toContain("insert_image_region");
    expect(names("chat", { extra: [] })).toContain("insert_image_region");
    expect(toolsForMode("chat", { vfs: true }).map((t) => t.function.name)).not.toContain("insert_image_region");
  });

  it("view、view_figure 加 grid: true：附上的圖畫上格線；不加照原樣", async () => {
    const h = host();
    const plain = await executeTool("view", { path: "/course/ch1/images/心臟.png" }, h, turn());
    expect(plain.images?.[0].dataUrl).toBe("data:image/png;base64,HEART");
    const grid = await executeTool("view", { path: "/course/ch1/images/心臟.png", grid: true }, h, turn());
    expect(grid.images?.[0].dataUrl).toBe("data:image/png;base64,HEART#grid");
    expect(grid.images?.[0].label).toContain("有格線");
    // 白板上的圖（view_figure）：手寫的 PDF 頁也要讀得到座標
    h.figures.set("figures/p.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    expect((await executeTool("view_figure", { path: "figures/p.svg" }, h, turn())).images?.[0].dataUrl).toBe("data:image/png;base64,FIG");
    const fig = await executeTool("view_figure", { path: "figures/p.svg", grid: true }, h, turn());
    expect(fig.images?.[0].dataUrl).toBe("data:image/png;base64,FIG#grid");
    expect(fig.images?.[0].label).toContain("有格線");
  });
});

describe("匯出：白板上的 PDF", () => {
  const renderer: ExportRenderer = { svgToPng: async () => new Uint8Array([1]), blockSvg: async () => null };
  const media = { exists: async (p: string) => ["documents/a.pdf", "media/v.mp4"].includes(p), url: async () => ({ url: "blob:v", release: () => undefined }) };
  const page = pageFigure({ href: "data:image/jpeg;base64,P", width: 100, height: 140 }, { caption: "講義 第 3 頁", from: { kind: "pdf", path: "documents/a.pdf", page: 3, name: "講義.pdf" }, createdBy: "student" });
  const figures = { "figures/p.svg": page };
  const names = { "documents/a.pdf": "講義[1].pdf" };

  it("PDF 頁面的圖下面加一行原頁的連結；連到 PDF 的連結改成匯出後的 pdf/<原本的檔名>（帶頁碼）；PDF 複製一次", async () => {
    const r = await transformNote("![講義 第 3 頁](figures/p.svg)\n\n[📄 第 1 頁](documents/a.pdf#page=1) 和 [整份](documents/a.pdf)", figures, renderer, media, { pdfNames: names });
    expect(r.text.split("\n")).toEqual(["![講義 第 3 頁](images/p.png)", "", "[📄 講義\\[1\\].pdf 第 3 頁](pdf/%E8%AC%9B%E7%BE%A9%5B1%5D.pdf#page=3)", "", "[📄 第 1 頁](pdf/%E8%AC%9B%E7%BE%A9%5B1%5D.pdf#page=1) 和 [整份](pdf/%E8%AC%9B%E7%BE%A9%5B1%5D.pdf)"]);
    expect(r.pdfs).toEqual([{ from: "documents/a.pdf", to: "pdf/講義[1].pdf" }]);
  });

  it("給 Obsidian 用：路徑不編碼、用 <./…> 包起來（點了在 PDF 檢視器打開那一頁），檔名去掉 [ ]", async () => {
    const r = await transformNote("![講義 第 3 頁](figures/p.svg)\n[看](documents/a.pdf#page=2)", figures, renderer, media, { obsidian: true, pdfNames: names });
    expect(r.text).toContain("](<./pdf/講義 1.pdf#page=3>)");
    expect(r.text).toContain("[看](<./pdf/講義 1.pdf#page=2>)");
  });

  it("PDF 不見了：連結照留、列進找不到的；不在獨立一行的頁面圖（清單、表格裡）不加連結；後面影片的位置照實際的行算", async () => {
    const gone = await transformNote("[看](documents/b.pdf#page=2)", {}, renderer, media);
    expect(gone.text).toBe("[看](documents/b.pdf#page=2)");
    expect(gone.missing).toEqual(["documents/b.pdf"]);
    const inList = await transformNote("- ![p](figures/p.svg)", figures, renderer, media);
    expect(inList.text).toBe("- ![p](images/p.png)");
    const withVideo = await transformNote("![p](figures/p.svg)\n![影片](media/v.mp4)", figures, renderer, media);
    const lines = withVideo.text.split("\n");
    const use = withVideo.videos[0].uses[0];
    expect(lines[use.line].slice(use.col, use.col + use.text.length)).toBe(use.text);
  });
});

describe("第二輪程式複查：裁圖也受「每輪最多改兩次白板」限制", () => {
  it("「教我下一段」「幫我寫一步」已經改了兩次白板：第三次裁圖插入也擋下，白板不變", async () => {
    for (const mode of ["step", "teach"] as const) {
      const h = host("第一行\n第二行");
      const t: TurnState = { ...turn(mode), boardEdits: 2 };
      const out = await executeTool("insert_image_region", { source: "/course/ch1/images/心臟.png", box: [0, 0, 0.5, 0.5], insert_before_line: 1 }, h, t);
      expect(out.ok, mode).toBe(false);
      expect(h.board).toBe("第一行\n第二行");
      expect(h.figures.size).toBe(0);
    }
  });

  it("其他模式照常可以裁第三次", async () => {
    const h = host("第一行");
    const out = await executeTool("insert_image_region", { source: "/course/ch1/images/心臟.png", box: [0, 0, 0.5, 0.5], insert_before_line: 1 }, h, { ...turn("chat"), boardEdits: 2 });
    expect(out.ok).toBe(true);
  });

  it("重裁這一輪裁的那一張不另外算：寫一步、裁一張之後照樣可以重裁；插入新的圖照樣擋", async () => {
    const h = host("第一行\n第二行");
    const t: TurnState = { ...turn("step"), boardEdits: 1 };
    const first = await executeTool("insert_image_region", { source: "/course/ch1/images/心臟.png", box: [0, 0, 0.5, 0.5], insert_before_line: 1 }, h, t);
    expect(first.ok).toBe(true);
    expect(t.boardEdits).toBe(2);
    const again = await executeTool("insert_image_region", { source: "/course/ch1/images/心臟.png", box: [0.1, 0, 0.5, 0.5], replace_path: pathIn(first.content) }, h, t);
    expect(again.ok).toBe(true);
    expect(t.boardEdits).toBe(2);
    const more = await executeTool("insert_image_region", { source: "/course/ch1/images/心臟.png", box: [0, 0, 0.3, 0.3], insert_before_line: 1 }, h, t);
    expect(more.ok).toBe(false);
  });
});
