// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * session 的某一刷：白板＋AI 家教（SPEC §8）。
 *
 * - 教學筆記：上方是這一講的學習目標（含涵蓋度與 🔍 檢查），可以打開講義；快捷按鈕 🎓 教我下一段、🧑‍🏫 挑毛病、💡 提示、🖍 批改、🙋 考考我、📝 評分。
 *   口試中：學生的訊息交給口試官，白板唯讀、講義收起。
 * - 經典題目：上方是題目卡（可收合）與自己加的教學方針；快捷按鈕 💡 提示、✍️ 寫一步、📖 看詳解、📝 評分。
 *
 * - 快速學習的筆記（SPEC §8.4）：和教學筆記一樣；教材是章節的課程簡介與共用學習資源，學習目標是筆記自己的（選填，可以請 AI 擬）。
 *
 * 儲存：修改後 500 毫秒存一次；切到背景、關頁、離開這一刷時立刻存。只看不改不會寫入。
 * 父元件以 placeKey（「sessionKey@刷 id」或快速學習的筆記）當 key：換一刷就是重新掛載。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Whiteboard from "../components/Whiteboard";
import type { BoardChange, BoardController } from "../editor/board";
import { formatTimelineForAI, type LineBlame } from "../lib/history";
import { hydrate } from "../lib/markdown";
import { compactableTurns, compactHistory, historyUsage, runAgentTurn, type HistoryTurn, type MemoryOptions } from "../agent/loop";
import { effectiveLimit, estimateTokens, readLimitFor } from "../agent/context";
import { makeSummarizer } from "../agent/summarize";
import { readSummary, writeSummary, type ConversationSummary } from "../session/summary";
import { ensureActive, type LlmConfig } from "../agent/openrouter";
import { QUICK_PROMPTS } from "../agent/prompt";
import { buildContext, buildSystemPrompt, type PromptPack, type SessionPromptInput } from "../agent/sessionPrompt";
import { executeTool, type AgentMode, type WhiteboardHost } from "../agent/tools";
import { figureImageForAi, imageNaturalSize, prepareRaster, svgToPngDataUrl } from "../figure/browser";
import type { FigureAi } from "../figure/FigureEditor";
// 動畫圖轉成四格並排的靜態圖（SPEC §11.3），其他圖只拿掉 metadata
import { stillFigureSvg } from "../figure/animate";
import { t, tOr } from "../i18n";
import { iterLectures } from "../pack/types";
import { appendRecord, getDeviceId, type AssessmentRecord } from "../session/analytics";
import { runAssessment } from "../session/assess";
import {
  boardHash,
  commitReview,
  countMarks,
  emptyAnnotations,
  hasReviewableLines,
  locateActive,
  locateQuote,
  markLine,
  marksForPrompt,
  needsReview,
  relocate,
  setMarkStatus,
  summaryText,
  type Annotations,
  type ReviewTrigger,
} from "../session/annotations";
import { runRedPenReview } from "../session/redPenReview";
import { coverageForPrompt, isStale, materialHash, normalizeCoverage, runCoverageCheck, type CoverageResult, type CoverageTrigger } from "../session/coverage";
import {
  activeQuiz,
  answered,
  applyAnswer,
  correctObjectives,
  endQuiz,
  examinerAnswer,
  examinerStart,
  examinerSummarize,
  examinerText,
  latestDoneQuiz,
  MAX_QUESTIONS,
  MIN_QUESTIONS,
  newQuiz,
  quizForPrompt,
  type ExaminerInput,
  type QuizRecord,
} from "../session/quiz";
import NotesObjectives from "./NotesObjectives";
import { listLectureImages, packImageDataUrl, resolveLectureImage, type LectureImageGroup } from "../session/lectureImages";
import { changedLines, reviewContent, verdictText, type ReviewFigure } from "../session/contentReview";
import { FIGURE_LINE_RE, readFigureMeta } from "../figure/svgFile";
import { cachedModelCapabilities, modelCapabilities } from "../agent/openrouter";
import { describeFigure, figureKind } from "../figure/figureSummary";
import { agentImageGenerator, imageSettingOf, makeFigureAi, type ImageSetting } from "./figureAi";
import type { LectureImageSource } from "../components/ImageFlows";
import { imageReady, imageTarget, maxSteps, roundLimits, pythonMaxRuns, pythonTimeout, roleModel, semanticConfig } from "../lib/settings";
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
import { openAttemptAt, saveAttemptAt, SaveConflictError, uid } from "../session/attempts";
import { placeAttempt, placeDir, placeKey, placeOwner, placeSession, type HandleOwner, type SessionPlace } from "../session/place";
import { loadQuickMaterial, quickSessionMaterial, type QuickMaterial } from "../quick/material";
import { draftObjectives } from "../quick/objectives";
import { chapterDir, listResources, setNoteObjectives } from "../quick/store";
import { chapterMount } from "../quick/vfs";
import { loadQuickRecords } from "../session/analytics";
import { quickLectureImages, quickResourceImage } from "../quick/images";
import QuickNotesHeader from "../quick/QuickNotesHeader";
import { boardVideo } from "../session/boardVideo";
import { llmLink, narrationAccess, whiteboardNarration } from "../narration/host";
import { attachmentUi, renderPdfPageForAi, savePending, videoAsr, voiceAccess } from "../attach/browser";
import { videoViewer } from "../session/videoView";
import { attachmentAccess, attachmentFileNames, turnAttachments, withAttachmentNames, withSimLog } from "../attach/agent";
import { SimReports } from "../interactive/reports";
import { boardInteractive, interactiveMount, interactiveToolAccess } from "../session/boardInteractive";
import { boardLinks } from "../session/boardLinks";
import { Vfs } from "../agent/vfs";
import { lastTurnTime, newBoardImages, renderBoardImages } from "../agent/boardImages";
import { courseMount, thisMount } from "../session/vfsMounts";
import { videoCounts } from "../session/videoText";
import { readScratchpad, scratchpadAccess } from "../session/scratchpad";
import { interruptedMessage, outputsField, STOPPED_HISTORY_REPLY } from "../session/stopped";
import { allAttachments, removeAttachments, retryPendingRemovals } from "../attach/store";
import type { PendingFile } from "./ChatAttachments";
import { imagesAsDataUrls, loadOverrides, loadSessionMaterial, saveSessionGuidance, type SessionMaterial } from "../session/material";
import { sessionKey, type AgentTraceItem, type Attempt, type ChatMessage, type RedPenSummary, type SessionRef } from "../session/types";
import type { FileStore } from "../storage/fs";
import { ConsentDeclinedError, type AiAccess, type AiConnection } from "./ai";
import ChatPanel, { lastPromptAfterTurn, type ContextStatus, type QuickAction } from "./ChatPanel";
import { useMessageSpeech } from "./useMessageSpeech";
import ConfirmDialog from "./ConfirmDialog";
import PaneDivider from "./PaneDivider";
import { usePackMarkdown } from "./usePackMarkdown";
import { lookupCompound } from "../chem/pubchem";
import { checkStructureAnswer, findStudentStructures } from "../chem/answer";

export type { HandleOwner };

export interface SessionHandle {
  /** 立刻存下目前的內容 */
  flush(): Promise<void>;
  /** 停止儲存（刪除這一刷之前），等寫入中的儲存完成 */
  discard(): Promise<void>;
  /** 刪除失敗：恢復儲存，畫面上的內容再存一次 */
  resume(): void;
  /** 停止進行中的 AI 工作 */
  stop(): void;
  /** 這個 handle 屬於哪個畫面 */
  owner: HandleOwner;
  /** 還有沒存的修改（關窗前存到沒有為止）；停止存檔（discard）之後一律沒有 */
  pending(): boolean;
  /** 已經排進佇列的存檔筆數（自動存檔也算）：切走前看有沒有還沒等到的存檔（第 66 輪審查） */
  saves(): number;
}


export interface SessionViewProps {
  store: FileStore;
  /** 學習包的某一刷，或快速學習的一個筆記 */
  place: SessionPlace;
  ai: AiAccess;
  onBusyChange(busy: boolean): void;
  onHandle(h: SessionHandle | null): void;
  onAssessed(record: AssessmentRecord): void;
  /** 快速學習：筆記清單上的內容改了（存了學習目標；第一輪複查：原本章節主頁還是舊的數量） */
  onQuickNoteChanged?(): void;
}

const MODE_ICON: Record<string, string> = { teach: "🎓", feynman: "🧑‍🏫", hint: "💡", step: "✍️", reveal: "📖", assess: "📝", quiz: "🙋", review: "🖍" };

/** 教材的指紋：涵蓋度的結果記下它，教材改了就算過時（快速學習第二輪複查） */
const materialKey = (m: SessionMaterial) => materialHash(m.lecture.objectives, m.lecture.body);

/** 之前的對話（給 agent 當記憶）：一問一答成對，略過錯誤與評分。 */
function historyFrom(chat: ChatMessage[]): HistoryTurn[] {
  const out: HistoryTurn[] = [];
  const names = attachmentFileNames(allAttachments(chat));
  for (let i = 0; i < chat.length; i++) {
    const m = chat[i];
    const next = chat[i + 1];
    // 評分、紅筆批改、口試不是和家教的對話（紅筆與口試的結果每一輪另外附上）
    if (m.role !== "user" || m.mode === "assess" || m.mode === "review" || m.mode === "quiz" || m.quiz) continue;
    if (next?.role === "assistant" && !next.error && !next.assessment && !next.quiz) {
      out.push({ user: withAttachmentNames(m, names), mode: (m.mode as AgentMode) ?? "chat", reply: next.stopped ? STOPPED_HISTORY_REPLY : next.text, actions: next.actions ?? [], id: next.id });
      i++;
    }
  }
  return out;
}

