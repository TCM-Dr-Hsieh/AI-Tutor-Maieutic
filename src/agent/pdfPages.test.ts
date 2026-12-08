/**
 * 家教一次放好幾頁 PDF（insert_pdf_pages，SPEC §11.5；2026-11-28 使用者定案）：
 * 和人用的「📄 插入 PDF」同一套（頁面圖片、頁面＋轉成文字、只轉成文字、只放原檔連結）；
 * 一次最多 20 頁、整批算一步也算一次白板修改（一個復原步驟）；提示、費曼模式不能用；嚴格模式不審查；
 * 轉成文字用這一輪的 AI；做的時候對話裡顯示進度，按停止整批不放；回報給 AI 的不附頁面圖片。
 */
import { describe, expect, it, vi } from "vitest";

// 畫頁面、裁圖要瀏覽器的畫布：換成假的（五頁）
const pdfMock = vi.hoisted(() => ({ pages: 5, closed: 0 }));
vi.mock("../pdf/pdfDoc", async (orig) => ({
  ...(await orig<typeof import("../pdf/pdfDoc")>()),
  openPdfDoc: vi.fn(async () => ({
    pages: pdfMock.pages,
    render: async (n: number) => ({ dataUrl: `data:image/jpeg;base64,${btoa(`PAGE${n}`)}`, width: 200, height: 280 }),
    close: async () => void pdfMock.closed++,
  })),
  cropDataUrl: vi.fn(async () => ({ dataUrl: "data:image/jpeg;base64,Q1VU", width: 50, height: 40 })),
}));

import { executeTool, toolsForMode, type PdfPagesAccess, type TurnState, type WhiteboardHost } from "./tools";
import { formatPages, MANY_PAGES, parsePages } from "../pdf/pageList";
import { agentPdfPages } from "../pdf/agentPdf";
import type { WhiteboardPdf } from "../pdf/boardPdf";
import type { PdfSource } from "../pdf/documents";
import { NoVisionError } from "../pdf/transcribe";
import { readFigureMeta } from "../figure/svgFile";
import { newBoardImages } from "./boardImages";
import { cropDataUrl } from "../pdf/pdfDoc";
import { buildPageBlocks } from "../pdf/pageBlocks";
import { checkMarkdownStructure } from "../lib/lineOps";
import { buildSystemPrompt, type SessionPromptInput } from "./sessionPrompt";
import { mentorSystemPrompt } from "../mentor/prompt";

function fakeAccess(total = 30) {
  const build = vi.fn(async (pages: number[], _mode: string, _clean: boolean) => ({
    figures: pages.map((n) => ({ path: `figures/p${n}.svg`, svg: `<svg>${n}</svg>` })),
    blocks: pages.map((n) => `![講義 第 ${n} 頁](figures/p${n}.svg)`),
    notes: [] as string[],
  }));
  const close = vi.fn(async () => undefined);
  const open = vi.fn(async (_source: string) => ({ name: "講義.pdf", pages: total, link: "[📄 講義.pdf](documents/a.pdf)", build, close }));
  const access: PdfPagesAccess = { open };
  return { access, open, build, close };
}

function makeHost(o: { access?: PdfPagesAccess; review?: WhiteboardHost["reviewWrite"]; text?: string } = {}) {
  const state = { text: o.text ?? "# 筆記\n學生寫的", figures: {} as Record<string, string>, edits: 0 };
  const host: WhiteboardHost = {
    getMarkdown: () => state.text,
    applyAgentEdit: (md) => {
      state.text = md;
      state.edits++;
    },
    saveFigure: (p, svg) => {
      state.figures[p] = svg;
    },
    getFigure: (p) => state.figures[p],
    svgToPng: async () => null,
    generateImage: async () => ({ dataUrl: "data:image/png;base64,AA", width: 10, height: 10 }),
    getLineSources: () => state.text.split("\n").map(() => "typing"),
    reviewWrite: o.review,
    pdfPages: o.access,
  };
  return { host, state };
}

