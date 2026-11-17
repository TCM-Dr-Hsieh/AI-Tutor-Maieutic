/**
 * session 的某一刷：白板＋AI 家教（SPEC §8）。
 *
 * - 教學筆記：上方是這一講的學習目標，可以打開講義；快捷按鈕 🎓 教我下一段、🧑‍🏫 挑毛病、💡 提示、📝 評分。
 * - 經典題目：上方是題目卡（可收合）與自己加的教學方針；快捷按鈕 💡 提示、✍️ 寫一步、📖 看詳解、📝 評分。
 *
 * 儲存：修改後 500 毫秒存一次；切到背景、關頁、離開這一刷時立刻存。只看不改不會寫入。
 * 父元件以「sessionKey@刷 id」當 key：換一刷就是重新掛載。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Whiteboard from "../components/Whiteboard";
import type { BoardChange, BoardController } from "../editor/board";
import { formatTimelineForAI } from "../lib/history";
import { hydrate } from "../lib/markdown";
import { runAgentTurn, type HistoryTurn } from "../agent/loop";
import { chatCompletion, ensureActive, generateImage, type LlmConfig } from "../agent/openrouter";
import { QUICK_PROMPTS } from "../agent/prompt";
import { buildContext, buildSystemPrompt, type SessionPromptInput } from "../agent/sessionPrompt";
import type { AgentMode, WhiteboardHost } from "../agent/tools";
import { compressImage, svgToPngDataUrl } from "../figure/browser";
import type { FigureAi } from "../figure/FigureEditor";
import { stripFigureMeta } from "../figure/svgFile";
import { t, tOr } from "../i18n";
import type { PackJson } from "../pack/types";
import { appendRecord, getDeviceId, type AssessmentRecord } from "../session/analytics";
import { runAssessment } from "../session/assess";
import { loadAttempt, saveAttempt, uid } from "../session/attempts";
import { imagesAsDataUrls, loadOverrides, loadSessionMaterial, saveSessionGuidance, type SessionMaterial } from "../session/material";
import { sessionKey, type AgentTraceItem, type Attempt, type AttemptMeta, type ChatMessage, type SessionRef } from "../session/types";
import type { FileStore } from "../storage/fs";
import { ConsentDeclinedError, type AiAccess } from "./ai";
import ChatPanel, { type QuickAction } from "./ChatPanel";
import ConfirmDialog from "./ConfirmDialog";
import { usePackMarkdown } from "./usePackMarkdown";
import { lookupCompound } from "../chem/pubchem";
import { checkStructureAnswer, findStudentStructures } from "../chem/answer";

export interface SessionHandle {
  /** 立刻存下目前的內容 */
  flush(): Promise<void>;
  /** 停止儲存（刪除這一刷之前），等寫入中的儲存完成 */
  discard(): Promise<void>;
}

export interface SessionViewProps {
  store: FileStore;
  projectId: string;
  pack: PackJson;
  session: SessionRef;
  attempt: AttemptMeta;
  ai: AiAccess;
  onBusyChange(busy: boolean): void;
  onHandle(h: SessionHandle | null): void;
  onAssessed(record: AssessmentRecord): void;
}

const MODE_ICON: Record<string, string> = { teach: "🎓", feynman: "🧑‍🏫", hint: "💡", step: "✍️", reveal: "📖", assess: "📝", quiz: "🙋" };

/** 之前的對話（給 agent 當記憶）：一問一答成對，略過錯誤與評分。 */
function historyFrom(chat: ChatMessage[]): HistoryTurn[] {
  const out: HistoryTurn[] = [];
  for (let i = 0; i < chat.length; i++) {
    const m = chat[i];
    const next = chat[i + 1];
    if (m.role !== "user" || m.mode === "assess") continue;
    if (next?.role === "assistant" && !next.error && !next.assessment) {
      out.push({ user: m.text, mode: (m.mode as AgentMode) ?? "chat", reply: next.text, actions: next.actions ?? [] });
      i++;
    }
  }
  return out;
}

