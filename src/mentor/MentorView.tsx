// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 學習總導師的對話（SPEC §12.5）：中間白板、右側對話，和每一刷同一個版面。
 *
 * - 快速按鈕：📖 怎麼使用、📊 分析我的學習狀況、📋 產生專案完整報告（選擇專案，開新對話）、🗓 擬定學習計畫。
 * - 沒有紅筆、涵蓋度、口試、評分；嚴格模式不審查總導師。
 * - 儲存：修改後 500 毫秒存一次；切到背景、關頁、離開時立刻存。
 * 父元件以對話 id 當 key：換一個對話就是重新掛載。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Whiteboard from "../components/Whiteboard";
import Modal from "../components/Modal";
import type { BoardChange, BoardController } from "../editor/board";
import { formatTimelineForAI } from "../lib/history";
import { compactableTurns, compactHistory, historyUsage, runAgentTurn, type HistoryTurn, type MemoryOptions } from "../agent/loop";
import { effectiveLimit, estimateTokens, readLimitFor } from "../agent/context";
import { makeSummarizer } from "../agent/summarize";
import { readSummary, writeSummary, type ConversationSummary } from "../session/summary";
import { cachedModelCapabilities, ensureActive, modelCapabilities, type LlmConfig } from "../agent/openrouter";
import type { WhiteboardHost } from "../agent/tools";
import { figureImageForAi, prepareRaster, svgToPngDataUrl } from "../figure/browser";
// 動畫圖轉成四格並排的靜態圖（SPEC §11.3），其他圖只拿掉 metadata
import { stillFigureSvg } from "../figure/animate";
import { t } from "../i18n";
import { maxSteps, roundLimits, pythonMaxRuns, pythonTimeout, roleModel, semanticConfig, type Settings } from "../lib/settings";
import { createPythonAccess, outputsMount } from "../python/access";
import { documentsMount } from "../pdf/documents";
import { boardPdf } from "../pdf/boardPdf";
import { imageRegionAccess } from "../pdf/imageRegion";
import { agentPdfPages } from "../pdf/agentPdf";
import { pageTranscriber } from "../pdf/transcribe";
import { renderPdfPage } from "../attach/extract";
import { heicConverter } from "../pdf/boardPdf";
import { cacheAvailable as pythonAvailable } from "../python/cache";
import { PythonEngine } from "../python/runtime";
import { AppPython } from "../python/appTasks";
import { downloadOutput } from "../python/download";
import { guardedEmbed, guardedRerank } from "../session/indexJobs";
import { packIndexReady, semanticSearch, warmVectors } from "../session/semanticIndex";
import { SaveConflictError, uid } from "../session/attempts";
import type { AgentTraceItem, Attempt, ChatMessage } from "../session/types";
import type { FileStore } from "../storage/fs";
import { ConsentDeclinedError, type AiAccess } from "../app/ai";
import ChatPanel, { lastPromptAfterTurn, type ContextStatus, type QuickAction } from "../app/ChatPanel";
import { useMessageSpeech } from "../app/useMessageSpeech";
import PaneDivider from "../app/PaneDivider";
import type { SessionHandle } from "../app/SessionView";
import { interruptedMessage, outputsField, STOPPED_HISTORY_REPLY } from "../session/stopped";
import { loadAllProjects, projectsOverview } from "./data";
import { loadAllQuick, quickOverview } from "../quick/mentorData";
import { quickMount } from "../quick/vfs";
import { guideToc } from "./guide";
import { GUIDE } from "./guideText";
import { MENTOR_PROMPTS, MENTOR_STEPS, mentorContext, mentorSystemPrompt, mentorTurnContext, type MentorAction } from "./prompt";
import { conversationDir, openConversation, readProfile, saveConversation, type ConversationMeta } from "./store";
import { attachmentUi, renderPdfPageForAi, savePending, videoAsr, voiceAccess } from "../attach/browser";
import { videoViewer } from "../session/videoView";
import { attachmentAccess, attachmentFileNames, turnAttachments, withAttachmentNames, withSimLog } from "../attach/agent";
import { SimReports } from "../interactive/reports";
import { boardInteractive, interactiveMount, interactiveToolAccess } from "../session/boardInteractive";
import { boardLinks } from "../session/boardLinks";
import { readScratchpad, scratchpadAccess } from "../session/scratchpad";
import { Vfs } from "../agent/vfs";
import { lastTurnTime, newBoardImages, renderBoardImages } from "../agent/boardImages";
import { projectDir, projectsMount, thisMount } from "../session/vfsMounts";
import { packImageDataUrl } from "../session/lectureImages";
import { allAttachments, removeAttachments, retryPendingRemovals } from "../attach/store";
import type { PendingFile } from "../app/ChatAttachments";
import { boardVideo } from "../session/boardVideo";
import { llmLink, narrationAccess, whiteboardNarration } from "../narration/host";
import { mentorTools, type ProfileUpdate } from "./tools";


const MODE_ICON: Record<string, string> = { guide: "📖", analyze: "📊", report: "📋", plan: "🗓" };