const turn = (mode: TurnState["mode"] = "chat", boardEdits = 0): TurnState => ({ mode, boardEdits, pdfPages: true, vfs: true });
const SRC = "/this/attachments/講義.pdf";
const names = (mode: TurnState["mode"], o: Parameters<typeof toolsForMode>[1]) => toolsForMode(mode, o).map((t) => t.function.name);

describe("頁碼", () => {
  it("範圍、逗號、全形、重複：照順序排好", () => {
    expect(parsePages("3-8, 12", 20)).toEqual({ pages: [3, 4, 5, 6, 7, 8, 12] });
    expect(parsePages("12，3–5、3", 20)).toEqual({ pages: [3, 4, 5, 12] });
    expect(parsePages("３~５", 20)).toEqual({ pages: [3, 4, 5] });
    expect(parsePages(7, 20)).toEqual({ pages: [7] });
    expect(parsePages([2, "4-5"], 20)).toEqual({ pages: [2, 4, 5] });
    expect(parsePages("all", 4)).toEqual({ pages: [1, 2, 3, 4] });
    expect(parsePages("全部", 2)).toEqual({ pages: [1, 2] });
  });

  it("寫錯、超過頁數：說明", () => {
    for (const bad of ["", "abc", "0-3", "5-2", "3-", "1.5", "，、;", ", ,"]) expect(parsePages(bad, 20)).toHaveProperty("error");
    expect(parsePages("40", 20)).toEqual({ error: expect.stringContaining("只有 20 頁") });
    // 剛好最後一頁可以，多一頁就不行
    expect(parsePages("19-20", 20)).toEqual({ pages: [19, 20] });
    expect(parsePages("20-21", 20)).toHaveProperty("error");
    expect(parsePages(undefined, 20)).toHaveProperty("error");
  });

  it("回報給 AI 的頁碼寫成範圍", () => {
    expect(formatPages([3, 4, 5, 8])).toBe("3–5、8");
    expect(formatPages([7])).toBe("7");
    expect(formatPages([1, 2, 4, 5, 6, 9])).toBe("1–2、4–6、9");
  });
});

describe("工具清單", () => {
  it("寫白板的模式都有；提示、費曼沒有；沒有 PDF 存取時沒有", () => {
    for (const m of ["chat", "step", "teach", "reveal"] as const) expect(names(m, { pdfPages: true })).toContain("insert_pdf_pages");
    for (const m of ["hint", "feynman"] as const) expect(names(m, { pdfPages: true })).not.toContain("insert_pdf_pages");
    expect(names("chat", {})).not.toContain("insert_pdf_pages");
    // 學習總導師（額外工具的白板）也有
    expect(names("chat", { pdfPages: true, extra: [] })).toContain("insert_pdf_pages");
  });

  it("說明寫明：學生要求才用、一次最多 20 頁", () => {
    const def = toolsForMode("chat", { pdfPages: true }).find((t) => t.function.name === "insert_pdf_pages")!;
    expect(def.function.description).toContain("學生要求");
    expect(def.function.description).toContain(`${MANY_PAGES} 頁`);
  });

  it("家教與總導師的提示詞寫明：學生要求才一次放好幾頁、上限幾頁", () => {
    const lesson: SessionPromptInput = { kind: "notes", pack: { title: "測", language: "zh-TW", subjectProfile: "science", audience: "高中" }, guidance: "", lecture: { title: "一講", objectives: ["目標"] } };
    for (const p of [buildSystemPrompt(lesson), mentorSystemPrompt()]) {
      const line = p.split("\n").find((l) => l.includes("insert_pdf_pages"))!;
      expect(line).toContain("只有學生要求才用");
      expect(line).toContain(`最多 ${MANY_PAGES} 頁`);
    }
  });

  it("提示模式呼叫：拒絕，白板不變", async () => {
    const a = fakeAccess();
    const { host, state } = makeHost({ access: a.access });
    const out = await executeTool("insert_pdf_pages", { source: SRC, pages: "1-2", insert_before_line: 3 }, host, turn("hint"));
    expect(out.ok).toBe(false);
    expect(a.open).not.toHaveBeenCalled();
    expect(state.edits).toBe(0);
  });
});

