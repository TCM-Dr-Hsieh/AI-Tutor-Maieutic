// @vitest-environment jsdom
/**
 * PDF 講義與裁切的畫面（SPEC §11.5）：
 * - 白板的圖片視窗：HEIC 轉檔、✂ 裁切讀來源的整張要等一下；等待視窗關掉就是取消，
 *   晚到的結果不再開插入、裁切視窗（原本關掉之後結果到了視窗還是跳出來）。
 * - 圖案視窗：PDF 頁面的畫布就是整頁的大小。
 * - 插入 PDF：轉寫完時 AI 剛好開始用白板，做好的結果留著，再按「插入」直接放（原本畫面說不會重做，其實整個重做、再花一次 AI 的費用）。
 * 2026-11-24 另一個 AI 的複查：
 * - HEIC：關掉等待視窗就停止轉檔（讀檔時關掉的不送去轉檔）
 * - AI 正在使用白板時按「插入」「套用」：不放上去、視窗留著；影片截圖照影片那一行現在的位置放
 * - 來源暫時讀不到、在現有的圖上裁：記下的來源留著（只改圖說也不丟）
 * - 整理過的 PDF 頁：重新讀出時用同一個角度再整理一次
 * - PDF 讀取中關掉視窗：讀完不再開選頁視窗
 * 2026-11-24 第二輪複查：
 * - 寫進白板的那一刻再看一次鎖定（處理圖片、等 AI 微調的時候 AI 開始用白板）；照路徑重新找原圖（上面多了字、原圖刪掉了）
 * - AI 微調做完時白板被鎖住：結果不留、白板不變（使用者選的做法）
 * - 影片截圖、找原圖都跳過程式碼區塊；框選一塊時關掉視窗不跳出錯誤
 */
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

// pdf.js 在 jsdom 裡不能用：PDF 換成假的（兩頁）；gate 有值時等它才打開（測讀取中關掉視窗）；
// renderGate 有值時畫頁面要等它，等完時 PDF 已經關了就失敗（和 pdf.js 一樣）
const pdfMock = vi.hoisted(() => ({ gate: null as Promise<void> | null, renderGate: null as Promise<void> | null, closed: 0 }));
vi.mock("./pdfDoc", async (orig) => ({
  ...(await orig<typeof import("./pdfDoc")>()),
  openPdfDoc: vi.fn(async () => {
    if (pdfMock.gate) await pdfMock.gate;
    let closed = false;
    return {
      pages: 2,
      render: async (n: number) => {
        if (pdfMock.renderGate) await pdfMock.renderGate;
        if (closed) throw new Error("Transport destroyed");
        return { dataUrl: `data:image/jpeg;base64,${btoa(`PAGE${n}`)}`, width: 200, height: 280 };
      },
      close: async () => {
        closed = true;
        pdfMock.closed++;
      },
    };
  }),
  // 裁圖要畫布：換成固定的一塊
  cropDataUrl: vi.fn(async () => ({ dataUrl: "data:image/jpeg;base64,Q1VU", width: 50, height: 40 })),
}));
// 點陣圖的處理要畫布：照原樣回傳；rasterGate 有值時等它（測處理圖片的時候白板被鎖住）
const rasterMock = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock("../figure/browser", async (orig) => ({
  ...(await orig<typeof import("../figure/browser")>()),
  prepareRaster: vi.fn(async (src: string) => {
    if (rasterMock.gate) await rasterMock.gate;
    return { dataUrl: src, width: 100, height: 50, format: "png" };
  }),
  svgToPngDataUrl: vi.fn(async () => "data:image/png;base64,UkVG"),
}));
import ImageFlows, { type ImageFlowsHandle, type SourceImage } from "../components/ImageFlows";
import PdfFlows, { type PdfFlowsHandle } from "./PdfFlows";
import type { WhiteboardPdf } from "./boardPdf";
import { photoFigure } from "../figure/imageFigure";
import { canvasSizeOf } from "../figure/FigureEditor";
import { readFigureMeta } from "../figure/svgFile";
import { pageFigure } from "./pageFigure";
import { loadSourceImage } from "./sourceImage";
import { BoardController } from "../editor/board";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
// jsdom 沒有版面：CodeMirror 量尺寸用的 Range 方法補上空的（真的白板改內容後會量）
Range.prototype.getClientRects ??= () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function renderFlows(opts: {
  heic?: Promise<SourceImage>;
  heicFn?: (heic: Uint8Array, signal?: AbortSignal) => Promise<SourceImage>;
  source?: Promise<SourceImage | null>;
  locked?: () => boolean;
  /** 真的白板（測重新找原圖）；沒給時用假的 */
  realBoard?: BoardController;
  figureAi?: unknown;
}) {
  const figures: Record<string, string> = {
    "figures/img-a.svg": photoFigure(PNG, { width: 100, height: 50 }, { origin: "import", caption: "第 3 頁", from: { kind: "pdf", path: "documents/a.pdf", page: 3, box: [0.1, 0.1, 0.5, 0.5] }, createdBy: "student" }),
  };
  const ref = createRef<ImageFlowsHandle>();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const sourceImage = vi.fn((_from: unknown, _signal?: AbortSignal) => opts.source ?? Promise.resolve(null));
  // 假的白板：圖檔那一行照開視窗時的位置找得到
  const board = {
    insertBlock: vi.fn(),
    insertBlockAfterVideo: vi.fn(),
    replaceRange: vi.fn(),
    trackFigure: (path: string, range: { from: number; to: number }) => ({ path, range, alone: true }),
    figureRange: vi.fn((a: { range: { from: number } | null }) => ({ from: a.range?.from ?? 0, to: (a.range?.from ?? 0) + 10 })),
  };
  act(() =>
    root!.render(
      createElement(ImageFlows, {
        ref,
        board: () => (opts.realBoard ?? board) as never,
        getFigure: (p: string) => figures[p],
        addFigure: (p: string, svg: string) => void (figures[p] = svg),
        figureAi: (opts.figureAi ?? null) as never,
        subjectHint: "",
        heicToJpeg: opts.heicFn ?? (opts.heic ? () => opts.heic! : undefined),
        sourceImage,
        locked: opts.locked,
      }),
    ),
  );
  const dialog = (title: string) => [...document.querySelectorAll<HTMLElement>("[role=dialog]")].find((d) => d.getAttribute("aria-label") === title);
  const close = (title: string) => act(() => dialog(title)!.querySelector<HTMLButtonElement>("button[aria-label=關閉]")!.click());
  const press = (title: string, text: string) => act(() => [...dialog(title)!.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text)!.click());
  return { ref, dialog, close, press, sourceImage, board, figures };
}

