// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板的圖片功能（SPEC §11）：插入圖片（選檔、貼上、拖曳）、從講義插入、✂ 裁切、🪄 AI 微調、🏷 請 AI 重新標註。
 * 圖檔不可變：每次都產生新的圖檔取代白板上的那一行（按 ↶ 可以復原），metadata 的 parent 記下從哪一張改來的。
 */
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { BoardController, FigureAnchor } from "../editor/board";
import type { FigureAction } from "../editor/livePreview";
import { imageNaturalSize, prepareRaster, readFileAsDataUrl, svgToPngDataUrl, type CropRect } from "../figure/browser";
import { NO_IMAGE_TEXT, type FigureAi } from "../figure/FigureEditor";
import { baseImageOf, canCrop, canRefine, cropLabels, currentCrop, derivedMeta, imageFigureSvg, isAiImage, nestedFrom, photoFigure, pixelBox, refinedPhotoMeta, refinesAsPhoto, relativeBox, type Label } from "../figure/imageFigure";
import { figureMarkdown, newFigurePath, readFigureMeta, wrapFigure, type FigureFrom, type FigureMeta } from "../figure/svgFile";
import { recropPage } from "../pdf/pageFigure";
import type { LectureImageGroup } from "../session/lectureImages";
import ImageDialog from "./ImageDialog";
import { isHeic } from "../attach/types";
import Modal from "./Modal";

export interface LectureImageSource {
  /** 工具列按鈕的文字與說明（預設「📘 從講義插入」；快速學習是共用資源的圖） */
  label?: string;
  tip?: string;
  list(): Promise<LectureImageGroup[]>;
  /** 學習包內的路徑 → data URL */
  load(path: string): Promise<string>;
}

/** 來源的整張圖（✂ 裁切時重新讀出、從來源插入） */
export interface SourceImage {
  dataUrl: string;
  width: number;
  height: number;
}

export interface ImageFlowsHandle {
  openFile(file: File): void;
  openLecturePicker(): void;
  figureAction(action: FigureAction, from: number, to: number, path: string, caption: string): void;
  /**
   * 從來源的整張圖插入（PDF 的頁、影片的截圖；SPEC §11.5）：先開裁切視窗，記下來源與範圍。
   * at：影片截圖時影片那一行的位置（放在影片下面；按「插入」時照影片那一行現在的位置找）；沒給時照游標
   */
  openSource(img: SourceImage, from: FigureFrom, caption: string, at?: number): void;
}

export interface ImageFlowsProps {
  board(): BoardController | null;
  getFigure(path: string): string | undefined;
  addFigure(path: string, svg: string): void;
  figureAi: FigureAi | null;
  subjectHint: string;
  lecture?: LectureImageSource;
  /** iPhone 的 HEIC 照片 → JPEG（App 自己的 Python，和 AI 的分開；SPEC §11.5）；沒有時不能插入 HEIC。關掉等待視窗時 signal 停止 */
  heicToJpeg?(heic: Uint8Array, signal?: AbortSignal): Promise<SourceImage>;
  /** 記下來源的圖：重新讀出來源的整張（PDF 的頁、影片的時間點、附件的圖片）；讀不到回傳 null（SPEC §11.5）。關掉等待視窗時 signal 停止 */
  sourceImage?(from: FigureFrom, signal?: AbortSignal): Promise<SourceImage | null>;
  /** AI 正在使用白板：按「插入」「套用」時不放上去，視窗留著（等 AI 用完再按） */
  locked?(): boolean;
}

/** 白板上這張圖可以用哪些額外按鈕 */
export function figureActionsFor(svg: string | undefined, hasAi: boolean, canGenerate = true): FigureAction[] {
  const meta = svg ? readFigureMeta(svg) : null;
  const out: FigureAction[] = [];
  // PDF 的頁（SPEC §11.5）也可以裁切：只換顯示範圍，筆跡一起裁
  if (canCrop(meta) || meta?.origin === "page") out.push("crop");
  // AI 微調要產圖模型（免費模式沒有）：AI 產圖、插入的圖片、講義的圖都可以（SPEC §11.4）
  if (hasAi && canGenerate && canRefine(meta)) out.push("refine");
  // 重新標註用的是家教的模型：只有帶標籤的 AI 產圖
  if (hasAi && isAiImage(meta) && meta?.labels?.length) out.push("relabel");
  return out;
}

