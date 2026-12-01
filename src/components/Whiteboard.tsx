// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 中間：筆記白板。Markdown 原始碼 + 即時預覽，工具列開啟各種輸入視窗。
 * 每個視窗按「完成並存檔」= 一個 diff 點；手打停 3 秒、貼上、語音、agent 修改也各是一個 diff 點。
 */
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { BoardController, type BoardChange } from "../editor/board";
import type { BlockKind } from "../editor/livePreview";
import type { Checkpoint } from "../lib/history";
import type { UndoSnapshot } from "../session/types";
import { hydrate, renderMarkdown } from "../lib/markdown";
import { parseChemTex } from "../lib/chemEquation";
import { figureMarkdown, newFigurePath, readFigureMeta } from "../figure/svgFile";
import { figureAnimationSeconds, isAnimatedFigure } from "../figure/animate";
import { animationControls, inlineAnimation } from "../figure/animPlayer";
import { narrationControl, type WhiteboardNarration } from "../narration/control";
import { DEFAULT_SETTINGS } from "../lib/settings";
import type { CompoundHit } from "../chem/pubchem";
import FigureEditor, { type FigureAi } from "../figure/FigureEditor";
import MathDialog, { type MathResult } from "./MathDialog";
import MermaidDialog from "./MermaidDialog";
import TableDialog from "./TableDialog";
import SmilesDialog from "./SmilesDialog";
import Modal from "./Modal";
import ImageFlows, { figureActionsFor, type ImageFlowsHandle, type LectureImageSource } from "./ImageFlows";
import VideoDialog, { type WhiteboardVideo } from "./VideoDialog";
import { clock, parseVideoLine, videoLine, type VideoRef } from "../figure/video";
import { hydrateVideos } from "../editor/videoBlock";
import { useVoice, type VoiceAccess } from "./useVoice";
import { editorVoiceContext } from "../agent/voiceServices";
import { boardMarkdownForCopy, boardPlainText } from "../lib/boardCopy";
import { copyText } from "../lib/clipboard";
import { MARK_ICON, MARK_LABEL, SEVERITY_LABEL, locateActive, type RedPenMark } from "../session/annotations";
import PdfFlows, { type PdfFlowsHandle } from "../pdf/PdfFlows";
import type { WhiteboardPdf } from "../pdf/boardPdf";
import { classifyLink, linkAtCol, linkNoticeText, type LinkTarget } from "../editor/linkTarget";
import type { WhiteboardLinks } from "../session/boardLinks";
import { openExternal } from "../platform/openExternal";
import { openLocalPath, revealLocalPath } from "../platform/openLocal";
import { videoMime } from "../figure/video";
import { loadSourceImage } from "../pdf/sourceImage";
import { boardDropRejectText, boardFileOf, onBoardDragOver, onBoardDrop, type BoardFile } from "./boardDrop";
import { BlockRegistry, buildInteractiveBlock, RunLimiter, type InteractiveHost } from "../interactive/block";
import { interactiveMarkdown, parseInteractiveRef } from "../interactive/paths";
import InteractiveViewer, { type ViewerTarget } from "../interactive/InteractiveViewer";
import type { WhiteboardInteractive } from "../session/boardInteractive";
import ConfirmDialog from "../app/ConfirmDialog";

/** 化學編輯視窗（含 RDKit、Ketcher）很大，用到時才載入 */
const ChemEditor = lazy(() => import("../chem/ChemEditor"));

type Range = { from: number; to: number };
type DialogState =
  | { type: "math" | "chem"; range?: Range; initial?: { tex: string; display: boolean } }
  | { type: "mermaid"; range?: Range; initial?: string }
  | { type: "table"; range?: Range; initial?: string }
  | { type: "smiles"; range?: Range; initial?: string }
  | { type: "figure"; range?: Range; initialSvg?: string; caption?: string }
  | { type: "chemfig"; range?: Range; initialSvg?: string; caption?: string }
  | { type: "video"; range?: Range; initial?: VideoRef; file?: File }
  /** AI 做的動畫（SPEC §11.3）：不能用圖案視窗編輯，只顯示說明 */
  | { type: "animation"; seconds: number | null };

/** 紅筆（SPEC §10）：標記存在這一刷，白板只負責顯示 */
export interface WhiteboardRedPen {
  marks: RedPenMark[];
  onDismiss(id: string): void;
  onRestore(id: string): void;
}

const RED_PEN_VISIBLE_KEY = "wb.redPenVisible";
function loadRedPenVisible(): boolean {
  try {
    return localStorage.getItem(RED_PEN_VISIBLE_KEY) !== "0";
  } catch {
    return true;
  }
}

export interface WhiteboardProps {
  workspaceKey: string;
  initialText: string;
  initialCheckpoints: Checkpoint[];
  /** 上次存下的復原紀錄（undo.json）：重新打開後還能復原、重做 */
  initialUndo?: UndoSnapshot;
  locked: boolean;
  /** 鎖住時顯示的說明（預設是「AI 正在使用白板」） */
  lockMessage?: string;
  resolveAsset(path: string): string | undefined;
  getFigure(path: string): string | undefined;
  addFigure(path: string, svg: string): void;
  figureAi: FigureAi | null;
  subjectHint: string;
  /** 化合物名稱查詢（PubChem）；設定中關閉時不提供 */
  chemLookup?: (name: string) => Promise<CompoundHit>;
  redPen?: WhiteboardRedPen;
  /** 「📘 從講義插入」的圖片來源（SPEC §11） */
  lectureImages?: LectureImageSource;
  /** 白板裡的影片（SPEC §9.2）：播放、插入的來源；沒給時不顯示「🎬 影片」 */
  video?: WhiteboardVideo;
  onChange(c: BoardChange): void;
  onReady(b: BoardController | null): void;
  /** 語音輸入用哪一層（設定）；沒給時用瀏覽器內建 */
  voice?: VoiceAccess;
  /** 白板上的 PDF（SPEC §11.5）：插入、打開原頁；沒給時不顯示「📄 插入 PDF」 */
  pdf?: WhiteboardPdf;
  /** 動畫的旁白（SPEC §11.6）：讀這一刷 voice/ 的聲音、補配音；沒給時旁白用系統語音現唸 */
  narration?: WhiteboardNarration;
  /** 白板裡的互動網頁（SPEC §9.3）：讀網頁、預覽圖、存進度、操作回報；沒給時只顯示圖說 */
  interactive?: WhiteboardInteractive;
  /** 連到這個對話裡的檔案（SPEC §9.4）：圖、影片、其他檔案；沒給時這類連結不能開 */
  links?: WhiteboardLinks;
}


