// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 右側：AI 家教對話。快捷按鈕依 session 類型而不同（教學筆記、經典題目），由呼叫端提供。
 */
import { Component, Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../i18n";
import { checkFile } from "../attach/store";
import { MAX_ATTACHMENTS } from "../attach/types";
import SketchPad from "../components/SketchPad";
import { useVoice, type VoiceAccess } from "../components/useVoice";
import { chatVoiceContext } from "../agent/voiceServices";
import { copyText } from "../lib/clipboard";
import { ConsentDeclinedError } from "./ai";
import { uid } from "../session/attempts";
import { MessageAttachments, PendingList, type AttachmentAccessUi, type PendingFile } from "./ChatAttachments";
import { renderMarkdown } from "../lib/markdown";
import type { AgentTraceItem, ChatMessage, RedPenSummary } from "../session/types";
import { MARK_ICON, MARK_LABEL, SEVERITY_LABEL, summaryText } from "../session/annotations";
import AssessmentCard from "./AssessmentCard";
import { ComposerDivider } from "./PaneDivider";
import { SimLogChip, SimLogView } from "../interactive/SimLogUi";
import type { SimReports } from "../interactive/reports";

export interface QuickAction {
  id: string;
  icon: string;
  label: string;
  /** 說明（滑鼠移上去時顯示） */
  title?: string;
  disabled?: boolean;
  /** 需要確認的動作（例如看完整詳解）以不同顏色顯示 */
  caution?: boolean;
}

export interface ChatPanelProps {
  title: string;
  subtitle: string;
  /** 還沒有對話時顯示的說明 */
  intro: ReactNode;
  messages: ChatMessage[];
  /** 較早的對話摘要（SPEC §12.8 第 2 階段）：在摘要到的那一則之後顯示，可以展開看內容 */
  summary?: { upToId: string; turns: number; text: string } | null;
  busy: boolean;
  /** 進行中的工作（例如評分）沒有 trace 時顯示的文字 */
  busyLabel?: string;
  /** 工具正在做的事（例如「插入 PDF（5／20）第 12 頁：轉成文字…」）：有的時候取代最後一步的標題 */
  toolProgress?: string;
  liveTrace: AgentTraceItem[];
  hasKey: boolean;
  actions: QuickAction[];
  /** 使用者訊息前面的小圖示（依模式） */
  modeIcon: Record<string, string>;
  onAction(id: string): void;
  /**
   * 送出：文字與附件（SPEC §12.6）。確定開始送出時呼叫 accepted()，草稿與附件才清空；
   * 沒有金鑰、取消同意、附件存檔失敗時不呼叫，草稿保留。
   */
  onSend(text: string, files: PendingFile[], accepted: () => void): void;
  onStop(): void;
  onClose?(): void;
  /** 紅筆卡片：跳到白板上的那個標記 */
  onJumpMark?(id: string): void;
  /** 下載 Python 產生的檔案（相對於對話的 outputs/，SPEC §12.9） */
  onDownloadOutput?(path: string): void;
  /** 對話上方的狀態列（例如「口試中」） */
  banner?: ReactNode;
  /** 標題旁的小標示（例如「🛡 嚴格模式」「🆓 免費模式」） */
  badges?: string[];
  /** 輸入框的提示文字 */
  placeholder?: string;
  /** 點了回覆裡的 #go/ 連結（學習總導師：跳到某一講、某一題）或 #quick/ 連結（快速學習的章節、筆記） */
  onLink?(href: string): void;
  /** 附件與手寫：停用時給原因（例如口試中）；沒給 attachments 就不提供 */
  attachments?: { disabled?: string; access: AttachmentAccessUi };
  /** 語音輸入（設定：瀏覽器內建或 AI 語音辨識） */
  voice?: VoiceAccess;
  /** 朗讀 AI 的回覆；沒給時不顯示 🔊 */
  speech?: MessageSpeech;
  /** 上下文用量與手動壓縮（SPEC §12.8）；沒給時不顯示 */
  context?: ContextStatus;
  /** 互動模擬的紀錄（SPEC §9.3）：輸入框上方的「🧪 模擬的紀錄」，下一次送出時跟著訊息給 AI；沒給時不顯示 */
  simReports?: SimReports;
}

/** 對話框最下面的上下文用量（SPEC §12.8，2026-11-25） */
export interface ContextStatus {
  /** 下一輪一開始就會送出的量（估算，token；還在算時 null） */
  used: number | null;
  /** 自動壓縮的門檻：min(設定的上下文壓縮門檻, 模型上下文長度 × 80%) */
  limit: number;
  /** 模型本身的上下文長度（查得到時） */
  modelContext?: number;
  /** 各部分的大小（滑鼠移上去顯示） */
  parts?: Array<{ label: string; tokens: number }>;
  /** 上一次請求實際用了多少（服務回報） */
  lastActual?: number;
  /** 手動壓縮會併進幾輪（0：沒東西可壓） */
  compactable: number;
  onCompact(): void;
}

/**
 * 這一輪結束後，「上一次請求實際用了多少」要顯示什麼（SPEC §12.8）：完成時照服務回報的，沒回報就不顯示
 * （不留上一輪的數字；複查）；出錯、停止時不知道，也不顯示；拒絕同意（沒有送出）時照舊
 */
export function lastPromptAfterTurn(prev: number | undefined, turn: { result: { lastPromptTokens?: number } } | { error: unknown }): number | undefined {
  if ("result" in turn) return turn.result.lastPromptTokens;
  return turn.error instanceof ConsentDeclinedError ? prev : undefined;
}

/** token 數顯示成「3.2 萬」（一萬以上）或「8,400」 */
export function tokensText(n: number): string {
  return n >= 10000 ? `${(Math.round(n / 1000) / 10).toLocaleString()} 萬` : Math.round(n).toLocaleString();
}

/** 上下文用量的一行：「上下文 3.2 萬 / 12.8 萬 tokens」＋「🗜 壓縮」 */
function ContextBar(props: { status: ContextStatus; busy: boolean }) {
  const s = props.status;
  const ratio = s.used !== null && s.limit > 0 ? s.used / s.limit : 0;
  const detail = [
    ...(s.parts ?? []).map((p) => `${p.label}：${tokensText(p.tokens)}`),
    s.lastActual ? `上一次請求實際用了 ${s.lastActual.toLocaleString()} tokens（服務回報，含那一輪的工具結果）` : "",
    `自動壓縮的門檻：${tokensText(s.limit)}（設定的「上下文壓縮門檻」和模型上下文長度的 80% 取小的${s.modelContext ? `；這個模型的上下文長度是 ${tokensText(s.modelContext)}` : ""}）`,
  ]
    .filter(Boolean)
    .join("\n");
  const why = props.busy ? "AI 工作中，等它完成再壓縮" : s.compactable ? `把最近 4 輪以外的 ${s.compactable} 輪對話併進摘要（約 1500 字；原文仍在，AI 需要時會再讀）` : "對話還不到 5 輪，或最近 4 輪以外都已經摘要過，不用壓縮";
  return (
    <div className={`context-bar ${ratio >= 0.7 ? "warn" : ""}`}>
      <span title={`下一輪一開始就會送給 AI 的量（估算）\n${detail}`}>
        上下文 {s.used === null ? "…" : tokensText(s.used)} / {tokensText(s.limit)} tokens
      </span>
      <button type="button" className="msg-tool" disabled={props.busy || !s.compactable} title={why} onClick={s.onCompact}>
        🗜 壓縮
      </button>
    </div>
  );
}

/** 📎 可以選的檔案 */
const ACCEPT = "image/*,.heic,.heif,.pdf,.docx,.xlsx,.xls,.xlsm,.ods,.csv,.txt,.md,.markdown,video/mp4,video/webm,.mp4,.webm,.m4v";

/** 學習總導師寫入學習者畫像：顯示寫了什麼 */
function ProfileChip({ updates }: { updates: NonNullable<ChatMessage["profile"]> }) {
  return (
    <>
      {updates.map((u, i) => (
        <details key={i} className="profile-chip">
          <summary>🧑 {u.mode === "append" ? "已更新學習者畫像" : `已整理學習者畫像（${u.before} → ${u.after} 字）`}</summary>
          <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(u.text) }} />
        </details>
      ))}
    </>
  );
}