export default function SessionView(props: SessionViewProps) {
  const { store, place, ai } = props;
  const session = placeSession(place);
  const attempt = placeAttempt(place);
  /** 學習包的一刷（快速學習的筆記是 null） */
  const packPlace = place.kind === "pack" ? place : null;
  /** 快速學習的筆記（學習包的一刷是 null） */
  const quickPlace = place.kind === "quick" ? place : null;
  const projectId = packPlace?.projectId ?? "";
  const pack = packPlace?.pack ?? null;
  const key = sessionKey(session);
  const [material, setMaterial] = useState<SessionMaterial | null>(null);
  /** 目前的教材（白板修改時判斷涵蓋度過時用） */
  const materialRef = useRef<SessionMaterial | null>(null);
  materialRef.current = material;
  /** 快速學習：章節的設定、課程簡介、共用資源、其他筆記（打開時讀，每一輪 AI 前重讀） */
  const [quick, setQuick] = useState<QuickMaterial | null>(null);
  /** 學習者、科目、語言（學習包的 pack.json；快速學習是章節的設定） */
  const info: PromptPack = pack
    ? { title: pack.title, language: pack.language, subjectProfile: pack.subjectProfile, audience: pack.audience }
    : { title: quickPlace!.chapter.name, language: "zh-TW", subjectProfile: quick?.settings.subjectProfile ?? "general", audience: quick?.settings.audience ?? "" };
  const [userGuidance, setUserGuidance] = useState("");
  const [initial, setInitial] = useState<Attempt | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [annotations, setAnnotations] = useState<Annotations>(emptyAnnotations);
  const [coverage, setCoverage] = useState<CoverageResult | null>(null);
  const [coverageStale, setCoverageStale] = useState(false);
  const [quizzes, setQuizzes] = useState<QuizRecord[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | undefined>(undefined);
  const [liveTrace, setLiveTrace] = useState<AgentTraceItem[]>([]);
  /** 工具正在做的事（insert_pdf_pages 的進度）；沒有時是 null */
  const [toolProgress, setToolProgress] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [confirmReveal, setConfirmReveal] = useState(false);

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
  /** 這一刷的 Python（SPEC §12.9）：變數在這一刷裡一直留著，換刷、關掉時結束 */
  const pythonRef = useRef<PythonEngine | null>(null);
  /** App 自己用的 Python（PDF 的表格、整理掃描頁、HEIC 轉檔；SPEC §11.5）：和 AI 的分開，閒置 2 分鐘關掉 */
  const appPythonRef = useRef<AppPython | null>(null);
  const busyRef = useRef(false);
  const figureUrls = useRef<Record<string, string>>({});
  const propsRef = useRef(props);
  propsRef.current = props;
  /**
   * 產圖的設定：當下的服務與模型，和它改過幾次（換成別的、停用、改回原本的都加一；figureAi.ts 的 ImageSetting）。
   * 2026-11-26 起送資料的對象（imageTarget：產圖服務的網址、金鑰、格式、模型、同意）任何一個改了都算。
   * 在畫面更新的同一步記（layout effect）；等著的產圖請求看它，中間改過就不再送、不用（第 66 輪後第 5 次複查）
   */
  const target = imageTarget(props.ai.settings);
  const imageSetting = useRef<ImageSetting & { target: string }>({ ...imageSettingOf(props.ai.settings), target, rev: 0 });
  useLayoutEffect(() => {
    if (imageSetting.current.target !== target) imageSetting.current = { ...imageSettingOf(propsRef.current.ai.settings), target, rev: imageSetting.current.rev + 1 };
  }, [target]);
  const currentImage = () => imageSetting.current;
  /** 這一刷（筆記）的資料夾（附件存在 attachments/） */
  const dir = placeDir(place);
  // 換刷、關掉這一刷：結束這一刷的 Python（變數清空；App 自己的也一起）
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
  const attachUi = useMemo(() => attachmentUi(store, dir), [store, dir]);
  // 較早的對話摘要（SPEC §12.8 第 2 階段）：對話中顯示「已摘要」的位置與內容
  const [summary, setSummary] = useState<ConversationSummary | null>(null);
  /** 朗讀 AI 的回覆（SPEC §12.6）；離開這一頁時停止 */
  const speech = useMessageSpeech(ai);
  /** 對話框的上下文用量（SPEC §12.8）：白板的大小、上一次請求實際的 token 數、固定部分與塗鴉牆（打開時、每一輪結束後估一次） */
  const [boardTokens, setBoardTokens] = useState(0);
  const [lastPrompt, setLastPrompt] = useState<number | undefined>(undefined);
  const [ctxBase, setCtxBase] = useState<{ fixed: number; scratchpad: number } | null>(null);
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

  useEffect(() => () => attachUi.dispose(), [attachUi]);
  const voice = useMemo(() => voiceAccess(ai), [ai]);

  // ---- 載入 ----
  useEffect(() => {
    let alive = true;
    // 按了 ⏹ 之後沒刪成功的附件，這次再刪（只刪待刪清單上的）
    void retryPendingRemovals(store, dir).catch(() => undefined);
    // 讀磁碟時一起接手上次離開時沒存成功的內容（磁碟上還是同一個版本就恢復它，並重新存檔）：
    // 讀和接手在同一步，講義載入比較慢也不會讓背景的重存插進來（第 55 輪審查）。
    // 白板一讀到就準備好存檔（不等講義）：講義還在載入時關窗、切走，或講義讀不到，接手的內容照樣存（第 56 輪審查）
    const opening = openAttemptAt(store, dir, attempt.id).then(({ disk, restored, release }) => {
      if (!alive) {
        release();
        return null;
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
      return a;
    });
    // 教材：學習包的講義（或題目）與使用者加的教學方針；快速學習的課程簡介、共用資源與這個筆記的學習目標
    const loading: Promise<[SessionMaterial, string]> = quickPlace
      ? loadQuickMaterial(store, quickPlace.chapter.id, quickPlace.note.id).then((q) => {
          if (alive) setQuick(q);
          return [quickSessionMaterial(q, q.note ?? quickPlace.note), ""];
        })
      : Promise.all([loadSessionMaterial(store, projectId, session), loadOverrides(store, projectId)]).then(([m, o]) => [m, o.guidance?.[key] ?? ""]);
    Promise.all([loading, opening])
      .then(([[m, guidance], a]) => {
        if (!alive || !a) return;
        setMaterial(m);
        setUserGuidance(guidance);
        setChat(a.chat);
        setAnnotations(a.annotations);
        // 學習目標改過（學習包更新）時，舊的涵蓋度結果作廢
        const cov = normalizeCoverage(a.coverage, m.lecture.objectives);
        attRef.current = { ...a, coverage: cov };
        setCoverage(cov);
        setCoverageStale(!!cov && isStale(cov, a.markdown, materialKey(m)));
        setQuizzes(a.quizzes);
        setInitial(a);
      })
      .catch((e: unknown) => alive && setLoadError((e as Error).message));
    return () => {
      alive = false;
    };
    // 父元件以 sessionKey@刷 id 當 key，這些值在掛載期間不會變
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 停止 AI（App 在改了金鑰、網址或同意時呼叫） */
  const stopAi = useCallback(() => abortRef.current?.abort(), []);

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
    const p = propsRef.current;
    // 當下就排進這一刷的共用佇列（版本號排到時才讀），新畫面讀取前一定會等到這一筆
    const job = saveAttemptAt(p.store, placeDir(p.place), snap, written.current, { rev: revRef, skip: () => discarded.current, closed: () => closed.current }).then(() => undefined);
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
    // 停止存檔（刪除前）的畫面不會再存：不算還有沒存的（第 58 輪審查：存檔失敗後刪除時關窗，一直等它）
    propsRef.current.onHandle({ flush, discard, resume, stop: stopAi, owner: placeOwner(propsRef.current.place), saves: () => saveCount.current, pending: () => dirty.current && !discarded.current });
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
      // 白板卸載時可能還會補一個 diff 點（觸發 onBoardChange → 排程儲存）；這裡先存一次
      closed.current = true;
      void flush().catch(() => undefined);
      propsRef.current.onHandle(null);
      setTimeout(() => Object.values(urls).forEach((u) => URL.revokeObjectURL(u)), 1000);
    };
  }, [flush, discard, stopAi]);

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

  const updateAnnotations = useCallback(
    (fn: (a: Annotations) => Annotations) => {
      const a = attRef.current;
      if (!a) return;
      const next = fn(a.annotations);
      if (next === a.annotations) return;
      attRef.current = { ...a, annotations: next };
      setAnnotations(next);
      schedule();
    },
    [schedule],
  );

  const updateCoverage = useCallback(
    (c: CoverageResult | null) => {
      const a = attRef.current;
      if (!a) return;
      attRef.current = { ...a, coverage: c };
      setCoverage(c);
      setCoverageStale(c !== null && isStale(c, a.markdown, materialRef.current ? materialKey(materialRef.current) : undefined));
      schedule();
    },
    [schedule],
  );

  const updateQuizzes = useCallback(
    (fn: (q: QuizRecord[]) => QuizRecord[]) => {
      const a = attRef.current;
      if (!a) return;
      attRef.current = { ...a, quizzes: fn(a.quizzes) };
      setQuizzes(attRef.current.quizzes);
      schedule();
    },
    [schedule],
  );

  const onBoardChange = useCallback(
    (c: BoardChange) => {
      const a = attRef.current;
      if (!a) return;
      // 紅筆跟著白板重新定位：找不到原文的改成「已修改」
      const ann = relocate(a.annotations, c.markdown);
      attRef.current = { ...a, markdown: c.markdown, checkpoints: [...c.checkpoints], annotations: ann };
      if (ann !== a.annotations) setAnnotations(ann);
      // 對話框的上下文用量跟著白板更新（只在大小變了時重繪；SPEC §12.8）
      setBoardTokens(estimateTokens(c.markdown));
      // 涵蓋度：白板（或教材）改過就標示「結果可能過時」（只在狀態改變時重繪）
      if (a.coverage) setCoverageStale(isStale(a.coverage, c.markdown, materialRef.current ? materialKey(materialRef.current) : undefined));
      schedule();
    },
    [schedule],
  );

  const redPenProps = useMemo(
    () => ({
      marks: annotations.marks,
      onDismiss: (id: string) => updateAnnotations((a) => setMarkStatus(a, id, "dismissed")),
      onRestore: (id: string) => updateAnnotations((a) => relocate(setMarkStatus(a, id, "active"), attRef.current?.markdown ?? "")),
    }),
    [annotations.marks, updateAnnotations],
  );

  /** 對話裡的紅筆卡片：跳到白板上的那個標記 */
  const jumpToMark = (id: string) => {
    if (boardRef.current?.revealMark(id)) setChatOpen(false);
    else setBanner(t("redpen.gone"));
  };

  const onBoardReady = useCallback((b: BoardController | null) => {
    boardRef.current = b;
  }, []);

  // ---- 圖檔 ----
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

  // 開發模式的測試入口：不呼叫模型，直接用白板工具（例如 draw_figure 的動畫）改這一刷的白板
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const dev = ((window as unknown as { __aiTutorDev?: Record<string, unknown> }).__aiTutorDev ??= {});
    dev.boardTool = (name: string, args: Record<string, unknown>) => {
      const b = boardRef.current;
      if (!b) throw new Error("沒有開著的白板");
      const host: WhiteboardHost = {
        getMarkdown: () => b.getText(),
        applyAgentEdit: (md, note, plan) => b.replaceAll(md, "agent", note, { plan }),
        saveFigure: addFigure,
        getFigure,
        svgToPng: (svg) => svgToPngDataUrl(stillFigureSvg(svg)),
        generateImage: async () => {
          throw new Error("開發入口不產圖");
        },
        // 動畫的旁白（另外的朗讀服務才能用；上面的 AI 服務要這一輪連上，開發入口沒有）
        narration: narrationAccess({ store, dir, settings: () => propsRef.current.ai.settings, figures: () => attRef.current?.figures ?? {} }),
      };
      return executeTool(name, args, host, { mode: "teach", boardEdits: 0 });
    };
    return () => {
      delete dev.boardTool;
    };
  }, [addFigure, getFigure]);

  const subjectHint = tOr(`subject.${info.subjectProfile}`, info.subjectProfile);
  /** 自然科學（學習包或快速學習的章節）提供化學工具與化學模組 */
  const chem = info.subjectProfile === "science";

  /** 白板、圖案視窗的 AI 圖片功能（figureAi.ts：停用產圖之後什麼都不送出） */
  const figureAi: FigureAi | null = useMemo(() => makeFigureAi(ai, t("session.purposeImage"), currentImage), [ai]);

  /** 「📘 從講義插入」的圖片來源（本節在最前面） */
  const lectureGroups = useRef<Promise<LectureImageGroup[]> | null>(null);
  const loadLectureGroups = useCallback(() => (lectureGroups.current ??= pack ? listLectureImages(store, projectId, pack, session.node) : Promise.resolve([])), [store, projectId, pack, session.node]);
  /** 快速學習：「📘 插入共用資源的圖」（SPEC §8.4.4） */
  const quickChapterId = quickPlace?.chapter.id;
  const lectureImages: LectureImageSource = useMemo(
    () => (quickChapterId ? quickLectureImages(store, quickChapterId) : { list: loadLectureGroups, load: (path) => packImageDataUrl(store, projectId, path) }),
    [loadLectureGroups, store, projectId, quickChapterId],
  );

  /** 白板裡的影片（SPEC §9.2）：播放、插入（電腦的影片檔、學習包的影片、對話附件的影片） */
  const boardVideoAccess = useMemo(
    () => boardVideo({ store, dir, chat: () => attRef.current?.chat ?? [], pack: pack ? { projectId, json: pack, node: session.node } : undefined }),
    [store, dir, projectId, pack, session.node],
  );
  /** 互動網頁的操作回報（SPEC §9.3）：每一刷一份（換刷就清掉沒送出的），送出時跟著訊息給 AI */
  const simReports = useMemo(() => new SimReports(), [dir]);
  /** 白板裡的互動網頁（SPEC §9.3）：網頁、預覽圖、存進度都在這一刷的 interactive/ */
  const boardInteractiveAccess = useMemo(() => boardInteractive({ store, dir, reports: simReports }), [store, dir, simReports]);
  /** 白板連到這個對話裡的檔案（SPEC §9.4）：圖、影片在 App 內看，其他檔案開一份複本 */
  const boardLinkAccess = useMemo(() => boardLinks({ store, dir }), [store, dir]);
  // 換刷、關掉這個畫面：等著寫的進度馬上寫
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

  /** 白板上的 PDF（SPEC §11.5）：插入的存在這一刷的 documents/，對話附件裡的直接引用 */
  const boardPdfAccess = useMemo(
    () =>
      boardPdf({
        store,
        dir,
        chat: () => attRef.current?.chat ?? [],
        python: () => (pythonAvailable() ? (appPythonRef.current ??= new AppPython()) : null),
        // 快速學習：本章的共用 PDF 也可以插入（複製一份到這個筆記；SPEC §8.4.4）
        ...(quickChapterId ? { shared: async () => ({ dir: chapterDir(quickChapterId), list: await listResources(store, quickChapterId) }) } : {}),
      }),
    [store, dir, quickChapterId],
  );
  /** 各講有幾支影片（家教的各講清單用；學習包換了就重新讀） */
  const videoCountCache = useMemo(() => ({ value: null as Promise<Map<string, number>> | null }), [pack, projectId, store]);
  const promptLectures = async () => {
    if (!pack) return [];
    const lectures = iterLectures(pack);
    const counts = await (videoCountCache.value ??= videoCounts(store, projectId, lectures).catch(() => new Map<string, number>()));
    return lectures.map((l) => ({ node: l.nodePath, title: l.title, videos: counts.get(l.nodePath), problems: l.problems }));
  };

  // ---- AI ----
  const setBusyState = (on: boolean, label?: string) => {
    busyRef.current = on;
    setBusy(on);
    setBusyLabel(on ? label : undefined);
    propsRef.current.onBusyChange(on);
  };

  /** 這一輪 AI 專用的白板介面：這一輪被停止、或這一刷已關閉後一律拒絕。 */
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
      // 送圖之前照當下的設定讀產圖模型（等回覆時在設定停用了就不產圖、白板不變：figureAi.ts）
      generateImage: agentImageGenerator(llm, currentImage),
      getLineSources: () => guard().currentBlame().map((b) => b.source),
      // 名稱查詢只送出化合物名稱；設定中關閉時不提供這個工具
      lookupCompound: ai.settings.pubchem !== false ? (name) => lookupCompound(name, { signal: llm.signal }) : undefined,
      // 插入影片（SPEC §9.2）：學習包的影片複製進 media/，對話附件的影片直接引用
      videoFile: async (storePath) => {
        guard();
        const rel = await boardVideoAccess.localVideo(storePath);
        ensureActive(llm);
        return rel;
      },
      // 看影片的某一段（SPEC §9.2）：本機截圖＋語音辨識，設定選了直接看影片時送影片（一次最多 60 秒，長的錄下那一段）
      viewVideo: async (req) => {
        guard();
        const a = ai;
        const r = await videoViewer({ store, native: a.settings.videoInput === "native", transcribe: videoAsr(a), signal: llm.signal, progress: (label) => setToolProgress(label) })(req);
        ensureActive(llm);
        return r;
      },
      boardVideoPath: (rel) => boardVideoAccess.boardVideoPath(rel),
      // 動畫的旁白（SPEC §11.6）：合成、對齊、存進這一刷的 voice/；用上面的 AI 服務朗讀時用這一輪連上的
      narration: narrationAccess({ store, dir, settings: () => ai.settings, figures: () => attRef.current?.figures ?? {}, signal: llm.signal, ai: llmLink(llm) }),
      // 從講義插入圖片：路徑相對於這一講（或學習包內的完整路徑）；快速學習是共用資源的圖（/chapter/resources/<檔名>）。點陣圖縮到長邊 1600
      lectureImage: async (ref) => {
        let hit: { path: string; caption: string; src: string } | null = null;
        if (quickChapterId) {
          const q = await quickResourceImage(store, quickChapterId, ref);
          hit = q && { path: q.path, caption: q.caption, src: q.dataUrl };
        } else {
          const h = resolveLectureImage(await loadLectureGroups(), session.node, ref);
          hit = h && { ...h, src: await packImageDataUrl(store, projectId, h.path) };
        }
        if (!hit) return null;
        const src = hit.src;
        ensureActive(llm);
        if (src.startsWith("data:image/svg+xml")) return { path: hit.path, caption: hit.caption, dataUrl: src, ...(await imageNaturalSize(src)) };
        const r = await prepareRaster(src);
        return { path: hit.path, caption: hit.caption, dataUrl: r.dataUrl, width: r.width, height: r.height };
      },
    };
  };

  const promptInput = (m: SessionMaterial, q: QuickMaterial | null = quick): SessionPromptInput => ({
    kind: session.kind,
    pack: q ? { title: info.title, language: info.language, subjectProfile: q.settings.subjectProfile, audience: q.settings.audience } : info,
    ...(q ? { quick: q.prompt } : {}),
    guidance: m.guidance,
    lecture: { title: m.lecture.title, objectives: m.lecture.objectives, body: session.kind === "notes" ? m.lecture.body : undefined, node: pack ? session.node : undefined },
    problem: m.problem && { title: m.problem.title, type: m.problem.type, source: m.problem.source, question: m.problem.question, answer: m.problem.answer, guidance: m.problem.guidance },
    userGuidance,
    chem: q ? q.settings.subjectProfile === "science" : chem,
    lectures: pack ? iterLectures(pack).map((l) => ({ node: l.nodePath, title: l.title })) : undefined,
  });

  /**
   * 快速學習：重讀章節的教材（課程簡介、共用資源、其他筆記，SPEC §8.4.4）。這個筆記的學習目標以畫面上的為準
   * （剛改的已經存好），名稱以清單上的為準。學習包的一刷照原本的教材
   */
  const freshMaterial = async (): Promise<{ m: SessionMaterial; q: QuickMaterial | null }> => {
    if (!quickPlace || !material) return { m: material!, q: null };
    const q = await loadQuickMaterial(store, quickPlace.chapter.id, quickPlace.note.id);
    const m = quickSessionMaterial(q, { ...quickPlace.note, name: q.note?.name ?? quickPlace.note.name, objectives: material.lecture.objectives });
    setQuick(q);
    setMaterial(m);
    // 教材改了：涵蓋度標示「可能過時」（提示、評分前會重新檢查）
    const a = attRef.current;
    if (a?.coverage) setCoverageStale(isStale(a.coverage, a.markdown, materialKey(m)));
    return { m, q };
  };

  /** 開始一輪：確認金鑰與同意。回傳連線設定與這一輪的 AbortController；不能開始時回傳 null。 */
  const begin = async (purpose: string, label?: string) => {
    if (busyRef.current || !material || !boardRef.current || !attRef.current) return null;
    if (!ai.hasKey) {
      ai.openSettings();
      return null;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setBusyState(true, label);
    try {
      const conn = await ai.connect(controller.signal, purpose);
      setBanner(null);
      return { conn, controller };
    } catch (e) {
      setBusyState(false);
      abortRef.current = null;
      if (!(e instanceof ConsentDeclinedError)) setBanner((e as Error).message);
      return null;
    }
  };

  const end = () => {
    setBusyState(false);
    setLiveTrace([]);
    setToolProgress(null);
    abortRef.current = null;
  };

  /**
   * 紅筆批改一次（SPEC §10）：呼叫批改員、套用標記（取代上一次的）。回傳對話卡片用的摘要與文字。
   * 失敗時丟出錯誤，什麼都不寫。m：這一輪用的教材（家教的回合裡是那一輪重讀的，和家教同一版；第一輪複查）
   */
  const doReview = async (conn: AiConnection, blame: LineBlame[], trigger: ReviewTrigger, focus?: string, m: SessionMaterial = material!): Promise<{ summary: RedPenSummary; text: string }> => {
    const text = blame.map((b) => b.text).join("\n");
    const model = roleModel(conn.settings, "redPen");
    const runId = uid();
    const now = new Date().toISOString();
    const current = attRef.current!.annotations;
    const out = await runRedPenReview(
      conn.llm,
      model,
      {
        kind: session.kind,
        language: info.language,
        lectureTitle: m.lecture.title,
        objectives: m.lecture.objectives,
        lectureBody: session.kind === "notes" ? m.lecture.body : undefined,
        problem: m.problem && { title: m.problem.title, question: m.problem.question, answer: m.problem.answer },
        guidance: [m.guidance, m.problem?.guidance, userGuidance].filter((x) => x?.trim()).join("\n\n"),
        blame,
        // 只送白板上還找得到的略過標記
        dismissed: current.marks.filter((x) => x.status === "dismissed" && locateQuote(text, x.quote, x.line)),
        focus,
      },
      { runId, now, newId: uid },
    );
    ensureActive(conn.llm);
    if (discarded.current) throw new DOMException(t("session.closed"), "AbortError");
    updateAnnotations((a) => commitReview(a, out.marks, { id: runId, time: now, trigger, model, boardHash: boardHash(text), materialHash: materialKey(m), added: out.marks.length }));
    const summary: RedPenSummary = {
      runId,
      trigger,
      items: out.marks.map((x) => ({ id: x.id, type: x.type, severity: x.severity, line: x.line, quote: x.quote, comment: x.comment, suggestion: x.suggestion })),
    };
    const list = out.marks.map((x, i) => `${i + 1}. ${markLine(x)}`).join("\n");
    return { summary, text: `🖍 ${summaryText(out.marks)}${list ? `\n\n${list}` : ""}` };
  };

  /** 涵蓋度檢查一次（SPEC §8.1）：呼叫檢查員、存下結果。失敗時丟出錯誤，什麼都不寫。m：這一輪用的教材（同上） */
  const doCoverage = async (conn: AiConnection, blame: LineBlame[], trigger: CoverageTrigger, m: SessionMaterial = material!): Promise<CoverageResult> => {
    const text = blame.map((b) => b.text).join("\n");
    const model = roleModel(conn.settings, "coverage");
    const items = await runCoverageCheck(conn.llm, model, { language: info.language, lectureTitle: m.lecture.title, objectives: m.lecture.objectives, lectureBody: m.lecture.body, blame });
    ensureActive(conn.llm);
    if (discarded.current) throw new DOMException(t("session.closed"), "AbortError");
    const result: CoverageResult = { version: 1, time: new Date().toISOString(), trigger, model, boardHash: boardHash(text), materialHash: materialKey(m), items };
    updateCoverage(result);
    return result;
  };

  /** 🔍 檢查涵蓋度 */
  const checkCoverage = async () => {
    const board = boardRef.current;
    if (!board || !material?.lecture.objectives.length) return;
    board.flushTyping();
    const started = await begin(t("session.purposeCoverage"), t("coverage.running"));
    if (!started) return;
    try {
      // 快速學習：先重讀章節的教材（筆記開著時改了課程簡介也用新版；第三輪複查）
      const { m } = await freshMaterial();
      await doCoverage(started.conn, board.currentBlame(), "button", m);
    } catch (e) {
      if ((e as Error).name !== "AbortError") setBanner((e as Error).message);
    } finally {
      end();
    }
  };

  /** 跳到白板的某一行（涵蓋度的證據行號） */
  const jumpToLine = (n: number) => {
    boardRef.current?.revealLine(n);
    setChatOpen(false);
  };

  /** 給口試官的資料：講義、白板、最近的涵蓋度與紅筆、最近幾輪對話 */
  const examinerInput = (blame: LineBlame[], m: SessionMaterial = material!): ExaminerInput => {
    const a = attRef.current!;
    const text = blame.map((b) => b.text).join("\n");
    const recent = a.chat
      .filter((x) => !x.error && !x.assessment && !x.quiz && x.mode !== "quiz")
      .slice(-6)
      .map((x) => `${x.role === "user" ? "學生" : "家教"}：${x.text.replace(/\s+/g, " ").slice(0, 300)}`)
      .join("\n");
    return {
      language: info.language,
      audience: info.audience,
      lectureTitle: m.lecture.title,
      objectives: m.lecture.objectives,
      lectureBody: m.lecture.body,
      blame,
      coverage: a.coverage ? coverageForPrompt(a.coverage) : undefined,
      redPen: marksForPrompt(a.annotations, text) || undefined,
      recentChat: recent || undefined,
    };
  };

  /** 🙋 開始口試（按鈕，或學生在對話中要求、家教 agent 呼叫 start_quiz） */
  const startQuiz = async (source: "button" | "agent", m?: SessionMaterial) => {
    if (session.kind !== "notes") return;
    if (activeQuiz(attRef.current?.quizzes ?? [])) {
      setChatOpen(true); // 口試還在進行：接著考
      return;
    }
    const board = boardRef.current;
    if (!board) return;
    board.flushTyping();
    const started = await begin(t("session.purposeQuiz"), t("quiz.starting"));
    if (!started) return;
    const { conn } = started;
    setChatOpen(true);
    if (source === "button") updateChat((c) => [...c, { id: uid(), role: "user", text: t("quiz.request"), mode: "quiz", time: new Date().toISOString() }]);
    try {
      const model = roleModel(conn.settings, "quiz");
      const id = uid();
      const now = new Date().toISOString();
      // 家教排的口試用那一輪的教材；按鈕開始的先重讀（第三輪複查）
      const mm = m ?? (await freshMaterial()).m;
      const first = await examinerStart(conn.llm, model, examinerInput(board.currentBlame(), mm), { id, startedAt: now, status: "active", model, questions: [] });
      ensureActive(conn.llm);
      if (discarded.current) throw new DOMException(t("session.closed"), "AbortError");
      // 記下每一題對應的學習目標的文字（之後學習目標改了，評分不會照序號算到新的目標上；第四輪複查）
      updateQuizzes((qs) => [...qs, newQuiz(id, model, now, first, mm.lecture.objectives)]);
      updateChat((c) => [
        ...c,
        { id: uid(), role: "assistant", text: `${t("quiz.intro", { min: MIN_QUESTIONS, max: MAX_QUESTIONS })}\n\n${examinerText({ next: first, n: 1 })}`, time: new Date().toISOString(), quiz: { id, n: 1, kind: "examiner" } },
      ]);
    } catch (e) {
      const err = e as Error;
      const stopped = err.name === "AbortError";
      updateChat((c) => [...c, { id: uid(), role: "assistant", text: stopped ? t("chat.stopped") : err.message, time: new Date().toISOString(), error: true }]);
    } finally {
      end();
    }
  };

  /** 口試中：學生的回答交給口試官 */
  const answerQuiz = async (text: string, accepted?: () => void) => {
    const q = activeQuiz(attRef.current?.quizzes ?? []);
    const board = boardRef.current;
    if (!q || !board) return;
    const started = await begin(t("session.purposeQuiz"), t("quiz.judging"));
    if (!started) return;
    const { conn } = started;
    const n = q.questions.length;
    accepted?.();
    updateChat((c) => [...c, { id: uid(), role: "user", text, time: new Date().toISOString(), quiz: { id: q.id, n, kind: "answer" } }]);
    try {
      const mq = (await freshMaterial()).m;
      const step = await examinerAnswer(conn.llm, roleModel(conn.settings, "quiz"), examinerInput(board.currentBlame(), mq), q, text);
      ensureActive(conn.llm);
      if (discarded.current) throw new DOMException(t("session.closed"), "AbortError");
      const now = new Date().toISOString();
      updateQuizzes((qs) => qs.map((x) => (x.id === q.id ? applyAnswer(x, text, step, now, mq.lecture.objectives) : x)));
      updateChat((c) => [
        ...c,
        {
          id: uid(),
          role: "assistant",
          text: examinerText({ result: step.result, feedback: step.feedback, next: step.next, n: n + 1, summary: step.summary }),
          time: now,
          quiz: { id: q.id, n, kind: "examiner", result: step.result, done: !step.next },
        },
      ]);
    } catch (e) {
      const err = e as Error;
      const stopped = err.name === "AbortError";
      updateChat((c) => [...c, { id: uid(), role: "assistant", text: stopped ? t("chat.stopped") : err.message, time: new Date().toISOString(), error: true }]);
    } finally {
      end();
    }
  };

  /** 學生提早結束口試：已回答的題目照樣算，請口試官寫摘要；一題都沒答就直接結束 */
  const finishQuizEarly = async () => {
    const q = activeQuiz(attRef.current?.quizzes ?? []);
    const board = boardRef.current;
    if (!q || !board || busyRef.current) return;
    const done = answered(q).length;
    if (!done) {
      updateQuizzes((qs) => qs.map((x) => (x.id === q.id ? endQuiz(x, new Date().toISOString()) : x)));
      updateChat((c) => [...c, { id: uid(), role: "assistant", text: t("quiz.cancelled"), time: new Date().toISOString(), quiz: { id: q.id, n: 0, kind: "examiner", done: true } }]);
      return;
    }
    const started = await begin(t("session.purposeQuiz"), t("quiz.summarizing"));
    if (!started) return;
    const { conn } = started;
    let summary: { text: string; weak: string[] } | undefined;
    let error: string | null = null;
    try {
      summary = await examinerSummarize(conn.llm, roleModel(conn.settings, "quiz"), examinerInput(board.currentBlame(), (await freshMaterial()).m), q);
      ensureActive(conn.llm);
    } catch (e) {
      if ((e as Error).name === "AbortError") {
        end();
        return;
      }
      error = (e as Error).message;
    }
    // 摘要寫不出來也結束口試（不要讓學生卡在口試裡），已回答的題目照樣算
    const now = new Date().toISOString();
    updateQuizzes((qs) => qs.map((x) => (x.id === q.id ? endQuiz(x, now, summary) : x)));
    updateChat((c) => [
      ...c,
      {
        id: uid(),
        role: "assistant",
        text: `${t("quiz.endedEarly", { n: done })}${summary ? `\n\n${examinerText({ summary })}` : error ? `\n\n${error}` : ""}`,
        time: now,
        quiz: { id: q.id, n: done, kind: "examiner", done: true },
      },
    ]);
    end();
  };

  /** 🖍 批改按鈕 */
  const review = async () => {
    const board = boardRef.current;
    if (!board) return;
    board.flushTyping();
    const blame = board.currentBlame();
    if (!hasReviewableLines(blame)) {
      setBanner(t("redpen.empty"));
      return;
    }
    const started = await begin(t("session.purposeRedPen"), t("redpen.running"));
    if (!started) return;
    updateChat((c) => [...c, { id: uid(), role: "user", text: t("redpen.request"), mode: "review", time: new Date().toISOString() }]);
    try {
      const { m } = await freshMaterial();
      const r = await doReview(started.conn, blame, "button", undefined, m);
      updateChat((c) => [...c, { id: uid(), role: "assistant", text: r.text, time: new Date().toISOString(), redPen: r.summary }]);
    } catch (e) {
      const err = e as Error;
      const stopped = err.name === "AbortError";
      updateChat((c) => [...c, { id: uid(), role: "assistant", text: stopped ? t("chat.stopped") : err.message, time: new Date().toISOString(), error: true }]);
    } finally {
      end();
    }
  };

  /** 長上下文壓縮的摘要設定（SPEC §12.8）：讀這一刷的摘要、用家教的模型摘要、存檔前確認還沒停止。讀不到摘要檔時丟出錯誤 */
  const memoryFor = async (conn: AiConnection): Promise<MemoryOptions> => {
    const saved = await readSummary(store, dir);
    const summaryModel = conn.settings.agentModel;
    return {
      summary: saved,
      summarize: makeSummarizer(conn.llm, summaryModel),
      save: async (s) => {
        const next: ConversationSummary = { ...s, updatedAt: new Date().toISOString(), model: summaryModel };
        await writeSummary(store, dir, next, () => {
          ensureActive(conn.llm);
          if (discarded.current) throw new DOMException(t("session.closed"), "AbortError");
        });
        setSummary(next);
      },
    };
  };

  // 上下文用量的固定部分（系統提示、講義或題目）與塗鴉牆：打開時、每一輪結束後估一次（SPEC §12.8）
  useEffect(() => {
    if (!material || busy) return;
    let alive = true;
    void (async () => {
      try {
        const input = { ...promptInput(material, quick), lectures: await promptLectures() };
        const c = buildContext(input);
        const fixed = estimateTokens(`${buildSystemPrompt(input)}\n${c.text}\n${c.ack}`) + (material.problem?.images.length ?? 0) * 1000;
        const pad = await readScratchpad(store, dir).catch(() => "");
        if (alive) setCtxBase({ fixed, scratchpad: estimateTokens(pad) });
      } catch {
        if (alive) setCtxBase(null);
      }
    })();
    return () => {
      alive = false;
    };
    // promptInput、promptLectures 每次重繪都是新的函式：只在教材、章節設定改變或一輪結束時重估
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [material, quick, busy, store, dir]);

  /** 🗜 手動壓縮上下文（SPEC §12.8，2026-11-25）：最近 4 輪以外的對話全部併進摘要；可以按 ⏹ 停止 */
  const compactContext = async () => {
    const started = await begin("壓縮上下文", "🗜 壓縮上下文中…");
    if (!started) return;
    try {
      const r = await compactHistory(historyFrom(attRef.current!.chat), await memoryFor(started.conn), started.conn.llm);
      if (!r.folded) setBanner("沒有可以壓縮的對話：最近 4 輪以外都已經摘要過。");
    } catch (e) {
      if ((e as Error).name !== "AbortError") setBanner((e as Error).message);
    } finally {
      end();
    }
  };

  const runTurn = async (text: string, mode: AgentMode, files: PendingFile[] = [], accepted?: () => void) => {
    const started = await begin(t("session.purposeTutor"));
    if (!started) return;
    if (files.length) setBusyLabel(t("attach.saving"));
    const { conn } = started;
    let m = material!;
    const board = boardRef.current!;
    board.flushTyping();
    const history = historyFrom(attRef.current!.chat);
    // 上一輪和家教對話的時間：之後學生放上白板的圖跟著這一則訊息（SPEC §12.6）
    const since = lastTurnTime(attRef.current!.chat);
    // 附件先存進這一刷的資料夾（文件轉成文字）；失敗就不送出
    let saved: Awaited<ReturnType<typeof savePending>> = [];
    try {
      saved = await savePending(store, dir, files, { heicToJpeg: heicConverter(boardPdfAccess), signal: started.controller.signal });
    } catch (e) {
      // 轉 HEIC 時按了 ⏹：不用說明，草稿與附件留在輸入框（和存完才停一樣）
      if (!started.controller.signal.aborted) setBanner((e as Error).message);
      end();
      return;
    }
    // 存附件時按了 ⏹：剛存的附件刪掉，草稿與附件留在輸入框（不當成已送出）
    if (started.controller.signal.aborted || discarded.current) {
      try {
        await removeAttachments(store, dir, saved);
      } catch {
        /* 清不掉就算了：不影響使用，下次整理時再刪 */
      } finally {
        end();
      }
      return;
    }
    setBusyLabel(undefined);
    accepted?.();
    // 互動模擬的紀錄（SPEC §9.3）：跟著這一則訊息給 AI（接在最後，前面的快取照樣有效）
    const simLog = simReports.take();
    updateChat((c) => [
      ...c,
      { id: uid(), role: "user", text: text || t("attach.only"), mode, time: new Date().toISOString(), ...(saved.length ? { attachments: saved } : {}), ...(simLog ? { simLog } : {}) },
    ]);
    setLiveTrace([]);
    let startQuizAfter = false;
    /** 這一輪的步驟（停止時保留已經完成的部分） */
    const turnTrace: AgentTraceItem[] = [];
    /** 這一輪 Python 產生的檔案（outputs/ 裡的相對路徑） */
    const turnOutputs: string[] = [];
    try {
      // 快速學習：每一輪重讀章節的教材（改了課程簡介、共用資源，下一輪就用新的；SPEC §8.4.4）
      const fresh = await freshMaterial();
      m = fresh.m;
      const input = { ...promptInput(m, fresh.q ?? quick), lectures: await promptLectures() };
      const ctx = buildContext(input);
      const images = m.problem ? await imagesAsDataUrls(store, projectId, m.problem.images) : [];
      // 學生在對話中要求批改時，家教 agent 透過工具呼叫同一個紅筆批改員
      let turnReview: RedPenSummary | undefined;
      let pendingQuiz = false;
      const host = makeHost(conn.llm);
      host.redPenReview = async (focus) => {
        const b = boardRef.current;
        if (!b || discarded.current) throw new DOMException(t("session.closed"), "AbortError");
        const blame = b.currentBlame();
        if (!hasReviewableLines(blame)) return "白板上還沒有學生自己寫的內容，不需要批改。請在 reply 中鼓勵學生先寫一些。";
        // 和家教同一版的教材（快速學習每一輪重讀，見 freshMaterial）
        const r = await doReview(conn, blame, "agent", focus, m);
        turnReview = r.summary;
        return `${r.text}\n\n（學生在白板上看得到這些紅筆。請在 reply 中引導學生先處理最重要的一個，不要直接給正確答案。）`;
      };
      // 教學筆記的自由對話：學生要求「考考我」時，這一輪結束後開始口試
      if (session.kind === "notes")
        host.startQuiz = () => {
          pendingQuiz = true;
          return "已安排口試：這一輪結束後，由口試官出第一題。請用 reply 簡短告訴學生口試要開始了（口試中白板唯讀、講義先收起來），不要自己出題。";
        };
      // 💡 提示（教學筆記）：先檢查涵蓋度，結果交給家教 agent（白板沒變就沿用上次的）
      let coverageText: string | undefined;
      if (session.kind === "notes" && mode === "hint" && m.lecture.objectives.length && board.getText().trim()) {
        try {
          const cur = attRef.current!.coverage;
          const cov = cur && !isStale(cur, board.getText(), materialKey(m)) ? cur : await doCoverage(conn, board.currentBlame(), "hint", m);
          coverageText = coverageForPrompt(cov);
          setLiveTrace((cur2) => [...cur2, { kind: "observation", title: t("coverage.done") }]);
        } catch (e) {
          if ((e as Error).name === "AbortError") throw e;
          setLiveTrace((cur2) => [...cur2, { kind: "error", title: (e as Error).message }]);
        }
      }
      // 嚴格模式：寫上白板前先送內容審查員（SPEC §12.4）
      const review = { checked: 0, passed: 0, rejected: 0, errors: 0 };
      if (conn.settings.strictMode)
        host.reviewWrite = async ({ mode: writeMode, before, after, figures }) => {
          const changed = changedLines(before, after);
          if (!changed.length) return { pass: true, feedback: "" };
          const lines = after.split("\n");
          // 這次新增的行裡放的圖（從講義插入的圖是原始教材，不審查）
          const figs: ReviewFigure[] = [];
          for (const path of new Set(changed.map((n) => FIGURE_LINE_RE.exec(lines[n - 1] ?? "")?.[2]).filter((x): x is string => !!x))) {
            const svg = figures[path] ?? attRef.current!.figures[path];
            const meta = svg ? readFigureMeta(svg) : null;
            if (!svg || meta?.origin === "lecture") continue;
            figs.push({ path, caption: meta?.caption ?? "", kind: figureKind(meta), description: describeFigure(meta), png: await svgToPngDataUrl(stillFigureSvg(svg)) });
          }
          const model = roleModel(conn.settings, "review");
          const canSeeImages = (await modelCapabilities(conn.llm, model))?.images ?? true;
          try {
            const verdict = await reviewContent(conn.llm, model, {
              mode: writeMode,
              kind: session.kind,
              language: info.language,
              lectureTitle: m.lecture.title,
              objectives: m.lecture.objectives,
              lectureBody: m.lecture.body,
              problem: m.problem && { title: m.problem.title, question: m.problem.question, answer: m.problem.answer },
              board: lines,
              changed,
              figures: figs,
              canSeeImages,
            });
            review.checked++;
            if (verdict.pass) review.passed++;
            else review.rejected++;
            const note = figs.length && !verdict.imagesChecked ? "\n（審查員的模型不能讀圖，圖只審了描述）" : "";
            return { pass: verdict.pass, feedback: verdictText(verdict) + note };
          } catch (e) {
            review.errors++;
            throw e;
          }
        };
      // 對話附件：這一則附上的圖片與文件（短的整份、長的目錄），以及之前的附件清單；AI 需要時用工具再讀
      const all = allAttachments(attRef.current!.chat);
      // 每次讀取的字數上限照家教模型的上下文收小（小模型不超過有效門檻的 1/5，SPEC §12.8）
      const limit = readLimitFor(conn.settings, (await modelCapabilities(conn.llm, conn.settings.agentModel).catch(() => undefined))?.contextLength);
      const att = all.length ? await turnAttachments(store, dir, all, saved, limit) : null;
      if (all.length) host.attachments = attachmentAccess(store, dir, all, { renderPdfPage: renderPdfPageForAi });
      // 唯讀的虛擬檔案系統（SPEC §12.8）：這個學習包（/course）與這一刷的對話、附件（/this）
      const packImage = async (rel: string) => {
        const src = await packImageDataUrl(store, projectId, rel);
        ensureActive(conn.llm);
        return src.startsWith("data:image/svg+xml") ? src : (await prepareRaster(src)).dataUrl;
      };
      const vfs = new Vfs(
        [
          // 學習包（/course）；快速學習是這一章的課程簡介、共用資源與其他筆記（/chapter，唯讀；SPEC §8.4.4）
          ...(pack ? [courseMount(store, projectId, pack, "/course", packImage)] : []),
          ...(quickPlace
            ? [
                chapterMount({
                  store,
                  chapter: quickPlace.chapter,
                  skipNote: quickPlace.note.id,
                  records: () => loadQuickRecords(store, quickPlace.chapter.id),
                  renderPdfPage: renderPdfPageForAi,
                  svgToPng: (svg) => svgToPngDataUrl(stillFigureSvg(svg)),
                }),
              ]
            : []),
          thisMount({ store, dir, chat: () => attRef.current?.chat ?? [], assistant: "家教", attachments: () => all, renderPdfPage: renderPdfPageForAi }),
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
      // 一次放好幾頁 PDF（SPEC §11.5）：和「📄 插入 PDF」同一套；轉寫用這一輪的連線與家教的模型，進度顯示在對話裡
      host.pdfPages = agentPdfPages({
        pdf: boardPdfAccess,
        vfs,
        transcribe: pageTranscriber(conn.llm, conn.settings.agentModel),
        signal: started.controller.signal,
        progress: (label) => setToolProgress(label),
      });
      // Python 資料分析（SPEC §12.9）：檔案從虛擬檔案系統帶入，產生的檔案存在這一刷的 outputs/（這一輪的列在回覆下面，可以下載）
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
      // 語意搜尋（SPEC §12.8）：設定中開啟、而且這個學習包的索引建立過才提供；剛存的附件先在背景算向量
      const sem = semanticConfig(conn.settings);
      if (sem) {
        if (saved.length) void warmVectors(store, vfs, "/this/attachments", sem, guardedEmbed(sem));
        // 快速學習沒有要先建的學習包索引：共用資源、其他筆記和附件一樣，查詢時補算向量
        if (quickPlace || (await packIndexReady(store, projectId, sem))) host.semanticSearch = (args) => semanticSearch(store, vfs, args, sem, guardedEmbed(sem), conn.llm.signal, undefined, guardedRerank(sem));
      }
      // AI 塗鴉牆：讀不到時這一輪不提供（免得 AI 以為是空的、整理時蓋掉原本的內容）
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
        memory = await memoryFor(conn);
      } catch {
        memory = undefined;
      }
      const lastQuiz = latestDoneQuiz(attRef.current!.quizzes);
      // 學生上一輪之後放上白板的圖（SPEC §12.6）：前幾張轉成圖片跟著這一則訊息，其他的列出來請 AI 用 view_figure 看
      const boardImages = await renderBoardImages(newBoardImages(board.getText(), getFigure, since), getFigure, (svg) => figureImageForAi(stillFigureSvg(svg)));
      const redPen = marksForPrompt(attRef.current!.annotations, board.getText());
      const res = await runAgentTurn({
        llm: conn.llm,
        model: conn.settings.agentModel,
        protocol: conn.settings.protocol,
        maxSteps: maxSteps(conn.settings),
        limits: roundLimits(conn.settings),
        context: { system: buildSystemPrompt(input), text: ctx.text, ack: ctx.ack, images },
        history,
        mode,
        userText: withSimLog(text, simLog),
        timeline: formatTimelineForAI(board.checkpoints),
        redPen: redPen || undefined,
        imageGen: imageReady(conn.settings),
        coverage: coverageText,
        quiz: lastQuiz ? quizForPrompt(lastQuiz, m.lecture.objectives) : undefined,
        attachments: att?.text || undefined,
        userImages: att?.images,
        boardImages,
        scratchpad,
        contextLimit: conn.settings.contextLimit,
        memory,
        host,
        // 工具清單和 system prompt 用同一個科目（快速學習每一輪重讀章節的設定；第二輪複查：原本用畫面那一次的科目）
        chem: !!input.chem,
        onTrace: (item) => {
          turnTrace.push(item);
          setLiveTrace((cur) => [...cur, item]);
        },
      });
      // 上一次請求實際用了多少（對話框的上下文用量；SPEC §12.8）：沒回報就不顯示
      setLastPrompt((prev) => lastPromptAfterTurn(prev, { result: res }));
      updateChat((c) => [
        ...c,
        { id: uid(), role: "assistant", text: res.reply, time: new Date().toISOString(), trace: res.trace, actions: res.actions, redPen: turnReview, ...(review.checked || review.errors ? { review } : {}), ...(res.exhausted ? { exhausted: true } : {}), ...outputsField(turnOutputs) },
      ]);
      startQuizAfter = pendingQuiz;
    } catch (e) {
      setLastPrompt((prev) => lastPromptAfterTurn(prev, { error: e }));
      // 停止、出錯時，Python 已經存好的檔案照樣附上（才有下載按鈕）
      updateChat((c) => [...c, interruptedMessage(e as Error, turnTrace, outputsField(turnOutputs))]);
    } finally {
      end();
    }
    if (startQuizAfter) await startQuiz("agent", m);
  };

  const assess = async () => {
    const board = boardRef.current;
    if (!board) return;
    // 快速學習的筆記沒有學習目標時不能評分（教學筆記的評分看學習目標的涵蓋度；SPEC §8.4.3）
    if (quickPlace && !material?.lecture.objectives.length) {
      setBanner(t("quick.assessNeedsObjectives"));
      return;
    }
    board.flushTyping();
    const blame = board.currentBlame();
    if (!blame.some((b) => b.text.trim())) {
      setBanner(t("assess.empty"));
      return;
    }
    const started = await begin(t("session.purposeAssess"), t("assess.running"));
    if (!started) return;
    const { conn, controller } = started;
    let m = material!;
    updateChat((c) => [...c, { id: uid(), role: "user", text: t("assess.request"), mode: "assess", time: new Date().toISOString() }]);
    try {
      // 先確認這台裝置的 id（存評分紀錄要用）：寫不進 device.json 時在呼叫評分 API 之前就停（2026-11-25 程式複查：
      // 原本評分完才讀，重試照樣花費用、分數存不下來）
      const deviceId = await getDeviceId(store);
      // 快速學習：評分前重讀章節的教材（批改、涵蓋度、評分員都用這一版；第二輪複查）
      m = (await freshMaterial()).m;
      // 評分前先用紅筆批改、檢查涵蓋度（兩個同時跑；白板在上次之後沒變就沿用）；任何一個失敗就不評分（fail-closed）
      const reviewable = hasReviewableLines(blame);
      const text = board.getText();
      // 白板或教材改過就重新批改（第三輪複查：原本只看白板）
      const needRed = reviewable && needsReview(attRef.current!.annotations, text, materialKey(m));
      const curCov = attRef.current!.coverage;
      const needCov = session.kind === "notes" && m.lecture.objectives.length > 0 && (!curCov || isStale(curCov, text, materialKey(m)));
      if (needRed || needCov) {
        setBusyLabel(t(needRed && needCov ? "assess.preparing" : needRed ? "assess.reviewing" : "assess.covering"));
        const [r] = await Promise.all([needRed ? doReview(conn, blame, "assess", undefined, m) : Promise.resolve(null), needCov ? doCoverage(conn, blame, "assess", m) : Promise.resolve(null)]);
        if (r) updateChat((c) => [...c, { id: uid(), role: "assistant", text: `${t("redpen.beforeAssess")}\n\n${r.text}`, time: new Date().toISOString(), redPen: r.summary }]);
        setBusyLabel(t("assess.running"));
      }
      const cov = session.kind === "notes" ? attRef.current!.coverage : null;
      const lastQuiz = session.kind === "notes" ? latestDoneQuiz(attRef.current!.quizzes) : undefined;
      const ann = attRef.current!.annotations;
      const shownMarks = locateActive(ann, board.getText()).map((x) => x.mark);
      // 結構答案：找出學生最後畫的結構，用 RDKit 比對（不靠 AI 目測）
      const structure = m.problem?.answerSmiles.length
        ? await checkStructureAnswer(m.problem.answerSmiles, findStudentStructures(board.getText(), blame, attRef.current!.figures))
        : undefined;
      const assessModel = roleModel(conn.settings, "assess");
      const out = await runAssessment(conn.llm, assessModel, {
        kind: session.kind,
        lectureTitle: m.lecture.title,
        objectives: m.lecture.objectives,
        lectureBody: m.lecture.body,
        problem: m.problem && { title: m.problem.title, type: m.problem.type, question: m.problem.question, answer: m.problem.answer },
        blame,
        chat: attRef.current!.chat,
        checkpoints: board.checkpoints,
        structure,
        redPen: reviewable ? marksForPrompt(ann, board.getText()) : undefined,
        coverage: cov?.items,
        // 口試答對的目標照當時記下的文字對到現在的學習目標（改掉的不算；第四輪複查）
        quiz: lastQuiz && { text: quizForPrompt(lastQuiz, m.lecture.objectives), correctObjectives: correctObjectives(lastQuiz, m.lecture.objectives), questions: answered(lastQuiz).length },
      });
      const counts = countMarks(shownMarks);
      const rec: AssessmentRecord = {
        id: uid(),
        deviceId,
        // 快速學習：專案 id 是章節 id，節點與這一刷都是筆記（SPEC §8.4.8）
        projectId: quickPlace ? quickPlace.chapter.id : projectId,
        ...(quickPlace ? { source: "quick" as const } : {}),
        packVersion: pack?.version ?? "",
        nodePath: session.node,
        sessionKind: session.kind,
        ...(session.pid ? { problemId: session.pid } : {}),
        attemptId: attempt.id,
        attemptName: attempt.name,
        time: new Date().toISOString(),
        rubric: out.rubric,
        score: out.score,
        breakdown: out.breakdown,
        strengths: out.strengths,
        weaknesses: out.weaknesses,
        suggestions: out.suggestions,
        stats: { ...out.stats, redPen: { cross: counts.cross, strike: counts.strike, underline: counts.underline, check: counts.check, major: counts.major, minor: counts.minor } } as unknown as Record<string, unknown>,
        model: assessModel,
        checkpointSeq: board.checkpoints[board.checkpoints.length - 1]?.seq ?? 0,
      };
      // 評分回來了，但已經按了 ⏹（或這一刷已關閉）：不寫評分紀錄
      ensureActive(conn.llm);
      if (discarded.current) throw new DOMException(t("session.closed"), "AbortError");
      await appendRecord(store, rec, () => {
        ensureActive(conn.llm);
        if (discarded.current) throw new DOMException(t("session.closed"), "AbortError");
      });
      updateChat((c) => [...c, { id: uid(), role: "assistant", text: t("assess.summary", { score: rec.score }), time: rec.time, assessment: rec }]);
      propsRef.current.onAssessed(rec);
    } catch (e) {
      // 一項前置檢查先失敗時，停止另一項，避免白板解鎖後還寫回結果。
      controller.abort();
      const err = e as Error;
      const stopped = err.name === "AbortError";
      updateChat((c) => [...c, { id: uid(), role: "assistant", text: stopped ? t("chat.stopped") : err.message, time: new Date().toISOString(), error: true }]);
    } finally {
      end();
    }
  };

  // ---- 快速學習：學習目標（SPEC §8.4.3）----
  /** 存學習目標；改了之後舊的涵蓋度結果作廢（目標對不上了，和學習包更新時一樣） */
  const saveObjectives = async (list: string[]) => {
    if (!quickPlace || !material) return;
    const saved = await setNoteObjectives(store, quickPlace.chapter.id, quickPlace.note.id, list);
    setMaterial((m) => (m ? { ...m, lecture: { ...m.lecture, objectives: saved } } : m));
    propsRef.current.onQuickNoteChanged?.();
    const a = attRef.current;
    if (a?.coverage && !normalizeCoverage(a.coverage, saved)) updateCoverage(null);
  };

  /** 🪄 請 AI 擬學習目標：和 AI 回答一樣鎖定、可以按 ⏹；結果放進編輯框，學生按「儲存」才存 */
  const draftObjectivesTurn = async (): Promise<string[] | null> => {
    const board = boardRef.current;
    if (!quickPlace || !board) return null;
    board.flushTyping();
    const started = await begin(t("quick.purposeDraft"), t("quick.drafting"));
    if (!started) return null;
    try {
      const { q } = await freshMaterial();
      const qm = q ?? quick;
      if (!qm) return null;
      const list = await draftObjectives(started.conn.llm, started.conn.settings.agentModel, {
        chapter: info.title,
        note: qm.note?.name ?? quickPlace.note.name,
        audience: qm.settings.audience,
        quick: qm.prompt,
        board: board.getText(),
      });
      ensureActive(started.conn.llm);
      return discarded.current ? null : list;
    } catch (e) {
      if ((e as Error).name !== "AbortError") setBanner((e as Error).message);
      return null;
    } finally {
      end();
    }
  };

  // ---- 快捷按鈕（口試中全部停用）----
  const quiz = activeQuiz(quizzes);
  const baseActions: QuickAction[] =
    session.kind === "notes"
      ? [
          { id: "teach", icon: "🎓", label: t("notes.teach"), title: t("notes.teachTip") },
          { id: "feynman", icon: "🧑‍🏫", label: t("notes.feynman"), title: t("notes.feynmanTip") },
          { id: "hint", icon: "💡", label: t("notes.hint") },
          { id: "review", icon: "🖍", label: t("redpen.button"), title: t("redpen.tip") },
          { id: "quiz", icon: "🙋", label: t("notes.quiz"), title: t("notes.quizTip") },
          // 快速學習的筆記沒有學習目標時不能評分（SPEC §8.4.3）
          { id: "assess", icon: "📝", label: t("assess.button"), ...(quickPlace && !material?.lecture.objectives.length ? { disabled: true, title: t("quick.assessNeedsObjectives") } : {}) },
        ]
      : [
          { id: "hint", icon: "💡", label: t("problem.hint") },
          { id: "step", icon: "✍️", label: t("problem.step") },
          { id: "review", icon: "🖍", label: t("redpen.button"), title: t("redpen.tip") },
          { id: "reveal", icon: "📖", label: t("problem.reveal"), caution: true },
          { id: "assess", icon: "📝", label: t("assess.button") },
        ];
  const actions = quiz ? baseActions.map((a) => ({ ...a, disabled: true, title: t("quiz.actionsLocked") })) : baseActions;

  const onAction = (id: string) => {
    switch (id) {
      case "teach":
        return void runTurn(QUICK_PROMPTS.teach, "teach");
      case "feynman":
        return void runTurn(QUICK_PROMPTS.feynman, "feynman");
      case "hint":
        return void runTurn(session.kind === "notes" ? t("notes.hintPrompt") : QUICK_PROMPTS.hint, "hint");
      case "step":
        return void runTurn(QUICK_PROMPTS.step, "step");
      case "reveal":
        return setConfirmReveal(true);
      case "review":
        return void review();
      case "quiz":
        return void startQuiz("button");
      case "assess":
        return void assess();
    }
  };

  if (loadError) return <p className="warn">{t("session.loadError", { message: loadError })}</p>;
  if (!material || !initial) return <p className="loading">{t("app.loading")}</p>;

  // 對話框最下面的上下文用量（SPEC §12.8）：下一輪一開始就會送出的量（估算）
  const histNow = historyFrom(chat);
  const usage = historyUsage(histNow, summary);
  const caps = cachedModelCapabilities(ai.settings.baseUrl, ai.settings.agentModel, ai.apiKey ?? ai.settings.apiKey);
  const boardNow = boardTokens || estimateTokens(attRef.current?.markdown ?? "");
  const contextStatus: ContextStatus = {
    used: ctxBase ? ctxBase.fixed + ctxBase.scratchpad + usage.summary + usage.history + boardNow : null,
    limit: effectiveLimit(ai.settings.contextLimit, caps?.contextLength),
    modelContext: caps?.contextLength,
    parts: ctxBase
      ? [
          { label: "固定部分（系統提示、講義或題目）", tokens: ctxBase.fixed },
          { label: summary ? `較早的對話摘要（第 1～${summary.turns} 輪）` : "較早的對話摘要（還沒有）", tokens: usage.summary },
          { label: `對話歷史（${usage.keptTurns} 輪原文）`, tokens: usage.history },
          { label: "白板", tokens: boardNow },
          { label: "AI 塗鴉牆", tokens: ctxBase.scratchpad },
        ]
      : undefined,
    lastActual: lastPrompt,
    compactable: compactableTurns(histNow, summary),
    onCompact: () => void compactContext(),
  };

  return (
    <div className={`session ${chatOpen ? "drawer-chat" : ""}`}>
      <PaneDivider which="chat" />
      <div className="session-main">
        <div className="session-bar">
          {quickPlace ? (
            <QuickNotesHeader
              name={quickPlace.note.name}
              intro={quick?.intro ?? ""}
              objectives={material.lecture.objectives}
              coverage={coverage}
              coverageStale={coverageStale}
              busy={busy}
              quizActive={!!quiz}
              onCheck={() => void checkCoverage()}
              onJumpLine={jumpToLine}
              onSave={saveObjectives}
              onDraft={draftObjectivesTurn}
            />
          ) : session.kind === "notes" ? (
            <NotesHeader
              store={store}
              projectId={projectId}
              node={session.node}
              material={material}
              coverage={coverage}
              coverageStale={coverageStale}
              busy={busy}
              quizActive={!!quiz}
              onCheck={() => void checkCoverage()}
              onJumpLine={jumpToLine}
            />
          ) : (
            <ProblemHeader
              store={store}
              projectId={projectId}
              session={session}
              material={material}
              userGuidance={userGuidance}
              onSaveGuidance={async (text) => {
                await saveSessionGuidance(store, projectId, session, text);
                setUserGuidance(text.trim());
              }}
            />
          )}
          <button type="button" className="btn small primary session-chat-btn" onClick={() => setChatOpen(true)}>
            🤖 {t("session.tutor")}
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
          workspaceKey={placeKey(place)}
          initialText={initial.markdown}
          initialCheckpoints={initial.checkpoints}
          initialUndo={initial.undo}
          locked={busy || !!quiz}
          lockMessage={quiz && !busy ? t("quiz.lock") : undefined}
          resolveAsset={resolveAsset}
          getFigure={getFigure}
          addFigure={addFigure}
          figureAi={figureAi}
          subjectHint={subjectHint}
          chemLookup={ai.settings.pubchem !== false ? (name) => lookupCompound(name) : undefined}
          redPen={redPenProps}
          lectureImages={lectureImages}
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
        title={`🤖 ${t("session.tutor")}`}
        subtitle={session.kind === "notes" ? t("notes.chatSub") : t("problem.chatSub")}
        intro={session.kind === "notes" ? <NotesIntro quick={!!quickPlace} /> : <ProblemIntro />}
        messages={chat}
        summary={summary}
        busy={busy}
        busyLabel={busyLabel}
        toolProgress={toolProgress ?? undefined}
        onDownloadOutput={(rel) => void downloadOutput(store, dir, rel).catch((e) => setBanner((e as Error).message))}
        liveTrace={liveTrace}
        hasKey={ai.hasKey}
        actions={actions}
        modeIcon={MODE_ICON}
        onAction={onAction}
        onSend={(text, files, accepted) => void (quiz ? answerQuiz(text, accepted) : runTurn(text, "chat", files, accepted))}
        simReports={quiz ? undefined : simReports}
        attachments={{ disabled: quiz ? t("attach.quizOff") : undefined, access: attachUi }}
        voice={voice}
        context={contextStatus}
        speech={speech}
        badges={[...(ai.settings.strictMode ? ["🛡 嚴格模式"] : []), ...(ai.settings.freeMode ? ["🆓 免費模式"] : [])]}
        onJumpMark={jumpToMark}
        placeholder={quiz ? t("quiz.placeholder") : undefined}
        banner={
          quiz ? (
            <div className="quiz-banner">
              <span>{t("quiz.banner", { n: quiz.questions.length, min: MIN_QUESTIONS, max: MAX_QUESTIONS })}</span>
              <button type="button" className="btn small" disabled={busy} onClick={() => void finishQuizEarly()}>
                {t("quiz.end")}
              </button>
            </div>
          ) : undefined
        }
        onStop={() => abortRef.current?.abort()}
        onClose={() => setChatOpen(false)}
      />
      {chatOpen && <div className="drawer-backdrop" onClick={() => setChatOpen(false)} />}
      {confirmReveal && (
        <ConfirmDialog
          title={t("problem.revealTitle")}
          message={t("problem.revealBody")}
          confirmLabel={t("problem.revealConfirm")}
          onCancel={() => setConfirmReveal(false)}
          onConfirm={() => {
            setConfirmReveal(false);
            void runTurn(QUICK_PROMPTS.reveal, "reveal");
          }}
        />
      )}
    </div>
  );
}

function NotesIntro({ quick }: { quick?: boolean }) {
  return (
    <>
      <p>{t(quick ? "quick.chatIntro" : "notes.intro1")}</p>
      <ul>
        <li>🎓 {t("notes.introTeach")}</li>
        <li>🧑‍🏫 {t("notes.introFeynman")}</li>
        <li>🖍 {t("notes.introReview")}</li>
        <li>🙋 {t("notes.introQuiz")}</li>
        <li>📝 {t("notes.introAssess")}</li>
      </ul>
    </>
  );
}

function ProblemIntro() {
  return (
    <>
      <p>{t("problem.intro1")}</p>
      <ul>
        <li>💡 {t("problem.introHint")}</li>
        <li>✍️ {t("problem.introStep")}</li>
        <li>🖍 {t("problem.introReview")}</li>
        <li>📝 {t("problem.introAssess")}</li>
      </ul>
    </>
  );
}

/** 教學筆記上方：學習目標與涵蓋度，可以打開講義（照抄講義的內容在逐行來源記為「貼上」；口試中不能打開）。 */
function NotesHeader(props: {
  store: FileStore;
  projectId: string;
  node: string;
  material: SessionMaterial;
  coverage: CoverageResult | null;
  coverageStale: boolean;
  busy: boolean;
  quizActive: boolean;
  onCheck(): void;
  onJumpLine(n: number): void;
}) {
  const [open, setOpen] = useState(true);
  const [showLecture, setShowLecture] = useState(false);
  const { lecture } = props.material;
  // 有新的涵蓋度結果時展開，讓學生看得到
  const covTime = props.coverage?.time;
  useEffect(() => {
    if (covTime) setOpen(true);
  }, [covTime]);
  return (
    <section className={`problem-card notes-card ${open ? "open" : ""}`}>
      <div className="problem-card-head">
        <button type="button" className="problem-card-toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <span className="problem-card-title">✎ {lecture.title}</span>
          <span className="toggle">{open ? t("session.collapse") : t("notes.showObjectives")}</span>
        </button>
        <button
          type="button"
          className={`restart-btn ${showLecture && !props.quizActive ? "on" : ""}`}
          disabled={props.quizActive}
          title={props.quizActive ? t("quiz.noLecture") : undefined}
          onClick={() => setShowLecture((v) => !v)}
        >
          📖 {showLecture && !props.quizActive ? t("notes.hideLecture") : t("notes.showLecture")}
        </button>
      </div>
      {open && (
        <div className="problem-card-body">
          {lecture.objectives.length > 0 && (
            <NotesObjectives
              objectives={lecture.objectives}
              coverage={props.coverage}
              stale={props.coverageStale}
              busy={props.busy}
              onCheck={props.onCheck}
              onJumpLine={props.onJumpLine}
            />
          )}
          {showLecture && !props.quizActive && <LectureBody store={props.store} projectId={props.projectId} node={props.node} />}
        </div>
      )}
    </section>
  );
}

function LectureBody(props: { store: FileStore; projectId: string; node: string }) {
  const { data, error } = usePackMarkdown(props.store, props.projectId, `${props.node}/lecture.md`);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current && data) void hydrate(ref.current);
  }, [data]);
  if (error) return <p className="warn">{error}</p>;
  if (!data) return <p className="muted">{t("app.loading")}</p>;
  return <div ref={ref} className="md lecture-inline" dangerouslySetInnerHTML={{ __html: data.html }} />;
}