export default function Whiteboard(p: WhiteboardProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef<BoardController | null>(null);
  const readRef = useRef<HTMLDivElement>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [readMode, setReadMode] = useState(false);
  const [readHtml, setReadHtml] = useState("");
  const [voiceHelp, setVoiceHelp] = useState(false);
  const [redPenVisible, setRedPenVisible] = useState(loadRedPenVisible);
  const [redPenOpen, setRedPenOpen] = useState(false);
  /** 📷 截圖到白板失敗、拖了白板不收的檔案的說明 */
  const [notice, setNotice] = useState<{ title: string; text: string } | null>(null);
  const imagesRef = useRef<ImageFlowsHandle | null>(null);
  const pdfRef = useRef<PdfFlowsHandle | null>(null);
  const propsRef = useRef(p);
  propsRef.current = p;
  /** 互動網頁的大視窗（⛶ 放大、連結開的網頁；SPEC §9.3、§9.4） */
  const [viewer, setViewer] = useState<ViewerTarget | null>(null);
  /** 互動網頁要確認的事（↻ 重新開始時清掉存的進度） */
  const [ask, setAsk] = useState<{ message: string; resolve(ok: boolean): void } | null>(null);
  /** 同一份白板同時在跑的互動網頁（換白板時換一個） */
  const limiterRef = useRef<RunLimiter>(new RunLimiter());
  /** 同一份白板的區塊：閱讀模式、大視窗開著同一個嵌入時停下（換白板時換一個） */
  const registryRef = useRef<BlockRegistry>(new BlockRegistry());
  /** 連結開的圖、影片（SPEC §9.4） */
  const [fileView, setFileView] = useState<{ kind: "image" | "video"; name: string; url: string; release(): void } | null>(null);
  /** 連到其他資料夾的本機檔案：先確認（SPEC §9.4） */
  const [localAsk, setLocalAsk] = useState<Extract<LinkTarget, { kind: "local" }> | null>(null);

  /** 點了白板上的連結（閱讀模式直接點、編輯時 Ctrl＋點、預覽區塊裡的連結直接點）：照 SPEC §9.4 開到該去的地方 */
  const openLink = (href: string) => {
    const t = classifyLink(href);
    const P = propsRef.current;
    const fail = (e: unknown) => setNotice({ title: "🔗 開啟連結", text: (e as Error).message });
    const name = (p: string) => p.split("/").pop() || p;
    switch (t.kind) {
      case "web":
        void openExternal(t.url).catch(fail);
        return;
      case "pdf":
        if (P.pdf) pdfRef.current?.openPage(t.path, t.page ?? 1);
        else setNotice({ title: "🔗 開啟連結", text: "這裡不能開 PDF。" });
        return;
      case "html": {
        const host = interactiveHost();
        if (!host) return setNotice({ title: "🔗 開啟連結", text: "這裡不能開網頁。" });
        // 標題：檔名去掉 .html 與 interactive/ 檔名後面的 4 碼
        const base = name(t.path).replace(/[.]html?$/i, "");
        const title = t.interactive ? base.replace(/-[a-z0-9]{4}$/, "") : base;
        setViewer({ ref: { path: t.path, params: t.params, paramsKey: t.paramsKey }, caption: title, noSave: !t.interactive });
        return;
      }
      case "image":
      case "video": {
        const links = P.links;
        if (!links) return setNotice({ title: "🔗 開啟連結", text: "這裡不能開檔案。" });
        void links
          .media(t.path, t.kind === "video" ? videoMime(t.path) : "")
          .then((m) => {
            if (!m) return setNotice({ title: "🔗 開啟連結", text: `找不到這個檔案：${t.path}` });
            setFileView((old) => {
              old?.release();
              return { kind: t.kind as "image" | "video", name: name(t.path), url: m.url, release: m.release };
            });
          })
          .catch(fail);
        return;
      }
      case "file": {
        const links = P.links;
        if (!links) return setNotice({ title: "🔗 開啟連結", text: "這裡不能開檔案。" });
        void (async () => {
          if (!(await links.exists(t.path))) return setNotice({ title: "🔗 開啟連結", text: `找不到這個檔案：${t.path}` });
          const r = await links.openCopy(t.path);
          if (r === "opened") setNotice({ title: "🔗 開啟連結", text: `已經用預設的軟體打開「${name(t.path)}」。這是複本，改了不會存回筆記。` });
        })().catch(fail);
        return;
      }
      case "blocked":
        setNotice({ title: "🔗 開啟連結", text: `為了安全，「${name(t.path)}」這種檔案不開：只開文件、圖、聲音、影片、網頁（執行檔、腳本等點了可能直接執行）。` });
        return;
      case "local":
        setLocalAsk(t);
        return;
      case "none":
        if (t.reason !== "頁內的連結") setNotice({ title: "🔗 開啟連結", text: linkNoticeText(t.reason, href) });
        return;
    }
  };

  /** 互動網頁的區塊要用的（沒有互動網頁功能時 null） */
  const interactiveHost = (): InteractiveHost | null => {
    const it = propsRef.current.interactive;
    if (!it) return null;
    return {
      html: (path) => it.read(path),
      preview: (path) => it.preview(path),
      states: it.states,
      report: (caption, path, text) => it.report(caption, path, text),
      enlarge: (ref, caption) => setViewer({ ref, caption }),
      registry: registryRef.current,
      confirm: (message) => new Promise<boolean>((resolve) => setAsk({ message, resolve })),
      limiter: limiterRef.current,
      server: it.server,
    };
  };
  /** 把互動網頁的區塊放進 el；回傳拿掉時要做的事 */
  const mountInteractive = (el: HTMLElement, target: string, caption: string, scope: "board" | "read"): (() => void) | null => {
    const ref = parseInteractiveRef(target);
    const host = interactiveHost();
    if (!ref || !host) return null;
    const block = buildInteractiveBlock(ref, caption, host, { mode: "inline", scope });
    el.appendChild(block.el);
    return block.destroy;
  };

  useEffect(() => {
    limiterRef.current = new RunLimiter();
    registryRef.current = new BlockRegistry();
    const board = new BoardController({
      parent: hostRef.current!,
      initialText: p.initialText,
      checkpoints: p.initialCheckpoints,
      initialUndo: p.initialUndo,
      handlers: {
        resolveAsset: (path) => propsRef.current.resolveAsset(path),
        edit: (kind, from, to, content, extra) => openEditor(kind, from, to, content, extra),
        // 圖片上的按鈕：✂ 裁切、🪄 AI 微調、🏷 重新標註（依圖檔來源）。預覽建立後不會因為鎖定狀態改變而重畫，
        // 所以按鈕一律顯示，AI 正在使用白板時按了不動作
        figureActions: (path) => figureActionsFor(propsRef.current.getFigure(path), !!propsRef.current.figureAi, propsRef.current.figureAi?.canGenerate ?? false),
        figureAction: (action, from, to, path, caption) => {
          if (!propsRef.current.locked) imagesRef.current?.figureAction(action, from, to, path, caption);
        },
        media: (path) => propsRef.current.video?.media(path) ?? Promise.resolve(null),
        animatedFigure: (path) => {
          const svg = propsRef.current.getFigure(path);
          return svg && isAnimatedFigure(svg) ? inlineAnimation(svg) : null;
        },
        // 有旁白的動畫（SPEC §11.6）：「🔊 有旁白播放」、字幕、「🔄 配音」
        narration: (path) => narrationControl(path, (x) => propsRef.current.getFigure(x), propsRef.current.narration, DEFAULT_SETTINGS),
        // 📷 截圖到白板（SPEC §11.5）：截下這個時間點的畫面，開裁切視窗，放在影片下面
        videoSnapshot: (src, time, after) => {
          const video = propsRef.current.video;
          if (!video || propsRef.current.locked) return;
          void loadSourceImage({ kind: "video", path: src, time }, { media: (path) => video.media(path) })
            .then((img) => {
              if (!img) throw new Error("截不到這個畫面（影片格式不支援或讀取逾時）");
              const name = src.split("/").pop() ?? src;
              imagesRef.current?.openSource(img, { kind: "video", path: src, time, name }, `影片截圖 ${clock(time)}`, after);
            })
            .catch((e: unknown) => setNotice({ title: "📷 截圖到白板", text: (e as Error).message }));
        },
        // 互動網頁（SPEC §9.3）：隔離的 iframe，捲到看得見時自動載入
        interactive: (el, target, caption) => mountInteractive(el, target, caption, "board"),
      },
      redPen: { dismiss: (id) => propsRef.current.redPen?.onDismiss(id) },
      onChange: (c) => propsRef.current.onChange(c),
    });
    boardRef.current = board;
    p.onReady(board);
    // 貼上或拖曳檔案到白板：PDF 開「📄 插入 PDF」、影片開「🎬 影片」、圖片開「插入圖片」（boardDrop.ts）
    const host = hostRef.current!;
    const can = () => ({ pdf: !!propsRef.current.pdf, video: !!propsRef.current.video, html: !!propsRef.current.interactive });
    const openBoardFile = (f: BoardFile) => {
      if (f.kind === "pdf") pdfRef.current?.openFile(f.file);
      else if (f.kind === "video") setDialog({ type: "video", file: f.file });
      else if (f.kind === "html") {
        // 網頁：複製到 interactive/，放在游標那一行（SPEC §9.3）
        const it = propsRef.current.interactive;
        if (!it) return;
        const name = f.file.name.replace(/\.html?$/i, "");
        void it
          .importFile(f.file)
          .then((path) => {
            if (propsRef.current.locked) return setNotice({ title: "🧪 互動網頁", text: "AI 正在使用白板，網頁已經存好，但沒有放上白板；請等 AI 完成後再拖一次。" });
            boardRef.current?.insertBlock(interactiveMarkdown(path, name), "import", `互動網頁：${name}`);
          })
          .catch((e: unknown) => setNotice({ title: "🧪 互動網頁", text: (e as Error).message }));
      } else imagesRef.current?.openFile(f.file);
    };
    const onPaste = (e: ClipboardEvent) => {
      const f = boardFileOf(e.clipboardData?.files, can());
      if (!f || propsRef.current.locked) return;
      e.preventDefault();
      e.stopPropagation();
      openBoardFile(f);
    };
    const onDragOver = (e: DragEvent) => onBoardDragOver(e, !!propsRef.current.locked);
    const onDrop = (e: DragEvent) =>
      onBoardDrop(
        e,
        { ...can(), locked: !!propsRef.current.locked },
        { open: openBoardFile, reject: (files) => setNotice({ title: "拖檔案到白板", text: boardDropRejectText(files, can()) }) },
      );
    // 白板的連結（SPEC §9.4）：預覽區塊裡畫好的連結（表格、圖說）直接點；原始碼裡的連結 Ctrl（⌘）＋點
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest?.("a[href]");
      if (a && host.contains(a)) {
        e.preventDefault();
        e.stopPropagation();
        openLink(a.getAttribute("href") ?? "");
        return;
      }
      if (!(e.ctrlKey || e.metaKey)) return;
      const pos = board.view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos == null) return;
      const line = board.view.state.doc.lineAt(pos);
      const href = linkAtCol(line.text, pos - line.from);
      if (!href) return;
      e.preventDefault();
      e.stopPropagation();
      openLink(href);
    };
    host.addEventListener("paste", onPaste, true);
    host.addEventListener("dragover", onDragOver);
    host.addEventListener("drop", onDrop, true);
    host.addEventListener("click", onClick, true);
    return () => {
      host.removeEventListener("paste", onPaste, true);
      host.removeEventListener("dragover", onDragOver);
      host.removeEventListener("drop", onDrop, true);
      host.removeEventListener("click", onClick, true);
      voice.cancel();
      // 只看不改就不補 diff 點（補了會變成一次儲存、推進版本號，讓別的分頁誤判衝突）
      if (board.editedSinceLoad) board.flushTyping();
      board.destroy();
      boardRef.current = null;
      propsRef.current.onReady(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.workspaceKey]);

  // AI 使用白板時停止語音輸入（避免語音文字插進 AI 正在改的白板）
  useEffect(() => {
    if (p.locked) voice.cancel();
  }, [p.locked]);

  useEffect(() => {
    boardRef.current?.setLocked(p.locked);
  }, [p.locked]);

  // 紅筆：標記與顯示開關（白板重新掛載時也要重新設定）
  const redPenMarks = p.redPen?.marks;
  useEffect(() => {
    boardRef.current?.setRedPen(redPenMarks ?? []);
  }, [redPenMarks, p.workspaceKey]);
  useEffect(() => {
    boardRef.current?.setRedPenVisible(redPenVisible);
    try {
      localStorage.setItem(RED_PEN_VISIBLE_KEY, redPenVisible ? "1" : "0");
    } catch {
      /* 私密模式：只在這次有效 */
    }
  }, [redPenVisible, p.workspaceKey]);

  useEffect(() => {
    if (!readMode) return;
    setReadHtml(renderMarkdown(boardRef.current?.getText() ?? "", p.resolveAsset));
  }, [readMode, p]);
  useEffect(() => {
    if (!readMode || !readRef.current) return;
    void hydrate(readRef.current);
    // 有旁白的動畫（SPEC §11.6）：換成內嵌的 SVG 與控制列（「🔊 有旁白播放」、字幕）；圖被拿掉時旁白自己停
    hydrateNarratedAnimations(readRef.current, (x) => propsRef.current.getFigure(x), propsRef.current.narration);
    // 影片：換成播放器；離開閱讀模式或內容改變時釋放
    const releaseVideos = hydrateVideos(readRef.current, { media: (path) => propsRef.current.video?.media(path) ?? Promise.resolve(null) });
    // 互動網頁（SPEC §9.3）：自成一段的換成隔離的區塊，句子裡的換成連結（點了開大視窗）
    const releases: Array<() => void> = [];
    readRef.current.querySelectorAll<HTMLElement>(".wb-interactive-slot").forEach((slot) => {
      const target = slot.dataset.target ?? "";
      const caption = slot.dataset.caption ?? "";
      const para = slot.parentElement;
      const alone = para?.tagName === "P" && para.childNodes.length === 1;
      if (alone) {
        const holder = document.createElement("div");
        const release = mountInteractive(holder, target, caption, "read");
        if (!release) return;
        para.replaceWith(holder);
        // 拿掉時放回原本的段落（React 開發模式會把效果跑兩次：第二次還找得到）
        releases.push(() => {
          release();
          if (holder.isConnected) holder.replaceWith(para);
        });
      } else {
        const a = document.createElement("a");
        a.href = target;
        a.textContent = `🧪 ${caption}`;
        slot.replaceWith(a);
      }
    });
    return () => {
      releaseVideos();
      releases.splice(0).forEach((r) => r());
    };
  }, [readHtml, readMode]);
  // 閱讀模式時，即時預覽（藏起來的編輯器）裡的互動網頁停下；回到編輯時接著跑（子 agent 複查 P2）
  useEffect(() => {
    registryRef.current.setReading(readMode);
  }, [readMode, p.workspaceKey]);

  function openEditor(kind: BlockKind, from: number, to: number, content: string, extra?: string) {
    if (propsRef.current.locked) return; // AI 正在使用白板
    const range = { from, to };
    if (kind === "figure") {
      const svg = propsRef.current.getFigure(extra ?? "");
      // AI 做的動畫：圖案視窗改不了（會變成靜態圖），請 AI 修改
      if (isAnimatedFigure(svg)) return setDialog({ type: "animation", seconds: figureAnimationSeconds(svg) });
      // 化學圖用化學編輯視窗開啟，其他圖用圖案視窗
      const type = svg && readFigureMeta(svg)?.origin === "chem" ? "chemfig" : "figure";
      setDialog({ type, range, initialSvg: svg, caption: content });
    }
    else if (kind === "math" || kind === "inline-math") {
      const isChem = parseChemTex(content) !== null;
      setDialog({ type: isChem ? "chem" : "math", range, initial: { tex: content.trim(), display: kind === "math" } });
    } else if (kind === "mermaid") setDialog({ type: "mermaid", range, initial: content });
    else if (kind === "table") setDialog({ type: "table", range, initial: content });
    else if (kind === "smiles") setDialog({ type: "smiles", range, initial: content.trim() });
    else if (kind === "video") {
      const ref = parseVideoLine(extra ?? "");
      if (ref && propsRef.current.video) setDialog({ type: "video", range, initial: ref });
    }
  }

  const board = () => boardRef.current!;
  const put = (text: string, block: boolean, source: Parameters<BoardController["insertBlock"]>[1], note: string, range?: Range) => {
    // 修改既有內容後不把焦點放回編輯器，剛改好的區塊才會顯示渲染結果而不是原始碼
    if (range) board().replaceRange(range.from, range.to, text, source, note, { focus: false });
    else if (block) board().insertBlock(text, source, note);
    else board().insertInline(text, source, note);
    setDialog(null);
  };

  const saveMath = (r: MathResult, range?: Range) => {
    let text: string;
    if (r.display) {
      text = `$$\n${r.tex}\n$$`;
      if (range) {
        // 句中公式改成「獨立一行」：前後還有文字時要斷行，$$ 才會獨立成一行
        const doc = board().view.state.doc;
        const before = doc.sliceString(doc.lineAt(range.from).from, range.from);
        const after = doc.sliceString(range.to, doc.lineAt(range.to).to);
        if (before.trim()) text = `\n${text}`;
        if (after.trim()) text = `${text}\n`;
      }
    } else {
      // 句中公式只能是一行
      text = `$${r.tex.replace(/\s*\n\s*/g, " ")}$`;
    }
    put(text, r.display, r.kind === "chem" ? "chem" : "math", r.kind === "chem" ? "化學式" : "數學式", range);
  };

  const saveFigure = (svg: string, caption: string, range?: Range) => {
    const path = newFigurePath("fig");
    p.addFigure(path, svg);
    put(figureMarkdown(path, caption), true, "figure", `圖案：${caption}`, range);
  };

  // ---- 語音輸入（SPEC §12.6：瀏覽器內建，或 AI 語音辨識）----
  const voice = useVoice(
    p.voice,
    (text) => {
      const b = boardRef.current;
      if (!b || propsRef.current.locked) return;
      b.insertInline(text, "voice", "語音輸入");
    },
    // AI 語音辨識的前後文（SPEC §12.6）：插入位置（游標或選取範圍）前 150 字、後 50 字
    () => {
      const st = boardRef.current?.view.state;
      return st ? editorVoiceContext(st) : undefined;
    },
  );
  useEffect(() => {
    if (voice.error) setVoiceHelp(true);
  }, [voice.error]);

  const wrapSel = (before: string, after = before) => {
    const v = board().view;
    const sel = v.state.selection.main;
    const text = v.state.sliceDoc(sel.from, sel.to) || "文字";
    v.dispatch({ changes: { from: sel.from, to: sel.to, insert: `${before}${text}${after}` }, selection: { anchor: sel.from + before.length, head: sel.from + before.length + text.length } });
    v.focus();
  };
  const linePrefix = (prefix: string) => {
    const v = board().view;
    const line = v.state.doc.lineAt(v.state.selection.main.head);
    const stripped = line.text.replace(/^(#{1,6}\s|[-*]\s|\d+\.\s)/, "");
    v.dispatch({ changes: { from: line.from, to: line.to, insert: prefix + stripped } });
    v.focus();
  };

  const activeCount = p.redPen?.marks.filter((m) => m.status === "active").length ?? 0;
  const tb = (label: string, title: string, onClick: () => void, cls = "") => (
    <button type="button" className={`tb ${cls}`} title={title} onMouseDown={(e) => e.preventDefault()} onClick={onClick} disabled={p.locked}>
      {label}
    </button>
  );

  return (
    <section className="whiteboard">
      <div className="toolbar" role="toolbar" aria-label="白板工具列">
        <div className="tb-group">
          {tb("↶", "復原", () => board().undo())}
          {tb("↷", "重做", () => board().redo())}
          {/* AI 工作中（鎖住）也可以按：只能尋找、不能取代 */}
          <button type="button" className="tb" title="尋找、取代（Ctrl+F；直接取代 Ctrl+H）" onMouseDown={(e) => e.preventDefault()} onClick={() => board().openSearch()}>
            🔍 尋找
          </button>
        </div>
        <div className="tb-group">
          {tb("H", "標題", () => linePrefix("### "))}
          {tb("B", "粗體", () => wrapSel("**"), "bold")}
          {tb("•", "條列", () => linePrefix("- "))}
        </div>
        <div className="tb-group">
          {tb("∑ 數學式", "數學式（MathLive 數學鍵盤）", () => setDialog({ type: "math" }))}
          {tb("⚗ 化學式", "化學方程式（\\ce）", () => setDialog({ type: "chem" }))}
          {tb("⬡ 結構式", "有機分子結構式（SMILES）", () => setDialog({ type: "smiles" }))}
          {tb("⚗ 化學圖", "反應式、反應機構（電子箭頭）、Newman／椅式／Fischer／Haworth 投影式", () => setDialog({ type: "chemfig" }))}
        </div>
        <div className="tb-group">
          {tb("✎ 圖案", "圖案編輯視窗：手繪、幾何形狀、坐標軸、圖片、AI 產圖", () => setDialog({ type: "figure" }))}
          <label className={`tb file ${p.locked ? "disabled" : ""}`} title="插入圖片（選檔；也可以直接在白板上貼上或拖曳圖片檔）">
            🖼 插入圖片
            <input
              type="file"
              accept="image/*,.heic,.heif"
              hidden
              disabled={p.locked}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) imagesRef.current?.openFile(f);
              }}
            />
          </label>
          {p.lectureImages && tb(p.lectureImages.label ?? "📘 從講義插入", p.lectureImages.tip ?? "從這個專案的講義挑一張圖插入", () => imagesRef.current?.openLecturePicker())}
          {p.video && tb("🎬 影片", "插入影片：電腦裡的影片檔、這一講的影片、對話附件的影片、線上影片網址（也可以把影片檔拖到白板上）", () => setDialog({ type: "video" }))}
          {p.pdf && tb("📄 插入 PDF", "插入 PDF（老師的講義等）：放頁面（可以在上面手寫）、轉成文字、框選一塊，或只放連結（也可以把 PDF 檔拖到白板上）", () => pdfRef.current?.openPicker())}
          {tb("⧉ 工具圖", "流程圖、心智圖、樹狀圖…（Mermaid）", () => setDialog({ type: "mermaid" }))}
          {tb("▦ 表格", "表格", () => setDialog({ type: "table" }))}
        </div>
        <div className="tb-group">
          {tb(
            voice.state === "listening" ? (voice.mode === "asr" ? "⏹ 錄音中…（再按一下結束）" : "⏺ 聆聽中…") : voice.state === "transcribing" ? "⏳ 辨識中…（再按一下取消）" : "🎤 語音",
            voice.mode === "asr" ? "語音輸入：錄音後送 AI 語音辨識（再按一下結束錄音）" : "語音輸入（中文，瀏覽器內建）",
            voice.toggle,
            voice.state !== "idle" ? "rec" : "",
          )}
          <button type="button" className={`tb ${readMode ? "on" : ""}`} onClick={() => setReadMode((v) => !v)} title="閱讀模式：整份渲染後的筆記">
            {readMode ? "✏️ 回到編輯" : "👁 閱讀模式"}
          </button>
          {/* 一鍵複製整份白板（AI 工作中也可以按：只讀不改） */}
          <CopyMenu getText={() => boardRef.current?.view.state.doc.toString() ?? ""} />
        </div>
        {p.redPen && (
          <div className="tb-group">
            <button
              type="button"
              className={`tb redpen-tb ${redPenOpen ? "on" : ""} ${redPenVisible ? "" : "off"}`}
              title="紅筆批改：開關顯示、看所有標記"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setRedPenOpen((v) => !v)}
            >
              🖍 紅筆{activeCount ? ` (${activeCount})` : ""}
            </button>
          </div>
        )}
      </div>

      {p.redPen && redPenOpen && (
        <RedPenPanel
          redPen={p.redPen}
          text={boardRef.current?.getText() ?? ""}
          visible={redPenVisible}
          onVisible={setRedPenVisible}
          onJump={(id) => {
            setReadMode(false);
            setRedPenVisible(true);
            setRedPenOpen(false);
            // 等顯示開關生效後再捲過去
            setTimeout(() => boardRef.current?.revealMark(id), 0);
          }}
          onClose={() => setRedPenOpen(false)}
        />
      )}

      {p.locked && <div className="lock-banner">{p.lockMessage ?? "🤖 AI 正在使用白板，請稍候…"}</div>}
      {voice.notice && (
        <div className="composer-notice warn small" role="status">
          <span>{voice.notice}</span>
          <button type="button" className="icon-btn small" aria-label="關閉" onClick={voice.clearNotice}>
            ✕
          </button>
        </div>
      )}

      <div className="board-scroll">
        <div ref={hostRef} className="board-host" style={{ display: readMode ? "none" : undefined }} />
        {readMode && (
          <div
            ref={readRef}
            className="read-view md"
            onClick={(e) => {
              // 連結（SPEC §9.4）：照目的地開，不讓 App 的視窗換頁
              const a = (e.target as HTMLElement).closest?.("a[href]");
              if (!a) return;
              e.preventDefault();
              openLink(a.getAttribute("href") ?? "");
            }}
            dangerouslySetInnerHTML={{ __html: readHtml || '<p class="muted">白板是空的。</p>' }}
          />
        )}
      </div>

      {dialog?.type === "math" || dialog?.type === "chem" ? (
        <MathDialog kind={dialog.type} initial={dialog.initial} onClose={() => setDialog(null)} onSave={(r) => saveMath(r, dialog.range)} />
      ) : null}
      {dialog?.type === "mermaid" && (
        <MermaidDialog initial={dialog.initial} onClose={() => setDialog(null)} onSave={(code) => put("```mermaid\n" + code + "\n```", true, "mermaid", "工具圖", dialog.range)} />
      )}
      {dialog?.type === "table" && <TableDialog initial={dialog.initial} onClose={() => setDialog(null)} onSave={(md) => put(md, true, "table", "表格", dialog.range)} />}
      {dialog?.type === "video" && p.video && (
        <VideoDialog
          source={p.video}
          initial={dialog.initial}
          file={dialog.file}
          onClose={() => setDialog(null)}
          onSave={(ref) => {
            // AI 剛開始使用白板：視窗留著，等 AI 用完再按一次（已經複製好的影片不會再複製）
            if (propsRef.current.locked) throw new Error("AI 正在使用白板，等 AI 用完再按「完成並存檔」。");
            put(videoLine(ref), true, "video", `影片：${ref.caption || ref.src}`, dialog.range);
          }}
        />
      )}
      {dialog?.type === "smiles" && (
        <SmilesDialog initial={dialog.initial} onClose={() => setDialog(null)} onSave={(s) => put("```smiles\n" + s + "\n```", true, "smiles", "結構式", dialog.range)} />
      )}
      {dialog?.type === "figure" && (
        <div className="modal-backdrop">
          <div className="modal figure-modal" role="dialog" aria-label="圖案編輯">
            <div className="modal-head">
              <h3>✎ 圖案編輯</h3>
            </div>
            <FigureEditor
              initialSvg={dialog.initialSvg}
              initialCaption={dialog.caption}
              ai={p.figureAi}
              subjectHint={p.subjectHint}
              onCancel={() => setDialog(null)}
              onSave={(svg, caption) => saveFigure(svg, caption, dialog.range)}
            />
          </div>
        </div>
      )}
      {dialog?.type === "chemfig" && (
        <Suspense
          fallback={
            <div className="modal-backdrop">
              <div className="modal">
                <div className="modal-body muted">化學編輯視窗載入中…</div>
              </div>
            </div>
          }
        >
          <ChemEditor
            initialSvg={dialog.initialSvg}
            initialCaption={dialog.caption}
            lookup={p.chemLookup}
            onCancel={() => setDialog(null)}
            onSave={(svg, caption) => saveFigure(svg, caption, dialog.range)}
          />
        </Suspense>
      )}
      {dialog?.type === "animation" && (
        <Modal title="🎞 動畫" onClose={() => setDialog(null)} footer={<button type="button" className="btn primary" onClick={() => setDialog(null)}>知道了</button>}>
          <p>這是 AI 做的動畫{dialog.seconds ? `（一輪 ${dialog.seconds} 秒）` : ""}，不能用圖案視窗編輯。</p>
          <p>想改的話可以請 AI 修改，例如「慢一點」「加上速度的箭頭」「標出最高點」。</p>
          <p className="muted small">圖下面的 ⏸ 可以暫停、⟲ 從頭播放。</p>
        </Modal>
      )}
      <ImageFlows
        ref={imagesRef}
        board={() => boardRef.current}
        getFigure={(path) => propsRef.current.getFigure(path)}
        addFigure={(path, svg) => propsRef.current.addFigure(path, svg)}
        figureAi={p.figureAi}
        subjectHint={p.subjectHint}
        lecture={p.lectureImages}
        heicToJpeg={p.pdf?.tasks ? (heic, signal) => p.pdf!.tasks!().heicToJpeg(heic, signal) : undefined}
        locked={() => propsRef.current.locked}
        sourceImage={(from, signal) => {
          const pdf = propsRef.current.pdf;
          return loadSourceImage(
            from,
            {
              pdfBytes: pdf ? (path) => pdf.bytes(path) : undefined,
              media: propsRef.current.video ? (path) => propsRef.current.video!.media(path) : undefined,
              // 整理過的 PDF 頁：用同一個角度再整理一次（App 的 Python）
              cleanScan: pdf?.tasks ? (image, angle, sig) => pdf.tasks!().cleanScan(image, sig, angle) : undefined,
            },
            signal,
          );
        }}
      />
      {p.pdf && (
        <PdfFlows
          ref={pdfRef}
          board={() => boardRef.current}
          pdf={p.pdf}
          addFigure={(path, svg) => propsRef.current.addFigure(path, svg)}
          figureAi={p.figureAi}
          locked={() => propsRef.current.locked}
          openRegion={(img, from, caption) => imagesRef.current?.openSource(img, from, caption)}
        />
      )}
      {viewer && interactiveHost() && (
        <InteractiveViewer
          target={viewer}
          host={interactiveHost()!}
          onClose={() => setViewer(null)}
        />
      )}
      {fileView && (
        <Modal
          title={`🔗 ${fileView.name}`}
          wide
          onClose={() => {
            fileView.release();
            setFileView(null);
          }}
        >
          {fileView.kind === "image" ? <img className="link-file-view" src={fileView.url} alt={fileView.name} /> : <video className="link-file-view" src={fileView.url} controls playsInline />}
        </Modal>
      )}
      {localAsk && (
        <Modal
          title={localAsk.isDir ? "🔗 開啟電腦裡的資料夾" : "🔗 開啟電腦裡的檔案"}
          onClose={() => setLocalAsk(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setLocalAsk(null)}>
                取消
              </button>
              {!localAsk.isDir && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const path = localAsk.path;
                    setLocalAsk(null);
                    void revealLocalPath(path).catch((e: unknown) => setNotice({ title: "🔗 開啟連結", text: (e as Error).message }));
                  }}
                >
                  在檔案總管顯示
                </button>
              )}
              {!localAsk.blocked && (
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    const path = localAsk.path;
                    setLocalAsk(null);
                    void openLocalPath(path).catch((e: unknown) => setNotice({ title: "🔗 開啟連結", text: (e as Error).message }));
                  }}
                >
                  {localAsk.isDir ? "用檔案總管開啟" : /\.html?$/i.test(localAsk.path) ? "用瀏覽器開啟" : "用預設的軟體開啟"}
                </button>
              )}
            </>
          }
        >
          <p>這個連結指到這台電腦裡的{localAsk.isDir ? "資料夾" : "檔案"}：</p>
          <p>
            <code className="link-local-path">{localAsk.path}</code>
          </p>
          {localAsk.blocked ? (
            <p className="warn">為了安全，這種檔案不開（只開文件、圖、聲音、影片、網頁；執行檔、腳本等點了可能直接執行），只能在檔案總管顯示。</p>
          ) : (
            <p className="muted small">白板的內容可能是 AI 寫的或學習包帶的：不認得的檔案請不要開。</p>
          )}
        </Modal>
      )}
      {ask && (
        <ConfirmDialog
          title="🧪 互動模擬"
          message={ask.message}
          onCancel={() => {
            ask.resolve(false);
            setAsk(null);
          }}
          onConfirm={() => {
            ask.resolve(true);
            setAsk(null);
          }}
        />
      )}
      {notice && (
        <Modal title={notice.title} onClose={() => setNotice(null)} footer={<button type="button" className="btn primary" onClick={() => setNotice(null)}>知道了</button>}>
          <p>{notice.text}</p>
        </Modal>
      )}
      {voiceHelp && (
        <Modal
          title="🎤 語音輸入"
          onClose={() => {
            setVoiceHelp(false);
            voice.clearError();
          }}
        >
          <p>{voice.error ?? "這個瀏覽器（或 App 內嵌的網頁元件）不支援網頁語音辨識，或麥克風權限被拒絕。"}</p>
          <p>也可以改用系統內建的聽寫：</p>
          <ul>
            <li>iPad：點白板後，按螢幕鍵盤上的 🎤 麥克風。</li>
            <li>Windows：點白板後按 Win + H。</li>
            <li>Mac：點白板後連按兩下 Fn（或 🌐）鍵。</li>
          </ul>
          <p className="muted small">系統聽寫打出來的字會被記成「手打」。</p>
        </Modal>
      )}
    </section>
  );
}