export default function SessionView(props: SessionViewProps) {
  const { store, projectId, pack, session, attempt, ai } = props;
  const key = sessionKey(session);
  const [material, setMaterial] = useState<SessionMaterial | null>(null);
  const [userGuidance, setUserGuidance] = useState("");
  const [initial, setInitial] = useState<Attempt | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | undefined>(undefined);
  const [liveTrace, setLiveTrace] = useState<AgentTraceItem[]>([]);
  const [chatOpen, setChatOpen] = useState(false);
  const [confirmReveal, setConfirmReveal] = useState(false);

  const boardRef = useRef<BoardController | null>(null);
  const attRef = useRef<Attempt | null>(null);
  const revRef = useRef(0);
  const written = useRef(new Set<string>());
  const chain = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);
  const discarded = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const figureUrls = useRef<Record<string, string>>({});
  const propsRef = useRef(props);
  propsRef.current = props;

  // ---- 載入 ----
  useEffect(() => {
    let alive = true;
    Promise.all([loadSessionMaterial(store, projectId, session), loadOverrides(store, projectId), loadAttempt(store, projectId, session, attempt.id)])
      .then(([m, o, a]) => {
        if (!alive) return;
        for (const [path, svg] of Object.entries(a.figures)) figureUrls.current[path] = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        written.current = new Set(Object.keys(a.figures));
        revRef.current = a.rev;
        attRef.current = a;
        setMaterial(m);
        setUserGuidance(o.guidance?.[key] ?? "");
        setChat(a.chat);
        setInitial(a);
      })
      .catch((e: unknown) => alive && setLoadError((e as Error).message));
    return () => {
      alive = false;
    };
    // 父元件以 sessionKey@刷 id 當 key，這些值在掛載期間不會變
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- 儲存 ----
  const flush = useCallback((): Promise<void> => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const a = attRef.current;
    if (!a || discarded.current || !dirty.current) return chain.current;
    dirty.current = false;
    const snap: Attempt = { ...a, figures: { ...a.figures }, chat: [...a.chat], checkpoints: [...a.checkpoints] };
    const p = propsRef.current;
    chain.current = chain.current
      .then(async () => {
        if (discarded.current) return;
        revRef.current = await saveAttempt(p.store, p.projectId, p.session, { ...snap, rev: revRef.current }, written.current);
      })
      .catch((e: unknown) => setBanner(t("session.saveError", { message: (e as Error).message })));
    return chain.current;
  }, []);

  const schedule = useCallback(() => {
    dirty.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 500);
  }, [flush]);

  const discard = useCallback((): Promise<void> => {
    discarded.current = true;
    if (timer.current) clearTimeout(timer.current);
    abortRef.current?.abort();
    return chain.current;
  }, []);

  useEffect(() => {
    propsRef.current.onHandle({ flush, discard });
    const onHide = () => {
      if (document.visibilityState === "hidden") void flush();
    };
    const onPageHide = () => void flush();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    const urls = figureUrls.current;
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      abortRef.current?.abort();
      // 白板卸載時可能還會補一個 diff 點（觸發 onBoardChange → 排程儲存）；這裡先存一次
      void flush();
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

  const subjectHint = tOr(`subject.${pack.subjectProfile}`, pack.subjectProfile);
  /** 自然科學的學習包提供化學工具與化學模組 */
  const chem = pack.subjectProfile === "science";

  const figureAi: FigureAi | null = useMemo(() => {
    if (!ai.hasKey) return null;
    const conn = (signal?: AbortSignal) => ai.connect(signal ?? new AbortController().signal, t("session.purposeImage"));
    return {
      async expandPrompt(description, subject, signal) {
        const { settings, llm } = await conn(signal);
        const res = await chatCompletion(llm, {
          model: settings.agentModel,
          temperature: 0.6,
          max_tokens: 800,
          messages: [
            {
              role: "system",
              content:
                "You write prompts for an image-generation model used in a study app. Turn the learner's short request (usually Chinese) into ONE complete English prompt: subject, key structures that must be visible, viewpoint, composition, style (clean educational textbook illustration, accurate, soft colors, white background). Always end with: no text, no letters, no numbers, no labels, no watermark. Output only the prompt.",
            },
            { role: "user", content: `科目：${subject}\n需求：${description}` },
          ],
        });
        ensureActive(llm);
        const text = (res.message.content ?? "").trim();
        return text || `${description}. Clean educational textbook illustration, white background, no text, no labels.`;
      },
      async generate(prompt, referencePng, signal) {
        const { settings, llm } = await conn(signal);
        const url = await generateImage(llm, settings.imageModel, prompt, referencePng ? [referencePng] : []);
        const png = await compressImage(url);
        ensureActive(llm);
        return png;
      },
    };
  }, [ai]);

  // ---- AI ----
  const setBusyState = (on: boolean, label?: string) => {
    busyRef.current = on;
    setBusy(on);
    setBusyLabel(on ? label : undefined);
    propsRef.current.onBusyChange(on);
  };

  /** 這一輪 AI 專用的白板介面：這一輪被停止、或這一刷已關閉後一律拒絕。 */
  const makeHost = (llm: LlmConfig, imageModel: string): WhiteboardHost => {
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
      generateImage: async (prompt, ref) => {
        const url = await generateImage(llm, imageModel, prompt, ref ? [ref] : []);
        const png = await compressImage(url);
        ensureActive(llm);
        return png;
      },
      getLineSources: () => guard().currentBlame().map((b) => b.source),
      // 名稱查詢只送出化合物名稱；設定中關閉時不提供這個工具
      lookupCompound: ai.settings.pubchem !== false ? (name) => lookupCompound(name, { signal: llm.signal }) : undefined,
    };
  };

  const promptInput = (m: SessionMaterial): SessionPromptInput => ({
    kind: session.kind,
    pack: { title: pack.title, language: pack.language, subjectProfile: pack.subjectProfile, audience: pack.audience },
    guidance: m.guidance,
    lecture: { title: m.lecture.title, objectives: m.lecture.objectives, body: session.kind === "notes" ? m.lecture.body : undefined },
    problem: m.problem && { title: m.problem.title, type: m.problem.type, source: m.problem.source, question: m.problem.question, answer: m.problem.answer, guidance: m.problem.guidance },
    userGuidance,
    chem,
  });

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
    abortRef.current = null;
  };

  const runTurn = async (text: string, mode: AgentMode) => {
    const started = await begin(t("session.purposeTutor"));
    if (!started) return;
    const { conn } = started;
    const m = material!;
    const board = boardRef.current!;
    board.flushTyping();
    const history = historyFrom(attRef.current!.chat);
    updateChat((c) => [...c, { id: uid(), role: "user", text, mode, time: new Date().toISOString() }]);
    setLiveTrace([]);
    try {
      const input = promptInput(m);
      const ctx = buildContext(input);
      const images = m.problem ? await imagesAsDataUrls(store, projectId, m.problem.images) : [];
      const res = await runAgentTurn({
        llm: conn.llm,
        model: conn.settings.agentModel,
        protocol: conn.settings.protocol,
        maxSteps: conn.settings.maxSteps,
        context: { system: buildSystemPrompt(input), text: ctx.text, ack: ctx.ack, images },
        history,
        mode,
        userText: text,
        timeline: formatTimelineForAI(board.checkpoints),
        host: makeHost(conn.llm, conn.settings.imageModel),
        chem,
        onTrace: (item) => setLiveTrace((cur) => [...cur, item]),
      });
      updateChat((c) => [...c, { id: uid(), role: "assistant", text: res.reply, time: new Date().toISOString(), trace: res.trace, actions: res.actions }]);
    } catch (e) {
      const err = e as Error;
      const stopped = err.name === "AbortError";
      updateChat((c) => [...c, { id: uid(), role: "assistant", text: stopped ? t("chat.stopped") : t("chat.error", { message: err.message }), time: new Date().toISOString(), error: true }]);
    } finally {
      end();
    }
  };

  const assess = async () => {
    const board = boardRef.current;
    if (!board) return;
    board.flushTyping();
    const blame = board.currentBlame();
    if (!blame.some((b) => b.text.trim())) {
      setBanner(t("assess.empty"));
      return;
    }
    const started = await begin(t("session.purposeAssess"), t("assess.running"));
    if (!started) return;
    const { conn } = started;
    const m = material!;
    updateChat((c) => [...c, { id: uid(), role: "user", text: t("assess.request"), mode: "assess", time: new Date().toISOString() }]);
    try {
      // 結構答案：找出學生最後畫的結構，用 RDKit 比對（不靠 AI 目測）
      const structure = m.problem?.answerSmiles.length
        ? await checkStructureAnswer(m.problem.answerSmiles, findStudentStructures(board.getText(), blame, attRef.current!.figures))
        : undefined;
      const out = await runAssessment(conn.llm, conn.settings.agentModel, {
        kind: session.kind,
        lectureTitle: m.lecture.title,
        objectives: m.lecture.objectives,
        lectureBody: m.lecture.body,
        problem: m.problem && { title: m.problem.title, type: m.problem.type, question: m.problem.question, answer: m.problem.answer },
        blame,
        chat: attRef.current!.chat,
        checkpoints: board.checkpoints,
        structure,
      });
      const rec: AssessmentRecord = {
        id: uid(),
        deviceId: await getDeviceId(store),
        projectId,
        packVersion: pack.version,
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
        stats: out.stats as unknown as Record<string, unknown>,
        model: conn.settings.agentModel,
        checkpointSeq: board.checkpoints[board.checkpoints.length - 1]?.seq ?? 0,
      };
      await appendRecord(store, rec);
      updateChat((c) => [...c, { id: uid(), role: "assistant", text: t("assess.summary", { score: rec.score }), time: rec.time, assessment: rec }]);
      propsRef.current.onAssessed(rec);
    } catch (e) {
      const err = e as Error;
      const stopped = err.name === "AbortError";
      updateChat((c) => [...c, { id: uid(), role: "assistant", text: stopped ? t("chat.stopped") : err.message, time: new Date().toISOString(), error: true }]);
    } finally {
      end();
    }
  };

  // ---- 快捷按鈕 ----
  const actions: QuickAction[] =
    session.kind === "notes"
      ? [
          { id: "teach", icon: "🎓", label: t("notes.teach"), title: t("notes.teachTip") },
          { id: "feynman", icon: "🧑‍🏫", label: t("notes.feynman"), title: t("notes.feynmanTip") },
          { id: "hint", icon: "💡", label: t("notes.hint") },
          { id: "quiz", icon: "🙋", label: t("notes.quiz"), disabled: true, title: t("notes.quizSoon") },
          { id: "assess", icon: "📝", label: t("assess.button") },
        ]
      : [
          { id: "hint", icon: "💡", label: t("problem.hint") },
          { id: "step", icon: "✍️", label: t("problem.step") },
          { id: "reveal", icon: "📖", label: t("problem.reveal"), caution: true },
          { id: "assess", icon: "📝", label: t("assess.button") },
        ];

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
      case "assess":
        return void assess();
    }
  };

  if (loadError) return <p className="warn">{t("session.loadError", { message: loadError })}</p>;
  if (!material || !initial) return <p className="loading">{t("app.loading")}</p>;

  return (
    <div className={`session ${chatOpen ? "drawer-chat" : ""}`}>
      <div className="session-main">
        <div className="session-bar">
          {session.kind === "notes" ? (
            <NotesHeader store={store} projectId={projectId} node={session.node} material={material} />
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
          workspaceKey={`${key}@${attempt.id}`}
          initialText={initial.markdown}
          initialCheckpoints={initial.checkpoints}
          locked={busy}
          resolveAsset={resolveAsset}
          getFigure={getFigure}
          addFigure={addFigure}
          figureAi={figureAi}
          subjectHint={subjectHint}
          chemLookup={ai.settings.pubchem !== false ? (name) => lookupCompound(name) : undefined}
          onChange={onBoardChange}
          onReady={onBoardReady}
        />
      </div>
      <ChatPanel
        title={`🤖 ${t("session.tutor")}`}
        subtitle={session.kind === "notes" ? t("notes.chatSub") : t("problem.chatSub")}
        intro={session.kind === "notes" ? <NotesIntro /> : <ProblemIntro />}
        messages={chat}
        busy={busy}
        busyLabel={busyLabel}
        liveTrace={liveTrace}
        hasKey={ai.hasKey}
        actions={actions}
        modeIcon={MODE_ICON}
        onAction={onAction}
        onSend={(text) => void runTurn(text, "chat")}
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

function NotesIntro() {
  return (
    <>
      <p>{t("notes.intro1")}</p>
      <ul>
        <li>🎓 {t("notes.introTeach")}</li>
        <li>🧑‍🏫 {t("notes.introFeynman")}</li>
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
        <li>📝 {t("problem.introAssess")}</li>
      </ul>
    </>
  );
}

/** 教學筆記上方：學習目標，可以打開講義（照抄講義的內容在逐行來源記為「貼上」）。 */
function NotesHeader(props: { store: FileStore; projectId: string; node: string; material: SessionMaterial }) {
  const [open, setOpen] = useState(true);
  const [showLecture, setShowLecture] = useState(false);
  const { lecture } = props.material;
  return (
    <section className={`problem-card notes-card ${open ? "open" : ""}`}>
      <div className="problem-card-head">
        <button type="button" className="problem-card-toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <span className="problem-card-title">✎ {lecture.title}</span>
          <span className="toggle">{open ? t("session.collapse") : t("notes.showObjectives")}</span>
        </button>
        <button type="button" className={`restart-btn ${showLecture ? "on" : ""}`} onClick={() => setShowLecture((v) => !v)}>
          📖 {showLecture ? t("notes.hideLecture") : t("notes.showLecture")}
        </button>
      </div>
      {open && (
        <div className="problem-card-body">
          {lecture.objectives.length > 0 && (
            <>
              <div className="muted small objectives-title">{t("lecture.objectives")}</div>
              <ol className="objectives">
                {lecture.objectives.map((o, i) => (
                  <li key={i}>{o}</li>
                ))}
              </ol>
            </>
          )}
          {showLecture && <LectureBody store={props.store} projectId={props.projectId} node={props.node} />}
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
