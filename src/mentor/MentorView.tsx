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
import { runAgentTurn, type HistoryTurn } from "../agent/loop";
import { ensureActive, type LlmConfig } from "../agent/openrouter";
import type { WhiteboardHost } from "../agent/tools";
import { svgToPngDataUrl } from "../figure/browser";
import { stripFigureMeta } from "../figure/svgFile";
import { t } from "../i18n";
import { readLimit, roleModel } from "../lib/settings";
import { peekUnsaved, SaveConflictError, uid } from "../session/attempts";
import type { AgentTraceItem, Attempt, ChatMessage } from "../session/types";
import type { FileStore } from "../storage/fs";
import { ConsentDeclinedError, type AiAccess } from "../app/ai";
import ChatPanel, { type QuickAction } from "../app/ChatPanel";
import PaneDivider from "../app/PaneDivider";
import type { SessionHandle } from "../app/SessionView";
import { stoppedMessage, STOPPED_HISTORY_REPLY } from "../session/stopped";
import { loadAllProjects, projectsOverview } from "./data";
import { guideToc } from "./guide";
import { GUIDE } from "./guideText";
import { MENTOR_PROMPTS, MENTOR_STEPS, mentorContext, mentorSystemPrompt, type MentorAction } from "./prompt";
import { conversationDir, loadConversation, readProfile, saveConversation, type ConversationMeta } from "./store";
import { attachmentUi, renderPdfPageForAi, savePending, voiceAccess } from "../attach/browser";
import { attachmentAccess, turnAttachments, withAttachmentNames } from "../attach/agent";
import { allAttachments, removeAttachments, retryPendingRemovals } from "../attach/store";
import type { PendingFile } from "../app/ChatAttachments";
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
  /** 點了對話裡的 #go/ 連結 */
  onLink(href: string): void;
  /** 📋：開一個新對話產生這個專案的報告 */
  onReport(projectId: string): void;
}