/** 經典題目上方：題目卡（只有題目，沒有答案）與使用者自己加的教學方針。 */
function ProblemHeader(props: {
  store: FileStore;
  projectId: string;
  session: SessionRef;
  material: SessionMaterial;
  userGuidance: string;
  onSaveGuidance(text: string): Promise<void>;
}) {
  const p = props.material.problem!;
  const [open, setOpen] = useState(true);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(props.userGuidance);
  const [saving, setSaving] = useState(false);
  const { data } = usePackMarkdown(props.store, props.projectId, `${props.session.node}/problems/${props.session.pid}/question.md`);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current && data) void hydrate(ref.current);
  }, [data, open]);
  const chips = [p.type && tOr(`problems.type.${p.type}`, p.type), p.difficulty !== null && t("problems.difficulty", { n: p.difficulty })].filter(Boolean) as string[];
  return (
    <section className={`problem-card ${open ? "open" : ""}`}>
      <div className="problem-card-head">
        <button type="button" className="problem-card-toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <span className="problem-card-title">📄 {p.title}</span>
          <span className="chips-inline">
            {chips.map((c) => (
              <span key={c} className="chip static">
                {c}
              </span>
            ))}
          </span>
          <span className="toggle">{open ? t("session.collapse") : t("problem.expand")}</span>
        </button>
      </div>
      {open && (
        <div className="problem-card-body">
          {data ? <div ref={ref} className="md" dangerouslySetInnerHTML={{ __html: data.html }} /> : <p className="muted">{t("app.loading")}</p>}
          {p.source && <div className="muted tiny source">{t("problems.source", { source: p.source })}</div>}
          {!p.verified && <div className="warn tiny">⚠ {t("problems.unverified")}</div>}
          <details className="guidance-box">
            <summary>
              🧭 {t("problem.guidance")}
              {props.userGuidance && <span className="chip static">{t("problem.guidanceSet")}</span>}
            </summary>
            {editing ? (
              <div className="guidance-edit">
                <textarea value={draft} rows={3} maxLength={2000} placeholder={t("problem.guidancePlaceholder")} onChange={(e) => setDraft(e.target.value)} />
                <div className="guidance-actions">
                  <button type="button" className="btn small" onClick={() => (setEditing(false), setDraft(props.userGuidance))}>
                    {t("common.cancel")}
                  </button>
                  <button
                    type="button"
                    className="btn small primary"
                    disabled={saving}
                    onClick={async () => {
                      setSaving(true);
                      try {
                        await props.onSaveGuidance(draft);
                        setEditing(false);
                      } finally {
                        setSaving(false);
                      }
                    }}
                  >
                    {t("common.save")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="guidance-view">
                <p className="muted small">{props.userGuidance || t("problem.guidanceEmpty")}</p>
                <button type="button" className="btn small" onClick={() => (setDraft(props.userGuidance), setEditing(true))}>
                  ✎ {t("problem.guidanceEdit")}
                </button>
              </div>
            )}
          </details>
        </div>
      )}
    </section>
  );
}