const heicFile = () => new File([new Uint8Array([1, 2, 3])], "IMG_0001.HEIC", { type: "image/heic" });

describe("等待視窗關掉就是取消", () => {
  it("HEIC：轉檔中關掉等待視窗，轉好之後不開插入視窗", async () => {
    const d = deferred<SourceImage>();
    const f = renderFlows({ heic: d.promise });
    act(() => f.ref.current!.openFile(heicFile()));
    await flush();
    expect(f.dialog("🖼 插入圖片")?.textContent).toContain("HEIC");
    await f.close("🖼 插入圖片");
    d.resolve({ dataUrl: PNG, width: 40, height: 30 });
    await flush();
    expect(document.querySelectorAll("[role=dialog]")).toHaveLength(0);
  });

  it("HEIC：沒關的話照常開插入視窗（照片的名稱當圖說）", async () => {
    const d = deferred<SourceImage>();
    const f = renderFlows({ heic: d.promise });
    act(() => f.ref.current!.openFile(heicFile()));
    d.resolve({ dataUrl: PNG, width: 40, height: 30 });
    await flush();
    const dialogs = [...document.querySelectorAll("[role=dialog]")];
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0].textContent).not.toContain("轉成 JPEG");
    expect(document.querySelector<HTMLInputElement>("[role=dialog] .image-caption input")?.value).toBe("IMG_0001");
  });

  it("✂ 裁切：讀來源的整張時關掉等待視窗，讀好之後不開裁切視窗", async () => {
    const d = deferred<SourceImage | null>();
    const f = renderFlows({ source: d.promise });
    act(() => f.ref.current!.figureAction("crop", 0, 10, "figures/img-a.svg", "第 3 頁"));
    await flush();
    expect(f.sourceImage).toHaveBeenCalledWith(expect.objectContaining({ kind: "pdf", path: "documents/a.pdf", page: 3 }), expect.any(AbortSignal));
    expect(f.dialog("✂ 裁切圖片")?.textContent).toContain("讀取來源");
    await f.close("✂ 裁切圖片");
    d.resolve({ dataUrl: PNG, width: 1000, height: 1400 });
    await flush();
    expect(document.querySelectorAll("[role=dialog]")).toHaveLength(0);
  });

  it("✂ 裁切：沒關的話開來源的整張（可以放大範圍）；讀不到就在現有的圖上裁", async () => {
    const d = deferred<SourceImage | null>();
    const f = renderFlows({ source: d.promise });
    act(() => f.ref.current!.figureAction("crop", 0, 10, "figures/img-a.svg", "第 3 頁"));
    d.resolve({ dataUrl: PNG, width: 1000, height: 1400 });
    await flush();
    expect(f.dialog("✂ 裁切圖片")?.textContent).toContain("範圍可以放大");

    act(() => root?.unmount());
    document.body.innerHTML = "";
    const g = renderFlows({ source: Promise.resolve(null) });
    act(() => g.ref.current!.figureAction("crop", 0, 10, "figures/img-a.svg", "第 3 頁"));
    await flush();
    const crop = g.dialog("✂ 裁切圖片");
    expect(crop).toBeTruthy();
    expect(crop!.textContent).not.toContain("範圍可以放大");
    expect(crop!.textContent).not.toContain("讀取來源");
  });
});

describe("2026-11-24 複查：HEIC 關掉就停止轉檔", () => {
  it("轉檔中關掉等待視窗：送去轉檔的 signal 停止", async () => {
    const signals: AbortSignal[] = [];
    const f = renderFlows({ heicFn: (_b, signal) => (signals.push(signal!), new Promise<SourceImage>(() => undefined)) });
    act(() => f.ref.current!.openFile(heicFile()));
    await flush();
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);
    await f.close("🖼 插入圖片");
    expect(signals[0].aborted).toBe(true);
  });

  it("讀檔時就關掉：照片不送去轉檔", async () => {
    const convert = vi.fn(async () => ({ dataUrl: PNG, width: 40, height: 30 }));
    const f = renderFlows({ heicFn: convert });
    act(() => f.ref.current!.openFile(heicFile()));
    await f.close("🖼 插入圖片");
    await flush();
    expect(convert).not.toHaveBeenCalled();
    expect(document.querySelectorAll("[role=dialog]")).toHaveLength(0);
  });

  it("✂ 裁切讀來源時關掉：讀來源的 signal 也停止（整理過的頁要用 Python 重新整理）", async () => {
    const f = renderFlows({ source: new Promise<SourceImage | null>(() => undefined) });
    act(() => f.ref.current!.figureAction("crop", 0, 10, "figures/img-a.svg", "第 3 頁"));
    await flush();
    const signal = f.sourceImage.mock.calls[0][1]!;
    expect(signal.aborted).toBe(false);
    await f.close("✂ 裁切圖片");
    expect(signal.aborted).toBe(true);
  });
});

const SVG_FRAME = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"/>')}`;