/**
 * 「📋 複製 ▾」：整份白板複製成 Markdown（含 **、## 這類符號）或純文字（SPEC §11）。
 * 圖片、影片、PDF 換成「〔圖：說明〕」這類說明；紅筆標記不複製。
 */
function CopyMenu(props: { getText(): string }) {
  /** 選單的位置：工具列會左右捲動（overflow），選單用 fixed 定位在按鈕下方，才不會被切掉 */
  const [open, setOpen] = useState<{ top: number; left: number } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(null), 2000);
    return () => clearTimeout(t);
  }, [done]);
  const copy = async (kind: "md" | "plain") => {
    setOpen(null);
    const text = props.getText();
    try {
      await copyText(kind === "md" ? boardMarkdownForCopy(text) : boardPlainText(text));
      setDone(kind === "md" ? "✓ 已複製 Markdown" : "✓ 已複製純文字");
    } catch (e) {
      setDone(`複製失敗：${(e as Error).message}`);
    }
  };
  return (
    <div className="tb-menu-wrap" ref={ref}>
      <button
        type="button"
        className="tb"
        title="複製整份白板的文字（圖片、影片、PDF 換成說明）"
        aria-haspopup="menu"
        aria-expanded={!!open}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setOpen((v) => (v ? null : { top: r.bottom + 4, left: r.left }));
        }}
      >
        {done ?? "📋 複製 ▾"}
      </button>
      {open && (
        <div className="tb-menu" role="menu" style={{ top: open.top, left: open.left }}>
          <button type="button" role="menuitem" onClick={() => void copy("md")} title="原文照舊，包括 **、## 這類符號（貼到 Obsidian、筆記軟體）">
            複製 Markdown
          </button>
          <button type="button" role="menuitem" onClick={() => void copy("plain")} title="只留文字，Markdown 的效果拿掉；表格用 Tab 分隔（貼到 Word、Excel）">
            複製純文字
          </button>
        </div>
      )}
    </div>
  );
}