export interface MentorViewProps {
  store: FileStore;
  conversation: ConversationMeta;
  ai: AiAccess;
  /** 專案清單（📋 選擇專案用） */
  projects: Array<{ id: string; title: string }>;
  /** 一打開就送出的訊息（📋 開的新對話） */
  autoRun?: { text: string; mode: MentorAction };
  onAutoRunDone(): void;
  onBusyChange(busy: boolean): void;
  onHandle(h: SessionHandle | null): void;
  /** 點了對話裡的 #go/、#quick/ 連結 */
  onLink(href: string): void;
  /** 📋：開一個新對話產生這個專案的報告 */
  onReport(projectId: string): void;
}

function historyOf(chat: ChatMessage[]): HistoryTurn[] {
  const out: HistoryTurn[] = [];
  const names = attachmentFileNames(allAttachments(chat));
  for (let i = 0; i < chat.length; i++) {
    const m = chat[i];
    const next = chat[i + 1];
    if (m.role !== "user") continue;
    if (next?.role === "assistant" && !next.error) {
      out.push({ user: withAttachmentNames(m, names), mode: "chat", reply: next.stopped ? STOPPED_HISTORY_REPLY : next.text, actions: next.actions ?? [], id: next.id });
      i++;
    }
  }
  return out;
}