describe("2026-11-24 複查：AI 正在使用白板時按「插入」「套用」", () => {
  it("影片截圖：視窗開著時 AI 開始用白板，按「插入」不放上去、視窗留著；AI 用完再按，照影片那一行放", async () => {
    const state = { locked: false };
    const f = renderFlows({ locked: () => state.locked });
    act(() => f.ref.current!.openSource({ dataUrl: SVG_FRAME, width: 160, height: 90 }, { kind: "video", path: "media/v.mp4", time: 12, name: "v.mp4" }, "影片截圖 0:12", 42));
    state.locked = true;
    await f.press("🖼 插入圖片", "插入");
    await flush();
    expect(f.board.insertBlockAfterVideo).not.toHaveBeenCalled();
    expect(f.board.insertBlock).not.toHaveBeenCalled();
    expect(f.dialog("🖼 插入圖片")!.textContent).toContain("AI 正在使用白板，白板沒有改變；等 AI 用完再按「插入」");
    expect(Object.keys(f.figures)).toHaveLength(1);

    state.locked = false;
    await f.press("🖼 插入圖片", "插入");
    await flush();
    expect(f.board.insertBlockAfterVideo).toHaveBeenCalledTimes(1);
    const [src, near, md] = f.board.insertBlockAfterVideo.mock.calls[0] as [string, number, string];
    expect([src, near]).toEqual(["media/v.mp4", 42]);
    expect(md).toMatch(/^!\[影片截圖 0:12\]\(figures\/img-[\w-]+\.svg\)$/);
    expect(f.dialog("🖼 插入圖片")).toBeUndefined();
  });

  it("✂ 裁切：AI 正在使用白板時按「套用」不換圖、視窗留著", async () => {
    const f = renderFlows({ source: Promise.resolve(null), locked: () => true });
    act(() => f.ref.current!.figureAction("crop", 0, 10, "figures/img-a.svg", "第 3 頁"));
    await flush();
    const input = f.dialog("✂ 裁切圖片")!.querySelector<HTMLInputElement>(".image-caption input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "改過的圖說");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await f.press("✂ 裁切圖片", "套用");
    await flush();
    expect(f.board.replaceRange).not.toHaveBeenCalled();
    expect(f.dialog("✂ 裁切圖片")!.textContent).toContain("等 AI 用完再按「套用」");
  });
});

describe("2026-11-24 第二輪複查：寫進白板的那一刻再看一次", () => {
  const boards: BoardController[] = [];
  afterEach(() => boards.splice(0).forEach((b) => b.destroy()));
  function realBoard(text: string) {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const b = new BoardController({ parent, initialText: text, checkpoints: [], handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => undefined });
    boards.push(b);
    return b;
  }
  const FIG_LINE = "![第 3 頁](figures/img-a.svg)";
  const setCaption = (f: ReturnType<typeof renderFlows>, title: string, text: string) => {
    const input = f.dialog(title)!.querySelector<HTMLInputElement>(".image-caption input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("插入：按下「插入」之後、處理圖片的時候 AI 開始用白板：不寫，視窗留著；AI 用完再按就放上去", async () => {
    const state = { locked: false };
    const f = renderFlows({ locked: () => state.locked });
    const gate = deferred<void>();
    rasterMock.gate = gate.promise;
    try {
      act(() => f.ref.current!.openSource({ dataUrl: PNG, width: 100, height: 50 }, { kind: "pdf", path: "documents/a.pdf", page: 1 }, "第 1 頁"));
      await f.press("🖼 插入圖片", "插入");
      state.locked = true; // 處理圖片的時候
      gate.resolve();
      await flush();
      expect(f.board.insertBlock).not.toHaveBeenCalled();
      expect(Object.keys(f.figures)).toHaveLength(1);
      expect(f.dialog("🖼 插入圖片")!.textContent).toContain("AI 正在使用白板，白板沒有改變；等 AI 用完再按「插入」");
      expect(f.dialog("🖼 插入圖片")!.textContent).not.toContain("插入失敗");
    } finally {
      rasterMock.gate = null;
    }
    state.locked = false;
    await f.press("🖼 插入圖片", "插入");
    await flush();
    expect(f.board.insertBlock).toHaveBeenCalledTimes(1);
  });

  it("套用：裁切視窗開著時原圖上面多了字：照原圖現在的位置換，新加的字留著", async () => {
    const b = realBoard(`前面\n\n${FIG_LINE}\n\n後面`);
    const f = renderFlows({ source: Promise.resolve(null), realBoard: b });
    const from = b.getText().indexOf(FIG_LINE);
    act(() => f.ref.current!.figureAction("crop", from, from + FIG_LINE.length, "figures/img-a.svg", "第 3 頁"));
    await flush();
    b.replaceRange(0, 0, "AI 新加的一段字\n\n", "agent");
    setCaption(f, "✂ 裁切圖片", "改過的圖說");
    await f.press("✂ 裁切圖片", "套用");
    await flush();
    expect(b.getText()).toMatch(/^AI 新加的一段字\n\n前面\n\n!\[改過的圖說\]\(figures\/img-[\w-]+\.svg\)\n\n後面$/);
    expect(b.getText()).not.toContain(FIG_LINE);
  });

  it("套用：原圖已經不在白板上：說明、白板不變", async () => {
    const b = realBoard(`前面\n\n${FIG_LINE}\n\n後面`);
    const f = renderFlows({ source: Promise.resolve(null), realBoard: b });
    const from = b.getText().indexOf(FIG_LINE);
    act(() => f.ref.current!.figureAction("crop", from, from + FIG_LINE.length, "figures/img-a.svg", "第 3 頁"));
    await flush();
    b.replaceRange(from, from + FIG_LINE.length, "（圖刪掉了）", "agent");
    const before = b.getText();
    setCaption(f, "✂ 裁切圖片", "改過的圖說");
    await f.press("✂ 裁切圖片", "套用");
    await flush();
    expect(b.getText()).toBe(before);
    expect(f.dialog("✂ 裁切圖片")!.textContent).toContain("這張圖已經不在白板上了");
  });

  it("同一張圖出現兩次：裁切第二處，等的時候兩處前面都加了字，套用時換的還是第二處（第三輪複查）", async () => {
    const b = realBoard(`${FIG_LINE}\n\n中間\n\n${FIG_LINE}\n\n後面`);
    const f = renderFlows({ source: Promise.resolve(null), realBoard: b });
    const second = b.getText().lastIndexOf(FIG_LINE);
    act(() => f.ref.current!.figureAction("crop", second, second + FIG_LINE.length, "figures/img-a.svg", "第 3 頁"));
    await flush();
    // 等的時候：最前面加了一段很長的字、中間也加了字（兩處都往後移，第二處原本的位置現在落在第一處附近）
    b.replaceRange(0, 0, "x".repeat(second) + "\n\n", "agent");
    const mid = b.getText().indexOf("中間");
    b.replaceRange(mid, mid, "AI 加的\n\n", "agent");
    setCaption(f, "✂ 裁切圖片", "第二處");
    await f.press("✂ 裁切圖片", "套用");
    await flush();
    const out = b.getText();
    expect(out.indexOf(FIG_LINE)).toBeGreaterThan(-1); // 第一處沒動
    expect(out).toMatch(/中間\n\n!\[第二處\]\(figures\/img-[\w-]+\.svg\)\n\n後面$/);
  });

  it("同一張圖出現兩次、要換的那一行被刪掉了：不猜另一處，說明不在白板上", async () => {
    const b = realBoard(`${FIG_LINE}\n\n中間\n\n${FIG_LINE}`);
    const f = renderFlows({ source: Promise.resolve(null), realBoard: b });
    const second = b.getText().lastIndexOf(FIG_LINE);
    act(() => f.ref.current!.figureAction("crop", second, second + FIG_LINE.length, "figures/img-a.svg", "第 3 頁"));
    await flush();
    b.replaceRange(second, second + FIG_LINE.length, "（刪掉了）", "agent");
    b.replaceRange(0, 0, `${FIG_LINE}\n\n`, "agent"); // 前面又多了一處同一張圖
    const before = b.getText();
    setCaption(f, "✂ 裁切圖片", "改過");
    await f.press("✂ 裁切圖片", "套用");
    await flush();
    expect(b.getText()).toBe(before);
    expect(f.dialog("✂ 裁切圖片")!.textContent).toContain("這張圖已經不在白板上了");
  });

  /** 這一段文字（第一次出現）在白板上的範圍 */
  const span = (b: BoardController, text: string, at = b.getText().indexOf(text)) => ({ from: at, to: at + text.length });

  it("跟著修改移動的位置：前面加字往後移、剛好插在開頭也跟到後面、接在結尾不算；白板上只有一處時，那一行搬走了也找得到", () => {
    const b = realBoard(`前面\n\n${FIG_LINE}`);
    const at = b.getText().indexOf(FIG_LINE);
    const t = b.trackFigure("figures/img-a.svg", span(b, FIG_LINE));
    expect(t.alone).toBe(true);
    b.replaceRange(0, 0, "12345", "agent");
    expect(t.range).toEqual({ from: at + 5, to: at + 5 + FIG_LINE.length });
    b.replaceRange(t.range!.from, t.range!.from, "插在這裡\n\n", "agent");
    b.replaceRange(t.range!.to, t.range!.to, "\n\n接在後面", "agent");
    expect(b.getText().slice(t.range!.from, t.range!.to)).toBe(FIG_LINE);
    expect(b.figureRange(t)).toEqual(t.range);
    // 搬到最前面（刪掉再加回去）：記下的位置找不到了；開視窗時只有這一處、現在也只有一處，照樣找得到
    const text = b.getText();
    b.replaceRange(t.range!.from, t.range!.to, "", "agent");
    expect(t.range).toBeNull();
    b.replaceRange(0, 0, `${FIG_LINE}\n\n`, "agent");
    expect(t.range).toBeNull(); // 找不到之後不再移動
    expect(text).not.toBe(b.getText());
    expect(b.figureRange(t)).toEqual({ from: 0, to: FIG_LINE.length });
  });

  it("找原圖跳過程式碼區塊：程式碼區塊裡同一張圖的範例離得比較近，也換真正的那一行", async () => {
    const b = realBoard(`${FIG_LINE}\n\n說明\n\n\`\`\`md\n${FIG_LINE}\n\`\`\``);
    expect(b.figureRange(b.trackFigure("figures/img-a.svg", span(b, FIG_LINE, b.getText().lastIndexOf(FIG_LINE))))).toEqual({ from: 0, to: FIG_LINE.length });
    const only = realBoard(`\`\`\`\n${FIG_LINE}\n\`\`\``);
    expect(only.figureRange(only.trackFigure("figures/img-a.svg", span(only, FIG_LINE)))).toBeNull();
  });

  const line = (cap: string) => `![${cap}](figures/img-a.svg)`;

  it("有縮排的圖：刪掉「![乙]」到行尾的換行、留下前面的空白，不換到接上來的丙（第五輪複查）", async () => {
    const b = realBoard(`${line("甲")}\n  ${line("乙")}\n${line("丙")}`);
    const f = renderFlows({ source: Promise.resolve(null), realBoard: b });
    const lineFrom = b.getText().indexOf(`  ${line("乙")}`);
    const lineTo = lineFrom + 2 + line("乙").length;
    // 白板預覽給的是整行的範圍（含縮排）
    act(() => f.ref.current!.figureAction("crop", lineFrom, lineTo, "figures/img-a.svg", "乙"));
    await flush();
    b.replaceRange(lineFrom + 2, lineTo + 1, "", "agent");
    const before = b.getText();
    expect(before).toBe(`${line("甲")}\n  ${line("丙")}`);
    setCaption(f, "✂ 裁切圖片", "乙改過");
    await f.press("✂ 裁切圖片", "套用");
    await flush();
    expect(b.getText()).toBe(before);
    expect(f.dialog("✂ 裁切圖片")!.textContent).toContain("這張圖已經不在白板上了");
  });

  it("有縮排、行尾有空白的圖：視窗開著時改了圖說（頭尾的字都在），照樣換那一行；刪掉最後一個字就算找不到（第五輪複查）", () => {
    const b = realBoard(`${line("甲")}\n  ${line("乙")}  \n${line("丙")}`);
    const lineFrom = b.getText().indexOf(`  ${line("乙")}`);
    const t = b.trackFigure("figures/img-a.svg", { from: lineFrom, to: lineFrom + 4 + line("乙").length });
    expect(t.range).toEqual(span(b, line("乙")));
    const cap = b.getText().indexOf("乙");
    b.replaceRange(cap, cap + 1, "乙二", "agent");
    expect(b.figureRange(t)).toEqual({ from: lineFrom, to: lineFrom + 4 + line("乙二").length });
    // 從圖說刪到下一行的「![」：乙的「)」不見了，接上來的是丙的圖
    const end = b.getText().indexOf(line("丙"));
    b.replaceRange(cap, end + 2, "", "agent");
    expect(b.getText()).toBe(`${line("甲")}\n  ![丙](figures/img-a.svg)`);
    expect(t.range).toBeNull();
    expect(b.figureRange(t)).toBeNull();
  });

  it("連續三行用同一張圖、裁切乙的時候乙整行連換行被刪掉：不換到丙，說明不在白板上（第四輪複查）", async () => {
    const b = realBoard(`${line("甲")}\n${line("乙")}\n${line("丙")}`);
    const f = renderFlows({ source: Promise.resolve(null), realBoard: b });
    const from = b.getText().indexOf(line("乙"));
    act(() => f.ref.current!.figureAction("crop", from, from + line("乙").length, "figures/img-a.svg", "乙"));
    await flush();
    b.replaceRange(from, from + line("乙").length + 1, "", "agent"); // 乙整行和行尾的換行
    const before = b.getText();
    expect(before).toBe(`${line("甲")}\n${line("丙")}`);
    setCaption(f, "✂ 裁切圖片", "乙改過");
    await f.press("✂ 裁切圖片", "套用");
    await flush();
    expect(b.getText()).toBe(before);
    expect(f.dialog("✂ 裁切圖片")!.textContent).toContain("這張圖已經不在白板上了");
  });

  it("圖那一行被拆成兩行（頭和尾不在同一行）：就算第一行剛好又是一張圖，也不算原本那一行（第五輪複查）", () => {
    const b = realBoard(`${line("甲")}\n${line("乙")}`);
    const t = b.trackFigure("figures/img-a.svg", span(b, line("乙")));
    const cut = b.getText().indexOf("乙") + 1;
    b.replaceRange(cut, cut, "](figures/img-a.svg)\n", "agent");
    expect(b.getText()).toBe(`${line("甲")}\n${line("乙")}\n](figures/img-a.svg)`);
    expect(t.range).not.toBeNull();
    expect(b.figureRange(t)).toBeNull();
  });

  it("前一行的開頭接上這一行的結尾（這一行的第一個字被刪掉）：接出來的雖然是一張圖，也不算原本那一行（第五輪複查）", () => {
    const b = realBoard(`${line("甲")}\n${line("乙")}\n${line("丙")}`);
    const t = b.trackFigure("figures/img-a.svg", span(b, line("乙")));
    b.replaceRange(2, b.getText().indexOf(line("乙")) + 2, "", "agent"); // 從甲的「![」後面刪到乙的「![」後面
    expect(b.getText()).toBe(`${line("乙")}\n${line("丙")}`);
    expect(t.range).toBeNull();
    expect(b.figureRange(t)).toBeNull();
  });

  it("兩處用同一張圖、刪掉要換的那一行（連前面的換行）：只剩一處也不猜，因為開視窗時就有兩處（第四輪複查）", () => {
    const b = realBoard(`${line("甲")}\n\n${line("乙")}`);
    const from = b.getText().indexOf(line("乙"));
    const t = b.trackFigure("figures/img-a.svg", span(b, line("乙"), from));
    expect(t.alone).toBe(false);
    b.replaceRange(line("甲").length, b.getText().length, "", "agent"); // 原本位置會落到甲那一行的結尾
    expect(t.range).toBeNull();
    expect(b.figureRange(t)).toBeNull();
    // 對照：開視窗時只有一處的話，那一行刪掉後照樣用剩下的那一處
    const c = realBoard(`前面\n\n${line("乙")}`);
    const u = c.trackFigure("figures/img-a.svg", span(c, line("乙")));
    c.replaceRange(0, c.getText().length, `${line("乙")}\n\n後面`, "agent");
    expect(u.range).toBeNull();
    expect(c.figureRange(u)).toEqual({ from: 0, to: line("乙").length });
  });

  it("圖那一行前面的一行連換行刪掉、或在那一行開頭前插入：位置還在，照樣換那一行", () => {
    const b = realBoard(`前面\n${line("乙")}\n${line("丙")}`);
    const t = b.trackFigure("figures/img-a.svg", span(b, line("乙")));
    b.replaceRange(0, "前面\n".length, "", "agent");
    expect(t.range).toEqual({ from: 0, to: line("乙").length });
    expect(b.figureRange(t)).toEqual({ from: 0, to: line("乙").length });
  });

  function refineAi() {
    const gen = deferred<{ dataUrl: string; width: number; height: number }>();
    const ai = { canGenerate: true, refineFromImage: vi.fn(async () => "改好的描述"), generate: vi.fn(() => gen.promise), refinePrompt: vi.fn(), relabel: vi.fn() };
    return { ai, gen };
  }
  const startRefine = async (f: ReturnType<typeof renderFlows>) => {
    act(() => f.ref.current!.figureAction("refine", 0, 10, "figures/img-a.svg", "第 3 頁"));
    await flush();
    const ta = f.dialog("🪄 AI 微調")!.querySelector("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "背景改成白色");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await f.press("🪄 AI 微調", "開始微調");
  };

  it("AI 微調做完時白板被鎖住：結果不留、白板不變，說明等 AI 用完再按（2026-11-24 選的做法）", async () => {
    const state = { locked: false };
    const { ai, gen } = refineAi();
    const f = renderFlows({ locked: () => state.locked, figureAi: ai });
    await startRefine(f);
    await flush();
    expect(ai.generate).toHaveBeenCalledTimes(1);
    state.locked = true; // 等 AI 產圖的時候
    gen.resolve({ dataUrl: PNG, width: 100, height: 50 });
    await flush();
    expect(f.board.replaceRange).not.toHaveBeenCalled();
    expect(Object.keys(f.figures)).toHaveLength(1);
    const text = f.dialog("🪄 AI 微調")!.textContent!;
    expect(text).toContain("AI 正在使用白板，白板沒有改變；等 AI 用完再按「開始微調」");
    expect(text).not.toContain("AI 微調失敗");
  });

  it("AI 微調：按下時白板就鎖住，什麼都不送出", async () => {
    const { ai } = refineAi();
    const f = renderFlows({ locked: () => true, figureAi: ai });
    // 視窗是白板沒鎖住時開的：figureAction 本身不看鎖定（白板元件按下按鈕時才看）
    await startRefine(f);
    await flush();
    expect(ai.refineFromImage).not.toHaveBeenCalled();
    expect(ai.generate).not.toHaveBeenCalled();
    expect(f.dialog("🪄 AI 微調")!.textContent).toContain("等 AI 用完再按「開始微調」");
  });
});

describe("2026-11-24 複查：影片截圖照影片那一行現在的位置放", () => {
  /** 測完就關掉（jsdom 沒有版面：CodeMirror 之後量尺寸會出錯） */
  const boards: BoardController[] = [];
  afterEach(() => boards.splice(0).forEach((b) => b.destroy()));
  function board(text: string) {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const b = new BoardController({ parent, initialText: text, checkpoints: [], handlers: { resolveAsset: () => undefined, edit: () => undefined }, onChange: () => undefined });
    boards.push(b);
    return b;
  }
  const FIG = "![影片截圖 0:12](figures/img-x.svg)";

  it("截圖之後 AI 在影片上面加了字：還是放在影片那一行下面", () => {
    const b = board("標題\n\n![實驗](media/v.mp4)\n\n結尾");
    const near = b.getText().indexOf(")") + 1; // 截圖時影片那一行的結尾
    b.replaceRange(0, 0, "AI 加的一段很長的說明\n\n", "agent");
    b.insertBlockAfterVideo("media/v.mp4", near, FIG, "figure");
    expect(b.getText()).toBe(`AI 加的一段很長的說明\n\n標題\n\n![實驗](media/v.mp4)\n\n${FIG}\n\n\n結尾`);
  });

  it("同一支影片有好幾行：放在離截圖時的位置最近的那一行；那一行刪掉了就照游標放", () => {
    const text = "![一](media/v.mp4)\n\n![別支](media/w.mp4)\n\n![二](media/v.mp4#t=5)";
    const b = board(text);
    const second = text.length;
    b.insertBlockAfterVideo("media/v.mp4", second, FIG, "figure");
    expect(b.getText()).toBe(`${text}\n\n${FIG}\n`);

    const c = board("第一行\n\n第二行");
    c.insertBlockAfterVideo("media/v.mp4", 3, FIG, "figure");
    expect(c.getText()).toContain(FIG);
    expect(c.getText().startsWith(FIG)).toBe(false);
  });

  it("原本的影片刪掉了、程式碼區塊裡有同一支的範例：不插進程式碼區塊，照游標放（第二輪複查）", () => {
    const text = "說明\n\n```md\n![範例](media/v.mp4)\n```\n\n結尾";
    const b = board(text);
    b.insertBlockAfterVideo("media/v.mp4", text.indexOf("```md") + 20, FIG, "figure");
    const out = b.getText();
    const fence = out.slice(out.indexOf("```md"), out.lastIndexOf("```") + 3);
    expect(fence).toBe("```md\n![範例](media/v.mp4)\n```");
    expect(out).toContain(FIG);
  });
});

describe("2026-11-24 複查：來源暫時讀不到時，記下的來源留著", () => {
  it("只改圖說：新的圖檔照樣記著來源與範圍（檔案恢復後還能從原圖重裁）", async () => {
    const f = renderFlows({ source: Promise.resolve(null) });
    act(() => f.ref.current!.figureAction("crop", 0, 10, "figures/img-a.svg", "第 3 頁"));
    await flush();
    const input = f.dialog("✂ 裁切圖片")!.querySelector<HTMLInputElement>(".image-caption input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "改過的圖說");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await f.press("✂ 裁切圖片", "套用");
    await flush();
    expect(f.board.replaceRange).toHaveBeenCalledTimes(1);
    const added = Object.keys(f.figures).find((k) => k !== "figures/img-a.svg")!;
    const meta = readFigureMeta(f.figures[added])!;
    expect(meta.caption).toBe("改過的圖說");
    expect(meta.from).toEqual({ kind: "pdf", path: "documents/a.pdf", page: 3, box: [0.1, 0.1, 0.5, 0.5] });
  });
});

describe("2026-11-24 複查：整理過的 PDF 頁，重新讀出時用同一個角度再整理", () => {
  const from = { kind: "pdf" as const, path: "documents/a.pdf", page: 2, box: [0.1, 0.1, 0.5, 0.5] as [number, number, number, number] };

  it("記著角度：畫出那一頁、照同一個角度整理；沒有整理過的照原頁", async () => {
    const cleanScan = vi.fn(async (_b: Uint8Array, _a: number) => ({ dataUrl: "data:image/jpeg;base64,Q0xFQU4=", width: 200, height: 280 }));
    const pdfBytes = async () => new Uint8Array([37, 80, 68, 70]);
    const ac = new AbortController();
    const img = await loadSourceImage({ ...from, clean: { angle: 1.25 } }, { pdfBytes, cleanScan }, ac.signal);
    expect(img?.dataUrl).toBe("data:image/jpeg;base64,Q0xFQU4=");
    const [bytes, angle, signal] = cleanScan.mock.calls[0] as unknown as [Uint8Array, number, AbortSignal];
    expect([String.fromCharCode(...bytes), angle, signal]).toEqual(["PAGE2", 1.25, ac.signal]);
    const raw = await loadSourceImage(from, { pdfBytes, cleanScan });
    expect(raw?.dataUrl).toBe(`data:image/jpeg;base64,${btoa("PAGE2")}`);
    expect(cleanScan).toHaveBeenCalledTimes(1);
  });

  it("整理過的頁，現在不能用 Python、或記的角度不合理：讀不到（不拿沒整理的原頁代替，範圍會對不上）", async () => {
    const pdfBytes = vi.fn(async () => new Uint8Array([37, 80, 68, 70]));
    expect(await loadSourceImage({ ...from, clean: { angle: 1.25 } }, { pdfBytes })).toBeNull();
    expect(await loadSourceImage({ ...from, clean: { angle: 30 } }, { pdfBytes, cleanScan: vi.fn() })).toBeNull();
    expect(pdfBytes).not.toHaveBeenCalled();
  });
});

describe("2026-11-24 複查：PDF 讀取中關掉視窗", () => {
  function renderPdf(sources: WhiteboardPdf["sources"], importFile?: WhiteboardPdf["importFile"]) {
    const pdf: WhiteboardPdf = {
      sources,
      importFile: importFile ?? (async () => ({ path: "documents/a.pdf", name: "講義.pdf", pages: 2, from: "document" })),
      bytes: async () => new Uint8Array([37, 80, 68, 70]),
      pageText: async () => null,
    };
    const ref = createRef<PdfFlowsHandle>();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(PdfFlows, { ref, board: () => ({ insertBlock: vi.fn() }) as never, pdf, addFigure: vi.fn(), figureAi: null, openRegion: vi.fn(), locked: () => false })));
    return ref;
  }
  const closeDialog = () => act(() => document.querySelector<HTMLButtonElement>("[role=dialog] button[aria-label=關閉]")!.click());

  it("從清單選了一份、還在打開時關掉：打開後不跳出選頁視窗，剛打開的 PDF 關掉", async () => {
    const gate = deferred<void>();
    pdfMock.gate = gate.promise;
    pdfMock.closed = 0;
    try {
      const ref = renderPdf(async () => [{ path: "documents/a.pdf", name: "講義.pdf", pages: 2, from: "document" }]);
      act(() => ref.current!.openPicker());
      await flush();
      act(() => document.querySelector<HTMLButtonElement>(".pdf-source-list button.chip")!.click());
      await flush();
      await closeDialog();
      gate.resolve();
      await flush();
      await flush();
      expect(document.querySelectorAll("[role=dialog]")).toHaveLength(0);
      expect(pdfMock.closed).toBe(1);
    } finally {
      pdfMock.gate = null;
    }
  });

  it("點連結打開 PDF、還在讀的時候關掉白板：讀完後把剛打開的 PDF 關掉", async () => {
    const gate = deferred<void>();
    pdfMock.gate = gate.promise;
    pdfMock.closed = 0;
    try {
      const ref = renderPdf(async () => []);
      act(() => ref.current!.openPage("documents/a.pdf", 1));
      await flush();
      act(() => root?.unmount());
      root = null;
      gate.resolve();
      await flush();
      await flush();
      expect(pdfMock.closed).toBe(1);
    } finally {
      pdfMock.gate = null;
    }
  });

  it("按「✂ 框選一塊」、頁面還在畫的時候關掉視窗：不跳出「畫不出來」，也不開裁切視窗（第二輪複查）", async () => {
    const openRegion = vi.fn();
    const pdf: WhiteboardPdf = {
      sources: async () => [],
      importFile: async () => ({ path: "documents/a.pdf", name: "講義.pdf", pages: 2, from: "document" }),
      bytes: async () => new Uint8Array([37, 80, 68, 70]),
      pageText: async () => null,
    };
    const ref = createRef<PdfFlowsHandle>();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(PdfFlows, { ref, board: () => ({ insertBlock: vi.fn() }) as never, pdf, addFigure: vi.fn(), figureAi: null, openRegion, locked: () => false })));
    act(() => ref.current!.openFile(new File([new Uint8Array([1])], "講義.pdf", { type: "application/pdf" })));
    for (let i = 0; i < 5; i++) await flush();
    act(() => document.querySelectorAll<HTMLInputElement>(".pdf-thumb input")[1].click()); // 只勾第 1 頁
    const gate = deferred<void>();
    pdfMock.renderGate = gate.promise;
    try {
      act(() => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent?.trim() === "✂ 框選一塊")!.click());
      await flush();
      await closeDialog();
      gate.resolve();
      for (let i = 0; i < 3; i++) await flush();
      expect(document.querySelectorAll("[role=dialog]")).toHaveLength(0);
      expect(openRegion).not.toHaveBeenCalled();
    } finally {
      pdfMock.renderGate = null;
    }
  });

  it("從電腦選的 PDF 還在存的時候關掉：存好之後不跳出選頁視窗", async () => {
    const saved = deferred<{ path: string; name: string; pages: number; from: "document" }>();
    const ref = renderPdf(async () => [], () => saved.promise);
    act(() => ref.current!.openFile(new File([new Uint8Array([1])], "講義.pdf", { type: "application/pdf" })));
    await flush();
    expect(document.querySelectorAll("[role=dialog]")).toHaveLength(1);
    await closeDialog();
    saved.resolve({ path: "documents/a.pdf", name: "講義.pdf", pages: 2, from: "document" });
    for (let i = 0; i < 4; i++) await flush();
    expect(document.querySelectorAll("[role=dialog]")).toHaveLength(0);
  });
});