describe("insert_pdf_pages", () => {
  it("一次放好幾頁：整批一次修改（一個復原步驟）、圖檔都存好、回報頁碼與行號、不附頁面圖片", async () => {
    const a = fakeAccess();
    const { host, state } = makeHost({ access: a.access });
    const t = turn();
    const out = await executeTool("insert_pdf_pages", { source: SRC, pages: "3-5, 8", mode: "page", insert_before_line: 3 }, host, t);
    expect(out.ok).toBe(true);
    expect(a.open).toHaveBeenCalledWith(SRC);
    expect(a.build).toHaveBeenCalledWith([3, 4, 5, 8], "page", false);
    expect(state.edits).toBe(1);
    expect(t.boardEdits).toBe(1);
    expect(Object.keys(state.figures)).toEqual(["figures/p3.svg", "figures/p4.svg", "figures/p5.svg", "figures/p8.svg"]);
    expect(state.text).toBe(
      ["# 筆記", "學生寫的", "", "![講義 第 3 頁](figures/p3.svg)", "", "![講義 第 4 頁](figures/p4.svg)", "", "![講義 第 5 頁](figures/p5.svg)", "", "![講義 第 8 頁](figures/p8.svg)"].join("\n"),
    );
    expect(out.content).toContain("講義.pdf");
    expect(out.content).toContain("3–5、8");
    expect(out.content).toContain("共 4 頁");
    expect(out.content).toContain("第 4～10 行");
    expect(out.images).toBeUndefined();
    expect(a.close).toHaveBeenCalled();
  });

  it("插在兩段中間：前後各空一行，行號照插入後的位置", async () => {
    const a = fakeAccess();
    const { host, state } = makeHost({ access: a.access, text: "第一段\n第二段" });
    const out = await executeTool("insert_pdf_pages", { source: SRC, pages: "2", insert_before_line: 2 }, host, turn());
    expect(state.text).toBe("第一段\n\n![講義 第 2 頁](figures/p2.svg)\n\n第二段");
    expect(out.content).toContain("白板第 3 行");
  });

  it("轉成文字、整理掃描頁照參數交給轉換", async () => {
    const a = fakeAccess();
    const { host } = makeHost({ access: a.access });
    await executeTool("insert_pdf_pages", { source: SRC, pages: "1", mode: "page-text", clean: true, insert_before_line: 3 }, host, turn());
    expect(a.build).toHaveBeenCalledWith([1], "page-text", true);
    await executeTool("insert_pdf_pages", { source: SRC, pages: "1", mode: "text", insert_before_line: 3 }, host, turn());
    expect(a.build).toHaveBeenLastCalledWith([1], "text", false);
  });

  it("轉換的說明（改用文字層、沒有整理）交給 AI", async () => {
    const a = fakeAccess();
    a.build.mockResolvedValueOnce({ figures: [], blocks: ["第 1 頁的文字"], notes: ["第 1 頁：AI 轉寫失敗（逾時），改用 PDF 的文字層（公式、表格可能要自己整理）。"] });
    const { host } = makeHost({ access: a.access });
    const out = await executeTool("insert_pdf_pages", { source: SRC, pages: "1", mode: "text", insert_before_line: 3 }, host, turn());
    expect(out.ok).toBe(true);
    expect(out.content).toContain("改用 PDF 的文字層");
  });

  it(`一次最多 ${MANY_PAGES} 頁：超過就請 AI 分次，不做轉換`, async () => {
    const a = fakeAccess(40);
    const { host, state } = makeHost({ access: a.access });
    const out = await executeTool("insert_pdf_pages", { source: SRC, pages: "1-21", insert_before_line: 3 }, host, turn());
    expect(out.ok).toBe(false);
    expect(out.content).toContain(`${MANY_PAGES} 頁`);
    expect(a.build).not.toHaveBeenCalled();
    expect(state.edits).toBe(0);
    expect(a.close).toHaveBeenCalled();
    const all = await executeTool("insert_pdf_pages", { source: SRC, pages: "all", insert_before_line: 3 }, host, turn());
    expect(all.ok).toBe(false);
    expect(a.build).not.toHaveBeenCalled();
    // 剛好 20 頁可以
    const twenty = await executeTool("insert_pdf_pages", { source: SRC, pages: "21-40", insert_before_line: 3 }, host, turn());
    expect(twenty.ok).toBe(true);
  });

  it("整份不超過 20 頁：all 全部放", async () => {
    const a = fakeAccess(3);
    const { host } = makeHost({ access: a.access });
    const out = await executeTool("insert_pdf_pages", { source: SRC, pages: "all", insert_before_line: 3 }, host, turn());
    expect(out.ok).toBe(true);
    expect(a.build).toHaveBeenCalledWith([1, 2, 3], "page", false);
  });

  it("頁碼寫錯、超過頁數：說明，白板不變", async () => {
    const a = fakeAccess(5);
    const { host, state } = makeHost({ access: a.access });
    // 只有分隔符（，、;）：原本解析成 0 頁、回報成功插入 0 頁還扣一次修改額度（另一個 AI 複查 P3）
    for (const pages of ["9", "abc", undefined, "，、;"]) {
      const out = await executeTool("insert_pdf_pages", { source: SRC, pages, insert_before_line: 3 }, host, turn());
      expect(out.ok).toBe(false);
    }
    expect(a.build).not.toHaveBeenCalled();
    expect(state.edits).toBe(0);
  });

  it("只放原檔連結：不用給頁碼", async () => {
    const a = fakeAccess();
    const { host, state } = makeHost({ access: a.access });
    const t = turn();
    const out = await executeTool("insert_pdf_pages", { source: SRC, mode: "link", insert_before_line: 3 }, host, t);
    expect(out.ok).toBe(true);
    expect(state.text).toBe("# 筆記\n學生寫的\n\n[📄 講義.pdf](documents/a.pdf)");
    expect(a.build).not.toHaveBeenCalled();
    expect(t.boardEdits).toBe(1);
    // 只有一行：不寫成「第 4～4 行」
    expect(out.content).toContain("白板第 4 行");
    expect(out.content).not.toContain("4～4");
  });

  it("做好的內容讓白板的結構壞掉（$$ 沒收尾）、白板寫不進去：圖檔也不存（2026-11-28 子 agent 複查 P2）", async () => {
    const a = fakeAccess();
    a.build.mockResolvedValueOnce({ figures: [{ path: "figures/p1.svg", svg: "<svg>1</svg>" }], blocks: ["![講義 第 1 頁](figures/p1.svg)\n\n$$\na = b"], notes: [] });
    const { host, state } = makeHost({ access: a.access });
    const t = turn();
    const out = await executeTool("insert_pdf_pages", { source: SRC, pages: "1", mode: "page-text", insert_before_line: 3 }, host, t);
    expect(out.ok).toBe(false);
    expect(state.figures).toEqual({});
    expect(state.edits).toBe(0);
    expect(t.boardEdits).toBe(0);
  });

  it("方式寫錯：說明", async () => {
    const a = fakeAccess();
    const { host } = makeHost({ access: a.access });
    const out = await executeTool("insert_pdf_pages", { source: SRC, pages: "1", mode: "full", insert_before_line: 3 }, host, turn());
    expect(out.ok).toBe(false);
    expect(out.content).toContain("page-text");
    expect(a.open).not.toHaveBeenCalled();
  });

  it("插入位置不對：先說明，不打開 PDF（不花轉寫的費用）", async () => {
    const a = fakeAccess();
    const { host, state } = makeHost({ access: a.access });
    for (const line of [99, 0, "x", undefined]) {
      const out = await executeTool("insert_pdf_pages", { source: SRC, pages: "1", insert_before_line: line }, host, turn());
      expect(out.ok).toBe(false);
    }
    expect(a.open).not.toHaveBeenCalled();
    expect(state.edits).toBe(0);
  });

  it("「一步一步」「教我下一段」：整批算一次修改，已經改了 2 次就不放", async () => {
    const a = fakeAccess();
    const { host, state } = makeHost({ access: a.access });
    const t = turn("step", 1);
    const ok = await executeTool("insert_pdf_pages", { source: SRC, pages: "1-5", insert_before_line: 3 }, host, t);
    expect(ok.ok).toBe(true);
    expect(t.boardEdits).toBe(2);
    const before = state.text;
    const third = await executeTool("insert_pdf_pages", { source: SRC, pages: "6", insert_before_line: 3 }, host, t);
    expect(third.ok).toBe(false);
    expect(state.text).toBe(before);
    expect(a.build).toHaveBeenCalledTimes(1);
  });

  it("嚴格模式不審查（學生要求、照原樣搬過來的教材）", async () => {
    const review = vi.fn(async () => ({ pass: false, feedback: "- 【要改】" }));
    const a = fakeAccess();
    const { host, state } = makeHost({ access: a.access, review });
    const out = await executeTool("insert_pdf_pages", { source: SRC, pages: "1", insert_before_line: 3 }, host, turn("teach"));
    expect(out.ok).toBe(true);
    expect(review).not.toHaveBeenCalled();
    expect(state.text).toContain("figures/p1.svg");
  });

  it("停止：轉換到一半停下，白板不變、圖檔不存", async () => {
    const a = fakeAccess();
    a.build.mockRejectedValueOnce(new DOMException("已停止", "AbortError"));
    const { host, state } = makeHost({ access: a.access });
    const t = turn();
    const out = await executeTool("insert_pdf_pages", { source: SRC, pages: "1-3", insert_before_line: 3 }, host, t);
    expect(out.ok).toBe(false);
    expect(state.edits).toBe(0);
    expect(state.figures).toEqual({});
    expect(t.boardEdits).toBe(0);
    expect(a.close).toHaveBeenCalled();
  });

  it("打不開（找不到、不是 PDF）：照原因說明", async () => {
    const a = fakeAccess();
    a.open.mockRejectedValueOnce(new Error("找不到 /this/attachments/x.pdf。用 list 看有哪些檔案。"));
    const { host } = makeHost({ access: a.access });
    const out = await executeTool("insert_pdf_pages", { source: "/this/attachments/x.pdf", pages: "1", insert_before_line: 3 }, host, turn());
    expect(out.ok).toBe(false);
    expect(out.content).toContain("找不到 /this/attachments/x.pdf");
  });

  it("沒有 PDF 存取、沒給來源：說明", async () => {
    const { host } = makeHost();
    const none = await executeTool("insert_pdf_pages", { source: SRC, pages: "1", insert_before_line: 3 }, host, turn());
    expect(none.ok).toBe(false);
    const a = fakeAccess();
    const { host: h2 } = makeHost({ access: a.access });
    const empty = await executeTool("insert_pdf_pages", { source: " ", pages: "1", insert_before_line: 3 }, h2, turn());
    expect(empty.ok).toBe(false);
    expect(a.open).not.toHaveBeenCalled();
  });
});