export default function MentorView(props: MentorViewProps) {
  const { store, conversation } = props;
  const [initial, setInitial] = useState<Attempt | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [liveTrace, setLiveTrace] = useState<AgentTraceItem[]>([]);
  /** 工具正在做的事（insert_pdf_pages 的進度）；沒有時是 null */
  const [toolProgress, setToolProgress] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [picking, setPicking] = useState(false);

  const boardRef = useRef<BoardController | null>(null);
  const attRef = useRef<Attempt | null>(null);
  const revRef = useRef(0);
  const written = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);
  const discarded = useRef(false);
  /** 這個畫面已經離開：不再排程存檔重試 */
  const closed = useRef(false);
  /** 最近一次的存檔（還在寫或已經寫完；失敗時是失敗的 promise） */
  const lastJob = useRef<Promise<void> | null>(null);
  /** 已經排進佇列的存檔筆數（切走前等到最後一筆：第 66 輪審查） */
  const saveCount = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  /** 進行中的工作（Python 下載、載入）顯示在對話的狀態列 */
  const [busyLabel, setBusyLabel] = useState<string | undefined>(undefined);
  /** 這個對話的 Python（SPEC §12.9）：變數在這個對話裡一直留著，換對話、關掉時結束 */
  const pythonRef = useRef<PythonEngine | null>(null);
  /** App 自己用的 Python（PDF 的表格、整理掃描頁、HEIC 轉檔；SPEC §11.5）：和 AI 的分開，閒置 2 分鐘關掉 */
  const appPythonRef = useRef<AppPython | null>(null);
  const autoRan = useRef(false);
  const figureUrls = useRef<Record<string, string>>({});
  const propsRef = useRef(props);
  propsRef.current = props;
  /** 這個對話的資料夾（附件存在 attachments/） */
  const dir = conversationDir(conversation.id);
  // 換對話、關掉：結束這個對話的 Python（變數清空；App 自己的也一起）
  useEffect(
    () => () => {
      // close：準備中（下載、啟動）、排隊中的執行也停，不會在關掉之後又開一個沙盒
      pythonRef.current?.close();
      pythonRef.current = null;
      appPythonRef.current?.close();
      appPythonRef.current = null;
    },
    [dir],
  );

  // 較早的對話摘要（SPEC §12.8 第 2 階段）：對話中顯示「已摘要」的位置與內容
  const [summary, setSummary] = useState<ConversationSummary | null>(null);
  /** 朗讀 AI 的回覆（SPEC §12.6）；離開這一頁時停止 */
  const speech = useMessageSpeech(props.ai);
  /** 對話框的上下文用量（SPEC §12.8）：白板的大小、上一次請求實際的 token 數、塗鴉牆（打開時、每一輪結束後讀一次） */
  const [boardTokens, setBoardTokens] = useState(0);
  const [lastPrompt, setLastPrompt] = useState<number | undefined>(undefined);
  const [padTokens, setPadTokens] = useState(0);
  useEffect(() => {
    let alive = true;
    setSummary(null);
    readSummary(store, dir).then(
      (s) => alive && setSummary(s),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [store, dir]);
  const attachUi = useMemo(() => attachmentUi(store, dir), [store, dir]);
  /** 白板裡的影片（SPEC §9.2）：總導師沒有「這一講」，只有電腦的影片檔、對話附件的影片、線上影片 */
  const boardVideoAccess = useMemo(() => boardVideo({ store, dir, chat: () => attRef.current?.chat ?? [] }), [store, dir]);
  /** 互動網頁的操作回報（SPEC §9.3）：每個對話一份（換對話就清掉沒送出的），送出時跟著訊息給 AI */
  const simReports = useMemo(() => new SimReports(), [dir]);
  /** 白板裡的互動網頁（SPEC §9.3）：網頁、預覽圖、存進度都在這個對話的 interactive/ */
  const boardInteractiveAccess = useMemo(() => boardInteractive({ store, dir, reports: simReports }), [store, dir, simReports]);
  /** 白板連到這個對話裡的檔案（SPEC §9.4）：圖、影片在 App 內看，其他檔案開一份複本 */
  const boardLinkAccess = useMemo(() => boardLinks({ store, dir }), [store, dir]);
  // 換對話、關掉這個畫面：等著寫的進度馬上寫
  useEffect(() => () => void boardInteractiveAccess.states.flush(), [boardInteractiveAccess]);
  /** 動畫的旁白（SPEC §11.6）：讀這一刷 voice/ 的聲音、「🔄 配音」補上還沒配音的句子 */
  const boardNarration = useMemo(
    () =>
      whiteboardNarration({
        store,
        dir,
        settings: () => propsRef.current.ai.settings,
        figures: () => attRef.current?.figures ?? {},
        saveFigure: (path, svg) => addFigure(path, svg),
        locked: () => busyRef.current,
        connect: async (signal) => (await propsRef.current.ai.connect(signal, "朗讀")).llm,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, dir],
  );
  useEffect(() => () => attachUi.dispose(), [attachUi]);
  /** 白板上的 PDF（SPEC §11.5）：插入的存在這一刷的 documents/，對話附件裡的直接引用 */
  const boardPdfAccess = useMemo(
    () => boardPdf({ store, dir, chat: () => attRef.current?.chat ?? [], python: () => (pythonAvailable() ? (appPythonRef.current ??= new AppPython()) : null) }),
    [store, dir],
  );
  const voice = useMemo(() => voiceAccess(props.ai), [props.ai]);

  // ---- 載入 ----
  useEffect(() => {
    let alive = true;
    // 按了 ⏹ 之後沒刪成功的附件，這次再刪（只刪待刪清單上的）
    void retryPendingRemovals(store, dir).catch(() => undefined);
    // 讀磁碟時一起接手上次離開時沒存成功的內容（磁碟上還是同一個版本就恢復它，並重新存檔；讀和接手在同一步：第 55 輪審查）
    openConversation(store, conversation.id)
      .then(({ disk, restored, release }) => {
        if (!alive) {
          release();
          return;
        }
        const a = restored ?? disk;
        for (const [path, svg] of Object.entries(a.figures)) figureUrls.current[path] = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        written.current = new Set(Object.keys(disk.figures));
        revRef.current = disk.rev;
        attRef.current = a;
        if (disk.loadNotices?.length) setBanner(disk.loadNotices.join(" "));
        if (restored) {
          dirty.current = true;
          setBanner(t("session.restoredUnsaved"));
          timer.current = setTimeout(() => void flushRef.current().catch(() => undefined), 300);
        }
        setChat(a.chat);
        setInitial(a);
      })
      .catch((e: unknown) => alive && setLoadError((e as Error).message));
    return () => {
      alive = false;
    };
    // 父元件以對話 id 當 key，這些值在掛載期間不會變
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- 儲存 ----
  const flush = useCallback((): Promise<void> => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    // 打字中、還沒成為 diff 點的內容先收進來（匯出、切頁前存檔才不會漏掉最新的字）
    if (!discarded.current) boardRef.current?.flushTyping();
    // 停止存檔（刪除前）：不存，也不回報之前沒存成功的那一筆（內容就要刪掉了；第 58 輪審查）
    if (discarded.current) return (lastJob.current ?? Promise.resolve()).catch(() => undefined);
    const a = attRef.current;
    if (!a || !dirty.current) return lastJob.current ?? Promise.resolve();
    dirty.current = false;
    // 白板的復原紀錄一起存（重新打開後還能復原、重做）；白板已經關掉時用上次記下的
    const snap: Attempt = { ...a, figures: { ...a.figures }, chat: [...a.chat], checkpoints: [...a.checkpoints], undo: boardRef.current?.undoSnapshot() ?? a.undo };
    // 當下就排進這個對話的共用佇列（版本號排到時才讀），重新打開時一定會等到這一筆
    const job = saveConversation(propsRef.current.store, snap, written.current, { rev: revRef, skip: () => discarded.current, closed: () => closed.current }).then(() => undefined);
    void job.catch((e: unknown) => {
      if (e instanceof SaveConflictError) {
        // 這一刷在別處已經存了比較新的內容（例如離開後又回來寫）：舊畫面不覆蓋、不重試
        setBanner(e.message);
        return;
      }
      // 這次沒存成功：保留「還沒存」，5 秒後自動再試（離開這一刷後就不再重試，避免蓋掉之後存的新內容）
      dirty.current = true;
      setBanner(t("session.saveError", { message: (e as Error).message }));
      if (!discarded.current && !closed.current) {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => void flushRef.current().catch(() => undefined), 5000);
      }
    });
    // 這次存檔失敗時，回傳的 promise 也失敗（匯出前存檔失敗就不匯出）
    lastJob.current = job;
    saveCount.current += 1;
    return job;
  }, []);
  const flushRef = useRef(flush);
  flushRef.current = flush;

  const schedule = useCallback(() => {
    dirty.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush().catch(() => undefined), 500);
  }, [flush]);

  const discard = useCallback((): Promise<void> => {
    discarded.current = true;
    if (timer.current) clearTimeout(timer.current);
    abortRef.current?.abort();
    // 等已經排進佇列的存檔結束（排到時會因為 discarded 而略過）
    return (lastJob.current ?? Promise.resolve()).catch(() => undefined);
  }, []);

  /** 刪除失敗：恢復存檔，畫面上的內容再存一次（停止存檔期間打的字、排到時被略過的那一筆都在裡面：第 59 輪審查） */
  const resume = useCallback(() => {
    discarded.current = false;
    // 白板還沒讀到：讀到時照常準備存檔（接手的內容由讀取那一步處理），現在沒有要存的
    if (!attRef.current) return;
    // 資料夾可能刪掉了一部分（Windows 上有檔案被占用時，前面的檔案已經刪了）：圖檔也全部重寫
    written.current = new Set();
    dirty.current = true;
    void flush().catch(() => undefined);
  }, [flush]);

  useEffect(() => {
    closed.current = false;
    propsRef.current.onHandle({ flush, discard, resume, stop: () => abortRef.current?.abort(), owner: { kind: "conversation", id: propsRef.current.conversation.id }, saves: () => saveCount.current, pending: () => dirty.current && !discarded.current });
    const onHide = () => {
      if (document.visibilityState === "hidden") void flush().catch(() => undefined);
    };
    const onPageHide = () => void flush().catch(() => undefined);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    const urls = figureUrls.current;
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      abortRef.current?.abort();
      closed.current = true;
      void flush().catch(() => undefined);
      propsRef.current.onHandle(null);
      setTimeout(() => Object.values(urls).forEach((u) => URL.revokeObjectURL(u)), 1000);
    };
  }, [flush, discard]);

  const updateChat = useCallback(
    (fn: (c: ChatMessage[]) => ChatMessage[]) => {
      const a = attRef.current;
      if (!a) return;
      attRef.current = { ...a, chat: fn(a.chat) };
      setChat(attRef.current.chat);
      schedule();
    },
    [schedule],
  );

  const onBoardChange = useCallback(
    (c: BoardChange) => {
      const a = attRef.current;
      if (!a) return;
      attRef.current = { ...a, markdown: c.markdown, checkpoints: [...c.checkpoints] };
      // 對話框的上下文用量跟著白板更新（只在大小變了時重繪；SPEC §12.8）
      setBoardTokens(estimateTokens(c.markdown));
      schedule();
    },
    [schedule],
  );

  const addFigure = useCallback(
    (path: string, svg: string) => {
      const a = attRef.current;
      if (!a) return;
      attRef.current = { ...a, figures: { ...a.figures, [path]: svg } };
      figureUrls.current[path] = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
      schedule();
    },
    [schedule],
  );
  const resolveAsset = useCallback((path: string) => figureUrls.current[path], []);
  const getFigure = useCallback((path: string) => attRef.current?.figures[path], []);

  // ---- AI ----
  const setBusyState = (on: boolean) => {
    busyRef.current = on;
    setBusy(on);
    propsRef.current.onBusyChange(on);
  };

  /** 這一輪 AI 專用的白板介面：這一輪被停止、或這個對話已關閉後一律拒絕。 */
  const makeHost = (llm: LlmConfig): WhiteboardHost => {
    const guard = () => {
      ensureActive(llm);
      if (!boardRef.current || discarded.current) throw new DOMException(t("session.closed"), "AbortError");
      return boardRef.current;
    };
    return {
      getMarkdown: () => guard().getText(),
      applyAgentEdit: (md, note, plan) => guard().replaceAll(md, "agent", note, { plan }),
      saveFigure: (path, svg) => {
        guard();
        addFigure(path, svg);
      },
      getFigure: (path) => attRef.current?.figures[path],
      svgToPng: (svg) => svgToPngDataUrl(stillFigureSvg(svg)),
      generateImage: () => Promise.reject(new Error("學習總導師不產圖")),
      // 動畫的旁白（SPEC §11.6）：存進這個對話的 voice/
      narration: narrationAccess({ store, dir, settings: () => propsRef.current.ai.settings, figures: () => attRef.current?.figures ?? {}, signal: llm.signal, ai: llmLink(llm) }),
      getLineSources: () => guard().currentBlame().map((b) => b.source),
      // 插入影片（SPEC §9.2）：學習包、別刷附件的影片複製進這個對話的 media/
      videoFile: async (storePath) => {
        guard();
        const rel = await boardVideoAccess.localVideo(storePath);
        ensureActive(llm);
        return rel;
      },
      // 看影片的某一段（SPEC §9.2）：本機截圖＋語音辨識，設定選了直接看影片時送影片（一次最多 60 秒，長的錄下那一段）
      viewVideo: async (req) => {
        guard();
        const a = propsRef.current.ai;
        const r = await videoViewer({ store, native: a.settings.videoInput === "native", transcribe: videoAsr(a), signal: llm.signal, progress: (label) => setToolProgress(label) })(req);
        ensureActive(llm);
        return r;
      },
      boardVideoPath: (rel) => boardVideoAccess.boardVideoPath(rel),
    };
  };

  /** 長上下文壓縮的摘要設定（SPEC §12.8）：讀這個對話的摘要、用總導師的模型摘要、存檔前確認還沒停止。讀不到摘要檔時丟出錯誤 */
  const memoryFor = async (llm: LlmConfig, settings: Settings): Promise<MemoryOptions> => {
    const saved = await readSummary(store, dir);
    const summaryModel = roleModel(settings, "mentor");
    return {
      summary: saved,
      summarize: makeSummarizer(llm, summaryModel),
      save: async (s) => {
        const next: ConversationSummary = { ...s, updatedAt: new Date().toISOString(), model: summaryModel };
        await writeSummary(store, dir, next, () => {
          ensureActive(llm);
          if (discarded.current) throw new DOMException(t("session.closed"), "AbortError");
        });
        setSummary(next);
      },
    };
  };

  // 上下文用量的塗鴉牆部分：打開時、每一輪結束後讀一次（SPEC §12.8）
  useEffect(() => {
    if (busy) return;
    let alive = true;
    readScratchpad(store, dir).then(
      (pad) => alive && setPadTokens(estimateTokens(pad)),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [busy, store, dir]);

  /** 🗜 手動壓縮上下文（SPEC §12.8，2026-11-25）：最近 4 輪以外的對話全部併進摘要；可以按 ⏹ 停止 */
  const compactContext = async () => {
    const { ai } = propsRef.current;
    if (busyRef.current || !attRef.current) return;
    if (!ai.hasKey) {
      ai.openSettings();
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setBusyState(true);
    setBusyLabel("🗜 壓縮上下文中…");
    try {
      const conn = await ai.connect(controller.signal, "壓縮上下文");
      setBanner(null);
      const r = await compactHistory(historyOf(attRef.current.chat), await memoryFor(conn.llm, conn.settings), conn.llm);
      if (!r.folded) setBanner("沒有可以壓縮的對話：最近 4 輪以外都已經摘要過。");
    } catch (e) {
      if (!(e instanceof ConsentDeclinedError) && (e as Error).name !== "AbortError") setBanner((e as Error).message);
    } finally {
      setBusyState(false);
      setBusyLabel(undefined);
      abortRef.current = null;
    }
  };

  const runTurn = async (text: string, tag?: MentorAction, files: PendingFile[] = [], accepted?: () => void) => {
    const { ai } = propsRef.current;
    const board = boardRef.current;
    if (busyRef.current || !board || !attRef.current) return;
    if (!ai.hasKey) {
      ai.openSettings();
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setBusyState(true);
    setChatOpen(true);
    const updates: ProfileUpdate[] = [];
    const turnTrace: AgentTraceItem[] = [];
    /** 這一輪 Python 產生的檔案（outputs/ 裡的相對路徑） */
    const turnOutputs: string[] = [];
    try {
      const conn = await ai.connect(controller.signal, t("mentor.purpose"));
      setBanner(null);
      board.flushTyping();
      const history = historyOf(attRef.current.chat);
      // 上一輪和總導師對話的時間：之後學生放上白板的圖跟著這一則訊息（SPEC §12.6）
      const since = lastTurnTime(attRef.current.chat);
      // 附件先存進這個對話的資料夾（文件轉成文字）；失敗就不送出
      let saved: Awaited<ReturnType<typeof savePending>>;
      try {
        saved = await savePending(store, dir, files, { heicToJpeg: heicConverter(boardPdfAccess), signal: controller.signal });
      } catch (e) {
        // 轉 HEIC 時按了 ⏹：和存完才停一樣，不顯示停止的訊息，草稿與附件留在輸入框
        if (controller.signal.aborted) return;
        throw e;
      }
      // 存附件時按了 ⏹：剛存的附件刪掉，草稿與附件留在輸入框
      if (controller.signal.aborted || discarded.current) {
        await removeAttachments(store, dir, saved).catch(() => undefined);
        return;
      }
      accepted?.();
      // 互動模擬的紀錄（SPEC §9.3）：跟著這一則訊息給 AI（接在最後，前面的快取照樣有效）
      const simLog = simReports.take();
      updateChat((c) => [
        ...c,
        { id: uid(), role: "user", text: text || t("attach.only"), mode: tag, time: new Date().toISOString(), ...(saved.length ? { attachments: saved } : {}), ...(simLog ? { simLog } : {}) },
      ]);
      setLiveTrace([]);
      const now = new Date();
      const [profile, projects, quickChapters] = await Promise.all([readProfile(store), loadAllProjects(store), loadAllQuick(store)]);
      // 固定的放開頭（快取），會變的日期、畫像、專案概況（含快速學習的章節，SPEC §8.4.5）放在這一輪的訊息（SPEC §12.8）
      const ctx = mentorContext({ guideToc: guideToc(GUIDE) });
      const turnContext = mentorTurnContext({ now, profile, overview: `${projectsOverview(projects, now)}\n\n${quickOverview(quickChapters)}` });
      const host = makeHost(conn.llm);
      // 每次讀取的字數上限照總導師模型的上下文收小（小模型不超過有效門檻的 1/5，SPEC §12.8）
      const limit = readLimitFor(conn.settings, (await modelCapabilities(conn.llm, roleModel(conn.settings, "mentor")).catch(() => undefined))?.contextLength);
      host.extraTools = mentorTools({
        store,
        guide: GUIDE,
        limit,
        now,
        onProfile: (u) => updates.push(u),
        // 寫畫像前再檢查：已經按了 ⏹、撤回同意或這個對話已關閉就不寫
        guard: () => {
          ensureActive(conn.llm);
          if (discarded.current) throw new DOMException(t("session.closed"), "AbortError");
        },
      });
      const all = allAttachments(attRef.current!.chat);
      const att = all.length ? await turnAttachments(store, dir, all, saved, limit) : null;
      if (all.length) host.attachments = attachmentAccess(store, dir, all, { renderPdfPage: renderPdfPageForAi });
      // 唯讀的虛擬檔案系統（SPEC §12.8）：各專案的學習包與各刷（/projects）、這個對話與附件（/this）
      const packImage = (projectId: string) => async (rel: string) => {
        const src = await packImageDataUrl(store, projectId, rel);
        ensureActive(conn.llm);
        return src.startsWith("data:image/svg+xml") ? src : (await prepareRaster(src)).dataUrl;
      };
      const vfs = new Vfs(
        [
          projectsMount({ store, projects: async () => projects, loadImage: packImage, svgToPng: (svg) => svgToPngDataUrl(stillFigureSvg(svg)), renderPdfPage: renderPdfPageForAi }),
          // 快速學習的章節（唯讀，SPEC §8.4.5）：/quick/<章節名>/
          quickMount({ store, chapters: async () => quickChapters, svgToPng: (svg) => svgToPngDataUrl(stillFigureSvg(svg)), renderPdfPage: renderPdfPageForAi }),
          thisMount({ store, dir, chat: () => attRef.current?.chat ?? [], assistant: "總導師", attachments: () => all, renderPdfPage: renderPdfPageForAi }),
          outputsMount(store, dir),
          interactiveMount(store, dir),
          documentsMount(store, dir, { renderPdfPage: renderPdfPageForAi }),
        ],
        limit,
      );
      host.vfs = vfs;
      // 從檔案裁出一塊放上白板（SPEC §11.5）
      host.imageRegion = imageRegionAccess(store);
      // 白板裡的互動網頁（SPEC §9.3）：放上前在畫面外的隔離 iframe 先載入一次
      host.interactive = interactiveToolAccess(boardInteractiveAccess, () => conn.llm.signal);
      // 一次放好幾頁 PDF（SPEC §11.5）：和「📄 插入 PDF」同一套；轉寫用這一輪的連線與總導師的模型，進度顯示在對話裡
      host.pdfPages = agentPdfPages({
        pdf: boardPdfAccess,
        vfs,
        transcribe: pageTranscriber(conn.llm, roleModel(conn.settings, "mentor")),
        signal: controller.signal,
        progress: (label) => setToolProgress(label),
      });
      // Python 資料分析（SPEC §12.9）：檔案從虛擬檔案系統帶入，產生的檔案存在這個對話的 outputs/（這一輪的列在回覆下面，可以下載）
      if (pythonAvailable())
        host.python = createPythonAccess({
          store,
          dir,
          engine: (pythonRef.current ??= new PythonEngine()),
          vfs: () => vfs,
          settings: () => ({ timeout: pythonTimeout(conn.settings), maxRuns: pythonMaxRuns(conn.settings), readLimit: limit }),
          onStatus: (s) => setBusyLabel(s ?? undefined),
          signal: () => conn.llm.signal,
          svgToPng: (svg) => svgToPngDataUrl(svg),
          onOutputs: (paths) => turnOutputs.push(...paths),
          renderPdfPage: (bytes, page) => renderPdfPage(bytes, page, 2000),
        });
      // 語意搜尋（SPEC §12.8）：至少一個專案的索引建立過才提供；沒建立的專案不搜（結果裡註明）。
      // 哪些學習包建好了，每次搜尋時看當下的狀態（semanticSearch 自己查），不沿用這一輪開始時的清單：
      // 這一輪開始時還在全部重算、之後才建好的學習包，照樣搜得到（另一個 AI 第三次審查 P3）
      const sem = semanticConfig(conn.settings);
      if (sem) {
        if (saved.length) void warmVectors(store, vfs, "/this/attachments", sem, guardedEmbed(sem));
        const ready = new Set<string>();
        for (const p of projects) if (await packIndexReady(store, p.id, sem)) ready.add(projectDir(p.id));
        // 快速學習沒有要先建的索引（和附件一樣，查詢時補算向量）：有章節就提供
        if (ready.size || quickChapters.length) host.semanticSearch = (args) => semanticSearch(store, vfs, args, sem, guardedEmbed(sem), conn.llm.signal, undefined, guardedRerank(sem));
      }
      // AI 塗鴉牆（這個對話專用，SPEC §12.8）：讀不到時這一輪不提供，免得整理時蓋掉原本的內容
      let scratchpad: string | undefined;
      try {
        scratchpad = await readScratchpad(store, dir);
        host.scratchpad = scratchpadAccess(store, dir, () => {
          ensureActive(conn.llm);
          if (discarded.current) throw new DOMException(t("session.closed"), "AbortError");
        });
      } catch {
        scratchpad = undefined;
      }
      // 長上下文壓縮（SPEC §12.8 第 2 階段）：讀不到摘要檔時這一輪不摘要（免得從頭重新摘要、蓋掉原本的）
      let memory: MemoryOptions | undefined;
      try {
        memory = await memoryFor(conn.llm, conn.settings);
      } catch {
        memory = undefined;
      }
      // 學生上一輪之後放上白板的圖（SPEC §12.6）：前幾張轉成圖片跟著這一則訊息，其他的列出來請 AI 用 view_figure 看
      const boardImages = await renderBoardImages(newBoardImages(board.getText(), getFigure, since), getFigure, (svg) => figureImageForAi(stillFigureSvg(svg)));
      const res = await runAgentTurn({
        llm: conn.llm,
        model: roleModel(conn.settings, "mentor"),
        protocol: conn.settings.protocol,
        maxSteps: Math.max(maxSteps(conn.settings), MENTOR_STEPS),
        limits: roundLimits(conn.settings),
        context: { system: mentorSystemPrompt(), text: ctx.text, ack: ctx.ack, images: [] },
        history,
        mode: "chat",
        userText: withSimLog(text, simLog),
        timeline: formatTimelineForAI(board.checkpoints),
        attachments: att?.text || undefined,
        userImages: att?.images,
        boardImages,
        scratchpad,
        turnContext,
        contextLimit: conn.settings.contextLimit,
        memory,
        imageGen: false,
        host,
        onTrace: (item) => {
          turnTrace.push(item);
          setLiveTrace((cur) => [...cur, item]);
        },
      });
      // 上一次請求實際用了多少（對話框的上下文用量；SPEC §12.8）：沒回報就不顯示
      setLastPrompt((prev) => lastPromptAfterTurn(prev, { result: res }));
      updateChat((c) => [...c, { id: uid(), role: "assistant", text: res.reply, time: new Date().toISOString(), trace: res.trace, actions: res.actions, ...(updates.length ? { profile: updates } : {}), ...outputsField(turnOutputs) }]);
    } catch (e) {
      const err = e as Error;
      setLastPrompt((prev) => lastPromptAfterTurn(prev, { error: e }));
      if (e instanceof ConsentDeclinedError) return;
      // 已經寫進畫像的內容（畫像檔已經改了）、Python 已經存好的檔案（才有下載按鈕）照樣顯示
      updateChat((c) => [...c, interruptedMessage(err, turnTrace, { ...(updates.length ? { profile: updates } : {}), ...outputsField(turnOutputs) })]);
    } finally {
      setBusyState(false);
      setLiveTrace([]);
      setToolProgress(null);
      abortRef.current = null;
    }
  };

  const onBoardReady = useCallback((b: BoardController | null) => {
    boardRef.current = b;
    // 📋 開的新對話：白板準備好之後送出報告的請求（只送一次）
    const auto = propsRef.current.autoRun;
    if (b && auto && !autoRan.current && !attRef.current?.chat.length) {
      autoRan.current = true;
      propsRef.current.onAutoRunDone();
      setTimeout(() => void runTurn(auto.text, auto.mode), 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const report = () => {
    const list = props.projects;
    if (!list.length) return setBanner(t("mentor.noProjects"));
    if (list.length === 1) return props.onReport(list[0].id);
    setPicking(true);
  };

  const actions: QuickAction[] = [
    { id: "guide", icon: "📖", label: t("mentor.guide") },
    { id: "analyze", icon: "📊", label: t("mentor.analyze") },
    { id: "report", icon: "📋", label: t("mentor.report"), title: t("mentor.reportTip") },
    { id: "plan", icon: "🗓", label: t("mentor.plan") },
  ];
  const onAction = (id: string) => {
    if (id === "report") return report();
    const key = id as Exclude<MentorAction, "report">;
    void runTurn(MENTOR_PROMPTS[key], key);
  };

  if (loadError) return <p className="warn">{t("session.loadError", { message: loadError })}</p>;
  if (!initial) return <p className="loading">{t("app.loading")}</p>;

  // 對話框最下面的上下文用量（SPEC §12.8）：下一輪一開始就會送出的量（估算）
  const aiNow = props.ai;
  const histNow = historyOf(chat);
  const usage = historyUsage(histNow, summary);
  const caps = cachedModelCapabilities(aiNow.settings.baseUrl, roleModel(aiNow.settings, "mentor"), aiNow.apiKey ?? aiNow.settings.apiKey);
  const ctxNow = mentorContext({ guideToc: guideToc(GUIDE) });
  const fixed = estimateTokens(`${mentorSystemPrompt()}\n${ctxNow.text}\n${ctxNow.ack}`);
  const boardNow = boardTokens || estimateTokens(attRef.current?.markdown ?? "");
  const contextStatus: ContextStatus = {
    used: fixed + padTokens + usage.summary + usage.history + boardNow,
    limit: effectiveLimit(aiNow.settings.contextLimit, caps?.contextLength),
    modelContext: caps?.contextLength,
    parts: [
      { label: "固定部分（系統提示、使用教學的目錄）", tokens: fixed },
      { label: summary ? `較早的對話摘要（第 1～${summary.turns} 輪）` : "較早的對話摘要（還沒有）", tokens: usage.summary },
      { label: `對話歷史（${usage.keptTurns} 輪原文）`, tokens: usage.history },
      { label: "白板", tokens: boardNow },
      { label: "AI 塗鴉牆", tokens: padTokens },
    ],
    lastActual: lastPrompt,
    compactable: compactableTurns(histNow, summary),
    onCompact: () => void compactContext(),
  };

  return (
    <div className={`session mentor ${chatOpen ? "drawer-chat" : ""}`}>
      <PaneDivider which="chat" />
      <div className="session-main">
        <div className="session-bar">
          <div className="mentor-head">
            <b>🧭 {conversation.name}</b>
            <span className="muted small">{t("mentor.boardHint")}</span>
          </div>
          <button type="button" className="btn small primary session-chat-btn" onClick={() => setChatOpen(true)}>
            🧭 {t("mentor.name")}
          </button>
        </div>
        {banner && (
          <div className="storage-banner error" role="alert">
            <span>⚠ {banner}</span>
            <button type="button" className="btn small" onClick={() => setBanner(null)}>
              {t("common.ok")}
            </button>
          </div>
        )}
        <Whiteboard
          workspaceKey={`mentor@${conversation.id}`}
          initialText={initial.markdown}
          initialCheckpoints={initial.checkpoints}
          initialUndo={initial.undo}
          locked={busy}
          resolveAsset={resolveAsset}
          getFigure={getFigure}
          addFigure={addFigure}
          figureAi={null}
          subjectHint={t("mentor.name")}
          video={boardVideoAccess}
          pdf={boardPdfAccess}
          voice={voice}
          narration={boardNarration}
          interactive={boardInteractiveAccess}
          links={boardLinkAccess}
          onChange={onBoardChange}
          onReady={onBoardReady}
        />
      </div>
      <ChatPanel
        simReports={simReports}
        title={`🧭 ${t("mentor.name")}`}
        subtitle={t("mentor.chatSub")}
        intro={<MentorIntro />}
        messages={chat}
        summary={summary}
        context={contextStatus}
        speech={speech}
        busy={busy}
        busyLabel={busyLabel}
        toolProgress={toolProgress ?? undefined}
        onDownloadOutput={(rel) => void downloadOutput(store, dir, rel).catch(() => undefined)}
        liveTrace={liveTrace}
        hasKey={props.ai.hasKey}
        actions={actions}
        modeIcon={MODE_ICON}
        onAction={onAction}
        onSend={(text, files, accepted) => void runTurn(text, undefined, files, accepted)}
        attachments={{ access: attachUi }}
        voice={voice}
        badges={props.ai.settings.freeMode ? ["🆓 免費模式"] : []}
        onLink={(href) => {
          setChatOpen(false);
          props.onLink(href);
        }}
        onStop={() => abortRef.current?.abort()}
        onClose={() => setChatOpen(false)}
      />
      {chatOpen && <div className="drawer-backdrop" onClick={() => setChatOpen(false)} />}
      {picking && (
        <Modal title={t("mentor.pickTitle")} onClose={() => setPicking(false)}>
          <p className="muted small">{t("mentor.pickBody")}</p>
          <ul className="pick-list">
            {props.projects.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setPicking(false);
                    props.onReport(p.id);
                  }}
                >
                  📋 {p.title}
                </button>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </div>
  );
}

function MentorIntro() {
  return (
    <>
      <p>{t("mentor.intro")}</p>
      <ul className="small">
        <li>{t("mentor.introGuide")}</li>
        <li>{t("mentor.introAnalyze")}</li>
        <li>{t("mentor.introReport")}</li>
        <li>{t("mentor.introPlan")}</li>
      </ul>
      <p className="muted small">{t("mentor.introNote")}</p>
    </>
  );
}