const isSvgUrl = (src: string) => src.startsWith("data:image/svg+xml");
/** 不能產圖時的說明：照 FigureAi 給的原因（產圖服務還沒同意、沒有產圖模型；複查 P3） */
const noImageText = (ai: FigureAi | null | undefined) => `不能 AI 微調。${ai?.cannotGenerate ?? NO_IMAGE_TEXT}`;
/** 白板上這張圖看起來的樣子（裁切過的就是裁切後的範圍） */
const svgDataUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
const fileCaption = (name: string) => name.replace(/\.[^.]+$/, "").slice(0, 60) || "圖片";

/** 照原樣顯示的說明（不加「裁切失敗：」這類前綴）：AI 正在使用白板、原圖已經不在白板上 */
class FlowNotice extends Error {}
const LOCKED_NOTE = (button: string) => `AI 正在使用白板，白板沒有改變；等 AI 用完再按「${button}」。`;
const GONE_NOTE = "這張圖已經不在白板上了（被刪掉或改掉了），白板沒有改變。";
/** 錯誤的說明：FlowNotice 照原樣，其他加上前綴 */
const failure = (e: unknown, prefix: string) => (e instanceof FlowNotice ? e.message : `${prefix}${(e as Error).message}`);

type Insert = { origin: "import" | "lecture"; src: string; size: { width: number; height: number }; caption: string; source?: string; from?: FigureFrom; at?: number };
/**
 * fromSource：base 是重新讀出的來源整張（記下來源的圖，SPEC §11.5），裁切範圍是 from.box；
 * 沒有時在圖檔裡現有的圖上裁
 */
/** anchor：圖檔那一行，跟著白板的修改移動（寫回去時照它找原本那一行；第三、四、五輪複查） */
type Crop = { path: string; range: { from: number; to: number }; anchor?: FigureAnchor; svg: string; meta: FigureMeta; base: { href: string; width: number; height: number }; caption: string; fromSource?: FigureFrom };
/** keepText：插入的圖片、講義的圖微調時保留圖上原本的文字（SPEC §11.4；AI 產圖照舊不要字，標籤另外疊上） */
type Refine = Crop & { request: string; keepText: boolean; stage: "input" | "busy" | "done"; error?: string; newPath?: string; newRange?: { from: number; to: number }; preview?: string };