describe("2026-11-24 複查：整理過的頁，記下拉直的角度", () => {
  it("頁面＋轉成文字：頁面的圖、裁下來的圖都記著 clean（範圍是相對於整理過的頁）；沒整理的頁不記", async () => {
    const added: Array<{ path: string; svg: string }> = [];
    const cleanScan = vi.fn(async () => ({ dataUrl: "data:image/jpeg;base64,Q0xFQU4=", width: 200, height: 280, angle: 1.25 }));
    const pdf: WhiteboardPdf = {
      sources: async () => [],
      importFile: async () => ({ path: "documents/a.pdf", name: "講義.pdf", pages: 2, from: "document", blankPages: [1] }),
      bytes: async () => new Uint8Array([37, 80, 68, 70]),
      pageText: async () => null,
      tasks: () => ({ cleanScan, pdfPage: async () => ({ tables: [], images: [] }), heicToJpeg: vi.fn() }),
    };
    const transcribe = vi.fn(async () => "文字\n[[圖 x=0.1 y=0.2 w=0.5 h=0.3 | 細胞]]");
    const board = { insertBlock: vi.fn() };
    const ref = createRef<PdfFlowsHandle>();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        createElement(PdfFlows, {
          ref,
          board: () => board as never,
          pdf,
          addFigure: (path: string, svg: string) => void added.push({ path, svg }),
          figureAi: { canGenerate: false, transcribe } as never,
          openRegion: vi.fn(),
          locked: () => false,
        }),
      ),
    );
    act(() => ref.current!.openFile(new File([new Uint8Array([1])], "講義.pdf", { type: "application/pdf" })));
    for (let i = 0; i < 5; i++) await flush();
    const label = (text: string) => [...document.querySelectorAll<HTMLLabelElement>("[role=dialog] label")].find((l) => l.textContent?.includes(text))!.querySelector("input")!;
    act(() => label("頁面＋轉成文字").click());
    act(() => label("整理掃描頁").click());
    act(() => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => /插入 2 頁/.test(b.textContent ?? ""))!.click());
    for (let i = 0; i < 8; i++) await flush();
    expect(cleanScan).toHaveBeenCalledTimes(1); // 只有沒有文字層的第 1 頁
    expect(board.insertBlock).toHaveBeenCalledTimes(1);
    const metas = added.map((f) => readFigureMeta(f.svg)!);
    const page1 = metas.filter((m) => m.from?.page === 1);
    const page2 = metas.filter((m) => m.from?.page === 2);
    expect(page1.map((m) => m.origin).sort()).toEqual(["import", "page"]);
    for (const m of page1) expect(m.from?.clean).toEqual({ angle: 1.25 });
    expect(page1.find((m) => m.origin === "import")!.from?.box).toEqual([0.1, 0.2, 0.5, 0.3]);
    expect(page2.length).toBeGreaterThan(0);
    for (const m of page2) expect(m.from?.clean).toBeUndefined();
  });
});

