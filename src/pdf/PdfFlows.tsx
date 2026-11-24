/**
 * 白板的「📄 插入 PDF」（SPEC §11.5）：選一份 PDF（插入過的、對話附件裡的、電腦裡的）、勾選頁面、選放進白板的方式：
 *
 * - 頁面圖片：每頁一張圖（可以在上面手寫；✂ 裁切）
 * - 頁面＋文字：頁面圖片下面接著轉好的文字
 * - 只有文字：轉成可以編輯的 Markdown（AI 轉寫；有文字層時一起給 AI 參考；沒有 AI 時用文字層）
 * - 原檔連結：只放一個連到原檔的連結
 *
 * 也可以只框選一頁裡的一塊（交給圖片的裁切視窗）。白板上「📄 講義.pdf 第 3 頁」的連結點了打開原頁（openPage）。
 * 全部做完才一次放上白板（一個復原步驟）；中途取消就什麼都不放。
 */
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import Modal from "../components/Modal";
import type { SourceImage } from "../components/ImageFlows";
import type { BoardController } from "../editor/board";
import type { FigureAi } from "../figure/FigureEditor";
import { photoFigure } from "../figure/imageFigure";
import { figureMarkdown, newFigurePath, type FigureFrom } from "../figure/svgFile";
import type { WhiteboardPdf } from "./boardPdf";
import { pdfHref, type PdfSource } from "./documents";
import { pageCaption, pageFigure } from "./pageFigure";
import { cropDataUrl, openPdfDoc, PAGE_MAX_SIDE, THUMB_MAX_SIDE, type PageImage, type PdfDoc } from "./pdfDoc";
import { NoVisionError, parseTranscript, snapToImage, usableTextLayer } from "./transcribe";
import { markdownTable } from "../python/table";
import type { PdfPageInfo } from "../python/appTasks";

export interface PdfFlowsHandle {
  /** 工具列的「📄 插入 PDF」：先選哪一份 */
  openPicker(): void;
  /** 電腦裡的 PDF（選檔、拖曳、貼上）：存進 documents/ 再選頁 */
  openFile(file: File): void;
  /** 打開某一份的某一頁看（白板上的「📄 第 3 頁」連結） */
  openPage(path: string, page: number): void;
}

export interface PdfFlowsProps {
  board(): BoardController | null;
  pdf: WhiteboardPdf;
  addFigure(path: string, svg: string): void;
  figureAi: FigureAi | null;
  /** 框選一頁裡的一塊：交給圖片的裁切視窗（記下來源與範圍） */
  openRegion(img: SourceImage, from: FigureFrom, caption: string): void;
  /** 白板鎖住（AI 正在使用）時不能插入 */
  locked(): boolean;
}

export type PdfMode = "page" | "page-text" | "text" | "link";

const MODE_LABEL: Record<PdfMode, { title: string; note: string }> = {
  page: { title: "頁面圖片", note: "每頁一張圖，可以在上面手寫（按圖上的 ✎ 編輯圖）、✂ 裁切。" },
  "page-text": { title: "頁面＋轉成文字", note: "頁面圖片下面接著轉好的文字（方便對照、修改）。" },
  text: { title: "只轉成文字", note: "轉成可以編輯的文字（公式、表格照原樣），頁面裡的圖裁下來放在對應的位置。" },
  link: { title: "只放原檔連結", note: "白板上放一個連到這份 PDF 的連結，點了可以打開看。" },
};

/** 一次選太多頁時提醒（白板很長、檔案變大） */
export const MANY_PAGES = 20;

type Picker = { kind: "picker"; sources: PdfSource[] | "loading" };
type Pages = {
  kind: "pages";
  src: PdfSource;
  doc: PdfDoc;
  thumbs: Array<string | null>;
  selected: number[];
  mode: PdfMode;
  /** 整理掃描頁（拉直、背景變白；只有沒有文字層的頁，要 Python） */
  clean: boolean;
  /** 正在放上白板：第幾頁、共幾頁、在做什麼 */
  running?: { done: number; total: number; label: string };
  error?: string;
};
type Viewer = { kind: "viewer"; src: { path: string; name: string }; doc: PdfDoc; page: number; image?: PageImage; error?: string };
type State = Picker | Pages | Viewer | null;