const ImageFlows = forwardRef<ImageFlowsHandle, ImageFlowsProps>(function ImageFlows(p, ref) {
  const [insert, setInsert] = useState<Insert | null>(null);
  const [crop, setCrop] = useState<Crop | null>(null);
  const [refine, setRefine] = useState<Refine | null>(null);
  const [picker, setPicker] = useState<LectureImageGroup[] | "loading" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  /** 等待中的讀取（HEIC 轉檔、讀來源的整張）：關掉等待視窗就換號，晚到的結果不再開視窗；HEIC 轉檔也停下來 */
  const waitRef = useRef(0);
  const waitAbort = useRef<AbortController | null>(null);
  const propsRef = useRef(p);
  propsRef.current = p;
  const stopWaiting = () => {
    waitRef.current++;
    waitAbort.current?.abort();
    waitAbort.current = null;
    setBusy(null);
  };

  useEffect(
    () => () => {
      abort.current?.abort();
      waitAbort.current?.abort();
    },
    [],
  );

  /** 讀出白板上的圖：metadata 與底圖 */
  const figureInfo = (path: string, range: { from: number; to: number }, caption: string): Crop | null => {
    const svg = propsRef.current.getFigure(path);
    const meta = svg ? readFigureMeta(svg) : null;
    const base = svg ? baseImageOf(svg, meta) : null;
    if (!svg || !meta || !base) {
      setNotice("讀不到這張圖的原圖，無法處理。");
      return null;
    }
    const anchor = propsRef.current.board()?.trackFigure(path, range);
    return { path, range, ...(anchor ? { anchor } : {}), svg, meta, base, caption };
  };

  /**
   * 用新的圖檔取代白板上的那一行；回傳新的範圍。寫進去的這一刻再看一次（2026-11-24 第二輪複查：
   * 原本只在按下按鈕時看，之後等圖片處理、等 AI 的時候白板被鎖住或改過，照樣照舊的位置寫）：
   * AI 正在使用白板就不寫；照路徑重新找原圖現在在哪一行，找不到就不寫
   */
  const replaceFigure = (old: { path: string; range: { from: number; to: number }; anchor?: FigureAnchor }, svg: string, caption: string, note: string, button: string) => {
    const board = propsRef.current.board();
    if (!board) throw new Error("白板已經關閉");
    if (propsRef.current.locked?.()) throw new FlowNotice(LOCKED_NOTE(button));
    // 開視窗時沒有白板、沒記下位置（實際上不會發生）：照開視窗時的位置找
    const range = board.figureRange(old.anchor ?? board.trackFigure(old.path, old.range));
    if (!range) throw new FlowNotice(GONE_NOTE);
    const path = newFigurePath("img");
    propsRef.current.addFigure(path, svg);
    const text = figureMarkdown(path, caption);
    board.replaceRange(range.from, range.to, text, "figure", note, { focus: false });
    return { path, range: { from: range.from, to: range.from + text.length } };
  };

  const openSource = async (src: string, origin: Insert["origin"], caption: string, source?: string) => {
    try {
      setInsert({ origin, src, size: await imageNaturalSize(src), caption, source });
      setError(null);
    } catch (e) {
      setNotice(`讀不到這張圖片：${(e as Error).message}`);
    }
  };

  /** ✂ 裁切：記下來源的圖先讀出來源的整張（可以放大範圍、恢復整張）；讀不到就在現有的圖上裁 */
  const openCrop = async (info: Crop) => {
    const from = info.meta.from;
    const load = propsRef.current.sourceImage;
    if (info.meta.origin === "import" && from && load) {
      const ticket = ++waitRef.current;
      waitAbort.current?.abort();
      const ctl = new AbortController();
      waitAbort.current = ctl;
      setBusy("source");
      let src: SourceImage | null = null;
      try {
        src = await load(from, ctl.signal);
      } catch {
        /* 來源讀不到：在現有的圖上裁 */
      }
      // 等的時候關掉了：不開裁切視窗
      if (waitRef.current !== ticket) return;
      waitAbort.current = null;
      setBusy(null);
      if (src) {
        setCrop({ ...info, base: { href: src.dataUrl, width: src.width, height: src.height }, fromSource: from });
        return;
      }
    }
    setCrop(info);
  };

  useImperativeHandle(ref, () => ({
    openSource(img, from, caption, at) {
      setInsert({ origin: "import", src: img.dataUrl, size: { width: img.width, height: img.height }, caption, from, ...(at !== undefined ? { at } : {}) });
      setError(null);
    },
    openFile(file) {
      if (isHeic(file.name, file.type)) {
        const convert = propsRef.current.heicToJpeg;
        if (!convert) {
          setNotice("這是 iPhone 的 HEIC 照片：這裡不能轉檔，請先在手機或電腦上轉成 JPG 再插入。");
          return;
        }
        const ticket = ++waitRef.current;
        waitAbort.current?.abort();
        const ctl = new AbortController();
        waitAbort.current = ctl;
        setBusy("heic");
        // 讀檔時關掉了：照片不送去轉檔（2026-11-24 複查）
        void file
          .arrayBuffer()
          .then((b) => {
            if (ctl.signal.aborted) throw new DOMException("已停止", "AbortError");
            return convert(new Uint8Array(b), ctl.signal);
          })
          .then(
            (img) => {
              if (waitRef.current !== ticket) return;
              waitAbort.current = null;
              setBusy(null);
              setInsert({ origin: "import", src: img.dataUrl, size: { width: img.width, height: img.height }, caption: fileCaption(file.name) });
              setError(null);
            },
            (e: unknown) => {
              if (waitRef.current !== ticket) return;
              waitAbort.current = null;
              setBusy(null);
              setNotice(`HEIC 照片轉不出來：${(e as Error).message}`);
            },
          );
        return;
      }
      if (!file.type.startsWith("image/")) {
        setNotice("只能插入圖片檔（PNG、JPG、GIF、WebP、SVG）。");
        return;
      }
      void readFileAsDataUrl(file).then((src) => openSource(src, "import", fileCaption(file.name)));
    },
    openLecturePicker() {
      const lec = propsRef.current.lecture;
      if (!lec) return;
      setPicker("loading");
      lec
        .list()
        .then((g) => setPicker(g))
        .catch((e: unknown) => {
          setPicker(null);
          setNotice(`讀不到講義的圖片：${(e as Error).message}`);
        });
    },
    figureAction(action, from, to, path, caption) {
      const info = figureInfo(path, { from, to }, caption);
      if (!info) return;
      if (action === "crop") void openCrop(info);
      else if (action === "refine") {
        // 按鈕是畫好預覽時排的：之後在設定拿掉產圖模型，按下去時再看一次（第 66 輪後的審查）
        if (!propsRef.current.figureAi?.canGenerate) {
          setNotice(noImageText(propsRef.current.figureAi));
          return;
        }
        setRefine({ ...info, request: "", keepText: true, stage: "input" });
      } else void relabel(info);
    },
  }));

  /**
   * AI 正在使用白板（SPEC §11.5）：視窗留著、說明等 AI 用完再按。開視窗之後 AI 才開始的情況：例如按 📷 截圖後、
   * 畫面還在讀的時候送出訊息（2026-11-24 複查：原本照樣放上去，AI 改白板的行號就對不上）。
   * 按下時先看一次（不用等圖片處理）；真正寫進白板前再看一次（replaceFigure、confirmInsert）
   */
  const lockedNow = (button: string) => {
    if (!propsRef.current.locked?.()) return false;
    setError(LOCKED_NOTE(button));
    return true;
  };

  // ---- 插入 ----
  const confirmInsert = async ({ crop: c, caption }: { crop: CropRect | undefined; caption: string }) => {
    if (!insert) return;
    const board = propsRef.current.board();
    if (!board || lockedNow("插入")) return;
    setBusy("insert");
    setError(null);
    try {
      const cap = caption || insert.caption || "圖片";
      let svg: string;
      // 從來源插入（PDF 的頁、影片截圖）：記下來源與範圍（0～1），之後 ✂ 裁切從來源重新讀出整張
      const box = relativeBox(c, insert.size);
      const from = insert.from ? { ...insert.from, ...(box ? { box } : {}) } : undefined;
      if (isSvgUrl(insert.src)) svg = photoFigure(insert.src, insert.size, { origin: insert.origin, caption: cap, crop: c, source: insert.source, from, createdBy: "student" });
      else {
        const r = await prepareRaster(insert.src, c);
        svg = photoFigure(r.dataUrl, { width: r.width, height: r.height }, { origin: insert.origin, caption: cap, source: insert.source, from, createdBy: "student" });
      }
      // 處理圖片的時候 AI 開始用白板：不寫（第二輪複查）
      if (propsRef.current.locked?.()) throw new FlowNotice(LOCKED_NOTE("插入"));
      const path = newFigurePath("img");
      propsRef.current.addFigure(path, svg);
      const note = insert.from?.kind === "video" ? `影片截圖：${cap}` : insert.from?.kind === "pdf" ? `PDF 的一塊：${cap}` : `插入圖片：${cap}`;
      if (insert.at !== undefined && insert.from?.kind === "video") board.insertBlockAfterVideo(insert.from.path, insert.at, figureMarkdown(path, cap), "figure", note);
      else board.insertBlock(figureMarkdown(path, cap), "figure", note);
      setInsert(null);
    } catch (e) {
      setError(failure(e, "插入失敗："));
    } finally {
      setBusy(null);
    }
  };

  // ---- 裁切 ----
  const confirmCrop = async ({ crop: c, caption }: { crop: CropRect | undefined; caption: string }) => {
    if (!crop) return;
    const { meta, base, path } = crop;
    const cap = caption || crop.caption || "圖片";
    // 範圍與圖說都沒變就不產生新圖檔
    const full = { x: 0, y: 0, width: base.width, height: base.height };
    const before = meta.origin === "ai-image" ? full : crop.fromSource ? (pixelBox(crop.fromSource.box, base) ?? full) : currentCrop(meta, base);
    const target = c ?? full;
    const same = (["x", "y", "width", "height"] as const).every((k) => Math.abs(target[k] - before[k]) < 1);
    if (same && cap === crop.caption) {
      setCrop(null);
      return;
    }
    if (lockedNow("套用")) return;
    setBusy("crop");
    setError(null);
    try {
      let svg: string;
      let removed: string[] = [];
      if (meta.origin === "page") {
        // PDF 的頁：只換顯示範圍（頁面與筆跡都不動）
        svg = recropPage(crop.svg, meta, c, path, cap);
      } else if (crop.fromSource) {
        // 從來源的整張重新裁（範圍可以比原本大、也可以恢復整張）
        const box = relativeBox(c, base);
        const from: FigureFrom = { ...crop.fromSource };
        if (box) from.box = box;
        else delete from.box;
        const r = await prepareRaster(base.href, c);
        svg = photoFigure(r.dataUrl, { width: r.width, height: r.height }, { origin: "import", caption: cap, from, parent: path, createdBy: meta.createdBy });
      } else if (meta.origin === "ai-image") {
        if (c) {
          const r = await prepareRaster(base.href, c);
          const cut = cropLabels((meta.labels ?? []) as Label[], base, c);
          removed = cut.removed;
          svg = wrapFigure(imageFigureSvg({ dataUrl: r.dataUrl, width: r.width, height: r.height }, cut.labels), derivedMeta(meta, path, { caption: cap, image: { width: r.width, height: r.height }, labels: cut.labels }));
        } else svg = wrapFigure(imageFigureSvg({ dataUrl: base.href, width: base.width, height: base.height }, meta.labels ?? []), derivedMeta(meta, path, { caption: cap }));
      } else {
        const origin = meta.origin as "import" | "lecture";
        // 記下的來源留著（來源暫時讀不到、或是不能重新讀的來源，才在現有的圖上裁；2026-11-24 複查：原本只改圖說也會丟掉，
        // 檔案恢復後不能再從原圖重裁）。SVG 圖片存的是來源整張、範圍是顯示的裁切；點陣圖存的就是那一塊
        const from = meta.from && (isSvgUrl(base.href) ? { ...meta.from, box: relativeBox(c, base) } : nestedFrom(meta.from, c, base));
        const common = { origin, caption: cap, source: meta.source, parent: path, createdBy: meta.createdBy, ...(from ? { from } : {}) };
        if (isSvgUrl(base.href) || !c) svg = photoFigure(base.href, base, { ...common, crop: c ?? (isSvgUrl(base.href) ? undefined : meta.crop) });
        else {
          const r = await prepareRaster(base.href, c);
          svg = photoFigure(r.dataUrl, { width: r.width, height: r.height }, common);
        }
      }
      replaceFigure(crop, svg, cap, c ? "裁切圖片" : "修改圖說", "套用");
      setCrop(null);
      if (removed.length) setNotice(`裁切範圍外的標籤已刪除：${removed.join("、")}`);
    } catch (e) {
      setError(failure(e, "裁切失敗："));
    } finally {
      setBusy(null);
    }
  };

  // ---- AI 微調 ----
  const runRefine = async () => {
    const r = refine;
    const ai = propsRef.current.figureAi;
    if (!r || !r.request.trim()) return;
    // 開始時再看一次能不能產圖（對話框開著時可能在設定拿掉了產圖模型）：不能就什麼都不送出
    if (!ai?.canGenerate) {
      setRefine({ ...r, stage: "input", error: noImageText(ai) });
      return;
    }
    // AI 正在使用白板：先不送（做完也放不上去）
    if (propsRef.current.locked?.()) {
      setRefine({ ...r, stage: "input", error: LOCKED_NOTE("開始微調") });
      return;
    }
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    const { signal } = controller;
    setRefine({ ...r, stage: "busy", error: undefined });
    try {
      // 插入的、講義的圖，以及從它們微調來的版本：照插入的圖片處理（不走 AI 產圖「不要字」的路）
      if (refinesAsPhoto(r.meta)) {
        // 插入的圖片、講義的圖（SPEC §11.4）：白板上看到的範圍（裁切過的就是裁切後的）轉成 PNG 當參考圖，
        // 沒有原始 prompt，先讓模型看圖寫描述
        const reference = await svgToPngDataUrl(r.svg, 1);
        if (!reference) throw new Error("讀不到這張圖");
        if (signal.aborted) return;
        const prompt = await ai.refineFromImage(reference, r.caption, r.request.trim(), propsRef.current.subjectHint, r.keepText, signal);
        if (signal.aborted) return;
        const img = await ai.generate(prompt, reference, signal);
        if (signal.aborted) return;
        const svg = wrapFigure(imageFigureSvg(img, []), refinedPhotoMeta(r.meta, r.path, prompt, { width: img.width, height: img.height }));
        const done = replaceFigure(r, svg, r.caption, `AI 微調：${r.caption}`, "開始微調");
        setRefine({ ...r, stage: "done", newPath: done.path, newRange: done.range, preview: img.dataUrl });
        return;
      }
      const prompt = await ai.refinePrompt(r.meta.prompt ?? "", r.caption, r.request.trim(), propsRef.current.subjectHint, signal);
      if (signal.aborted) return;
      // 原圖（不含中文標籤的底圖）當參考圖
      const img = await ai.generate(prompt, r.base.href, signal);
      if (signal.aborted) return;
      const labels = (r.meta.labels ?? []) as Label[];
      const svg = wrapFigure(imageFigureSvg(img, labels), derivedMeta(r.meta, r.path, { prompt, image: { width: img.width, height: img.height }, labels }));
      // 做完時 AI 正在使用白板：結果不留，白板不變，等 AI 用完再按一次（2026-11-24 使用者選的做法）
      const done = replaceFigure(r, svg, r.caption, `AI 微調：${r.caption}`, "開始微調");
      setRefine({ ...r, stage: "done", newPath: done.path, newRange: done.range, preview: img.dataUrl });
    } catch (e) {
      if (!signal.aborted) setRefine({ ...r, stage: "input", error: e instanceof FlowNotice ? e.message : `AI 微調失敗：${(e as Error).message}。白板沒有改變。` });
    } finally {
      if (abort.current === controller) abort.current = null;
    }
  };

  // ---- 重新標註 ----
  const relabel = async (info: Crop) => {
    const ai = propsRef.current.figureAi;
    const labels = (info.meta.labels ?? []) as Label[];
    if (!ai) return;
    if (!labels.length) {
      setNotice("這張圖沒有標籤。");
      return;
    }
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setBusy("relabel");
    try {
      const next = await ai.relabel(info.base.href, labels, controller.signal);
      if (controller.signal.aborted) return;
      const svg = wrapFigure(imageFigureSvg({ dataUrl: info.base.href, width: info.base.width, height: info.base.height }, next), derivedMeta(info.meta, info.path, { labels: next }));
      replaceFigure(info, svg, info.caption, `AI 重新標註：${info.caption}`, "🏷 請 AI 重新標註");
      setRefine(null);
    } catch (e) {
      if (!controller.signal.aborted) setNotice((e as Error).message);
    } finally {
      if (abort.current === controller) abort.current = null;
      setBusy(null);
    }
  };

  const cancelAi = () => {
    abort.current?.abort();
    abort.current = null;
    setBusy(null);
  };

  return (
    <>
      {insert && (
        <ImageDialog
          title={insert.origin === "lecture" ? (p.lecture?.label ?? "📘 從講義插入") : "🖼 插入圖片"}
          src={insert.src}
          size={insert.size}
          caption={insert.caption}
          confirmLabel="插入"
          busy={busy === "insert"}
          error={error}
          onConfirm={(r) => void confirmInsert(r)}
          onClose={() => setInsert(null)}
        />
      )}
      {crop && (
        <ImageDialog
          title="✂ 裁切圖片"
          src={crop.base.href}
          size={crop.base}
          initialCrop={crop.meta.origin === "ai-image" ? undefined : crop.fromSource ? pixelBox(crop.fromSource.box, crop.base) : currentCrop(crop.meta, crop.base)}
          caption={crop.caption}
          confirmLabel="套用"
          note={
            crop.meta.origin === "ai-image" && crop.meta.labels?.length
              ? "標籤會跟著移動；裁切範圍外的標籤會被刪除。"
              : crop.fromSource
                ? "這是來源的整張（PDF 的頁、影片的畫面），範圍可以放大，也可以恢復整張。"
                : crop.meta.origin === "page"
                  ? "只換白板上顯示的範圍；頁面和上面的筆跡都保留，之後可以再調整。"
                  : undefined
          }
          busy={busy === "crop"}
          error={error}
          onConfirm={(r) => void confirmCrop(r)}
          onClose={() => setCrop(null)}
        />
      )}
      {refine && (
        <Modal
          title="🪄 AI 微調"
          wide
          closeOnBackdrop={false}
          onClose={() => {
            if (refine.stage === "busy") cancelAi();
            setRefine(null);
          }}
          footer={
            refine.stage === "done" ? (
              <>
                <div className="spacer" />
                {(refine.meta.labels?.length ?? 0) > 0 && (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy === "relabel"}
                    onClick={() => {
                      const info = figureInfo(refine.newPath!, refine.newRange!, refine.caption);
                      if (info) void relabel(info);
                    }}
                  >
                    {busy === "relabel" ? "重新標註中…" : "🏷 請 AI 重新標註"}
                  </button>
                )}
                <button type="button" className="btn primary" onClick={() => setRefine(null)}>
                  完成
                </button>
              </>
            ) : (
              <>
                <div className="spacer" />
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    if (refine.stage === "busy") cancelAi();
                    setRefine(null);
                  }}
                >
                  取消
                </button>
                <button type="button" className="btn primary" disabled={refine.stage === "busy" || !refine.request.trim()} onClick={() => void runRefine()}>
                  {refine.stage === "busy" ? "AI 微調中（約 10～60 秒）…" : "開始微調"}
                </button>
              </>
            )
          }
        >
          <div className="refine-dialog">
            <img src={refine.preview ?? (refinesAsPhoto(refine.meta) ? svgDataUrl(refine.svg) : refine.base.href)} alt={refine.caption} />
            {refine.stage === "done" ? (
              <p className="ok-text small">
                已經換成新的版本（按白板的 ↶ 可以復原）。
                {(refine.meta.labels?.length ?? 0) > 0 && "標籤保留了，但位置可能要重新調整。"}
                {refinesAsPhoto(refine.meta) && refine.keepText && "圖上的字請檢查一下有沒有被改錯。"}
              </p>
            ) : (
              <>
                <label className="refine-request">
                  要改哪裡？
                  <textarea
                    rows={3}
                    maxLength={300}
                    value={refine.request}
                    disabled={refine.stage === "busy"}
                    placeholder="例如：把背景改成白色、心臟畫大一點、去掉右上角的陰影"
                    onChange={(e) => setRefine({ ...refine, request: e.target.value })}
                  />
                </label>
                {!refinesAsPhoto(refine.meta) ? (
                  <p className="muted small">原圖（不含中文標籤）會當成參考圖；完成後標籤會保留。</p>
                ) : (
                  <>
                    <label className="inline-check">
                      <input type="checkbox" checked={!refine.keepText} disabled={refine.stage === "busy"} onChange={(e) => setRefine({ ...refine, keepText: !e.target.checked })} /> 去掉圖上的文字
                    </label>
                    <p className="muted small">
                      {refine.keepText ? "圖上原本的字會盡量保留，但可能被改錯，完成後請檢查。" : "圖上的字會全部拿掉，之後可以在圖案視窗用文字工具自己加。"}
                      這張圖會送給 AI 看、當成參考圖重畫；原本的圖按白板的 ↶ 可以拿回來。
                    </p>
                  </>
                )}
              </>
            )}
            {refine.error && <p className="warn small">{refine.error}</p>}
          </div>
        </Modal>
      )}
      {busy === "heic" && (
        <Modal title="🖼 插入圖片" onClose={stopWaiting}>
          <p>把 iPhone 的 HEIC 照片轉成 JPEG（用 App 內建的 Python；第一次要下載）…</p>
        </Modal>
      )}
      {busy === "source" && (
        <Modal title="✂ 裁切圖片" onClose={stopWaiting}>
          <p>讀取來源的整張圖…</p>
        </Modal>
      )}
      {busy === "relabel" && !refine && (
        <Modal title="🏷 請 AI 重新標註" onClose={cancelAi} footer={<button type="button" className="btn" onClick={cancelAi}>取消</button>}>
          <p>AI 正在看圖，把標籤重新放到正確的位置…</p>
        </Modal>
      )}
      {picker && <LecturePicker groups={picker} lecture={p.lecture!} onPick={(img, src) => (setPicker(null), void openSource(src, "lecture", img.caption || "講義圖片", img.path))} onClose={() => setPicker(null)} />}
      {notice && (
        <Modal title="圖片" onClose={() => setNotice(null)} footer={<button type="button" className="btn primary" onClick={() => setNotice(null)}>知道了</button>}>
          <p>{notice}</p>
        </Modal>
      )}
    </>
  );
});