describe("做成白板的內容（buildPageBlocks，人用的與家教的共用）", () => {
  const doc = { pages: 3, render: async (n: number) => ({ dataUrl: `data:image/jpeg;base64,${btoa(`P${n}`)}`, width: 100, height: 140 }), close: async () => undefined };
  const base = {
    src: { path: "documents/a.pdf", name: "講義.pdf", from: "document" as const },
    doc,
    clean: false,
    createdBy: "student" as const,
    pageText: async (_p: string, n: number) => `第 ${n} 頁的文字層，字數要夠多才會拿來用：一二三四五六七八九十`,
    bytes: async () => new Uint8Array(),
    signal: new AbortController().signal,
  };

  it("每一頁的 $$、``` 沒收尾時補上：一頁出問題不會讓整批放不上去（子 agent 複查 P2）", async () => {
    const replies = ["$$\na = b", "```python\nprint(1)", "$$\nx\n```js\ny"];
    const out = await buildPageBlocks({ ...base, pages: [1, 2, 3], mode: "text", transcriber: () => async () => replies.shift()! });
    for (const b of out.blocks) expect(checkMarkdownStructure(b)).toEqual([]);
    expect(out.blocks[0]).toMatch(/a = b\n\$\$$/);
    expect(out.blocks[1]).toMatch(/print\(1\)\n```$/);
    expect(checkMarkdownStructure(out.blocks.join("\n\n"))).toEqual([]);
  });

  it("顯示正常的公式寫法（$$\\begin{aligned} … $$、… \\end{cases}$$）不加多餘的 $$（子 agent 第二次複查 P2）", async () => {
    const pages = ["$$\\begin{aligned}\na &= b\n\\end{aligned}\n$$", "$$\nf = \\begin{cases}\n1\n\\end{cases}$$"];
    const replies = [...pages];
    const out = await buildPageBlocks({ ...base, pages: [1, 2], mode: "text", transcriber: () => async () => replies.shift()! });
    expect(out.blocks[0].endsWith(pages[0])).toBe(true);
    expect(out.blocks[1].endsWith(pages[1])).toBe(true);
  });

  it("轉成文字時從頁面裁下來的圖記成 pdfPages：和整頁一樣，不自動附給 AI（白板上的圖給 AI 的方式，子 agent 複查 P2）", async () => {
    vi.mocked(cropDataUrl).mockResolvedValueOnce({ dataUrl: "data:image/jpeg;base64,QQ", width: 10, height: 10 });
    const NL = String.fromCharCode(10);
    const out = await buildPageBlocks({ ...base, pages: [1], mode: "text", transcriber: () => async () => ["[[圖 x=0.1 y=0.1 w=0.3 h=0.3 | 甲]]", "", "文字"].join(NL) });
    expect(out.figures).toHaveLength(1);
    const meta = readFigureMeta(out.figures[0].svg)!;
    expect(meta).toMatchObject({ origin: "import", createdBy: "student", pdfPages: true });
    const board = `![甲](${out.figures[0].path})`;
    expect(newBoardImages(board, (p) => (p === out.figures[0].path ? out.figures[0].svg : undefined), undefined)).toEqual([]);
  });

  it("頁面裡的圖第一張裁好、第二張失敗，這一頁改用文字層：第一張也不留（另一個 AI 複查 P3）", async () => {
    vi.mocked(cropDataUrl)
      .mockResolvedValueOnce({ dataUrl: "data:image/jpeg;base64,QQ", width: 10, height: 10 })
      .mockRejectedValueOnce(new Error("畫不出來"));
    const md = "[[圖 x=0.1 y=0.1 w=0.3 h=0.3 | 甲]]\n\n文字\n\n[[圖 x=0.5 y=0.5 w=0.3 h=0.3 | 乙]]";
    const out = await buildPageBlocks({ ...base, pages: [1], mode: "text", transcriber: () => async () => md });
    expect(out.figures).toEqual([]);
    expect(out.blocks[0]).toContain("第 1 頁的文字層");
    expect(out.blocks[0]).not.toContain("figures/");
    expect(out.notes.join("\n")).toContain("畫不出來");
  });

  it("有沒有 AI 每一頁照當下的判斷：中途沒有了改用文字層、不說成轉寫失敗；中途有了就轉寫（子 agent 複查 P3）", async () => {
    let ai: ((img: string) => Promise<string>) | undefined = async () => "# 第一頁";
    const pages: string[] = [];
    const out = await buildPageBlocks({
      ...base,
      pages: [1, 2, 3],
      mode: "text",
      transcriber: () => ai,
      progress: (_d, label) => {
        pages.push(label);
        // 第 1 頁轉完之後撤回 AI，第 2 頁之後又接上
        if (label === "第 2 頁：轉成文字") ai = undefined;
        if (label === "第 3 頁：轉成文字") ai = async () => "# 第三頁";
      },
    });
    expect(out.blocks[0]).toContain("# 第一頁");
    expect(out.blocks[1]).toContain("第 2 頁的文字層");
    expect(out.blocks[2]).toContain("# 第三頁");
    expect(out.notes.join("\n")).not.toContain("轉寫失敗");
  });
});

describe("家教的 PDF 存取（agentPdfPages）", () => {
  const BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
  function fakePdf(sources: PdfSource[] = []) {
    const imported: File[] = [];
    const pdf: WhiteboardPdf = {
      sources: vi.fn(async () => sources),
      importFile: vi.fn(async (f: File) => {
        imported.push(f);
        return { path: "documents/copy.pdf", name: f.name, from: "document" } satisfies PdfSource;
      }),
      bytes: vi.fn(async () => BYTES),
      pageText: vi.fn(async (_p: string, n: number) => `第 ${n} 頁的文字層，字數要夠多才會拿來用：一二三四五六七八九十`),
    };
    return { pdf, imported };
  }
  const vfsOf = (file: { path: string; local?: string; bytes?: () => Promise<Uint8Array> } | undefined) => ({ file: vi.fn(async () => file as never) });

  it("對話附件、插入過的 PDF：直接用，不另外存一份", async () => {
    const { pdf, imported } = fakePdf([{ path: "attachments/a1.pdf", name: "講義.pdf", from: "attachment" }]);
    const access = agentPdfPages({ pdf, vfs: vfsOf({ path: SRC, local: "attachments/a1.pdf", bytes: async () => BYTES }), signal: new AbortController().signal });
    const doc = await access.open(SRC);
    expect(imported).toEqual([]);
    expect(doc.name).toBe("講義.pdf");
    expect(doc.pages).toBe(pdfMock.pages);
    expect(doc.link).toBe("[📄 講義.pdf](attachments/a1.pdf)");
    await doc.close();
  });

  it("別處的 PDF（共用學習資源、其他筆記）：複製一份到這裡的 documents/，白板上的連結才打得開", async () => {
    const { pdf, imported } = fakePdf();
    const access = agentPdfPages({ pdf, vfs: vfsOf({ path: "/chapter/resources/資源.pdf", bytes: async () => BYTES }), signal: new AbortController().signal });
    const doc = await access.open("/chapter/resources/資源.pdf");
    expect(imported.map((f) => f.name)).toEqual(["資源.pdf"]);
    await doc.close();
  });

  it("複製大的 PDF 時對話裡顯示「複製」，做完清掉；複製時按了停止就不打開（子 agent 複查 P3）", async () => {
    const { pdf } = fakePdf();
    const progress = vi.fn();
    const ctl = new AbortController();
    vi.mocked(pdf.importFile).mockImplementationOnce(async (f: File) => {
      ctl.abort();
      return { path: "documents/copy.pdf", name: f.name, from: "document" };
    });
    const access = agentPdfPages({ pdf, vfs: vfsOf({ path: "/chapter/resources/課本.pdf", bytes: async () => BYTES }), signal: ctl.signal, progress });
    await expect(access.open("/chapter/resources/課本.pdf")).rejects.toThrow();
    expect(progress.mock.calls[0][0]).toContain("複製「課本.pdf」");
    expect(progress).toHaveBeenLastCalledWith(null);
    expect(pdf.bytes).not.toHaveBeenCalled();
  });

  it("讀別處的 PDF 時按了停止：不開始複製（另一個 AI 複查 P3）", async () => {
    const { pdf } = fakePdf();
    const ctl = new AbortController();
    const access = agentPdfPages({
      pdf,
      vfs: vfsOf({
        path: "/chapter/resources/課本.pdf",
        bytes: async () => {
          ctl.abort();
          return BYTES;
        },
      }),
      signal: ctl.signal,
    });
    await expect(access.open("/chapter/resources/課本.pdf")).rejects.toThrow();
    expect(pdf.importFile).not.toHaveBeenCalled();
  });

  it("複製完照樣打開（進度清掉）", async () => {
    const { pdf } = fakePdf();
    const progress = vi.fn();
    const access = agentPdfPages({ pdf, vfs: vfsOf({ path: "/chapter/resources/資源.pdf", bytes: async () => BYTES }), signal: new AbortController().signal, progress });
    const doc = await access.open("/chapter/resources/資源.pdf");
    expect(progress).toHaveBeenLastCalledWith(null);
    expect(doc.link).toBe("[📄 資源.pdf](documents/copy.pdf)");
    await doc.close();
  });

  it("找不到、不是 PDF：說明", async () => {
    const { pdf } = fakePdf();
    await expect(agentPdfPages({ pdf, vfs: vfsOf(undefined), signal: new AbortController().signal }).open("/x.pdf")).rejects.toThrow("找不到 /x.pdf");
    await expect(agentPdfPages({ pdf, vfs: vfsOf({ path: "/this/attachments/a.docx", bytes: async () => BYTES }), signal: new AbortController().signal }).open("/this/attachments/a.docx")).rejects.toThrow("不是 PDF");
  });

  it("做的時候顯示進度（第幾頁／共幾頁），做完清掉；頁面圖片記成 AI 放的", async () => {
    const { pdf } = fakePdf([{ path: "attachments/a1.pdf", name: "講義.pdf", from: "attachment" }]);
    const progress = vi.fn();
    const access = agentPdfPages({ pdf, vfs: vfsOf({ path: SRC, local: "attachments/a1.pdf", bytes: async () => BYTES }), signal: new AbortController().signal, progress });
    const doc = await access.open(SRC);
    const out = await doc.build([2, 4], "page", false);
    expect(out.blocks).toHaveLength(2);
    expect(out.figures).toHaveLength(2);
    expect(readFigureMeta(out.figures[0].svg)?.createdBy).toBe("agent");
    expect(readFigureMeta(out.figures[1].svg)?.from).toMatchObject({ kind: "pdf", path: "attachments/a1.pdf", page: 4 });
    const labels = progress.mock.calls.map((c) => c[0]);
    expect(labels).toContain("插入 PDF（1／2）第 2 頁：畫成圖片…");
    expect(labels).toContain("插入 PDF（2／2）第 4 頁：畫成圖片…");
    expect(labels[labels.length - 1]).toBeNull();
  });

  it("轉成文字用這一輪的 AI（參考文字層）；失敗、看不到圖時改用文字層並說明；出錯也清掉進度", async () => {
    const { pdf } = fakePdf([{ path: "attachments/a1.pdf", name: "講義.pdf", from: "attachment" }]);
    const transcribe = vi.fn().mockResolvedValueOnce("# 第一節\n\n內容").mockRejectedValueOnce(new NoVisionError());
    const progress = vi.fn();
    const access = agentPdfPages({ pdf, vfs: vfsOf({ path: SRC, local: "attachments/a1.pdf", bytes: async () => BYTES }), transcribe, signal: new AbortController().signal, progress });
    const doc = await access.open(SRC);
    const out = await doc.build([1, 2], "text", false);
    expect(transcribe.mock.calls[0][1]).toMatchObject({ name: "講義.pdf", page: 1, textLayer: expect.stringContaining("第 1 頁的文字層") });
    expect(out.blocks[0]).toContain("[📄 講義.pdf 第 1 頁](attachments/a1.pdf#page=1)");
    expect(out.blocks[0]).toContain("# 第一節");
    expect(out.blocks[1]).toContain("第 2 頁的文字層");
    expect(out.notes.join("\n")).toContain("看不到圖片");
    expect(progress).toHaveBeenLastCalledWith(null);
    progress.mockClear();
    const failing = await access.open(SRC);
    vi.mocked(pdf.pageText).mockRejectedValue(new Error("x"));
    const boom = vi.fn().mockRejectedValue(new DOMException("已停止", "AbortError"));
    const stopped = agentPdfPages({ pdf, vfs: vfsOf({ path: SRC, local: "attachments/a1.pdf", bytes: async () => BYTES }), transcribe: boom, signal: AbortSignal.abort(), progress });
    const d2 = await stopped.open(SRC);
    await expect(d2.build([1], "text", false)).rejects.toThrow();
    // 已經停止：一頁都不做、不送去轉寫
    expect(boom).not.toHaveBeenCalled();
    expect(progress).toHaveBeenLastCalledWith(null);
    await failing.close();
  });
});