const PdfFlows = forwardRef<PdfFlowsHandle, PdfFlowsProps>(function PdfFlows(p, ref) {
  const [state, setState] = useState<State>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const propsRef = useRef(p);
  propsRef.current = p;
  const abort = useRef<AbortController | null>(null);
  /** 目前打開的 PDF（畫縮圖時看它：視窗關了、換了一份就停；React 的 state 要等重新渲染才更新，不能用） */
  const docRef = useRef<PdfDoc | null>(null);
  /**
   * 做好了、但 AI 剛好開始用白板而沒有放上去的結果：同一份、同樣的頁和方式再按「插入」就直接放（不重新轉寫、不再花 AI 的費用）。
   * 關掉視窗就丟掉
   */
  const readyRef = useRef<{ doc: PdfDoc; key: string; figures: Array<{ path: string; svg: string }>; blocks: string[]; notes: string[] } | null>(null);
  /**
   * 打開 PDF 的號碼：每次開始打開、關掉視窗都換號。讀完時號碼不一樣就不開視窗、關掉剛讀的 PDF
   * （2026-11-24 複查：讀取中關掉視窗，讀完後選頁視窗又跳出來；連按兩份時前一份也沒關）
   */
  const openSeq = useRef(0);

  // 關掉視窗：取消進行中的轉寫、關閉 PDF
  const close = () => {
    openSeq.current++;
    abort.current?.abort();
    abort.current = null;
    readyRef.current = null;
    const doc = docRef.current;
    docRef.current = null;
    if (doc) void doc.close();
    setState(null);
  };
  useEffect(() => () => close(), []); // eslint-disable-line react-hooks/exhaustive-deps

  /** 打開一份 PDF、選頁（縮圖一張一張畫） */
  const openPages = async (src: PdfSource) => {
    const ticket = ++openSeq.current;
    let doc: PdfDoc;
    try {
      doc = await openPdfDoc(await propsRef.current.pdf.bytes(src.path));
    } catch (e) {
      if (openSeq.current === ticket) setNotice(`打不開「${src.name}」：${(e as Error).message}`);
      return;
    }
    if (openSeq.current !== ticket) {
      void doc.close();
      return;
    }
    const all = Array.from({ length: doc.pages }, (_, i) => i + 1);
    docRef.current = doc;
    setState({ kind: "pages", src, doc, thumbs: all.map(() => null), selected: all, mode: "page", clean: false });
    for (const n of all) {
      if (docRef.current !== doc) return;
      try {
        const t = await doc.render(n, THUMB_MAX_SIDE, { quality: 0.7 });
        setState((cur) => (cur?.kind === "pages" && cur.doc === doc ? { ...cur, thumbs: cur.thumbs.map((x, i) => (i === n - 1 ? t.dataUrl : x)) } : cur));
      } catch {
        /* 這一頁畫不出來：縮圖留空 */
      }
    }
  };

  const openViewer = async (path: string, page: number, name?: string) => {
    const ticket = ++openSeq.current;
    const pdf = propsRef.current.pdf;
    const src = (await pdf.sources().catch(() => [])).find((s) => s.path === path);
    let doc: PdfDoc;
    try {
      doc = await openPdfDoc(await pdf.bytes(path));
    } catch (e) {
      if (openSeq.current === ticket) setNotice(`打不開這份 PDF（${path}）：${(e as Error).message}`);
      return;
    }
    if (openSeq.current !== ticket) {
      void doc.close();
      return;
    }
    const v: Viewer = { kind: "viewer", src: { path, name: name ?? src?.name ?? path.split("/").pop() ?? "PDF" }, doc, page: Math.min(Math.max(1, page), doc.pages) };
    docRef.current = doc;
    setState(v);
    await showPage(v, v.page);
  };

  const showPage = async (v: Viewer, page: number) => {
    setState({ ...v, page, image: undefined, error: undefined });
    try {
      const image = await v.doc.render(page, 1600);
      setState((cur) => (cur?.kind === "viewer" && cur.doc === v.doc && cur.page === page ? { ...cur, image } : cur));
    } catch (e) {
      setState((cur) => (cur?.kind === "viewer" && cur.doc === v.doc ? { ...cur, error: (e as Error).message } : cur));
    }
  };

  /** 快速學習本章的共用 PDF：先複製一份到這個筆記的 documents/（同一份只存一次），再選頁（SPEC §8.4.4） */
  const adoptShared = (src: PdfSource) => {
    const adopt = propsRef.current.pdf.adopt;
    if (!adopt) return;
    const ticket = ++openSeq.current;
    setState({ kind: "picker", sources: "loading" });
    adopt(src)
      .then((doc) => {
        if (openSeq.current !== ticket) return;
        setState(null);
        return openPages(doc);
      })
      .catch((e: unknown) => {
        if (openSeq.current !== ticket) return;
        setState(null);
        setNotice((e as Error).message);
      });
  };

  /** 電腦裡的 PDF：存進 documents/（同一份只存一次），再選頁 */
  const importFile = (file: File) => {
    const ticket = ++openSeq.current;
    setState({ kind: "picker", sources: "loading" });
    // 存檔中關掉視窗：PDF 照樣存進 documents/（下次可以從清單選），只是不開選頁視窗
    propsRef.current.pdf
      .importFile(file)
      .then((src) => {
        if (openSeq.current !== ticket) return;
        setState(null);
        return openPages(src);
      })
      .catch((e: unknown) => {
        if (openSeq.current !== ticket) return;
        setState(null);
        setNotice((e as Error).message);
      });
  };

  useImperativeHandle(ref, () => ({
    openPicker() {
      setState({ kind: "picker", sources: "loading" });
      propsRef.current.pdf
        .sources()
        .then((sources) => setState((cur) => (cur?.kind === "picker" ? { kind: "picker", sources } : cur)))
        .catch((e: unknown) => {
          setState(null);
          setNotice(`讀不到 PDF 的清單：${(e as Error).message}`);
        });
    },
    openFile: importFile,
    openPage(path, page) {
      void openViewer(path, page);
    },
  }));

  // ---- 放上白板 ----
  const run = async (s: Pages) => {
    const board = propsRef.current.board();
    if (!board) return;
    if (propsRef.current.locked()) {
      setState({ ...s, error: "AI 正在使用白板，等 AI 用完再插入。" });
      return;
    }
    const { src, doc, mode } = s;
    if (mode === "link") {
      board.insertBlock(`[📄 ${linkText(src.name)}](${pdfHref(src.path)})`, "import", `PDF 連結：${src.name}`);
      close();
      return;
    }
    const pages = [...s.selected].sort((a, b) => a - b);
    if (!pages.length) return;
    /** 放上白板（整次插入是一個復原步驟）；AI 剛開始用白板就先留著，等下一次按「插入」 */
    const place = (figures: Array<{ path: string; svg: string }>, blocks: string[], notes: string[]) => {
      const b = propsRef.current.board();
      if (!b) return;
      if (propsRef.current.locked()) {
        readyRef.current = { doc, key, figures, blocks, notes };
        setState((cur) => (cur?.kind === "pages" ? { ...cur, running: undefined, error: "AI 剛開始使用白板：等 AI 用完再按一次「插入」（已經做好的不會重做）。" } : cur));
        return;
      }
      readyRef.current = null;
      for (const f of figures) propsRef.current.addFigure(f.path, f.svg);
      b.insertBlock(blocks.join("\n\n"), "import", `插入 PDF：${src.name}（${pages.length} 頁）`);
      close();
      if (notes.length) setNotice(notes.join("\n"));
    };
    const key = JSON.stringify([src.path, mode, pages, s.clean]);
    const ready = readyRef.current;
    if (ready && ready.doc === doc && ready.key === key) {
      place(ready.figures, ready.blocks, ready.notes);
      return;
    }
    readyRef.current = null;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    const { signal } = controller;
    const figures: Array<{ path: string; svg: string }> = [];
    const blocks: string[] = [];
    const notes: string[] = [];
    const progress = (done: number, label: string) => setState((cur) => (cur?.kind === "pages" && cur.doc === doc ? { ...cur, error: undefined, running: { done, total: pages.length, label } } : cur));
    // Python 的輔助（SPEC §11.5）：下載、啟動的進度也顯示出來；不能用時照沒有 Python 的做法
    let step = 0;
    let stepLabel = "";
    const tasks = propsRef.current.pdf.tasks?.((st) => st && progress(step, `${stepLabel}（${st}）`));
    const blank = (n: number) => !!src.blankPages?.includes(n);
    let pdfBytes: Uint8Array | null = null;
    try {
      for (const [i, n] of pages.entries()) {
        if (signal.aborted) return;
        step = i;
        stepLabel = `第 ${n} 頁：畫成圖片`;
        progress(i, `${stepLabel}…`);
        let img = await doc.render(n, PAGE_MAX_SIDE);
        /** 整理過：記下拉直的角度（裁下的圖的範圍是相對於整理過的頁，重新裁切時要重做同一個版本） */
        let clean: { angle: number } | undefined;
        if (s.clean && blank(n) && tasks) {
          stepLabel = `第 ${n} 頁：整理掃描頁`;
          progress(i, `${stepLabel}…`);
          try {
            const r = await tasks.cleanScan(dataUrlBytes(img.dataUrl), signal);
            img = r;
            clean = { angle: r.angle };
          } catch (e) {
            if (signal.aborted) return;
            notes.push(`第 ${n} 頁沒有整理（${(e as Error).message}），用原本的頁面。`);
          }
        }
        const from: FigureFrom = { kind: "pdf", path: src.path, page: n, name: src.name, ...(clean ? { clean } : {}) };
        const caption = pageCaption(src.name, n);
        const out: string[] = [];
        if (mode === "page" || mode === "page-text") {
          const path = newFigurePath("img");
          figures.push({ path, svg: pageFigure({ href: img.dataUrl, width: img.width, height: img.height }, { caption, from, createdBy: "student" }) });
          out.push(figureMarkdown(path, caption));
        }
        if (mode === "text" || mode === "page-text") {
          // 數位頁：pdfplumber 讀表格與圖片的確切位置（給 AI 參考、裁圖用）
          let info: PdfPageInfo | null = null;
          if (tasks && !blank(n)) {
            stepLabel = `第 ${n} 頁：讀 PDF 的表格`;
            progress(i, `${stepLabel}…`);
            try {
              pdfBytes ??= await propsRef.current.pdf.bytes(src.path);
              info = await tasks.pdfPage(pdfBytes, n, signal);
            } catch (e) {
              if (signal.aborted) return;
              notes.push(`第 ${n} 頁：沒有讀到 PDF 裡的表格（${(e as Error).message}），轉寫照常。`);
            }
          }
          stepLabel = `第 ${n} 頁：轉成文字`;
          progress(i, `${stepLabel}…`);
          const text = await pageToMarkdown(src, from, img, signal, figures, notes, info);
          if (signal.aborted) return;
          out.push(`[📄 ${linkText(src.name)} 第 ${n} 頁](${pdfHref(src.path, n)})\n\n${text}`);
        }
        blocks.push(out.join("\n\n"));
      }
      if (signal.aborted) return;
      place(figures, blocks, notes);
    } catch (e) {
      if (signal.aborted) return;
      setState((cur) => (cur?.kind === "pages" ? { ...cur, running: undefined, error: `插入失敗：${(e as Error).message}。白板沒有改變。` } : cur));
    } finally {
      if (abort.current === controller) abort.current = null;
    }
  };

  /**
   * 一頁轉成 Markdown：有 AI 時 AI 轉寫（文字層可以用就一起給 AI 參考），頁面裡的圖裁下來；
   * 沒有 AI、模型看不到圖、AI 失敗時用文字層；掃描頁又沒有 AI 時說明
   */
  const pageToMarkdown = async (
    src: PdfSource,
    page: FigureFrom,
    img: PageImage,
    signal: AbortSignal,
    figures: Array<{ path: string; svg: string }>,
    notes: string[],
    info: PdfPageInfo | null,
  ): Promise<string> => {
    const n = page.page ?? 1;
    const layer = await propsRef.current.pdf.pageText(src.path, n).catch(() => null);
    const ai = propsRef.current.figureAi;
    const tables = (info?.tables ?? []).map((t) => markdownTable(t.rows[0], t.rows.slice(1)));
    let failure = "";
    if (ai?.transcribe) {
      try {
        const md = await ai.transcribe(img.dataUrl, { name: src.name, page: n, textLayer: layer, tables, images: info?.images }, signal);
        const parts: string[] = [];
        for (const part of parseTranscript(md)) {
          if (part.type === "text") {
            parts.push(part.text);
            continue;
          }
          // PDF 記錄的圖片位置比 AI 估的準：重疊時用確切的範圍
          const box = snapToImage(part.box, info?.images);
          const cut = await cropDataUrl(img.dataUrl, img, box, 1600);
          const path = newFigurePath("img");
          const from: FigureFrom = { ...page, box };
          figures.push({ path, svg: photoFigure(cut.dataUrl, { width: cut.width, height: cut.height }, { origin: "import", caption: part.caption, from, createdBy: "student" }) });
          parts.push(figureMarkdown(path, part.caption));
        }
        return parts.join("\n\n");
      } catch (e) {
        if (signal.aborted) throw e;
        failure = e instanceof NoVisionError ? e.message : `AI 轉寫失敗（${(e as Error).message}）`;
      }
    }
    const text = usableTextLayer(layer) ?? layer?.trim();
    if (text) {
      if (failure) notes.push(`第 ${n} 頁：${failure}，改用 PDF 的文字層（公式、表格可能要自己整理）。`);
      // pdfplumber 讀出的表格接在後面（文字層的表格順序常常亂掉）
      return tables.length ? `${text}\n\n${tables.map((t, k) => `**表 ${k + 1}**\n\n${t}`).join("\n\n")}` : text;
    }
    const why = failure || "沒有 AI 可以轉寫（請先設定 AI 的金鑰並同意使用）";
    notes.push(`第 ${n} 頁沒有文字層（可能是掃描頁），${why}，沒有轉成文字。`);
    return `（第 ${n} 頁沒有轉成文字：${why}）`;
  };

  const frameRegion = async (s: Pages | Viewer, page: number) => {
    // 畫的時候關掉視窗（PDF 已經關了，畫到一半失敗）：不開裁切視窗、也不說畫不出來（2026-11-24 第二輪複查）
    const ticket = openSeq.current;
    try {
      // 框選用整頁的大圖（和插入的頁面同樣的解析度）
      const img = await s.doc.render(page, PAGE_MAX_SIDE);
      if (openSeq.current !== ticket) return;
      const src = s.src;
      const name = src.name;
      close();
      propsRef.current.openRegion(img, { kind: "pdf", path: src.path, page, name }, pageCaption(name, page));
    } catch (e) {
      if (openSeq.current === ticket) setNotice(`這一頁畫不出來：${(e as Error).message}`);
    }
  };

  const hasAi = !!p.figureAi?.transcribe;

  return (
    <>
      {state?.kind === "picker" && (
        <Modal title="📄 插入 PDF" wide onClose={close}>
          <div className="pdf-picker">
            <label className="btn primary file">
              從電腦選一份 PDF…
              <input
                type="file"
                accept="application/pdf,.pdf"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) importFile(f);
                }}
              />
            </label>
            {state.sources === "loading" ? (
              <p className="muted">讀取中…</p>
            ) : state.sources.length ? (
              <>
                <p className="muted small">或選這裡已經有的：</p>
                <ul className="pdf-source-list">
                  {state.sources.map((s) => (
                    <li key={s.path}>
                      <button type="button" className="chip" onClick={() => (s.from === "shared" ? adoptShared(s) : void openPages(s))}>
                        📄 {s.name}
                        <span className="muted small">
                          {s.pages ? `　${s.pages} 頁` : ""}　{s.from === "attachment" ? "對話附件" : s.from === "shared" ? "共用學習資源" : "插入過的"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="muted small">也可以直接把 PDF 檔拖到白板上。</p>
            )}
          </div>
        </Modal>
      )}
      {state?.kind === "pages" && (
        <Modal
          title={`📄 ${state.src.name}`}
          wide
          closeOnBackdrop={false}
          onClose={close}
          footer={
            <>
              {state.running ? (
                <span className="muted small">
                  {state.running.label}（{state.running.done} / {state.running.total}）
                </span>
              ) : (
                <button
                  type="button"
                  className="btn"
                  disabled={state.selected.length !== 1 || state.mode === "link"}
                  title="只放這一頁裡的一塊（先勾選一頁）"
                  onClick={() => void frameRegion(state, state.selected[0])}
                >
                  ✂ 框選一塊
                </button>
              )}
              <div className="spacer" />
              <button type="button" className="btn" onClick={close}>
                {state.running ? "停止" : "取消"}
              </button>
              <button type="button" className="btn primary" disabled={!!state.running || (state.mode !== "link" && !state.selected.length)} onClick={() => void run(state)}>
                {state.running ? "處理中…" : state.mode === "link" ? "插入連結" : `插入 ${state.selected.length} 頁`}
              </button>
            </>
          }
        >
          <div className="pdf-insert">
            <fieldset className="pdf-modes" disabled={!!state.running}>
              {(Object.keys(MODE_LABEL) as PdfMode[]).map((m) => (
                <label key={m} className="inline-check">
                  <input type="radio" name="pdf-mode" checked={state.mode === m} onChange={() => setState({ ...state, mode: m })} /> {MODE_LABEL[m].title}
                </label>
              ))}
            </fieldset>
            <p className="muted small">{MODE_LABEL[state.mode].note}</p>
            {state.mode !== "link" && p.pdf.tasks && state.selected.some((n) => state.src.blankPages?.includes(n)) && (
              <label className="inline-check small" title="用 Python 把歪掉的頁拉直、灰底變白、字變清楚（第一次用到時要下載 Python；每頁約 1～3 秒）">
                <input type="checkbox" checked={state.clean} disabled={!!state.running} onChange={(e) => setState({ ...state, clean: e.target.checked })} /> 整理掃描頁（拉直、背景變白；只有沒有文字層的頁）
              </label>
            )}
            {(state.mode === "text" || state.mode === "page-text") && (
              <p className={`small ${hasAi ? "muted" : "warn"}`}>
                {hasAi
                  ? `用 AI 看頁面轉寫（每頁約 10～30 秒，會用到 AI 的額度）；這頁有 PDF 的文字層時一起給 AI 參考（字、數字照文字層）${p.pdf.tasks ? "，表格與圖的位置用 Python 從 PDF 讀出來" : ""}。`
                  : "目前沒有 AI 可以轉寫：有文字層的頁用文字層（公式、表格可能要自己整理），掃描頁不能轉。"}
              </p>
            )}
            {state.mode !== "link" && (
              <>
                <div className="pdf-select-bar">
                  <button type="button" className="btn small" disabled={!!state.running} onClick={() => setState({ ...state, selected: state.thumbs.map((_, i) => i + 1) })}>
                    全選
                  </button>
                  <button type="button" className="btn small" disabled={!!state.running} onClick={() => setState({ ...state, selected: [] })}>
                    全不選
                  </button>
                  <span className="muted small">
                    已選 {state.selected.length} / {state.thumbs.length} 頁
                  </span>
                  {state.selected.length > MANY_PAGES && state.mode !== "text" && <span className="warn small">頁數很多：白板會很長、檔案也會變大（每頁約 0.3～0.6 MB）。</span>}
                </div>
                <div className="pdf-thumbs">
                  {state.thumbs.map((t, i) => {
                    const n = i + 1;
                    const on = state.selected.includes(n);
                    return (
                      <label key={n} className={`pdf-thumb ${on ? "on" : ""}`}>
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={!!state.running}
                          onChange={(e) => setState({ ...state, selected: e.target.checked ? [...state.selected, n] : state.selected.filter((x) => x !== n) })}
                        />
                        {t ? <img src={t} alt={`第 ${n} 頁`} /> : <span className="muted small">…</span>}
                        <span className="small">第 {n} 頁</span>
                      </label>
                    );
                  })}
                </div>
              </>
            )}
            {state.error && <p className="warn small">{state.error}</p>}
          </div>
        </Modal>
      )}
      {state?.kind === "viewer" && (
        <Modal
          title={`📄 ${state.src.name}　第 ${state.page} / ${state.doc.pages} 頁`}
          wide
          onClose={close}
          footer={
            <>
              <button type="button" className="btn" disabled={state.page <= 1} onClick={() => void showPage(state, state.page - 1)}>
                ‹ 上一頁
              </button>
              <button type="button" className="btn" disabled={state.page >= state.doc.pages} onClick={() => void showPage(state, state.page + 1)}>
                下一頁 ›
              </button>
              <div className="spacer" />
              <button type="button" className="btn" disabled={!state.image || p.locked()} onClick={() => void frameRegion(state, state.page)} title="框選這一頁的一塊放上白板">
                ✂ 框選一塊放上白板
              </button>
              <button type="button" className="btn primary" onClick={close}>
                關閉
              </button>
            </>
          }
        >
          <div className="pdf-viewer">{state.error ? <p className="warn">{state.error}</p> : state.image ? <img src={state.image.dataUrl} alt={`第 ${state.page} 頁`} /> : <p className="muted">畫出這一頁…</p>}</div>
        </Modal>
      )}
      {notice && (
        <Modal title="📄 PDF" onClose={() => setNotice(null)} footer={<button type="button" className="btn primary" onClick={() => setNotice(null)}>知道了</button>}>
          <p style={{ whiteSpace: "pre-line" }}>{notice}</p>
        </Modal>
      )}
    </>
  );
});

export default PdfFlows;

/** 連結文字：會改變格式的字元加反斜線（檔名照原樣顯示） */
export function linkText(name: string): string {
  return name.replace(/[\\`*_~[\]!<>&$|]/g, (c) => `\\${c}`);
}

/** data URL（base64）→ 位元組 */
export function dataUrlBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