export default ImageFlows;

/** 📘 從講義插入：本節的圖在最前面，其餘依學習包順序 */
function LecturePicker(props: { groups: LectureImageGroup[] | "loading"; lecture: LectureImageSource; onPick(img: { path: string; caption: string }, src: string): void; onClose(): void }) {
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const groups = props.groups;
  useEffect(() => {
    if (groups === "loading") return;
    let alive = true;
    for (const g of groups)
      for (const img of g.images)
        props.lecture
          .load(img.path)
          .then((src) => alive && setThumbs((t) => ({ ...t, [img.path]: src })))
          .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups]);
  return (
    <Modal title={props.lecture.label ?? "📘 從講義插入"} wide onClose={props.onClose}>
      {groups === "loading" ? (
        <p className="muted">讀取圖片…</p>
      ) : !groups.length ? (
        <p className="muted">{props.lecture.label ? "共用學習資源裡沒有圖片。" : "這個學習包的講義沒有圖片。"}</p>
      ) : (
        <div className="lecture-images">
          {groups.map((g) => (
            <section key={g.nodePath}>
              <h4>
                {g.title}
                {g.current && <span className="chip static">本節</span>}
              </h4>
              <div className="lecture-image-grid">
                {g.images.map((img) => (
                  <button key={img.path} type="button" disabled={!thumbs[img.path]} onClick={() => props.onPick(img, thumbs[img.path])} title={img.path}>
                    {thumbs[img.path] ? <img src={thumbs[img.path]} alt="" /> : <span className="muted small">載入中…</span>}
                    <span>{img.caption || img.path.split("/").pop()}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </Modal>
  );
}