/** 「🖍 紅筆」清單：目前的標記（點一下跳過去）、已修改、已略過（可以恢復）。 */
function RedPenPanel(props: { redPen: WhiteboardRedPen; text: string; visible: boolean; onVisible(v: boolean): void; onJump(id: string): void; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const onClose = props.onClose;
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      if (ref.current?.contains(el) || el.closest?.(".redpen-tb")) return;
      onClose();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [onClose]);
  const { marks } = props.redPen;
  const shown = locateActive({ version: 1, marks, runs: [] }, props.text);
  let n = 0;
  const numbered = shown.map(({ mark, loc }) => ({ mark, line: loc.line, n: mark.type === "check" ? 0 : ++n }));
  const changed = marks.filter((m) => m.status === "changed");
  const dismissed = marks.filter((m) => m.status === "dismissed").slice(-20).reverse();
  const tag = (m: RedPenMark) => `${MARK_ICON[m.type]} ${MARK_LABEL[m.type]}${m.severity ? `（${SEVERITY_LABEL[m.severity]}）` : ""}`;
  return (
    <div className="redpen-panel" ref={ref} role="dialog" aria-label="紅筆批改">
      <div className="redpen-panel-head">
        <b>🖍 紅筆批改</b>
        <label className="inline-check">
          <input type="checkbox" checked={props.visible} onChange={(e) => props.onVisible(e.target.checked)} /> 在白板上顯示
        </label>
      </div>
      {!marks.length && <p className="muted small">還沒有紅筆標記。按 AI 家教的「🖍 批改」，請紅筆批改員批改你寫的內容。</p>}
      {numbered.length > 0 && (
        <ol className="redpen-list">
          {numbered.map(({ mark, line, n: num }) => (
            <li key={mark.id}>
              <button type="button" className={`redpen-item redpen-${mark.type}`} onClick={() => props.onJump(mark.id)}>
                <span className="redpen-num">{mark.type === "check" ? "✓" : num}</span>
                <span className="redpen-body">
                  <span className="redpen-tag">
                    {tag(mark)}　第 {line} 行
                  </span>
                  <span className="redpen-quote">「{mark.quote}」</span>
                  {mark.comment && <span className="redpen-comment">{mark.comment}</span>}
                  {mark.suggestion && <span className="redpen-comment">可以補：{mark.suggestion}</span>}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {marks.length > 0 && !numbered.length && <p className="muted small">目前白板上沒有有效的紅筆標記。</p>}
      {changed.length > 0 && (
        <details className="redpen-more">
          <summary>已修改（{changed.length}）：找不到原文，多半已經改過了</summary>
          <ul>
            {changed.map((m) => (
              <li key={m.id}>
                {tag(m)}「{m.quote}」{m.comment && `：${m.comment}`}
              </li>
            ))}
          </ul>
        </details>
      )}
      {dismissed.length > 0 && (
        <details className="redpen-more">
          <summary>已略過（{dismissed.length}）</summary>
          <ul>
            {dismissed.map((m) => (
              <li key={m.id}>
                {tag(m)}「{m.quote}」{m.comment && `：${m.comment}`}
                <button type="button" className="btn small" onClick={() => props.redPen.onRestore(m.id)}>
                  恢復
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** 閱讀模式：有旁白的動畫換成內嵌的 SVG 與控制列（沒有旁白的動畫照舊用 <img> 自動播放） */
function hydrateNarratedAnimations(root: HTMLElement, getFigure: (path: string) => string | undefined, access: WhiteboardNarration | undefined): void {
  for (const img of Array.from(root.querySelectorAll<HTMLImageElement>("img[data-path]"))) {
    const path = img.getAttribute("data-path") ?? "";
    const control = narrationControl(path, getFigure, access, DEFAULT_SETTINGS);
    const svg = control ? inlineAnimation(getFigure(path) ?? "") : null;
    if (!control || !svg) continue;
    svg.setAttribute("aria-label", img.alt || "動畫");
    const box = document.createElement("div");
    box.className = "read-anim";
    box.append(svg, animationControls(svg, control));
    img.replaceWith(box);
  }
}