describe("圖案視窗：PDF 頁面的畫布", () => {
  const meta = (width: number, height: number) => readFigureMeta(pageFigure({ href: PNG, width, height }, { caption: "p", from: { kind: "pdf", path: "documents/a.pdf", page: 1 }, createdBy: "student" }));
  it("畫布就是整頁的大小：一般的頁、很扁的頁（短邊不到 200 也不拉高，筆跡才不會和頁面錯開）", () => {
    expect(canvasSizeOf(meta(1414, 2000))).toEqual({ width: 1414, height: 2000 });
    expect(canvasSizeOf(meta(2000, 150))).toEqual({ width: 2000, height: 150 });
  });
  it("圖檔記的大小不合理時：太大的限制在 2000，不是數字的用預設", () => {
    expect(canvasSizeOf(meta(5000, 3000))).toEqual({ width: 2000, height: 2000 });
    const m = meta(100, 100)!;
    expect(canvasSizeOf({ ...m, image: { width: Number.NaN, height: -1 } })).toEqual({ width: 860, height: 560 });
  });
});

describe("插入 PDF：AI 剛開始用白板時，做好的結果留著", () => {
  function renderPdf() {
    const state = { locked: false };
    const board = { insertBlock: vi.fn() };
    const transcribe = vi.fn(async (_img: string, ctx: { page: number }) => {
      // 轉寫的時候 AI 開始用白板
      state.locked = true;
      return `第 ${ctx.page} 頁轉好的文字`;
    });
    const pdf: WhiteboardPdf = {
      sources: async () => [],
      importFile: async () => ({ path: "documents/a.pdf", name: "講義.pdf", pages: 2, from: "document" }),
      bytes: async () => new Uint8Array([37, 80, 68, 70]),
      pageText: async () => null,
    };
    const ref = createRef<PdfFlowsHandle>();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        createElement(PdfFlows, {
          ref,
          board: () => board as never,
          pdf,
          addFigure: vi.fn(),
          figureAi: { canGenerate: false, transcribe } as never,
          openRegion: vi.fn(),
          locked: () => state.locked,
        }),
      ),
    );
    const button = (re: RegExp) => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => re.test(b.textContent ?? ""));
    const radio = (title: string) => [...document.querySelectorAll<HTMLLabelElement>(".pdf-modes label")].find((l) => l.textContent?.includes(title))!.querySelector("input")!;
    const pageBox = (n: number) => document.querySelectorAll<HTMLInputElement>(".pdf-thumb input")[n - 1];
    const error = () => document.querySelector("[role=dialog] .modal-body")?.textContent ?? "";
    return { state, board, transcribe, ref, button, radio, pageBox, error };
  }
  const settle = async () => {
    for (let i = 0; i < 5; i++) await flush();
  };

  it("再按「插入」直接放上做好的，不重新轉寫；改了頁或方式就重新做", async () => {
    const f = renderPdf();
    act(() => f.ref.current!.openFile(new File([new Uint8Array([1])], "講義.pdf", { type: "application/pdf" })));
    await settle();
    act(() => f.radio("只轉成文字").click());
    act(() => f.button(/插入 2 頁/)!.click());
    await settle();
    expect(f.transcribe).toHaveBeenCalledTimes(2);
    expect(f.board.insertBlock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("AI 剛開始使用白板");

    // AI 用完了：再按一次，直接放上剛才做好的
    f.state.locked = false;
    act(() => f.button(/插入 2 頁/)!.click());
    await settle();
    expect(f.transcribe).toHaveBeenCalledTimes(2);
    expect(f.board.insertBlock).toHaveBeenCalledTimes(1);
    const text = f.board.insertBlock.mock.calls[0][0] as string;
    expect(text).toContain("第 1 頁轉好的文字");
    expect(text).toContain("第 2 頁轉好的文字");
    expect(text).toContain("[📄 講義.pdf 第 2 頁](documents/a.pdf#page=2)");
    expect(document.querySelectorAll("[role=dialog]")).toHaveLength(0);
  });

  it("留著的結果只給同樣的選擇：少勾一頁就重新轉寫", async () => {
    const f = renderPdf();
    act(() => f.ref.current!.openFile(new File([new Uint8Array([1])], "講義.pdf", { type: "application/pdf" })));
    await settle();
    act(() => f.radio("只轉成文字").click());
    act(() => f.button(/插入 2 頁/)!.click());
    await settle();
    expect(f.transcribe).toHaveBeenCalledTimes(2);
    f.state.locked = false;
    act(() => f.pageBox(2).click());
    act(() => f.button(/插入 1 頁/)!.click());
    await settle();
    expect(f.transcribe).toHaveBeenCalledTimes(3);
    // 轉寫時 AI 又開始用白板：這次也留著，沒有放上去
    expect(f.board.insertBlock).not.toHaveBeenCalled();
  });
});