function historyOf(chat: ChatMessage[]): HistoryTurn[] {
  const out: HistoryTurn[] = [];
  for (let i = 0; i < chat.length; i++) {
    const m = chat[i];
    const next = chat[i + 1];
    if (m.role !== "user") continue;
    if (next?.role === "assistant" && !next.error) {
      out.push({ user: withAttachmentNames(m), mode: "chat", reply: next.stopped ? STOPPED_HISTORY_REPLY : next.text, actions: next.actions ?? [] });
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
  const abortRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const autoRan = useRef(false);
  const figureUrls = useRef<Record<string, string>>({});
  const propsRef = useRef(props);
  propsRef.current = props;
  /** 這個對話的資料夾（附件存在 attachments/） */
  const dir = conversationDir(conversation.id);
  const attachUi = useMemo(() => attachmentUi(store, dir), [store, dir]);
  useEffect(() => () => attachUi.dispose(), [attachUi]);
  const voice = useMemo(() => voiceAccess(props.ai), [props.ai]);

  // ---- 載入 ----
  useEffect(() => {
    let alive = true;
    // 按了 ⏹ 之後沒刪成功的附件，這次再刪（只刪待刪清單上的）
    void retryPendingRemovals(store, dir).catch(() => undefined);
    loadConversation(store, conversation.id)
      .then((disk) => {
        if (!alive) return;
        // 上次離開時最後的內容沒存成功：磁碟上還是同一個版本就恢復它，並重新存檔
        const restored = peekUnsaved(dir, disk.rev, disk.revUnknown);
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
    const a = attRef.current;
    if (!a || discarded.current || !dirty.current) return lastJob.current ?? Promise.resolve();
    dirty.current = false;
    const snap: Attempt = { ...a, figures: { ...a.figures }, chat: [...a.chat], checkpoints: [...a.checkpoints] };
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

  useEffect(() => {
    closed.current = false;
    propsRef.current.onHandle({ flush, discard, stop: () => abortRef.current?.abort() });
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
      applyAgentEdit: (md, note) => guard().replaceAll(md, "agent", note),
      saveFigure: (path, svg) => {
        guard();
        addFigure(path, svg);
      },
      getFigure: (path) => attRef.current?.figures[path],
      svgToPng: (svg) => svgToPngDataUrl(stripFigureMeta(svg)),
      generateImage: () => Promise.reject(new Error("學習總導師不產圖")),
      getLineSources: () => guard().currentBlame().map((b) => b.source),
    };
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
    try {
      const conn = await ai.connect(controller.signal, t("mentor.purpose"));
      setBanner(null);
      board.flushTyping();
      const history = historyOf(attRef.current.chat);
      // 附件先存進這個對話的資料夾（文件轉成文字）；失敗就不送出
      const saved = await savePending(store, dir, files);
      // 存附件時按了 ⏹：剛存的附件刪掉，草稿與附件留在輸入框
      if (controller.signal.aborted || discarded.current) {
        await removeAttachments(store, dir, saved).catch(() => undefined);
        return;
      }
      accepted?.();
      updateChat((c) => [...c, { id: uid(), role: "user", text: text || t("attach.only"), mode: tag, time: new Date().toISOString(), ...(saved.length ? { attachments: saved } : {}) }]);
      setLiveTrace([]);
      const now = new Date();
      const [profile, projects] = await Promise.all([readProfile(store), loadAllProjects(store)]);
      const ctx = mentorContext({ now, profile, overview: projectsOverview(projects, now), guideToc: guideToc(GUIDE) });
      const host = makeHost(conn.llm);
      host.extraTools = mentorTools({
        store,
        guide: GUIDE,
        limit: readLimit(conn.settings),
        now,
        onProfile: (u) => updates.push(u),
        // 寫畫像前再檢查：已經按了 ⏹、撤回同意或這個對話已關閉就不寫
        guard: () => {
          ensureActive(conn.llm);
          if (discarded.current) throw new DOMException(t("session.closed"), "AbortError");
        },
      });
      const all = allAttachments(attRef.current!.chat);
      const att = all.length ? await turnAttachments(store, dir, all, saved, readLimit(conn.settings)) : null;
      if (all.length) host.attachments = attachmentAccess(store, dir, all, { limit: readLimit(conn.settings), renderPdfPage: renderPdfPageForAi });
      const res = await runAgentTurn({
        llm: conn.llm,
        model: roleModel(conn.settings, "mentor"),
        protocol: conn.settings.protocol,
        maxSteps: Math.max(conn.settings.maxSteps, MENTOR_STEPS),
        context: { system: mentorSystemPrompt(), text: ctx.text, ack: ctx.ack, images: [] },
        history,
        mode: "chat",
        userText: text,
        timeline: formatTimelineForAI(board.checkpoints),
        attachments: att?.text || undefined,
        userImages: att?.images,
        imageGen: false,
        host,
        onTrace: (item) => {
          turnTrace.push(item);
          setLiveTrace((cur) => [...cur, item]);
        },
      });
      updateChat((c) => [...c, { id: uid(), role: "assistant", text: res.reply, time: new Date().toISOString(), trace: res.trace, actions: res.actions, ...(updates.length ? { profile: updates } : {}) }]);
    } catch (e) {
      const err = e as Error;
      if (e instanceof ConsentDeclinedError) return;
      const stopped = err.name === "AbortError";
      // 已經寫進畫像的內容照樣顯示（畫像檔已經改了）
      updateChat((c) => [
        ...c,
        stopped
          ? { ...stoppedMessage(turnTrace), ...(updates.length ? { profile: updates } : {}) }
          : { id: uid(), role: "assistant", text: t("chat.error", { message: err.message }), time: new Date().toISOString(), error: true, ...(updates.length ? { profile: updates } : {}) },
      ]);
    } finally {
      setBusyState(false);
      setLiveTrace([]);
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
          locked={busy}
          resolveAsset={resolveAsset}
          getFigure={getFigure}
          addFigure={addFigure}
          figureAi={null}
          subjectHint={t("mentor.name")}
          voice={voice}
          onChange={onBoardChange}
          onReady={onBoardReady}
        />
      </div>
      <ChatPanel
        title={`🧭 ${t("mentor.name")}`}
        subtitle={t("mentor.chatSub")}
        intro={<MentorIntro />}
        messages={chat}
        busy={busy}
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