/** 嚴格模式：這一輪寫白板的審查結果 */
function ReviewChip({ review }: { review: NonNullable<ChatMessage["review"]> }) {
  const blocked = review.passed === 0;
  const text = blocked
    ? review.errors && !review.rejected
      ? "🛡 審查員沒有回應，沒有寫入"
      : "🛡 未通過，沒有寫入"
    : review.rejected
      ? `🛡 已審查（重寫 ${review.rejected} 次）`
      : "🛡 已審查";
  return (
    <div className={`review-chip ${blocked ? "blocked" : ""}`} title="嚴格模式：家教寫上白板的內容先經過內容審查員對照講義或詳解；展開「AI 做了什麼」可以看審查意見">
      {text}
    </div>
  );
}

/** 紅筆批改的結果：摘要＋每個標記（點一下跳到白板上的位置） */
function RedPenCard(props: { summary: RedPenSummary; onJump?(id: string): void }) {
  const { summary } = props;
  return (
    <div className="redpen-card">
      <div className="redpen-card-head">
        {t("redpen.cardTitle")}
        {summary.trigger === "assess" ? "（評分前）" : ""}
      </div>
      <div className="small">{summaryText(summary.items)}</div>
      {summary.items.length > 0 && (
        <ol className="redpen-card-list">
          {summary.items.map((it) => (
            <li key={it.id}>
              <button type="button" onClick={() => props.onJump?.(it.id)} title="跳到白板上的這個標記">
                <span className="redpen-num">{MARK_ICON[it.type]}</span>
                <span className="redpen-body">
                  <span className="redpen-tag">
                    {MARK_LABEL[it.type]}
                    {it.severity ? `（${SEVERITY_LABEL[it.severity]}）` : ""}　{t("redpen.line", { line: it.line })}
                  </span>
                  <span className="redpen-quote">「{it.quote}」</span>
                  {it.comment && <span className="redpen-comment">{it.comment}</span>}
                  {it.suggestion && <span className="redpen-comment">可以補：{it.suggestion}</span>}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** 朗讀 AI 的回覆（SPEC §12.6）：同一時間只唸一則；再按一下停止 */
export interface MessageSpeech {
  /** 正在唸（或準備中）的訊息 id */
  current: string | null;
  /** 準備中（產生語音）的訊息 id */
  preparing: string | null;
  toggle(id: string, markdown: string): void;
  /** 朗讀失敗的說明（顯示在輸入框上方） */
  error?: string | null;
  clearError?(): void;
}

/** 訊息下方的小按鈕：📋 複製（Markdown 原文，含 ** ## 符號）、🔊 朗讀（只有 AI 的回覆） */
function MessageTools(props: { id: string; text: string; speech?: MessageSpeech }) {
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  const s = props.speech;
  const speaking = s?.current === props.id;
  return (
    <div className="msg-tools">
      <button
        type="button"
        className="msg-tool"
        title="複製這則訊息（Markdown 原文，包括 **、## 這類符號）"
        onClick={() =>
          void copyText(props.text).then(
            () => setCopied("✓ 已複製"),
            (e: Error) => setCopied(`複製失敗：${e.message}`),
          )
        }
      >
        {copied ?? "📋 複製"}
      </button>
      {s && (
        <button type="button" className={`msg-tool ${speaking ? "on" : ""}`} title={speaking ? "停止朗讀" : "朗讀這則回覆"} onClick={() => s.toggle(props.id, props.text)}>
          {s.preparing === props.id ? "⏳ 準備中…" : speaking ? "⏹ 停止" : "🔊 朗讀"}
        </button>
      )}
    </div>
  );
}

function Trace({ items, open }: { items: AgentTraceItem[]; open?: boolean }) {
  if (!items.length) return null;
  return (
    <details className="trace" open={open}>
      <summary>{t("chat.trace", { n: items.filter((i) => i.kind === "tool").length })}</summary>
      <ol>
        {items.map((it, i) => (
          <li key={i} className={`trace-${it.kind}`}>
            <div className="trace-title">
              {it.kind === "thinking" ? "💭" : it.kind === "tool" ? "🔧" : it.kind === "error" ? "⚠" : "✓"} {it.title}
            </div>
            {it.detail && (
              <details>
                <summary>{t("chat.detail")}</summary>
                <pre>{it.detail}</pre>
              </details>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

/**
 * 一則訊息顯示不出來（存檔裡的欄位格式壞掉，例如紅筆的某一項是 null、步驟的標題是物件）時，只有那一則換成說明，
 * 整個對話（和筆記）照樣打得開；存檔的內容不動（2026-11-25 程式複查）
 */
class MessageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="msg msg-assistant msg-broken">
        <div className="bubble muted small">（這一則訊息的格式不對，顯示不出來；內容還在這一刷的 chat.json）</div>
      </div>
    );
  }
}

export default function ChatPanel(p: ChatPanelProps) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [sketching, setSketching] = useState(false);
  const [dragging, setDragging] = useState(false);
  /** 按了 ⏹，等 AI 停下來 */
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    if (!p.busy) setStopping(false);
  }, [p.busy]);
  const fileRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [p.messages.length, p.liveTrace.length, p.busy]);

  const attachOff = !p.attachments || !!p.attachments.disabled;
  // 離開（對話框關掉、換筆記）時，還沒送出的附件的預覽也釋放
  const filesRef = useRef(files);
  filesRef.current = files;
  useEffect(
    () => () => {
      for (const f of filesRef.current) if (f.preview) URL.revokeObjectURL(f.preview);
    },
    [],
  );
  const voice = useVoice(
    p.voice,
    (said) => setText((cur) => (cur.trim() ? `${cur.replace(/\s+$/, "")}${/[，。！？,.!?]$/.test(cur.trim()) ? "" : "，"}${said}` : said)),
    // AI 語音辨識的前後文（SPEC §12.6）：最近兩輪對話，加上輸入框裡已經打的字（語音會接在後面）
    () => chatVoiceContext(p.messages, text),
  );

  /** 放進等待送出的附件（檢查格式、大小、數量） */
  const addFiles = (list: Array<{ name: string; type: string; blob: Blob; sketch?: boolean }>) => {
    if (attachOff) {
      setNotice(p.attachments?.disabled ?? "這裡不能附上檔案。");
      return;
    }
    const problems: string[] = [];
    const ok: PendingFile[] = [];
    for (const f of list) {
      const why = checkFile(f.name, f.type, f.blob.size);
      if (why) problems.push(why);
      else ok.push({ id: uid(), name: f.name, type: f.type, blob: f.blob, sketch: f.sketch, preview: f.type.startsWith("image/") ? URL.createObjectURL(f.blob) : undefined });
    }
    setFiles((cur) => {
      const room = Math.max(0, MAX_ATTACHMENTS - cur.length);
      if (ok.length > room) problems.push(`一則訊息最多 ${MAX_ATTACHMENTS} 個附件。`);
      // 放不下的預覽釋放（2026-11-25 程式複查：一次選 7 張，第 7 張的預覽一直留在記憶體；釋放兩次沒有關係）
      for (const f of ok.slice(room)) if (f.preview) URL.revokeObjectURL(f.preview);
      return [...cur, ...ok.slice(0, room)];
    });
    setNotice(problems.length ? problems.join("\n") : null);
  };
  const removeFile = (id: string) =>
    setFiles((cur) => {
      const f = cur.find((x) => x.id === id);
      if (f?.preview) URL.revokeObjectURL(f.preview);
      return cur.filter((x) => x.id !== id);
    });

  const send = () => {
    const v = text.trim();
    const sendFiles = attachOff ? [] : files;
    if ((!v && !sendFiles.length) || p.busy) return;
    if (voice.state !== "idle") voice.cancel();
    const sent = new Set(sendFiles.map((f) => f.id));
    p.onSend(v, sendFiles, () => {
      // 送出後又打了新的字就不要清掉
      setText((cur) => (cur.trim() === v ? "" : cur));
      setFiles((cur) => {
        for (const f of cur) if (sent.has(f.id) && f.preview) URL.revokeObjectURL(f.preview);
        return cur.filter((f) => !sent.has(f.id));
      });
      setNotice(null);
    });
  };

  return (
    <aside
      className={`chat ${dragging ? "dropping" : ""}`}
      aria-label={p.title}
      onDragOver={(e) => {
        if (attachOff || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        addFiles([...e.dataTransfer.files].map((f) => ({ name: f.name, type: f.type, blob: f })));
      }}
    >
      <div className="chat-head">
        <div>
          <div className="chat-title">
            {p.title}
            {p.badges?.map((b) => (
              <span key={b} className="chat-badge">
                {b}
              </span>
            ))}
          </div>
          <div className="muted tiny">{p.subtitle}</div>
        </div>
        {p.onClose && (
          <button type="button" className="icon-btn chat-close" onClick={p.onClose} aria-label={t("common.close")}>
            ✕
          </button>
        )}
      </div>
      {p.banner}
      <div
        className="chat-list"
        ref={listRef}
        onClick={(e) => {
          const a = (e.target as HTMLElement).closest("a");
          const href = a?.getAttribute("href") ?? "";
          if (!href.startsWith("#go/") && !href.startsWith("#quick/")) return;
          e.preventDefault();
          if (!p.busy) p.onLink?.(href);
        }}
      >
        {p.messages.length === 0 && (
          <div className="chat-empty">
            {p.intro}
            {!p.hasKey && <p className="warn">{t("chat.noKey")}</p>}
          </div>
        )}
        {p.messages.map((m) => (
          <Fragment key={m.id}>
            <MessageBoundary>
              <div className={`msg msg-${m.role} ${m.error ? "msg-error" : ""} ${m.quiz ? "msg-quiz" : ""}`}>
                {m.role === "user" ? (
                  <div className="bubble">
                    {m.mode && p.modeIcon[m.mode] && <span className="mode-tag">{p.modeIcon[m.mode]}</span>}
                    {m.quiz && <span className="mode-tag">🙋</span>}
                    {m.text}
                    {!!m.attachments?.length && <MessageAttachments items={m.attachments} access={p.attachments?.access} />}
                    {!!m.simLog?.items.length && <SimLogView log={m.simLog} />}
                  </div>
                ) : m.quiz ? (
                  // 口試官的題目、回饋與摘要
                  <div className={`bubble examiner ${m.quiz.result ? `quiz-${m.quiz.result}` : ""}`}>
                    <div className="examiner-name">{t("quiz.examiner")}</div>
                    <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(m.text) }} />
                  </div>
                ) : m.assessment ? (
                  <AssessmentCard record={m.assessment} />
                ) : m.redPen && m.redPen.trigger !== "agent" ? (
                  // 🖍 按鈕、評分前的批改：只顯示卡片（文字版留給匯出）
                  <RedPenCard summary={m.redPen} onJump={p.onJumpMark} />
                ) : (
                  <div className={`bubble ${m.stopped ? "stopped" : ""}`}>
                    {m.review && <ReviewChip review={m.review} />}
                    <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(m.text) }} />
                    {m.redPen && <RedPenCard summary={m.redPen} onJump={p.onJumpMark} />}
                    {m.profile && <ProfileChip updates={m.profile} />}
                    {m.outputs && m.outputs.length > 0 && p.onDownloadOutput && (
                      <div className="py-outputs">
                        <span className="muted small">🐍 產生的檔案：</span>
                        {m.outputs.map((o) => (
                          <button key={o} type="button" className="chip" onClick={() => p.onDownloadOutput?.(o)} title="下載這個檔案">
                            ⬇ {o.replace(/^run-[^/]+\//, "")}
                          </button>
                        ))}
                      </div>
                    )}
                    {m.trace && <Trace items={m.trace} />}
                  </div>
                )}
                {/* 複製（學生與 AI 的訊息）、朗讀（AI 的回覆）；評分卡片、紅筆卡片不加 */}
                {!m.assessment && !(m.redPen && m.redPen.trigger !== "agent") && !!m.text.trim() && (
                  <MessageTools id={m.id} text={m.text} speech={m.role !== "user" && !m.error ? p.speech : undefined} />
                )}
              </div>
            </MessageBoundary>
            {p.summary?.upToId === m.id && (
              <details className="chat-summary">
                <summary>較早的 {p.summary.turns} 輪對話已摘要（AI 之後看的是摘要；原本的訊息照常留在這裡）</summary>
                <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(p.summary.text) }} />
              </details>
            )}
          </Fragment>
        ))}
        {p.busy && (
          <div className="msg msg-assistant">
            <div className="bubble thinking">
              <span className="dots">
                <i />
                <i />
                <i />
              </span>{" "}
              {stopping ? t("chat.stopping") : (p.toolProgress ?? (p.liveTrace.length ? p.liveTrace[p.liveTrace.length - 1].title : (p.busyLabel ?? t("chat.thinking"))))}
              <Trace items={p.liveTrace} />
            </div>
          </div>
        )}
      </div>
      <ComposerDivider />
      <div className="quick">
        {p.actions.map((a) => (
          <button key={a.id} type="button" className={a.caution ? "reveal" : ""} disabled={p.busy || a.disabled} title={a.title} onClick={() => p.onAction(a.id)}>
            {a.icon} {a.label}
          </button>
        ))}
      </div>
      <PendingList files={files} onRemove={removeFile} />
      {p.simReports && <SimLogChip reports={p.simReports} disabled={p.busy} />}
      {(notice || voice.error || voice.notice || p.speech?.error) && (
        <div className="composer-notice warn small" role="alert">
          <span>{notice ?? voice.error ?? voice.notice ?? p.speech?.error}</span>
          <button
            type="button"
            className="icon-btn small"
            aria-label={t("common.close")}
            onClick={() => {
              setNotice(null);
              voice.clearError();
              voice.clearNotice();
              p.speech?.clearError?.();
            }}
          >
            ✕
          </button>
        </div>
      )}
      <div className="composer">
        <div className="composer-tools">
          {p.attachments && (
            <>
              <button type="button" className="icon-btn" disabled={attachOff || p.busy} title={p.attachments.disabled ?? "附上圖片、文件（PDF、Word、Excel、txt、md）或影片（MP4、WebM、M4V，500 MB 以內）；也可以直接貼上或拖曳進來"} onClick={() => fileRef.current?.click()}>
                📎
              </button>
              <button type="button" className="icon-btn" disabled={attachOff || p.busy} title={p.attachments.disabled ?? "手寫草稿：畫好後放進訊息，請 AI 在白板上完善它"} onClick={() => setSketching(true)}>
                ✏️
              </button>
              <input
                ref={fileRef}
                type="file"
                multiple
                accept={ACCEPT}
                hidden
                onChange={(e) => {
                  addFiles([...(e.target.files ?? [])].map((f) => ({ name: f.name, type: f.type, blob: f })));
                  e.target.value = "";
                }}
              />
            </>
          )}
          {p.voice && (
            <button
              type="button"
              className={`icon-btn ${voice.state !== "idle" ? "rec" : ""}`}
              title={voice.state === "listening" ? (voice.mode === "asr" ? "錄音中，再按一下結束並辨識" : "聆聽中，再按一下停止") : voice.state === "transcribing" ? "辨識中…再按一下取消" : voice.mode === "asr" ? "語音輸入（AI 語音辨識）" : "語音輸入（瀏覽器內建）"}
              onClick={voice.toggle}
            >
              {voice.state === "listening" ? (voice.mode === "asr" ? "⏹" : "⏺") : voice.state === "transcribing" ? "⏳" : "🎤"}
            </button>
          )}
        </div>
        <textarea
          value={text}
          rows={2}
          placeholder={voice.state === "listening" ? (voice.mode === "asr" ? "錄音中…說完再按一下 ⏹" : "請說話…") : voice.state === "transcribing" ? "辨識中…" : (p.placeholder ?? t("chat.placeholder"))}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            const pasted = [...e.clipboardData.files];
            if (!pasted.length || !p.attachments) return;
            e.preventDefault();
            addFiles(pasted.map((f, i) => ({ name: f.name && f.name !== "image.png" ? f.name : `貼上的圖片-${i + 1}.png`, type: f.type, blob: f })));
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="composer-send">
          <button type="button" className="btn primary" onClick={send} disabled={p.busy || (!text.trim() && (attachOff || !files.length))}>
            {t("chat.send")}
          </button>
          <button
            type="button"
            className={`btn stop-btn ${p.busy && !stopping ? "active" : ""}`}
            disabled={!p.busy || stopping}
            title={t("chat.stopTip")}
            aria-label={t("chat.stop")}
            onClick={() => {
              setStopping(true);
              p.onStop();
            }}
          >
            ⏹
          </button>
        </div>
      </div>
      {p.context && <ContextBar status={p.context} busy={p.busy} />}
      {sketching && (
        <SketchPad
          onCancel={() => setSketching(false)}
          onDone={(png) => {
            setSketching(false);
            addFiles([{ name: `手寫草稿-${new Date().toTimeString().slice(0, 8).replace(/:/g, "")}.png`, type: "image/png", blob: png, sketch: true }]);
          }}
        />
      )}
    </aside>
  );
}
